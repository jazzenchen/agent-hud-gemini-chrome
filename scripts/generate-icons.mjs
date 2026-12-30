#!/usr/bin/env node
/**
 * Zero-dependency PNG icon generator for Agent HUD for Gemini.
 * Generates real 16x16, 48x48, and 128x128 RGBA PNG files with a
 * rounded Gemini blue-violet badge and four-point sparkle emblem.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, "..", "extension", "icons");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Signed distance to a rounded rectangle centered at (0, 0) with half-size (bx, by) and corner radius r.
 */
function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return out + inside - r;
}

/**
 * Four-point Gemini star mask using an astroid-like superellipse: |x|^p + |y|^p <= R^p.
 */
function starCoverage(nx, ny, radius) {
  const p = 0.56;
  const val = Math.pow(Math.abs(nx), p) + Math.pow(Math.abs(ny), p);
  const limit = Math.pow(radius, p);
  return 1 - smoothstep(limit - 0.045, limit + 0.045, val);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const half = size / 2;
  const boxHalf = half - Math.max(0.5, size * 0.04);
  const corner = size * 0.24;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5 - half;
      const py = y + 0.5 - half;
      const nx = px / half;
      const ny = py / half;

      const dist = sdRoundedBox(px, py, boxHalf, boxHalf, corner);
      const bgAlpha = 1 - smoothstep(-0.7, 0.7, dist);

      if (bgAlpha <= 0) continue;

      // Diagonal Gemini gradient: #2563EB (top-left) -> #7C3AED (mid) -> #38BDF8 (bottom-right)
      const g = clamp((nx + ny + 2) / 4, 0, 1);
      let r;
      let gr;
      let b;
      if (g < 0.55) {
        const t = g / 0.55;
        r = 37 + (124 - 37) * t;
        gr = 99 + (58 - 99) * t;
        b = 235 + (237 - 235) * t;
      } else {
        const t = (g - 0.55) / 0.45;
        r = 124 + (56 - 124) * t;
        gr = 58 + (189 - 58) * t;
        b = 237 + (248 - 237) * t;
      }

      // Main 4-point Gemini sparkle + subtle accent sparkle
      const mainStar = starCoverage(nx, ny, 0.64);
      const miniStar = starCoverage(nx - 0.42, ny + 0.42, 0.18);
      const star = clamp(Math.max(mainStar, miniStar * 0.85), 0, 1);

      const finalR = Math.round(r * (1 - star) + 255 * star);
      const finalG = Math.round(gr * (1 - star) + 255 * star);
      const finalB = Math.round(b * (1 - star) + 255 * star);
      const finalA = Math.round(255 * bgAlpha);

      const idx = (y * size + x) * 4;
      rgba[idx] = finalR;
      rgba[idx + 1] = finalG;
      rgba[idx + 2] = finalB;
      rgba[idx + 3] = finalA;
    }
  }

  return encodePng(size, size, rgba);
}

fs.mkdirSync(ICONS_DIR, { recursive: true });
for (const size of [16, 48, 128]) {
  const outPath = path.join(ICONS_DIR, `icon-${size}.png`);
  fs.writeFileSync(outPath, renderIcon(size));
  console.log(`Generated ${outPath} (${size}x${size})`);
}
