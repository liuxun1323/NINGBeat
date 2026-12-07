// BPM 回归：对本机所有分轨缓存（drums+vocals 当混音）跑 estimateTempo + correctBpm
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const PA = require('../public/game/js/analysis-core.js');
const dir = path.join(process.env.APPDATA, 'PULSE', 'charts');
const extra = process.argv[2];
const files = fs.readdirSync(dir).filter((f) => f.startsWith('stems_') && f.endsWith('.bin')).map((f) => path.join(dir, f));
if (extra) files.push(extra);
for (const f of files) {
  const sb = fs.readFileSync(f);
  let n, drums, vocals, mono;
  if (sb.slice(0, 4).toString('latin1') === 'PSTM') { // 游戏缓存格式：头 12 字节 + int16 ×2
    n = sb.readUInt32LE(8);
    drums = new Float32Array(n); vocals = new Float32Array(n); mono = new Float32Array(n);
    for (let i = 0; i < n; i++) { drums[i] = sb.readInt16LE(12 + 2 * i) / 32768; vocals[i] = sb.readInt16LE(12 + 2 * n + 2 * i) / 32768; mono[i] = drums[i] + vocals[i]; }
  } else {
    n = Math.floor(sb.length / 8);
    mono = new Float32Array(n); drums = new Float32Array(n); vocals = new Float32Array(n);
    for (let i = 0; i < n; i++) { drums[i] = sb.readFloatLE(8 * i); vocals[i] = sb.readFloatLE(8 * i + 4); mono[i] = drums[i] + vocals[i]; }
  }
  const an = PA.onsetEnvelope(mono, 22050, { sr: 22050, drums, vocals });
  const t = PA.estimateTempo(an.drum, an.frameTime);
  const c = PA.correctBpm(an.drum, an.frameTime, t.bpm);
  const cands = [t.bpm / 2, t.bpm * 2 / 3, t.bpm, t.bpm * 3 / 2, t.bpm * 2].filter((b) => b >= 70 && b <= 185);
  const detail = 'tatum=' + PA.tatumPeriod(an.drum, an.frameTime, 60 / t.bpm).toFixed(3) + 's | ' + cands.map((b) => `${b.toFixed(1)}:g${PA.gridStrength(an.drum, an.frameTime, b).toFixed(2)}`).join(' ');
  console.log(`${path.basename(f).slice(6, -4).padEnd(26)} est=${String(t.bpm).padEnd(7)} corrected=${String(c).padEnd(7)} | ${detail}`);
}
