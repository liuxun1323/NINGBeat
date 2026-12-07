// 用 Demucs 分轨结果（鼓轨/人声轨）驱动 analysis-core，对比基线（仅混音）
// 用法：node tests/test-refine.mjs [stemsDir] [diff]
import { MPEGDecoder } from 'mpg123-decoder';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
const require = createRequire(import.meta.url);
const A = require('../public/game/js/analysis-core.js');

const B = 'http://127.0.0.1:3999';
const j = async (u) => (await fetch(B + u, { signal: AbortSignal.timeout(8000) })).json();

function readWav(buf) {
  let off = 12, fmt = null, data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4), sz = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(off + 8), ch: buf.readUInt16LE(off + 10), sr: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    if (id === 'data') { data = buf.subarray(off + 8, off + 8 + sz); break; }
    off += 8 + sz + (sz & 1);
  }
  const ch = fmt.ch, n = Math.floor(data.length / (ch * fmt.bits / 8));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < Math.min(2, ch); c++) {
      let v;
      if (fmt.format === 3 && fmt.bits === 32) v = data.readFloatLE((i * ch + c) * 4);
      else v = data.readInt16LE((i * ch + c) * 2) / 32768;
      s += v;
    }
    out[i] = s / Math.min(2, ch);
  }
  return { mono: out, sr: fmt.sr };
}

// 简单能量包络峰值 → 起音时间（用于构造“真值”参考）
function onsets(sig, sr, hopMs = 10) {
  const hop = Math.round(sr * hopMs / 1000), win = hop * 2;
  const n = Math.floor(sig.length / hop);
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < win; k++) { const v = sig[i * hop + k] || 0; s += v * v; } env[i] = Math.sqrt(s / win); }
  const flux = new Float32Array(n);
  for (let i = 1; i < n; i++) flux[i] = Math.max(0, env[i] - env[i - 1]);
  // 局部极大 + 自适应阈值
  const list = [];
  const W = Math.round(50 / hopMs);
  for (let i = W; i < n - W; i++) {
    const v = flux[i];
    if (v < 0.004) continue;
    let mx = 0, sum = 0;
    for (let k = -W; k <= W; k++) { const f = flux[i + k]; if (f > mx) mx = f; sum += f; }
    if (v >= mx && v > (sum / (2 * W + 1)) * 1.6) list.push(i * hop / sr);
  }
  return list;
}

const stemsDir = process.argv[2] || 'tests/stems-ditto';
const diff = process.argv[3] || 'hard';

let lyrics = [];
try {
  const s = await j('/api/search?keywords=' + encodeURIComponent('Ditto Areia Remix NewJeans') + '&limit=5&type=1');
  const song = (s.songs || [])[0];
  if (song) {
    const lrc = await j('/api/lyric?id=' + song.id + '&cp=false');
    const raw = (lrc && (lrc.lrc || lrc.lyric)) || '';
    lyrics = raw.split(/\r?\n/).map((line) => { const m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/); if (!m) return null; return { t: Number(m[1]) * 60 + Number(m[2]), text: m[3].trim() }; }).filter((l) => l && l.text);
    console.log('lyrics:', song.name, '-', song.artist, 'lines', lyrics.length);
  }
} catch (e) { console.log('lyrics unavailable:', e.message); }

const dec = new MPEGDecoder();
await dec.ready;
const { channelData, samplesDecoded, sampleRate } = dec.decode(new Uint8Array(fs.readFileSync('tests/sample.mp3')));
const mono = new Float32Array(samplesDecoded);
for (let i = 0; i < samplesDecoded; i++) mono[i] = (channelData[0][i] + (channelData[1] ? channelData[1][i] : channelData[0][i])) / 2;
await dec.free();
const dur = samplesDecoded / sampleRate;
console.log('mix', dur.toFixed(1) + 's', 'sr', sampleRate);

const drums = readWav(fs.readFileSync(path.join(stemsDir, 'drums.wav')));
const vocals = readWav(fs.readFileSync(path.join(stemsDir, 'vocals.wav')));
console.log('stems', stemsDir, 'drums', drums.mono.length, 'vocals', vocals.mono.length, 'sr', drums.sr);

