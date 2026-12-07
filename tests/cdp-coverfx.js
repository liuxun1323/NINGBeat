// CDP: 强制结束对局，验证 封面粒子汇聚 → 结算飞入 动画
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
  for (let i = 0; i < 40; i++) {
    try { targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url)); if (targets.length) break; } catch (e) {}
    await sleep(250);
  }
  if (!targets.length) { console.log('no target'); process.exit(1); }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const errors = [];
  const send = (m, p) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method: m, params: p || {} })); });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails || {}; const s = (d.exception && (d.exception.description || d.exception.value)) || d.text; errors.push(s); console.log('EXC', String(s).slice(0, 300)); }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 200)); return r && r.result ? r.result.value : null; };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) { fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); console.log('SHOT', name); } };

  await sleep(4000);
  // 搜索 → 选曲 → 开局
  await ev(`(() => { const i = document.querySelector('#search-input'); i.value='Ditto'; i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); return 1 })()`);
  await sleep(8000);
  await ev(`(() => { const c = document.querySelector('.rcard'); c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
  for (let i = 0; i < 12; i++) { await sleep(1000); if (/show/.test(await ev("(document.querySelector('#ov-song')||{}).className || ''"))) break; }
  for (let i = 0; i < 25; i++) { if (await ev("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()")) break; await sleep(1000); }
  await ev(`document.querySelector('#btn-start').click()`);
  for (let i = 0; i < 20; i++) { await sleep(1000); if (await ev('!!window.__pulseStage')) break; }
  await ev(`window.__pulseStage && (window.__pulseStage.auto = true)`);
  await sleep(6000);
  console.log('coverFx parts:', await ev("(window.__pulseStage && window.__pulseStage.coverFx && window.__pulseStage.coverFx.parts.length) || 0"));
  console.log('coverFx state:', await ev("window.__pulseStage && window.__pulseStage.coverFx && window.__pulseStage.coverFx.state"));
  console.log('progress:', await ev("window.__pulseStage && window.__pulseStage.coverFx && window.__pulseStage.coverFx.progress.toFixed(3)"));
  await shot('nbfx-01-mid');
  // 快进：暂停 Stage（避免 tick 覆盖 progress），依次看 35% / 70% / 100% 的汇聚形态
  await ev(`(() => { window.__pulseStage.pause(); return 1 })()`);
  await sleep(300);
  for (const pr of [0.35, 0.7, 1.0]) {
    await ev(`(() => { const s = window.__pulseStage; s.coverFx.progress = ${pr}; return 1 })()`);
    await sleep(400);
    await shot('nbfx-02-gather' + Math.round(pr * 100));
  }
  await ev(`(() => { document.querySelector('#ov-pause').classList.remove('show'); window.__pulseStage.resume(); return 1 })()`);
  // 强制结束 → handoff → 结算飞入
  await ev(`(() => { const s = window.__pulseStage; s.finish(false); return s.state })()`);
  await sleep(900);
  console.log('result shown:', await ev("document.querySelector('#ov-result').classList.contains('show')"));
  console.log('cover-fly present:', await ev("!!document.querySelector('.cover-fly')"));
  console.log('sheet reveal:', await ev("document.querySelector('.result-sheet').classList.contains('reveal')"));
  console.log('stage-cover handoff:', await ev("document.querySelector('.stage-cover').classList.contains('handoff')"));
  await shot('nbfx-03-fly');
  await sleep(1100);
  console.log('cover-fly removed:', await ev("!document.querySelector('.cover-fly')"));
  console.log('score text:', await ev("document.querySelector('#rs-score').textContent"));
  console.log('rs-cover opacity:', await ev("getComputedStyle(document.querySelector('#rs-cover')).opacity"));
  await shot('nbfx-04-result');
  // 退出回主页
  await ev(`(() => { const b = document.querySelector('#btn-quit, #rs-quit, #btn-back-home'); if (b) b.click(); return !!b })()`);
  await sleep(800);
  console.log('home after quit:', await ev("document.querySelector('#view-home, .home-grid') && getComputedStyle(document.querySelector('.home-grid')).display"));
  console.log('ERRORS:', errors.length);
  ws.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
