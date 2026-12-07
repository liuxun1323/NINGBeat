import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const A = require('../public/game/js/analysis-core.js');
const SR = 22050;
function synth(bpm, dur, sr = SR) {
  const n = Math.floor(dur * sr); const out = new Float32Array(n);
  const beats = []; let t = 0.5;
  while (t < dur - 1) { beats.push(t); t += 60 / bpm; }
  const kick = (s, amp) => { for (let i = 0; i < 2200 && s + i < n; i++) { const env = Math.exp(-i / 700); out[s + i] += amp * env * Math.sin(2 * Math.PI * 58 * i / sr) * 0.9 + amp * env * 0.25 * (Math.random() * 2 - 1) * Math.exp(-i / 180); } };
  const snare = (s, amp) => { for (let i = 0; i < 3000 && s + i < n; i++) { const env = Math.exp(-i / 900); out[s + i] += amp * env * (Math.random() * 2 - 1) * 0.6 + amp * env * Math.sin(2 * Math.PI * 190 * i / sr) * 0.4; } };
  const hat = (s, amp) => { for (let i = 0; i < 900 && s + i < n; i++) { const env = Math.exp(-i / 220); out[s + i] += amp * env * (Math.random() * 2 - 1) * 0.35; } };
  for (let b = 0; b < beats.length; b++) { const s = Math.round(beats[b] * sr); kick(s, 0.9); if (b % 2 === 1) snare(s, 0.55); hat(s, 0.3); hat(Math.round((beats[b] + (beats[b + 1] - beats[b]) / 2) * sr), 0.2); }
  return { mono: out, beats };
}
const { mono, beats } = synth(96, 12);
const an = A.onsetEnvelope(mono, SR);
console.log('frames', an.frames, 'ft', an.frameTime, 'ONSET_LAT', A.ONSET_LAT);
console.log('truth beat frames:', beats.slice(0, 6).map((x) => (x / an.frameTime).toFixed(1)).join(' '));
const tempo = A.estimateTempo(an.drum, an.frameTime);
const tr = A.trackBeats(an.drum, an.frameTime, tempo.bpm);
console.log('tempo', tempo, 'tracked frames:', tr.slice(0, 6).map((x) => ((x - A.ONSET_LAT) / an.frameTime).toFixed(1)).join(' '));
const f0 = 30, f1 = 130;
console.log('frame: drum | raw | vocal | env | bands0 | bands4');
for (let f = f0; f < f1; f += 1) {
  const mark = tr.some((x) => Math.round((x - A.ONSET_LAT) / an.frameTime) === f) ? ' <== tracked' : (beats.some((x) => Math.round((x / an.frameTime)) === f) ? ' (truth)' : '');
  console.log(f, an.drum[f].toFixed(3), an.drumRaw[f].toFixed(3), an.vocal[f].toFixed(3), an.envelope[f].toFixed(3), an.bands[0][f].toFixed(3), an.bands[4][f].toFixed(3), mark);
}
