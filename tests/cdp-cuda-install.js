// 打包版一键安装 GPU 运行库：走 IPC → 随包 python → pip --target → 自动复探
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
  await send('Runtime.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 240)); return r && r.result ? r.result.value : null; };
  const t0 = Date.now(); const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

  log('setup:', await ev(`(()=>{window.__ci=[];window.pulse.refine.onCudaInstall((m)=>{ if(!m) return; window.__ci.push(m);
    if(m.type==='log'){ window.__ci=window.__ci.slice(-200); } }); return 1})()`));
  log('call:', JSON.stringify(await ev(`window.pulse.refine.cudaInstall()`)));
  let exitEv = null;
  for (let i = 0; i < 480; i++) {
    const st = await ev(`(()=>{const a=window.__ci||[];const last=a.filter(x=>x.type==='log').slice(-1)[0];const ex=a.filter(x=>x.type==='exit')[0];const pr=a.filter(x=>x.type==='probed')[0];return JSON.stringify({n:a.length,last:last&&last.text&&last.text.slice(0,110),exit:ex?ex.code:null,probed:pr?pr.ok:null})})()`);
    const o = JSON.parse(st || '{}');
    if (i % 12 === 0) log('tick', st);
    if (o.exit !== null && o.probed !== null) { exitEv = o; break; }
    await sleep(1000);
  }
  log('result:', JSON.stringify(exitEv));
  log('info:', JSON.stringify((await ev(`window.pulse.refine.info()`)).data.cuda));
  ws.close();
})().catch((e) => { console.log('FATAL', e && e.message); process.exit(1); });
