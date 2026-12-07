const B = 'http://127.0.0.1:3999';
const j = async (u) => { const r = await fetch(B + u); const t = await r.text(); try { return JSON.parse(t); } catch { return { raw: t.slice(0, 200) }; } };
const HEAD = async (u) => {
  try {
    const r = await fetch(B + '/api/audio?url=' + encodeURIComponent(u), { headers: { Range: 'bytes=0-1' } });
    return { status: r.status, cr: r.headers.get('content-range'), cl: r.headers.get('content-length'), ct: r.headers.get('content-type') };
  } catch (e) { return { err: String(e.message) }; }
};
(async () => {
  for (const kw of ['Pink Venom BLACKPINK', 'Super Shy NewJeans', 'Seven Jung Kook', 'APT. ROSÉ']) {
    const s = await j('/api/search?keywords=' + encodeURIComponent(kw) + '&limit=3&type=1');
    const song = (s.songs || [])[0];
    if (!song) { console.log(kw, 'no result'); continue; }
    const u = await j('/api/song/url?id=' + song.id + '&level=standard');
    const dur = song.duration ? (song.duration / 1000).toFixed(0) : '?';
    console.log(`[NE] ${song.name} / ${song.artist} dur=${dur}s fee=${song.fee} trial=${u.trial} br=${u.br} playable=${u.playable}`);
    if (u.url) console.log('    head:', JSON.stringify(await HEAD(u.url)));
  }
  const qs = await j('/api/qishui/search?keywords=BLACKPINK&limit=3');
  const q = (qs.songs || [])[0];
  if (q) {
    const u = await j('/api/qishui/song/url?id=' + q.id);
    console.log('[QS]', q.name, '->', JSON.stringify(u).slice(0, 300));
  }
})();
