import { useEffect, useState } from "react";
import { Eye, EyeOff, Printer, Wifi } from "lucide-react";
import type { AppSettings } from "../types/karaoke";
import { buildWifiQr } from "../wifi";
import { QrCode } from "./QrCode";

interface NetDetails {
  ip: string;
  override: string | null;
  ip_changed: boolean;
  adapter: string | null;
  mac: string | null;
  gateway: string | null;
  dhcp: boolean | null;
  wireless: boolean | null;
}

interface WifiSettingsProps {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
}

/** "WiFi para clientes": the network guests must join so the request QR can reach this PC. */
export function WifiSettings({ settings, onChange }: WifiSettingsProps) {
  const [showPass, setShowPass] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [net, setNet] = useState<NetDetails | null>(null);
  const [howOpen, setHowOpen] = useState(false);

  useEffect(() => {
    void fetch("/api/network-details")
      .then((r) => (r.ok ? r.json() : null))
      .then(setNet)
      .catch(() => {});
  }, []);

  const ssid = settings.wifi_ssid ?? "";
  const security = settings.wifi_security ?? "WPA";
  const password = settings.wifi_password ?? "";
  const set = (patch: Partial<AppSettings>) => onChange({ ...settings, ...patch });

  async function detect() {
    setDetecting(true);
    setMsg(null);
    try {
      const r = await fetch("/api/wifi/detect");
      const d = await r.json();
      if (d.ssid) {
        set({ wifi_ssid: d.ssid });
        setMsg(`Detectada: ${d.ssid}. Escribí la clave (Windows no la entrega).`);
      } else {
        setMsg(d.reason ?? "No se pudo detectar la red.");
      }
    } finally {
      setDetecting(false);
    }
  }

  const preview = ssid.trim()
    ? buildWifiQr({ ssid: ssid.trim(), password, security, hidden: Boolean(settings.wifi_hidden) })
    : "";

  return (
    <div className="p-3 rounded-xl bg-slate-950/70 border border-white/10 space-y-2.5 text-xs">
      <div className="font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
        <Wifi className="w-3.5 h-3.5" /> WiFi para clientes (pedidos por QR)
      </div>
      <p className="text-slate-400">
        Para pedir canciones, el celular tiene que estar en la <b className="text-slate-200">misma red que esta PC</b>.
        Si cargás la red, la TV y el cartel muestran un QR que conecta al WiFi sin escribir la clave.
      </p>

      <div className="flex gap-2">
        <input
          value={ssid}
          onChange={(e) => set({ wifi_ssid: e.target.value })}
          placeholder="Nombre de la red (SSID)"
          className="flex-1 rounded-xl bg-slate-900 border border-white/10 px-3 py-2 text-white"
        />
        <button
          type="button"
          disabled={detecting}
          onClick={() => void detect()}
          className="px-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer disabled:opacity-50"
          title="Usar la red WiFi a la que está conectada esta PC"
        >
          {detecting ? "..." : "Detectar"}
        </button>
      </div>

      <div className="flex gap-2">
        <select
          value={security}
          onChange={(e) => set({ wifi_security: e.target.value as AppSettings["wifi_security"] })}
          className="rounded-xl bg-slate-900 border border-white/10 px-2 py-2 text-white"
        >
          <option value="WPA">WPA/WPA2/WPA3</option>
          <option value="WEP">WEP</option>
          <option value="nopass">Sin clave</option>
        </select>
        {security !== "nopass" && (
          <div className="flex-1 relative">
            <input
              type={showPass ? "text" : "password"}
              value={password}
              onChange={(e) => set({ wifi_password: e.target.value })}
              placeholder="Clave del WiFi"
              className="w-full rounded-xl bg-slate-900 border border-white/10 pl-3 pr-9 py-2 text-white"
            />
            <button
              type="button"
              onClick={() => setShowPass((v) => !v)}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
            >
              {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.wifi_show_qr ?? true}
            onChange={(e) => set({ wifi_show_qr: e.target.checked })}
          />
          Mostrar QR del WiFi en la TV
        </label>
        <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(settings.wifi_hidden)}
            onChange={(e) => set({ wifi_hidden: e.target.checked })}
          />
          Red oculta
        </label>
      </div>

      {preview && (
        <div className="flex items-center gap-3">
          <QrCode value={preview} className="w-24 h-24 shrink-0" />
          <p className="text-slate-400">
            Probalo con la cámara de tu celular: tiene que ofrecerte conectarte a <b className="text-slate-200">{ssid}</b>.
            Si hay cambios sin guardar, guardá antes de imprimir.
          </p>
        </div>
      )}

      {net && (
        <div className="p-2.5 rounded-lg bg-slate-900/80 border border-white/10 space-y-1.5">
          <div className="font-semibold text-slate-200">IP fija para que el cartel no quede viejo</div>
          {net.ip_changed && (
            <div className="px-2 py-1.5 rounded-md bg-rose-500/15 border border-rose-400/30 text-rose-200">
              ⚠️ La IP de esta PC cambió: ahora es <b>{net.ip}</b> y el QR usa <b>{net.override}</b>. Los celulares no
              van a poder entrar. Reservá la IP en el router (abajo) o tocá "Usar esta IP" y reimprimí el cartel.
            </div>
          )}
          <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-slate-300">
            <span className="text-slate-500">IP actual</span>
            <span className="font-mono">
              {net.ip}
              {net.adapter ? ` (${net.wireless ? "WiFi" : "cable"}: ${net.adapter})` : ""}
            </span>
            {net.mac && (
              <>
                <span className="text-slate-500">MAC</span>
                <span className="font-mono">{net.mac.replace(/-/g, ":")}</span>
              </>
            )}
            {net.dhcp !== null && (
              <>
                <span className="text-slate-500">Asignación</span>
                <span>{net.dhcp ? "Automática (DHCP): puede cambiar al reiniciar el router" : "Fija en Windows"}</span>
              </>
            )}
            {net.gateway && (
              <>
                <span className="text-slate-500">Router</span>
                <a href={`http://${net.gateway}`} target="_blank" rel="noreferrer" className="font-mono text-cyan-300 underline">
                  http://{net.gateway}
                </a>
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => set({ guest_host_override: net.ip })}
              className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer"
            >
              Usar esta IP en el QR
            </button>
            <button
              type="button"
              onClick={() => setHowOpen((v) => !v)}
              className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer"
            >
              {howOpen ? "Ocultar" : "¿Cómo reservo la IP en el router?"}
            </button>
          </div>
          {howOpen && (
            <ol className="list-decimal pl-4 space-y-0.5 text-slate-300">
              <li>
                Entrá al router: {net.gateway ? <span className="font-mono">http://{net.gateway}</span> : "la IP del router"} (usuario y
                clave suelen estar en una etiqueta abajo del equipo).
              </li>
              <li>Buscá "DHCP", "LAN" o "Reserva de direcciones" (en algunos: "IP estática" / "Address Reservation").</li>
              <li>
                Agregá una reserva con la MAC <span className="font-mono">{(net.mac ?? "de esta PC").replace(/-/g, ":")}</span> y la IP{" "}
                <span className="font-mono">{net.ip}</span>. Guardá.
              </li>
              <li>Acá tocá "Usar esta IP en el QR", guardá los ajustes e imprimí el cartel.</li>
            </ol>
          )}
        </div>
      )}

      <div>
        <label className="block font-semibold text-slate-400 mb-1">
          Dirección de esta PC para el QR (opcional)
        </label>
        <input
          value={settings.guest_host_override ?? ""}
          onChange={(e) => set({ guest_host_override: e.target.value.trim() })}
          placeholder="Automática (ej: 192.168.0.50)"
          className="w-full rounded-xl bg-slate-900 border border-white/10 px-3 py-2 text-white"
        />
        <p className="mt-1 text-[10px] text-slate-500">
          Usala si reservaste una IP fija para esta PC en el router, así el cartel impreso no queda viejo.
        </p>
      </div>

      <div className="px-2.5 py-2 rounded-lg bg-amber-500/10 border border-amber-400/25 text-amber-200 text-[11px]">
        ⚠️ Si los celulares se conectan pero la página no abre, el router tiene activado el "aislamiento de clientes"
        (común en redes de invitados). Desactivalo o usá la red principal del local.
      </div>

      <button
        type="button"
        onClick={() => window.open("/?cartel=1", "_blank")}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-600/25 hover:bg-violet-600/40 border border-violet-400/30 text-violet-200 font-semibold cursor-pointer"
      >
        <Printer className="w-3.5 h-3.5" /> Imprimir cartel para las mesas
      </button>
      {msg && <p className="text-cyan-200">{msg}</p>}
    </div>
  );
}
