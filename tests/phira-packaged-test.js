'use strict';
/* 打包版回归：dist\win-unpacked\NINGBeat.exe → 曲库进局 → 内嵌对局截图 → ESC 返回 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const EXE = path.join(ROOT, 'dist', 'win-unpacked', 'NINGBeat.exe');
const PORT = 9340;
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
const ps = (cmd) => execSync('powershell -NoProfile -Command "' + cmd + '"', { encoding: 'utf8' }).trim();
function shot(name) {
  try {
    return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Out', path.join(__dirname, 'shots', name)], { encoding: 'utf8' }).trim();
  } catch (e) { return 'shot fail ' + e.message; }
}

(async () => {
  try { execSync('powershell -NoProfile -Command "Get-Process NINGBeat,electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  const log = fs.openSync(path.join(__dirname, 'phira-packaged.log'), 'w');
  const proc = spawn(EXE, [`--remote-debugging-port=${PORT}`], { cwd: path.dirname(EXE), stdio: ['ignore', log, log] });
  const out = {};
  try {
    let page = null;
    for (let i = 0; i < 120 && !page; i++) {
      try {
        const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json());
        page = list.find((t) => t.type === 'page' && /game\/index\.html/.test(t.url));
      } catch (_) {}
      if (!page) await sleep(400);
    }
    if (!page) throw new Error('no page');
    const url = page.webSocketDebuggerUrl;
    for (let i = 0; i < 60; i++) {
      if (await evalOn(url, '!!(window.pulse&&window.pulse.phira)').catch(() => false)) break;
      await sleep(400);
    }
    out.seeded = fs.existsSync(path.join(process.env.APPDATA, 'PULSE', 'phira', 'phira-main.exe'));
    out.seedLog = ps("Get-Content (Join-Path $env:APPDATA 'PULSE\\pulse.log') -Tail 5").replace(/\r?\n/g, ' | ');

    for (let i = 0; i < 60; i++) {
      const bound = await evalOn(url, "!!(document.querySelector('#set-autoplay button')||{}).onclick").catch(() => false);
      if (bound) break;
      await sleep(500);
    }
    for (let i = 0; i < 40; i++) {
      const n = await evalOn(url, "document.querySelectorAll('#daily-list .d-item').length").catch(() => 0);
      if (n > 0) break;
      await sleep(500);
    }
    await evalOn(url, "document.querySelector('#daily-list .d-item').click()");
    await sleep(6000);
    await evalOn(url, "document.querySelector('#btn-start').click()");
    let running = false;
    for (let i = 0; i < 40; i++) {
      await sleep(1500);
      running = ps('(Get-Process phira-main -ErrorAction SilentlyContinue | Measure-Object).Count') === '1';
      if (running) break;
    }
    out.phiraRunning = running;
    if (running) {
      await sleep(7000);
      out.shot = shot('packaged-ingame.png');
      out.child = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'check-child.ps1')], { encoding: 'utf8' }).trim();
      execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'send-esc.ps1')], { encoding: 'utf8' });
      await sleep(4000);
      out.afterEsc = ps('(Get-Process phira-main -ErrorAction SilentlyContinue | Measure-Object).Count') === '1';
      out.shotAfter = shot('packaged-after-esc.png');
    } else {
      out.shot = shot('packaged-fail.png');
      out.errLog = ps("Get-Content (Join-Path $env:APPDATA 'PULSE\\pulse.log') -Tail 12").replace(/\r?\n/g, ' | ');
    }
  } catch (e) {
    out.err = e.message;
  } finally {
    fs.writeFileSync(path.join(__dirname, 'phira-packaged-result.json'), JSON.stringify(out, null, 2), 'utf8');
    console.log(JSON.stringify(out, null, 2));
    try { proc.kill(); } catch (_) {}
    await sleep(600);
    try { execSync('powershell -NoProfile -Command "Get-Process NINGBeat,electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
    fs.closeSync(log);
  }
})();
