'use strict';
/* 验证「全自动打谱」设置：切换 → 持久化 → 重载保持 → 进局全自动 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9337;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function evalOn(url, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url); const id = 1;
    const t = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('timeout')); }, 60000);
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

function shot(name) {
  try {
    return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Out', path.join(__dirname, 'shots', name)], { encoding: 'utf8' }).trim();
  } catch (e) { return 'shot fail ' + e.message; }
}

(async () => {
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  const log = fs.openSync(path.join(__dirname, 'phira-autoplay.log'), 'w');
  const proc = spawn(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', `--remote-debugging-port=${PORT}`], { cwd: ROOT, stdio: ['ignore', log, log] });
  const out = {};
  try {
    let page = null;
    for (let i = 0; i < 100 && !page; i++) {
      try {
        const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json());
        page = list.find((t) => t.type === 'page' && /game\/index\.html/.test(t.url));
      } catch (_) {}
      if (!page) await sleep(400);
    }
    if (!page) throw new Error('no page');
    const url = page.webSocketDebuggerUrl;
    for (let i = 0; i < 50; i++) {
      if (await evalOn(url, '!!(window.pulse&&window.pulse.phira)').catch(() => false)) break;
      await sleep(400);
    }

    // 等 UI 绑定完成（bind() 在 init 里 await 之后才执行）
    for (let i = 0; i < 60; i++) {
      const bound = await evalOn(url, "!!(document.querySelector('#set-autoplay button')||{}).onclick").catch(() => false);
      if (bound) break;
      await sleep(500);
    }

    // 1) 打开设置，点「开」
    out.toggle = await evalOn(url, `(()=>{
      document.querySelector('#btn-settings').click();
      const box = document.querySelector('#set-autoplay');
      if (!box) return 'no-switch';
      box.querySelector('button[data-v="on"]').click();
      const on = box.querySelector('button[data-v="on"]').classList.contains('active');
      document.querySelector('#ov-settings').classList.remove('show');
      return on ? 'on' : 'off';
    })()`);
    await sleep(1200);

    // 2) 读主进程 settings 文件确认落盘
    try {
      const f = path.join(process.env.APPDATA, 'PULSE', 'settings.json');
      const s = JSON.parse(fs.readFileSync(f, 'utf8'));
      out.savedFile = s.autoplay === true;
    } catch (e) { out.savedFile = 'read fail ' + e.message; }

    // 3) 重载页面，确认开关仍是开
    await evalOn(url, 'location.reload()').catch(() => {});
    await sleep(3500);
    for (let i = 0; i < 40; i++) {
      if (await evalOn(url, '!!(window.pulse&&window.pulse.phira)').catch(() => false)) break;
      await sleep(400);
    }
    out.afterReload = await evalOn(url, `(()=>{
      const b = document.querySelector('#set-autoplay button[data-v="on"]');
      return b && b.classList.contains('active') ? 'on' : 'off';
    })()`);

    // 4) 起一局，验证不需要按键也在加分
    for (let i = 0; i < 40; i++) {
      const n = await evalOn(url, "document.querySelectorAll('#daily-list .d-item').length").catch(() => 0);
      if (n > 0) break;
      await sleep(500);
    }
    await evalOn(url, "document.querySelector('#daily-list .d-item').click()");
    await sleep(6000);
    await evalOn(url, "document.querySelector('#btn-start').click()");
    for (let i = 0; i < 30; i++) {
      await sleep(1500);
      const running = execSync('powershell -NoProfile -Command "(Get-Process phira-main -ErrorAction SilentlyContinue | Measure-Object).Count"', { encoding: 'utf8' }).trim() === '1';
      if (running) break;
    }
    await sleep(9000);
    out.shot = shot('autoplay-running.png');
    out.proc = execSync('powershell -NoProfile -Command "Get-Content (Join-Path $env:APPDATA \'PULSE\\pulse.log\') -Tail 3"', { encoding: 'utf8' }).trim();
  } catch (e) {
    out.err = e.message;
  } finally {
    console.log(JSON.stringify(out, null, 2));
    fs.writeFileSync(path.join(__dirname, 'phira-autoplay-result.json'), JSON.stringify(out, null, 2), 'utf8');
    try { proc.kill(); } catch (_) {}
    await sleep(600);
    try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
    fs.closeSync(log);
  }
})();
