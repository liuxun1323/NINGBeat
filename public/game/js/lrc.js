/* 歌词解析：标准 LRC / 网易云 JSON 行 / 逐字标签 */
(function () {
  const strip = (s) => String(s || '')
    .replace(/<\d{1,2}:\d{2}[.:]\d{1,3}>/g, '')      // 逐字时间标签
    .replace(/\s*\/\s*$/, '')
    .trim();

  function parseJSONLines(text) {
    const out = [];
    const lines = String(text).split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith('{')) continue;
      try {
        const o = JSON.parse(line);
        if (typeof o.t !== 'number' || !Array.isArray(o.c)) continue;
        const s = o.c.map((c) => c.tx || '').join('');
        out.push({ t: o.t / 1000, text: strip(s) });
      } catch (e) { /* ignore */ }
    }
    return out;
  }

  function parseLRC(text) {
    const out = [];
    const lines = String(text).split(/\r?\n/);
    let offset = 0;
    for (const raw of lines) {
      const offM = raw.match(/\[offset:([+-]?\d+)\]/i);
      if (offM) { offset = Number(offM[1]) / 1000; continue; }
      const stamps = [...raw.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
      if (!stamps.length) continue;
      const body = strip(raw.replace(/\[[^\]]*\]/g, ''));
      if (!body) continue;
      for (const m of stamps) {
        const mm = Number(m[1]);
        const ss = Number(m[2]);
        const frac = m[3] ? Number(('0.' + m[3])) : 0;
        out.push({ t: mm * 60 + ss + frac + offset, text: body });
      }
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  function parse(text) {
    if (!text) return [];
    const t = String(text);
    let lines = [];
    if (/^\s*\{\s*"t"\s*:/m.test(t)) lines = parseJSONLines(t);
    if (!lines.length) lines = parseLRC(t);
    // 去掉开头的制作人员信息（词/曲/编曲）
    const meta = /^(作词|作曲|编曲|词|曲|制作人|混音|母带|录音|Lyrics|Composed|Arranged)/i;
    lines = lines.filter((l, i) => !(i < 6 && (meta.test(l.text) || /^[\s\-—/]+$/.test(l.text))));
    return lines;
  }

  function lineAt(lines, time) {
    if (!lines.length) return -1;
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= time) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  window.LRC = { parse, lineAt };
})();
