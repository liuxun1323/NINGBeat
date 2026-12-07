'use strict';
/* 生成 NING 玻璃打击特效贴图 hit_fx.png（8x7 帧，1000x875，每帧 125x125）
   视觉：薄荷细线圆环 + 内圈高光 + 四向射线，随时间扩散淡出 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const W = 1000, H = 875, COLS = 8, ROWS = 7, CELL = 125;
const MINT = [0, 245, 212];

function smooth(x) { // 0..1
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function frame(f, buf) {
  const p = f / (COLS * ROWS - 1);
  const cx = (f % COLS) * CELL + CELL / 2;
  const cy = Math.floor(f / COLS) * CELL + CELL / 2;
  const baseA = Math.pow(1 - p, 1.6);
  if (baseA <= 0.004) return;
  const R = 10 + p * 48;
  const rw = Math.max(1, 5.5 * (1 - p) + 1);
  const Ri = R * 0.55;
  const rayLen = 14 + p * 30;
  const rayW = Math.max(1, 3 * (1 - p));

  const x0 = (f % COLS) * CELL, y0 = Math.floor(f / COLS) * CELL;
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      const px = x0 + x + 0.5, py = y0 + y + 0.5;
      const dx = px - cx, dy = py - cy;
      const d = Math.hypot(dx, dy);

      let a = 0, r = MINT[0], g = MINT[1], b = MINT[2];

      // 外环
      const ringA = (1 - smooth((Math.abs(d - R) - rw / 2) / 1.2)) * baseA;
      if (ringA > a) { a = ringA; r = MINT[0]; g = MINT[1]; b = MINT[2]; }
      // 内圈白色高光
      const ringI = (1 - smooth((Math.abs(d - Ri) - 0.6) / 1.0)) * baseA * 0.55;
      if (ringI > a) { a = ringI; r = 255; g = 255; b = 255; }
      // 十字射线
      const along = Math.max(Math.abs(dx), Math.abs(dy));
      const perp = Math.min(Math.abs(dx), Math.abs(dy));
      if (along > R + 1 && along < R + rayLen && perp < rayW / 2 + 0.6) {
        const fade = 1 - (along - R - 1) / rayLen;
        const ra = baseA * 0.85 * fade;
        if (ra > a) { a = ra; r = MINT[0]; g = MINT[1]; b = MINT[2]; }
      }
      // 中心柔光（前 40% 帧）
      if (p < 0.4) {
        const glow = Math.exp(-(d * d) / (2 * (16 + p * 30) ** 2)) * (0.5 - p) * 0.9;
        if (glow > 0.01 && glow > a * 0.5) { a = Math.max(a, glow); r = 220; g = 255; b = 250; }
      }

      if (a <= 0.003) continue;
      const o = ((py | 0) * W + (px | 0)) * 4;
      // 与已有值取较亮者（帧之间不重叠，简单覆盖即可）
      buf[o] = r; buf[o + 1] = g; buf[o + 2] = b; buf[o + 3] = Math.round(Math.min(1, a) * 255);
    }
  }
}

/* ---- 最小 PNG 编码 ---- */
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const buf = Buffer.alloc(W * H * 4);
for (let f = 0; f < COLS * ROWS; f++) frame(f, buf);
const out = process.argv[2] || path.join(__dirname, '..', 'phira-skin', 'hit_fx.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, encodePng(W, H, buf));
console.log('hit_fx ->', out, fs.statSync(out).size, 'bytes');
