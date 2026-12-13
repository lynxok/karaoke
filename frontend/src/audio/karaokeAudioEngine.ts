import { createPitchWorkletUrl } from "./pitchWorklet";

export type StemMode = "ai_stem" | "instant_dsp";

export class KaraokeAudioEngine {
  private ctx: AudioContext | null = null;
  private instEl: HTMLAudioElement;
  private vocEl: HTMLAudioElement;

  private instSource: MediaElementAudioSourceNode | null = null;
  private vocSource: MediaElementAudioSourceNode | null = null;

  private instGain: GainNode | null = null;
  private vocGain: GainNode | null = null;
  private dspGain: GainNode | null = null;
  private pitchNode: AudioWorkletNode | null = null;

  private currentInstUrl = "";
  private currentVocUrl = "";
  private stemMode: StemMode = "ai_stem";
  private guideVolume = 0.0;
  private semitones = 0;
  private workletLoaded = false;
  private initPromise: Promise<void> | null = null;
  private outputSinkId = "";

  constructor() {
    this.instEl = new Audio();
    this.instEl.preload = "auto";

    this.vocEl = new Audio();
    this.vocEl.preload = "auto";
  }

  public get audioElement(): HTMLAudioElement {
    return this.instEl;
  }

  private async ensureContext(): Promise<void> {
    if (!this.ctx) {
      if (!this.initPromise) {
        this.initPromise = this._initAudioGraph();
      }
      await this.initPromise;
    }

    if (this.ctx && this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
  }

  private async _initAudioGraph(): Promise<void> {
    this.ctx = new AudioContext();
    this.instSource = this.ctx.createMediaElementSource(this.instEl);
    this.vocSource = this.ctx.createMediaElementSource(this.vocEl);

    this.instGain = this.ctx.createGain();
    this.vocGain = this.ctx.createGain();
    this.dspGain = this.ctx.createGain();

    // Instant Mid-Side DSP Vocal Canceller (L - R for mids, keeping mono bass <140Hz)
    const splitter = this.ctx.createChannelSplitter(2);
    const invertR = this.ctx.createGain();
    invertR.gain.value = -1;
    const midCancelSum = this.ctx.createGain();
    const hp = this.ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 140;

    const bassSum = this.ctx.createGain();
    bassSum.gain.value = 0.5;
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 140;

    this.instSource.connect(splitter);
    splitter.connect(midCancelSum, 0);
    splitter.connect(invertR, 1);
    invertR.connect(midCancelSum);
    midCancelSum.connect(hp);
    hp.connect(this.dspGain);

    splitter.connect(bassSum, 0);
    splitter.connect(bassSum, 1);
    bassSum.connect(lp);
    lp.connect(this.dspGain);

    // Master mix bus -> optional PitchWorklet -> destination
    const mixBus = this.ctx.createGain();
    this.instSource.connect(this.instGain);
    this.instGain.connect(mixBus);
    this.dspGain.connect(mixBus);
    this.vocSource.connect(this.vocGain);
    this.vocGain.connect(mixBus);

    try {
      const url = createPitchWorkletUrl();
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      this.pitchNode = new AudioWorkletNode(this.ctx, "lynx-pitch-shifter", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      mixBus.connect(this.pitchNode);
      this.pitchNode.connect(this.ctx.destination);
      this.workletLoaded = true;
    } catch {
      mixBus.connect(this.ctx.destination);
    }

    if (this.outputSinkId) {
      await this.applySinkId(this.outputSinkId);
    }
    this.applyRouting();
  }

  private async applySinkId(sinkId: string): Promise<void> {
    const ctxAny = this.ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (ctxAny && typeof ctxAny.setSinkId === "function") {
      try {
        await ctxAny.setSinkId(sinkId);
      } catch {
        // Ignore if browser/device rejects sinkId
      }
    }
  }

  public async setOutputDevice(sinkId: string): Promise<void> {
    this.outputSinkId = sinkId;
    await this.applySinkId(sinkId);
  }

  public async restart(): Promise<void> {
    this.seek(0);
    await this.play();
  }

  private applyRouting(): void {
    if (!this.instGain || !this.vocGain || !this.dspGain) return;
    if (this.stemMode === "instant_dsp") {
      this.instGain.gain.value = 0;
      this.dspGain.gain.value = 1;
      this.vocGain.gain.value = 0;
    } else {
      this.instGain.gain.value = 1;
      this.dspGain.gain.value = 0;
      this.vocGain.gain.value = this.currentVocUrl ? this.guideVolume : 0;
    }
    if (this.workletLoaded && this.pitchNode) {
      const param = this.pitchNode.parameters.get("semitones");
      if (param) param.value = this.semitones;
    }
  }

  public loadTracks(instUrl: string, vocUrl: string | null, preserveTime = false): void {
    const wasPlaying = !this.instEl.paused;
    const prevTime = preserveTime ? this.instEl.currentTime : 0;

    if (instUrl && instUrl !== this.currentInstUrl) {
      this.currentInstUrl = instUrl;
      this.instEl.src = instUrl;
      if (preserveTime && prevTime > 0) {
        this.instEl.addEventListener(
          "loadedmetadata",
          () => {
            this.instEl.currentTime = Math.min(prevTime, this.instEl.duration || prevTime);
            if (wasPlaying) void this.instEl.play();
          },
          { once: true }
        );
      }
    }

    const nextVoc = vocUrl ?? "";
    if (nextVoc !== this.currentVocUrl) {
      this.currentVocUrl = nextVoc;
      if (nextVoc) {
        this.vocEl.src = nextVoc;
        if (preserveTime && prevTime > 0) {
          this.vocEl.addEventListener(
            "loadedmetadata",
            () => {
              this.vocEl.currentTime = Math.min(prevTime, this.vocEl.duration || prevTime);
              if (wasPlaying) void this.vocEl.play();
            },
            { once: true }
          );
        }
      } else {
        this.vocEl.removeAttribute("src");
        this.vocEl.load();
      }
    }
    this.applyRouting();
  }

  public async play(): Promise<void> {
    await this.ensureContext();
    if (this.instEl.error) {
      this.instEl.load();
    }
    await this.instEl.play();
    if (this.currentVocUrl) {
      if (this.vocEl.error) {
        this.vocEl.load();
      }
      this.vocEl.currentTime = this.instEl.currentTime;
      void this.vocEl.play().catch(() => {});
    }
  }

  public pause(): void {
    this.instEl.pause();
    this.vocEl.pause();
  }

  public seek(time: number): void {
    const t = Math.max(0, time);
    this.instEl.currentTime = t;
    if (this.currentVocUrl) {
      this.vocEl.currentTime = t;
    }
  }

  public syncVocalsDrift(): void {
    if (!this.currentVocUrl || this.instEl.paused) return;
    if (Math.abs(this.vocEl.currentTime - this.instEl.currentTime) > 0.045) {
      this.vocEl.currentTime = this.instEl.currentTime;
    }
  }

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
}
