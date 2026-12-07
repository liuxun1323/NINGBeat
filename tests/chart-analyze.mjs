// 分析 RPE 4K 谱面（参考谱）的写谱逻辑：节奏细分、密度、轨道分布、音型、长按
// 用法：node tests/chart-analyze.mjs <chart.json> [bpm]
import fs from 'node:fs';

const file = process.argv[2];
const j = JSON.parse(fs.readFileSync(file, 'utf8'));
const bpm = Number(process.argv[3] || j.BPMList[0].bpm);
const offset = (j.META && j.META.offset) || 0;
const NAME = { 1: 'tap', 2: 'drag', 3: 'hold', 4: 'flick' };
const beats = (tr) => tr[0] + tr[1] / tr[2];
const sec = (b) => offset / 1000 + b * 60 / bpm;

const notes = [];
for (const L of j.judgeLineList) {
  for (const n of L.notes || []) {
    if (n.isFake) continue;
    const type = n.type === 2 && beats(n.endTime) - beats(n.startTime) < 0.05 ? 1 : n.type;
    notes.push({ t: sec(beats(n.startTime)), b: beats(n.startTime), x: n.positionX, type, end: sec(beats(n.endTime)) });
  }
}
notes.sort((a, b) => a.t - b.t || a.x - b.x);
const xs = [...new Set(notes.map((n) => n.x))].sort((a, b) => a - b);
const lane = (x) => xs.indexOf(x);
const dur = Math.max(...notes.map((n) => n.end)) - notes[0].t;

const out = [];
const P = (s = '') => { out.push(s); console.log(s); };
P(`notes=${notes.length} fake=0 duration=${dur.toFixed(1)}s nps=${(notes.length / dur).toFixed(2)} xs=${xs.join(',')}`);

// 1. 类型分布
const tc = {};
for (const n of notes) tc[NAME[n.type]] = (tc[NAME[n.type]] || 0) + 1;
P('types: ' + Object.entries(tc).map(([k, v]) => `${k}=${v}(${(v / notes.length * 100).toFixed(1)}%)`).join(' '));

// 2. 节奏细分：按 beat 的小数部分归类（容差 0.02 拍）
const sub = {};
let offGrid = 0;
for (const n of notes) {
  const f = ((n.b % 1) + 1) % 1;
  const cands = [[0, '1/1'], [0.5, '1/2'], [0.25, '1/4'], [0.75, '1/4'], [0.125, '1/8'], [0.375, '1/8'], [0.625, '1/8'], [0.875, '1/8'], [1 / 3, '1/3'], [2 / 3, '2/3'], [1 / 6, '1/6'], [1 / 12, '1/12']];
  let best = null, bd = 1;
  for (const [v, name] of cands) { const d = Math.min(Math.abs(f - v), 1 - Math.abs(f - v)); if (d < bd) { bd = d; best = name; } }
  const grid = best === '1/1' || best === '1/2' ? '1/2' : best;
  if (bd > 0.03) { offGrid++; sub['off'] = (sub['off'] || 0) + 1; } else sub[grid] = (sub[grid] || 0) + 1;
}
P('subdivision: ' + Object.entries(sub).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}(${(v / notes.length * 100).toFixed(1)}%)`).join(' ') + ` offGrid=${offGrid}`);

// 3. 同一时刻的音符数（和弦）
const byT = new Map();
for (const n of notes) { const k = n.t.toFixed(3); if (!byT.has(k)) byT.set(k, []); byT.get(k).push(n); }
const times = [...byT.keys()].map(Number).sort((a, b) => a - b);
const cc = {};
for (const k of byT.keys()) { const c = byT.get(k).length; cc[c] = (cc[c] || 0) + 1; }
P(`timestamps=${times.length} chords: ` + Object.entries(cc).map(([k, v]) => `${k}notes=${v}`).join(' '));

// 4. 相邻时间戳间隔（IOI）分布：按拍数
const iois = [];
for (let i = 1; i < times.length; i++) iois.push((times[i] - times[i - 1]) * bpm / 60);
const bucket = (b) => {
  const cands = [[1, '1beat'], [0.5, '1/2'], [0.25, '1/4'], [0.75, '3/4'], [0.125, '1/8'], [1 / 3, '1/3beat'], [2, '2beat'], [3, '3beat'], [4, '4beat']];
  let best = '>4', bd = 1;
  for (const [v, name] of cands) { const d = Math.abs(b - v); if (d < bd) { bd = d; best = name; } }
  return bd <= 0.04 ? best : 'other';
};
const ib = {};
for (const b of iois) { const k = bucket(b); ib[k] = (ib[k] || 0) + 1; }
P('IOI: ' + Object.entries(ib).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}(${(v / iois.length * 100).toFixed(1)}%)`).join(' '));

