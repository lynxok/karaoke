import type { SectionKind, SongSection } from "../types/karaoke";

interface SectionTimelineProps {
  sections: SongSection[];
  duration: number;
  currentTime: number;
  onSeek: (time: number) => void;
}

const KIND_COLORS: Record<SectionKind, string> = {
  intro: "bg-slate-600/80 hover:bg-slate-500",
  verse: "bg-sky-500/70 hover:bg-sky-400",
  chorus: "bg-violet-500/85 hover:bg-violet-400",
  instrumental: "bg-amber-500/75 hover:bg-amber-400",
  bridge: "bg-teal-500/75 hover:bg-teal-400",
  outro: "bg-slate-600/80 hover:bg-slate-500",
};

const KIND_BADGE: Record<SectionKind, string> = {
  intro: "bg-slate-700 text-slate-200 border-slate-500/40",
  verse: "bg-sky-500/20 text-sky-300 border-sky-400/40",
  chorus: "bg-violet-500/25 text-violet-200 border-violet-400/50",
  instrumental: "bg-amber-500/20 text-amber-300 border-amber-400/40",
  bridge: "bg-teal-500/20 text-teal-300 border-teal-400/40",
  outro: "bg-slate-700 text-slate-200 border-slate-500/40",
};

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

export function SectionTimeline({ sections, duration, currentTime, onSeek }: SectionTimelineProps) {
  const total = Math.max(1, duration);
  const activeIdx = sections.findIndex((s) => currentTime >= s.start && currentTime < s.end);
  const currentSec = activeIdx >= 0 ? sections[activeIdx] : null;
  const nextSec = activeIdx >= 0 && activeIdx + 1 < sections.length ? sections[activeIdx + 1] : null;
  const timeToNext = nextSec ? Math.max(0, Math.ceil(nextSec.start - currentTime)) : 0;

  return (
    <div className="flex flex-col gap-2 px-4 pt-3 pb-2 bg-slate-950/80 backdrop-blur-md border-b border-white/10 z-20">
      <div className="flex items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          {currentSec ? (
            <span
              className={`px-2.5 py-0.5 rounded-full border font-bold tracking-wide uppercase ${KIND_BADGE[currentSec.kind]}`}
            >
              {currentSec.label}
            </span>
          ) : (
            <span className="px-2.5 py-0.5 rounded-full border border-white/10 bg-white/5 text-slate-400 font-semibold uppercase">
              Listo
            </span>
          )}
          {nextSec && (
            <span className="text-slate-400 truncate">
              Sigue: <strong className="text-slate-200">{nextSec.label}</strong> en {timeToNext}s
            </span>
          )}
        </div>
        <div className="font-mono text-slate-300 shrink-0">
          {fmtTime(currentTime)} <span className="text-slate-500">/</span> {fmtTime(duration)}
        </div>
      </div>

      <div className="relative h-3 w-full rounded-full bg-slate-800/90 overflow-hidden flex gap-0.5 p-0.5">
        {sections.length > 0 ? (
          sections.map((sec, idx) => {
            const widthPct = Math.max(1.5, ((sec.end - sec.start) / total) * 100);
            const isActive = idx === activeIdx;
            return (
              <button
                key={`${sec.label}-${idx}`}
                type="button"
                title={`${sec.label} (${fmtTime(sec.start)})`}
                onClick={() => onSeek(sec.start)}
                style={{ width: `${widthPct}%` }}
                className={`h-full rounded-full transition-all cursor-pointer ${KIND_COLORS[sec.kind]} ${
                  isActive ? "ring-2 ring-white brightness-125" : "opacity-65"
                }`}
              />
            );
          })
        ) : (
          <div
            className="h-full rounded-full bg-violet-500/80 transition-all"
            style={{ width: `${Math.min(100, (currentTime / total) * 100)}%` }}
          />
        )}

        {/* Playhead needle */}
        <div
          className="pointer-events-none absolute top-0 bottom-0 w-1 bg-white shadow-[0_0_8px_#fff]"
          style={{ left: `calc(${Math.min(100, (currentTime / total) * 100)}% - 2px)` }}
        />
      </div>
    </div>
  );
}
