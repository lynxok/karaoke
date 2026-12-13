import type { PitchPoint } from "../types/karaoke";

export interface MicDeviceInfo {
  deviceId: string;
  label: string;
}

export interface MicPitchSample {
  midi: number | null;
  targetMidi: number | null;
  centsDiff: number | null;
  level: number;
  noteName: string | null;
  rating: "perfect" | "good" | "off" | "silent";
}

const NOTE_NAMES_ES = ["Do", "Do#", "Re", "Re#", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "La#", "Si"];
const VIRTUAL_MIC_RE = /steam streaming|virtual|stereo mix|mezcla/i;

function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const name = NOTE_NAMES_ES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

export class MicPitchTracker {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private monitorGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private buffer: Float32Array<ArrayBuffer> = new Float32Array(2048);
  private running = false;
  private activeDeviceId = "";
  private activeDeviceLabel = "";
  private monitorVolume = 0;

  public async listInputDevices(): Promise<MicDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs
      .filter((d) => d.kind === "audioinput")
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Micrófono ${idx + 1}`,
      }));
  }

  public getActiveDeviceId(): string {
    return this.activeDeviceId;
  }

  public getActiveDeviceLabel(): string {
    return this.activeDeviceLabel;
  }

  public setMonitorVolume(vol: number): void {
    this.monitorVolume = Math.max(0, Math.min(1, vol));
    if (this.monitorGain) {
      this.monitorGain.gain.value = this.monitorVolume;
    }
    if (this.wetGain) {
      this.wetGain.gain.value = this.monitorVolume > 0 ? this.monitorVolume * 0.32 : 0;
    }
  }

  public async start(preferredDeviceId?: string): Promise<void> {
    this.stop();

    const audioConstraint: MediaTrackConstraints = preferredDeviceId
      ? {
          deviceId: { exact: preferredDeviceId },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        }
      : {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
    } catch (err) {
      if (preferredDeviceId && err instanceof Error && err.name === "OverconstrainedError") {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } else {
        throw err;
      }
    }

    const track = this.stream.getAudioTracks()[0];
    let trackLabel = track?.label ?? "";
    let trackDeviceId = track?.getSettings().deviceId ?? preferredDeviceId ?? "";

    // Avoid silent virtual microphones (e.g. Steam Streaming Microphone) when auto-selecting
    if (!preferredDeviceId && VIRTUAL_MIC_RE.test(trackLabel)) {
      const inputs = await this.listInputDevices();
      const physical = inputs.find((d) => d.deviceId && !VIRTUAL_MIC_RE.test(d.label));
      if (physical) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: { exact: physical.deviceId },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        const newTrack = this.stream.getAudioTracks()[0];
        trackLabel = newTrack?.label ?? physical.label;
        trackDeviceId = newTrack?.getSettings().deviceId ?? physical.deviceId;
      }
    }

    this.activeDeviceId = trackDeviceId;
    this.activeDeviceLabel = trackLabel || "Micrófono activo";

    this.ctx = new AudioContext();
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }

    const src = this.ctx.createMediaStreamSource(this.stream);
    const preGain = this.ctx.createGain();
    preGain.gain.value = 2.2;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;

    src.connect(preGain);
    preGain.connect(this.analyser);

    // Optional karaoke monitor + slapback echo (muted by default: monitorVolume = 0)
    this.monitorGain = this.ctx.createGain();
    this.monitorGain.gain.value = this.monitorVolume;
    preGain.connect(this.monitorGain);
    this.monitorGain.connect(this.ctx.destination);

    const delay = this.ctx.createDelay(0.5);
    delay.delayTime.value = 0.135;
    const feedback = this.ctx.createGain();
    feedback.gain.value = 0.28;
    this.wetGain = this.ctx.createGain();
    this.wetGain.gain.value = this.monitorVolume > 0 ? this.monitorVolume * 0.32 : 0;

    preGain.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(this.wetGain);
    this.wetGain.connect(this.ctx.destination);

    this.buffer = new Float32Array(this.analyser.fftSize);
    this.running = true;
  }

  public stop(): void {
    this.running = false;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
    this.monitorGain = null;
    this.wetGain = null;
  }

  public sample(currentTime: number, referenceContour: PitchPoint[], pitchShiftSemi: number): MicPitchSample {
    if (!this.running || !this.analyser || !this.ctx) {
      return { midi: null, targetMidi: null, centsDiff: null, level: 0, noteName: null, rating: "silent" };
    }

    this.analyser.getFloatTimeDomainData(this.buffer);
    const { freq, level } = this.detectPitchYIN(this.buffer, this.ctx.sampleRate);
    const target = this.findTargetMidi(currentTime, referenceContour, pitchShiftSemi);

    if (!freq) {
      return { midi: null, targetMidi: target, centsDiff: null, level, noteName: null, rating: "silent" };
    }

    const userMidi = 69 + 12 * Math.log2(freq / 440);
    const noteName = midiToNoteName(userMidi);

    if (target === null) {
      return { midi: userMidi, targetMidi: null, centsDiff: null, level, noteName, rating: "silent" };
    }

    // Octave-invariant semitone distance [-6, +6]
    let diff = ((userMidi - target) % 12 + 12) % 12;
    if (diff > 6) diff -= 12;
    const absSemi = Math.abs(diff);

    const rating: MicPitchSample["rating"] =
      absSemi <= 1.0 ? "perfect" : absSemi <= 2.1 ? "good" : "off";

    return {
      midi: userMidi,
      targetMidi: target,
      centsDiff: Math.round(diff * 100),
      level,
      noteName,
      rating,
    };
  }

  private findTargetMidi(t: number, contour: PitchPoint[], shift: number): number | null {
    if (!contour.length) return null;
    let lo = 0;
    let hi = contour.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (contour[mid].t < t) lo = mid + 1;
      else hi = mid;
    }
    const pt = contour[lo];
    if (Math.abs(pt.t - t) > 0.25) return null;
    return pt.midi + shift;
  }

  private detectPitchYIN(buf: Float32Array, sr: number): { freq: number | null; level: number } {
    const n = buf.length;
    let mean = 0;
    for (let i = 0; i < n; i++) mean += buf[i];
    mean /= n;

    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const v = buf[i] - mean;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / n);
    const level = Math.min(1, rms * 14);
    if (rms < 0.0028) return { freq: null, level };

    const minTau = Math.max(2, Math.floor(sr / 900));
    const maxTau = Math.min(n >> 1, Math.floor(sr / 80));
    if (maxTau <= minTau) return { freq: null, level };

    const half = n >> 1;
    const diff = new Float32Array(maxTau + 1);
    const cmndf = new Float32Array(maxTau + 1);
    cmndf[0] = 1;

    let runningSum = 0;
    for (let tau = 1; tau <= maxTau; tau++) {
      let d = 0;
      for (let i = 0; i < half; i++) {
        const delta = buf[i] - buf[i + tau];
        d += delta * delta;
      }
      diff[tau] = d;
      runningSum += d;
      cmndf[tau] = runningSum > 0 ? (d * tau) / runningSum : 1;
    }

    let bestTau = -1;
    for (let tau = minTau; tau < maxTau; tau++) {
      if (cmndf[tau] < 0.22 && cmndf[tau] <= cmndf[tau + 1]) {
        bestTau = tau;
        break;
      }
    }

    if (bestTau === -1) {
      let minVal = 0.32;
      for (let tau = minTau; tau <= maxTau; tau++) {
        if (cmndf[tau] < minVal) {
          minVal = cmndf[tau];
          bestTau = tau;
        }
      }
    }

    if (bestTau <= 0) return { freq: null, level };

    // Parabolic interpolation for sub-sample frequency precision
    let betterTau = bestTau;
    if (bestTau > minTau && bestTau < maxTau) {
      const s0 = cmndf[bestTau - 1];
      const s1 = cmndf[bestTau];
      const s2 = cmndf[bestTau + 1];
      const denom = 2 * s1 - s2 - s0;
      if (Math.abs(denom) > 1e-6) {
        betterTau = bestTau + (s2 - s0) / (2 * denom);
      }
    }

    return { freq: sr / betterTau, level };
  }
}
