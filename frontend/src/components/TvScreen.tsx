import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mic, Music, Sparkles, Trophy, Volume2 } from "lucide-react";
import { KaraokeAudioEngine } from "../audio/karaokeAudioEngine";
import { usePartySync, type RemoteCommand } from "../sync/usePartySync";
import type { SongRecord } from "../types/karaoke";
import { KaraokeStage } from "./KaraokeStage";
import { QrCode } from "./QrCode";
import { buildWifiQr, type GuestWifi } from "../wifi";

function playChime() {
  try {
    const ctx = new AudioContext();
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      const t0 = ctx.currentTime + i * 0.09;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.exponentialRampToValueAtTime(0.14, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.38);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.4);
    });
    window.setTimeout(() => void ctx.close(), 1200);
  } catch {
    // autoplay blocked before user gesture
  }
}

function fmtTvTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, "0")}`;
}

export function TvScreen() {
  const [songs, setSongs] = useState<SongRecord[]>([]);
  const [syncedTime, setSyncedTime] = useState(0);
  const [tvAudioBlocked, setTvAudioBlocked] = useState(false);
  const [guestUrl, setGuestUrl] = useState<string>("");
  const [guestEnabled, setGuestEnabled] = useState(true);
  const [guestWifi, setGuestWifi] = useState<GuestWifi | null>(null);

  useEffect(() => {
    void fetch("/api/network-info")
      .then((r) => r.json())
      .then((d) => setGuestUrl(d.guest_url ?? ""))
      .catch(() => {});
    const loadGuest = () =>
      void fetch("/api/guest/info")
        .then((r) => r.json())
        .then((d) => {
          setGuestEnabled(Boolean(d.enabled));
          setGuestWifi(d.wifi ?? null);
        })
        .catch(() => {});
    loadGuest();
    const t = window.setInterval(loadGuest, 15000);
    return () => window.clearInterval(t);
  }, []);

  const engineRef = useRef<KaraokeAudioEngine | null>(null);
  if (!engineRef.current) engineRef.current = new KaraokeAudioEngine();

  const lastModeRef = useRef<string>("lobby");

  const handleSongUpdated = useCallback((updated: SongRecord) => {
    setSongs((prev) => {
      const idx = prev.findIndex((s) => s.id === updated.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = updated;
        return next;
      }
      return [updated, ...prev];
    });
  }, []);

  const handleRemoteCmd = (cmd: RemoteCommand) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (cmd.action === "play") {
      void engine.play().then(() => setTvAudioBlocked(false)).catch(() => setTvAudioBlocked(true));
    } else if (cmd.action === "pause") {
      engine.pause();
    } else if (cmd.action === "seek" && typeof cmd.time === "number") {
      engine.seek(cmd.time);
    } else if (cmd.action === "restart") {
      void engine.restart().then(() => setTvAudioBlocked(false)).catch(() => setTvAudioBlocked(true));
    } else if (cmd.action === "handover") {
      if (typeof cmd.time === "number") engine.seek(cmd.time);
      if (cmd.play) {
        void engine.play().then(() => setTvAudioBlocked(false)).catch(() => setTvAudioBlocked(true));
      } else {
        engine.pause();
      }
    }
  };

  const { party, live, broadcastClock, computeSyncedTime } = usePartySync(
    "tv",
    handleRemoteCmd,
    handleSongUpdated
  );

  // Poll songs catalog when active song or queue changes
  useEffect(() => {
    const load = () => {
      void fetch("/api/songs")
        .then((r) => (r.ok ? r.json() : []))
        .then((list: SongRecord[]) => setSongs(list))
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 3000);
    return () => window.clearInterval(timer);
  }, [live.active_song_id, party.queue.length]);

  const songMap = useMemo(() => {
    const m = new Map<string, SongRecord>();
    songs.forEach((s) => m.set(s.id, s));
    return m;
  }, [songs]);

  const activeSong = live.active_song_id ? songMap.get(live.active_song_id) ?? null : null;

  // Chime on calling or celebration transitions
  useEffect(() => {
    if (live.tv_mode !== lastModeRef.current) {
      if (live.tv_mode === "calling" || live.tv_mode === "celebration") {
        playChime();
      }
      lastModeRef.current = live.tv_mode;
    }
  }, [live.tv_mode]);

  // If TV is the audio host, load tracks and apply mixer settings
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (live.audio_output !== "tv") {
      engine.pause();
      setTvAudioBlocked(false);
      return;
    }
    if (!activeSong?.tracks) return;
    const bestInst =
      live.stem_mode === "instant_dsp"
        ? activeSong.tracks.original
        : activeSong.tracks.instrumental ||
          activeSong.tracks.instrumental_preview ||
          activeSong.tracks.original;
    engine.loadTracks(bestInst, activeSong.tracks.vocals ?? null, true, activeSong.id);
    engine.setGuideVolume(live.guide_volume);
    engine.setStemMode(live.stem_mode);
    engine.setPitchSemitones(live.pitch_semitones);
  }, [
    live.audio_output,
    live.stem_mode,
    live.guide_volume,
    live.pitch_semitones,
    activeSong?.id,
    activeSong?.tracks?.instrumental,
    activeSong?.tracks?.instrumental_preview,
    activeSong?.tracks?.original,
    activeSong?.tracks?.vocals,
  ]);

  // 60 FPS sync loop
  useEffect(() => {
    let raf = 0;
    let lastPush = 0;
    const tick = () => {
      if (live.audio_output === "tv" && engineRef.current) {
        const eng = engineRef.current;
        const t = eng.heardTime;
        setSyncedTime(t);
        const now = performance.now();
        if (now - lastPush > 250) {
          lastPush = now;
          broadcastClock({ is_playing: !eng.paused, song_time: t });
        }
      } else {
        setSyncedTime(computeSyncedTime());
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [live.audio_output, broadcastClock, computeSyncedTime]);

  const nextInQueue = party.queue[0] ?? null;
  const nextSong = nextInQueue ? songMap.get(nextInQueue.song_id) ?? null : null;

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen().catch(() => {});
    } else {
      void document.exitFullscreen().catch(() => {});
    }
  };

  const activeSec = activeSong?.sections.find((s) => syncedTime >= s.start && syncedTime < s.end) ?? null;
  const pctDone = activeSong?.duration ? Math.min(100, (syncedTime / Math.max(1, activeSong.duration)) * 100) : 0;

  return (
    <div
      onDoubleClick={toggleFullscreen}
      className="h-screen w-screen flex flex-col bg-slate-950 text-white overflow-hidden relative select-none"
    >
      {/* Audio unlock banner if Smart TV is set as audio host */}
      {tvAudioBlocked && live.audio_output === "tv" && (
        <button
          type="button"
          onClick={() =>
            void engineRef.current?.play().then(() => setTvAudioBlocked(false)).catch(() => {})
          }
          className="fixed top-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-6 py-3 rounded-full bg-amber-500 text-slate-950 font-black shadow-2xl animate-bounce cursor-pointer"
        >
          <Volume2 className="w-5 h-5" />
          Hacé clic acá para habilitar el sonido en este TV
        </button>
      )}

      {/* STATE 1: SINGING */}
      {live.tv_mode === "singing" && activeSong && (
        <>
          <div className="flex items-center justify-between gap-4 px-6 py-3 bg-slate-950/90 border-b border-white/10">
            <div className="flex items-center gap-3 min-w-0">
              <span className="px-3.5 py-1 rounded-full bg-violet-600/30 border border-violet-400/40 text-violet-200 text-xs font-black uppercase tracking-wider shrink-0">
                🎤 {live.active_singers || "Escenario Libre"}
              </span>
              <span className="font-bold text-white text-lg truncate">{activeSong.title}</span>
              {activeSong.artist && (
                <span className="text-slate-400 text-sm truncate">— {activeSong.artist}</span>
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0 text-xs">
              {nextInQueue && (
                <span className="px-3 py-1 rounded-full bg-white/5 border border-white/10 text-slate-200 font-semibold">
                  ⏭ Sigue: <strong className="text-cyan-300 uppercase">{nextInQueue.singers}</strong>
                </span>
              )}
              {live.live_mic_score > 0 && (
                <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 font-black">
                  <Mic className="w-3.5 h-3.5" />
                  {live.live_mic_score} pts
                </div>
              )}
              <span className="font-mono text-sm text-slate-300 tabular-nums">
                {fmtTvTime(syncedTime)} / {fmtTvTime(activeSong.duration)}
              </span>
            </div>
          </div>

          {/* Clean Party Progress Bar */}
          <div className="flex items-center gap-3 px-6 py-1.5 bg-slate-950/75 border-b border-white/5 text-[11px]">
            {activeSec && (
              <span className="px-2 py-0.5 rounded-full bg-violet-500/20 text-violet-200 font-bold uppercase tracking-wider shrink-0">
                {activeSec.label}
              </span>
            )}
            <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-violet-500 to-cyan-400 transition-all duration-150"
                style={{ width: `${pctDone}%` }}
              />
            </div>
          </div>

          {/* Main Stage */}
          <KaraokeStage
            song={activeSong}
            currentTime={syncedTime}
            isPlaying={live.is_playing}
            showVideoBg={live.show_video_bg}
            micEnabled={false}
            micSample={null}
            micDevices={[]}
            activeMicId=""
            activeMicLabel=""
            monitorVolume={0}
            score={live.live_mic_score}
            streak={0}
            tvCleanMode={true}
            showPitchLane={live.show_pitch_lane !== false}
            pitchSemitones={live.pitch_semitones}
            activeSingers={live.active_singers}
            onSeek={() => {}}
            onOpenLibrary={() => {}}
            onSelectMicDevice={() => {}}
            onMonitorVolumeChange={() => {}}
          />

          {/* Venue Corner Watermark */}
          {party.venue_logo_url ? (
            <img
              src={party.venue_logo_url}
              alt=""
              className="pointer-events-none fixed bottom-5 right-6 z-30 h-12 md:h-16 w-auto max-w-[200px] object-contain opacity-80 drop-shadow-[0_2px_12px_rgba(0,0,0,0.85)]"
            />
          ) : party.venue_name ? (
            <div className="pointer-events-none fixed bottom-5 right-6 z-30 px-3 py-1 rounded-xl bg-black/40 border border-white/10 text-xs font-black tracking-wider text-white/75 uppercase">
              {party.venue_name}
            </div>
          ) : null}
        </>
      )}

      {/* STATE 2: CALLING NEXT SINGER */}
      {live.tv_mode === "calling" && (
        <div className="flex-1 flex flex-col items-center justify-center p-10 text-center bg-[radial-gradient(ellipse_at_center,_rgba(139,92,246,0.35)_0%,_rgba(2,6,23,0.98)_70%)]">
          {party.venue_logo_url && (
            <img
              src={party.venue_logo_url}
              alt=""
              className="fixed top-6 left-8 z-30 h-14 w-auto max-w-[200px] object-contain drop-shadow-lg"
            />
          )}
          <div className="space-y-6 max-w-4xl">
            <div className="inline-flex items-center gap-2 px-6 py-2 rounded-full bg-amber-400/20 border border-amber-300/50 text-amber-200 text-lg font-black uppercase tracking-widest animate-pulse">
              <Sparkles className="w-5 h-5" /> ¡Al Escenario!
            </div>
            <h1 className="text-5xl sm:text-7xl md:text-8xl uppercase font-black tracking-tight bg-gradient-to-r from-cyan-300 via-white to-violet-300 bg-clip-text text-transparent">
              {live.active_singers || "INVITADO"}
            </h1>
            {activeSong && (
              <div className="inline-flex items-center gap-4 px-6 py-4 rounded-3xl bg-slate-900/80 border border-white/15 backdrop-blur-md">
                {activeSong.thumbnail && (
                  <img src={activeSong.thumbnail} alt="" className="w-24 h-14 rounded-xl object-cover" />
                )}
                <div className="text-left">
                  <div className="text-xs uppercase tracking-wider text-slate-400">Canción</div>
                  <div className="text-2xl font-bold text-white">{activeSong.title}</div>
                  {activeSong.artist && <div className="text-sm text-cyan-300">{activeSong.artist}</div>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* STATE 3: CELEBRATION / SCORE */}
      {live.tv_mode === "celebration" && live.last_celebration && (
        <div className="flex-1 flex flex-col items-center justify-center p-8 bg-[radial-gradient(ellipse_at_center,_rgba(16,185,129,0.25)_0%,_rgba(2,6,23,0.98)_75%)]">
          {party.venue_logo_url && (
            <img
              src={party.venue_logo_url}
              alt=""
              className="fixed top-6 left-8 z-30 h-14 w-auto max-w-[200px] object-contain drop-shadow-lg"
            />
          )}
          <div className="max-w-4xl w-full grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
            <div className="text-center space-y-4">
              <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-sm font-black uppercase">
                <Trophy className="w-4 h-4" /> ¡Puntaje Final!
              </div>
              <h2 className="text-4xl md:text-5xl uppercase font-black text-white">
                {live.last_celebration.singers}
              </h2>
              <p className="text-slate-300 text-lg">{live.last_celebration.song_title}</p>
              <div className="mx-auto w-40 h-40 rounded-full bg-gradient-to-br from-emerald-400 to-cyan-500 p-1 shadow-[0_0_50px_rgba(16,185,129,0.5)]">
                <div className="w-full h-full rounded-full bg-slate-950 flex flex-col items-center justify-center">
                  <span className="text-6xl font-black text-white tabular-nums">
                    {live.last_celebration.score}
                  </span>
                  <span className="text-xs font-bold uppercase tracking-widest text-emerald-300">
                    Puntos
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-3xl bg-slate-900/80 border border-white/10 p-6 space-y-3">
              <h3 className="text-lg font-black uppercase tracking-wider text-amber-300 flex items-center gap-2">
                <Trophy className="w-5 h-5" /> Top Ranking de la Noche
              </h3>
              <div className="space-y-2">
                {party.ranking.slice(0, 5).map((r, idx) => (
                  <div
                    key={r.id}
                    className={`flex items-center justify-between px-4 py-2.5 rounded-2xl border ${
                      r.id === live.last_celebration?.id
                        ? "bg-emerald-500/20 border-emerald-400/50"
                        : "bg-slate-950/60 border-white/5"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="text-xl font-black w-7 text-center">
                        {idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`}
                      </span>
                      <div className="min-w-0">
                        <div className="font-bold uppercase text-white truncate">{r.singers}</div>
                        <div className="text-xs text-slate-400 truncate">{r.song_title}</div>
                      </div>
                    </div>
                    <span className="text-xl font-black text-cyan-300 tabular-nums shrink-0">
                      {r.score}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STATE 4: LOBBY (Queue + Ranking) */}
      {(live.tv_mode === "lobby" || (live.tv_mode === "singing" && !activeSong)) && (
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6 p-8 bg-[radial-gradient(ellipse_at_top,_rgba(124,58,237,0.22)_0%,_rgba(2,6,23,0.98)_70%)] overflow-hidden">
          <div className="lg:col-span-7 flex flex-col gap-6 min-h-0">
            <div className="flex items-center gap-3">
              {party.venue_logo_url ? (
                <img
                  src={party.venue_logo_url}
                  alt=""
                  className="h-14 w-auto max-w-[220px] object-contain drop-shadow-lg"
                />
              ) : (
                <Music className="w-8 h-8 text-violet-400" />
              )}
              <h1 className="text-3xl font-black tracking-tight">
                {party.venue_name || "LYNX KARAOKE"}
              </h1>
            </div>

            {nextInQueue ? (
              <div className="rounded-3xl bg-gradient-to-br from-violet-600/30 to-cyan-500/20 border border-violet-400/40 p-7 space-y-3 shadow-2xl">
                <div className="text-xs font-black uppercase tracking-widest text-cyan-300">
                  🎤 Próximo Turno
                </div>
                <div className="text-4xl md:text-5xl uppercase font-black text-white truncate">
                  {nextInQueue.singers}
                </div>
                <div className="text-xl text-slate-200 font-semibold truncate">
                  {nextSong?.title ?? "Preparando canción..."}
                </div>
              </div>
            ) : (
              <div className="rounded-3xl bg-slate-900/70 border border-white/10 p-8 text-center space-y-2">
                <div className="text-2xl font-bold text-slate-200">¡Escenario abierto!</div>
                <div className="text-slate-400">
                  {guestEnabled && guestUrl
                    ? "Escaneá el QR con tu celular y pedí tu canción."
                    : "Pedile tu canción al organizador para sumarte a la cola."}
                </div>
              </div>
            )}

            {guestEnabled && guestUrl && guestWifi && (
              <div className="grid grid-cols-2 gap-4">
                <div className="flex items-center gap-4 rounded-3xl bg-white/5 border border-white/10 p-4">
                  <QrCode value={buildWifiQr(guestWifi)} className="w-32 h-32 shrink-0" />
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs font-black uppercase tracking-widest text-cyan-300">Paso 1 · WiFi</div>
                    <div className="text-lg font-black text-white leading-tight truncate">{guestWifi.ssid}</div>
                    {guestWifi.security !== "nopass" && guestWifi.password && (
                      <div className="text-sm text-slate-300 font-mono truncate">Clave: {guestWifi.password}</div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-4 rounded-3xl bg-white/5 border border-white/10 p-4">
                  <QrCode value={guestUrl} className="w-32 h-32 shrink-0" />
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs font-black uppercase tracking-widest text-cyan-300">Paso 2 · Pedí tu tema</div>
                    <div className="text-lg font-black text-white leading-tight">Escaneá y anotate en la cola</div>
                  </div>
                </div>
              </div>
            )}

            {guestEnabled && guestUrl && !guestWifi && (
              <div className="flex items-center gap-5 rounded-3xl bg-white/5 border border-white/10 p-4">
                <QrCode value={guestUrl} className="w-36 h-36 shrink-0" />
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-black uppercase tracking-widest text-cyan-300">📱 Pedí desde tu celular</div>
                  <div className="text-2xl font-black text-white leading-tight">Escaneá y anotate en la cola</div>
                  <div className="text-sm text-slate-400 font-mono truncate">{guestUrl}</div>
                </div>
              </div>
            )}

            <div className="flex-1 rounded-3xl bg-slate-900/60 border border-white/10 p-5 flex flex-col min-h-0">
              <h2 className="text-sm font-black uppercase tracking-wider text-slate-400 mb-3">
                Siguientes en la cola ({Math.max(0, party.queue.length - 1)})
              </h2>
              <div className="flex-1 overflow-y-auto space-y-2">
                {party.queue.slice(1).map((q, idx) => {
                  const s = songMap.get(q.song_id);
                  return (
                    <div
                      key={q.entry_id}
                      className="flex items-center justify-between px-4 py-3 rounded-2xl bg-slate-950/60 border border-white/5"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="text-sm font-black text-violet-400 w-6">#{idx + 2}</span>
                        <div className="min-w-0">
                          <div className="font-bold uppercase text-white truncate">{q.singers}</div>
                          <div className="text-xs text-slate-400 truncate">{s?.title ?? "Preparando..."}</div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-3xl bg-slate-900/70 border border-white/10 p-6 flex flex-col min-h-0">
            <h2 className="text-lg font-black uppercase tracking-wider text-amber-300 flex items-center gap-2 mb-4">
              <Trophy className="w-5 h-5" /> Ranking de la Noche
            </h2>
            <div className="flex-1 overflow-y-auto space-y-2.5">
              {party.ranking.length === 0 ? (
                <p className="text-slate-500 text-center py-12">Todavía no hay puntajes cargados.</p>
              ) : (
                party.ranking.slice(0, 10).map((r, idx) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between px-4 py-3 rounded-2xl bg-slate-950/70 border border-white/5"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="text-xl font-black w-7 text-center">
                        {idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`}
                      </span>
                      <div className="min-w-0">
                        <div className="font-bold uppercase text-white truncate">{r.singers}</div>
                        <div className="text-xs text-slate-400 truncate">{r.song_title}</div>
                      </div>
                    </div>
                    <span className="text-xl font-black text-cyan-300 tabular-nums shrink-0">
                      {r.score}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
