// 离线验证 v3 谱面分析：合成节拍（含变速） + 真实歌曲
import { MPEGDecoder } from 'mpg123-decoder';
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(import.meta.url);
const A = require('../public/game/js/analysis-core.js');

const B = 'http://127.0.0.1:3999';
const j = async (u) => (await fetch(B + u, { signal: AbortSignal.timeout(8000) })).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 1. 合成节拍测试：验证 BPM 与节拍对齐（含逐渐变速） ---------- */
function synthClickTrack({ bpmFrom, bpmTo, dur = 60, sr = 44100 }) {
  const n = Math.floor(dur * sr);
  const out = new Float32Array(n);
  // 生成拍子时间：线性变速
  const beats = [];
  let t = 0.5, k = 0;
  while (t < dur - 1) {
    const bpm = bpmFrom + (bpmTo - bpmFrom) * (k / 120);
    beats.push(t);
    t += 60 / bpm; k++;
  }
  // 底鼓：60Hz 衰减正弦 + 短噪声；军鼓：第 2、4 拍；hi-hat：8 分
  const kick = (s, amp) => { for (let i = 0; i < 2200 && s + i < n; i++) { const env = Math.exp(-i / 700); out[s + i] += amp * env * Math.sin(2 * Math.PI * 58 * i / sr) * 0.9 + amp * env * 0.25 * (Math.random() * 2 - 1) * Math.exp(-i / 180); } };
  const snare = (s, amp) => { for (let i = 0; i < 3000 && s + i < n; i++) { const env = Math.exp(-i / 900); out[s + i] += amp * env * (Math.random() * 2 - 1) * 0.6 + amp * env * Math.sin(2 * Math.PI * 190 * i / sr) * 0.4; } };
  const hat = (s, amp) => { for (let i = 0; i < 900 && s + i < n; i++) { const env = Math.exp(-i / 220); out[s + i] += amp * env * (Math.random() * 2 - 1) * 0.35; } };
  for (let b = 0; b < beats.length; b++) {
    const s = Math.round(beats[b] * sr);
    kick(s, 0.9);
    if (b % 2 === 1) snare(s, 0.55);
    hat(s, 0.3);
    hat(Math.round((beats[b] + (beats[b + 1] - beats[b]) / 2) * sr), 0.2);
  }
  return { mono: out, beats, sr };
}

function reportAlignment(label, chart, truthBeats, chartBeatsKey = 'beats') {
  const cb = chart[chartBeatsKey] || [];
  let worst = 0, sum = 0, cnt = 0;
  // 每个真实拍子，找最近的跟踪拍子
  for (const tb of truthBeats) {
    let best = 1e9;
    for (const x of cb) { const d = Math.abs(x - tb); if (d < best) best = d; }
    if (best < 0.4) { worst = Math.max(worst, best); sum += best; cnt++; }
  }
  console.log(`${label}: bpm=${chart.bpm} beats=${cb.length} meanErr=${cnt ? (sum / cnt * 1000).toFixed(1) : '-'}ms worstErr=${(worst * 1000).toFixed(1)}ms`);
}

console.log('=== 合成节拍 ===');
for (const [a, b] of [[120, 120], [128, 128], [96, 96], [118, 126], [150, 150]]) {
  const { mono, beats, sr } = synthClickTrack({ bpmFrom: a, bpmTo: b, dur: 50 });
  const t0 = Date.now();
  const chart = A.analyze(mono, sr, 'hard');
  console.log(`-- 真实 ${a}→${b} BPM, 分析耗时 ${Date.now() - t0}ms, notes=${chart.notes.length}`);
  reportAlignment(`   track`, chart, beats);
  // 旧法对照：用 bpm + firstBeat 等间隔网格
  const period = 60 / chart.bpm, fb = chart.firstBeat;
  const grid = []; for (let t = fb; t < 50; t += period) grid.push(t);
  reportAlignment(`   fixed-grid(旧法)`, { bpm: chart.bpm, beats: grid }, beats);
  // 音符是否落在真实 16 分格上
  let onGrid = 0, tot = 0;
  for (const n of chart.notes) {
    if (n.t < 1 || n.t > 49) continue;
    tot++;
    let best = 1e9;
    for (let bi = 0; bi < beats.length - 1; bi++) {
      const cell = (beats[bi + 1] - beats[bi]) / 4;
      if (beats[bi] - cell > n.t) break;
      for (let k = 0; k < 4; k++) { const d = Math.abs(n.t - (beats[bi] + k * cell)); if (d < best) best = d; }
    }
    if (best < 0.03) onGrid++;
  }
  console.log(`   notes on true 16th grid: ${onGrid}/${tot} (${tot ? (onGrid / tot * 100).toFixed(1) : 0}%)  accents=${chart.stats.accent} holds=${chart.stats.hold}`);
}

