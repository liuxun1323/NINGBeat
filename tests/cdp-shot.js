// CDP: 截取已打包运行的 PULSE 窗口
const fs = require('fs');
const path = require('path');
const http = require('http');

const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');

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
  for (let i = 0; i < 30; i++) {
    try {
      targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url));
      if (targets.length) break;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 500));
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
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      console.log('EXC', (d.exception && (d.exception.description || d.exception.value)) || d.text);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      console.log('CONSOLE-ERR', JSON.stringify(msg.params.args.map((a) => a.value || a.description)).slice(0, 400));
    }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    return r && r.result ? r.result.value : null;
  };
  console.log('url:', await evalJs('location.href'));
  console.log('pulse api:', await evalJs('typeof window.pulse'));
  console.log('songs rendered:', await evalJs("document.querySelectorAll('.rcard').length"));
  console.log('title:', await evalJs("document.querySelector('#np-title') ? 'ok' : 'missing'"));
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) { fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); console.log('SHOT', name); }
  };
  await shot('pack-01-home');
  // 鎼滅储
  await evalJs(`(() => { const i = document.querySelector('#search-input'); i.value='Ditto'; i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); return 1 })()`);
  await new Promise((r) => setTimeout(r, 8000));
  console.log('cards:', await evalJs("document.querySelectorAll('.rcard').length"));
  await shot('pack-02-results');
  // open first song
  await evalJs(`(() => { const c = document.querySelector('.rcard'); c.dispatchEvent(new MouseEvent('click', {bubbles:true})); return !!c })()`);
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const st = await evalJs("(document.querySelector('#ov-song')||{}).className || 'none'");
    if (/show/.test(st)) { console.log('sheet open after', i + 1, 's'); break; }
    if (i === 11) console.log('sheet state:', st);
  }
  await shot('pack-03-sheet');
  // start + AUTO
  for (let i = 0; i < 25; i++) {
    const en = await evalJs("(()=>{const b=document.querySelector('#btn-start');return b && !b.disabled})()");
    if (en) { console.log('audio ready after', i, 's'); break; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  await evalJs(`document.querySelector('#btn-start').click()`);
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await evalJs('!!window.__pulseStage')) { console.log('stage ready after', i + 1, 's'); break; }
    if (i === 19) console.log('stage never ready');
  }
  await new Promise((r) => setTimeout(r, 4000));
  console.log('stage ready:', await evalJs("!!window.__pulseStage"));
  console.log('stage state:', await evalJs("window.__pulseStage && window.__pulseStage.state"));
  await evalJs(`window.__pulseStage && (window.__pulseStage.auto = true)`);
  await new Promise((r) => setTimeout(r, 5000));
  await shot('pack-04-game');
  // 键盘输入测试
  const keys = [['d', 68], ['f', 70], ['j', 74], ['k', 75]];
  for (let i = 0; i < 40; i++) {
    const [k, code] = keys[i % 4];
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
    await new Promise((r) => setTimeout(r, 70));
  }
  console.log('stats:', await evalJs('JSON.stringify(window.__pulseStage && window.__pulseStage.stats)'));
  // 设置页
  await evalJs(`document.querySelector('#btn-settings') && document.querySelector('#btn-settings').click()`);
  await new Promise((r) => setTimeout(r, 800));
  await shot('pack-05-settings');
  ws.close();
  process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
