import { useEffect, useState } from "react";
import { Printer } from "lucide-react";
import { buildWifiQr, type GuestWifi } from "../wifi";
import { QrCode } from "./QrCode";

interface GuestInfoLite {
  venue_name: string;
  venue_logo_url: string | null;
  wifi: GuestWifi | null;
}

/** Printable table card (/?cartel=1): step 1 join the WiFi, step 2 request your song. */
export function QrPoster() {
  const [info, setInfo] = useState<GuestInfoLite | null>(null);
  const [guestUrl, setGuestUrl] = useState("");

  useEffect(() => {
    void fetch("/api/guest/info")
      .then((r) => r.json())
      .then(setInfo)
      .catch(() => {});
    void fetch("/api/network-info")
      .then((r) => r.json())
      .then((d) => setGuestUrl(d.guest_url ?? ""))
      .catch(() => {});
  }, []);

  const wifi = info?.wifi ?? null;

  return (
    <div className="min-h-screen bg-white text-slate-900 print:bg-white">
      <div className="print:hidden flex items-center justify-between gap-3 p-4 bg-slate-100 border-b">
        <p className="text-sm text-slate-600">
          Vista previa del cartel para las mesas. Imprimilo en A4 (sale de a dos por hoja si recortás por la línea).
        </p>
        <button
          type="button"
          onClick={() => window.print()}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white font-bold cursor-pointer"
        >
          <Printer className="w-4 h-4" /> Imprimir
        </button>
      </div>

      {[0, 1].map((copy) => (
        <section
          key={copy}
          className="mx-auto max-w-[180mm] h-[138mm] flex flex-col justify-center px-8 py-6 border-b-2 border-dashed border-slate-300 last:border-b-0"
        >
          <div className="flex items-center justify-center gap-3 mb-5">
            {info?.venue_logo_url && <img src={info.venue_logo_url} alt="" className="h-12 w-auto max-w-[140px] object-contain" />}
            <h1 className="text-3xl font-black tracking-tight">{info?.venue_name || "Karaoke"}</h1>
          </div>
          <h2 className="text-center text-xl font-bold mb-6">🎤 ¿Querés cantar? Anotate desde tu celular</h2>
          <div className={`grid gap-8 ${wifi ? "grid-cols-2" : "grid-cols-1 max-w-[70mm] mx-auto"}`}>
            {wifi && (
              <div className="flex flex-col items-center text-center gap-2">
                <div className="text-sm font-black uppercase tracking-widest text-violet-700">Paso 1 · Conectate al WiFi</div>
                <QrCode value={buildWifiQr(wifi)} className="w-[55mm] h-[55mm] border border-slate-200" />
                <div className="text-sm">
                  Red: <b>{wifi.ssid}</b>
                  {wifi.security !== "nopass" && wifi.password && (
                    <>
                      <br />
                      Clave: <b className="font-mono">{wifi.password}</b>
                    </>
                  )}
                </div>
              </div>
            )}
            <div className="flex flex-col items-center text-center gap-2">
              <div className="text-sm font-black uppercase tracking-widest text-violet-700">
                {wifi ? "Paso 2 · Pedí tu canción" : "Escaneá y pedí tu canción"}
              </div>
              {guestUrl && <QrCode value={guestUrl} className="w-[55mm] h-[55mm] border border-slate-200" />}
              <div className="text-xs font-mono text-slate-500 break-all">{guestUrl}</div>
            </div>
          </div>
        </section>
      ))}
    </div>
  );
}
