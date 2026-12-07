import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const PA = require('../public/game/js/analysis-core.js');
const f = process.argv[2];
const sb = fs.readFileSync(f);
let n, drums, vocals, mono;
if (sb.slice(0, 4).toString('latin1') === 'PSTM') { n = sb.readUInt32LE(8); drums = new Float32Array(n); vocals = new Float32Array(n); mono = new Float32Array(n); for (let i = 0; i < n; i++) { drums[i] = sb.readInt16LE(12 + 2 * i) / 32768; vocals[i] = sb.readInt16LE(12 + 2 * n + 2 * i) / 32768; mono[i] = drums[i] + vocals[i]; } }
else { n = Math.floor(sb.length / 8); mono = new Float32Array(n); drums = new Float32Array(n); vocals = new Float32Array(n); for (let i = 0; i < n; i++) { drums[i] = sb.readFloatLE(8 * i); vocals[i] = sb.readFloatLE(8 * i + 4); mono[i] = drums[i] + vocals[i]; } }
const an = PA.onsetEnvelope(mono, 22050, { sr: 22050, drums, vocals });
const ft = an.frameTime;
const peaks = PA.pickPeaks(an.drum, ft, 0.05, 1.3);
console.log('peaks', peaks.length, 'strength med', [...peaks.map((p) => p.strength)].sort((a, b) => a - b)[peaks.length >> 1]);
const ts = peaks.map((p) => p.t + PA.ONSET_LAT).filter((t) => t > 2 && t < an.drum.length * ft - 2);
function fill(p, tolF) {
  const tol = Math.max(0.03, tolF * p); let best = 0, bestPh = 0;
  for (let ph = 0; ph < 32; ph++) { const p0 = 2 + (ph / 32) * p; let ok = 0, tot = 0, pi = 0; for (let t = p0; t < ts[ts.length - 1]; t += p) { tot++; while (pi < ts.length && ts[pi] < t - tol) pi++; if (pi < ts.length && ts[pi] <= t + tol) ok++; } const f2 = ok / tot; if (f2 > best) { best = f2; bestPh = ph / 32; } }
  return [best, bestPh];
}
for (const p of [0.117, 0.175, 0.234, 0.351, 0.469, 0.535, 0.628, 0.703, 0.938]) console.log(p, 'tol22%', fill(p, 0.22).map((v) => v.toFixed(2)).join(' ph'), ' tol10%', fill(p, 0.10)[0].toFixed(2));
