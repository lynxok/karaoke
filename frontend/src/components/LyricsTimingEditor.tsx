import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Minus, Pause, Play, Plus, Save, X } from "lucide-react";
import type { LyricLine, SongRecord } from "../types/karaoke";

interface LyricsTimingEditorProps {
  song: SongRecord | null;
  open: boolean;
  currentTime: number; // heard time (latency compensated)
  isPlaying: boolean;
  onSeek: (t: number) => void;
  onTogglePlay: () => void;
  onClose: () => void;
  onSaved: (song: SongRecord) => void;
}

const SINGER_LABEL = ["Todos", "A", "B"];
const SINGER_STYLE = [
  "bg-white/10 text-slate-200",
  "bg-cyan-500/25 text-cyan-200 border border-cyan-400/40",
  "bg-pink-500/25 text-pink-200 border border-pink-400/40",
];

function cloneLines(lines: LyricLine[]): LyricLine[] {
  return lines.map((l) => ({ ...l, singer: l.singer ?? 0, words: l.words.map((w) => ({ ...w })) }));
}

/** Moves a whole line (and its words) by `delta` seconds. */
function shiftLine(line: LyricLine, delta: number): LyricLine {
  const r = (x: number) => Math.round(Math.max(0, x) * 1000) / 1000;
  return {
    ...line,
    start: r(line.start + delta),
    end: r(line.end + delta),
    words: line.words.map((w) => ({ ...w, start: r(w.start + delta), end: r(w.end + delta) })),
  };
}

