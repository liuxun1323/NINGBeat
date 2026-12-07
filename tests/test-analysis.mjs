// 离线验证：真实歌曲 → 解码 → 谱面分析
import { MPEGDecoder } from 'mpg123-decoder';
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(import.meta.url);
const A = require('../public/game/js/analysis-core.js');

const B = 'http://127.0.0.1:3999';
const j = async (u) => (await fetch(B + u)).json();

const kw = process.argv[2] || 'Super Shy NewJeans';
const s = await j('/api/search?keywords=' + encodeURIComponent(kw) + '&limit=8&type=1');
let song = (s.songs || []).find((x) => x.fee === 0) || (s.songs || [])[0];
const u = await j('/api/song/url?id=' + song.id + '&level=standard');
console.log('song:', song.name, song.artist, 'fee', song.fee, 'trial', u.trial);
const buf = Buffer.from(await (await fetch(B + '/api/audio?url=' + encodeURIComponent(u.url))).arrayBuffer());
console.log('audio bytes:', buf.length);
fs.writeFileSync('tests/sample.mp3', buf);

const dec = new MPEGDecoder();
await dec.ready;
const { channelData, samplesDecoded, sampleRate } = dec.decode(new Uint8Array(buf));
const ch0 = channelData[0], ch1 = channelData[1] || channelData[0];
const mono = new Float32Array(samplesDecoded);
for (let i = 0; i < samplesDecoded; i++) mono[i] = (ch0[i] + ch1[i]) / 2;
console.log('decoded', samplesDecoded, 'sr', sampleRate, 'dur', (samplesDecoded / sampleRate).toFixed(1) + 's');

for (const d of ['easy', 'normal', 'hard', 'expert']) {
  const t0 = Date.now();
  const chart = A.analyze(mono, sampleRate, d);
  const notes = chart.notes;
  const gaps = notes.slice(1).map((n, i) => n.t - notes[i].t).sort((a, b) => a - b);
  const hist = [0, 0, 0, 0];
  notes.forEach((n) => hist[n.lane]++);
  console.log(
    `[${d}] bpm=${chart.bpm} notes=${notes.length} nps=${chart.stats.nps} holds=${chart.stats.hold} ` +
    `lanes=${hist.join('/')} medianGap=${(gaps[gaps.length >> 1] * 1000).toFixed(0)}ms ` +
    `minGap=${(gaps[0] * 1000).toFixed(0)}ms cost=${Date.now() - t0}ms`
  );
  if (d === 'hard') fs.writeFileSync('tests/chart-hard.json', JSON.stringify(chart));
}
