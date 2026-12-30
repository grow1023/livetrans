import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ICONS_DIR = join(ROOT, 'public', 'icons');
mkdirSync(ICONS_DIR, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderIcon(size, maskable = false) {
  const buf = Buffer.alloc(size * size * 4);
  const radius = maskable ? 0 : size * 0.22;
  const cx = size / 2;
  const cy = size / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      let alpha = 255;

      if (!maskable) {
        const dx = Math.max(0, Math.abs(x - cx) - (size / 2 - radius));
        const dy = Math.max(0, Math.abs(y - cy) - (size / 2 - radius));
        const dist = Math.hypot(dx, dy);
        if (dist > radius) alpha = 0;
      }

      // Background gradient (#1a73e8 -> #1557b0)
      const t = (x + y) / (2 * size);
      let r = Math.round(26 + (21 - 26) * t);
      let g = Math.round(115 + (87 - 115) * t);
      let b = Math.round(232 + (176 - 232) * t);

      // Draw crisp sound-wave bars + center mic ring inside safe zone
      const nx = (x - cx) / (size * (maskable ? 0.34 : 0.42));
      const ny = (y - cy) / (size * (maskable ? 0.34 : 0.42));
      const inBar1 = Math.abs(nx + 0.48) < 0.09 && Math.abs(ny) < 0.34;
      const inBar2 = Math.abs(nx + 0.24) < 0.09 && Math.abs(ny) < 0.56;
      const inBar3 = Math.abs(nx) < 0.09 && Math.abs(ny) < 0.72;
      const inBar4 = Math.abs(nx - 0.24) < 0.09 && Math.abs(ny) < 0.56;
      const inBar5 = Math.abs(nx - 0.48) < 0.09 && Math.abs(ny) < 0.34;

      if (alpha > 0 && (inBar1 || inBar2 || inBar3 || inBar4 || inBar5)) {
        r = 255;
        g = 255;
        b = 255;
      }

      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = alpha;
    }
  }
  return encodePng(size, size, buf);
}

writeFileSync(join(ICONS_DIR, 'icon-192.png'), renderIcon(192, false));
writeFileSync(join(ICONS_DIR, 'icon-512.png'), renderIcon(512, false));
writeFileSync(join(ICONS_DIR, 'icon-maskable-512.png'), renderIcon(512, true));
console.log('Generated PWA icons in public/icons/');
