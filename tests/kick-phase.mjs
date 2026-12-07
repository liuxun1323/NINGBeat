import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const PA = require('../public/game/js/analysis-core.js');
const base = 'analysis/lemonade';
const mono = new Float32Array(fs.readFileSync(base + '/lemonade.mono').buffer.slice(0));
const sb = fs.readFileSync(base + '/lemonade.stems.bin');
const n = Math.floor(sb.length / 8);
const drums = new Float32Array(n), vocals = new Float32Array(n);
for (let i = 0; i < n; i++) { drums[i] = sb.readFloatLE(8 * i); vocals[i] = sb.readFloatLE(8 * i + 4); }
const an = PA.onsetEnvelope(mono, 22050, { sr: 22050, drums, vocals });
const ft = an.frameTime, period = 60 / 128, off = -0.244;
// 底鼓包络：鼓轨 flux[0]（<150Hz）平滑
const kick = an.bands[0].map((v, i) => v + 0.3 * (an.bands[1][i] || 0));
for (const [name, t0, t1] of [['first half', 5, 90], ['second half', 95, 185]]) {
  const B = 16, acc = new Float64Array(B), cnt = new Float64Array(B);
  for (let f = 0; f < kick.length; f++) { const t = f * ft + PA.ONSET_LAT; if (t < t0 || t > t1) continue; const ph = (((t - off) / period) % 1 + 1) % 1; const b = Math.min(B - 1, Math.floor(ph * B)); acc[b] += kick[f]; cnt[b]++; }
  const mx = Math.max(...acc.map((v, i) => v / Math.max(1, cnt[i])));
  console.log(`${name} kick flux:` + acc.map((v, i) => Math.round(v / Math.max(1, cnt[i]) / mx * 9)).join(''));
}
// 每 32 拍一段：底鼓通道最佳相位（相对谱面拍格）
console.log('kick phase per 32 beats:');
let line = '';
for (let b0 = 0; b0 < 396; b0 += 32) {
  let best = -1, bestPh = 0;
  for (let ph = 0; ph < 64; ph++) { let s = 0, c = 0; const p0 = off + (b0 + ph / 64) * period; for (let k = 0; k < 32; k++) { const t = p0 + k * period; const f = Math.round((t - PA.ONSET_LAT) / ft); if (f < 0 || f >= kick.length) continue; s += kick[f] + 0.5 * (kick[f + 1] || 0); c++; } if (c && s / c > best) { best = s / c; bestPh = ph / 64; } }
  line += `${b0}:${bestPh.toFixed(3)} `;
}
console.log(line);
// 底鼓通道 ACF 周期精查：120~136 BPM 步长 0.02
let bb = 0, bp = 0;
for (let b = 120; b <= 136; b += 0.02) { const p = 60 / b; let s = 0, c = 0; const ph0 = off + 0.28 * period; for (let t = ph0; t < 185; t += p) { const f = Math.round((t - PA.ONSET_LAT) / ft); if (f < kick.length) { s += kick[f]; c++; } } if (s / c > bb) { bb = s / c; bp = b; } }
console.log('best tempo by kick-grid energy (120..136):', bp.toFixed(2));
