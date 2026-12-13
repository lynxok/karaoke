import {
  Activity,
  FileEdit,
  Keyboard,
  ListMusic,
  Maximize2,
  Mic,
  MicOff,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings,
  SkipForward,
  Video,
  VideoOff,
  Volume2,
  Wand2,
} from "lucide-react";
import type { StemMode } from "../audio/karaokeAudioEngine";

interface PlayerControlsBarProps {
  isPlaying: boolean;
  canPlay: boolean;
  hasVocalsStem: boolean;
  hasVideo: boolean;
  guideVolume: number;
  stemMode: StemMode;
  pitchSemitones: number;
  lyricOffset: number;
  showVideoBg: boolean;
  showPitchLane?: boolean;
  hasPitch?: boolean;
  onTogglePitchLane?: () => void;
  micEnabled: boolean;
  onTogglePlay: () => void;
  onRestartSong: () => void;
  onNextInQueue: () => void;
  onGuideVolumeChange: (val: number) => void;
  onToggleStemMode: () => void;
  onPitchChange: (semi: number) => void;
  onOffsetChange: (delta: number) => void;
  onResetOffset: () => void;
  onToggleVideoBg: () => void;
  onToggleMic: () => void;
  onOpenLyricsEdit: () => void;
  onOpenTimingEditor?: () => void;
  onOpenLibrary: () => void;
  onOpenSettings: () => void;
  onToggleFullscreen: () => void;
}

