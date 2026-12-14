import { useEffect, useState } from "react";
import { Check, Download, ImagePlus, Plus, Trash2, X } from "lucide-react";
import type { KaraokeAudioEngine } from "../audio/karaokeAudioEngine";
import { LatencyCalibration } from "./LatencyCalibration";
import { StorageManager } from "./StorageManager";
import { WifiSettings } from "./WifiSettings";
import { LogViewer } from "./LogViewer";
import type { AiModelItem, AppSettings, LiveSyncState, PartyState } from "../types/karaoke";

interface SettingsModalProps {
  open: boolean;
  venueName: string;
  venueLogoUrl: string | null;
  outputSinkId: string;
  onClose: () => void;
  onBrandingUpdated: (data: { party?: PartyState; live?: LiveSyncState }) => void;
  onSelectOutputSink: (sinkId: string) => void;
  engine?: KaraokeAudioEngine | null;
  onSongsChanged?: () => void;
}

export function SettingsModal({
  open,
  venueName,
  venueLogoUrl,
  outputSinkId,
  onClose,
  onBrandingUpdated,
  onSelectOutputSink,
  engine = null,
  onSongsChanged,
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
  const [models, setModels] = useState<AiModelItem[]>([]);
  const [dlState, setDlState] = useState<{ model_id: string | null; state: string; progress: number; message: string } | null>(null);
  const [customName, setCustomName] = useState("");
  const [customKind, setCustomKind] = useState<"whisper" | "mdx">("whisper");
  const [customSource, setCustomSource] = useState("");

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
    void fetch("/api/models")
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => setModels(list));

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

        <LatencyCalibration engine={engine} sinkId={outputSinkId} />

        {/* Security + guest requests */}
        <div className="p-3 rounded-xl bg-slate-950/70 border border-white/10 space-y-2.5 text-xs">
          <div className="font-bold uppercase tracking-wider text-rose-300">Seguridad y pedidos por celular</div>
          <div>
            <label className="block font-semibold text-slate-400 mb-1">
              PIN del organizador (para otros dispositivos de la red; vacío = sin PIN)
            </label>
            <input
              type="password"
              inputMode="numeric"
              value={settings.organizer_pin ?? ""}
              onChange={(e) => setSettings({ ...settings, organizer_pin: e.target.value.trim() })}
              placeholder="Ej: 2580"
              className="w-full rounded-xl bg-slate-900 border border-white/10 px-3 py-2 text-white"
            />
            <p className="mt-1 text-[10px] text-slate-500">
              Esta PC nunca lo pide. Sin PIN, cualquiera en el WiFi puede manejar la cola o borrar canciones.
            </p>
          </div>
          <label className="flex items-center justify-between gap-2 cursor-pointer">
            <span className="text-slate-300">Permitir que los clientes pidan canciones por QR</span>
            <input
              type="checkbox"
              checked={(settings.guest_requests ?? "auto") !== "off"}
              onChange={(e) => setSettings({ ...settings, guest_requests: e.target.checked ? "auto" : "off" })}
            />
          </label>
          <label className="flex items-center justify-between gap-2">
            <span className="text-slate-300">Máximo de pedidos en cola por persona</span>
            <input
              type="number"
              min={1}
              max={10}
              value={settings.guest_max_pending ?? 2}
              onChange={(e) => setSettings({ ...settings, guest_max_pending: Math.max(1, Number(e.target.value) || 1) })}
              className="w-16 rounded-lg bg-slate-900 border border-white/10 px-2 py-1 text-white text-right"
            />
          </label>
        </div>

        <WifiSettings settings={settings} onChange={setSettings} />

        <StorageManager onSongsChanged={onSongsChanged} />

        <LogViewer />

        {/* Extensible AI Models Manager */}
        <div className="p-3 rounded-xl bg-slate-950/70 border border-white/10 space-y-2.5 text-xs">
          <div className="font-bold uppercase tracking-wider text-violet-300">
            Modelos de IA Locales (Descargar / Activar)
          </div>
          {dlState?.state === "downloading" && (
            <div className="px-2.5 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-400/30 text-cyan-200">
              {dlState.message}
            </div>
          )}
          <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
            {models.map((m) => (
              <div key={m.id} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-900/90 border border-white/5">
                <div className="min-w-0">
                  <div className="font-semibold text-white truncate">
                    {m.name} {m.size_mb > 0 && <span className="text-slate-400">({m.size_mb} MB)</span>}
                  </div>
                  <div className="text-[10px] text-slate-400 truncate">{m.description}</div>
                </div>
                <div className="shrink-0">
                  {m.active ? (
                    <span className="px-2 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 font-bold flex items-center gap-1">
                      <Check className="w-3 h-3" /> Activo
                    </span>
                  ) : m.installed ? (
                    <button
                      type="button"
                      onClick={async () => {
                        await fetch(`/api/models/activate?model_id=${encodeURIComponent(m.id)}`, { method: "POST" });
                        const list = await (await fetch("/api/models")).json();
                        setModels(list);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-bold cursor-pointer"
                    >
                      Usar
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={dlState?.state === "downloading"}
                      onClick={async () => {
                        await fetch(`/api/models/download?model_id=${encodeURIComponent(m.id)}`, { method: "POST" });
                        const t = window.setInterval(async () => {
                          const st = await (await fetch("/api/models/download/status")).json();
                          setDlState(st);
                          if (st.state === "done" || st.state === "error") {
                            window.clearInterval(t);
                            const list = await (await fetch("/api/models")).json();
                            setModels(list);
                          }
                        }, 1000);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/35 text-cyan-200 font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Download className="w-3 h-3" /> Instalar
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-white/10 space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-300">Agregar modelo nuevo a futuro</div>
            <div className="grid grid-cols-3 gap-1.5">
              <input
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Nombre"
                className="rounded-lg bg-slate-900 border border-white/10 px-2 py-1 text-white"
              />
              <select
                value={customKind}
                onChange={(e) => setCustomKind(e.target.value as "whisper" | "mdx")}
                className="rounded-lg bg-slate-900 border border-white/10 px-2 py-1 text-white"
              >
                <option value="whisper">Whisper (Letra)</option>
                <option value="mdx">ONNX (Voz)</option>
              </select>
              <button
                type="button"
                onClick={async () => {
                  if (!customSource.trim()) return;
                  await fetch("/api/models/custom", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name: customName, kind: customKind, source: customSource }),
                  });
                  setCustomName("");
                  setCustomSource("");
                  setModels(await (await fetch("/api/models")).json());
                }}
                className="rounded-lg bg-white/10 hover:bg-white/20 text-white font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus className="w-3 h-3" /> Sumar
              </button>
            </div>
            <input
              value={customSource}
              onChange={(e) => setCustomSource(e.target.value)}
              placeholder={customKind === "whisper" ? "ID HuggingFace o tamaño (ej: Systran/faster-whisper-large-v3)" : "URL directa al .onnx"}
              className="w-full rounded-lg bg-slate-900 border border-white/10 px-2 py-1 text-white"
            />
          </div>
        </div>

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
