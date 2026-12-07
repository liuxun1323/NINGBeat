'use strict';
/* 公告面板截图：开发模式启动 → 点头像旁的小喇叭 → 截图 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9344;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function evalOn(url, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url); const id = 1;
    const t = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('timeout')); }, 30000);
    ws.onopen = () => ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (m.id !== id) return;
      clearTimeout(t); ws.close();
      if (m.result && m.result.exceptionDetails) return reject(new Error('js error'));
      resolve(m.result && m.result.result && m.result.result.value);
    };
    ws.onerror = () => { clearTimeout(t); reject(new Error('ws error')); };
  });
}
function shot(name) {
  try { return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Out', path.join(__dirname, 'shots', name)], { encoding: 'utf8' }).trim(); }
  catch (e) { return 'shot fail ' + e.message; }
}

(async () => {
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  const log = fs.openSync(path.join(__dirname, 'notice-test.log'), 'w');
  const proc = spawn(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', `--remote-debugging-port=${PORT}`], { cwd: ROOT, stdio: ['ignore', log, log] });
  const out = {};
  try {
    let page = null;
    for (let i = 0; i < 100 && !page; i++) {
      try { const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()); page = list.find((t) => t.type === 'page' && /game\/index\.html/.test(t.url)); } catch (_) {}
      if (!page) await sleep(400);
    }
    if (!page) throw new Error('no page');
    const ws = page.webSocketDebuggerUrl;
    await sleep(2500);
    out.home = shot('notice-home.png');
    out.open = await evalOn(ws, "(()=>{const b=document.querySelector('#btn-notice');if(!b)return 'no-btn';b.click();return document.querySelector('#ov-notice').classList.contains('show')?'shown':'closed'})()");
    await sleep(900);
    out.sheet = shot('notice-sheet.png');
    out.text = await evalOn(ws, "(()=>{const s=document.querySelector('.notice-sheet');return s?JSON.stringify({h:s.getBoundingClientRect().height,w:s.getBoundingClientRect().width,text:s.innerText.replace(/\\s+/g,' ').slice(0,400)}):'none'})()");
  } catch (e) {
    out.err = e.message;
  } finally {
    console.log(JSON.stringify(out, null, 2));
    fs.writeFileSync(path.join(__dirname, 'notice-test-result.json'), JSON.stringify(out, null, 2), 'utf8');
    try { proc.kill(); } catch (_) {}
    await sleep(600);
    try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
    fs.closeSync(log);
  }
})();
