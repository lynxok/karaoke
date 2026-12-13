import { useState } from "react";
import { X } from "lucide-react";
import type { SongRecord } from "../types/karaoke";

interface LyricsEditModalProps {
  song: SongRecord | null;
  open: boolean;
  onClose: () => void;
  onUpdated: (song: SongRecord) => void;
}

export function LyricsEditModal({ song, open, onClose, onUpdated }: LyricsEditModalProps) {
  const [text, setText] = useState(() => song?.lyrics.map((l) => l.text).join("\n") ?? "");
  const [saving, setSaving] = useState(false);
  const [resyncing, setResyncing] = useState(false);

  if (!open || !song) return null;

  async function handleResync() {
    if (!song) return;
    setResyncing(true);
    try {
      const res = await fetch(`/api/songs/${song.id}/retranscribe`, { method: "POST" });
      if (res.ok) {
        const updated = await res.json();
        onUpdated(updated);
        onClose();
      }
    } finally {
      setResyncing(false);
    }
  }

  async function handleSave() {
    if (!song) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/songs/${song.id}/lyrics`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plain_text: text }),
      });
      if (res.ok) {
        onUpdated(await res.json());
        onClose();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-xl rounded-2xl bg-slate-900 border border-white/15 p-5 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-white">Editar o Pegar Letra</h3>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-white cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={12}
          placeholder="Pegá la letra línea por línea..."
          className="w-full rounded-xl bg-slate-950 border border-white/10 p-3 text-sm text-white focus:outline-none focus:border-violet-500"
        />
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={resyncing || saving}
            onClick={() => void handleResync()}
            className="px-3.5 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/30 text-cyan-200 text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            {resyncing ? "Analizando voz..." : "Re-sincronizar con IA"}
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl bg-white/5 text-slate-300 text-sm cursor-pointer">
              Cancelar
            </button>
            <button
              type="button"
              disabled={saving || resyncing}
              onClick={() => void handleSave()}
              className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-bold cursor-pointer"
            >
              {saving ? "Sincronizando..." : "Guardar y Sincronizar"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
