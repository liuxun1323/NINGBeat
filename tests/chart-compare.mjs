// 对照：参考谱音符 vs 音频（人声/鼓点起音、拍格、段落能量），并与本游戏 v3.5 生成结果并排比较
// 用法：node tests/chart-compare.mjs <base-dir> <chart.json> [bpm]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const PA = require('../public/game/js/analysis-core.js');

const base = process.argv[2], chartFile = process.argv[3];
const bpmRef = Number(process.argv[4] || 128);
const mono = new Float32Array(fs.readFileSync(path.join(base, 'lemonade.mono')).buffer.slice(0));
const sb = fs.readFileSync(path.join(base, 'lemonade.stems.bin'));
const n = Math.floor(sb.length / 8);
const drums = new Float32Array(n), vocals = new Float32Array(n);
for (let i = 0; i < n; i++) { drums[i] = sb.readFloatLE(8 * i); vocals[i] = sb.readFloatLE(8 * i + 4); }
const duration = mono.length / 22050;

const an = PA.onsetEnvelope(mono, 22050, { sr: 22050, drums, vocals });
const ft = an.frameTime;
const tempo = PA.estimateTempo(an.drum, ft);
const bpmC = PA.correctBpm(an.drum, ft, tempo.bpm);
const beats = PA.trackBeats(an.drum, ft, bpmRef);
let down = 0, bestS = -Infinity;
for (let ph2 = 0; ph2 < 4; ph2++) { let s = 0, c = 0; for (let i = ph2; i < beats.length; i += 4) { const f = Math.round((beats[i] - PA.ONSET_LAT) / ft); if (f < 0 || f >= an.bassE.length) continue; s += an.bassE[f] + 0.5 * (an.bassE[f + 1] || 0); c++; } if (c && s / c > bestS) { bestS = s / c; down = ph2; } }
const P = (s) => console.log(s);
P(`audio: dur=${duration.toFixed(1)}s stemsUsed=${JSON.stringify(an.stems)} estBpm=${tempo.bpm} corrected=${bpmC} beats=${beats.length} down=${down} firstDown=${beats[down] ? beats[down].toFixed(3) : '-'}`);

// 参考谱
const j = JSON.parse(fs.readFileSync(chartFile, 'utf8'));
const NAME = { 1: 'tap', 2: 'drag', 3: 'hold', 4: 'flick' };
const bt = (tr) => tr[0] + tr[1] / tr[2];
const off = j.META.offset / 1000;
const notes = [];
for (const L of j.judgeLineList) for (const x of L.notes || []) if (!x.isFake) notes.push({ t: off + bt(x.startTime) * 60 / bpmRef, b: bt(x.startTime), x: x.positionX, type: x.type });
const times = [...new Set(notes.map((x) => x.b.toFixed(3)))].map(Number).sort((a, b) => a - b).map((b) => off + b * 60 / bpmRef);
// 参考谱拍格相位：beat0 = off；与音频节拍跟踪的相位差
const period = 60 / bpmRef;
const phaseOf = (t) => (((t - off) / period) % 1 + 1) % 1;
const ph = beats.filter((b) => b > 2 && b < duration - 2).map((b) => phaseOf(b));
const phMean = ph.reduce((a, b) => a + b, 0) / ph.length;
const phDev = Math.sqrt(ph.reduce((a, b) => a + (b - phMean) ** 2, 0) / ph.length);
P(`tracked beats vs chart grid: mean phase=${phMean.toFixed(3)} beat (${(phMean * period * 1000).toFixed(0)}ms) dev=${phDev.toFixed(3)} beat`);

// 起音峰值
const dPeaks = PA.pickPeaks(an.drum, ft, 0.06, 1.2).map((p) => p.t + PA.ONSET_LAT);
const vPeaks = PA.pickPeaks(an.vocal, ft, 0.08, 1.0).map((p) => p.t + PA.ONSET_LAT);
P(`peaks: drum=${dPeaks.length} vocal=${vPeaks.length}`);
const near = (arr, t) => { let bd = 9; for (const p of arr) { const d = Math.abs(p - t); if (d < bd) bd = d; } return bd; };
const cls = { vocal: 0, drum: 0, both: 0, neither: 0 };
const byKind = {};
for (const t of times) {
  const dv = near(vPeaks, t) <= 0.05, dd = near(dPeaks, t) <= 0.05;
  const k = dv && dd ? 'both' : dv ? 'vocal' : dd ? 'drum' : 'neither';
  cls[k]++;
  const isBeat = Math.abs(t / period - Math.round((t - off) / period + 0) ) < 0.03 || Math.abs(((t - off) / period) % 1) < 0.03 || Math.abs(((t - off) / period) % 1 - 1) < 0.03;
  const kk = (isBeat ? 'onBeat:' : 'offBeat:') + k;
  byKind[kk] = (byKind[kk] || 0) + 1;
}
P('ref timestamps aligned to audio onsets (±50ms): ' + Object.entries(cls).map(([k, v]) => `${k}=${v}(${(v / times.length * 100).toFixed(0)}%)`).join(' '));
P('  by beat position: ' + Object.entries(byKind).sort().map(([k, v]) => `${k}=${v}`).join(' '));

