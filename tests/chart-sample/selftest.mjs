/* 离线自检：用现成样本音频跑 analyze，对比采样基准（39 谱：click .50 hold .16 drag .27 flick .06；NPS 中位 6.0）。
 * 运行：node selftest.mjs [wav路径]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const API = require('../../public/game/js/analysis-core.js');

function readWav(p) {
  const buf = fs.readFileSync(p);
  const readU16 = o => buf.readUInt16LE(o);
  const readU32 = o => buf.readUInt32LE(o);
  const audioFormat = readU16(20);
  const channels = readU16(22);
  const sr = readU32(24);
  const bitDepth = readU16(34);
  let off = 12;
  let dataLen = 0, dataOff = 0;
  while (off < buf.length - 8) {
    const id = buf.toString('ascii', off, off + 4);
    const sz = readU32(off + 4);
    if (id === 'data') { dataOff = off + 8; dataLen = sz; break; }
    off += 8 + sz + (sz % 2);
  }
  const n = Math.floor(dataLen / (bitDepth / 8));
  const mono = new Float32Array(n / channels);
  if (audioFormat === 1) {
    if (bitDepth === 16) {
      for (let i = 0, j = 0; i < n; i += channels, j++) {
        let s = 0; for (let c = 0; c < channels; c++) s += buf.readInt16LE(dataOff + (i + c) * 2);
        mono[j] = s / channels / 32768;
      }
    } else if (bitDepth === 32) {
      for (let i = 0, j = 0; i < n; i += channels, j++) {
        let s = 0; for (let c = 0; c < channels; c++) s += buf.readInt32LE(dataOff + (i + c) * 4);
        mono[j] = s / channels / 2147483648;
      }
    } else throw new Error('unsupported bit depth ' + bitDepth);
  } else throw new Error('compressed wav fmt=' + audioFormat);
  return { mono, sr };
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\//, ''));
const wav = process.argv[2] || path.join(here, '..', 'pez-sample', 'audio-mx5uc4ud.wav');
const { mono, sr } = readWav(wav);
console.log(`audio sr=${sr} dur=${(mono.length / sr).toFixed(1)}s`);

for (const diff of ['normal', 'hard', 'expert']) {
  const chart = API.analyze(mono, sr, diff, () => {}, {});
  const notes = chart.notes;
  const dur = chart.duration || mono.length / sr;
  const nps = +(notes.length / dur).toFixed(2);
  const tc = { click: 0, hold: 0, drag: 0, flick: 0 };
  const sc = { lyric: 0, vocal: 0, drum: 0, fill: 0 };
  let off = 0;
  for (const n of notes) { tc[n.type] = (tc[n.type] || 0) + 1; sc[n.src] = (sc[n.src] || 0) + 1; }
  const ratio = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(v / Math.max(1, notes.length)).toFixed(2)]));
  console.log(`\n[${diff}] notes=${notes.length} nps=${nps}`);
  console.log('  类型', ratio(tc));
  console.log('  来源', ratio(sc));
  console.log('  stats', JSON.stringify(chart.stats));
}
