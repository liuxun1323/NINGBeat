// 探测 Mineradio 后端各音源可用性
const B = 'http://127.0.0.1:3999';
const j = async (u) => {
  try {
    const r = await fetch(B + u, { headers: { 'User-Agent': 'node' } });
    const t = await r.text();
    try { return JSON.parse(t); } catch { return { raw: t.slice(0, 300) }; }
  } catch (e) { return { err: String(e.message || e) }; }
};
(async () => {
  const ne = await j('/api/search?keywords=BLACKPINK&limit=3&type=1');
  console.log('NE keys:', Object.keys(ne), 'provider:', ne.provider, 'n=', (ne.songs || []).length);
  const firstNe = (ne.songs || [])[0];
  console.log('first:', firstNe && firstNe.name, firstNe && firstNe.id, firstNe && firstNe.playable);
  if (firstNe) {
    const u = await j('/api/song/url?id=' + firstNe.id + '&level=standard');
    console.log('NE url:', JSON.stringify(u).slice(0, 400));
    const l = await j('/api/lyric?id=' + firstNe.id);
    console.log('NE lyric:', JSON.stringify(l).slice(0, 300));
  }
  const qq = await j('/api/qq/search?keywords=BLACKPINK&limit=3&type=1');
  console.log('QQ n=', (qq.songs || []).length);
  const fq = (qq.songs || [])[0];
  if (fq) {
    const u = await j('/api/qq/song/url?mid=' + fq.songmid + '&mediaMid=' + fq.mediaMid + '&id=' + fq.qqId);
    console.log('QQ url:', JSON.stringify(u).slice(0, 400));
    const l = await j('/api/qq/lyric?mid=' + fq.songmid);
    console.log('QQ lyric:', JSON.stringify(l).slice(0, 300));
  }
  const ks = await j('/api/kugou/search?keywords=BLACKPINK&limit=3&type=1');
  console.log('KG n=', (ks.songs || []).length);
  const qs = await j('/api/qishui/search?keywords=BLACKPINK&limit=3');
  console.log('QS:', JSON.stringify(qs).slice(0, 300));
})();
