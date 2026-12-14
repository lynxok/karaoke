import { useEffect, useRef, useState } from "react";
import { Copy, RefreshCw, ScrollText } from "lucide-react";

interface LogsResponse {
  backend: string[];
  launch: string[];
  backend_err: string[];
  log_dir: string;
}

/** In-app viewer of the engine log (only works while the server is up; otherwise use the Diagnóstico shortcut). */
export function LogViewer() {
  const [data, setData] = useState<LogsResponse | null>(null);
  const [tab, setTab] = useState<"backend" | "launch" | "backend_err">("backend");
  const [auto, setAuto] = useState(false);
  const [copied, setCopied] = useState(false);
  const boxRef = useRef<HTMLPreElement>(null);

  const load = () =>
    void fetch("/api/logs?lines=300")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setData(d))
      .catch(() => {});

  useEffect(load, []);
  useEffect(() => {
    if (!auto) return;
    const t = window.setInterval(load, 3000);
    return () => window.clearInterval(t);
  }, [auto]);
  useEffect(() => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [data, tab]);

  const lines = data?.[tab] ?? [];
  const tabs: [typeof tab, string][] = [
    ["backend", "Motor"],
    ["launch", "Lanzador"],
    ["backend_err", "Arranque"],
  ];

  return (
    <div className="p-3 rounded-xl bg-slate-950/70 border border-white/10 space-y-2 text-xs">
      <div className="font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
        <ScrollText className="w-3.5 h-3.5" /> Registro de la app
      </div>
      <div className="flex items-center gap-1.5">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`px-2 py-1 rounded-lg cursor-pointer ${tab === k ? "bg-violet-600 text-white" : "bg-white/5 text-slate-300"}`}
          >
            {label}
          </button>
        ))}
        <div className="flex-1" />
        <label className="flex items-center gap-1 text-slate-400 cursor-pointer whitespace-nowrap">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> en vivo
        </label>
        <button type="button" onClick={load} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 cursor-pointer" title="Actualizar">
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(lines.join("\n"));
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
          className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 cursor-pointer"
          title="Copiar"
        >
          <Copy className={`w-3.5 h-3.5 ${copied ? "text-emerald-400" : ""}`} />
        </button>
      </div>
      <pre
        ref={boxRef}
        className="h-48 overflow-auto rounded-lg bg-black/60 border border-white/5 p-2 font-mono text-[10.5px] leading-snug text-slate-300 whitespace-pre"
      >
        {lines.length === 0
          ? "(vacío)"
          : lines.map((l, i) => (
              <div
                key={i}
                className={/ERROR|CRITICAL|Traceback|Exception/.test(l) ? "text-rose-300" : /WARNING/.test(l) ? "text-amber-200" : /INICIADO|lista/.test(l) ? "text-emerald-300" : ""}
              >
                {l}
              </div>
            ))}
      </pre>
      <p className="text-[10px] text-slate-500">
        Carpeta: <span className="font-mono">{data?.log_dir ?? "..."}</span>. Si el motor no arranca, esta pantalla no
        abre: usá el acceso <b>"LYNX Karaoke - Diagnóstico"</b> del menú Inicio.
      </p>
    </div>
  );
}
