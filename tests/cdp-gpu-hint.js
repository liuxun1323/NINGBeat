// 读取打包版设置页 GPU 状态（探测结束后）
const path = require('path');
const http = require('http');
const PORT = Number(process.env.CDP_PORT || 9222);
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
  ws.addEventListener('message', (ev) => { const msg = JSON.parse(String(ev.data)); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); } });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable'); await send('Page.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r && r.result ? r.result.value : null; };
  await send('Page.reload', { ignoreCache: true });
  await sleep(3500);
  await ev(`document.querySelector('#btn-settings').click()`);
  await sleep(1200);
  for (let i = 0; i < 12; i++) {
    const h = await ev(`(document.querySelector('#gpu-hint')||{}).textContent`);
    console.log('t+' + (1 + i) + 's', h);
    if (h && !/正在检测/.test(h)) break;
    await sleep(1500);
  }
  console.log('btn:', await ev(`(()=>{const b=document.querySelector('#btn-cuda-install');return b?b.style.display||'visible':'missing'})()`));
  console.log('info:', JSON.stringify(await ev(`window.pulse.refine.info()`)));
  ws.close();
})().catch((e) => { console.log('FATAL', e && e.message); process.exit(1); });
