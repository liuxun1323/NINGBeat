// CDP：命中反馈扫光/光圈截图 + 无歌词时歌词板隐藏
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
  for (let i = 0; i < 30; i++) {
    try { targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url)); if (targets.length) break; } catch (e) {}
    await sleep(500);
  }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  const send = (method, params) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params: params || {} })); });
  ws.addEventListener('message', (ev) => { const msg = JSON.parse(String(ev.data)); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); } });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable'); await send('Page.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) return { __err: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text }; return r && r.result ? r.result.value : null; };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); };
  await send('Page.reload', { ignoreCache: true });
  await sleep(4200);
  await ev(`document.querySelector('#btn-import-chart').click()`);
  await sleep(400);
  await ev(`(()=>{document.querySelector('#chart-q').value='Whiplash';document.querySelector('#btn-chart-search').click()})()`);
  await sleep(4500);
  await ev(`document.querySelector('#chart-list .citem').click()`);
  await sleep(10000);
  console.log('stage', await ev(`!!window.__pulseStage`), await ev(`window.__pulseStage && window.__pulseStage.chart.notes.length`));
  await ev(`(()=>{const st=window.__pulseStage;if(!st)return 0;st.burst(1,'accent');st.burst(2,'hold');return 1})()`);
  await sleep(80);
  await shot('v13-hit-fx');
  await sleep(800);
  await shot('v13-game-no-lyrics');
  console.log('lyEmptyOpacity', await ev(`getComputedStyle(document.querySelector('#lyric-stage')).opacity`));
  console.log('reflect', await ev(`getComputedStyle(document.querySelector('.sc-reflect')).display`));
  ws.close();
})();
