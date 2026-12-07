// 深挖参考谱：和弦组成、16 分音丛、轨道 n-gram 动机、drag 位置、小节内位置分布
import fs from 'node:fs';
const file = process.argv[2];
const j = JSON.parse(fs.readFileSync(file, 'utf8'));
const bpm = Number(process.argv[3] || j.BPMList[0].bpm), offset = j.META.offset / 1000;
const NAME = { 1: 'tap', 2: 'drag', 3: 'hold', 4: 'flick' };
const beats = (tr) => tr[0] + tr[1] / tr[2];
const notes = [];
for (const L of j.judgeLineList) for (const n of L.notes || []) if (!n.isFake) notes.push({ b: beats(n.startTime), x: n.positionX, type: n.type });
const xs = [-405, -135, 135, 405];
const lane = (x) => xs.indexOf(x);
notes.sort((a, b) => a.b - b.b || a.x - b.x);
const byT = new Map();
for (const n of notes) { const k = n.b.toFixed(3); if (!byT.has(k)) byT.set(k, []); byT.get(k).push(n); }
const times = [...byT.keys()].map(Number).sort((a, b) => a - b);
const P = (s) => console.log(s);

// 和弦组成
const chords = {};
let chordOnBeat = 0, chordTotal = 0;
for (const t of times) {
  const g = byT.get(t.toFixed(3));
  if (g.length < 2) continue;
  const k = g.map((n) => lane(n.x) + 1).sort().join('+');
  chords[`${g.length}:${k}`] = (chords[`${g.length}:${k}`] || 0) + 1;
  chordTotal++;
  if (Math.abs(t - Math.round(t)) < 0.03) chordOnBeat++;
}
P('chords: ' + Object.entries(chords).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k}=${v}`).join('  '));
P(`chords on integer beat: ${chordOnBeat}/${chordTotal}`);
// 单音 vs 和弦 按拍内位置
const posOf = (t) => { const f = ((t % 4) + 4) % 4; return [0, 1, 2, 3].includes(Math.round(f)) && Math.abs(f - Math.round(f)) < 0.03 ? String(Math.round(f)) : (Math.abs(f * 2 - Math.round(f * 2)) < 0.06 ? Math.round(f * 2) / 2 + '' : f.toFixed(2)); };
const singlePos = {}, chordPos = {};
for (const t of times) { const k = posOf(t); if (byT.get(t.toFixed(3)).length > 1) chordPos[k] = (chordPos[k] || 0) + 1; else singlePos[k] = (singlePos[k] || 0) + 1; }
P('single-note beat position: ' + Object.entries(singlePos).sort((a, b) => parseFloat(a[0]) - parseFloat(b[0])).map(([k, v]) => `${k}:${v}`).join(' '));
P('chord beat position:     ' + Object.entries(chordPos).sort((a, b) => parseFloat(a[0]) - parseFloat(b[0])).map(([k, v]) => `${k}:${v}`).join(' '));

// 16 分音丛：连续 IOI=1/4 拍的段
const runs = {};
let i = 0;
while (i < times.length) {
  let k = i;
  while (k + 1 < times.length && Math.abs(times[k + 1] - times[k] - 0.25) < 0.03) k++;
  const len = k - i; // 16分步数
  if (len >= 1) runs[len] = (runs[len] || 0) + 1;
  i = k + 1;
}
P('16th runs (steps:count): ' + Object.entries(runs).sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(' '));
// 16 分丛的起始拍内位置
const runStart = {};
i = 0;
while (i < times.length) {
  let k = i;
  while (k + 1 < times.length && Math.abs(times[k + 1] - times[k] - 0.25) < 0.03) k++;
  if (k > i) { const p = posOf(times[i]); runStart[p] = (runStart[p] || 0) + 1; }
  i = k + 1;
}
P('16th run start position: ' + Object.entries(runStart).sort((a, b) => parseFloat(a[0]) - parseFloat(b[0])).map(([k, v]) => `${k}:${v}`).join(' '));

// 轨道 n-gram（只看单音时间戳序列）
const seq = times.map((t) => lane(byT.get(t.toFixed(3))[0].x));
const grams = {};
for (let n = 4; n <= 4; n++) for (let q = 0; q + n <= seq.length; q++) { const k = seq.slice(q, q + n).map((v) => v + 1).join(''); grams[k] = (grams[k] || 0) + 1; }
const top = Object.entries(grams).sort((a, b) => b[1] - a[1]).slice(0, 20);
P('top 4-grams (lanes, single-note stream): ' + top.map(([k, v]) => `${k}:${v}`).join(' '));
// 方向统计：上升/下降/折返
let up = 0, down = 0, rev = 0, n0 = 0;
let dir = 0;
for (let q = 1; q < seq.length; q++) {
  const d = Math.sign(seq[q] - seq[q - 1]);
  if (!d) continue;
  if (dir && d !== dir) rev++; else if (d > 0) up++; else down++;
  dir = d; n0++;
}
P(`direction: up=${up} down=${down} reversals=${rev} of ${n0} moves (reversal ${(rev / n0 * 100).toFixed(0)}%)`);

// drag 位置
const drags = notes.filter((n) => n.type === 2);
const dragPos = {};
for (const d of drags) { const k = posOf(d.b); dragPos[k] = (dragPos[k] || 0) + 1; }
// drag 是否紧跟 tap（IOI 1/4）
let dragAfterQuarter = 0;
for (const d of drags) { const t = byT.get(d.b.toFixed(3)); const idx = times.findIndex((x) => Math.abs(x - d.b) < 1e-3); if (idx > 0 && d.b - times[idx - 1] < 0.3) dragAfterQuarter++; }
P(`drag=${drags.length} position: ` + Object.entries(dragPos).sort((a, b) => parseFloat(a[0]) - parseFloat(b[0])).map(([k, v]) => `${k}:${v}`).join(' ') + `  after<=1/4beat gap: ${dragAfterQuarter}`);
// drag 是否与 tap 同时（和弦里）
let dragInChord = 0;
for (const t of times) { const g = byT.get(t.toFixed(3)); if (g.length > 1 && g.some((n) => n.type === 2)) dragInChord++; }
P(`drag inside chord: ${dragInChord}`);

// 每小节音符数（4 拍）分布
const perBar = {};
for (const n of notes) { const bar = Math.floor(n.b / 4); perBar[bar] = (perBar[bar] || 0) + 1; }
const vals = Object.values(perBar).sort((a, b) => a - b);
P(`notes/bar: min=${vals[0]} p25=${vals[vals.length >> 2]} med=${vals[vals.length >> 1]} p75=${vals[(vals.length * 3) >> 2]} max=${vals[vals.length - 1]} bars=${vals.length}`);
// 每拍音符数分布
const perBeat = {};
for (const n of notes) { const k = Math.floor(n.b); perBeat[k] = (perBeat[k] || 0) + 1; }
const pb = {};
for (const v of Object.values(perBeat)) pb[v] = (pb[v] || 0) + 1;
P('notes per beat: ' + Object.entries(pb).sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(' '));
