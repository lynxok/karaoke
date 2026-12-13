// Organizer PIN: protects the console when other phones/PCs on the bar WiFi open the app.
// The PC running the backend never needs it (the server trusts localhost).

const PIN_KEY = "lynx.organizerPin";

export function getPin(): string {
  try {
    return localStorage.getItem(PIN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setPin(pin: string): void {
  try {
    if (pin) localStorage.setItem(PIN_KEY, pin);
    else localStorage.removeItem(PIN_KEY);
  } catch {
    // ignore
  }
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

let installed = false;

/** Adds the X-Karaoke-Pin header to every /api/ call and announces 401s. */
export function installPinFetch(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    const isApi = url.startsWith("/api/") || url.includes(`${window.location.host}/api/`);
    if (isApi) {
      const pin = getPin();
      if (pin) {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.set("X-Karaoke-Pin", pin);
        init = { ...init, headers };
      }
    }
    return original(input, init).then((res) => {
      if (isApi && res.status === 401 && !url.includes("/api/guest/")) {
        window.dispatchEvent(new CustomEvent("lynx:pin-required"));
      }
      return res;
    });
  };
}
