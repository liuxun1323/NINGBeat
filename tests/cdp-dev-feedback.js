// CDP: 验证 ① 音块滑落时间 ② 命中反馈（触发线闪光 / 画面震动 / 歌词栈与封面 hitfx 动画）③ 开始打歌时主页播放器自动暂停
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
  for (let i = 0; i < 60; i++) { try { targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url)); if (targets.length) break; } catch (e) {} await sleep(500); }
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
  await sleep(3500);

  // ③ 主页播放器：先让每日推荐播起来
  await ev(`(() => { const b = document.querySelector('.d-item .di-play'); if (b) b.click(); return !!b })()`);
  let playing = false;
  for (let i = 0; i < 20; i++) { await sleep(1000); const s = await ev(`document.querySelector('#mp-src').textContent`); if (/PLAYING/.test(s)) { playing = true; break; } }
  log('home player state before game:', await ev(`document.querySelector('#mp-src').textContent`), '| playing class:', await ev(`document.querySelector('.panel-player').classList.contains('playing')`));

  // 打开歌 → 开始
  await ev(`(() => { const i = document.querySelector('#search-input'); i.value='Ditto'; i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); return 1 })()`);
  await sleep(2500);
  await ev(`(() => { const c = document.querySelector('.rcard'); if (c) c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
  for (let i = 0; i < 20; i++) { await sleep(500); if (await ev("/show/.test((document.querySelector('#ov-song')||{}).className || '')")) break; }
  for (let i = 0; i < 40; i++) { if (await ev("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()")) break; await sleep(500); }
  await ev(`window.__pulseStage = null; document.querySelector('#btn-start').click()`);
  for (let i = 0; i < 60; i++) { await sleep(1000); if (await ev('!!window.__pulseStage')) break; }
  log('stage ready; home player state after start:', await ev(`document.querySelector('#mp-src').textContent`), '| playing class:', await ev(`document.querySelector('.panel-player').classList.contains('playing')`));
  // ① 滑落时间
  log('approach:', await ev('window.__pulseStage.approach'), 's (speed', await ev('window.__pulseStage.settings.speed'), ')');
  // ② 自动打 → 采样触发线闪光 / 震动 / 歌词栈 hitfx
  await ev(`window.__pulseStage.auto = true`);
  let maxFlash = 0, maxShake = 0, hitfxLyric = 0, hitfxCover = 0, samples = 0;
  let shotTaken = false;
  for (let i = 0; i < 400; i++) {
    await sleep(50);
    const s = await ev(`(() => { const st = window.__pulseStage; if (!st) return null; return JSON.stringify({ f: st.lineFlash || 0, s: st.shake || 0, hl: document.querySelector('#lyric-stage').getAnimations().filter(a => a.id === 'hitfx').length, hc: (document.querySelector('.stage-cover') || { getAnimations: () => [] }).getAnimations().filter(a => a.id === 'hitfx').length, t: st.songTime || 0, playing: st.state }) })()`);
    if (!s) continue;
    const o = JSON.parse(s); samples++;
    if (o.f > maxFlash) maxFlash = o.f;
    if (o.s > maxShake) maxShake = o.s;
    if (o.hl) hitfxLyric++;
    if (o.hc) hitfxCover++;
    if (!shotTaken && o.f > 0.3) { await shot('feedback-01-lineflash'); shotTaken = true; }
    if (o.t > 60) break;
  }
  log(`samples=${samples} maxLineFlash=${maxFlash.toFixed(2)} maxShake=${maxShake.toFixed(2)} lyricHitfxFrames=${hitfxLyric} coverHitfxFrames=${hitfxCover}`);
  log('stats:', await ev(`JSON.stringify(window.__pulseStage.stats)`));
  await shot('feedback-02-game');
  console.log('ERRORS:', errors.length, errors.slice(0, 6).join(' || '));
  ws.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
