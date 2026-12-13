import { useMemo } from "react";
import qrcode from "qrcode-generator";

interface QrCodeProps {
  value: string;
  className?: string;
}

/** Crisp scalable QR (SVG) generated locally — no internet needed in the bar. */
export function QrCode({ value, className }: QrCodeProps) {
  const svg = useMemo(() => {
    if (!value) return "";
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }, [value]);
  if (!svg) return null;
  return (
    <div
      className={`bg-white rounded-2xl p-2 [&>svg]:w-full [&>svg]:h-full ${className ?? ""}`}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
