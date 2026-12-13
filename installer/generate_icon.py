import math
import struct
import zlib
from pathlib import Path


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def _encode_png(width: int, height: int, rgba: bytearray) -> bytes:
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw.extend(rgba[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 9)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def _blend_pixel(buf: bytearray, w: int, h: int, x: int, y: int, r: int, g: int, b: int, a: float) -> None:
    if x < 0 or y < 0 or x >= w or y >= h or a <= 0:
        return
    idx = (y * w + x) * 4
    inv = 1.0 - a
    buf[idx] = int(buf[idx] * inv + r * a)
    buf[idx + 1] = int(buf[idx + 1] * inv + g * a)
    buf[idx + 2] = int(buf[idx + 2] * inv + b * a)
    buf[idx + 3] = min(255, int(buf[idx + 3] + a * 255 * (1.0 - buf[idx + 3] / 255.0)))


def _render_icon(size: int) -> bytes:
    buf = bytearray(size * size * 4)
    cx = size * 0.5
    cy = size * 0.5
    rad = size * 0.22

    for y in range(size):
        for x in range(size):
            # Rounded square background (#0f172a with #7c3aed radial glow)
            dx = max(0.0, abs(x - cx + 0.5) - (size * 0.5 - rad))
            dy = max(0.0, abs(y - cy + 0.5) - (size * 0.5 - rad))
            dist = math.hypot(dx, dy) - rad
            if dist <= 1.0:
                aa = max(0.0, min(1.0, 1.0 - dist))
                glow = max(0.0, 1.0 - math.hypot(x - cx, y - cy) / (size * 0.65))
                r = int(15 + 95 * glow * glow)
                g = int(23 + 35 * glow * glow)
                b = int(42 + 175 * glow * glow)
                _blend_pixel(buf, size, size, x, y, r, g, b, aa)

    # Microphone capsule (center-left)
    mx, my = size * 0.44, size * 0.42
    mw, mh = size * 0.13, size * 0.22
    for y in range(size):
        for x in range(size):
            dx = abs(x - mx)
            dy = max(0.0, abs(y - my) - (mh - mw))
            d = math.hypot(dx, dy) - mw
            if d <= 1.0:
                _blend_pixel(buf, size, size, x, y, 241, 245, 249, max(0.0, min(1.0, 1.0 - d)))

    # Mic stand stem & base
    for y in range(int(size * 0.63), int(size * 0.78)):
        for x in range(int(mx - size * 0.03), int(mx + size * 0.03) + 1):
            _blend_pixel(buf, size, size, x, y, 203, 213, 225, 1.0)
    for y in range(int(size * 0.76), int(size * 0.81)):
        for x in range(int(mx - size * 0.14), int(mx + size * 0.14) + 1):
            _blend_pixel(buf, size, size, x, y, 203, 213, 225, 1.0)

    # Glowing cyan bouncing ball (top-right)
    bx, by, br = size * 0.69, size * 0.29, size * 0.12
    for y in range(size):
        for x in range(size):
            d = math.hypot(x - bx, y - by)
            if d <= br * 2.1:
                if d <= br:
                    _blend_pixel(buf, size, size, x, y, 34, 211, 238, 1.0)
                else:
                    glow_a = max(0.0, 1.0 - (d - br) / (br * 1.1)) * 0.55
                    _blend_pixel(buf, size, size, x, y, 34, 211, 238, glow_a)

    return _encode_png(size, size, buf)


def build_ico(out_path: Path) -> None:
    sizes = [256, 64, 48, 32, 16]
    images = [_render_icon(s) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = bytearray()
    for s, png_data in zip(sizes, images):
        w_byte = 0 if s >= 256 else s
        entries.extend(struct.pack("<BBBBHHII", w_byte, w_byte, 0, 0, 1, 32, len(png_data), offset))
        offset += len(png_data)
    out_path.write_bytes(header + bytes(entries) + b"".join(images))


if __name__ == "__main__":
    target = Path(__file__).resolve().parent / "karaoke.ico"
    build_ico(target)
    print("Icon generated:", target)