/* ---------- 2. 真实歌曲 ---------- */
console.log('\n=== 真实歌曲 ===');
let mp3 = null;
const kw = process.argv[2] || 'Super Shy NewJeans';
let song = null;
try {
  const s = await j('/api/search?keywords=' + encodeURIComponent(kw) + '&limit=8&type=1');
  song = (s.songs || []).find((x) => x.fee === 0) || (s.songs || [])[0];
  const u = await j('/api/song/url?id=' + song.id + '&level=standard');
  console.log('song:', song.name, song.artist, 'fee', song.fee, 'trial', u.trial);
  mp3 = Buffer.from(await (await fetch(B + '/api/audio?url=' + encodeURIComponent(u.url))).arrayBuffer());
  fs.writeFileSync('tests/sample.mp3', mp3);
} catch (e) {
  console.log('backend 不可用，使用本地样例:', e.message);
  mp3 = fs.readFileSync('tests/sample.mp3');
}
let lyrics = [];
try {
  if (song) {
    const lrc = await j('/api/lyric?id=' + song.id + '&cp=false');
    const raw = (lrc && (lrc.lrc || lrc.lyric)) || '';
    lyrics = raw.split(/\r?\n/).map((line) => {
      const m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/);
      if (!m) return null;
      return { t: Number(m[1]) * 60 + Number(m[2]), text: m[3].trim() };
    }).filter(Boolean);
    console.log('lyrics lines:', lyrics.length, lyrics.slice(0, 3).map((l) => l.t.toFixed(2) + ' ' + l.text).join(' | '));
  }
} catch (e) { console.log('lyric fetch failed', e.message); }

const dec = new MPEGDecoder();
await dec.ready;
const { channelData, samplesDecoded, sampleRate } = dec.decode(new Uint8Array(mp3));
const mono = new Float32Array(samplesDecoded);
for (let i = 0; i < samplesDecoded; i++) mono[i] = (channelData[0][i] + (channelData[1] ? channelData[1][i] : channelData[0][i])) / 2;
console.log('decoded', samplesDecoded, 'sr', sampleRate, 'dur', (samplesDecoded / sampleRate).toFixed(1) + 's');

for (const d of ['easy', 'normal', 'hard', 'expert']) {
  const t0 = Date.now();
  const chart = A.analyze(mono, sampleRate, d, null, { lyrics });
  const notes = chart.notes;
  const gaps = notes.slice(1).map((n, i) => n.t - notes[i].t).sort((a, b) => a - b);
  const hist = [0, 0, 0, 0, 0, 0];
  notes.forEach((n) => hist[n.lane]++);
  // 拍间隔稳定性
  const ivs = chart.beats.slice(1).map((b, i) => b - chart.beats[i]);
  const meanIv = ivs.reduce((a, b) => a + b, 0) / ivs.length;
  const sdIv = Math.sqrt(ivs.reduce((a, b) => a + (b - meanIv) ** 2, 0) / ivs.length);
  // 歌词覆盖率：严格 ±90ms；宽松 = 命中落在 [LRC−0.25, LRC+0.45] 的窗口（LRC 本身常有提前量）
  let cov = 0, covLoose = 0; const dists = [];
  for (const l of lyrics) {
    let best = 1e9;
    for (const n of notes) { const d = n.t - l.t; if (Math.abs(d) < Math.abs(best)) best = d; }
    dists.push(best);
    if (Math.abs(best) <= 0.09) cov++;
    if (best >= -0.25 && best <= 0.45) covLoose++;
  }
  const med = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  console.log(
    `[${d}] bpm=${chart.bpm} beatIv=${(meanIv * 1000).toFixed(0)}±${(sdIv * 1000).toFixed(1)}ms notes=${notes.length} nps=${chart.stats.nps} ` +
    `acc=${chart.stats.accent} holds=${chart.stats.hold} lanes=${hist.join('/')} medianGap=${(gaps[gaps.length >> 1] * 1000).toFixed(0)}ms ` +
    `minGap=${(gaps[0] * 1000).toFixed(0)}ms lyricCov=${lyrics.length ? cov + '/' + lyrics.length + ' loose=' + covLoose + ' medOff=' + (med(dists) * 1000).toFixed(0) + 'ms' : '-'} cost=${Date.now() - t0}ms`
  );
  if (d === 'hard') fs.writeFileSync('tests/chart-hard.json', JSON.stringify(chart));
}