// 5. 轨道分布 & 转移
const lc = [0, 0, 0, 0];
for (const n of notes) lc[lane(n.x)]++;
P('lane dist: ' + lc.map((v, i) => `L${i + 1}=${v}(${(v / notes.length * 100).toFixed(1)}%)`).join(' '));
const trans = {};
let prev = null;
for (const t of times) {
  const ls = byT.get(t.toFixed(3)).map((n) => lane(n.x));
  if (prev !== null) {
    const d = Math.abs(ls[0] - prev);
    const k = d === 0 ? 'same(jack)' : d === 1 ? 'adjacent' : d === 2 ? 'skip1' : 'across';
    trans[k] = (trans[k] || 0) + 1;
  }
  prev = ls[0];
}
P('lane move (single-note steps): ' + Object.entries(trans).map(([k, v]) => `${k}=${v}`).join(' '));

// 6. 音型识别：连续 ≥4 个间隔 ≤ 1/2 拍的音符串（stream），分类 stair/trill/jack/other
let streams = 0, streamNotes = 0, stair = 0, trill = 0, jack = 0, mixed = 0;
let i = 0;
while (i < times.length) {
  let j = i;
  while (j + 1 < times.length && (times[j + 1] - times[j]) * bpm / 60 <= 0.5 + 0.03) j++;
  if (j - i + 1 >= 4) {
    streams++;
    streamNotes += j - i + 1;
    const lanes = [];
    for (let q = i; q <= j; q++) lanes.push(lane(byT.get(times[q].toFixed(3))[0].x));
    let same = 0, adj = 0, far = 0;
    for (let q = 1; q < lanes.length; q++) { const d = Math.abs(lanes[q] - lanes[q - 1]); if (d === 0) same++; else if (d === 1) adj++; else far++; }
    const n = lanes.length - 1;
    if (same / n > 0.6) { jack++; } else if (adj / n > 0.8) { stair++; } else if (far / n > 0.5 && lanes.length <= 8) { trill++; } else mixed++;
  }
  i = j + 1;
}
P(`streams(len>=4, step<=1/2beat): ${streams} covering ${streamNotes} notes — stair=${stair} trill=${trill} jack=${jack} mixed=${mixed}`);

// 7. 长按
const holds = notes.filter((n) => n.type === 3);
if (holds.length) {
  const hd = holds.map((n) => n.end - n.t).sort((a, b) => a - b);
  P(`holds=${holds.length} dur min=${hd[0].toFixed(2)} med=${hd[hd.length >> 1].toFixed(2)} max=${hd[hd.length - 1].toFixed(2)} beats: ${(hd[hd.length >> 1] * bpm / 60).toFixed(2)}`);
  // 长按期间是否有其它音符
  let overlap = 0;
  for (const h of holds) if (times.some((t) => t > h.t + 0.05 && t < h.end - 0.05)) overlap++;
  P(`holds with other notes during: ${overlap}/${holds.length}`);
}

// 8. 段落：每 8 拍（2 小节）的音符数曲线 + 休止
P('--- density per 2 bars (16 beats @' + bpm + ') ---');
const firstB = notes[0].b;
let line = '';
let restCount = 0, maxRest = 0;
for (let b = Math.floor(firstB / 16) * 16; b < firstB + dur * bpm / 60; b += 16) {
  const c = notes.filter((n) => n.b >= b && n.b < b + 16).length;
  const bar = Math.floor(b / 4) + 1;
  if (!c) restCount++;
  line += `${bar}:${c} `;
  if (line.length > 100) { P(line.trim()); line = ''; }
}
if (line.trim()) P(line.trim());
// 最长休止
for (let q = 1; q < times.length; q++) maxRest = Math.max(maxRest, times[q] - times[q - 1]);
P(`empty 2-bar blocks=${restCount} maxGap=${maxRest.toFixed(2)}s (${(maxRest * bpm / 60).toFixed(1)} beats)`);

// 9. 输出前 60 个音符的时间/轨道/类型/拍位 供肉眼看
P('--- first 60 notes (t, beat pos, lane, type) ---');
P(notes.slice(0, 60).map((n) => `${n.t.toFixed(3)} b${n.b.toFixed(3)} L${lane(n.x) + 1} ${NAME[n.type]}`).join('\n'));
fs.writeFileSync(file.replace(/\.json$/, '.analysis.txt'), out.join('\n'));
