import fs from 'node:fs';
const sb = fs.readFileSync('analysis/lemonade/lemonade.stems.bin');
const n = Math.floor(sb.length / 8);
const drums = new Float32Array(n), vocals = new Float32Array(n);
for (let i = 0; i < n; i++) { drums[i] = sb.readFloatLE(8 * i); vocals[i] = sb.readFloatLE(8 * i + 4); }
const sr = 22050, period = 60 / 128, off = -0.244, HOP = 220;
const m = Math.floor(n / HOP);
const envD = new Float32Array(m), envV = new Float32Array(m);
for (let f = 0; f < m; f++) { let sd = 0, sv = 0; for (let i = f * HOP; i < f * HOP + HOP; i++) { sd += drums[i] * drums[i]; sv += vocals[i] * vocals[i]; } envD[f] = Math.sqrt(sd / HOP); envV[f] = Math.sqrt(sv / HOP); }
for (const [name, t0, t1] of [['first half', 5, 90], ['second half', 95, 185], ['85-100s', 85, 100]]) {
  const B = 16, acc = new Float64Array(B), cnt = new Float64Array(B);
  for (let f = 0; f < m; f++) { const t = f * HOP / sr; if (t < t0 || t > t1) continue; const ph = (((t - off) / period) % 1 + 1) % 1; const b = Math.min(B - 1, Math.floor(ph * B)); acc[b] += envD[f]; cnt[b]++; }
  const mx = Math.max(...acc.map((v, i) => v / Math.max(1, cnt[i])));
  console.log(`${name} drum:` + acc.map((v, i) => Math.round(v / Math.max(1, cnt[i]) / mx * 9)).join(''));
}
// 每 4 秒一段的最佳相位（1/16 拍分辨率），看何时跳变
console.log('best drum phase per 4s (beat fraction):');
let line = '';
for (let t0 = 5; t0 < 185; t0 += 4) {
  let best = 0, bestPh = 0;
  for (let ph = 0; ph < 32; ph++) { let s = 0, c = 0; const p0 = t0 + (ph / 32) * period; for (let t = p0; t < t0 + 4; t += period) { const f = Math.round(t * sr / HOP); s += envD[f] || 0; c++; } if (c && s / c > best) { best = s / c; bestPh = ph / 32; } }
  line += `${t0}:${bestPh.toFixed(3)} `;
}
console.log(line);
