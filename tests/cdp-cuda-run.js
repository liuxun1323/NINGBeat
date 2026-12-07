// 应用内 CUDA 分轨实测：造 40s 音频 → window.pulse.refine.start(gpu) → 等 done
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
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 300)); return r && r.result ? r.result.value : null; };
  const t0 = Date.now(); const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

  const info0 = await ev(`window.pulse.refine.info()`);
  log('cuda:', JSON.stringify(info0 && info0.data && info0.data.cuda));

  log('build:', await ev(`(()=>{window.__cudaDone=null;window.__cudaEv=[];
    const sr=44100, N=40*sr, L=new Float32Array(N), R=new Float32Array(N);
    for(let i=0;i<N;i++){const t=i/sr;const b=Math.sin(2*Math.PI*110*t)*0.2;L[i]=b;R[i]=b;}
    for(let k=0;k<80;k++){const s=Math.round(k*0.5*sr);for(let j=0;j<400;j++){const e=Math.exp(-j/80); if(s+j<N){L[s+j]+=e*0.9;R[s+j]+=e*0.9;}}}
    window.__cudaL=L; window.__cudaR=R;
    window.pulse.refine.onEvent((m)=>{ if(!m||!m.job||m.job.indexOf('cdp-cuda')<0) return; window.__cudaEv.push(m.type);
      if(m.type==='done') window.__cudaDone={ok:true,ms:m.ms}; if(m.type==='error') window.__cudaDone={ok:false,error:m.error}; if(m.type==='fallback') window.__cudaDone={ok:false,fb:m.message}; });
    return 1})()`));

  const t1 = Date.now();
  log('start:', JSON.stringify(await ev(`window.pulse.refine.start({job:'cdp-cuda|40', L:window.__cudaL, R:window.__cudaR, sr:44100, gpu:true})`)));
  let done = null;
  for (let i = 0; i < 170; i++) {
    done = await ev(`window.__cudaDone`);
    if (done) break;
    await sleep(1000);
    if (i % 10 === 5) log('ev:', JSON.stringify(await ev(`window.__cudaEv`)));
  }
  log('done in', ((Date.now() - t1) / 1000).toFixed(1) + 's', JSON.stringify(done));
  log('info:', JSON.stringify((await ev(`window.pulse.refine.info()`)).data.cuda));
  ws.close();
})().catch((e) => { console.log('FATAL', e && e.message); process.exit(1); });