function fmt(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, "0")}`;
}

/**
 * Tap-to-sync editor: play the song and press SPACE at the moment each line starts.
 * Also: nudge lines ±0.1 s, assign duet singers (A / B / Todos) and save.
 */
export function LyricsTimingEditor({
  song,
  open,
  currentTime,
  isPlaying,
  onSeek,
  onTogglePlay,
  onClose,
  onSaved,
}: LyricsTimingEditorProps) {
  const [lines, setLines] = useState<LyricLine[]>([]);
  const [selected, setSelected] = useState(0);
  const [dragFollowing, setDragFollowing] = useState(false);
  const [duetNames, setDuetNames] = useState<[string, string]>(["", ""]);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const offset = song?.lyric_offset_sec ?? 0;

  useEffect(() => {
    if (!open || !song) return;
    setLines(cloneLines(song.lyrics));
    // start on the line that is coming up next at the current position
    const tNow = currentTime - (song.lyric_offset_sec ?? 0);
    const upcoming = song.lyrics.findIndex((l) => l.start > tNow - 0.3);
    setSelected(upcoming >= 0 ? upcoming : 0);
    setDirty(false);
    const names = song.duet_names ?? [];
    setDuetNames([names[0] ?? "", names[1] ?? ""]);
  }, [open, song?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const songTime = currentTime - offset;

  const moveLine = useCallback(
    (idx: number, delta: number) => {
      setLines((prev) => {
        const next = [...prev];
        const last = dragFollowing ? next.length - 1 : idx;
        for (let i = idx; i <= last; i++) next[i] = shiftLine(next[i], delta);
        return next;
      });
      setDirty(true);
    },
    [dragFollowing]
  );

  const markSelected = useCallback(() => {
    setLines((prev) => {
      if (selected >= prev.length) return prev;
      const next = [...prev];
      const delta = songTime - next[selected].start;
      const last = dragFollowing ? next.length - 1 : selected;
      for (let i = selected; i <= last; i++) next[i] = shiftLine(next[i], delta);
      if (selected > 0 && next[selected - 1].end > next[selected].start - 0.05) {
        const p = next[selected - 1];
        const newEnd = Math.max(p.start + 0.2, next[selected].start - 0.05);
        next[selected - 1] = {
          ...p,
          end: newEnd,
          words: p.words.map((w) => ({ ...w, end: Math.min(w.end, newEnd), start: Math.min(w.start, newEnd - 0.05) })),
        };
      }
      return next;
    });
    setDirty(true);
    setSelected((s) => Math.min(s + 1, lines.length - 1));
  }, [selected, songTime, dragFollowing, lines.length]);

  const setSinger = useCallback((idx: number, singer: number) => {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, singer } : l)));
    setDirty(true);
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.code === "Space") {
        e.preventDefault();
        if (isPlaying) markSelected();
        else onTogglePlay();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelected((s) => Math.min(s + 1, lines.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelected((s) => Math.max(0, s - 1));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        moveLine(selected, -0.1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        moveLine(selected, 0.1);
      } else if (e.key.toLowerCase() === "a") {
        setSinger(selected, 1);
      } else if (e.key.toLowerCase() === "b") {
        setSinger(selected, 2);
      } else if (e.key.toLowerCase() === "t") {
        setSinger(selected, 0);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const l = lines[selected];
        if (l) onSeek(Math.max(0, l.start + offset - 2));
      } else if (e.key.toLowerCase() === "p") {
        onTogglePlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, isPlaying, markSelected, moveLine, setSinger, selected, lines, onSeek, onTogglePlay, offset]);

  // keep the selected row visible
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${selected}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  if (!open || !song) return null;

  const playingIdx = lines.findIndex((l, i) => {
    const nextStart = i + 1 < lines.length ? lines[i + 1].start : Infinity;
    return songTime >= l.start && songTime < Math.max(l.end, Math.min(nextStart, l.start + 0.5));
  });
  const hasDuet = lines.some((l) => (l.singer ?? 0) > 0);

  async function save() {
    if (!song) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/songs/${song.id}/lyrics/timed`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lines, duet_names: hasDuet ? duetNames : [] }),
      });
      if (res.ok) {
        onSaved(await res.json());
        setDirty(false);
        onClose();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-3xl max-h-[92vh] flex flex-col rounded-2xl bg-slate-900 border border-white/15 shadow-2xl">
        <div className="flex items-center justify-between p-4 border-b border-white/10">
          <div className="min-w-0">
            <h3 className="font-bold text-white flex items-center gap-2">
              <Keyboard className="w-4 h-4 text-cyan-300" /> Sincronizar letra a mano
            </h3>
            <p className="text-xs text-slate-400 truncate">{song.title}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!dirty || window.confirm("¿Salir sin guardar los cambios?")) onClose();
            }}
            className="p-1 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-3 border-b border-white/10 text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-slate-300">
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 font-mono">Espacio</kbd> marca inicio</span>
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 font-mono">← →</kbd> ±0,1 s</span>
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 font-mono">↑ ↓</kbd> elegir línea</span>
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 font-mono">A B T</kbd> dueto</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onTogglePlay}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-bold cursor-pointer"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {isPlaying ? "Pausa" : "Reproducir"}
            </button>
            <button
              type="button"
              disabled={!isPlaying}
              onClick={markSelected}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black cursor-pointer disabled:opacity-40"
            >
              MARCAR línea {selected + 1}
            </button>
            <span className="font-mono text-slate-300 tabular-nums">{fmt(Math.max(0, songTime))}</span>
            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input type="checkbox" checked={dragFollowing} onChange={(e) => setDragFollowing(e.target.checked)} />
              Arrastrar las siguientes
            </label>
          </div>
          {hasDuet && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-400">Nombres del dueto:</span>
              <input
                value={duetNames[0]}
                onChange={(e) => {
                  setDuetNames([e.target.value, duetNames[1]]);
                  setDirty(true);
                }}
                placeholder="Cantante A"
                className="w-32 rounded-lg bg-slate-950 border border-cyan-400/30 px-2 py-1 text-cyan-200"
              />
              <input
                value={duetNames[1]}
                onChange={(e) => {
                  setDuetNames([duetNames[0], e.target.value]);
                  setDirty(true);
                }}
                placeholder="Cantante B"
                className="w-32 rounded-lg bg-slate-950 border border-pink-400/30 px-2 py-1 text-pink-200"
              />
            </div>
          )}
        </div>

        <div ref={listRef} className="flex-1 overflow-y-auto p-2 space-y-1">
          {lines.length === 0 && (
            <p className="text-center text-slate-500 py-10 text-sm">
              Esta canción no tiene letra todavía. Pegala primero desde "Editar Letra".
            </p>
          )}
          {lines.map((l, idx) => (
            <div
              key={idx}
              data-idx={idx}
              onClick={() => setSelected(idx)}
              className={`flex items-center gap-2 px-2 py-1.5 rounded-xl cursor-pointer text-sm ${
                idx === selected ? "bg-violet-600/25 border border-violet-400/50" : "border border-transparent hover:bg-white/5"
              } ${idx === playingIdx ? "ring-1 ring-cyan-400/60" : ""}`}
            >
              <span className="w-6 text-right text-[11px] text-slate-500 tabular-nums">{idx + 1}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSeek(Math.max(0, l.start + offset - 2));
                }}
                className="font-mono text-[11px] text-cyan-300 hover:underline tabular-nums w-16 text-left"
                title="Escuchar desde 2 s antes"
              >
                {fmt(l.start)}
              </button>
              <span className="flex-1 min-w-0 truncate text-slate-100">{l.text}</span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    moveLine(idx, -0.1);
                  }}
                  className="p-1 rounded-lg bg-white/5 hover:bg-white/10 cursor-pointer"
                  title="0,1 s antes"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    moveLine(idx, 0.1);
                  }}
                  className="p-1 rounded-lg bg-white/5 hover:bg-white/10 cursor-pointer"
                  title="0,1 s después"
                >
                  <Plus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSinger(idx, ((l.singer ?? 0) + 1) % 3);
                  }}
                  className={`w-14 py-0.5 rounded-lg text-[11px] font-bold cursor-pointer ${SINGER_STYLE[l.singer ?? 0]}`}
                  title="Quién canta esta línea (dueto)"
                >
                  {SINGER_LABEL[l.singer ?? 0]}
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between gap-2 p-4 border-t border-white/10">
          <p className="text-[11px] text-slate-500">
            Tip: marcá apenas empieza a cantar la primera sílaba. Los tiempos de cada palabra se mueven con la línea.
          </p>
          <button
            type="button"
            disabled={saving || !dirty}
            onClick={() => void save()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold cursor-pointer disabled:opacity-40"
          >
            <Save className="w-4 h-4" /> {saving ? "Guardando..." : "Guardar"}
          </button>
        </div>
      </div>
    </div>
  );
}