// 真值参考：鼓轨起音（强）、人声轨起音
const drumOn = onsets(drums.mono, drums.sr);
const vocOn = onsets(vocals.mono, vocals.sr, 20);
console.log('drum onsets', drumOn.length, 'vocal onsets', vocOn.length);

const t0 = Date.now();
const base = A.analyze(mono, sampleRate, diff, null, { lyrics });
const t1 = Date.now();
const ref = A.analyze(mono, sampleRate, diff, null, { lyrics, stems: { sr: drums.sr, drums: drums.mono, vocals: vocals.mono } });
const t2 = Date.now();
console.log(`analyze base ${t1 - t0}ms  refined ${t2 - t1}ms  refined=${!!ref.refined} ver=${ref.version}`);

function nearest(list, t) { let best = 1e9; for (const x of list) { const d = Math.abs(x - t); if (d < best) best = d; } return best; }
function stats(label, chart) {
  const beats = chart.beats;
  const ivs = beats.slice(1).map((b, i) => b - beats[i]);
  const meanIv = ivs.reduce((a, b) => a + b, 0) / ivs.length;
  const sdIv = Math.sqrt(ivs.reduce((a, b) => a + (b - meanIv) ** 2, 0) / ivs.length);
  // 拍点与鼓起音的一致率
  let bOnDrum30 = 0, bOnDrum50 = 0;
  for (const b of beats) { const d = nearest(drumOn, b); if (d <= 0.03) bOnDrum30++; if (d <= 0.05) bOnDrum50++; }
  // 音符与鼓/人声起音的一致率
  let nDrum = 0, nVoc = 0, nAny = 0;
  for (const n of chart.notes) {
    const dd = nearest(drumOn, n.t), dv = nearest(vocOn, n.t);
    if (dd <= 0.045) nDrum++; if (dv <= 0.045) nVoc++; if (Math.min(dd, dv) <= 0.045) nAny++;
  }
  // 歌词对齐：每行歌词最近的音符
  let cov = 0, covLoose = 0; const dists = [];
  for (const l of lyrics) { let best = 1e9; for (const n of chart.notes) { const d = n.t - l.t; if (Math.abs(d) < Math.abs(best)) best = d; } dists.push(best); if (Math.abs(best) <= 0.09) cov++; if (best >= -0.25 && best <= 0.45) covLoose++; }
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  const notes = chart.notes;
  console.log(`[${label}] bpm=${chart.bpm} beats=${beats.length} iv=${(meanIv * 1000).toFixed(0)}±${(sdIv * 1000).toFixed(1)}ms ` +
    `beat↔drum30=${(bOnDrum30 / beats.length * 100).toFixed(0)}% 50=${(bOnDrum50 / beats.length * 100).toFixed(0)}%  ` +
    `notes=${notes.length} acc=${chart.stats.accent} hold=${chart.stats.hold} nps=${chart.stats.nps} ` +
    `note↔drum=${(nDrum / notes.length * 100).toFixed(0)}% note↔voc=${(nVoc / notes.length * 100).toFixed(0)}% note↔any=${(nAny / notes.length * 100).toFixed(0)}%  ` +
    `lyric ${lyrics.length ? cov + '/' + lyrics.length + ' loose=' + covLoose + ' medOff=' + (med(dists) * 1000).toFixed(0) + 'ms' : '-'}`);
  return chart;
}
stats('base   ', base);
stats('refined', ref);
fs.writeFileSync('tests/chart-' + diff + '-refined.json', JSON.stringify(ref));
// 列出前 40 个拍点：base vs refined vs 最近鼓起音
console.log('\nfirst beats (base | refined | nearest drum onset):');
for (let i = 0; i < 40; i++) {
  const b = base.beats[i], r = ref.beats[i];
  console.log(`${i}\t${b ? b.toFixed(3) : '-'}\t${r ? r.toFixed(3) : '-'}\t${b ? nearest(drumOn, b).toFixed(3) : '-'}\t${r ? nearest(drumOn, r).toFixed(3) : '-'}`);
}
