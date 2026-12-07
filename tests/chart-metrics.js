// 离线跑 analysis-core v3.1：合成 133BPM 音频 → 谱面统计（验证网格贴合 / 密度 / 长按）
const fs = require('fs');
const path = require('path');
const A = require(path.join(__dirname, '..', 'public', 'game', 'js', 'analysis-core.js')) || global.window.PulseAnalysis;
const buf = fs.readFileSync(path.join(__dirname, 'synthetic.pcm'));
const n = buf.length / 8;
const L = new Float32Array(n);
for (let i = 0; i < n; i++) L[i] = buf.readFloatLE(i * 8);
const t0 = Date.now();
const chart = A.analyze(L, 44100, 'normal', () => {}, null);
const ms = Date.now() - t0;
const notes = chart.notes;
const beats = chart.beats;
const bpm = chart.bpm;
const beat = 60 / bpm;
let onGrid = 0, sub4 = [0, 0, 0, 0], gaps = [], holds = 0, accents = 0;
let prev = null;
for (const nt of notes) {
  const k = (nt.t - chart.firstBeat) / beat;
  const frac = k - Math.floor(k);
  const q = Math.round(frac * 4) % 4;
  sub4[q]++;
  const dist = Math.abs(frac - Math.round(frac * 4) / 4) * beat;
  if (dist < 0.045) onGrid++;
  if (prev !== null) gaps.push(nt.t - prev);
  prev = nt.t;
  if (nt.type === 'hold') holds++;
  if (nt.a) accents++;
}
gaps.sort((a, b) => a - b);
const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
const tooClose = gaps.filter((g) => g < 0.09).length;
console.log(JSON.stringify({
  version: chart.version, ms, bpm: Math.round(bpm * 10) / 10, beat: Math.round(beat * 1000) / 1000,
  duration: chart.duration, notes: notes.length, nps: chart.stats.nps,
  onGridPct: Math.round(onGrid / notes.length * 1000) / 10,
  sub16: sub4, holds, accents,
  medianGap: Math.round(median * 1000) / 1000, gapsUnder90ms: tooClose,
  stats: chart.stats,
}, null, 1));
