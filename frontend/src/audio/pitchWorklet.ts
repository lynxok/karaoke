// Inline AudioWorklet processor for real-time stereo pitch shifting without tempo drift.
const WORKLET_CODE = `
class LynxPitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'semitones', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'k-rate' }];
  }

  constructor() {
    super();
    this.bufSize = 8192;
    this.mask = this.bufSize - 1;
    this.winSize = 3600;
    this.bufL = new Float32Array(this.bufSize);
    this.bufR = new Float32Array(this.bufSize);
    this.writeIdx = 0;
    this.phase = 0;
  }

  readFrac(buf, idx) {
    const i0 = Math.floor(idx) & this.mask;
    const i1 = (i0 + 1) & this.mask;
    const frac = idx - Math.floor(idx);
    return buf[i0] * (1 - frac) + buf[i1] * frac;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output || output.length === 0) return true;

    const inL = input[0];
    const inR = input[1] || input[0];
    const outL = output[0];
    const outR = output[1] || output[0];
    const semi = parameters.semitones[0];

    if (Math.abs(semi) < 0.01) {
      for (let i = 0; i < inL.length; i++) {
        this.bufL[this.writeIdx] = inL[i];
        this.bufR[this.writeIdx] = inR[i];
        this.writeIdx = (this.writeIdx + 1) & this.mask;
        outL[i] = inL[i];
        if (outR !== outL) outR[i] = inR[i];
      }
      return true;
    }

    const ratio = Math.pow(2, semi / 12);
    const rate = (1 - ratio) / this.winSize;

    for (let i = 0; i < inL.length; i++) {
      this.bufL[this.writeIdx] = inL[i];
      this.bufR[this.writeIdx] = inR[i];

      this.phase += rate;
      if (this.phase >= 1) this.phase -= 1;
      if (this.phase < 0) this.phase += 1;

      const p1 = this.phase;
      const p2 = (this.phase + 0.5) % 1;

      const d1 = p1 * this.winSize + 64;
      const d2 = p2 * this.winSize + 64;

      const w1 = 0.5 * (1 - Math.cos(2 * Math.PI * p1));
      const w2 = 0.5 * (1 - Math.cos(2 * Math.PI * p2));

      const rIdx1 = this.writeIdx - d1;
      const rIdx2 = this.writeIdx - d2;

      outL[i] = this.readFrac(this.bufL, rIdx1) * w1 + this.readFrac(this.bufL, rIdx2) * w2;
      if (outR !== outL) {
        outR[i] = this.readFrac(this.bufR, rIdx1) * w1 + this.readFrac(this.bufR, rIdx2) * w2;
      }

      this.writeIdx = (this.writeIdx + 1) & this.mask;
    }
    return true;
  }
}
registerProcessor('lynx-pitch-shifter', LynxPitchShifterProcessor);
`;

export function createPitchWorkletUrl(): string {
  const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
  return URL.createObjectURL(blob);
}
