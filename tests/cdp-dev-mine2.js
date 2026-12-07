// CDP: 「我的歌单」端到端验证（用桩模拟已登录，曲目走真实 /api/playlist/tracks）
const fs = require('fs');
const path = require('path');
const http = require('http');
const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }).on('error', reject);
});
(async () => {
  let targets = [];
  for (let i = 0; i < 40; i++) { try { targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url)); if (targets.length) break; } catch (e) {} await sleep(500); }
  if (!targets.length) { console.log('no target'); process.exit(1); }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  const send = (method, params) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params: params || {} })); });
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails || {}; const s = (d.exception && (d.exception.description || d.exception.value)) || d.text; errors.push(s); }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') { const s = JSON.stringify(msg.params.args.map((a) => a.value || a.description)); errors.push(s); }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await send('Page.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 300)); return r && r.result ? r.result.value : null; };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) { fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); console.log('SHOT', name); } };
  const t0 = Date.now();
  const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
  await send('Page.reload', { ignoreCache: true });
  await sleep(4000);
  await ev(`window.__nin ? 1 : 0`);
  log('debug hook:', await ev(`!!window.__nin`));
  log('open mine:', await ev(`(()=>{document.querySelector('.nav-btn[data-view="mine"]').click(); return document.querySelector('#view-mine').className})()`));
  const stub = `(() => {
    API.loginStatus = async () => ({ loggedIn: true, nickname: '测试账号', avatar: '', vipLevel: 'none' });
    API.myPlaylists = async (p) => ({ loggedIn: true, provider: 'netease', playlists: [{ provider: 'netease', id: 3778678, name: '热歌榜', cover: '', trackCount: 200, creator: '网易云音乐' }, { provider: 'netease', id: 19723756, name: '云音乐飙升榜', cover: '', trackCount: 100 }] });
    window.__nin.state.mineProv = 'netease';
    return 1;
  })()`;
  log('stub:', await ev(stub));
  await ev(`window.__nin.loadMyPlaylists()`);
  await sleep(4000);
  log('status:', await ev(`document.querySelector('#mine-status').textContent`));
  log('cards:', await ev(`document.querySelectorAll('#mine-playlists .pl-card').length`), '| names:', await ev(`[...document.querySelectorAll('#mine-playlists .pl-name')].map(e=>e.textContent).join(' | ')`));
  log('tracks:', await ev(`document.querySelectorAll('#mine-tracks .rcard').length`), '| head:', await ev(`document.querySelector('#mine-pl-name').textContent + ' / ' + document.querySelector('#mine-pl-sub').textContent`));
  log('first track:', await ev(`(()=>{const c=document.querySelector('#mine-tracks .rcard'); return c? (c.querySelector('.rc-name')||c.querySelector('.r-name')||{}).textContent : 'none'})()`));
  await shot('mine-login-01');
  // 切第二个歌单
  await ev(`[...document.querySelectorAll('#mine-playlists .pl-card')][1].click()`);
  await sleep(3500);
  log('2nd:', await ev(`document.querySelector('#mine-pl-name').textContent`), '| tracks:', await ev(`document.querySelectorAll('#mine-tracks .rcard').length`), '| status:', await ev(`document.querySelector('#mine-status').textContent`));
  await shot('mine-login-02');
  log('ERRORS:', errors.length);
  ws.close();
})().catch((e) => { console.log('FATAL', e && e.message); process.exit(1); });
