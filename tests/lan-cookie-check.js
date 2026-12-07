'use strict';
/* 用 Node fetch 复测 LAN 鉴权：cookie / header / 静态资源（PowerShell 5.1 的 Invoke-WebRequest 不会发送 -Headers 里的 Cookie） */
const fs = require('fs');
const base = process.argv[2] || 'http://192.168.0.194:23333';
const code = process.argv[3] || '284108';
const out = [];
const rec = (k, v) => { out.push(`${k}: ${v}`); console.log(`${k}: ${v}`); };

(async () => {
  const get = async (p, opt = {}) => {
    const r = await fetch(base + p, { redirect: 'manual', ...opt });
    let body = '';
    try { body = await r.text(); } catch (_) {}
    return { s: r.status, h: r.headers, body };
  };
  let r = await get('/pair?code=000000'); rec('/pair 错码', r.s);
  r = await get(`/pair?code=${code}&next=/game/index.html`);
  rec('/pair 对码', `${r.s} set-cookie=${r.h.get('set-cookie')} location=${r.h.get('location')}`);
  const cookie = `nb_pair=${code}`;
  r = await get('/api/pair/check'); rec('/api/pair/check 无凭证', r.s);
  r = await get('/api/pair/check', { headers: { Cookie: cookie } }); rec('/api/pair/check cookie', `${r.s} ${r.body.slice(0, 120)}`);
  r = await get('/game/index.html'); rec('/game/index.html 无凭证', r.s);
  r = await get('/game/index.html', { headers: { Cookie: cookie } });
  rec('/game/index.html cookie', `${r.s} len=${r.body.length} hasBridge=${r.body.includes('android-bridge.js')}`);
  for (const p of ['/game/js/app.js', '/game/app.css', '/game/js/android-bridge.js', '/game/js/api.js', '/api/search?keywords=aespa&limit=3']) {
    r = await get(p, { headers: { Cookie: cookie } });
    rec(p + ' cookie', `${r.s} len=${r.body.length}`);
  }
  r = await get('/api/search?keywords=aespa&limit=3', { headers: { 'X-NB-Pair': code } });
  rec('/api/search X-NB-Pair', `${r.s} len=${r.body.length}`);
  r = await get('/api/search?keywords=aespa&limit=3'); rec('/api/search 无凭证', r.s);
  r = await get('/api/remote/job/nonexistent', { headers: { Cookie: cookie } }); rec('/api/remote/job/:x cookie', `${r.s} ${r.body.slice(0, 80)}`);
  r = await get('/api/remote/chart', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ track: { id: 'x', name: 't' }, diff: 'hard' }) });
  rec('POST /api/remote/chart', `${r.s} ${r.body.slice(0, 120)}`);
  fs.writeFileSync(require('path').join(__dirname, 'lan-cookie-check.txt'), out.join('\n') + '\n');
})().catch((e) => { console.error(e); process.exit(1); });
