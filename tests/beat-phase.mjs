// 节拍跟踪相位稳定性：以音乐真实拍格（谱面拍格 + 0.28 拍）为基准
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
const ft = an.frameTime, bpm = 128, period = 60 / bpm, M0 = -0.244 + 0.28 * period;
for (const env of [['drumS', an.drum], ['drumRaw', an.drumRaw]]) {
  const beats = PA.trackBeats(env[1], ft, bpm);
  const h = new Array(8).fill(0);
  const phs = [];
  for (const b of beats) { if (b < 5 || b > 185) continue; const ph = (((b - M0) / period) % 1 + 1) % 1; h[Math.floor(ph * 8)]++; phs.push(ph); }
  console.log(env[0], 'beats=' + beats.length, 'phase hist(1/8 beat):', h.join(' '), 'first8:', phs.slice(0, 8).map((p) => p.toFixed(2)).join(' '));
}
// 全曲相位漂移：每 20 拍的平均相位
const beats = PA.trackBeats(an.drum, ft, bpm);
const ph = beats.filter((b) => b > 5 && b < 185).map((b) => (((b - M0) / period) % 1 + 1) % 1);
let line = '';
for (let i = 0; i < ph.length; i += 20) { const seg = ph.slice(i, i + 20); let m = seg.reduce((a, b) => a + b, 0) / seg.length; line += m.toFixed(2) + ' '; }
console.log('mean phase per 20 beats:', line);
