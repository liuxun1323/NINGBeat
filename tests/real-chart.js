// 真实歌曲：抓网易云 Whiplash → 解码 → v3.1 谱面指标（含起音命中率）
const fs = require('fs');
const path = require('path');
const http = require('http');
const { MPEGDecoder } = require('mpg123-decoder');
const CH = path.join(__dirname, '..', 'public', 'game', 'js', 'analysis-core.js');
const A = require(CH);
const get = (url) => new Promise((resolve, reject) => {
  http.get(url, (res) => {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) return get(res.headers.location).then(resolve, reject);
    const chunks = []; res.on('data', (d) => chunks.push(d)); res.on('end', () => resolve(Buffer.concat(chunks)));
  }).on('error', reject);
});
(async () => {
  const base = 'http://127.0.0.1:' + (process.env.DEV_PORT || '10753');
  const q = JSON.parse((await get(base + '/api/search?source=netease&keywords=Whiplash&limit=10')).toString());
  const song = (q.songs || []).find((s) => /Whiplash/i.test(s.name));
  const u = JSON.parse((await get(base + '/api/song/url?id=' + song.id + '&source=netease')).toString());
  if (!u.url) throw new Error('no url');
  const mp3 = await get(u.url);
  fs.writeFileSync(path.join(__dirname, 'whiplash.mp3'), mp3);
  const dec = new MPEGDecoder();
  await dec.ready;
  const out = dec.decode(mp3);
  const ch0 = out.channelData[0];
  const sr = out.sampleRate;
  const mono = new Float32Array(ch0.length);
  for (let i = 0; i < ch0.length; i++) { let s = 0; for (let c = 0; c < out.channelData.length; c++) s += out.channelData[c][i] || 0; mono[i] = s / out.channelData.length; }
  dec.free();
  const rows = [];
  for (const diff of ['easy', 'normal', 'hard']) {
    const t0 = Date.now();
    const chart = A.analyze(mono, sr, diff, () => {}, null);
    const an = A.onsetEnvelope(A.resample(mono, sr, A.TARGET_SR), A.TARGET_SR, null);
    // 起音峰（鼓轨包络）
    const peaks = A.pickPeaks(an.drum, an.frameTime, 0.05, 1);
    const times = peaks.map((p) => p.t + A.ONSET_LAT);
    times.sort((a, b) => a - b);
    let onOnset = 0, onGrid = 0;
    const beat = 60 / chart.bpm;
    for (const nt of chart.notes) {
      let lo = 0, hi = times.length - 1, best = 9;
      while (lo <= hi) { const mid = (lo + hi) >> 1; const d = times[mid] - nt.t; if (Math.abs(d) < Math.abs(best)) best = d; if (d < 0) lo = mid + 1; else hi = mid - 1; }
      if (Math.abs(best) <= 0.045) onOnset++;
      const k = (nt.t - chart.firstBeat) / beat; const frac = k - Math.floor(k);
      if (Math.abs(frac - Math.round(frac * 4) / 4) * beat < 0.05) onGrid++;
    }
    const counts = {};
    chart.notes.forEach((n) => { const k = Math.round(((n.t - chart.firstBeat) / beat) * 4) % 4; counts[k] = (counts[k] || 0) + 1; });
    rows.push({
      diff, ms: Date.now() - t0, bpm: Math.round(chart.bpm * 10) / 10, notes: chart.notes.length, nps: chart.stats.nps,
      holds: chart.stats.hold, accents: chart.stats.accent, lyric: chart.stats.lyric,
      onsetHit: Math.round(onOnset / chart.notes.length * 1000) / 10, grid: Math.round(onGrid / chart.notes.length * 1000) / 10,
      sub16: [counts[0] || 0, counts[1] || 0, counts[2] || 0, counts[3] || 0],
    });
  }
  console.log(JSON.stringify({ song: song.name, artist: song.artist, sr, dur: Math.round(mono.length / sr), rows }, null, 1));
})().catch((e) => { console.log('ERR', e.message); process.exit(1); });
