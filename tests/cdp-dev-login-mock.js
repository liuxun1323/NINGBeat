// CDP: 用请求拦截 mock 登录状态，验证标题栏头像 + VIP 徽章、登录面板账号卡（SVIP / 非会员两种）
const fs = require('fs');
const path = require('path');
const http = require('http');
const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }).on('error', reject);
});
let MOCK = { loggedIn: true, userId: 123456789, nickname: '宁艺卓的小迷妹', avatar: 'https://i.pravatar.cc/120?u=ningbeat', vipType: 11, vipLevel: 'svip', isVip: true, isSvip: true, vipLabel: 'SVIP' };
(async () => {
  let targets = [];
  for (let i = 0; i < 60; i++) { try { targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url)); if (targets.length) break; } catch (e) {} await sleep(500); }
  if (!targets.length) { console.log('no target'); process.exit(1); }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  const send = (method, params) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params: params || {} })); });
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
    if (msg.method === 'Fetch.requestPaused') {
      const u = msg.params.request.url;
      let body = { loggedIn: false };
      if (/\/api\/login\/status/.test(u)) body = MOCK;
      send('Fetch.fulfillRequest', { requestId: msg.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') });
    }
    if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails || {}; const s = (d.exception && (d.exception.description || d.exception.value)) || d.text; errors.push(s); console.log('EXC', String(s).slice(0, 300)); }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/login/status*' }, { urlPattern: '*/api/qishui/login/status*' }, { urlPattern: '*/api/qq/login/status*' }] });
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 400)); return r && r.result ? r.result.value : null; };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) { fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); console.log('SHOT', name); } };

  // ---- SVIP ----
  await send('Page.reload');
  await sleep(6000);
  console.log('SVIP btn:', await ev("JSON.stringify({ hasAcct: document.querySelector('#btn-account').classList.contains('has-acct'), avatar: (() => { const i = document.querySelector('#acct-mini'); return i.style.display + ' ' + i.naturalWidth + 'x' + i.naturalHeight })(), badge: (() => { const b = document.querySelector('#acct-vip-badge'); return b.style.display + ' ' + b.className + ' ' + b.textContent })(), title: document.querySelector('#btn-account').title })"));
  await shot('dev-20-acct-svip-btn');
  await ev(`document.querySelector('#btn-account').click()`);
  await sleep(2500);
  console.log('SVIP card:', await ev("(() => { const c = document.querySelector('#acct-card'); return c.style.display + ' | ' + document.querySelector('#acct-name').textContent + ' | ' + document.querySelector('#acct-provider').textContent + ' | ' + document.querySelector('#acct-vip').textContent + ' ' + document.querySelector('#acct-vip').className })()"));
  console.log('prov-status(netease):', await ev("document.querySelector('#prov-status').textContent"), '| logout btn:', await ev("document.querySelector('#btn-logout').textContent + ' ' + document.querySelector('#btn-logout').style.display"));
  await shot('dev-21-acct-svip-card');
  await ev(`document.querySelector('#ov-login .overlay-close').click()`);
  await sleep(300);

  // ---- 非会员 ----
  MOCK = { loggedIn: true, userId: 10001, nickname: '没有会员的用户', avatar: '', vipType: 0, vipLevel: 'none', isVip: false, isSvip: false, vipLabel: '无VIP' };
  await send('Page.reload');
  await sleep(6000);
  console.log('NONE btn:', await ev("JSON.stringify({ hasAcct: document.querySelector('#btn-account').classList.contains('has-acct'), badge: document.querySelector('#acct-vip-badge').style.display, title: document.querySelector('#btn-account').title })"));
  await ev(`document.querySelector('#btn-account').click()`);
  await sleep(2000);
  console.log('NONE card:', await ev("(() => document.querySelector('#acct-card').style.display + ' | ' + document.querySelector('#acct-name').textContent + ' | ' + document.querySelector('#acct-vip').textContent + ' ' + document.querySelector('#acct-vip').className)()"));
  await shot('dev-22-acct-novip');
  console.log('ERRORS:', errors.length, errors.slice(0, 5).join(' || '));
  await send('Fetch.disable');
  ws.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
