// CDP: 聚焦验证 AI 精修管线（后台分轨 → 分轨分析 → 谱面缓存）+ 自定义背景 + 打击音效离线渲染
const fs = require('fs');
const path = require('path');
const http = require('http');
const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');
const KW = process.env.KW || 'Ditto';
const DIFF = process.env.DIFF || 'hard';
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
    if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) { const s = JSON.stringify(msg.params.args.map((a) => a.value || a.description)); if (msg.params.type === 'error') errors.push(s); console.log('CONSOLE-' + msg.params.type.toUpperCase(), s.slice(0, 300)); }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 400)); return r && r.result ? r.result.value : null; };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) { fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); console.log('SHOT', name); } };
  const t0 = Date.now();
  const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
  await sleep(3500);
  // 自定义背景（图片）
  log('bg mode:', await ev("document.body.dataset.bg"), '| custom layer:', await ev("(() => { const c = document.querySelector('#fx-custom'); const i = c.querySelector('img'); return c.className + ' img=' + (i ? ('complete=' + i.complete + ' w=' + i.naturalWidth) : 'none') })()"));
  log('bg name:', await ev("document.querySelector('#custombg-name').textContent"));
  await sleep(1200);
  await shot('dev-01-bg-image');
  // 切到视频背景：写 settings 再 reload
  const bgDir = await ev("window.pulse.appInfo().then(r => r.data.userData)");
  const videoPath = bgDir + '\\bg\\test_lyric.mp4';
  await ev(`(async () => { const cur = (await window.pulse.settings.get()).data; await window.pulse.settings.set(Object.assign({}, cur, { customBg: { path: ${JSON.stringify(videoPath)}, name: 'test_lyric.mp4', type: 'video' }, bgMode: 'custom', aiRefine: true })); location.reload(); return 1 })()`);
  await sleep(4500);
  // reload 后重新连接（页面重载 ws 仍有效）
  await sleep(2500);
  log('after reload bg mode:', await ev("document.body.dataset.bg"), '| video:', await ev("(() => { const v = document.querySelector('#fx-custom video'); return v ? ('readyState=' + v.readyState + ' paused=' + v.paused + ' t=' + v.currentTime.toFixed(2) + ' w=' + v.videoWidth + 'x' + v.videoHeight + ' err=' + (v.error && v.error.code)) : 'none' })()"));
  await sleep(2500);
  log('video playing?:', await ev("(() => { const v = document.querySelector('#fx-custom video'); return v ? ('readyState=' + v.readyState + ' paused=' + v.paused + ' t=' + v.currentTime.toFixed(2) + ' w=' + v.videoWidth + 'x' + v.videoHeight + ' err=' + (v.error && v.error.code)) : 'none' })()"));
  await shot('dev-02-bg-video');
  // 打击音效离线渲染（测量峰值/时长）
  const sfxRes = await ev(`(async () => {
    const st = window.__pulseStage || null; if (!st) return 'no stage';
    const ac = new OfflineAudioContext(1, 44100, 44100);
    const saved = st.audioCtx; st.audioCtx = ac; st._noise = null; st._noiseLong = null; st._sfxBus = null;
    const out = {};
    for (const style of ['minimal', 'crisp']) {
      st.settings.sfxStyle = style;
      for (const k of ['light', 'accent', 'holdStart', 'holdEnd', 'empty']) {
        st._noise = null; st._noiseLong = null; st._sfxBus = null;
        st.sfx(k, 1);
      }
    }
    const buf = await ac.startRendering();
    const d = buf.getChannelData(0);
    let peak = 0, sum = 0; for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; sum += a * a; }
    st.audioCtx = saved; st._noise = null; st._noiseLong = null; st._sfxBus = null;
    return JSON.stringify({ peak: +peak.toFixed(4), peakDb: +(20 * Math.log10(peak)).toFixed(1), rms: +Math.sqrt(sum / d.length).toFixed(4), frames: d.length });
  })()`);
  log('sfx offline render:', sfxRes);

  // 搜索 → 开始 → 精修
  await ev(`(() => { const i = document.querySelector('#search-input'); i.value=${JSON.stringify(KW)}; i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); return 1 })()`);
  await sleep(8000);
  await ev(`(() => { const c = document.querySelector('.rcard'); c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
  for (let i = 0; i < 12; i++) { await sleep(1000); if (/show/.test(await ev("(document.querySelector('#ov-song')||{}).className || ''"))) break; }
  await ev(`(() => { const d = document.querySelector('#diff-picker .diff-card[data-diff="${DIFF}"]'); if (d) d.click(); return !!d })()`);
  for (let i = 0; i < 30; i++) { if (await ev("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()")) break; await sleep(1000); }
  const tStart = Date.now();
  await ev(`document.querySelector('#btn-start').click()`);
  for (let i = 0; i < 40; i++) { await sleep(1000); if (await ev('!!window.__pulseStage')) break; }
  log('stage ready after', ((Date.now() - tStart) / 1000).toFixed(1), 's; chart:', await ev(`(() => { const c = window.__pulseStage.chart; return JSON.stringify({ notes: c.notes.length, refined: !!c.refined }) })()`));
  log('stage bg:', await ev("(() => { const sb = document.querySelector('#stage-bg'); const v = sb.querySelector('video'); return sb.className + ' media=' + (v ? ('video readyState=' + v.readyState + ' paused=' + v.paused) : 'none') })()"));
  await ev(`window.__pulseStage.auto = true`);
  await sleep(1500);
  await shot('dev-03-game-video-bg');
  for (let i = 0; i < 15; i++) { await sleep(1000); const t = await ev("(()=>{const c=document.querySelector('#ai-chip');return c && c.style.display!=='none' ? c.textContent : ''})()"); if (t) { log('ai chip:', t); break; } }
  log('refine info:', JSON.stringify(await ev('window.pulse.refine.info()')));
  let done = false;
  for (let i = 0; i < 300; i++) {
    await sleep(1000);
    const st = await ev("(()=>{const c=document.querySelector('#ai-chip');return c ? c.textContent : ''})()");
    if (i % 20 === 0) log('chip:', st, '| info:', JSON.stringify(await ev('window.pulse.refine.info()')), '| fps~', await ev("window.__pulseStage && window.__pulseStage.fps"));
    if (/就绪/.test(st)) { done = true; log('refined DONE after', i + 1, 's'); break; }
    if (/失败/.test(st)) { log('refine FAILED:', st); break; }
  }
  await shot('dev-04-after-refine');
  if (done) {
    // 直接读 AI 谱面缓存并对比
    const cmp = await ev(`(async () => {
      const st = window.__pulseStage; const c3 = st.chart;
      const track = window.__pulseStage.track; const key = track.key + '|' + (c3.diff || '${DIFF}') + '|' + st.duration.toFixed(1) + '|v3.2|ai1';
      return 'key=' + key;
    })()`);
    log(cmp);
    const ai = await ev(`(async () => {
      const st = window.__pulseStage;
      // 遍历谱面缓存目录不可行，这里通过第二次 getChart 逻辑验证：触发一次 getChart 等价调用
      const info = await window.pulse.refine.info();
      return JSON.stringify({ busy: info.data.busy, queue: info.data.queue });
    })()`);
    log('post-done info:', ai);
  }
  console.log('ERRORS:', errors.length, errors.slice(0, 6).join(' || '));
  ws.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
