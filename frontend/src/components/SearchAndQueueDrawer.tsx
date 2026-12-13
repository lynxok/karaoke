import { useState } from "react";
import { Link2, Loader2, Play, Plus, Search, Trash2, UploadCloud, X } from "lucide-react";
import type { SongRecord, YouTubeSearchResult } from "../types/karaoke";

interface SearchAndQueueDrawerProps {
  open: boolean;
  songs: SongRecord[];
  activeSongId: string | null;
  queueIds: string[];
  autoNext: boolean;
  onClose: () => void;
  onSelectSong: (id: string) => void;
  onEnqueueSong: (id: string) => void;
  onDeleteSong: (id: string) => void;
  onToggleAutoNext: () => void;
  onSongCreated: (song: SongRecord, playNow: boolean) => void;
}

function fmtDur(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, "0")}`;
}

export function SearchAndQueueDrawer({
  open,
  songs,
  activeSongId,
  queueIds,
  autoNext,
  onClose,
  onSelectSong,
  onEnqueueSong,
  onDeleteSong,
  onToggleAutoNext,
  onSongCreated,
}: SearchAndQueueDrawerProps) {
  const [tab, setTab] = useState<"search" | "upload" | "queue" | "library">("search");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<YouTubeSearchResult[]>([]);
  const [ytUrl, setYtUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setError(null);
    setSearching(true);
    try {
      const res = await fetch(`/api/youtube/search?q=${encodeURIComponent(query.trim())}`);
      if (!res.ok) throw new Error(await res.text());
      setResults(await res.json());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error buscando en YouTube");
    } finally {
      setSearching(false);
    }
  }

  async function addYoutube(item: { url: string; title?: string; thumbnail?: string; duration?: number }, playNow: boolean) {
    setError(null);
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
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const created: SongRecord = await res.json();
      onSongCreated(created, playNow);
      if (playNow) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error agregando canción");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleFileUpload(file: File) {
    setError(null);
    setSubmitting(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/songs/upload", { method: "POST", body: form });
      if (!res.ok) throw new Error(await res.text());
      const created: SongRecord = await res.json();
      onSongCreated(created, true);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error subiendo archivo");
    } finally {
      setSubmitting(false);
    }
  }

  const queuedSongs = queueIds
    .map((id) => songs.find((s) => s.id === id))
    .filter((s): s is SongRecord => Boolean(s));

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-md h-full bg-slate-900 border-l border-white/10 flex flex-col shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/10">
          <h2 className="font-bold text-white text-base">LYNX Jukebox</h2>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-1 p-2 bg-slate-950/60 border-b border-white/10 text-xs font-semibold">
          {[
            { id: "search", label: "YouTube" },
            { id: "upload", label: "Link / MP3" },
            { id: "queue", label: `Cola (${queuedSongs.length})` },
            { id: "library", label: `Lista (${songs.length})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`py-2 rounded-lg transition cursor-pointer ${
                tab === t.id ? "bg-violet-600 text-white" : "text-slate-400 hover:bg-white/5"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="mx-3 mt-3 px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {tab === "search" && (
            <>
              <form onSubmit={handleSearch} className="flex gap-2">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Artista o canción (ej. Soda Stereo)..."
                  className="flex-1 rounded-xl bg-slate-950 border border-white/10 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500"
                />
                <button
                  type="submit"
                  disabled={searching}
                  className="px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                </button>
              </form>

              <div className="space-y-2">
                {results.map((r) => (
                  <div key={r.video_id} className="flex gap-3 p-2 rounded-xl bg-slate-950/70 border border-white/5 items-center">
                    <img src={r.thumbnail} alt="" className="w-20 h-12 rounded-lg object-cover shrink-0 bg-slate-800" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-white line-clamp-2">{r.title}</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {r.channel} • {fmtDur(r.duration)}
                      </p>
                    </div>
                    <div className="flex flex-col gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => addYoutube(r, true)}
                        className="px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3" /> Cantar
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => addYoutube(r, false)}
                        className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Cola
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === "upload" && (
            <div className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (ytUrl.trim()) void addYoutube({ url: ytUrl.trim() }, true);
                }}
                className="space-y-2 p-3 rounded-xl bg-slate-950/70 border border-white/10"
              >
                <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-violet-400" /> Pegar link de YouTube
                </label>
                <div className="flex gap-2">
                  <input
                    value={ytUrl}
                    onChange={(e) => setYtUrl(e.target.value)}
                    placeholder="https://www.youtube.com/watch?v=..."
                    className="flex-1 rounded-xl bg-slate-900 border border-white/10 px-3 py-2 text-xs text-white"
                  />
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-3 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold cursor-pointer"
                  >
                    Cargar
                  </button>
                </div>
              </form>

              <label className="flex flex-col items-center justify-center gap-2 p-8 rounded-2xl border-2 border-dashed border-white/15 hover:border-violet-500/50 bg-slate-950/40 cursor-pointer text-center">
                <UploadCloud className="w-8 h-8 text-violet-400" />
                <span className="text-sm font-semibold text-white">Subir MP3, WAV o MP4 local</span>
                <span className="text-xs text-slate-400">Hacé clic para elegir un archivo</span>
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

          {tab === "queue" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between px-2 py-1.5 rounded-xl bg-slate-950/70 border border-white/10 text-xs">
                <span className="text-slate-300 font-medium">Auto-Siguiente al terminar</span>
                <button
                  type="button"
                  onClick={onToggleAutoNext}
                  className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${
                    autoNext ? "bg-teal-500/25 text-teal-300" : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {autoNext ? "Activado" : "Manual"}
                </button>
              </div>
              {queuedSongs.length === 0 ? (
                <p className="text-center text-xs text-slate-500 py-8">La cola está vacía.</p>
              ) : (
                queuedSongs.map((s, idx) => (
                  <div
                    key={`${s.id}-${idx}`}
                    onClick={() => {
                      onSelectSong(s.id);
                      onClose();
                    }}
                    className="p-2.5 rounded-xl bg-slate-950/70 border border-white/10 flex items-center justify-between gap-2 cursor-pointer hover:border-violet-500/40"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white truncate">
                        {idx + 1}. {s.title}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">{s.stage_label}</p>
                    </div>
                    <span className="text-[11px] font-mono text-violet-300">{s.progress}%</span>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === "library" && (
            <div className="space-y-2">
              {songs.map((s) => (
                <div
                  key={s.id}
                  onClick={() => {
                    onSelectSong(s.id);
                    onClose();
                  }}
                  className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 cursor-pointer ${
                    s.id === activeSongId
                      ? "bg-violet-600/20 border-violet-500/50"
                      : "bg-slate-950/70 border-white/5 hover:border-white/20"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-white truncate">{s.title}</p>
                    <p className="text-[11px] text-slate-400 truncate">
                      {s.status === "done" ? "Listo" : `${s.progress}% • ${s.stage_label}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onEnqueueSong(s.id);
                      }}
                      className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
                      title="Agregar a la cola"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSong(s.id);
                      }}
                      className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                      title="Eliminar"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
