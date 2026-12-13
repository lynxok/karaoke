import { useEffect, useMemo, useRef } from "react";
import type { MicPitchSample } from "../audio/micPitchTracker";
import type { PitchPoint } from "../types/karaoke";

interface PitchLaneProps {
  contour: PitchPoint[];
  time: number; // heard song time (already offset-corrected for lyrics)
  semitones: number;
  micSample?: MicPitchSample | null;
  className?: string;
}

interface NoteSeg {
  t0: number;
  t1: number;
  midi: number;
}

const PAST_SEC = 1.5;
const FUTURE_SEC = 4.5;

/** Groups the 10 Hz vocal pitch contour into flat note bars (rounded to the semitone). */
function buildSegments(contour: PitchPoint[]): NoteSeg[] {
  const segs: NoteSeg[] = [];
  let cur: { t0: number; t1: number; vals: number[] } | null = null;
  const flush = () => {
    if (cur && cur.t1 - cur.t0 >= 0.12) {
      const sorted = [...cur.vals].sort((a, b) => a - b);
      segs.push({ t0: cur.t0, t1: cur.t1, midi: Math.round(sorted[sorted.length >> 1]) });
    }
    cur = null;
  };
  for (const p of contour) {
    if (cur && p.t - cur.t1 <= 0.15 && Math.abs(p.midi - cur.vals[cur.vals.length - 1]) < 0.8) {
      cur.t1 = p.t + 0.1;
      cur.vals.push(p.midi);
    } else {
      flush();
      cur = { t0: p.t, t1: p.t + 0.1, vals: [p.midi] };
    }
  }
  flush();
  return segs;
}

/** Folds a sung pitch to the octave closest to the reference (scoring is octave-invariant). */
function foldOctave(midi: number, ref: number): number {
  let m = midi;
  while (m - ref > 6) m -= 12;
  while (ref - m > 6) m += 12;
  return m;
}

export function PitchLane({ contour, time, semitones, micSample, className }: PitchLaneProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const trailRef = useRef<{ t: number; midi: number; rating: string }[]>([]);
  const segs = useMemo(() => buildSegments(contour), [contour]);
  const range = useMemo(() => {
    if (!segs.length) return { lo: 48, hi: 72 };
    const vals = segs.map((s) => s.midi).sort((a, b) => a - b);
    const lo = vals[Math.floor(vals.length * 0.03)] ?? vals[0];
    const hi = vals[Math.floor(vals.length * 0.97)] ?? vals[vals.length - 1];
    return { lo: lo - 2, hi: Math.max(lo + 10, hi + 2) };
  }, [segs]);

  // record the singer's trail
  useEffect(() => {
    const trail = trailRef.current;
    if (trail.length && time < trail[trail.length - 1].t - 0.5) trail.length = 0; // seek back
    if (micSample?.midi != null) {
      const ref = micSample.targetMidi != null ? micSample.targetMidi - semitones : (range.lo + range.hi) / 2;
      trail.push({ t: time, midi: foldOctave(micSample.midi - semitones, ref), rating: micSample.rating });
    }
    while (trail.length && trail[0].t < time - PAST_SEC - 0.2) trail.shift();
  }, [time, micSample, semitones, range]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const t0 = time - PAST_SEC;
    const span = PAST_SEC + FUTURE_SEC;
    const xOf = (t: number) => ((t - t0) / span) * w;
    const { lo, hi } = range;
    const rowH = h / (hi - lo + 1);
    const yOf = (m: number) => h - (m - lo + 0.5) * rowH;

    // guide lines every octave (C)
    g.strokeStyle = "rgba(255,255,255,0.06)";
    g.lineWidth = 1;
    for (let m = Math.ceil(lo); m <= hi; m++) {
      if (m % 12 !== 0) continue;
      const y = yOf(m);
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
    }

    // target notes
    const barH = Math.max(6, Math.min(14, rowH * 0.8));
    for (const s of segs) {
      if (s.t1 < t0 || s.t0 > t0 + span) continue;
      const x0 = xOf(s.t0);
      const x1 = xOf(s.t1);
      const y = Math.min(h - barH / 2, Math.max(barH / 2, yOf(s.midi)));
      const isNow = time >= s.t0 && time <= s.t1;
      const isPast = s.t1 < time;
      g.fillStyle = isNow ? "rgba(34,211,238,0.95)" : isPast ? "rgba(148,163,184,0.25)" : "rgba(167,139,250,0.75)";
      const r = barH / 2;
      g.beginPath();
      g.roundRect(x0, y - r, Math.max(barH, x1 - x0), barH, r);
      g.fill();
    }

    // singer trail
    const trail = trailRef.current;
    for (let i = 1; i < trail.length; i++) {
      const a = trail[i - 1];
      const b = trail[i];
      if (b.t - a.t > 0.25) continue;
      g.strokeStyle = b.rating === "perfect" ? "#34d399" : b.rating === "good" ? "#fbbf24" : "rgba(248,113,113,0.85)";
      g.lineWidth = 4;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(xOf(a.t), Math.min(h - 2, Math.max(2, yOf(a.midi))));
      g.lineTo(xOf(b.t), Math.min(h - 2, Math.max(2, yOf(b.midi))));
      g.stroke();
    }

    // now-line
    const xn = xOf(time);
    g.strokeStyle = "rgba(255,255,255,0.55)";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(xn, 0);
    g.lineTo(xn, h);
    g.stroke();
  }, [time, segs, range]);

  if (contour.length < 20) return null;
  return <canvas ref={canvasRef} className={`w-full h-full block ${className ?? ""}`} />;
}
