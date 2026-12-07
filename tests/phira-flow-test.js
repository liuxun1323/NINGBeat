'use strict';
/* 走真实 UI 流程：曲库卡片 → 开始游戏 → 应直接进对局（无独立窗口） */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9336;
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

function phiraRunning() {
  try { return execSync('powershell -NoProfile -Command "(Get-Process phira-main -ErrorAction SilentlyContinue | Measure-Object).Count"', { encoding: 'utf8' }).trim() === '1'; } catch (_) { return false; }
}

function shot(name) {
  try {
    return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Out', path.join(__dirname, 'shots', name)], { encoding: 'utf8' }).trim();
  } catch (e) { return 'shot fail ' + e.message; }
}

(async () => {
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  const log = fs.openSync(path.join(__dirname, 'phira-flow.log'), 'w');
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
    for (let i = 0; i < 50; i++) {
      if (await evalOn(page.webSocketDebuggerUrl, '!!(window.pulse&&window.pulse.phira)').catch(() => false)) break;
      await sleep(400);
    }

    // 等曲库卡片出现
    for (let i = 0; i < 40; i++) {
      const n = await evalOn(page.webSocketDebuggerUrl, "document.querySelectorAll('#daily-list .d-item').length").catch(() => 0);
      if (n > 0) break;
      await sleep(500);
    }
    out.opened = await evalOn(page.webSocketDebuggerUrl, "(()=>{const el=document.querySelector('#daily-list .d-item');if(!el)return 'no-card';el.click();return document.querySelector('#ov-song').classList.contains('show')?'sheet':'closed'})()");
    await sleep(1500);
    out.song = await evalOn(page.webSocketDebuggerUrl, "JSON.stringify({name:document.querySelector('#os-title')?document.querySelector('#os-title').textContent:'',startDisabled:document.querySelector('#btn-start').disabled})");
    await sleep(6000); // 等分析 / 解码完成
    out.startReady = await evalOn(page.webSocketDebuggerUrl, "document.querySelector('#btn-start').disabled");
    await evalOn(page.webSocketDebuggerUrl, "document.querySelector('#btn-start').click()");

    // 轮询是否拉起 Phira
    let ok = false;
    for (let i = 0; i < 45; i++) {
      await sleep(2000);
      if (phiraRunning()) { ok = true; break; }
      const toast = await evalOn(page.webSocketDebuggerUrl, "(document.querySelector('#toast.show')||{}).textContent||''").catch(() => '');
      if (toast) { out.toast = toast; break; }
    }
    out.phiraRunning = ok;
    if (ok) {
      await sleep(6000);
      out.shotInGame = shot('flow-ingame.png');
      out.view = await evalOn(page.webSocketDebuggerUrl, "document.body.classList.contains('phira-mode')?'phira-mode':document.body.className");
      out.child = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'check-child.ps1')], { encoding: 'utf8' }).trim();
      // 发 ESC 给游戏窗口
      execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'send-esc.ps1')], { encoding: 'utf8' });
      await sleep(4000);
      out.afterEscRunning = phiraRunning();
      out.afterEscView = await evalOn(page.webSocketDebuggerUrl, "JSON.stringify({phira:document.body.classList.contains('phira-mode'),view:(document.querySelector('.view.show')||{}).id||''})");
      out.shotAfter = shot('flow-after-esc.png');
      out.childAfter = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'check-child.ps1')], { encoding: 'utf8' }).trim();
    } else {
      out.shot = shot('flow-fail.png');
    }
  } catch (e) {
    out.err = e.message;
  } finally {
    console.log(JSON.stringify(out, null, 2));
    fs.writeFileSync(path.join(__dirname, 'phira-flow-result.json'), JSON.stringify(out, null, 2), 'utf8');
    try { proc.kill(); } catch (_) {}
    await sleep(600);
    try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
    fs.closeSync(log);
  }
})();
