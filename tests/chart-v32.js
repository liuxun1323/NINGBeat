const fs = require('fs');
const path = require('path');
const A = require(path.join(__dirname, '..', 'public', 'game', 'js', 'analysis-core.js'));
const buf = fs.readFileSync(path.join(__dirname, 'synthetic.pcm'));
const n = buf.length / 8;
const L = new Float32Array(n);
for (let i = 0; i < n; i++) L[i] = buf.readFloatLE(i * 8);
const out = {};
for (const diff of ['easy', 'normal', 'hard', 'two']) {
  const t0 = Date.now();
  const chart = A.analyze(L, 44100, diff, () => {}, null);
  const ms = Date.now() - t0;
  const lanes = {};
  chart.notes.forEach((x) => { lanes[x.lane] = (lanes[x.lane] || 0) + 1; });
  const beat = 60 / chart.bpm;
  let onGrid = 0;
  chart.notes.forEach((nt) => {
    const k = (nt.t - chart.firstBeat) / beat;
    const frac = k - Math.floor(k);
    if (Math.abs(frac - Math.round(frac * 4) / 4) * beat < 0.045) onGrid++;
  });
  out[diff] = {
    ms, version: chart.version, bpm: chart.bpm, bpmRaw: chart.bpmRaw, corrected: chart.bpmCorrected,
    notes: chart.notes.length, lanes: chart.lanes, laneCount: lanes,
    onGridPct: Math.round((onGrid / Math.max(1, chart.notes.length)) * 1000) / 10,
    holds: chart.stats.hold, accents: chart.stats.accent,
  };
}
console.log(JSON.stringify(out, null, 1));
