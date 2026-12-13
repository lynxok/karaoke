import { useEffect, useState } from "react";
import { HardDrive, Trash2 } from "lucide-react";

interface StorageSong {
  id: string;
  title: string;
  artist?: string | null;
  bytes: number;
  video_bytes: number;
  created_at: string;
  last_played_at?: string | null;
  status: string;
}

interface StorageInfo {
  total_bytes: number;
  disk_free_bytes: number | null;
  songs: StorageSong[];
}

function fmtBytes(b: number | null | undefined): string {
  if (b === null || b === undefined) return "—";
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  return `${Math.round(b / 1e6)} MB`;
}

function ago(iso?: string | null): string {
  if (!iso) return "nunca";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return "hoy";
  if (days === 1) return "ayer";
  return `hace ${days} días`;
}

export function StorageManager({ onSongsChanged }: { onSongsChanged?: () => void }) {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [days, setDays] = useState(30);

  const load = () =>
    void fetch("/api/storage")
      .then((r) => (r.ok ? r.json() : null))
      .then(setInfo)
      .catch(() => setInfo(null));

  useEffect(load, []);

  async function cleanup(body: Record<string, unknown>, confirmText: string) {
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/storage/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      setMsg(`Liberado ${fmtBytes(d.freed_bytes)}${d.deleted?.length ? ` · ${d.deleted.length} canciones borradas` : ""}.`);
      load();
      onSongsChanged?.();
    } finally {
      setBusy(false);
    }
  }

  const videoBytes = info?.songs.reduce((a, s) => a + s.video_bytes, 0) ?? 0;

  return (
    <div className="p-3 rounded-xl bg-slate-950/70 border border-white/10 space-y-2.5 text-xs">
      <div className="font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
        <HardDrive className="w-3.5 h-3.5" /> Espacio en disco
      </div>
      {info ? (
        <>
          <div className="text-slate-300">
            Biblioteca: <b className="text-white">{fmtBytes(info.total_bytes)}</b> en {info.songs.length} canciones · libre en
            disco: <b className="text-white">{fmtBytes(info.disk_free_bytes)}</b>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || videoBytes === 0}
              onClick={() =>
                void cleanup(
                  { drop_videos: true },
                  `¿Borrar los videos de fondo de YouTube (${fmtBytes(videoBytes)})? Las pistas y letras quedan.`
                )
              }
              className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer disabled:opacity-40"
            >
              Borrar videos ({fmtBytes(videoBytes)})
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void cleanup(
                    { unused_days: days },
                    `¿Borrar las canciones que nadie cantó en los últimos ${days} días? No se puede deshacer.`
                  )
                }
                className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-rose-200 cursor-pointer"
              >
                Borrar no usadas en
              </button>
              <select
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
                className="rounded-lg bg-slate-900 border border-white/10 px-1.5 py-1 text-white"
              >
                {[7, 30, 60, 90, 180].map((d) => (
                  <option key={d} value={d}>
                    {d} días
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
            {info.songs.slice(0, 30).map((s) => (
              <div key={s.id} className="flex items-center gap-2 px-2 py-1 rounded-lg bg-slate-900/70">
                <span className="flex-1 min-w-0 truncate text-slate-200">{s.title}</span>
                <span className="text-slate-500 shrink-0">{ago(s.last_played_at)}</span>
                <span className="w-14 text-right text-slate-300 tabular-nums shrink-0">{fmtBytes(s.bytes)}</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void cleanup({ song_ids: [s.id] }, `¿Borrar "${s.title}"?`)}
                  className="p-1 text-slate-500 hover:text-rose-300 cursor-pointer"
                  title="Borrar"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
          <p className="text-[10px] text-slate-500">Nunca se borran canciones que están en la cola o sonando.</p>
        </>
      ) : (
        <p className="text-slate-500">Cargando...</p>
      )}
      {msg && <p className="text-cyan-200">{msg}</p>}
    </div>
  );
}
