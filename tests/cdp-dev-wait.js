// CDP: 验证 AI 精修「进谱前等待」流程：
//  1) 首次进谱：等待层显示分轨进度 + 跳过按钮 → 分轨完成 → 分析 → 进谱（chart.refined=true），磁盘有 stems 缓存
//  2) 再进谱（AI 缓存命中）：秒进；换难度（stems 缓存命中）：不重跑分轨
//  3) 跳过：等待层点「跳过」→ 回退 v3 即时谱面进谱（chart.refined=false）
const fs = require('fs');
const path = require('path');
const http = require('http');
const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');
const KW = process.env.KW || 'Ditto';
const MODE = process.env.MODE || 'full'; // full | skip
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
  const anState = () => ev(`(() => { const q = (s) => { const e = document.querySelector(s); return e ? e.textContent : '' }; const sk = document.querySelector('#btn-an-skip'); return JSON.stringify({ ov: /show/.test(document.querySelector('#ov-analyze').className), fill: document.querySelector('#an-fill').style.width, step: q('#an-step'), meta: q('#an-meta'), skip: !!sk && sk.style.display !== 'none' }) })()`);

  await sleep(3500);
  const settings = await ev('window.pulse.settings.get().then(r => JSON.stringify({ aiRefine: r.data.aiRefine, aiGpu: r.data.aiGpu, coverFx: r.data.coverFx, mig12: r.data.mig12 }))');
  log('settings:', settings);

  const openSong = async (diff) => {
    await ev(`(() => { const i = document.querySelector('#search-input'); i.value=${JSON.stringify(KW)}; i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); return 1 })()`);
    await sleep(2500);
    await ev(`(() => { const c = document.querySelector('.rcard'); if (c) c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
    for (let i = 0; i < 20; i++) { await sleep(500); if (await ev("/show/.test((document.querySelector('#ov-song')||{}).className || '')")) break; }
    await ev(`(() => { const d = document.querySelector('#diff-picker .diff-card[data-diff="${diff}"]'); if (d) d.click(); return !!d })()`);
    for (let i = 0; i < 40; i++) { if (await ev("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()")) break; await sleep(500); }
    await sleep(800);
    return await ev(`JSON.stringify({ badge: document.querySelector('#sdf-ai').textContent, desc: document.querySelector('#sdf-ai-desc').textContent })`);
  };
  const startAndWait = async (label, maxSec) => {
    const ts = Date.now();
    await ev(`document.querySelector('#btn-start').click()`);
    await ev(`window.__pulseStage = null`);
    let shotTaken = false, lastLog = -1;
    for (let i = 0; i < maxSec; i++) {
      await sleep(1000);
      if (await ev('!!window.__pulseStage')) break;
      if (i % 8 === 0 || i === 1) {
        const s = await anState();
        if (i !== lastLog) { log(label, 'wait', i + 1 + 's', s); lastLog = i; }
        if (!shotTaken && /"skip":true/.test(s)) { await shot('wait-01-progress'); shotTaken = true; }
      }
    }
    const cost = ((Date.now() - ts) / 1000).toFixed(1);
    const chart = await ev(`(() => { const c = window.__pulseStage && window.__pulseStage.chart; return c ? JSON.stringify({ notes: c.notes.length, holds: c.notes.filter(n => n.len > 0).length, refined: !!c.refined, bpm: c.bpm, stems: !!c.stems }) : null })()`);
    const finalStep = await ev(`document.querySelector('#an-step').textContent`);
    log(label, 'STAGE READY in', cost, 's; chart:', chart, '; final step:', finalStep, '; overlay:', await ev(`/show/.test(document.querySelector('#ov-analyze').className)`));
    await sleep(1200);
    await shot('wait-02-stage-' + label.replace(/\//g, '-'));
    return { cost, chart };
  };
  const quit = async () => { await ev(`document.querySelector('#btn-quit').click()`); await ev(`window.__pulseStage = null`); await sleep(1500); };

  if (MODE === 'full') {
    log('badge (first):', await openSong('hard'));
    await shot('wait-00-badge-first');
    const r1 = await startAndWait('first/hard', 240);
    const chartDir = await ev('window.pulse.appInfo().then(r => r.data.userData)');
    const files = fs.readdirSync(path.join(chartDir, 'charts')).filter((f) => /2676664123/.test(f));
    log('chart files:', files.join(' | '));
    const stemsFile = files.find((f) => /^stems_/.test(f));
    if (stemsFile) log('stems size:', fs.statSync(path.join(chartDir, 'charts', stemsFile)).size, 'bytes');
    await quit();
    // 第二次：同难度 → AI 缓存命中，秒进
    log('badge (cached):', await openSong('hard'));
    await shot('wait-03-badge-cached');
    await startAndWait('cached/hard', 40);
    await quit();
    // 换难度：stems 缓存命中，不重跑分轨
    log('badge (normal):', await openSong('normal'));
    const r3 = await startAndWait('stems-cached/normal', 60);
    await quit();
    // 跳过：easy 难度，等待层点跳过
    log('badge (easy):', await openSong('easy'));
    const ts = Date.now();
    await ev(`document.querySelector('#btn-start').click()`);
    await ev(`window.__pulseStage = null`);
    let skipped = false;
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      const s = await anState();
      if (/"skip":true/.test(s)) { log('skip button visible at', ((Date.now() - ts) / 1000).toFixed(1), 's', s); await shot('wait-04-skip-visible'); await ev(`document.querySelector('#btn-an-skip').click()`); skipped = true; break; }
      if (await ev('!!window.__pulseStage')) break;
    }
    for (let i = 0; i < 30; i++) { await sleep(500); if (await ev('!!window.__pulseStage')) break; }
    const chart = await ev(`(() => { const c = window.__pulseStage && window.__pulseStage.chart; return c ? JSON.stringify({ notes: c.notes.length, refined: !!c.refined, bpm: c.bpm }) : null })()`);
    log('skip test: skipped=' + skipped, 'stage after', ((Date.now() - ts) / 1000).toFixed(1), 's; chart:', chart, '; an-step:', await ev(`document.querySelector('#an-step').textContent`));
    log('refine info after skip:', JSON.stringify(await ev('window.pulse.refine.info()')));
    await sleep(3000);
    log('refine info 3s later:', JSON.stringify(await ev('window.pulse.refine.info()')));
  } else if (MODE === 'fresh') {
    log('badge (fresh):', await openSong('hard'));
    const r1 = await startAndWait('fresh-hard', 240);
    log('ai hint:', await ev(`document.querySelector('#ai-hint').textContent`));
    log('settings gpuFallback:', await ev('window.pulse.settings.get().then(r => JSON.stringify({ aiGpu: r.data.aiGpu, gpuFallback: r.data.gpuFallback }))'));
  } else {
    log('badge:', await openSong(process.env.DIFF || 'easy'));
    const ts = Date.now();
    await ev(`document.querySelector('#btn-start').click()`);
    await ev(`window.__pulseStage = null`);
    let skipped = false;
    for (let i = 0; i < 30; i++) { await sleep(500); const s = await anState(); if (/"skip":true/.test(s)) { log('skip visible', s); await ev(`document.querySelector('#btn-an-skip').click()`); skipped = true; break; } if (await ev('!!window.__pulseStage')) break; }
    for (let i = 0; i < 30; i++) { await sleep(500); if (await ev('!!window.__pulseStage')) break; }
    log('skip test: skipped=' + skipped, 'after', ((Date.now() - ts) / 1000).toFixed(1), 's; chart:', await ev(`(() => { const c = window.__pulseStage && window.__pulseStage.chart; return c ? JSON.stringify({ notes: c.notes.length, refined: !!c.refined }) : null })()`), '; an-step:', await ev(`document.querySelector('#an-step').textContent`));
  }
  console.log('ERRORS:', errors.length, errors.slice(0, 6).join(' || '));
  ws.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
