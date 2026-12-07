// CDP 冒烟：设置页 GPU 状态 + 真歌进谱（v3.1 谱面）+ 无报错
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
    if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails || {}; errors.push((d.exception && d.exception.description) || d.text); }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(JSON.stringify(msg.params.args.map((a) => a.value || a.description)));
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await send('Page.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 260)); return r && r.result ? r.result.value : null; };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); };
  const t0 = Date.now();
  const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
  await send('Page.reload', { ignoreCache: true });
  await sleep(4000);
  await ev(`document.querySelector('#btn-settings').click()`);
  await sleep(4500);
  log('gpu-hint:', await ev(`(document.querySelector('#gpu-hint')||{}).textContent`));
  log('ai-hint:', await ev(`(document.querySelector('#ai-hint')||{}).textContent`));
  await shot('smoke-settings');
  await ev(`document.querySelector('#btn-settings').click()`);
  await sleep(1500);
  log('search:', await ev(`(()=>{const i=document.querySelector('#search-input');i.value='Whiplash';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return 1})()`));
  await sleep(3000);
  log('results:', await ev(`document.querySelectorAll('.rcard').length`));
  await ev(`(()=>{const c=document.querySelector('.rcard'); if(c) c.dispatchEvent(new MouseEvent('click',{bubbles:true})); return !!c})()`);
  await sleep(2500);
  for (let i = 0; i < 30; i++) { if (await ev(`/show/.test((document.querySelector('#ov-song')||{}).className||'')`)) break; await sleep(500); }
  for (let i = 0; i < 40; i++) { if (await ev(`(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()`)) break; await sleep(500); }
  log('start click');
  await ev(`window.__pulseStage=null; document.querySelector('#btn-start').click()`);
  let ready = false;
  for (let i = 0; i < 120; i++) { await sleep(1000); if (await ev(`!!window.__pulseStage`)) { ready = true; break; } }
  log('stage ready:', ready);
  if (ready) {
    log('chart:', await ev(`(()=>{const s=window.__pulseStage, c=s.chart; return JSON.stringify({version:c.version,bpm:Math.round(c.bpm*10)/10,notes:c.notes.length,refined:!!c.refined,stems:!!c.stems,hold:c.stats.hold,accent:c.stats.accent,dur:Math.round(c.duration)})})()`));
    log('approach:', await ev(`window.__pulseStage.approach`));
    await shot('smoke-game');
  }
  log('ERRORS:', errors.length, errors.slice(0, 2).map((e) => String(e).slice(0, 120)).join(' | '));
  ws.close();
})().catch((e) => { console.log('FATAL', e && e.message); process.exit(1); });
