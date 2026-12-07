// 鼓轨 RMS 包络按参考谱拍格折叠（无 FFT 延迟），看底鼓相对谱面整拍的真实相位
import fs from 'node:fs';
const sb = fs.readFileSync('analysis/lemonade/lemonade.stems.bin');
const n = Math.floor(sb.length / 8);
const drums = new Float32Array(n);
for (let i = 0; i < n; i++) drums[i] = sb.readFloatLE(8 * i);
const sr = 22050, bpm = 128, period = 60 / bpm, off = -0.244;
const HOP = 220; // 10ms
const m = Math.floor(n / HOP);
const env = new Float32Array(m);
for (let f = 0; f < m; f++) { let s = 0; for (let i = f * HOP; i < f * HOP + HOP; i++) s += drums[i] * drums[i]; env[f] = Math.sqrt(s / HOP); }
const B = 32, acc = new Float64Array(B), cnt = new Float64Array(B);
for (let f = 0; f < m; f++) { const t = f * HOP / sr; if (t < 5 || t > 185) continue; const ph = (((t - off) / period) % 1 + 1) % 1; const b = Math.min(B - 1, Math.floor(ph * B)); acc[b] += env[f]; cnt[b]++; }
const mx = Math.max(...acc.map((v, i) => v / Math.max(1, cnt[i])));
console.log('folded drum RMS over chart beat (1/32 beat bins, * = peak):');
for (let b = 0; b < B; b++) { const v = acc[b] / Math.max(1, cnt[b]); console.log(`${(b / 32).toFixed(3)} ${v > mx * 0.85 ? '*' : ' '} ${'#'.repeat(Math.round(v / mx * 50))}`); }
// 也用人声轨
const voc = new Float32Array(n); for (let i = 0; i < n; i++) voc[i] = sb.readFloatLE(8 * i + 4);
const acc2 = new Float64Array(B), cnt2 = new Float64Array(B);
for (let f = 0; f < m; f++) { let s = 0; for (let i = f * HOP; i < f * HOP + HOP; i++) s += voc[i] * voc[i]; const e = Math.sqrt(s / HOP); const t = f * HOP / sr; if (t < 5 || t > 185) continue; const ph = (((t - off) / period) % 1 + 1) % 1; const b = Math.min(B - 1, Math.floor(ph * B)); acc2[b] += e; cnt2[b]++; }
const mx2 = Math.max(...acc2.map((v, i) => v / Math.max(1, cnt2[i])));
console.log('folded vocal RMS over chart beat:');
for (let b = 0; b < B; b += 2) { const v = acc2[b] / Math.max(1, cnt2[b]); console.log(`${(b / 32).toFixed(3)} ${'#'.repeat(Math.round(v / mx2 * 50))}`); }
