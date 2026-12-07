// 生成谱统计（与 tests/chart-analyze2.mjs 同口径，便于和参考谱并排比较）
// 用法：node tests/gen-stats.mjs <base> [bpmHint]
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const PA = require('../public/game/js/analysis-core.js');
const base = process.argv[2];
const mono = new Float32Array(fs.readFileSync(base + '/lemonade.mono').buffer.slice(0));
const sb = fs.readFileSync(base + '/lemonade.stems.bin');
const n = Math.floor(sb.length / 8);
const drums = new Float32Array(n), vocals = new Float32Array(n);
for (let i = 0; i < n; i++) { drums[i] = sb.readFloatLE(8 * i); vocals[i] = sb.readFloatLE(8 * i + 4); }
const an = PA.onsetEnvelope(mono, 22050, { sr: 22050, drums, vocals });
const duration = mono.length / 22050;
const X = [-405, -135, 135, 405];
const hint = Number(process.argv[3] || 0);
for (const diff of ['normal', 'hard', 'expert']) {
  const c = PA.buildChart(an, duration, diff, []);
  const notes = c.notes, bpm = c.bpm, period = 60 / bpm;
  const byT = new Map();
  for (const x of notes) { const k = x.t.toFixed(3); if (!byT.has(k)) byT.set(k, []); byT.get(k).push(x); }
  const times = [...byT.keys()].map(Number).sort((a, b) => a - b);
  // 相对刚性拍格（取最近拍）的细分
  const bpos = (t) => { let lo = 0, hi = c.beats.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (c.beats[mid] <= t) lo = mid; else hi = mid - 1; } const f = (t - c.beats[lo]) / period; return Math.abs(f - 0.5) < 0.08 ? '1/2' : (Math.abs(f - 0.25) < 0.08 || Math.abs(f - 0.75) < 0.08) ? '1/4' : f < 0.08 ? '1/1' : 'off'; };
  const sub = {}; for (const t of times) { const k = bpos(t); sub[k] = (sub[k] || 0) + 1; }
  const cc = {}; for (const k of byT.keys()) { const m = byT.get(k).length; cc[m] = (cc[m] || 0) + 1; }
  const beatChord = times.filter((t) => bpos(t) === '1/1' && byT.get(t.toFixed(3)).length > 1).length, beatAll = times.filter((t) => bpos(t) === '1/1').length;
  const andSingle = times.filter((t) => bpos(t) === '1/2' && byT.get(t.toFixed(3)).length === 1).length;
  const lc = [0, 0, 0, 0]; for (const x of notes) lc[X.indexOf(x.x)]++;
  const seq = times.map((t) => X.indexOf(byT.get(t.toFixed(3))[0].x));
  let rev = 0, moves = 0, dir = 0, jack = 0;
  for (let q = 1; q < seq.length; q++) { const d = Math.sign(seq[q] - seq[q - 1]); if (!d) { jack++; continue; } if (dir && d !== dir) rev++; dir = d; moves++; }
  const types = {}; for (const x of notes) types[x.type] = (types[x.type] || 0) + 1;
  let maxGap = 0; for (let q = 1; q < times.length; q++) maxGap = Math.max(maxGap, times[q] - times[q - 1]);
  const perBar = {}; for (const x of notes) { const b = Math.floor((x.t - c.beats[0]) / period / 4); perBar[b] = (perBar[b] || 0) + 1; }
  const pv = Object.values(perBar).sort((a, b) => a - b);
  // 拍格相位 vs 音乐真实拍（参考谱拍格 + 0.28 拍）：只对 LEMONADE 有意义
  let phase = '-';
  if (hint) { const M0 = -0.244 + 0.28 * (60 / hint); const ph = c.beats.filter((b) => b > 5 && b < 185).map((b) => (((b - M0) / (60 / hint)) % 1 + 1) % 1); const m = ph.reduce((a, b) => a + b, 0) / ph.length; const sd = Math.sqrt(ph.reduce((a, b) => a + (b - m) ** 2, 0) / ph.length); phase = `${m.toFixed(3)}±${sd.toFixed(3)}`; }
  console.log(`[${diff}] notes=${notes.length} nps=${c.stats.nps} bpm=${bpm}(raw ${c.bpmRaw}) types=${JSON.stringify(types)} chords(ts)=${cc[2] || 0}+${cc[3] || 0}+${cc[4] || 0} beatChord=${beatChord}/${beatAll} andSingle=${andSingle} sub=${JSON.stringify(sub)} lanes=${lc.join('/')} jack=${jack} reversal=${(rev / Math.max(1, moves) * 100).toFixed(0)}% maxGap=${maxGap.toFixed(2)}s bar(min/med/max)=${pv[0]}/${pv[pv.length >> 1]}/${pv[pv.length - 1]} gridPhase=${phase}`);
  fs.writeFileSync(`${base}/gen-${diff}.json`, JSON.stringify(c));
}
console.log('[ref ] notes=1357 nps=7.09 types tap=1181 drag=176 chords(ts)=345+18+21 beatChord=316/374 andSingle=248 sub 1/2=1082 1/4=275 lanes=305/353/369/330 jack=38 reversal=75% maxGap=0.70s bar min/med/max=4/14/19');
