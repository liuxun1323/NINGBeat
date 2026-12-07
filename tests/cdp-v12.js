// CDP: v1.2 打包版验证 —— ①每日推荐播放钮/卡片按钮不重叠 ②3D 歌词栈 ③封面粒子开关
//      ④谱面 v3（歌词覆盖率/拍序列）⑤Phigros 风格引擎（音块三类着色/判定线/打击音效）
const fs = require('fs');
const path = require('path');
const http = require('http');

const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');
const KW = process.env.KW || 'Ditto';
const DIFF = process.env.DIFF || 'hard';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  let targets = [];
  for (let i = 0; i < 60; i++) {
    try {
      targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url));
      if (targets.length) break;
    } catch (e) {}
    await sleep(250);
  }
  if (!targets.length) { console.log('no target'); process.exit(1); }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const send = (method, params) => new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
  });
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      const s = (d.exception && (d.exception.description || d.exception.value)) || d.text;
      errors.push(s); console.log('EXC', String(s).slice(0, 300));
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const s = JSON.stringify(msg.params.args.map((a) => a.value || a.description));
      errors.push(s); console.log('CONSOLE-ERR', s.slice(0, 300));
    }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r && r.result ? r.result.value : null;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) { fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); console.log('SHOT', name); }
  };

  await sleep(3600);
  console.log('splash hidden:', await ev("getComputedStyle(document.querySelector('#splash')).display === 'none'"));
  // 上次测试可能把"封面粒子=关"持久化了，这里显式打开
  await ev(`(() => { const b = document.querySelector('#set-coverfx button[data-v="on"]'); if (b) b.click(); return !!b })()`);
  await sleep(300);
  // ① 每日推荐播放钮
  await sleep(3000);
  console.log('daily items:', await ev("document.querySelectorAll('.d-item').length"), 'di-play:', await ev("document.querySelectorAll('.d-item .di-play').length"));
  console.log('daily sub:', await ev("(document.querySelector('.panel-daily .sub, .panel-daily h3 + *')||{}).textContent"));
  await shot('v12-01-home');

  // ① 搜索卡片按钮不重叠
  await ev(`(() => { const i = document.querySelector('#search-input'); i.value=${JSON.stringify(KW)}; i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); return 1 })()`);
  await sleep(8000);
  console.log('cards:', await ev("document.querySelectorAll('.rcard').length"));
  console.log('acts overlap check:', await ev(`(() => { const c = document.querySelector('.rcard'); if (!c) return 'no card'; const a = c.querySelector('.rc-go'), b = c.querySelector('.rc-play'); if (!a || !b) return 'missing btn'; const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); const ox = Math.max(0, Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left)); const oy = Math.max(0, Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)); return 'go=' + [ra.left, ra.top, ra.width, ra.height].map(Math.round) + ' play=' + [rb.left, rb.top, rb.width, rb.height].map(Math.round) + ' overlapArea=' + Math.round(ox * oy); })()`));
  await shot('v12-02-results');

  // 选曲 → 开始
  await ev(`(() => { const c = document.querySelector('.rcard'); c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
  for (let i = 0; i < 12; i++) { await sleep(1000); if (/show/.test(await ev("(document.querySelector('#ov-song')||{}).className || ''"))) break; }
  await ev(`(() => { const d = document.querySelector('#diff-picker .diff-card[data-diff="${DIFF}"]'); if (d) d.click(); return !!d })()`);
  for (let i = 0; i < 30; i++) { if (await ev("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()")) { console.log('audio ready after', i, 's'); break; } await sleep(1000); }
  console.log('lyric preview:', await ev("(document.querySelector('#sd-lyric')||{}).textContent"));
  await ev(`document.querySelector('#btn-start').click()`);
  for (let i = 0; i < 40; i++) { await sleep(1000); if (await ev('!!window.__pulseStage')) { console.log('stage ready after', i, 's'); break; } }
  await ev(`window.__pulseStage && (window.__pulseStage.auto = true)`);

  // ④ 谱面 v3
  console.log('chart:', await ev(`(() => { const s = window.__pulseStage; const c = s.chart; const n = c.notes; const kinds = { light: 0, accent: 0, hold: 0 }; n.forEach((x) => { if (x.type === 'hold') kinds.hold++; else if (x.a) kinds.accent++; else kinds.light++; }); return JSON.stringify({ version: c.version, bpm: c.bpm, notes: n.length, beats: c.beats.length, down: c.down, beatIv: c.beat, kinds, stats: c.stats }); })()`));
  console.log('sfx settings:', await ev("JSON.stringify({ style: window.__pulseStage.settings.sfxStyle, vol: window.__pulseStage.volSfx, audio: window.__pulseStage.audioCtx.state })"));

  // ⑤ 游戏画面（多个时间点）
  for (let i = 0; i < 80; i++) { await sleep(1000); const t = await ev('window.__pulseStage && window.__pulseStage.songTime'); if (t > 14) break; }
  console.log('t≈', await ev('window.__pulseStage.songTime.toFixed(1)'), 'visible notes:', await ev("(() => { const s = window.__pulseStage, st = s.songTime; return s.notes.filter((n) => !n.judged && n.t > st && n.t < st + s.approach).length })()"));
  console.log('lyric stack cur:', await ev("(() => { const e = document.querySelector('#lyric-stack .lyric-line.cur'); return e ? e.textContent : '(none)' })()"), 'stack lines:', await ev("document.querySelectorAll('#lyric-stack .lyric-line').length"));
  await shot('v12-03-game-a');
  for (let i = 0; i < 60; i++) { await sleep(1000); const t = await ev('window.__pulseStage && window.__pulseStage.songTime'); if (t > 40) break; }
  await shot('v12-03-game-b');
  for (let i = 0; i < 60; i++) { await sleep(1000); const t = await ev('window.__pulseStage && window.__pulseStage.songTime'); if (t > 70) break; }
  console.log('stats@70s:', await ev('JSON.stringify(window.__pulseStage.stats)'));
  console.log('lyric cur@70s:', await ev("(() => { const e = document.querySelector('#lyric-stack .lyric-line.cur'); return e ? e.textContent : '(none)' })()"));
  await shot('v12-03-game-c');

  // ③ 封面粒子开关（游戏中直接切换）
  await ev(`(() => { const b = document.querySelector('#set-coverfx button[data-v="off"]'); if (b) b.click(); return !!b })()`);
  await sleep(600);
  console.log('coverFx off →', await ev("JSON.stringify({ on: document.querySelector('#cover-fx').classList.contains('on'), state: window.__pulseStage.coverFx && window.__pulseStage.coverFx.state, setting: (JSON.parse(localStorage.getItem('pulse-settings')||'{}').coverFx) })"));
  await ev(`(() => { const b = document.querySelector('#set-coverfx button[data-v="on"]'); if (b) b.click(); return !!b })()`);
  await sleep(600);
  console.log('coverFx on →', await ev("JSON.stringify({ on: document.querySelector('#cover-fx').classList.contains('on'), state: window.__pulseStage.coverFx && window.__pulseStage.coverFx.state })"));

  // ③ 音效风格切换
  await ev(`(() => { const b = document.querySelector('#set-sfxstyle button[data-v="crisp"]'); if (b) b.click(); return !!b })()`);
  await sleep(300);
  console.log('sfx style →', await ev('window.__pulseStage.settings.sfxStyle'));

  // 设置页截图
  await ev(`document.querySelector('#btn-settings') && document.querySelector('#btn-settings').click()`);
  await sleep(900);
  console.log('settings rows:', await ev("document.querySelectorAll('#ov-settings .set-row').length"), 'coverfx seg:', await ev("!!document.querySelector('#set-coverfx')"), 'sfx seg:', await ev("!!document.querySelector('#set-sfxstyle')"));
  await shot('v12-04-settings');
  await ev(`document.querySelector('#ov-settings .close, #ov-settings .ov-close, #ov-settings .btn-close') && document.querySelector('#ov-settings .close, #ov-settings .ov-close, #ov-settings .btn-close').click()`);

  // 等到结算（最多 120s）
  let ended = false;
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    if (await ev("document.querySelector('#ov-result').classList.contains('show')")) { ended = true; console.log('result shown after', i + 1, 's'); break; }
  }
  if (ended) { await sleep(1500); console.log('result score:', await ev("document.querySelector('#rs-score').textContent")); await shot('v12-05-result'); }

  console.log('ERRORS:', errors.length, errors.slice(0, 5).join(' || '));
  ws.close();
  process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
