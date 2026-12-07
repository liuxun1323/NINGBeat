// CDP: 自定义背景（视频 / 图片）+ 选曲页 AI 徽章 + 打击音效离线渲染
const fs = require('fs');
const path = require('path');
const http = require('http');
const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');
const KW = process.env.KW || 'Ditto';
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
  const vidState = () => ev("(() => { const v = document.querySelector('#fx-custom video'); return v ? ('readyState=' + v.readyState + ' paused=' + v.paused + ' t=' + v.currentTime.toFixed(2) + ' ' + v.videoWidth + 'x' + v.videoHeight + ' err=' + (v.error && v.error.code) + ' dur=' + (isFinite(v.duration) ? v.duration.toFixed(1) : '?')) : 'none' })()");
  log('bg mode:', await ev("document.body.dataset.bg"), '| video:', await vidState());
  await sleep(2500);
  log('video after 2.5s:', await vidState());
  await shot('dev-10-bg-video');
  // 图片
  const bgDir = await ev("window.pulse.appInfo().then(r => r.data.userData)");
  await ev(`(async () => { const cur = (await window.pulse.settings.get()).data; await window.pulse.settings.set(Object.assign({}, cur, { customBg: { path: ${JSON.stringify(bgDir + '\\bg\\test_bg.png')}, name: 'test_bg.png', type: 'image' } })); location.reload(); return 1 })()`);
  await sleep(6500);
  log('image bg:', await ev("(() => { const i = document.querySelector('#fx-custom img'); return i ? ('complete=' + i.complete + ' ' + i.naturalWidth + 'x' + i.naturalHeight) : 'none' })()"));
  await shot('dev-11-bg-image');
  // 选曲页徽章
  await ev(`(() => { const i = document.querySelector('#search-input'); i.value=${JSON.stringify(KW)}; i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); return 1 })()`);
  await sleep(7000);
  await ev(`(() => { const c = document.querySelector('.rcard'); c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
  for (let i = 0; i < 12; i++) { await sleep(1000); if (/show/.test(await ev("(document.querySelector('#ov-song')||{}).className || ''"))) break; }
  await ev(`(() => { const d = document.querySelector('#diff-picker .diff-card[data-diff="hard"]'); if (d) d.click(); return !!d })()`);
  for (let i = 0; i < 30; i++) { if (await ev("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()")) break; await sleep(1000); }
  await sleep(800);
  log('ai badge:', await ev("document.querySelector('#sdf-ai').textContent + ' | ' + document.querySelector('#sdf-ai-desc').textContent"));
  await shot('dev-12-song-ai-badge');
  await ev(`document.querySelector('#btn-start').click()`);
  for (let i = 0; i < 40; i++) { await sleep(1000); if (await ev('!!window.__pulseStage')) break; }
  log('stage chart:', await ev("(() => { const c = window.__pulseStage.chart; return JSON.stringify({ notes: c.notes.length, refined: !!c.refined, stems: c.stems }) })()"));
  log('ai chip hidden:', await ev("(()=>{const c=document.querySelector('#ai-chip');return c && c.style.display})()"));
  // 打击音效离线渲染
  const sfxRes = await ev(`(async () => {
    const st = window.__pulseStage;
    const render = async (style) => {
      const ac = new OfflineAudioContext(1, 44100, 44100);
      const saved = st.audioCtx, savedStyle = st.settings.sfxStyle;
      st.audioCtx = ac; st.settings.sfxStyle = style; st._noise = null; st._noiseLong = null; st._sfxBus = null;
      const res = {};
      for (const k of ['light', 'accent', 'holdStart', 'holdEnd', 'empty']) {
        st._noise = null; st._noiseLong = null; st._sfxBus = null;
        const ac2 = new OfflineAudioContext(1, 44100, 44100); st.audioCtx = ac2;
        st.sfx(k, 1);
        const buf = await ac2.startRendering(); const d = buf.getChannelData(0);
        let peak = 0, sum = 0, last = 0; for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; sum += a * a; if (a > 1e-4) last = i; }
        res[k] = { peakDb: +(20 * Math.log10(peak || 1e-9)).toFixed(1), ms: Math.round(last / 44.1), rms: +Math.sqrt(sum / d.length).toFixed(4) };
      }
      st.audioCtx = saved; st.settings.sfxStyle = savedStyle; st._noise = null; st._noiseLong = null; st._sfxBus = null;
      return res;
    };
    return JSON.stringify({ minimal: await render('minimal'), crisp: await render('crisp'), volSfx: st.volSfx, style: st.settings.sfxStyle });
  })()`);
  log('sfx render:', sfxRes);
  // 4 键同击（和弦）峰值检查
  const chord = await ev(`(async () => {
    const st = window.__pulseStage;
    const ac2 = new OfflineAudioContext(1, 44100, 44100);
    const saved = st.audioCtx; st.audioCtx = ac2; st._noise = null; st._noiseLong = null; st._sfxBus = null;
    for (let i = 0; i < 4; i++) st.sfx(i % 2 ? 'accent' : 'light', 1);
    const buf = await ac2.startRendering(); const d = buf.getChannelData(0);
    let peak = 0; for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
    st.audioCtx = saved; st._noise = null; st._noiseLong = null; st._sfxBus = null;
    return JSON.stringify({ chordPeakDb: +(20 * Math.log10(peak || 1e-9)).toFixed(1) });
  })()`);
  log('chord:', chord);
  await ev(`window.__pulseStage.auto = true`);
  await sleep(6000);
  await shot('dev-13-game-image-bg');
  console.log('ERRORS:', errors.length, errors.slice(0, 6).join(' || '));
  ws.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
