export type WifiSecurity = "WPA" | "WEP" | "nopass";

export interface GuestWifi {
  ssid: string;
  password: string;
  security: WifiSecurity;
  hidden: boolean;
}

/** Escapes the characters the WIFI: QR format reserves. */
function esc(v: string): string {
  return v.replace(/([\\;,:"])/g, "\\$1");
}

/**
 * Standard "join network" QR payload, understood by the camera app on iPhone and Android:
 * scanning it offers to connect without typing the password.
 */
export function buildWifiQr(w: GuestWifi): string {
  const parts = [`T:${w.security}`, `S:${esc(w.ssid)}`];
  if (w.security !== "nopass" && w.password) parts.push(`P:${esc(w.password)}`);
  if (w.hidden) parts.push("H:true");
  return `WIFI:${parts.join(";")};;`;
}
