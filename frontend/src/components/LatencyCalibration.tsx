import { useEffect, useRef, useState } from "react";
import { Timer } from "lucide-react";
import {
  getCalibratedLatencyMs,
  setCalibratedLatencyMs,
  type KaraokeAudioEngine,
} from "../audio/karaokeAudioEngine";

interface LatencyCalibrationProps {
  engine: KaraokeAudioEngine | null;
  sinkId: string;
}

const CLICKS = 14;
const INTERVAL = 0.6;
const WARMUP = 3;

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Tap-along latency calibration. Clicks are played through the selected output; the person taps
 * on each click. Bluetooth speakers and HDMI TVs typically measure 100-300 ms.
 */
export function LatencyCalibration({ engine, sinkId }: LatencyCalibrationProps) {
  const [saved, setSaved] = useState<number | null>(() => getCalibratedLatencyMs(sinkId));
  const [running, setRunning] = useState(false);
  const [taps, setTaps] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  const clickTimesRef = useRef<number[]>([]);
  const tapTimesRef = useRef<number[]>([]);

  useEffect(() => {
    setSaved(getCalibratedLatencyMs(sinkId));
  }, [sinkId]);

  const finish = () => {
    setRunning(false);
    const clicks = clickTimesRef.current;
    const diffs: number[] = [];
    for (const tap of tapTimesRef.current) {
      let best = Infinity;
      let bestIdx = -1;
      clicks.forEach((c, i) => {
        const d = tap - c;
        if (d > -150 && d < 700 && Math.abs(d - 120) < Math.abs(best - 120)) {
          best = d;
          bestIdx = i;
        }
      });
      if (bestIdx >= WARMUP) diffs.push(best);
    }
    if (diffs.length < 5) {
      setMsg("Pocos toques válidos. Probá de nuevo tocando justo con cada clic.");
      return;
    }
    const med = median(diffs);
    const spread = median(diffs.map((d) => Math.abs(d - med)));
    if (spread > 60) {
      setMsg(`Los toques fueron muy irregulares (±${Math.round(spread)} ms). Repetilo con más calma.`);
      return;
    }
    const ms = Math.max(0, Math.min(600, Math.round(med)));
    setCalibratedLatencyMs(sinkId, ms);
    setSaved(ms);
    setMsg(`Listo: ${ms} ms de latencia en esta salida. La letra se va a compensar sola.`);
  };

  const start = async () => {
    if (!engine) return;
    setMsg(null);
    setTaps(0);
    tapTimesRef.current = [];
    setRunning(true);
    try {
      clickTimesRef.current = await engine.playCalibrationClicks(CLICKS, INTERVAL);
      const total = 600 + CLICKS * INTERVAL * 1000 + 700;
      window.setTimeout(finish, total);
    } catch (e) {
      setRunning(false);
      setMsg(e instanceof Error ? e.message : "No se pudo reproducir el audio.");
    }
  };

  const tap = () => {
    if (!running) return;
    tapTimesRef.current.push(performance.now());
    setTaps((n) => n + 1);
  };

  useEffect(() => {
    if (!running) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space" || e.key === "Enter") {
        e.preventDefault();
        tap();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="p-3 rounded-xl bg-slate-950/70 border border-white/10 space-y-2.5 text-xs">
      <div className="font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
        <Timer className="w-3.5 h-3.5" /> Latencia de audio (sincronía letra–sonido)
      </div>
      <p className="text-slate-400">
        Parlantes Bluetooth y TVs por HDMI atrasan el sonido. Calibrá cada salida una vez: sonarán {CLICKS} clics y
        tenés que tocar el botón (o Espacio) justo con cada uno.
      </p>
      <div className="flex items-center gap-2">
        {!running ? (
          <button
            type="button"
            onClick={() => void start()}
            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
          >
            Calibrar esta salida
          </button>
        ) : (
          <button
            type="button"
            onPointerDown={tap}
            className="flex-1 py-4 rounded-xl bg-emerald-500 text-slate-950 font-black text-base cursor-pointer active:scale-95"
          >
            ¡TOCÁ CON CADA CLIC! ({taps})
          </button>
        )}
        {!running && (
          <span className="text-slate-300">
            Actual: <b className="text-white">{saved !== null ? `${saved} ms (calibrado)` : "automático"}</b>
          </span>
        )}
      </div>
      {!running && (
        <div className="flex items-center gap-2">
          <span className="text-slate-400 w-24">Ajuste manual</span>
          <input
            type="range"
            min={0}
            max={500}
            step={5}
            value={saved ?? 0}
            onChange={(e) => {
              const v = Number(e.target.value);
              setCalibratedLatencyMs(sinkId, v);
              setSaved(v);
            }}
            className="flex-1 accent-emerald-400 cursor-pointer"
          />
          <button
            type="button"
            onClick={() => {
              setCalibratedLatencyMs(sinkId, null);
              setSaved(null);
            }}
            className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 cursor-pointer"
          >
            Auto
          </button>
        </div>
      )}
      {msg && <p className="text-cyan-200">{msg}</p>}
    </div>
  );
}