export function PlayerControlsBar({
  isPlaying,
  canPlay,
  hasVocalsStem,
  hasVideo,
  guideVolume,
  stemMode,
  pitchSemitones,
  lyricOffset,
  showVideoBg,
  showPitchLane = false,
  hasPitch = false,
  onTogglePitchLane,
  micEnabled,
  onTogglePlay,
  onRestartSong,
  onNextInQueue,
  onGuideVolumeChange,
  onToggleStemMode,
  onPitchChange,
  onOffsetChange,
  onResetOffset,
  onToggleVideoBg,
  onToggleMic,
  onOpenLyricsEdit,
  onOpenTimingEditor,
  onOpenLibrary,
  onOpenSettings,
  onToggleFullscreen,
}: PlayerControlsBarProps) {
  return (
    <div className="z-20 flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-950/90 backdrop-blur-md border-t border-white/10">
      {/* Left: Transport */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenLibrary}
          className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-violet-600/20 hover:bg-violet-600/35 text-violet-200 border border-violet-500/30 text-sm font-semibold cursor-pointer"
        >
          <ListMusic className="w-4 h-4" />
          <span className="hidden sm:inline">Canciones / Cola</span>
        </button>

        <button
          type="button"
          disabled={!canPlay}
          onClick={onTogglePlay}
          className="flex items-center justify-center w-11 h-11 rounded-full bg-white text-slate-950 hover:bg-cyan-300 disabled:opacity-40 transition cursor-pointer shadow-lg"
          title={isPlaying ? "Pausar" : "Reproducir"}
        >
          {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
        </button>

        <button
          type="button"
          disabled={!canPlay}
          onClick={onRestartSong}
          className="p-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 disabled:opacity-40 cursor-pointer"
          title="Reiniciar canción desde el inicio"
        >
          <RotateCcw className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onNextInQueue}
          className="p-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 cursor-pointer"
          title="Siguiente en cola"
        >
          <SkipForward className="w-4 h-4" />
        </button>
      </div>

      {/* Center: Guide Vocal + Pitch + Sync */}
      <div className="flex flex-wrap items-center gap-4 text-xs">
        <div className="flex items-center gap-2 bg-white/5 px-3 py-1.5 rounded-xl border border-white/10">
          <Volume2 className="w-4 h-4 text-cyan-300" />
          <span className="text-slate-300 font-medium hidden md:inline">Voz Guía</span>
          <input
            type="range"
            min={0}
            max={100}
            disabled={!hasVocalsStem || stemMode === "instant_dsp"}
            value={Math.round(guideVolume * 100)}
            onChange={(e) => onGuideVolumeChange(Number(e.target.value) / 100)}
            className="w-20 accent-cyan-400 cursor-pointer disabled:opacity-40"
          />
          <span className="w-8 text-right font-mono text-slate-300">{Math.round(guideVolume * 100)}%</span>
        </div>

        <button
          type="button"
          onClick={onToggleStemMode}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border font-semibold cursor-pointer transition ${
            stemMode === "instant_dsp"
              ? "bg-amber-500/20 border-amber-400/40 text-amber-200"
              : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
          }`}
          title="Alternar entre pista separada por IA o filtro DSP instantáneo"
        >
          <Wand2 className="w-3.5 h-3.5" />
          {stemMode === "instant_dsp" ? "Filtro 0s" : "IA Sin Voz"}
        </button>

        <div className="flex items-center gap-1 bg-white/5 px-2 py-1 rounded-xl border border-white/10">
          <span className="text-slate-400 px-1">Tono</span>
          <button
            type="button"
            onClick={() => onPitchChange(Math.max(-6, pitchSemitones - 1))}
            className="p-1 rounded-lg hover:bg-white/10 text-slate-200 cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <span className="w-9 text-center font-mono font-bold text-cyan-300">
            {pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones}
          </span>
          <button
            type="button"
            onClick={() => onPitchChange(Math.min(6, pitchSemitones + 1))}
            className="p-1 rounded-lg hover:bg-white/10 text-slate-200 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1 bg-white/5 px-2 py-1 rounded-xl border border-white/10">
          <span className="text-slate-400 px-1">Sincro</span>
          <button
            type="button"
            onClick={() => onOffsetChange(-0.2)}
            className="px-1.5 py-0.5 rounded hover:bg-white/10 text-slate-200 cursor-pointer"
          >
            -0.2s
          </button>
          <button
            type="button"
            onClick={onResetOffset}
            title="Restablecer sincronía a 0.0s"
            className="w-10 text-center font-mono text-slate-200 hover:text-cyan-300 cursor-pointer"
          >
            {lyricOffset > 0 ? `+${lyricOffset.toFixed(1)}` : lyricOffset.toFixed(1)}s
          </button>
          <button
            type="button"
            onClick={() => onOffsetChange(0.2)}
            className="px-1.5 py-0.5 rounded hover:bg-white/10 text-slate-200 cursor-pointer"
          >
            +0.2s
          </button>
        </div>
      </div>

      {/* Right: Video, Mic, Lyrics, Settings, Fullscreen */}
      <div className="flex items-center gap-1.5">
        {hasVideo && (
          <button
            type="button"
            onClick={onToggleVideoBg}
            className={`p-2 rounded-xl border cursor-pointer ${
              showVideoBg
                ? "bg-violet-600/25 border-violet-400/40 text-violet-200"
                : "bg-white/5 border-white/10 text-slate-400"
            }`}
            title="Video de fondo"
          >
            {showVideoBg ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
          </button>
        )}

        <button
          type="button"
          onClick={onToggleMic}
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
            micEnabled
              ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-200"
              : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
          }`}
          title="Micrófono y puntaje"
        >
          {micEnabled ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
          <span className="hidden lg:inline">Mic</span>
        </button>

        <button
          type="button"
          onClick={onOpenLyricsEdit}
          className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 cursor-pointer"
          title="Editar / Pegar Letra"
        >
          <FileEdit className="w-4 h-4" />
        </button>

        {onTogglePitchLane && hasPitch && (
          <button
            type="button"
            onClick={onTogglePitchLane}
            className={`p-2 rounded-xl border cursor-pointer ${
              showPitchLane
                ? "bg-cyan-500/20 border-cyan-400/40 text-cyan-200"
                : "bg-white/5 hover:bg-white/10 border-white/10 text-slate-400"
            }`}
            title="Barra de melodía (notas a cantar) en escenario y TV"
          >
            <Activity className="w-4 h-4" />
          </button>
        )}

        {onOpenTimingEditor && (
          <button
            type="button"
            onClick={onOpenTimingEditor}
            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 cursor-pointer"
            title="Sincronizar letra a mano (tocando Espacio) y armar duetos"
          >
            <Keyboard className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 cursor-pointer"
          title="Ajustes del motor"
        >
          <Settings className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onToggleFullscreen}
          className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 cursor-pointer"
          title="Pantalla completa"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