// 段落能量 vs 密度：每 2 小节（16 拍）人声 RMS / 鼓 RMS / 音符数 / 和弦数
const mag = an.mag;
const vArr = mag[2].map((v, i) => v + mag[3][i]);
const rms = (arr, t0, t1) => { const a = Math.max(0, Math.round(t0 / ft)), b = Math.round(t1 / ft); let s = 0, c = 0; for (let i = a; i < b && i < arr.length; i++) { s += arr[i]; c++; } return c ? s / c : 0; };
const vTot = rms(vArr, 0, duration), dTot = rms(mag[0], 0, duration);
P('--- per 2 bars: bar | vocal% drum% | notes chords  (vocal%=relative vocal energy) ---');
let corr = [];
for (let b = 0, bar = 1; off + b * period < duration - 16 * period; b += 16, bar += 4) {
  const t0 = off + b * period, t1 = t0 + 16 * period;
  const cnt = notes.filter((x) => x.t >= t0 && x.t < t1).length;
  const ch = times.filter((t) => t >= t0 && t < t1 && notes.filter((x) => Math.abs(x.t - t) < 1e-3).length > 1).length;
  const v = rms(vArr, t0, t1) / vTot * 100, d = rms(mag[0], t0, t1) / dTot * 100;
  corr.push([v, cnt]);
  P(`${String(bar).padStart(3)} | v ${v.toFixed(0).padStart(4)}% d ${d.toFixed(0).padStart(4)}% | ${String(cnt).padStart(3)} ${String(ch).padStart(3)}`);
}
const mx = corr.reduce((a, b) => a + b[0], 0) / corr.length, my = corr.reduce((a, b) => a + b[1], 0) / corr.length;
let num = 0, dx = 0, dy = 0;
for (const [x, y] of corr) { num += (x - mx) * (y - my); dx += (x - mx) ** 2; dy += (y - my) ** 2; }
P(`corr(vocal energy, note count) = ${(num / Math.sqrt(dx * dy)).toFixed(2)}`);

// 本游戏 v3.5 对同一首歌
const monoCopy = new Float32Array(mono);
for (const diff of ['normal', 'hard']) {
  Math.random = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  const c = PA.buildChart(an, duration, diff, []);
  const xs = c.notes.map((x) => x.x);
  const uniq = new Set(xs).size;
  const types = {};
  for (const x of c.notes) types[x.type] = (types[x.type] || 0) + 1;
  const ts = [...new Set(c.notes.map((x) => x.t))];
  const ioi = [];
  for (let i = 1; i < ts.length; i++) ioi.push(ts[i] - ts[i - 1]);
  ioi.sort((a, b) => a - b);
  let onGrid = 0;
  for (const x of c.notes) { const f = (((x.t - off) / period) % 1 + 1) % 1; const d = Math.min(...[0, 0.25, 0.5, 0.75].map((g) => Math.min(Math.abs(f - g), 1 - Math.abs(f - g)))); if (d < 0.04) onGrid++; }
  P(`[v3.5 ${diff}] notes=${c.notes.length} nps=${c.stats.nps} types=${JSON.stringify(types)} distinctX=${uniq} xRange=[${Math.min(...xs)},${Math.max(...xs)}] timestamps=${ts.length} ioiMed=${(ioi[ioi.length >> 1] * 1000).toFixed(0)}ms on16Grid=${(onGrid / c.notes.length * 100).toFixed(0)}% bpm=${c.bpm} maxGap=${(Math.max(...ioi)).toFixed(2)}s`);
}
P(`[ref] notes=${notes.length} nps=${(notes.length / duration).toFixed(2)} types tap=1181 drag=176 distinctX=4 timestamps=${times.length}`);
