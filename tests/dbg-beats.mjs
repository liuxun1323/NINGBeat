import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const A = require('../public/game/js/analysis-core.js');

function synth(bpmFrom, bpmTo, dur, sr = 44100) {
  const n = Math.floor(dur * sr); const out = new Float32Array(n);
  const beats = []; let t = 0.5, k = 0;
  while (t < dur - 1) { const bpm = bpmFrom + (bpmTo - bpmFrom) * (k / 120); beats.push(t); t += 60 / bpm; k++; }
  const kick = (s, amp) => { for (let i = 0; i < 2200 && s + i < n; i++) { const env = Math.exp(-i / 700); out[s + i] += amp * env * Math.sin(2 * Math.PI * 58 * i / sr) * 0.9 + amp * env * 0.25 * (Math.random() * 2 - 1) * Math.exp(-i / 180); } };
  const snare = (s, amp) => { for (let i = 0; i < 3000 && s + i < n; i++) { const env = Math.exp(-i / 900); out[s + i] += amp * env * (Math.random() * 2 - 1) * 0.6 + amp * env * Math.sin(2 * Math.PI * 190 * i / sr) * 0.4; } };
  const hat = (s, amp) => { for (let i = 0; i < 900 && s + i < n; i++) { const env = Math.exp(-i / 220); out[s + i] += amp * env * (Math.random() * 2 - 1) * 0.35; } };
  for (let b = 0; b < beats.length; b++) { const s = Math.round(beats[b] * sr); kick(s, 0.9); if (b % 2 === 1) snare(s, 0.55); hat(s, 0.3); hat(Math.round((beats[b] + (beats[b + 1] - beats[b]) / 2) * sr), 0.2); }
  return { mono: out, beats, sr };
}
for (const [a, b] of [[96, 96], [128, 128], [118, 126]]) {
  const { mono, beats, sr } = synth(a, b, 30);
  const an = A.analyze(mono, sr, 'hard');
  const ft = an._debug ? an._debug : null;
  console.log(`\n== ${a}->${b}: bpm=${an.bpm} firstBeat=${an.firstBeat}`);
  console.log('truth :', beats.slice(0, 12).map((x) => x.toFixed(3)).join(' '));
  console.log('track :', an.beats.slice(0, 12).map((x) => x.toFixed(3)).join(' '));
  console.log('err   :', beats.slice(0, 12).map((x) => { let best = 1e9; for (const y of an.beats) { const d = Math.abs(y - x); if (d < best) best = d; } return (best * 1000).toFixed(0); }).join(' '), '  (ms)');
  console.log('track tail:', an.beats.slice(-6).map((x) => x.toFixed(3)).join(' '), ' truth tail:', beats.slice(-6).map((x) => x.toFixed(3)).join(' '));
  console.log('keys:', Object.keys(an).join(','));
}
