import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  Link2,
  Loader2,
  Megaphone,
  Play,
  Plus,
  Search,
  Settings,
  Trash2,
  Trophy,
  Tv,
  UploadCloud,
  Users,
} from "lucide-react";
import { KaraokeAudioEngine, type StemMode } from "../audio/karaokeAudioEngine";
import { MicPitchTracker, type MicDeviceInfo, type MicPitchSample } from "../audio/micPitchTracker";
import { usePartySync } from "../sync/usePartySync";
import type { NetworkInfo, SongRecord, YouTubeSearchResult } from "../types/karaoke";
import { KaraokeStage } from "./KaraokeStage";
import { LyricsEditModal } from "./LyricsEditModal";
import { PlayerControlsBar } from "./PlayerControlsBar";
import { SectionTimeline } from "./SectionTimeline";
import { SettingsModal } from "./SettingsModal";
import { QrCode } from "./QrCode";
import { LyricsTimingEditor } from "./LyricsTimingEditor";

export function OrganizerConsole() {
  const engineRef = useRef<KaraokeAudioEngine | null>(null);
  const micRef = useRef<MicPitchTracker | null>(null);
  if (!engineRef.current) engineRef.current = new KaraokeAudioEngine();
  if (!micRef.current) micRef.current = new MicPitchTracker();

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

  const { party, live, broadcastClock, sendCommand, applyPartyResponse } = usePartySync(
    "organizer",
    undefined,
    handleSongUpdated
  );

  const [songs, setSongs] = useState<SongRecord[]>([]);
  const [netInfo, setNetInfo] = useState<NetworkInfo | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Left panel: Singer + Search/Upload/Library
  const [singerInput, setSingerInput] = useState("");
  const [leftTab, setLeftTab] = useState<"search" | "upload" | "library">("search");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [ytResults, setYtResults] = useState<YouTubeSearchResult[]>([]);
  const [ytUrl, setYtUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Center deck: Playback + Mic + Score
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [guideVolume, setGuideVolume] = useState(0);
  const [stemMode, setStemMode] = useState<StemMode>("ai_stem");
  const [pitchSemitones, setPitchSemitones] = useState(0);
  const [showVideoBg, setShowVideoBg] = useState(true);
  const [showPitchLane, setShowPitchLane] = useState(true);
  const [playError, setPlayError] = useState<string | null>(null);

  const [micEnabled, setMicEnabled] = useState(false);
  const [micSample, setMicSample] = useState<MicPitchSample | null>(null);
  const [micDevices, setMicDevices] = useState<MicDeviceInfo[]>([]);
  const [activeMicId, setActiveMicId] = useState("");
  const [activeMicLabel, setActiveMicLabel] = useState("");
  const [monitorVolume, setMonitorVolume] = useState(0);
  const [micScoreRaw, setMicScoreRaw] = useState(0);
  const [micHits, setMicHits] = useState(0);
  const [micSamplesTotal, setMicSamplesTotal] = useState(0);
  const [streak, setStreak] = useState(0);
  const [juryScore, setJuryScore] = useState(90);

  // Right panel: Queue vs Ranking
  const [rightTab, setRightTab] = useState<"queue" | "ranking" | "history">("queue");
  const [confirmClearRank, setConfirmClearRank] = useState(false);
  const [lyricsModalOpen, setLyricsModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [outputSinkId, setOutputSinkId] = useState("");
  const [pendingAutoPlayId, setPendingAutoPlayId] = useState<string | null>(null);
  const [logSong, setLogSong] = useState<SongRecord | null>(null);
  const [guestQrOpen, setGuestQrOpen] = useState(false);
  const [timingEditorOpen, setTimingEditorOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<{
    update_available: boolean;
    latest_version: string;
    download_url: string | null;
    asset_name: string | null;
  } | null>(null);
  const [updateStatus, setUpdateStatus] = useState<{
    state: string;
    progress: number;
    message: string;
  } | null>(null);

  // Fetch initial songs + network info
  useEffect(() => {
    void fetch("/api/songs")
      .then((r) => (r.ok ? r.json() : []))
      .then((list: SongRecord[]) => setSongs(list))
      .catch(() => {});
    void fetch("/api/network-info")
      .then((r) => (r.ok ? r.json() : null))
      .then((info) => setNetInfo(info))
      .catch(() => {});
    void fetch("/api/update/check")
      .then((r) => (r.ok ? r.json() : null))
      .then((u) => {
        if (u?.update_available && u.download_url) setUpdateInfo(u);
      })
      .catch(() => {});
  }, []);

  // Poll processing songs
  useEffect(() => {
    const hasPending = songs.some((s) => s.status !== "done" && s.status !== "error");
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      void fetch("/api/songs")
        .then((r) => (r.ok ? r.json() : null))
        .then((list: SongRecord[] | null) => {
          if (list) setSongs(list);
        })
        .catch(() => {});
    }, 1500);
    async function handleTriggerUpdate() {
    if (!updateInfo?.download_url) return;
    await fetch("/api/update/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        download_url: updateInfo.download_url,
        asset_name: updateInfo.asset_name || "LYNX_Karaoke_Setup.exe",
      }),
    });
    const timer = window.setInterval(() => {
      void fetch("/api/update/status")
        .then((r) => (r.ok ? r.json() : null))
        .then((st) => {
          if (!st) return;
          setUpdateStatus(st);
          if (st.state === "done" || st.state === "error") {
            window.clearInterval(timer);
          }
        })
        .catch(() => {});
    }, 800);
  }

  return () => window.clearInterval(timer);
  }, [songs]);

  const songMap = useMemo(() => {
    const m = new Map<string, SongRecord>();
    songs.forEach((s) => m.set(s.id, s));
    return m;
  }, [songs]);

  const activeSong = useMemo(() => {
    if (live.active_song_id) return songMap.get(live.active_song_id) ?? null;
    return songs.find((s) => s.status === "done" || s.status === "ready_preview") ?? null;
  }, [live.active_song_id, songMap, songs]);

  const micScore100 = useMemo(() => {
    if (micSamplesTotal < 5) return 0;
    return Math.min(100, Math.max(40, Math.round((micHits / micSamplesTotal) * 100)));
  }, [micHits, micSamplesTotal]);

  // Load tracks in PC engine when audio_output === "organizer"
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (live.audio_output === "tv") {
      engine.pause();
      return;
    }
    if (!activeSong?.tracks) return;
    const bestInst =
      stemMode === "instant_dsp"
        ? activeSong.tracks.original
        : activeSong.tracks.instrumental ||
          activeSong.tracks.instrumental_preview ||
          activeSong.tracks.original;
    // Same song id => seamless stem upgrade at the current position; new id => starts at 0
    engine.loadTracks(bestInst, activeSong.tracks.vocals ?? null, true, activeSong.id);
  }, [
    live.audio_output,
    activeSong?.id,
    activeSong?.tracks?.instrumental,
    activeSong?.tracks?.instrumental_preview,
    activeSong?.tracks?.original,
    activeSong?.tracks?.vocals,
    stemMode,
  ]);

  // 60 FPS local playback loop + BroadcastChannel/WS clock push
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    let raf = 0;
    let lastWsPush = 0;

    const tick = () => {
      if (live.audio_output === "organizer") {
        // heardTime = what the audience hears (output + pitch-shifter latency compensated)
        const t = engine.heardTime;
        const playing = !engine.paused;
        setCurrentTime(t);
        setIsPlaying(playing);

        const now = performance.now();
        if (now - lastWsPush > 80) {
          lastWsPush = now;
          broadcastClock({
            is_playing: playing,
            song_time: t,
            guide_volume: guideVolume,
            pitch_semitones: pitchSemitones,
            stem_mode: stemMode,
            show_video_bg: showVideoBg,
            show_pitch_lane: showPitchLane,
            live_mic_score: micScore100,
            live_mic_note: micSample?.noteName ?? null,
            live_mic_rating: micSample?.rating ?? "silent",
          });
        }
      } else {
        setCurrentTime(live.anchor_song_time);
        setIsPlaying(live.is_playing);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    async function handleTriggerUpdate() {
    if (!updateInfo?.download_url) return;
    await fetch("/api/update/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        download_url: updateInfo.download_url,
        asset_name: updateInfo.asset_name || "LYNX_Karaoke_Setup.exe",
      }),
    });
    const timer = window.setInterval(() => {
      void fetch("/api/update/status")
        .then((r) => (r.ok ? r.json() : null))
        .then((st) => {
          if (!st) return;
          setUpdateStatus(st);
          if (st.state === "done" || st.state === "error") {
            window.clearInterval(timer);
          }
        })
        .catch(() => {});
    }, 800);
  }

  return () => cancelAnimationFrame(raf);
  }, [
    live.audio_output,
    live.anchor_song_time,
    live.is_playing,
    guideVolume,
    pitchSemitones,
    stemMode,
    showVideoBg,
    showPitchLane,
    micScore100,
    micSample?.noteName,
    micSample?.rating,
    broadcastClock,
  ]);

  // Mic pitch polling
  useEffect(() => {
    if (!micEnabled) return;
    const timer = window.setInterval(() => {
      const tracker = micRef.current;
      if (!tracker) return;
      const sample = tracker.sample(currentTime, activeSong?.vocal_pitch ?? [], pitchSemitones);
      setMicSample(sample);
      if (isPlaying && sample.targetMidi !== null) {
        setMicSamplesTotal((c) => c + 1);
        if (sample.rating === "perfect") {
          setMicHits((h) => h + 1);
          setStreak((s) => s + 1);
          setMicScoreRaw((sc) => sc + 10);
        } else if (sample.rating === "good") {
          setMicHits((h) => h + 0.75);
          setStreak((s) => s + 1);
          setMicScoreRaw((sc) => sc + 5);
        } else if (sample.rating === "off") {
          setStreak(0);
        }
      }
    }, 55);
    async function handleTriggerUpdate() {
    if (!updateInfo?.download_url) return;
    await fetch("/api/update/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        download_url: updateInfo.download_url,
        asset_name: updateInfo.asset_name || "LYNX_Karaoke_Setup.exe",
      }),
    });
    const timer = window.setInterval(() => {
      void fetch("/api/update/status")
        .then((r) => (r.ok ? r.json() : null))
        .then((st) => {
          if (!st) return;
          setUpdateStatus(st);
          if (st.state === "done" || st.state === "error") {
            window.clearInterval(timer);
          }
        })
        .catch(() => {});
    }, 800);
  }

  return () => window.clearInterval(timer);
  }, [micEnabled, isPlaying, currentTime, activeSong?.vocal_pitch, pitchSemitones]);

  const resetTurnScores = useCallback(() => {
    setMicScoreRaw(0);
    setMicHits(0);
    setMicSamplesTotal(0);
    setStreak(0);
  }, []);

  async function togglePlay() {
    setPlayError(null);
    if (live.audio_output === "tv") {
      sendCommand({ action: isPlaying ? "pause" : "play" });
      return;
    }
    const engine = engineRef.current;
    if (!engine) return;
    if (isPlaying) {
      engine.pause();
    } else {
      try {
        await engine.play();
        if (activeSong && (live.tv_mode !== "singing" || live.active_song_id !== activeSong.id)) {
          const r = await fetch("/api/party/stage", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "sing",
              song_id: activeSong.id,
              singers: live.active_singers || singerInput.trim() || "Invitado",
            }),
          });
          if (r.ok) applyPartyResponse(await r.json());
        }
      } catch (err) {
        setPlayError(err instanceof Error ? err.message : "No se pudo reproducir el audio");
      }
    }
  }

  async function handleRestartSong() {
    if (!activeSong) return;
    setPlayError(null);
    resetTurnScores();
    if (live.audio_output === "tv") {
      sendCommand({ action: "restart" });
      return;
    }
    try {
      await engineRef.current?.restart();
      broadcastClock({
        is_playing: true,
        song_time: 0,
        guide_volume: guideVolume,
        pitch_semitones: pitchSemitones,
        stem_mode: stemMode,
        show_video_bg: showVideoBg,
      });
    } catch (err) {
      setPlayError(err instanceof Error ? err.message : "No se pudo reiniciar");
    }
  }

  async function toggleAudioOutput() {
    if (live.audio_output === "organizer") {
      const t = currentTime;
      const wasPlaying = isPlaying;
      engineRef.current?.pause();
      await stageAction({ action: "audio_output", audio_output: "tv" });
      sendCommand({ action: "handover", time: t, play: wasPlaying });
    } else {
      const t = live.anchor_song_time;
      const wasPlaying = live.is_playing;
      sendCommand({ action: "pause" });
      await stageAction({ action: "audio_output", audio_output: "organizer" });
      engineRef.current?.seek(t);
      if (wasPlaying) {
        void engineRef.current?.play().catch(() => {});
      }
    }
  }

  function handleSeek(t: number) {
    if (live.audio_output === "tv") {
      sendCommand({ action: "seek", time: t });
    } else {
      engineRef.current?.seek(t);
    }
    setCurrentTime(t);
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setSearching(true);
    try {
      const res = await fetch(`/api/youtube/search?q=${encodeURIComponent(query.trim())}`);
      if (res.ok) setYtResults(await res.json());
    } finally {
      setSearching(false);
    }
  }

  async function addYoutubeSong(
    item: { url: string; title?: string; thumbnail?: string; duration?: number },
    playNow: boolean
  ) {
    setSubmitting(true);
    try {
      const res = await fetch("/api/songs/youtube", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: item.url,
          title: item.title,
          thumbnail: item.thumbnail,
          duration: item.duration ?? 0,
          singers: singerInput.trim() || "Invitado",
          play_now: playNow,
        }),
      });
      if (res.ok) {
        const created: SongRecord = await res.json();
        setSongs((prev) => [created, ...prev]);
        if (playNow) {
          resetTurnScores();
          setPendingAutoPlayId(created.id);
        }
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleFileUpload(file: File) {
    setSubmitting(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("singers", singerInput.trim() || "Invitado");
      form.append("play_now", "false");
      const res = await fetch("/api/songs/upload", { method: "POST", body: form });
      if (res.ok) {
        const created: SongRecord = await res.json();
        setSongs((prev) => [created, ...prev]);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function enqueueExistingSong(songId: string, playNow: boolean) {
    const res = await fetch("/api/party/queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        song_id: songId,
        singers: singerInput.trim() || "Invitado",
        play_now: playNow,
      }),
    });
    if (res.ok) {
      applyPartyResponse(await res.json());
      if (playNow) resetTurnScores();
    }
  }

  async function stageAction(payload: Record<string, unknown>) {
    const res = await fetch("/api/party/stage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) applyPartyResponse(await res.json());
  }

  async function publishScore(scoreVal: number, source: "mic" | "manual") {
    if (!activeSong) return;
    engineRef.current?.pause();
    const res = await fetch("/api/party/ranking", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        singers: live.active_singers || singerInput.trim() || "Invitado",
        song_title: activeSong.title,
        song_artist: activeSong.artist,
        score: scoreVal,
        source,
      }),
    });
    if (res.ok) {
      applyPartyResponse(await res.json());
      resetTurnScores();
    }
  }

  async function openMicWithDevice(deviceId?: string) {
    const tracker = micRef.current;
    if (!tracker) return;
    setPlayError(null);
    try {
      await tracker.start(deviceId);
      setMicDevices(await tracker.listInputDevices());
      setActiveMicId(tracker.getActiveDeviceId());
      setActiveMicLabel(tracker.getActiveDeviceLabel());
      setMicEnabled(true);
    } catch (err) {
      setMicEnabled(false);
      const name = err instanceof Error ? err.name : "";
      const msg = err instanceof Error ? err.message : "";
      if (!window.isSecureContext) {
        setPlayError(
          "El micrófono solo funciona abriendo el Organizador en http://127.0.0.1:8090 (el navegador bloquea el mic en IPs sin HTTPS)."
        );
      } else if (name === "NotAllowedError" || name === "PermissionDeniedError" || msg.includes("Permission denied")) {
        setPlayError(
          "Permiso de micrófono bloqueado. En Chrome/Edge hacé clic en el menú (⋮) arriba → Configuración del sitio → Micrófono → Permitir (y revisá Privacidad de Windows → Micrófono)."
        );
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        setPlayError("No se detectó ningún micrófono conectado en Windows.");
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        setPlayError("El micrófono está ocupado por otra aplicación.");
      } else {
        setPlayError(msg || "No se pudo abrir el micrófono");
      }
    }
  }

  async function toggleMic() {
    if (micEnabled) {
      micRef.current?.stop();
      setMicEnabled(false);
      setMicSample(null);
    } else {
      await openMicWithDevice(activeMicId || undefined);
    }
  }

  const canPlay = Boolean(
    activeSong &&
      activeSong.status === "done" &&
      activeSong.tracks &&
      (stemMode === "instant_dsp"
        ? activeSong.tracks.original
        : activeSong.tracks.instrumental)
  );

  // Auto-start playback when a "Pasar Ya" song finishes its 35s preview
  useEffect(() => {
    if (!pendingAutoPlayId || !activeSong || activeSong.id !== pendingAutoPlayId) return;
    if (canPlay) {
      setPendingAutoPlayId(null);
      if (live.audio_output === "organizer") {
        void engineRef.current?.play().catch(() => {});
      } else {
        sendCommand({ action: "play" });
      }
    }
  }, [pendingAutoPlayId, activeSong, canPlay, live.audio_output, sendCommand]);

  async function handleTriggerUpdate() {
    if (!updateInfo?.download_url) return;
    await fetch("/api/update/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        download_url: updateInfo.download_url,
        asset_name: updateInfo.asset_name || "LYNX_Karaoke_Setup.exe",
      }),
    });
    const timer = window.setInterval(() => {
      void fetch("/api/update/status")
        .then((r) => (r.ok ? r.json() : null))
        .then((st) => {
          if (!st) return;
          setUpdateStatus(st);
          if (st.state === "done" || st.state === "error") {
            window.clearInterval(timer);
          }
        })
        .catch(() => {});
    }, 800);
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      {/* Top Organizer Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-slate-900/90 border-b border-white/10">
        <div className="flex items-center gap-3">
          <span className="font-black text-violet-400 tracking-wider text-sm">LYNX KARAOKE</span>
          <span className="text-xs px-2 py-0.5 rounded-md bg-white/5 text-slate-300 font-semibold">
            Organizador
          </span>
          <span
            className={`text-xs px-2.5 py-0.5 rounded-full border font-semibold ${
              live.tv_clients > 0
                ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-300"
                : "bg-slate-800 border-white/10 text-slate-400"
            }`}
          >
            TV: {live.tv_clients} conectada{live.tv_clients === 1 ? "" : "s"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {updateInfo?.update_available && (
            <button
              type="button"
              onClick={() => void handleTriggerUpdate()}
              disabled={updateStatus?.state === "downloading" || updateStatus?.state === "installing"}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {updateStatus?.state === "downloading" || updateStatus?.state === "installing"
                ? updateStatus.message
                : `Actualizar a v${updateInfo.latest_version}`}
            </button>
          )}
          <button
            type="button"
            onClick={() => window.open("/?tv=1", "lynx_karaoke_tv", "width=1280,height=720")}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-bold cursor-pointer"
          >
            <Tv className="w-3.5 h-3.5" /> Abrir Pantalla TV (HDMI)
          </button>

          {netInfo && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(netInfo.tv_url);
                setCopiedUrl(true);
                window.setTimeout(() => setCopiedUrl(false), 1800);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 cursor-pointer"
              title="Copiar link para abrir en Smart TV / Tablet por Wi-Fi"
            >
              {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span className="font-mono">{netInfo.tv_url}</span>
            </button>
          )}

          {netInfo?.guest_url && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setGuestQrOpen((v) => !v)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/30 text-cyan-200 font-semibold cursor-pointer"
                title="Los clientes escanean este QR y se anotan solos"
              >
                📱 QR Pedidos
              </button>
              {guestQrOpen && (
                <div className="absolute right-0 top-full mt-2 z-40 w-60 p-3 rounded-2xl bg-slate-900 border border-white/15 shadow-2xl space-y-2 text-center">
                  <QrCode value={netInfo.guest_url} className="w-full aspect-square" />
                  <div className="text-[11px] font-mono text-slate-300 break-all">{netInfo.guest_url}</div>
                  <div className="text-[11px] text-slate-400">También aparece en la Pantalla TV cuando no hay nadie cantando.</div>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => void toggleAudioOutput()}
            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 font-semibold cursor-pointer"
          >
            {live.audio_output === "organizer" ? "🔊 Audio en PC" : "📺 Audio en TV"}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 font-semibold cursor-pointer"
          >
            Logo TV
          </button>

          <button
            type="button"
            onClick={() => void stageAction({ action: "lobby" })}
            className={`px-3 py-1.5 rounded-xl border font-semibold cursor-pointer ${
              live.tv_mode === "lobby"
                ? "bg-cyan-500/20 border-cyan-400/40 text-cyan-200"
                : "bg-white/5 border-white/10 text-slate-300"
            }`}
          >
            TV: Espera / Ranking
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {playError && (
        <div className="px-4 py-1.5 bg-rose-500/20 border-b border-rose-500/40 text-xs text-rose-200 text-center">
          {playError}
        </div>
      )}

      {/* 3-Column Organizer Workspace */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden">
        {/* LEFT: Singer Input + YouTube Search + Library */}
        <aside className="lg:col-span-3 border-r border-white/10 bg-slate-900/50 flex flex-col min-h-0">
          <div className="p-3 border-b border-white/10 space-y-2">
            <label className="text-[11px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" /> ¿Quién(es) pasa(n) a cantar?
            </label>
            <input
              value={singerInput}
              onChange={(e) => setSingerInput(e.target.value.toUpperCase())}
              placeholder="Ej: JUAN Y SOFI..."
              className="w-full uppercase rounded-xl bg-slate-950 border border-white/15 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500"
            />
            {party.recent_singers.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {party.recent_singers.slice(0, 6).map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setSingerInput(name)}
                    className="px-2 py-0.5 rounded-full bg-white/5 hover:bg-violet-600/30 border border-white/10 text-[11px] text-slate-300 cursor-pointer"
                  >
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1 p-2 border-b border-white/10 text-xs font-semibold">
            {[
              { id: "search", label: "YouTube" },
              { id: "upload", label: "Link / MP3" },
              { id: "library", label: `Guardadas (${songs.length})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setLeftTab(t.id as typeof leftTab)}
                className={`py-1.5 rounded-lg cursor-pointer ${
                  leftTab === t.id ? "bg-violet-600 text-white" : "text-slate-400 hover:bg-white/5"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {leftTab === "search" && (
              <>
                <form onSubmit={handleSearch} className="flex gap-1.5">
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Buscar canción..."
                    className="flex-1 rounded-xl bg-slate-950 border border-white/10 px-3 py-2 text-xs text-white"
                  />
                  <button
                    type="submit"
                    disabled={searching}
                    className="px-3 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white cursor-pointer"
                  >
                    {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  </button>
                </form>
                {ytResults.map((r) => (
                  <div key={r.video_id} className="flex gap-2 p-2 rounded-xl bg-slate-950/70 border border-white/5 items-center">
                    <img src={r.thumbnail} alt="" className="w-16 h-10 rounded-lg object-cover shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-white line-clamp-2">{r.title}</p>
                      <p className="text-[10px] text-slate-400 truncate">{r.channel}</p>
                    </div>
                    <div className="flex flex-col gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void addYoutubeSong(r, false)}
                        className="px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/35 text-cyan-200 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Cola
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void addYoutubeSong(r, true)}
                        className="px-2 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3" /> Ya
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}

            {leftTab === "upload" && (
              <div className="space-y-3">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (ytUrl.trim()) void addYoutubeSong({ url: ytUrl.trim() }, false);
                    setYtUrl("");
                  }}
                  className="space-y-2 p-3 rounded-xl bg-slate-950/70 border border-white/10"
                >
                  <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                    <Link2 className="w-3.5 h-3.5 text-violet-400" /> Link de YouTube
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      value={ytUrl}
                      onChange={(e) => setYtUrl(e.target.value)}
                      placeholder="https://youtube.com/..."
                      className="flex-1 rounded-xl bg-slate-900 border border-white/10 px-2.5 py-1.5 text-xs text-white"
                    />
                    <button type="submit" className="px-3 py-1.5 rounded-xl bg-violet-600 text-white text-xs font-bold cursor-pointer">
                      Encolar
                    </button>
                  </div>
                </form>

                <label className="flex flex-col items-center justify-center gap-2 p-6 rounded-2xl border-2 border-dashed border-white/15 hover:border-violet-500/50 cursor-pointer text-center">
                  <UploadCloud className="w-7 h-7 text-violet-400" />
                  <span className="text-xs font-semibold text-white">Subir MP3 / WAV / MP4</span>
                  <input
                    type="file"
                    accept=".mp3,.wav,.mp4,.m4a,.webm"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleFileUpload(f);
                    }}
                  />
                </label>
              </div>
            )}

            {leftTab === "library" &&
              songs.map((s) => (
                <div key={s.id} className="p-2 rounded-xl bg-slate-950/70 border border-white/5 flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-white truncate">{s.title}</p>
                      <p className="text-[10px] text-slate-400 truncate">
                        {s.status === "done" ? "Lista" : `${s.progress}% • ${s.stage_label}`}
                      </p>
                      {(s.error || (s.logs && s.logs.length > 0)) && (
                        <button
                          type="button"
                          onClick={() => setLogSong(s)}
                          className="text-[10px] text-amber-300 hover:underline cursor-pointer"
                        >
                          Ver log
                        </button>
                      )}
                    {s.status === "error" && s.error && (
                      <p className="text-[10px] text-rose-400 truncate" title={s.error}>
                        {s.error}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={s.status !== "done"}
                      onClick={() => void enqueueExistingSong(s.id, false)}
                      className="px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/35 text-cyan-200 text-[10px] font-bold cursor-pointer disabled:opacity-35"
                    >
                      + Cola
                    </button>
                    <button
                      type="button"
                      disabled={s.status !== "done"}
                      onClick={() => void enqueueExistingSong(s.id, true)}
                      className="px-2 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[10px] font-bold cursor-pointer disabled:opacity-35"
                    >
                      Pasar
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await fetch(`/api/songs/${s.id}`, { method: "DELETE" });
                        setSongs((prev) => prev.filter((item) => item.id !== s.id));
                      }}
                      className="p-1 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-400 cursor-pointer"
                      title="Borrar canción de la PC"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
          </div>
        </aside>

        {/* CENTER: Live Stage Monitor + Controls + Hybrid Scoring */}
        <main className="lg:col-span-6 flex flex-col min-h-0 bg-slate-950">
          {activeSong && (
            <div className="px-4 py-2 bg-slate-900/70 border-b border-white/10 flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0">
                <div className="text-[10px] uppercase tracking-wider text-cyan-300 font-bold">
                  🎤 En Escenario: {live.active_singers || "SIN CANTANTE ASIGNADO"}
                </div>
                <div className="font-bold text-white truncate">{activeSong.title}</div>
              </div>
              {activeSong.status !== "done" && activeSong.status !== "error" && (
                <span className="text-cyan-300 font-mono shrink-0">
                  {activeSong.progress}% • {activeSong.stage_label}
                </span>
              )}
            </div>
          )}

          {activeSong && (
            <SectionTimeline
              sections={activeSong.sections}
              duration={activeSong.duration}
              currentTime={currentTime}
              onSeek={handleSeek}
            />
          )}

          <KaraokeStage
            song={activeSong}
            currentTime={currentTime}
            isPlaying={isPlaying}
            showVideoBg={showVideoBg}
            micEnabled={micEnabled}
            micSample={micSample}
            showPitchLane={showPitchLane}
            pitchSemitones={pitchSemitones}
            activeSingers={live.active_singers}
            micDevices={micDevices}
            activeMicId={activeMicId}
            activeMicLabel={activeMicLabel}
            monitorVolume={monitorVolume}
            score={micScoreRaw}
            streak={streak}
            onSeek={handleSeek}
            onOpenLibrary={() => setLeftTab("search")}
            onSelectMicDevice={(id) => void openMicWithDevice(id)}
            onMonitorVolumeChange={(v) => {
              setMonitorVolume(v);
              micRef.current?.setMonitorVolume(v);
            }}
          />

          {/* Hybrid Jury / Mic Score Bar */}
          {activeSong && (
            <div className="px-4 py-2 bg-slate-900/90 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-amber-300" />
                <span className="font-bold text-slate-200">Puntuar:</span>
                {micScore100 > 0 && (
                  <button
                    type="button"
                    onClick={() => void publishScore(micScore100, "mic")}
                    className="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/40 text-emerald-200 font-bold cursor-pointer"
                  >
                    Usar Mic ({micScore100} pts)
                  </button>
                )}
                {[70, 80, 90, 95, 100].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setJuryScore(v)}
                    className={`px-2 py-1 rounded-lg border cursor-pointer font-mono ${
                      juryScore === v
                        ? "bg-amber-500/25 border-amber-400 text-amber-200 font-bold"
                        : "bg-white/5 border-white/10 text-slate-300"
                    }`}
                  >
                    {v}
                  </button>
                ))}
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={juryScore}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setJuryScore(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                  className="w-14 rounded-lg bg-slate-950 border border-white/15 px-2 py-1 text-center font-mono text-white"
                />
              </div>

              <button
                type="button"
                onClick={() => void publishScore(juryScore, "manual")}
                className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black cursor-pointer"
              >
                Publicar Puntaje en TV 🏆
              </button>
            </div>
          )}

          <PlayerControlsBar
            isPlaying={isPlaying}
            canPlay={canPlay}
            hasVocalsStem={Boolean(activeSong?.tracks?.vocals)}
            hasVideo={Boolean(activeSong?.tracks?.video)}
            guideVolume={guideVolume}
            stemMode={stemMode}
            pitchSemitones={pitchSemitones}
            lyricOffset={activeSong?.lyric_offset_sec ?? 0}
            showVideoBg={showVideoBg}
            showPitchLane={showPitchLane}
            hasPitch={(activeSong?.vocal_pitch?.length ?? 0) > 20}
            onTogglePitchLane={() => setShowPitchLane((v) => !v)}
            micEnabled={micEnabled}
            onTogglePlay={() => void togglePlay()}
            onRestartSong={() => void handleRestartSong()}
            onNextInQueue={() => {
              const nxt = party.queue[0];
              if (nxt) {
                resetTurnScores();
                void stageAction({ action: "sing", entry_id: nxt.entry_id });
              }
            }}
            onGuideVolumeChange={(v) => {
              setGuideVolume(v);
              engineRef.current?.setGuideVolume(v);
            }}
            onToggleStemMode={() => {
              const next: StemMode = stemMode === "ai_stem" ? "instant_dsp" : "ai_stem";
              setStemMode(next);
              engineRef.current?.setStemMode(next);
            }}
            onPitchChange={(semi) => {
              setPitchSemitones(semi);
              engineRef.current?.setPitchSemitones(semi);
            }}
            onOffsetChange={(d) => {
              if (!activeSong) return;
              const next = Math.round((activeSong.lyric_offset_sec + d) * 10) / 10;
              setSongs((prev) => prev.map((s) => (s.id === activeSong.id ? { ...s, lyric_offset_sec: next } : s)));
              void fetch(`/api/songs/${activeSong.id}/offset`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ lyric_offset_sec: next }),
              });
            }}
            onResetOffset={() => {
              if (!activeSong) return;
              setSongs((prev) => prev.map((s) => (s.id === activeSong.id ? { ...s, lyric_offset_sec: 0 } : s)));
              void fetch(`/api/songs/${activeSong.id}/offset`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ lyric_offset_sec: 0 }),
              });
            }}
            onToggleVideoBg={() => setShowVideoBg((v) => !v)}
            onToggleMic={() => void toggleMic()}
            onOpenLyricsEdit={() => setLyricsModalOpen(true)}
            onOpenTimingEditor={() => setTimingEditorOpen(true)}
            onOpenLibrary={() => setLeftTab("library")}
            onOpenSettings={() => setSettingsOpen(true)}
            onToggleFullscreen={() => {
              if (!document.fullscreenElement) void document.documentElement.requestFullscreen().catch(() => {});
              else void document.exitFullscreen().catch(() => {});
            }}
          />
        </main>

        {/* RIGHT: Queue of Singers + Ranking */}
        <aside className="lg:col-span-3 border-l border-white/10 bg-slate-900/50 flex flex-col min-h-0">
          <div className="grid grid-cols-3 gap-1 p-2 border-b border-white/10 text-xs font-bold">
            <button
              type="button"
              onClick={() => setRightTab("queue")}
              className={`py-2 rounded-lg cursor-pointer ${
                rightTab === "queue" ? "bg-violet-600 text-white" : "text-slate-400 hover:bg-white/5"
              }`}
            >
              Cola ({party.queue.length})
            </button>
            <button
              type="button"
              onClick={() => setRightTab("ranking")}
              className={`py-2 rounded-lg cursor-pointer ${
                rightTab === "ranking" ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:bg-white/5"
              }`}
            >
              Ranking ({party.ranking.length})
            </button>
            <button
              type="button"
              onClick={() => setRightTab("history")}
              className={`py-2 rounded-lg cursor-pointer ${
                rightTab === "history" ? "bg-cyan-500 text-slate-950" : "text-slate-400 hover:bg-white/5"
              }`}
            >
              Historial ({party.ranking_history?.length ?? 0})
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {rightTab === "queue" &&
              (party.queue.length === 0 ? (
                <p className="text-center text-xs text-slate-500 py-10">
                  No hay cantantes en cola. Buscá una canción a la izquierda y apretá "+ Cola".
                </p>
              ) : (
                party.queue.map((q, idx) => {
                  const s = songMap.get(q.song_id);
                  async function handleTriggerUpdate() {
    if (!updateInfo?.download_url) return;
    await fetch("/api/update/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        download_url: updateInfo.download_url,
        asset_name: updateInfo.asset_name || "LYNX_Karaoke_Setup.exe",
      }),
    });
    const timer = window.setInterval(() => {
      void fetch("/api/update/status")
        .then((r) => (r.ok ? r.json() : null))
        .then((st) => {
          if (!st) return;
          setUpdateStatus(st);
          if (st.state === "done" || st.state === "error") {
            window.clearInterval(timer);
          }
        })
        .catch(() => {});
    }, 800);
  }

  return (
                    <div key={q.entry_id} className="p-2.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-black uppercase text-cyan-300 truncate">
                            #{idx + 1} • {q.singers}
                            {q.source === "guest" && (
                              <span className="ml-1.5 px-1.5 py-0.5 rounded-md bg-cyan-500/20 text-cyan-300 text-[9px] font-black align-middle" title="Pedido desde el celular">📱</span>
                            )}
                          </div>
                          <div className="text-xs text-white font-semibold truncate">
                            {s?.title ?? "Cargando..."}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {s?.status === "done" || s?.status === "ready_preview"
                              ? "✅ Pista lista"
                              : `⏳ ${s?.progress ?? 0}%`}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            const r = await fetch(`/api/party/queue/${q.entry_id}`, { method: "DELETE" });
                            if (r.ok) applyPartyResponse(await r.json());
                          }}
                          className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-1">
                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={async () => {
                              const r = await fetch(`/api/party/queue/${q.entry_id}`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ move: -1 }),
                              });
                              if (r.ok) applyPartyResponse(await r.json());
                            }}
                            className="p-1 rounded bg-white/5 hover:bg-white/15 text-slate-300 cursor-pointer"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const r = await fetch(`/api/party/queue/${q.entry_id}`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ move: 1 }),
                              });
                              if (r.ok) applyPartyResponse(await r.json());
                            }}
                            className="p-1 rounded bg-white/5 hover:bg-white/15 text-slate-300 cursor-pointer"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>

                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={() => void stageAction({ action: "call", entry_id: q.entry_id })}
                            className="px-2 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/35 text-amber-200 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <Megaphone className="w-3 h-3" /> Llamar
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              resetTurnScores();
                              void stageAction({ action: "sing", entry_id: q.entry_id });
                            }}
                            className="px-2 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <Play className="w-3 h-3" /> Pasar
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              ))}

            {rightTab === "ranking" && (
              <>
                {party.ranking.length > 0 && (
                  <div className="flex justify-end pb-1">
                    {confirmClearRank ? (
                      <button
                        type="button"
                        onClick={async () => {
                          const r = await fetch("/api/party/ranking", { method: "DELETE" });
                          if (r.ok) applyPartyResponse(await r.json());
                          setConfirmClearRank(false);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                      >
                        ¿Confirmar vaciar todo?
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmClearRank(true)}
                        className="text-[11px] text-slate-400 hover:text-rose-300 cursor-pointer"
                      >
                        Resetear y guardar en Historial
                      </button>
                    )}
                  </div>
                )}

                {party.ranking.map((r, idx) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-950/75 border border-white/5"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-base font-black w-6 text-center">
                        {idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold uppercase text-white truncate">{r.singers}</div>
                        <div className="text-[10px] text-slate-400 truncate">{r.song_title}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-sm font-black text-cyan-300 tabular-nums">{r.score}</span>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await fetch(`/api/party/ranking/${r.id}`, { method: "DELETE" });
                          if (res.ok) applyPartyResponse(await res.json());
                        }}
                        className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}

            {rightTab === "history" &&
              ((party.ranking_history?.length ?? 0) === 0 ? (
                <p className="text-center text-xs text-slate-500 py-10">
                  Todavía no hay noches guardadas. Al resetear un ranking, se archiva acá automáticamente.
                </p>
              ) : (
                party.ranking_history?.map((sess) => (
                  <div key={sess.id} className="p-2.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-2">
                    <div className="flex items-center justify-between gap-2 border-b border-white/5 pb-1.5">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-cyan-300 truncate">
                          {new Date(sess.closed_at).toLocaleString("es-AR", {
                            day: "2-digit",
                            month: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                          {sess.venue_name ? ` • ${sess.venue_name}` : ""}
                        </div>
                        <div className="text-[10px] text-slate-400">{sess.entries.length} participantes</div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          const r = await fetch(`/api/party/ranking/history/${sess.id}`, { method: "DELETE" });
                          if (r.ok) applyPartyResponse(await r.json());
                        }}
                        className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                        title="Eliminar del historial"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="space-y-1">
                      {sess.entries.slice(0, 5).map((e, i) => (
                        <div key={e.id} className="flex items-center justify-between text-[11px]">
                          <span className="truncate text-slate-200 uppercase">
                            {i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `#${i + 1}`} {e.singers}
                          </span>
                          <span className="font-mono font-bold text-amber-300 shrink-0">{e.score}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              ))}
          </div>
        </aside>
      </div>

      <LyricsEditModal
        song={activeSong}
        open={lyricsModalOpen}
        onClose={() => setLyricsModalOpen(false)}
        onUpdated={(updated) => setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))}
      />

      <LyricsTimingEditor
        song={activeSong}
        open={timingEditorOpen}
        currentTime={currentTime}
        isPlaying={isPlaying}
        onSeek={handleSeek}
        onTogglePlay={() => void togglePlay()}
        onClose={() => setTimingEditorOpen(false)}
        onSaved={(updated) => setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))}
      />

      <SettingsModal
        open={settingsOpen}
        venueName={party.venue_name ?? ""}
        venueLogoUrl={party.venue_logo_url ?? null}
        outputSinkId={outputSinkId}
        onClose={() => setSettingsOpen(false)}
        onBrandingUpdated={applyPartyResponse}
        onSelectOutputSink={(sinkId) => {
          setOutputSinkId(sinkId);
          void engineRef.current?.setOutputDevice(sinkId);
        }}
        engine={engineRef.current}
        onSongsChanged={() =>
          void fetch("/api/songs")
            .then((r) => (r.ok ? r.json() : null))
            .then((list) => {
              if (list) setSongs(list);
            })
        }
      />

      {logSong && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-slate-900 border border-white/15 p-5 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-white text-sm truncate">Log: {logSong.title}</h3>
              <button
                type="button"
                onClick={() => setLogSong(null)}
                className="px-2 py-1 rounded-lg bg-white/5 text-slate-300 text-xs cursor-pointer"
              >
                Cerrar
              </button>
            </div>
            {logSong.error && (
              <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200 break-words">
                <strong>Error:</strong> {logSong.error}
              </div>
            )}
            <div className="max-h-60 overflow-y-auto rounded-xl bg-slate-950 border border-white/10 p-3 font-mono text-[11px] text-slate-300 space-y-1">
              {logSong.logs && logSong.logs.length > 0 ? (
                logSong.logs.map((line, i) => <div key={i}>{line}</div>)
              ) : (
                <div className="text-slate-500">Sin registros detallados para esta canción.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
