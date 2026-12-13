import { useEffect, useState, type ReactNode } from "react";
import { Lock } from "lucide-react";
import { getPin, setPin } from "../auth";

/** Asks for the organizer PIN when the console is opened from another device on the network. */
export function PinGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"checking" | "locked" | "open">("checking");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    try {
      const r = await fetch("/api/auth/check");
      const data = await r.json();
      setState(data.pin_required && !data.pin_ok ? "locked" : "open");
    } catch {
      setState("open");
    }
  };

  useEffect(() => {
    void check();
    const onRequired = () => setState("locked");
    window.addEventListener("lynx:pin-required", onRequired);
    return () => window.removeEventListener("lynx:pin-required", onRequired);
  }, []);

  if (state === "checking") return null;
  if (state === "open") return <>{children}</>;

  const submit = async () => {
    setPin(value.trim());
    const r = await fetch("/api/auth/check");
    const data = await r.json();
    if (data.pin_ok) {
      // reconnect sockets with the new PIN
      window.location.reload();
    } else {
      setError("PIN incorrecto.");
      setPin(getPin() === value.trim() ? "" : getPin());
    }
  };

  return (
    <div className="h-screen w-screen flex items-center justify-center bg-slate-950 text-white p-6">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="w-full max-w-xs space-y-4 text-center"
      >
        <div className="mx-auto w-16 h-16 rounded-2xl bg-violet-600/20 border border-violet-500/30 flex items-center justify-center">
          <Lock className="w-8 h-8 text-violet-300" />
        </div>
        <h1 className="text-xl font-black">Consola del Organizador</h1>
        <p className="text-sm text-slate-400">Ingresá el PIN que configuraste en la PC del karaoke.</p>
        <input
          autoFocus
          inputMode="numeric"
          type="password"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          className="w-full text-center tracking-[0.5em] text-2xl font-black rounded-xl bg-slate-900 border border-white/15 px-3 py-3"
        />
        {error && <p className="text-sm text-rose-400">{error}</p>}
        <button type="submit" className="w-full py-3 rounded-xl bg-violet-600 hover:bg-violet-500 font-bold cursor-pointer">
          Entrar
        </button>
        <a href="/?pedir=1" className="block text-xs text-cyan-300 underline">
          ¿Querés pedir una canción? Entrá acá
        </a>
      </form>
    </div>
  );
}
