import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, "..", "public", "icons");
mkdirSync(outDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    sig,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", deflateSync(raw, { level: 9 })),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const r = size * 0.22;
  const pad = size * 0.04;

  function setPixel(x, y, cr, cg, cb, ca) {
    const idx = (y * size + x) * 4;
    const srcA = ca / 255;
    const dstA = rgba[idx + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0) return;
    rgba[idx] = Math.round((cr * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
    rgba[idx + 1] = Math.round(
      (cg * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA,
    );
    rgba[idx + 2] = Math.round(
      (cb * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA,
    );
    rgba[idx + 3] = Math.round(outA * 255);
  }

  // Rounded square gradient background (deep indigo to crisp cyan-blue)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const left = pad + r;
      const right = size - pad - r;
      const top = pad + r;
      const bottom = size - pad - r;
      const dx = px < left ? left - px : px > right ? px - right : 0;
      const dy = py < top ? top - py : py > bottom ? py - bottom : 0;
      const dist = Math.hypot(dx, dy) - r;
      if (dist <= 0.75) {
        const alpha =
          dist <= -0.75 ? 255 : Math.round(((0.75 - dist) / 1.5) * 255);
        const t = (x + y) / (2 * size);
        const cr = Math.round(37 + (14 - 37) * t);
        const cg = Math.round(99 + (165 - 99) * t);
        const cb = Math.round(235 + (233 - 235) * t);
        setPixel(x, y, cr, cg, cb, alpha);
      }
    }
  }

  // White play triangle + downward download bar
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;

      // Play triangle centered upper-middle
      const triLeft = 0.34;
      const triRight = 0.7;
      const triCenterY = 0.43;
      const triHalfH = 0.21;
      if (nx >= triLeft && nx <= triRight) {
        const progress = (nx - triLeft) / (triRight - triLeft);
        const maxDy = triHalfH * (1 - progress);
        if (Math.abs(ny - triCenterY) <= maxDy) {
          setPixel(x, y, 255, 255, 255, 255);
        }
      }

      // Download tray bar at bottom
      const inBar = nx >= 0.26 && nx <= 0.74 && ny >= 0.73 && ny <= 0.81;
      if (inBar) {
        setPixel(x, y, 255, 255, 255, 240);
      }
    }
  }

  return encodePng(size, size, rgba);
}

for (const size of [16, 48, 128]) {
  writeFileSync(join(outDir, `icon${size}.png`), renderIcon(size));
}
console.log("Generated icons in", outDir);
