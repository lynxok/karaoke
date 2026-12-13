// Inline AudioWorklet: phase-vocoder pitch shifter (stereo) with a CONSTANT latency.
//
// Why a phase vocoder: the previous 2-tap granular delay produced an audible "warble" on full
// mixes and, worse, a delay that changed with the key (0 ms at 0 st, ~0-75 ms otherwise), which
// moved the lyrics every time the singer changed key. This version always delays the signal by
// exactly WORKLET_LATENCY_SAMPLES (also when bypassed at 0 st), so the engine can compensate it.

export const PV_FFT_SIZE = 2048;
export const PV_OVERSAMPLING = 4;
// Measured end-to-end delay of the vocoder path is one full FFT frame (overlap-add completes
// one frame after the analysis window closes). The bypass path uses the very same delay.
export const WORKLET_LATENCY_SAMPLES = PV_FFT_SIZE; // 2048 samples = 42.7 ms @ 48 kHz

const WORKLET_CODE = `
const N = ${PV_FFT_SIZE};
const OSAMP = ${PV_OVERSAMPLING};
const STEP = N / OSAMP;
const LATENCY = N - STEP; // FIFO bookkeeping (smbPitchShift)
const DELAY = N;          // real end-to-end delay, used by the bypass path
const HALF = N / 2;
const TWO_PI = Math.PI * 2;

function makeFft(n) {
  const levels = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i, r = 0;
    for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(TWO_PI * i / n); sin[i] = Math.sin(TWO_PI * i / n); }
  // In-place radix-2, sign = -1 forward, +1 inverse (unnormalized)
  return function fft(re, im, sign) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const halfSize = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + halfSize; j++, k += step) {
          const wr = cos[k], wi = sign * sin[k];
          const l = j + halfSize;
          const tr = re[l] * wr - im[l] * wi;
          const ti = re[l] * wi + im[l] * wr;
          re[l] = re[j] - tr; im[l] = im[j] - ti;
          re[j] += tr; im[j] += ti;
        }
      }
    }
  };
}

class Channel {
  constructor() {
    this.inFifo = new Float32Array(N);
    this.outFifo = new Float32Array(STEP);
    this.outAccum = new Float32Array(2 * N);
    this.lastPhase = new Float32Array(HALF + 1);
    this.sumPhase = new Float32Array(HALF + 1);
    this.anaMagn = new Float32Array(HALF + 1);
    this.anaFreq = new Float32Array(HALF + 1);
    this.synMagn = new Float32Array(HALF + 1);
    this.synFreq = new Float32Array(HALF + 1);
    this.re = new Float64Array(N);
    this.im = new Float64Array(N);
  }
}

class LynxPitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'semitones', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'k-rate' }];
  }

  constructor() {
    super();
    this.fft = makeFft(N);
    this.window = new Float32Array(N);
    for (let k = 0; k < N; k++) this.window[k] = 0.5 - 0.5 * Math.cos(TWO_PI * k / N);
    this.ch = [new Channel(), new Channel()];
    this.rover = LATENCY;
    // Plain delay line used while bypassed (keeps the same latency as the vocoder path)
    this.dSize = 4096;
    this.dL = new Float32Array(this.dSize);
    this.dR = new Float32Array(this.dSize);
    this.dIdx = 0;
    this.mix = 0; // 0 = bypass, 1 = vocoder (short crossfade on toggle)
    this.expct = TWO_PI * STEP / N;
    this.freqPerBin = sampleRate / N;
  }

  frame(c, shift) {
    const re = c.re, im = c.im, win = this.window;
    for (let k = 0; k < N; k++) { re[k] = c.inFifo[k] * win[k]; im[k] = 0; }
    this.fft(re, im, -1);

    const expct = this.expct, fpb = this.freqPerBin;
    for (let k = 0; k <= HALF; k++) {
      const real = re[k], imag = im[k];
      const magn = 2 * Math.sqrt(real * real + imag * imag);
      const phase = Math.atan2(imag, real);
      let tmp = phase - c.lastPhase[k];
      c.lastPhase[k] = phase;
      tmp -= k * expct;
      let qpd = Math.trunc(tmp / Math.PI);
      if (qpd >= 0) qpd += qpd & 1; else qpd -= qpd & 1;
      tmp -= Math.PI * qpd;
      tmp = OSAMP * tmp / TWO_PI;
      c.anaMagn[k] = magn;
      c.anaFreq[k] = k * fpb + tmp * fpb;
    }

    c.synMagn.fill(0);
    c.synFreq.fill(0);
    for (let k = 0; k <= HALF; k++) {
      const index = Math.floor(k * shift);
      // keep the strongest partial per bin (summing them made down-shifts ~3 dB louder)
      if (index <= HALF && c.anaMagn[k] > c.synMagn[index]) {
        c.synMagn[index] = c.anaMagn[k];
        c.synFreq[index] = c.anaFreq[k] * shift;
      }
    }

    for (let k = 0; k <= HALF; k++) {
      const magn = c.synMagn[k];
      let tmp = c.synFreq[k];
      tmp -= k * fpb;
      tmp /= fpb;
      tmp = TWO_PI * tmp / OSAMP;
      tmp += k * expct;
      c.sumPhase[k] += tmp;
      const ph = c.sumPhase[k];
      re[k] = magn * Math.cos(ph);
      im[k] = magn * Math.sin(ph);
    }
    for (let k = HALF + 1; k < N; k++) { re[k] = 0; im[k] = 0; }
    this.fft(re, im, 1);

    const norm = 2 / (HALF * OSAMP);
    for (let k = 0; k < N; k++) c.outAccum[k] += norm * win[k] * re[k];
    for (let k = 0; k < STEP; k++) c.outFifo[k] = c.outAccum[k];
    c.outAccum.copyWithin(0, STEP, STEP + N);
    c.inFifo.copyWithin(0, STEP, N);
    // keep phases bounded to avoid float precision loss on long songs
    for (let k = 0; k <= HALF; k++) {
      const p = c.sumPhase[k];
      if (p > 1e4 || p < -1e4) c.sumPhase[k] = p % TWO_PI;
    }
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outL = output[0];
    const outR = output[1] || output[0];
    const frames = outL.length;
    const inL = input && input[0] ? input[0] : null;
    const inR = input && input.length > 1 ? input[1] : inL;

    const semi = parameters.semitones[0];
    const active = Math.abs(semi) >= 0.01;
    const shift = Math.pow(2, semi / 12);
    const target = active ? 1 : 0;
    const fadeStep = 1 / 512;
    const c0 = this.ch[0], c1 = this.ch[1];
    const dMask = this.dSize - 1;

    for (let i = 0; i < frames; i++) {
      const xl = inL ? inL[i] : 0;
      const xr = inR ? inR[i] : 0;

      // bypass delay path (same latency)
      this.dL[this.dIdx] = xl;
      this.dR[this.dIdx] = xr;
      const rd = (this.dIdx - DELAY) & dMask;
      const byL = this.dL[rd], byR = this.dR[rd];
      this.dIdx = (this.dIdx + 1) & dMask;

      // vocoder path (always fed, so toggling is seamless)
      const ri = this.rover - LATENCY;
      c0.inFifo[this.rover] = xl;
      c1.inFifo[this.rover] = xr;
      const pvL = c0.outFifo[ri];
      const pvR = c1.outFifo[ri];
      this.rover++;
      if (this.rover >= N) {
        this.rover = LATENCY;
        if (this.mix > 0 || active) {
          this.frame(c0, shift);
          this.frame(c1, shift);
        } else {
          c0.inFifo.copyWithin(0, STEP, N);
          c1.inFifo.copyWithin(0, STEP, N);
          c0.outFifo.fill(0); c1.outFifo.fill(0);
        }
      }

      if (this.mix < target) this.mix = Math.min(1, this.mix + fadeStep);
      else if (this.mix > target) this.mix = Math.max(0, this.mix - fadeStep);
      const m = this.mix;
      outL[i] = byL * (1 - m) + pvL * m;
      if (outR !== outL) outR[i] = byR * (1 - m) + pvR * m;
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

/** Source of the worklet, exported so it can be unit-tested outside the browser. */
export const PITCH_WORKLET_SOURCE = WORKLET_CODE;
