import { useEffect, useState } from "react";
import { ImagePlus, Trash2, X } from "lucide-react";
import type { AppSettings, LiveSyncState, PartyState } from "../types/karaoke";

interface SettingsModalProps {
  open: boolean;
  venueName: string;
  venueLogoUrl: string | null;
  outputSinkId: string;
  onClose: () => void;
  onBrandingUpdated: (data: { party?: PartyState; live?: LiveSyncState }) => void;
  onSelectOutputSink: (sinkId: string) => void;
}

export function SettingsModal({
  open,
  venueName,
  venueLogoUrl,
  outputSinkId,
  onClose,
  onBrandingUpdated,
  onSelectOutputSink,
}: SettingsModalProps) {
  const [settings, setSettings] = useState<AppSettings>({
    separation_mode: "cpu_fast",
    download_video_bg: true,
    groq_api_key: "",
    replicate_api_token: "",
  });
  const [localVenueName, setLocalVenueName] = useState(venueName);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [clearLogo, setClearLogo] = useState(false);
  const [audioOutputs, setAudioOutputs] = useState<{ deviceId: string; label: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [checkingUpd, setCheckingUpd] = useState(false);
  const [updMsg, setUpdMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLocalVenueName(venueName);
    setLogoFile(null);
    setClearLogo(false);

    void fetch("/api/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setSettings(data);
      });

    if (navigator.mediaDevices?.enumerateDevices) {
      void navigator.mediaDevices.enumerateDevices().then((devs) => {
        setAudioOutputs(
          devs
            .filter((d) => d.kind === "audiooutput")
            .map((d, idx) => ({
              deviceId: d.deviceId,
              label: d.label || `Salida de Audio ${idx + 1}`,
            }))
        );
      });
    }
  }, [open, venueName]);

  if (!open) return null;

  async function handleSave() {
    setSaving(true);
    try {
      await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });

      const form = new FormData();
      form.append("venue_name", localVenueName);
      form.append("clear_logo", clearLogo ? "true" : "false");
      if (logoFile) form.append("logo", logoFile);
      const bRes = await fetch("/api/party/branding", { method: "POST", body: form });
      if (bRes.ok) {
        onBrandingUpdated(await bRes.json());
      }
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-slate-900 border border-white/15 p-5 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-white">Ajustes y Marca del Negocio</h3>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-white cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Venue Branding */}
        <div className="p-3 rounded-xl bg-slate-950/70 border border-white/10 space-y-2.5 text-sm">
          <div className="text-xs font-bold uppercase tracking-wider text-cyan-300">
            Marca del Negocio en Pantalla TV
          </div>
          <input
            value={localVenueName}
            onChange={(e) => setLocalVenueName(e.target.value)}
            placeholder="Nombre del Bar / Negocio..."
            className="w-full rounded-xl bg-slate-900 border border-white/10 px-3 py-2 text-xs text-white"
          />

          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-600/25 hover:bg-violet-600/40 border border-violet-400/30 text-violet-200 text-xs font-semibold cursor-pointer">
              <ImagePlus className="w-4 h-4" />
              <span>{logoFile ? logoFile.name : "Subir Logo (PNG/SVG/JPG)"}</span>
              <input
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.svg,.gif"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setLogoFile(f);
                  if (f) setClearLogo(false);
                }}
              />
            </label>
            {(venueLogoUrl || logoFile) && !clearLogo && (
              <button
                type="button"
                onClick={() => {
                  setLogoFile(null);
                  setClearLogo(true);
                }}
                className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 cursor-pointer"
                title="Quitar logo"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* HDMI / PC Audio Output Device */}
        {audioOutputs.length > 0 && (
          <div className="space-y-1 text-sm">
            <label className="block text-xs font-semibold text-slate-300">
              Salida de Audio (Parlantes PC / HDMI TV)
            </label>
            <select
              value={outputSinkId}
              onChange={(e) => onSelectOutputSink(e.target.value)}
              className="w-full rounded-xl bg-slate-950 border border-white/10 px-3 py-2 text-xs text-white"
            >
              {audioOutputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Engine settings */}
        <div className="space-y-3 text-sm pt-1 border-t border-white/10">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1">Modo de Separación de Voz</label>
            <select
              value={settings.separation_mode}
              onChange={(e) =>
                setSettings({ ...settings, separation_mode: e.target.value as AppSettings["separation_mode"] })
              }
              className="w-full rounded-xl bg-slate-950 border border-white/10 px-3 py-2 text-white text-xs"
            >
              <option value="cpu_fast">CPU Rápido ($0/mes — MDX 28MB)</option>
              <option value="cpu_hq">CPU Karaoke HQ ($0/mes — MDX KARA 2)</option>
              <option value="cloud_replicate">Cloud Turbo (Replicate API)</option>
            </select>
          </div>

          <label className="flex items-center justify-between py-1">
            <span className="text-slate-300 text-xs font-semibold">Descargar video 480p de fondo</span>
            <input
              type="checkbox"
              checked={settings.download_video_bg}
              onChange={(e) => setSettings({ ...settings, download_video_bg: e.target.checked })}
              className="accent-violet-500 w-4 h-4"
            />
          </label>

          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              Groq API Key (opcional, letra ultra-rápida)
            </label>
            <input
              type="password"
              value={settings.groq_api_key}
              onChange={(e) => setSettings({ ...settings, groq_api_key: e.target.value })}
              placeholder="gsk_..."
              className="w-full rounded-xl bg-slate-950 border border-white/10 px-3 py-2 text-xs text-white"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={checkingUpd}
              onClick={async () => {
                setCheckingUpd(true);
                setUpdMsg(null);
                try {
                  const r = await fetch("/api/update/check");
                  if (r.ok) {
                    const u = await r.json();
                    setUpdMsg(
                      u.update_available
                        ? `Nueva versión v${u.latest_version} disponible`
                        : `v${u.current_version} (al día)`
                    );
                  }
                } finally {
                  setCheckingUpd(false);
                }
              }}
              className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-300 cursor-pointer"
            >
              {checkingUpd ? "Buscando..." : "Buscar actualizaciones"}
            </button>
            {updMsg && <span className="text-[11px] text-cyan-300">{updMsg}</span>}
          </div>

          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl bg-white/5 text-slate-300 text-sm cursor-pointer">
              Cancelar
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-bold cursor-pointer"
            >
              {saving ? "Guardando..." : "Guardar"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
