// 校正参考谱的 16 分偏移后，统计：音符位置（整拍/半拍/16分）× 音源（人声起音/鼓/无）× 类型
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
const ft = an.frameTime;
const dPeaks = PA.pickPeaks(an.drum, ft, 0.06, 1.2).map((p) => p.t + PA.ONSET_LAT);
const vPeaks = PA.pickPeaks(an.vocal, ft, 0.08, 1.0).map((p) => p.t + PA.ONSET_LAT);
const near = (arr, t) => { let bd = 9; for (const p of arr) { const d = Math.abs(p - t); if (d < bd) bd = d; } return bd; };
// 人声能量：某时刻人声是否在唱（用 mag[2]+mag[3] 相对中位数）
const vArr = an.mag[2].map((v, i) => v + an.mag[3][i]);
const sorted = [...vArr].sort((a, b) => a - b); const vMed = sorted[sorted.length >> 1];
const singing = (t) => vArr[Math.round((t - PA.ONSET_LAT) / ft)] > vMed * 1.5;

const j = JSON.parse(fs.readFileSync(base + '/53034797.json', 'utf8'));
const bt = (tr) => tr[0] + tr[1] / tr[2];
const bpm = 128, period = 60 / bpm, off = j.META.offset / 1000, SHIFT = 0.28; // 谱面早了 ~0.28 拍
const notes = [];
for (const L of j.judgeLineList) for (const x of L.notes || []) if (!x.isFake) notes.push({ b: bt(x.startTime), x: x.positionX, type: x.type });
notes.sort((a, b) => a.b - b.b);
const byB = new Map();
for (const x of notes) { const k = x.b.toFixed(3); if (!byB.has(k)) byB.set(k, []); byB.get(k).push(x); }
const posName = (b) => { const f = ((b % 1) + 1) % 1; return f < 0.03 || f > 0.97 ? 'beat' : Math.abs(f - 0.5) < 0.03 ? 'and' : Math.abs(f - 0.25) < 0.03 ? '16th-a' : Math.abs(f - 0.75) < 0.03 ? '16th-b' : 'off'; };
const table = {};
for (const [k, g] of byB) {
  const b = Number(k), t = off + (b + SHIFT) * period;
  const dv = near(vPeaks, t) <= 0.045, dd = near(dPeaks, t) <= 0.045;
  const src = dv && dd ? 'vocal+drum' : dv ? 'vocal' : dd ? 'drum' : 'none';
  const pos = posName(b);
  const kind = g.length > 1 ? (g.some((x) => x.type === 2) ? 'chord(tap+drag)' : 'chord(taps)') : (g[0].type === 2 ? 'single-drag' : 'single-tap');
  const bar = Math.floor(b / 4) % 2; // 奇偶小节
  const key = `${pos}/${kind}/${src}`;
  table[key] = (table[key] || 0) + 1;
}
const keys = Object.keys(table).sort((a, b) => table[b] - table[a]);
console.log('pos/kind/source → count (of ' + byB.size + ' timestamps)');
for (const k of keys.slice(0, 30)) console.log(String(table[k]).padStart(4), k);
// 汇总：按位置
const byPos = {}, bySrc = {};
for (const [k, v] of Object.entries(table)) { const [p, , s] = k.split('/'); byPos[p] = (byPos[p] || 0) + v; bySrc[s] = (bySrc[s] || 0) + v; }
console.log('by position: ' + JSON.stringify(byPos));
console.log('by source:   ' + JSON.stringify(bySrc));
// 整拍上的和弦 vs 整拍上的单音
let beatChord = 0, beatSingle = 0, andChord = 0, andSingle = 0, sixteenth = 0;
for (const [k, g] of byB) { const b = Number(k), p = posName(b); if (p === 'beat') { if (g.length > 1) beatChord += g.length; else beatSingle++; } else if (p === 'and') { if (g.length > 1) andChord += g.length; else andSingle++; } else sixteenth += g.length; }
console.log(`beat: chord-notes=${beatChord} singles=${beatSingle} | and: chord-notes=${andChord} singles=${andSingle} | 16th notes=${sixteenth}`);
// 没有人声的时间戳占比（间奏/器乐段）
let noVocal = 0;
for (const [k] of byB) { const b = Number(k); if (!singing(off + (b + SHIFT) * period)) noVocal++; }
console.log(`timestamps while not singing: ${noVocal}/${byB.size}`);
// 第一小节与副歌起始的细节：打印 1~4 小节 和 第 33~34 小节
const show = (b0, b1) => { console.log(`--- beats ${b0}..${b1} ---`); for (const [k, g] of byB) { const b = Number(k); if (b < b0 || b >= b1) continue; const t = off + (b + SHIFT) * period; console.log(`b${b.toFixed(2).padStart(6)} ${posName(b).padEnd(6)} ${g.map((x) => ['1', '2', '3', '4'][[-405, -135, 135, 405].indexOf(x.x)] + (x.type === 2 ? 'd' : '')).join('+').padEnd(8)} vocal=${near(vPeaks, t) <= 0.045 ? 'Y' : '-'} drum=${near(dPeaks, t) <= 0.045 ? 'Y' : '-'}`); } };
show(1, 9); show(129, 137);
