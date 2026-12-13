import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Loader2, Mic2, Search, Youtube } from "lucide-react";
import type { YouTubeSearchResult } from "../types/karaoke";

interface GuestInfo {
  enabled: boolean;
  venue_name: string;
  venue_logo_url: string | null;
  queue_length: number;
  max_pending: number;
}

interface LibrarySong {
  id: string;
  title: string;
  artist?: string | null;
  thumbnail?: string | null;
  duration: number;
}

const NAME_KEY = "lynx.guestName";

function fmtDur(sec: number): string {
  if (!sec) return "";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Mobile page opened from the QR on the TV: guests add themselves to the singing queue. */
export function GuestRequest() {
  const [info, setInfo] = useState<GuestInfo | null>(null);
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem(NAME_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [tab, setTab] = useState<"library" | "youtube">("library");
  const [library, setLibrary] = useState<LibrarySong[]>([]);
  const [filter, setFilter] = useState("");
  const [ytQuery, setYtQuery] = useState("");
  const [ytResults, setYtResults] = useState<YouTubeSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ title: string; position: number } | null>(null);

  useEffect(() => {
    void fetch("/api/guest/info")
      .then((r) => r.json())
      .then(setInfo)
      .catch(() => setInfo(null));
    void fetch("/api/guest/songs")
      .then((r) => (r.ok ? r.json() : []))
      .then(setLibrary)
      .catch(() => setLibrary([]));
  }, []);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return library;
    return library.filter((s) => `${s.title} ${s.artist ?? ""}`.toLowerCase().includes(q));
  }, [filter, library]);

  async function searchYoutube() {
    if (ytQuery.trim().length < 2) return;
    setSearching(true);
    setError(null);
    try {
      const r = await fetch(`/api/guest/search?q=${encodeURIComponent(ytQuery.trim())}`);
      if (!r.ok) throw new Error((await r.json()).detail ?? "No se pudo buscar.");
      setYtResults(await r.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo buscar.");
    } finally {
      setSearching(false);
    }
  }

  async function request(body: Record<string, unknown>) {
    const singers = name.trim();
    if (!singers) {
      setError("Primero poné tu nombre (o el de tu grupo).");
      return;
    }
    try {
      localStorage.setItem(NAME_KEY, singers);
    } catch {
      // ignore
    }
    setSending(true);
    setError(null);
    try {
      const r = await fetch("/api/guest/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ singers, ...body }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.detail ?? "No se pudo agregar.");
      setDone({ title: data.title, position: data.position });
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo agregar.");
    } finally {
      setSending(false);
    }
  }

  if (info && !info.enabled) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-white p-6 text-center">
        <div className="space-y-2">
          <Mic2 className="w-10 h-10 mx-auto text-violet-400" />
          <h1 className="text-xl font-black">Pedidos cerrados</h1>
          <p className="text-slate-400 text-sm">Acercate al organizador para anotarte.</p>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-white p-6 text-center">
        <div className="space-y-4 max-w-sm">
          <CheckCircle2 className="w-16 h-16 mx-auto text-emerald-400" />
          <h1 className="text-2xl font-black">¡Listo, {name.trim()}!</h1>
          <p className="text-slate-300">
            Pediste <span className="font-bold text-white">{done.title}</span>.
          </p>
          <p className="text-lg font-bold text-cyan-300">Estás #{done.position} en la cola</p>
          <p className="text-xs text-slate-500">Mirá la pantalla: te van a llamar cuando sea tu turno.</p>
          <button
            type="button"
            onClick={() => setDone(null)}
            className="w-full py-3 rounded-xl bg-white/10 font-bold cursor-pointer"
          >
            Pedir otra
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <header className="sticky top-0 z-10 bg-slate-950/95 backdrop-blur border-b border-white/10 p-4 space-y-3">
        <div className="flex items-center gap-3">
          {info?.venue_logo_url ? (
            <img src={info.venue_logo_url} alt="" className="h-10 w-auto max-w-[120px] object-contain" />
          ) : (
            <Mic2 className="w-7 h-7 text-violet-400" />
          )}
          <div className="min-w-0">
            <h1 className="font-black truncate">{info?.venue_name || "LYNX Karaoke"}</h1>
            <p className="text-xs text-slate-400">
              Pedí tu canción · {info?.queue_length ?? 0} en la cola
            </p>
          </div>
        </div>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder="Tu nombre (ej: Sofi y Juan)"
          className="w-full rounded-xl bg-slate-900 border border-white/15 px-4 py-3 text-base"
        />
        <div className="grid grid-cols-2 gap-2 text-sm font-bold">
          <button
            type="button"
            onClick={() => setTab("library")}
            className={`py-2 rounded-xl cursor-pointer ${tab === "library" ? "bg-violet-600" : "bg-white/5 text-slate-300"}`}
          >
            Listas para cantar
          </button>
          <button
            type="button"
            onClick={() => setTab("youtube")}
            className={`py-2 rounded-xl cursor-pointer flex items-center justify-center gap-1.5 ${
              tab === "youtube" ? "bg-violet-600" : "bg-white/5 text-slate-300"
            }`}
          >
            <Youtube className="w-4 h-4" /> Buscar otra
          </button>
        </div>
        {error && <p className="text-sm text-rose-400">{error}</p>}
      </header>

      <main className="p-4 space-y-2 pb-16">
        {tab === "library" ? (
          <>
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filtrar por tema o artista..."
                className="w-full rounded-xl bg-slate-900 border border-white/10 pl-9 pr-3 py-2.5 text-sm"
              />
            </div>
            {filtered.length === 0 && (
              <p className="text-center text-slate-500 text-sm py-8">
                No hay coincidencias. Probá en "Buscar otra".
              </p>
            )}
            {filtered.map((s) => (
              <button
                key={s.id}
                type="button"
                disabled={sending}
                onClick={() => void request({ song_id: s.id })}
                className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-slate-900/80 border border-white/5 text-left active:scale-[0.99] cursor-pointer disabled:opacity-50"
              >
                {s.thumbnail ? (
                  <img src={s.thumbnail} alt="" className="w-14 h-10 rounded-lg object-cover shrink-0" />
                ) : (
                  <div className="w-14 h-10 rounded-lg bg-violet-600/20 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-sm truncate">{s.title}</div>
                  <div className="text-xs text-slate-400 truncate">
                    {s.artist ?? ""} {s.duration ? `· ${fmtDur(s.duration)}` : ""}
                  </div>
                </div>
              </button>
            ))}
          </>
        ) : (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void searchYoutube();
              }}
              className="flex gap-2"
            >
              <input
                value={ytQuery}
                onChange={(e) => setYtQuery(e.target.value)}
                placeholder="Artista y canción..."
                className="flex-1 rounded-xl bg-slate-900 border border-white/10 px-3 py-2.5 text-sm"
              />
              <button type="submit" className="px-4 rounded-xl bg-violet-600 font-bold cursor-pointer">
                {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : "Buscar"}
              </button>
            </form>
            <p className="text-[11px] text-slate-500">
              Las canciones nuevas tardan unos minutos en prepararse: pedila con tiempo.
            </p>
            {ytResults.map((r) => (
              <button
                key={r.video_id}
                type="button"
                disabled={sending}
                onClick={() =>
                  void request({
                    youtube_url: r.url,
                    title: r.title,
                    thumbnail: r.thumbnail,
                    duration: r.duration,
                  })
                }
                className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-slate-900/80 border border-white/5 text-left cursor-pointer disabled:opacity-50"
              >
                <img src={r.thumbnail} alt="" className="w-16 h-10 rounded-lg object-cover shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-sm line-clamp-2">{r.title}</div>
                  <div className="text-xs text-slate-400 truncate">
                    {r.channel} {r.duration ? `· ${fmtDur(r.duration)}` : ""}
                  </div>
                </div>
              </button>
            ))}
          </>
        )}
      </main>
    </div>
  );
}
