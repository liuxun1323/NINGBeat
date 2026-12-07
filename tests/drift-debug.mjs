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
const ft = an.frameTime, bpm = 128.02, period = 60 / bpm, M0 = -0.244 + 0.28 * (60 / 128);
const g = PA.gridPhase ? PA.gridPhase(an.drum, ft, period, 1.5, 185, false) : null;
console.log('gridPhase exported?', !!g, g);
const c = PA.buildChart(an, 185, 'hard', []);
const ph = c.beats.map((b) => ({ b, p: (((b - M0) / (60 / 128)) % 1 + 1) % 1 }));
let line = '';
for (let i = 0; i < ph.length; i += 32) { const seg = ph.slice(i, i + 32); const m = seg.reduce((a, x) => a + x.p, 0) / seg.length; line += `${m.toFixed(2)} `; }
console.log('mean phase per 32 beats:', line);
console.log('first beats:', c.beats.slice(0, 6).map((b) => b.toFixed(3)).join(' '), 'M0=', M0.toFixed(3), 'expected kick times:', [M0, M0 + 0.469, M0 + 0.938].map((x) => x.toFixed(3)).join(' '));
