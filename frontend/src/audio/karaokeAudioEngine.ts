import { createPitchWorkletUrl, WORKLET_LATENCY_SAMPLES } from "./pitchWorklet";

export type StemMode = "ai_stem" | "instant_dsp";

const LATENCY_KEY_PREFIX = "lynx.outputLatencyMs.";

/** Calibrated output latency (ms) for a given audio output, or null if never calibrated. */
export function getCalibratedLatencyMs(sinkId: string): number | null {
  try {
    const raw = localStorage.getItem(LATENCY_KEY_PREFIX + (sinkId || "default"));
    if (raw === null) return null;
    const v = Number(raw);
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

export function setCalibratedLatencyMs(sinkId: string, ms: number | null): void {
  try {
    const key = LATENCY_KEY_PREFIX + (sinkId || "default");
    if (ms === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(Math.round(ms)));
  } catch {
    // storage unavailable: keep the automatic estimate
  }
}

type TrackSlot = "inst" | "voc";

/**
 * Sample-accurate karaoke player.
 *
 * Both stems are decoded into AudioBuffers and started on the SAME AudioContext clock, so the
 * guide voice can never drift from the instrumental (the old version used two <audio> elements
 * re-synced by seeking every 45 ms, which caused phasing and clicks).
 *
 * Time reported to the UI:
 *  - `currentTime`: position of the audio being rendered now.
 *  - `heardTime`:   position the audience is hearing now = currentTime - outputDelaySec
 *                   (pitch worklet + device/Bluetooth/HDMI latency). Lyrics and scoring use this.
 */
export class KaraokeAudioEngine {
  private ctx: AudioContext | null = null;
  private initPromise: Promise<void> | null = null;

  private instInput: GainNode | null = null;
  private instGain: GainNode | null = null;
  private vocGain: GainNode | null = null;
  private dspGain: GainNode | null = null;
  private fadeGain: GainNode | null = null;
  private pitchNode: AudioWorkletNode | null = null;
  private workletLoaded = false;

  private buffers: Record<TrackSlot, AudioBuffer | null> = { inst: null, voc: null };
  private urls: Record<TrackSlot, string> = { inst: "", voc: "" };
  private loading: Record<TrackSlot, Promise<void> | null> = { inst: null, voc: null };
  private loadToken: Record<TrackSlot, number> = { inst: 0, voc: 0 };
  private sources: Record<TrackSlot, AudioBufferSourceNode | null> = { inst: null, voc: null };

  private playing = false;
  private startCtxTime = 0;
  private startOffset = 0;
  private pausedAt = 0;
  private endedFlag = false;

  private stemMode: StemMode = "ai_stem";
  private guideVolume = 0.0;
  private semitones = 0;
  private outputSinkId = "";

  public onError: ((msg: string) => void) | null = null;

  // ---------- clock ----------

  public get paused(): boolean {
    return !this.playing;
  }

  public get ended(): boolean {
    return this.endedFlag;
  }

  public get duration(): number {
    return this.buffers.inst?.duration ?? 0;
  }

  public get isLoading(): boolean {
    return this.loading.inst !== null;
  }

  public get currentTime(): number {
    if (!this.playing || !this.ctx) return this.pausedAt;
    const t = this.startOffset + (this.ctx.currentTime - this.startCtxTime);
    const dur = this.duration;
    if (dur > 0 && t >= dur) {
      this.handleEnded();
      return dur;
    }
    return t;
  }

  /** Total delay between rendering a sample and the audience hearing it. */
  public get outputDelaySec(): number {
    const ctx = this.ctx;
    const workletSec = this.workletLoaded && ctx ? WORKLET_LATENCY_SAMPLES / ctx.sampleRate : 0;
    const calibrated = getCalibratedLatencyMs(this.outputSinkId);
    let device: number;
    if (calibrated !== null) {
      device = calibrated / 1000;
    } else if (ctx) {
      const anyCtx = ctx as AudioContext & { outputLatency?: number };
      device = (anyCtx.outputLatency || 0) + (ctx.baseLatency || 0);
    } else {
      device = 0.03;
    }
    return Math.max(0, workletSec + device);
  }

  /** What the audience is hearing right now (use this for lyrics, pitch lane and scoring). */
  public get heardTime(): number {
    if (!this.playing) return this.pausedAt;
    return Math.max(0, this.currentTime - this.outputDelaySec);
  }

  /** Back-compat: old code read engine.audioElement.currentTime / paused / ended. */
  public get audioElement(): { currentTime: number; paused: boolean; ended: boolean } {
    return { currentTime: this.heardTime, paused: this.paused, ended: this.ended };
  }

  public get audioContext(): AudioContext | null {
    return this.ctx;
  }

  // ---------- graph ----------

  private async ensureContext(): Promise<void> {
    if (!this.ctx) {
      if (!this.initPromise) this.initPromise = this.initAudioGraph();
      await this.initPromise;
    }
    if (this.ctx && this.ctx.state === "suspended") {
      // Without a user gesture resume() may never settle: don't hang, report it instead.
      await Promise.race([this.ctx.resume(), new Promise((r) => window.setTimeout(r, 500))]);
      if ((this.ctx.state as AudioContextState) !== "running") {
        const err = new Error("El navegador bloqueó el audio hasta que toques la pantalla.");
        err.name = "NotAllowedError";
        throw err;
      }
    }
  }

  private async initAudioGraph(): Promise<void> {
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;

    this.instInput = ctx.createGain();
    this.instGain = ctx.createGain();
    this.vocGain = ctx.createGain();
    this.dspGain = ctx.createGain();
    this.fadeGain = ctx.createGain();

    // Instant Mid-Side DSP vocal canceller (L - R for mids, keeping mono bass < 140 Hz)
    const splitter = ctx.createChannelSplitter(2);
    const invertR = ctx.createGain();
    invertR.gain.value = -1;
    const midCancelSum = ctx.createGain();
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 140;
    const bassSum = ctx.createGain();
    bassSum.gain.value = 0.5;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 140;

    this.instInput.connect(splitter);
    splitter.connect(midCancelSum, 0);
    splitter.connect(invertR, 1);
    invertR.connect(midCancelSum);
    midCancelSum.connect(hp);
    hp.connect(this.dspGain);
    splitter.connect(bassSum, 0);
    splitter.connect(bassSum, 1);
    bassSum.connect(lp);
    lp.connect(this.dspGain);

    const mixBus = ctx.createGain();
    this.instInput.connect(this.instGain);
    this.instGain.connect(mixBus);
    this.dspGain.connect(mixBus);
    this.vocGain.connect(mixBus);
    mixBus.connect(this.fadeGain);

    try {
      const url = createPitchWorkletUrl();
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      this.pitchNode = new AudioWorkletNode(ctx, "lynx-pitch-shifter", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      this.fadeGain.connect(this.pitchNode);
      this.pitchNode.connect(ctx.destination);
      this.workletLoaded = true;
    } catch {
      this.fadeGain.connect(ctx.destination);
    }

    if (this.outputSinkId) await this.applySinkId(this.outputSinkId);
    this.applyRouting();
  }

  private async applySinkId(sinkId: string): Promise<void> {
    const ctxAny = this.ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (ctxAny && typeof ctxAny.setSinkId === "function") {
      try {
        await ctxAny.setSinkId(sinkId);
      } catch {
        // device rejected: keep default output
      }
    }
  }

  public async setOutputDevice(sinkId: string): Promise<void> {
    this.outputSinkId = sinkId;
    await this.applySinkId(sinkId);
  }

  public get currentSinkId(): string {
    return this.outputSinkId;
  }

  private applyRouting(): void {
    if (!this.instGain || !this.vocGain || !this.dspGain || !this.ctx) return;
    const t = this.ctx.currentTime;
    const set = (g: GainNode, v: number) => g.gain.setTargetAtTime(v, t, 0.015);
    if (this.stemMode === "instant_dsp") {
      set(this.instGain, 0);
      set(this.dspGain, 1);
      set(this.vocGain, 0);
    } else {
      set(this.instGain, 1);
      set(this.dspGain, 0);
      set(this.vocGain, this.buffers.voc ? this.guideVolume : 0);
    }
    if (this.workletLoaded && this.pitchNode) {
      const param = this.pitchNode.parameters.get("semitones");
      if (param) param.value = this.semitones;
    }
  }

  // ---------- loading ----------

  private async decode(url: string): Promise<AudioBuffer> {
    await this.ensureContextCreated();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`No se pudo descargar la pista (${res.status})`);
    const data = await res.arrayBuffer();
    return await this.ctx!.decodeAudioData(data);
  }

  private async ensureContextCreated(): Promise<void> {
    if (!this.ctx) {
      if (!this.initPromise) this.initPromise = this.initAudioGraph();
      await this.initPromise;
    }
  }

  private loadSlot(slot: TrackSlot, url: string, preserveTime: boolean): void {
    if (url === this.urls[slot]) return;
    this.urls[slot] = url;
    const token = ++this.loadToken[slot];

    if (!url) {
      this.buffers[slot] = null;
      this.stopSource(slot);
      this.loading[slot] = null;
      this.applyRouting();
      return;
    }

    if (!preserveTime) {
      this.stopSource(slot);
      this.buffers[slot] = null;
    }

    const p = this.decode(url)
      .then((buf) => {
        if (token !== this.loadToken[slot]) return;
        this.buffers[slot] = buf;
        if (this.playing) {
          // seamless swap (preview -> full instrumental, or vocals arriving later)
          const pos = this.currentTime;
          this.startSlot(slot, pos, this.ctx!.currentTime + 0.02);
        }
        this.applyRouting();
      })
      .catch((err) => {
        if (token !== this.loadToken[slot]) return;
        this.onError?.(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (token === this.loadToken[slot]) this.loading[slot] = null;
      });
    this.loading[slot] = p;
  }

  private songKey = "";

  /**
   * Load the stems of a song. `songKey` (the song id) decides whether this is a new song
   * (clock reset to 0) or the same song getting better stems (seamless swap at the current
   * position, e.g. 35 s preview -> full instrumental, or switching to the DSP mode).
   */
  public loadTracks(instUrl: string, vocUrl: string | null, preserveTime = false, songKey?: string): void {
    const key = songKey ?? (preserveTime ? this.songKey : `anon-${instUrl}`);
    if (key !== this.songKey) {
      this.songKey = key;
      this.stopAllSources();
      this.playing = false;
      this.pausedAt = 0;
      this.endedFlag = false;
      this.buffers = { inst: null, voc: null };
      this.urls = { inst: "", voc: "" };
    }
    this.loadSlot("inst", instUrl || "", true);
    this.loadSlot("voc", vocUrl ?? "", true);
    this.applyRouting();
  }

  // ---------- transport ----------

  private stopSource(slot: TrackSlot): void {
    const src = this.sources[slot];
    if (src) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // already stopped
      }
      src.disconnect();
      this.sources[slot] = null;
    }
  }

  private stopAllSources(): void {
    this.stopSource("inst");
    this.stopSource("voc");
  }

  private startSlot(slot: TrackSlot, offset: number, when: number): void {
    const ctx = this.ctx;
    const buf = this.buffers[slot];
    const dest = slot === "inst" ? this.instInput : this.vocGain;
    this.stopSource(slot);
    if (!ctx || !buf || !dest) return;
    if (offset >= buf.duration) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(dest);
    src.start(when, Math.max(0, offset));
    if (slot === "inst") {
      src.onended = () => {
        if (this.sources.inst === src) this.handleEnded();
      };
    }
    this.sources[slot] = src;
  }

  private handleEnded(): void {
    if (!this.playing) return;
    this.pausedAt = this.duration;
    this.playing = false;
    this.endedFlag = true;
    this.stopAllSources();
  }

  public async play(): Promise<void> {
    await this.ensureContext();
    if (!this.buffers.inst && this.loading.inst) await this.loading.inst;
    if (!this.buffers.inst) throw new Error("La pista todavía no está lista.");
    if (this.playing) return;
    const ctx = this.ctx!;
    let offset = this.pausedAt;
    if (this.endedFlag || offset >= this.duration - 0.05) offset = 0;
    this.endedFlag = false;

    const when = ctx.currentTime + 0.03;
    // short fade-in avoids a click when starting mid-song
    if (this.fadeGain) {
      this.fadeGain.gain.cancelScheduledValues(ctx.currentTime);
      this.fadeGain.gain.setValueAtTime(0, when);
      this.fadeGain.gain.linearRampToValueAtTime(1, when + 0.02);
    }
    this.startSlot("inst", offset, when);
    if (this.buffers.voc) this.startSlot("voc", offset, when);
    this.startCtxTime = when;
    this.startOffset = offset;
    this.playing = true;
  }

  public pause(): void {
    if (!this.playing) return;
    this.pausedAt = this.currentTime;
    this.playing = false;
    this.stopAllSources();
  }

  public seek(time: number): void {
    const t = Math.max(0, Math.min(time, this.duration || time));
    this.endedFlag = false;
    if (this.playing && this.ctx) {
      const when = this.ctx.currentTime + 0.02;
      this.startSlot("inst", t, when);
      if (this.buffers.voc) this.startSlot("voc", t, when);
      this.startCtxTime = when;
      this.startOffset = t;
    } else {
      this.pausedAt = t;
    }
  }

  public async restart(): Promise<void> {
    this.seek(0);
    await this.play();
  }

  /** No-op kept for compatibility: both stems now share one sample-accurate clock. */
  public syncVocalsDrift(): void {}

  public setGuideVolume(val: number): void {
    this.guideVolume = Math.max(0, Math.min(1, val));
    this.applyRouting();
  }

  public setStemMode(mode: StemMode): void {
    this.stemMode = mode;
    this.applyRouting();
  }

  public setPitchSemitones(semi: number): void {
    this.semitones = Math.max(-6, Math.min(6, semi));
    this.applyRouting();
  }

  // ---------- latency calibration ----------

  /**
   * Plays `count` clicks through the current output device. Returns, for each click, the
   * performance.now() time at which the click was RENDERED (not heard). The calibration screen
   * compares the user's taps with these times: the median difference is the output latency.
   */
  public async playCalibrationClicks(count: number, intervalSec: number): Promise<number[]> {
    await this.ensureContext();
    const ctx = this.ctx!;
    const first = ctx.currentTime + 0.6;
    const perfNow = performance.now();
    const ctxNow = ctx.currentTime;
    const times: number[] = [];
    for (let i = 0; i < count; i++) {
      const t0 = first + i * intervalSec;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.frequency.value = i % 4 === 0 ? 1760 : 1320;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.06);
      osc.connect(g);
      g.connect(ctx.destination); // bypasses the pitch worklet on purpose
      osc.start(t0);
      osc.stop(t0 + 0.08);
      times.push(perfNow + (t0 - ctxNow) * 1000);
    }
    return times;
  }
}
