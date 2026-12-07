// CDP: NING Beat 打包版全流程验证（splash → 主页三模块 → 游戏 → 结算 → 设置）
const fs = require('fs');
const path = require('path');
const http = require('http');

const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');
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
  for (let i = 0; i < 40; i++) {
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
    if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 200));
    return r && r.result ? r.result.value : null;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) { fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); console.log('SHOT', name); }
  };

  // 1) splash
  console.log('splash visible:', await ev("!!document.querySelector('#splash') && getComputedStyle(document.querySelector('#splash')).display !== 'none'"));
  await shot('nb-00-splash');
  await sleep(3200);
  console.log('splash hidden:', await ev("getComputedStyle(document.querySelector('#splash')).display === 'none'"));
  console.log('title:', await ev('document.title'));

  // 2) 主页三模块
  console.log('home modules:', await ev("['.panel-daily','.panel-player','.panel-memo'].map(s=>!!document.querySelector(s)).join(',')"));
  await sleep(4000);
  console.log('daily rows:', await ev("document.querySelectorAll('.panel-daily .dy-row, .panel-daily li, .panel-daily .daily-item').length"));
  console.log('memo count:', await ev("document.querySelectorAll('.panel-memo .memo-item').length"));
  console.log('accent var:', await ev("getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim()"));
  await shot('nb-01-home');

  // 3) 搜索 + 选曲
  await ev(`(() => { const i = document.querySelector('#search-input'); i.value='Ditto'; i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); return 1 })()`);
  await sleep(8000);
  console.log('cards:', await ev("document.querySelectorAll('.rcard').length"));
  await shot('nb-02-results');
  await ev(`(() => { const c = document.querySelector('.rcard'); c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
  for (let i = 0; i < 12; i++) {
    await sleep(1000);
    if (/show/.test(await ev("(document.querySelector('#ov-song')||{}).className || ''"))) { console.log('sheet open after', i + 1, 's'); break; }
  }
  for (let i = 0; i < 25; i++) {
    if (await ev("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()")) { console.log('audio ready after', i, 's'); break; }
    await sleep(1000);
  }
  await ev(`document.querySelector('#btn-start').click()`);
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    if (await ev('!!window.__pulseStage')) break;
  }
  await ev(`window.__pulseStage && (window.__pulseStage.auto = true)`);
  await sleep(2500);
  console.log('coverFx:', await ev("!!(window.__pulseStage && window.__pulseStage.coverFx)"));
  console.log('coverFx parts:', await ev("(window.__pulseStage && window.__pulseStage.coverFx && window.__pulseStage.coverFx.parts.length) || 0"));
  console.log('coverFx state:', await ev("window.__pulseStage && window.__pulseStage.coverFx && window.__pulseStage.coverFx.state"));
  console.log('cover-fx .on:', await ev("document.querySelector('#cover-fx').classList.contains('on')"));
  console.log('stage-cover .on:', await ev("(document.querySelector('.stage-cover')||{}).className"));
  console.log('lyric lines:', await ev("['#lyric-p2','#lyric-prev','#lyric-cur','#lyric-next','#lyric-n2'].map(s=>document.querySelector(s)?document.querySelector(s).textContent.length:'x').join('|')"));
  await shot('nb-03-game-early');
  await sleep(8000);
  console.log('progress:', await ev("window.__pulseStage && window.__pulseStage.coverFx && window.__pulseStage.coverFx.progress.toFixed(3)"));
  console.log('stats:', await ev('JSON.stringify(window.__pulseStage && window.__pulseStage.stats)'));
  await shot('nb-04-game-mid');

  // 4) 主题色切换 → 引擎/粒子应跟随
  await ev(`(() => { const s = window.__pulseStage; return s.accent })()`).then((a) => console.log('stage accent before:', a));
  await ev(`(() => { const i = document.querySelector('#set-accent-custom'); if (i) { i.value = '#FF6EC7'; i.dispatchEvent(new Event('input', {bubbles:true})); } return 1 })()`);
  await sleep(600);
  console.log('stage accent after:', await ev('window.__pulseStage && window.__pulseStage.accent'));
  console.log('css accent after:', await ev("document.documentElement.style.getPropertyValue('--accent-rgb') || getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim()"));
  await shot('nb-05-game-accent');

  // 5) 等结算动画
  let ended = false;
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    const st = await ev("document.querySelector('#ov-result').classList.contains('show')");
    if (st) { ended = true; console.log('result shown after', i + 1, 's'); break; }
  }
  if (ended) {
    await sleep(350);
    await shot('nb-06-result-fly');
    await sleep(1200);
    console.log('sheet reveal:', await ev("document.querySelector('.result-sheet').classList.contains('reveal')"));
    console.log('score text:', await ev("document.querySelector('#rs-score').textContent"));
    await shot('nb-07-result');
  } else {
    console.log('result never shown (song may be longer than 90s)');
  }

  // 6) 设置页
  await ev(`document.querySelector('#btn-settings') && document.querySelector('#btn-settings').click()`);
  await sleep(800);
  console.log('settings items:', await ev("document.querySelectorAll('#ov-settings .set-row, #ov-settings .set-item, #ov-settings .srow').length"));
  console.log('win api:', await ev("!!(window.pulse && window.pulse.win && window.pulse.win.setFullscreen)"));
  await shot('nb-08-settings');

  console.log('ERRORS:', errors.length);
  ws.close();
  process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
