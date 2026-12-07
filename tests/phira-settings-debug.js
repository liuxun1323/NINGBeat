'use strict';
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9338;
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
      if (m.result && m.result.exceptionDetails) {
        const d = m.result.exceptionDetails.exception;
        return reject(new Error((d && (d.description || d.value)) || 'js error'));
      }
      resolve(m.result && m.result.result && m.result.result.value);
    };
    ws.onerror = () => { clearTimeout(t); reject(new Error('ws error')); };
  });
}

(async () => {
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  const log = fs.openSync(path.join(__dirname, 'phira-dbg.log'), 'w');
  const proc = spawn(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', `--remote-debugging-port=${PORT}`], { cwd: ROOT, stdio: ['ignore', log, log] });
  const out = [];
  try {
    let page = null;
    for (let i = 0; i < 100 && !page; i++) {
      try {
        const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json());
        page = list.find((t) => t.type === 'page' && /game\/index\.html/.test(t.url));
      } catch (_) {}
      if (!page) await sleep(400);
    }
    const url = page.webSocketDebuggerUrl;
    for (let i = 0; i < 50; i++) {
      if (await evalOn(url, '!!(window.pulse&&window.pulse.phira)').catch(() => false)) break;
      await sleep(400);
    }
    out.push(await evalOn(url, `(()=>{
      window.__err = [];
      window.addEventListener('error', e => window.__err.push(String(e.message)));
      const box = document.querySelector('#set-autoplay');
      const on = box.querySelector('button[data-v="on"]');
      const before = { hasHandler: !!on.onclick, cls: box.innerHTML.slice(0,120) };
      on.click();
      return JSON.stringify({ before, after: on.className, err: window.__err });
    })()`));
    await sleep(1500);
    out.push(await evalOn(url, `JSON.stringify({err: window.__err, onActive: document.querySelector('#set-autoplay button[data-v="on"]').classList.contains('active')})`));
  } catch (e) { out.push('ERR ' + e.message); }
  console.log(out.join('\n'));
  try { proc.kill(); } catch (_) {}
  await sleep(500);
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  fs.closeSync(log);
})();
