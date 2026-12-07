// 生成合成测试 PCM（交织立体声 float32 @44.1kHz）：133 BPM 的鼓点（低频 kick + 噪声 snare/hat）+ 一段扫频“人声”
const fs = require('fs');
const path = require('path');
const secs = Number(process.argv[2] || 60);
const SR = 44100, N = secs * SR;
const buf = Buffer.alloc(N * 8);
const bpm = 133, beat = 60 / bpm;
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
const env = (t, a, d) => t < 0 ? 0 : (t < a ? t / a : Math.exp(-(t - a) / d));
for (let i = 0; i < N; i++) {
  const t = i / SR;
  let s = 0;
  for (let b = 0; b < 4; b++) {
    const tb = t - Math.floor(t / beat) * beat - b * beat / 4;
    if (b % 2 === 0) s += Math.sin(2 * Math.PI * (55 + 120 * Math.exp(-tb * 40)) * tb) * env(tb, 0.002, 0.09) * 0.9; // kick
    else s += rnd() * env(tb, 0.001, 0.04) * 0.35; // hat
  }
  const ts = t - Math.floor(t / (beat * 2)) * beat * 2 - beat;
  if (ts >= 0) s += rnd() * env(ts, 0.001, 0.12) * 0.5 + Math.sin(2 * Math.PI * 190 * ts) * env(ts, 0.001, 0.1) * 0.3; // snare
  const f = 220 + 110 * Math.sin(2 * Math.PI * 0.37 * t);
  const vib = Math.sin(2 * Math.PI * f * t + 2.5 * Math.sin(2 * Math.PI * 5.5 * t)) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.11 * t)) * 0.35; // "vocal"
  const v = Math.tanh((s + vib) * 1.2) * 0.6;
  buf.writeFloatLE(v, i * 8); buf.writeFloatLE(v * 0.95 + rnd() * 0.01, i * 8 + 4);
}
const out = path.join(__dirname, 'synthetic.pcm');
fs.writeFileSync(out, buf);
console.log('wrote', out, buf.length);
