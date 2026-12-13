import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Mic, Sparkles } from "lucide-react";
import type { MicDeviceInfo, MicPitchSample } from "../audio/micPitchTracker";
import type { LyricLine, LyricWord, SongRecord } from "../types/karaoke";
import { PitchLane } from "./PitchLane";

// Duet colours: 0 = everyone, 1 = singer A, 2 = singer B
const DUET_FILL = ["#22d3ee", "#22d3ee", "#f472b6"];
const DUET_BOTH = "#fbbf24";

interface WordRect {
  left: number;
  width: number;
  centerX: number;
  top: number;
}

function computeBallPose(
  words: LyricWord[],
  rects: WordRect[],
  t: number
): { visible: boolean; x: number; y: number; scaleX: number; scaleY: number } {
  const n = Math.min(words.length, rects.length);
  if (n === 0) return { visible: false, x: 0, y: 0, scaleX: 1, scaleY: 1 };

  const w0 = words[0];
  // Pre-word drop-in
  if (t >= w0.start - 0.55 && t < w0.start) {
    const u = Math.max(0, Math.min(1, (t - (w0.start - 0.55)) / 0.55));
    const arc = 30 * (1 - u) * (1 - u);
    return {
      visible: true,
      x: rects[0].centerX,
      y: rects[0].top - 16 - arc,
      scaleX: 1,
      scaleY: 1,
    };
  }

  for (let k = 0; k < n; k++) {
    const wk = words[k];
    const rk = rects[k];
    const dur = Math.max(0.1, wk.end - wk.start);

    if (k < n - 1) {
      const tNext = Math.max(wk.start + 0.08, words[k + 1].start);
      if (t >= wk.start && t < tNext) {
        const tLaunch = wk.start + Math.min(0.14, dur * 0.32);
        if (t < tLaunch) {
          const c = (t - wk.start) / Math.max(0.04, tLaunch - wk.start);
          const squash = Math.sin(c * Math.PI) * 0.22;
          return {
            visible: true,
            x: rk.centerX,
            y: rk.top - 14,
            scaleX: 1 + squash,
            scaleY: 1 - squash * 0.85,
          };
        }
        const u = Math.max(0, Math.min(1, (t - tLaunch) / Math.max(0.06, tNext - tLaunch)));
        const rNext = rects[k + 1];
        const x = rk.centerX + (rNext.centerX - rk.centerX) * u;
        const baseTop = rk.top + (rNext.top - rk.top) * u;
        const dist = Math.abs(rNext.centerX - rk.centerX);
        const peak = Math.min(42, Math.max(20, dist * 0.22));
        const arc = 4 * u * (1 - u) * peak;
        const apex = 4 * u * (1 - u);
        return {
          visible: true,
          x,
          y: baseTop - 15 - arc,
          scaleX: 1 - 0.06 * apex,
          scaleY: 1 + 0.08 * apex,
        };
      }
    } else if (t >= wk.start && t <= wk.end + 0.25) {
      const u = Math.max(0, Math.min(1, (t - wk.start) / dur));
      const x = rk.left + rk.width * (0.25 + 0.5 * u);
      const hop = Math.sin(Math.min(1, u * 1.4) * Math.PI) * 14;
      return {
        visible: true,
        x,
        y: rk.top - 15 - hop,
        scaleX: 1,
        scaleY: 1,
      };
    }
  }

  return { visible: false, x: 0, y: 0, scaleX: 1, scaleY: 1 };
}

interface KaraokeStageProps {
  song: SongRecord | null;
  currentTime: number;
  isPlaying: boolean;
  showVideoBg: boolean;
  micEnabled: boolean;
  micSample: MicPitchSample | null;
  micDevices: MicDeviceInfo[];
  activeMicId: string;
  activeMicLabel: string;
  monitorVolume: number;
  score: number;
  streak: number;
  tvCleanMode?: boolean;
  /** Show the SingStar-style melody lane (target notes + singer trail). */
  showPitchLane?: boolean;
  pitchSemitones?: number;
  activeSingers?: string;
  onSeek: (time: number) => void;
  onOpenLibrary: () => void;
  onSelectMicDevice: (deviceId: string) => void;
  onMonitorVolumeChange: (vol: number) => void;
}

