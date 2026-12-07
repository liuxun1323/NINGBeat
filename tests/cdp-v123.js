// CDP: v1.2.x 验证 —— 登录面板（三平台 tab / 汽水二维码 / QQ 窗口）、AI 精修管线（后台分轨→谱面缓存）、
//      自定义背景（图片 / 视频）、设置项
const fs = require('fs');
const path = require('path');
const http = require('http');

const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');
const KW = process.env.KW || 'Ditto';
const DIFF = process.env.DIFF || 'hard';
const VIDEO_BG = process.env.VIDEO_BG || 'E:\\1112111\\1d864137467b7da73563ce827175903f.mp4';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  let targets = [];
  for (let i = 0; i < 60; i++) {
    try {
      targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url));
      if (targets.length) break;
    } catch (e) {}
    await sleep(250);
  }
  if (!targets.length) { console.log('no target'); process.exit(1); }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const send = (method, params) => new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
  });
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      const s = (d.exception && (d.exception.description || d.exception.value)) || d.text;
      errors.push(s); console.log('EXC', String(s).slice(0, 300));
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const s = JSON.stringify(msg.params.args.map((a) => a.value || a.description));
      errors.push(s); console.log('CONSOLE-ERR', s.slice(0, 300));
    }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r && r.result ? r.result.value : null;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) { fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); console.log('SHOT', name); }
  };
  const t0 = Date.now();
  const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

  await sleep(3600);
  log('splash hidden:', await ev("getComputedStyle(document.querySelector('#splash')).display === 'none'"));

  // ---------- ① 登录面板 ----------
  log('refine info:', JSON.stringify(await ev('window.pulse.refine.info()')));
  await ev(`document.querySelector('#btn-account').click()`);
  await sleep(2500);
  log('login overlay:', await ev("document.querySelector('#ov-login').classList.contains('show')"), 'tabs:', await ev("[...document.querySelectorAll('#prov-tabs button')].map(b=>b.dataset.p).join(',')"));
  log('netease qr img:', await ev("(() => { const i = document.querySelector('#qr-img'); return i.style.display + ' len=' + (i.src||'').length })()"), 'state:', await ev("document.querySelector('#qr-state').textContent"));
  log('acct btn:', await ev("JSON.stringify({ hasAcct: document.querySelector('#btn-account').classList.contains('has-acct'), title: document.querySelector('#btn-account').title })"));
  await shot('v123-01-login-netease');
  // 汽水
  await ev(`document.querySelector('#prov-tabs button[data-p="qishui"]').click()`);
  await sleep(4000);
  log('qishui qr img:', await ev("(() => { const i = document.querySelector('#qr-img'); return i.style.display + ' src=' + (i.src||'').slice(0, 40) })()"), 'state:', await ev("document.querySelector('#qr-state').textContent"), 'loading:', await ev("document.querySelector('#qr-loading').textContent"));
  await shot('v123-01-login-qishui');
  // QQ
  await ev(`document.querySelector('#prov-tabs button[data-p="qq"]').click()`);
  await sleep(500);
  log('qq panel:', await ev("document.querySelector('#qq-login').style.display"), 'qr hidden:', await ev("document.querySelector('#qr-box').style.display"), 'status:', await ev("document.querySelector('#prov-status').textContent"));
  await shot('v123-01-login-qq');
  // 打开 QQ 登录窗口（官方页面），几秒后查询并关闭
  log('qq window open:', JSON.stringify(await ev('window.pulse.login.qqWindow()')));
  for (let i = 0; i < 20; i++) { await sleep(1000); const info = await ev('window.pulse.login.qqInfo()'); if (info && info.ok && info.data.url && !/about:blank/.test(info.data.url)) { log('qq window url after', i + 1, 's:', info.data.url.slice(0, 60)); break; } }
  log('qq window info:', JSON.stringify(await ev('window.pulse.login.qqInfo()')));
  log('qq window close:', JSON.stringify(await ev('window.pulse.login.qqClose()')));
  await sleep(1500);
  log('prov-status after close:', await ev("document.querySelector('#prov-status').textContent"));
  // 退出登录按钮在未登录时隐藏
  log('logout btn visible (should be none if not logged):', await ev("document.querySelector('#btn-logout').style.display"));
  await ev(`document.querySelector('#ov-login .overlay-close').click()`);
  await sleep(500);

  // ---------- ② 设置面板 ----------
  await ev(`document.querySelector('#btn-settings').click()`);
  await sleep(800);
  log('settings: airefine', await ev("!!document.querySelector('#set-airefine')"), 'aigpu', await ev("!!document.querySelector('#set-aigpu')"), 'bg custom btn', await ev("!!document.querySelector('#set-bgmode button[data-v=custom]')"), 'pick img/video', await ev("!!document.querySelector('#btn-bg-img') && !!document.querySelector('#btn-bg-video')"));
  log('ai hint:', await ev("document.querySelector('#ai-hint').textContent"));
  log('bg name:', await ev("document.querySelector('#custombg-name').textContent"));
  await shot('v123-02-settings');
  await ev(`document.querySelector('#ov-settings .overlay-close').click()`);
  await sleep(500);

  // ---------- ③ 自定义背景（图片，由测试预置 settings） ----------
  log('bg mode:', await ev("document.body.dataset.bg"), 'custom layer:', await ev("(() => { const c = document.querySelector('#fx-custom'); return c.className + ' img=' + (c.querySelector('img') ? 'ok' : 'none') + ' complete=' + (c.querySelector('img') && c.querySelector('img').complete) + ' w=' + (c.querySelector('img') && c.querySelector('img').naturalWidth) })()"));
  await sleep(1500);
  await shot('v123-03-bg-image');

  // ---------- ④ 搜索 → 开始 → AI 精修 ----------
  await ev(`(() => { const i = document.querySelector('#search-input'); i.value=${JSON.stringify(KW)}; i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); return 1 })()`);
  await sleep(8000);
  log('cards:', await ev("document.querySelectorAll('.rcard').length"));
  await ev(`(() => { const c = document.querySelector('.rcard'); c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
  for (let i = 0; i < 12; i++) { await sleep(1000); if (/show/.test(await ev("(document.querySelector('#ov-song')||{}).className || ''"))) break; }
  await ev(`(() => { const d = document.querySelector('#diff-picker .diff-card[data-diff="${DIFF}"]'); if (d) d.click(); return !!d })()`);
  for (let i = 0; i < 30; i++) { if (await ev("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()")) { log('audio ready after', i, 's'); break; } await sleep(1000); }
  const anState = () => ev(`(() => { const q = (s) => { const e = document.querySelector(s); return e ? e.textContent : '' }; const sk = document.querySelector('#btn-an-skip'); return JSON.stringify({ ov: /show/.test(document.querySelector('#ov-analyze').className), fill: document.querySelector('#an-fill').style.width, step: q('#an-step'), meta: q('#an-meta'), skip: !!sk && sk.style.display !== 'none' }) })()`);
  const ts = Date.now();
  await ev(`document.querySelector('#btn-start').click()`);
  let shotTaken = false;
  for (let i = 0; i < 240; i++) {
    await sleep(1000);
    if (await ev('!!window.__pulseStage')) { log('stage ready after', i + 1, 's'); break; }
    if (i % 15 === 0) log('waiting:', await anState());
    if (!shotTaken && /"skip":true/.test(await anState())) { await shot('v123-05-wait-progress'); shotTaken = true; }
  }
  log('cost:', ((Date.now() - ts) / 1000).toFixed(1), 's; final step:', await ev(`document.querySelector('#an-step').textContent`), '; refine info:', JSON.stringify(await ev('window.pulse.refine.info()')));
  await ev(`window.__pulseStage && (window.__pulseStage.auto = true)`);
  log('chart (AI refined):', await ev(`(() => { const c = window.__pulseStage.chart; return JSON.stringify({ version: c.version, bpm: c.bpm, notes: c.notes.length, refined: !!c.refined, stems: !!c.stems }) })()`));
  log('game bg (custom img in stage):', await ev("(() => { const sb = document.querySelector('#stage-bg'); return sb.className + ' media=' + (sb.querySelector('img') ? 'img' : (sb.querySelector('video') ? 'video' : 'none')) })()"));
  await sleep(2500);
  await shot('v123-04-game-refined');
  // 退出到首页，再次开始：应直接命中 AI 谱面缓存（秒进）
  await ev(`document.querySelector('#btn-quit').click()`);
  await sleep(1200);
  await ev(`(() => { const c = document.querySelector('.rcard'); c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
  for (let i = 0; i < 12; i++) { await sleep(1000); if (/show/.test(await ev("(document.querySelector('#ov-song')||{}).className || ''"))) break; }
  await ev(`(() => { const d = document.querySelector('#diff-picker .diff-card[data-diff="${DIFF}"]'); if (d) d.click(); return !!d })()`);
  for (let i = 0; i < 30; i++) { if (await ev("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()")) break; await sleep(1000); }
  log('badge after refine:', await ev(`JSON.stringify({ badge: document.querySelector('#sdf-ai').textContent, desc: document.querySelector('#sdf-ai-desc').textContent })`));
  const ts2 = Date.now();
  await ev(`document.querySelector('#btn-start').click()`);
  for (let i = 0; i < 60; i++) { await sleep(1000); if (await ev('!!window.__pulseStage')) break; }
  log('2nd start: stage after', ((Date.now() - ts2) / 1000).toFixed(1), 's; chart:', await ev(`(() => { const c = window.__pulseStage.chart; return JSON.stringify({ notes: c.notes.length, refined: !!c.refined, stems: c.stems, version: c.version }) })()`));
  await sleep(2000);
  await shot('v123-07-game-cached');

  console.log('ERRORS:', errors.length, errors.slice(0, 6).join(' || '));
  ws.close();
  process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
