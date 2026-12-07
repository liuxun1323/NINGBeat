// CDP: 验证「我的歌单」——切页、拉歌单、展开第一个歌单的曲目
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
    if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails || {}; const s = (d.exception && (d.exception.description || d.exception.value)) || d.text; errors.push(s); console.log('EXC', String(s).slice(0, 300)); }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') { const s = JSON.stringify(msg.params.args.map((a) => a.value || a.description)); errors.push(s); console.log('CONSOLE-ERR', s.slice(0, 300)); }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 400)); return r && r.result ? r.result.value : null; };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) { fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); console.log('SHOT', name); } };
  const t0 = Date.now();
  const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
  await sleep(2500);

  log('account chips:', await ev(`JSON.stringify([...document.querySelectorAll('#mine-prov .chip')].map(c=>({p:c.dataset.p,active:c.classList.contains('active'),op:c.style.opacity})))`));
  log('click mine nav:', await ev(`(()=>{const b=document.querySelector('.nav-btn[data-view="mine"]'); if(!b) return 'no-btn'; b.click(); return document.querySelector('#view-mine').className})()`));
  let status = '';
  for (let i = 0; i < 24; i++) { await sleep(500); status = await ev(`document.querySelector('#mine-status').textContent`); const n = await ev(`document.querySelectorAll('#mine-playlists .pl-card').length`); if (n > 0 || /失败|没有|还没登录/.test(status)) { log('status:', status, '| playlists:', n); break; } if (i === 23) log('timeout status:', status); }
  await sleep(1500);
  const pls = await ev(`[...document.querySelectorAll('#mine-playlists .pl-card')].map(e=>e.querySelector('.pl-name').textContent + '(' + e.querySelector('.pl-sub').textContent + ')').join(' | ')`);
  log('playlist names:', pls);
  log('empty visible:', await ev(`getComputedStyle(document.querySelector('#mine-empty')).display`), '| empty text:', await ev(`(document.querySelector('#mine-empty p')||{}).textContent`));
  await shot('mine-01');
  const tracks = await ev(`document.querySelectorAll('#mine-tracks .rcard').length`);
  const trHead = await ev(`(document.querySelector('#mine-pl-name')||{}).textContent + ' / ' + (document.querySelector('#mine-pl-sub')||{}).textContent`);
  log('tracks:', tracks, '| head:', trHead, '| status:', await ev(`document.querySelector('#mine-status').textContent`));
  // 点第二个歌单，验证切换
  if (tracks >= 0) {
    await ev(`(()=>{const c=[...document.querySelectorAll('#mine-playlists .pl-card')]; if(c[1]) c[1].click(); return !!c[1]})()`);
    await sleep(3000);
    log('after 2nd playlist:', await ev(`(document.querySelector('#mine-pl-name')||{}).textContent`), '| tracks:', await ev(`document.querySelectorAll('#mine-tracks .rcard').length`), '| status:', await ev(`document.querySelector('#mine-status').textContent`));
    await shot('mine-02');
  }
  log('ERRORS:', errors.length);
  ws.close();
})().catch((e) => { console.log('FATAL', e && e.message); process.exit(1); });