export function KaraokeStage({
  song,
  currentTime,
  isPlaying,
  showVideoBg,
  micEnabled,
  micSample,
  micDevices,
  activeMicId,
  activeMicLabel,
  monitorVolume,
  score,
  streak,
  tvCleanMode = false,
  showPitchLane = false,
  pitchSemitones = 0,
  activeSingers = "",
  onSeek,
  onOpenLibrary,
  onSelectMicDevice,
  onMonitorVolumeChange,
}: KaraokeStageProps) {
  const [micPanelOpen, setMicPanelOpen] = useState(false);
  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLDivElement>(null);
  const activeWordsRef = useRef<HTMLDivElement>(null);
  const wordElsRef = useRef<(HTMLSpanElement | null)[]>([]);
  const rectsRef = useRef<WordRect[]>([]);
  const videoRef = useRef<HTMLVideoElement>(null);

  // currentTime already is the *heard* time (latency compensated by the engine). A small visual
  // lead lets the wipe start right as the syllable is sung instead of a frame late.
  const VISUAL_LEAD_SEC = 0.05;
  const effectiveTime = song
    ? currentTime + VISUAL_LEAD_SEC - (song.lyric_offset_sec || 0)
    : currentTime + VISUAL_LEAD_SEC;
  const lyrics: LyricLine[] = song?.lyrics ?? [];
  const isDuet = lyrics.some((l) => (l.singer ?? 0) > 0);
  const duetNames = useMemo(() => {
    const fromSong = song?.duet_names ?? [];
    if (fromSong.some((n) => n.trim())) return [fromSong[0] || "A", fromSong[1] || "B"];
    const parts = activeSingers.split(/\s*(?:&|,|\+|\sy\s|\sY\s)\s*/).filter(Boolean);
    return parts.length >= 2 ? [parts[0], parts[1]] : ["A", "B"];
  }, [song?.duet_names, activeSingers]);
  const fillFor = (line: LyricLine) => (isDuet && (line.singer ?? 0) === 0 ? DUET_BOTH : DUET_FILL[line.singer ?? 0]);

  const activeIdx = lyrics.findIndex((ln, i) => {
    const nextStart = i + 1 < lyrics.length ? lyrics[i + 1].start : Infinity;
    const endCap = Math.min(ln.end + 0.35, nextStart - 0.04);
    return effectiveTime >= ln.start - 0.08 && effectiveTime < Math.max(ln.start + 0.12, endCap);
  });
  const nextIdx =
    activeIdx >= 0
      ? activeIdx + 1
      : lyrics.findIndex((ln) => ln.start > effectiveTime);

  const nextLine = nextIdx >= 0 && nextIdx < lyrics.length ? lyrics[nextIdx] : null;
  const gapToNext = nextLine ? nextLine.start - effectiveTime : 999;
  const prevLineEnd = nextIdx > 0 ? lyrics[nextIdx - 1].end : 0;
  const totalSilenceGap = nextLine ? nextLine.start - prevLineEnd : 0;
  const showCountdown =
    activeIdx < 0 &&
    nextLine !== null &&
    totalSilenceGap >= 7.5 &&
    gapToNext > 0 &&
    gapToNext <= 3.5;
  const countNum = Math.ceil(gapToNext);

  // Measure word boxes for active line (for 60 FPS bouncing ball)
  useLayoutEffect(() => {
    const container = activeWordsRef.current;
    if (!container || activeIdx < 0) {
      rectsRef.current = [];
      return;
    }
    const measure = () => {
      const wordsCount = lyrics[activeIdx]?.words?.length ?? 0;
      const next: WordRect[] = [];
      for (let i = 0; i < wordsCount; i++) {
        const el = wordElsRef.current[i];
        if (!el) continue;
        next.push({
          left: el.offsetLeft,
          width: el.offsetWidth,
          centerX: el.offsetLeft + el.offsetWidth / 2,
          top: el.offsetTop,
        });
      }
      rectsRef.current = next;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
  }, [activeIdx, lyrics]);

  const ballPose = useMemo(() => {
    if (activeIdx < 0) return { visible: false, x: 0, y: 0, scaleX: 1, scaleY: 1 };
    const activeWords = lyrics[activeIdx]?.words ?? [];
    return computeBallPose(activeWords, rectsRef.current, effectiveTime);
  }, [activeIdx, lyrics, effectiveTime]);

  // Keep internal container centered on active line (never window.scrollIntoView)
  useEffect(() => {
    const box = scrollBoxRef.current;
    const el = activeLineRef.current;
    if (!box || !el) return;
    const targetTop = el.offsetTop - box.offsetTop - box.clientHeight * 0.38 + el.clientHeight / 2;
    box.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [activeIdx]);

  // Sync optional muted YouTube background video
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !song?.tracks?.video || !showVideoBg) return;
    if (Math.abs(vid.currentTime - currentTime) > 0.35) {
      vid.currentTime = currentTime;
    }
    if (isPlaying && vid.paused) {
      void vid.play().catch(() => {});
    } else if (!isPlaying && !vid.paused) {
      vid.pause();
    }
  }, [currentTime, isPlaying, showVideoBg, song?.tracks?.video]);

  if (!song) {
    return (
      <div className="relative flex-1 flex flex-col items-center justify-center p-8 text-center bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950">
        <div className="max-w-lg space-y-5">
          <div className="mx-auto w-20 h-20 rounded-3xl bg-violet-600/20 border border-violet-500/30 flex items-center justify-center text-violet-300 shadow-[0_0_40px_rgba(139,92,246,0.25)]">
            <Sparkles className="w-10 h-10" />
          </div>
          <h1 className="text-4xl font-black tracking-tight text-white">LYNX Karaoke</h1>
          <p className="text-slate-400 text-lg">
            Buscá cualquier canción de YouTube o subí tu MP3/MP4. La app separa la voz en tu PC y sincroniza la letra palabra por palabra.
          </p>
          <button
            type="button"
            onClick={onOpenLibrary}
            className="px-6 py-3.5 rounded-2xl bg-violet-600 hover:bg-violet-500 text-white font-bold text-base shadow-lg shadow-violet-600/30 transition cursor-pointer"
          >
            Buscar canción en YouTube
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-0 overflow-hidden bg-slate-950 select-none">
      {/* Optional Background Video */}
      {showVideoBg && song.tracks?.video ? (
        <video
          ref={videoRef}
          src={song.tracks.video}
          muted
          playsInline
          className="absolute inset-0 w-full h-full object-cover opacity-35 scale-105 blur-[1px]"
        />
      ) : (
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,_rgba(124,58,237,0.18)_0%,_rgba(2,6,23,0.98)_70%)]" />
      )}
      <div className="absolute inset-0 bg-slate-950/55" />

      {/* Live Mic Pitch HUD */}
      {micEnabled && (
        <div className="absolute top-4 right-4 z-20 flex flex-col gap-2 w-64 p-3 rounded-2xl bg-slate-900/90 border border-white/15 backdrop-blur-md shadow-xl">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Mic
                className={`w-5 h-5 shrink-0 ${
                  micSample?.rating === "perfect"
                    ? "text-emerald-400 animate-pulse"
                    : micSample?.rating === "good"
                    ? "text-amber-300"
                    : (micSample?.level ?? 0) > 0.08
                    ? "text-cyan-300"
                    : "text-slate-400"
                }`}
              />
              <div className="min-w-0">
                <div className="text-xs font-bold text-white truncate">
                  {micSample?.noteName ? (
                    <>
                      Nota: <span className="text-cyan-300">{micSample.noteName}</span>{" "}
                      {micSample.centsDiff !== null && (
                        <span className="text-[11px] font-semibold text-slate-300">
                          {micSample.rating === "perfect"
                            ? "¡Afinado!"
                            : micSample.centsDiff > 0
                            ? "↓ Bajá"
                            : "↑ Subí"}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-slate-400">Escuchando...</span>
                  )}
                </div>
                <div className="text-[10px] text-slate-400 truncate">{activeMicLabel || "Micrófono"}</div>
              </div>
            </div>

            <div className="text-right shrink-0">
              <div className="text-[10px] text-slate-400 uppercase tracking-wider">Puntaje</div>
              <div className="text-base font-black text-white tabular-nums leading-tight">
                {score} <span className="text-[11px] font-semibold text-violet-300">×{streak}</span>
              </div>
            </div>
          </div>

          {/* Live VU Level Meter */}
          <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-emerald-400 to-amber-300 transition-all duration-75"
              style={{ width: `${Math.round((micSample?.level ?? 0) * 100)}%` }}
            />
          </div>

          <button
            type="button"
            onClick={() => setMicPanelOpen((v) => !v)}
            className="flex items-center justify-between text-[11px] text-slate-400 hover:text-white cursor-pointer pt-0.5"
          >
            <span>Configurar micrófono / eco</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${micPanelOpen ? "rotate-180" : ""}`} />
          </button>

          {micPanelOpen && (
            <div className="pt-2 border-t border-white/10 space-y-2.5 text-xs">
              <div>
                <label className="block text-[10px] text-slate-400 mb-1">Entrada de micrófono</label>
                <select
                  value={activeMicId}
                  onChange={(e) => onSelectMicDevice(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-white/10 px-2 py-1.5 text-[11px] text-white"
                >
                  {micDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 mb-1">
                  <span>Escuchar mi voz (Monitor + Eco)</span>
                  <span className="font-mono text-slate-200">{Math.round(monitorVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(monitorVolume * 100)}
                  onChange={(e) => onMonitorVolumeChange(Number(e.target.value) / 100)}
                  className="w-full accent-emerald-400 cursor-pointer"
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3-2-1 Entry Countdown */}
      {showCountdown && (
        <div className="absolute top-6 left-1/2 -translate-x-1/2 z-20 flex items-center gap-3 px-5 py-2.5 rounded-full bg-violet-600/90 text-white font-black shadow-[0_0_25px_rgba(139,92,246,0.6)] animate-bounce">
          <span className="text-2xl tabular-nums">{countNum}</span>
          <span className="text-sm uppercase tracking-wider opacity-90">¡Preparate!</span>
        </div>
      )}

      {/* Melody lane (SingStar style) */}
      {showPitchLane && (song.vocal_pitch?.length ?? 0) > 20 && (
        <div
          className={`absolute top-3 left-4 md:left-10 z-[15] h-24 md:h-28 rounded-2xl bg-slate-950/85 backdrop-blur-sm border border-white/10 overflow-hidden pointer-events-none ${
            micEnabled ? "right-72" : "right-4 md:right-10"
          }`}
        >
          <PitchLane
            contour={song.vocal_pitch}
            time={effectiveTime}
            semitones={pitchSemitones}
            micSample={micEnabled ? micSample : null}
          />
        </div>
      )}

      {/* Duet legend */}
      {isDuet && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 text-xs font-black uppercase tracking-wider">
          <span className="px-3 py-1 rounded-full bg-cyan-500/20 border border-cyan-400/40 text-cyan-200">{duetNames[0]}</span>
          <span className="px-3 py-1 rounded-full bg-pink-500/20 border border-pink-400/40 text-pink-200">{duetNames[1]}</span>
          <span className="px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200">Todos</span>
        </div>
      )}

      {/* Teleprompter Lyrics */}
      <div
        ref={scrollBoxRef}
        className={`relative z-10 h-full overflow-y-auto px-6 md:px-16 ${
          showPitchLane && (song.vocal_pitch?.length ?? 0) > 20 ? "pt-36 md:pt-40" : "pt-24"
        } pb-24 flex flex-col items-center gap-7`}
      >
        {lyrics.length === 0 ? (
          <div className="my-auto text-center space-y-2 max-w-md">
            <p className="text-2xl font-bold text-slate-300">
              {tvCleanMode
                ? "🎶 Música en curso..."
                : song.status === "done"
                ? "Sin letra detectada en esta pista"
                : song.stage_label}
            </p>
            {!tvCleanMode && (
              <p className="text-sm text-slate-400">
                {song.status === "done"
                  ? "Podés pegar la letra manualmente desde el botón 'Editar Letra'."
                  : "Podés ir cantando con la pista mientras terminamos."}
              </p>
            )}
          </div>
        ) : (
          lyrics.map((line, idx) => {
            const isActive = idx === activeIdx;
            const isPast = activeIdx >= 0 ? idx < activeIdx : line.end < effectiveTime;
            const isNext = idx === nextIdx;

            return (
              <div
                key={`${idx}-${line.start}`}
                ref={isActive ? activeLineRef : undefined}
                onClick={() => onSeek(Math.max(0, line.start + (song.lyric_offset_sec || 0)))}
                className={`max-w-4xl text-center cursor-pointer transition-all duration-300 ${
                  isActive
                    ? "scale-105 opacity-100"
                    : isNext
                    ? "opacity-80 scale-100"
                    : isPast
                    ? "opacity-30 scale-95"
                    : "opacity-45 scale-95"
                }`}
              >
                <div
                  ref={isActive ? activeWordsRef : undefined}
                  className={`relative flex flex-wrap justify-center gap-x-3 gap-y-1 leading-tight ${
                    isActive
                      ? "pt-7 text-3xl sm:text-4xl md:text-5xl font-black tracking-tight"
                      : "text-xl sm:text-2xl md:text-3xl font-bold"
                  }`}
                >
                  {isActive && ballPose.visible && (
                    <div
                      aria-hidden="true"
                      style={{
                        left: 0,
                        top: 0,
                        transform: `translate3d(${ballPose.x - 9}px, ${ballPose.y}px, 0) scale(${ballPose.scaleX}, ${ballPose.scaleY})`,
                      }}
                      className="pointer-events-none absolute z-20 w-4 h-4 md:w-[18px] md:h-[18px] rounded-full bg-gradient-to-br from-white via-cyan-300 to-cyan-500 shadow-[0_0_18px_#22d3ee,0_0_6px_#ffffff] will-change-transform"
                    />
                  )}
                  {line.words && line.words.length > 0 ? (
                    line.words.map((w, wIdx) => {
                      const dur = Math.max(0.08, w.end - w.start);
                      const pct = isActive
                        ? Math.max(0, Math.min(100, ((effectiveTime - w.start) / dur) * 100))
                        : isPast
                        ? 100
                        : 0;
                      const isWordNow = isActive && effectiveTime >= w.start && effectiveTime <= w.end;

                      return (
                        <span
                          key={`${wIdx}-${w.start}`}
                          ref={
                            isActive
                              ? (el) => {
                                  wordElsRef.current[wIdx] = el;
                                }
                              : undefined
                          }
                          style={{
                            backgroundImage: `linear-gradient(90deg, ${fillFor(line)} ${pct}%, ${
                              isDuet && (line.singer ?? 0) === 2 ? "rgba(251,207,232,0.45)" : "rgba(255,255,255,0.35)"
                            } ${pct}%)`,
                            backgroundClip: "text",
                            WebkitBackgroundClip: "text",
                            WebkitTextFillColor: "transparent",
                          }}
                          className={`inline-block transition-transform duration-100 ${
                            isWordNow ? "scale-110 drop-shadow-[0_0_12px_rgba(34,211,238,0.55)]" : ""
                          }`}
                        >
                          {w.word}
                        </span>
                      );
                    })
                  ) : (
                    <span style={isActive ? { color: fillFor(line) } : undefined} className={isActive ? "" : "text-white/75"}>
                      {line.text}
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
