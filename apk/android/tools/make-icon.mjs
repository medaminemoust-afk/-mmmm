/**
 * Draws vibe's launcher icon — the zellige star with an equalizer inside it — as real PNGs,
 * so the APK ships a sharp icon on every density plus a proper Android 8+ adaptive icon.
 *
 *   node apk/android/tools/make-icon.mjs
 *
 * No image library: the shapes are evaluated per pixel with 4x supersampling and written
 * straight out as PNG (RGBA, zlib).
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const androidRes = resolve(here, '../app/src/main/res');
const publicDir = resolve(here, '../../../public');

const BLUE = [0x1b, 0x2f, 0x9e];
const GOLD = [0xf6, 0xb9, 0x3b];

/* ---------- PNG writer ---------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // truecolour + alpha
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // no filter
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- shapes, in 512-unit design space ---------- */

const norm = (value, centre, half) => (value - centre) / half;

/** Distance outside a rounded rectangle, in design units (<= 0 means inside). */
function roundedRectDistance(x, y, cx, cy, halfW, halfH, radius) {
  const dx = Math.abs(x - cx) - (halfW - radius);
  const dy = Math.abs(y - cy) - (halfH - radius);
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(dx, dy), 0) - radius;
}

/** Outline of a square, optionally turned 45°, as a signed distance. */
function squareOutlineDistance(x, y, half, stroke, angle) {
  const dx = x - 256;
  const dy = y - 256;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rx = dx * cos + dy * sin;
  const ry = -dx * sin + dy * cos;
  const ring = Math.abs(Math.max(Math.abs(rx), Math.abs(ry)) - (half - stroke / 2));
  return ring - stroke / 2;
}

function insideGlyph(x, y) {
  const stroke = 22;
  if (squareOutlineDistance(x, y, 110, stroke, 0) <= 0) return true;
  if (squareOutlineDistance(x, y, 110, stroke, Math.PI / 4) <= 0) return true;
  // The three equalizer bars of the brand mark.
  const bars = [
    [196, 252, 26, 64],
    [243, 214, 26, 102],
    [290, 238, 26, 78],
  ];
  return bars.some(([bx, by, bw, bh]) =>
    roundedRectDistance(x, y, bx + bw / 2, by + bh / 2, bw / 2, bh / 2, bw / 2) <= 0);
}

function insidePlate(x, y, mode) {
  if (mode === 'none') return false;
  if (mode === 'circle') return Math.hypot(x - 256, y - 256) <= 256;
  return roundedRectDistance(x, y, 256, 256, 256, 256, 112) <= 0;
}

const SAMPLES = 4;

/**
 * @param {number} size pixels
 * @param {'rounded'|'circle'|'none'} plate
 * @param {number} scale glyph size relative to the full canvas (1 = edge to edge)
 */
function render(size, plate, scale) {
  const rgba = Buffer.alloc(size * size * 4);
  const step = 1 / SAMPLES;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let plateHits = 0;
      let glyphHits = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          // Pixel centre, mapped into the 512-unit design space.
          const ux = ((px + (sx + 0.5) * step) / size) * 512;
          const uy = ((py + (sy + 0.5) * step) / size) * 512;
          const gx = 256 + (ux - 256) / scale;
          const gy = 256 + (uy - 256) / scale;
          if (insidePlate(ux, uy, plate)) plateHits += 1;
          if (insideGlyph(gx, gy)) glyphHits += 1;
        }
      }
      const total = SAMPLES * SAMPLES;
      const plateAlpha = plateHits / total;
      const glyphAlpha = glyphHits / total;
      const index = (py * size + px) * 4;
      if (plate === 'none') {
        rgba[index] = GOLD[0];
        rgba[index + 1] = GOLD[1];
        rgba[index + 2] = GOLD[2];
        rgba[index + 3] = Math.round(glyphAlpha * 255);
      } else {
        // Gold glyph over the blue plate, both anti-aliased.
        const mix = Math.min(1, glyphAlpha);
        rgba[index] = Math.round(BLUE[0] + (GOLD[0] - BLUE[0]) * mix);
        rgba[index + 1] = Math.round(BLUE[1] + (GOLD[1] - BLUE[1]) * mix);
        rgba[index + 2] = Math.round(BLUE[2] + (GOLD[2] - BLUE[2]) * mix);
        rgba[index + 3] = Math.round(plateAlpha * 255);
      }
    }
  }
  return encodePng(size, size, rgba);
}

function write(path, buffer) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buffer);
  console.log(`icon ${path.replace(resolve(here, '../../..'), '.')} · ${buffer.length} bytes`);
}

/* ---------- Android: legacy launcher icons ---------- */

const densities = [
  ['mdpi', 48, 108],
  ['hdpi', 72, 162],
  ['xhdpi', 96, 216],
  ['xxhdpi', 144, 324],
  ['xxxhdpi', 192, 432],
];

for (const [density, launcherSize, foregroundSize] of densities) {
  const dir = resolve(androidRes, `mipmap-${density}`);
  write(resolve(dir, 'ic_launcher.png'), render(launcherSize, 'rounded', 1));
  write(resolve(dir, 'ic_launcher_round.png'), render(launcherSize, 'circle', 1));
  // Adaptive foreground: 108dp canvas, art kept inside the 72dp safe zone.
  write(resolve(dir, 'ic_launcher_foreground.png'), render(foregroundSize, 'none', 0.62));
}

write(resolve(androidRes, 'drawable/ic_launcher_background.xml'), Buffer.from(
  `<?xml version="1.0" encoding="utf-8"?>\n` +
  `<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">\n` +
  `    <gradient\n` +
  `        android:type="linear"\n` +
  `        android:angle="315"\n` +
  `        android:startColor="#243fb8"\n` +
  `        android:centerColor="#1b2f9e"\n` +
  `        android:endColor="#122277" />\n` +
  `</shape>\n`, 'utf8'));

for (const name of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
  write(resolve(androidRes, `mipmap-anydpi-v26/${name}`), Buffer.from(
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n` +
    `    <background android:drawable="@drawable/ic_launcher_background" />\n` +
    `    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n` +
    `    <monochrome android:drawable="@mipmap/ic_launcher_foreground" />\n` +
    `</adaptive-icon>\n`, 'utf8'));
}

/* ---------- Web app icons ---------- */

write(resolve(publicDir, 'icon-192.png'), render(192, 'rounded', 1));
write(resolve(publicDir, 'icon-512.png'), render(512, 'rounded', 1));
write(resolve(publicDir, 'icon-maskable-512.png'), render(512, 'rounded', 0.72));
write(resolve(publicDir, 'apple-touch-icon.png'), render(180, 'rounded', 1));
