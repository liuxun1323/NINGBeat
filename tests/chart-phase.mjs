// 以参考谱的拍格为坐标，统计鼓点 / 人声起音在拍内 16 个格子的分布（看谱的"整拍"是否就是鼓点）
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const PA = require('../public/game/js/analysis-core.js');
const base = 'analysis/lemonade';
const mono = new Float32Array(fs.readFileSync(path.join(base, 'lemonade.mono')).buffer.slice(0));
const sb = fs.readFileSync(path.join(base, 'lemonade.stems.bin'));
const n = Math.floor(sb.length / 8);
const drums = new Float32Array(n), vocals = new Float32Array(n);
for (let i = 0; i < n; i++) { drums[i] = sb.readFloatLE(8 * i); vocals[i] = sb.readFloatLE(8 * i + 4); }
const an = PA.onsetEnvelope(mono, 22050, { sr: 22050, drums, vocals });
const ft = an.frameTime, bpm = 128, period = 60 / bpm, off = -0.244;
const dPeaks = PA.pickPeaks(an.drum, ft, 0.06, 1.2).map((p) => p.t + PA.ONSET_LAT);
const vPeaks = PA.pickPeaks(an.vocal, ft, 0.08, 1.0).map((p) => p.t + PA.ONSET_LAT);
const hist = (arr) => { const h = new Array(16).fill(0); for (const t of arr) { if (t < 5 || t > 185) continue; const ph = (((t - off) / period) % 1 + 1) % 1; h[Math.round(ph * 16) % 16]++; } return h; };
const hd = hist(dPeaks), hv = hist(vPeaks);
console.log('bin(1/16 beat): ' + Array.from({ length: 16 }, (_, i) => String(i).padStart(4)).join(''));
console.log('drum peaks:    ' + hd.map((v) => String(v).padStart(4)).join(''));
console.log('vocal peaks:   ' + hv.map((v) => String(v).padStart(4)).join(''));
// 每个相位格的平均鼓能量（kick 通道 flux[0] 与全鼓）
const kick = new Array(16).fill(0), cnt = new Array(16).fill(0);
for (let f = 0; f < an.drum.length; f++) { const t = f * ft + PA.ONSET_LAT; if (t < 5 || t > 185) continue; const ph = (((t - off) / period) % 1 + 1) % 1; const b = Math.round(ph * 16) % 16; kick[b] += an.bands[0][f]; cnt[b]++; }
console.log('kick flux avg: ' + kick.map((v, i) => String(Math.round(v / Math.max(1, cnt[i]) * 100)).padStart(4)).join(''));
// 低频能量 mag[0]
const m0 = new Array(16).fill(0);
for (let f = 0; f < an.mag[0].length; f++) { const t = f * ft + PA.ONSET_LAT; if (t < 5 || t > 185) continue; const ph = (((t - off) / period) % 1 + 1) % 1; m0[Math.round(ph * 16) % 16] += an.mag[0][f]; }
console.log('bass mag avg:  ' + m0.map((v, i) => String(Math.round(v / Math.max(1, cnt[i]) * 100)).padStart(4)).join(''));
// 小节内 4 拍各自 bass 能量（找重拍）
const bar = new Array(4).fill(0), barC = new Array(4).fill(0);
for (let f = 0; f < an.mag[0].length; f++) { const t = f * ft + PA.ONSET_LAT; if (t < 5 || t > 185) continue; const b = (t - off) / period; if (Math.abs(b - Math.round(b)) < 0.04) { bar[Math.round(b) % 4] += an.mag[0][f]; barC[Math.round(b) % 4]++; } }
console.log('bass on beats 1..4: ' + bar.map((v, i) => (v / Math.max(1, barC[i])).toFixed(3)).join(' '));
