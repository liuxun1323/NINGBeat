const fs = require('fs');
const path = require('path');
const { MPEGDecoder } = require('mpg123-decoder');
const A = require(path.join(__dirname, '..', 'public', 'game', 'js', 'analysis-core.js'));
(async () => {
  const mp3 = fs.readFileSync(path.join(__dirname, 'whiplash.mp3'));
  const dec = new MPEGDecoder(); await dec.ready;
  const out = dec.decode(mp3);
  const sr = out.sampleRate, ch = out.channelData;
  const mono = new Float32Array(ch[0].length);
  for (let i = 0; i < mono.length; i++) { let s = 0; for (let c = 0; c < ch.length; c++) s += ch[c][i] || 0; mono[i] = s / ch.length; }
  const an = A.onsetEnvelope(A.resample(mono, sr, A.TARGET_SR), A.TARGET_SR, null);
  const peaks = A.pickPeaks(an.drum, an.frameTime, 0.05, 1);
  console.log('peaks', peaks.length, 'frames', an.drum.length, 'frameTime', an.frameTime);
  const chart = A.buildChart(an, mono.length / sr, 'easy', null);
  console.log('bpm', chart.bpm, 'firstBeat', chart.firstBeat, 'beats0-3', chart.beats.slice(0, 4), 'down', chart.down);
  console.log('notes[0..8]', chart.notes.slice(0, 9));
  // nearest peak distances
  const times = peaks.map((p) => p.t + A.ONSET_LAT);
  let ds = [];
  for (const nt of chart.notes) {
    let best = 9; for (const t of times) { const d = Math.abs(t - nt.t); if (d < best) best = d; }
    ds.push(best);
  }
  ds.sort((a, b) => a - b);
  console.log('dist quantiles', [0.1, 0.25, 0.5, 0.75, 0.9].map((q) => ds[Math.floor(ds.length * q)].toFixed(3)));
  // peak intervals histogram
  const pt = times.sort((a, b) => a - b);
  const gaps = pt.slice(1).map((t, i) => t - pt[i]).filter((x) => x < 2);
  console.log('peak gaps median', gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)]);
})();
