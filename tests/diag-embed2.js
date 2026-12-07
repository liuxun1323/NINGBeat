'use strict';
/* 诊断 2：先用零音符谱面确认判定线/背景，再用正常谱面确认音块分布 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9339;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function evalOn(url, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url); const id = 1;
    const t = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('timeout')); }, 120000);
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

(async () => {
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  const log = fs.openSync(path.join(__dirname, 'diag2.log'), 'w');
  const proc = spawn(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'], { cwd: ROOT, stdio: ['ignore', log, log] });
  let page = null;
  for (let i = 0; i < 100 && !page; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json());
      page = list.find((t) => t.type === 'page' && /game\/index\.html/.test(t.url));
    } catch (_) {}
    if (!page) await sleep(400);
  }
  for (let i = 0; i < 40; i++) {
    if (await evalOn(page.webSocketDebuggerUrl, '!!(window.pulse&&window.pulse.phira)').catch(() => false)) break;
    await sleep(400);
  }
  const shot = (name) => {
    try { return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Out', path.join(__dirname, 'shots', name)], { encoding: 'utf8' }).trim(); }
    catch (e) { return 'shot failed ' + e.message; }
  };
  const whip = path.join(ROOT, '.phira-ref', 'phira-main', 'target', 'release', 'data', 'charts', 'custom', 'whiplash');
  const common = { audioPath: path.join(whip, '7509410307467324.mp3'), coverPath: path.join(whip, '7509410307467324.png'), diff: 'normal', artist: 'aespa', charter: 'NING', autoplay: true };

  await evalOn(page.webSocketDebuggerUrl, `(async()=>{const r=await window.pulse.phira.launch(${JSON.stringify({ ...common, chartDir: path.join(__dirname, 'out-empty'), name: 'empty' })});return JSON.stringify(r)})()`);
  await sleep(4000); console.log('empty', shot('diag-empty.png'));

  await evalOn(page.webSocketDebuggerUrl, `(async()=>{const r=await window.pulse.phira.launch(${JSON.stringify({ ...common, chartDir: path.join(__dirname, 'out-chart'), name: 'spread' })});return JSON.stringify(r)})()`);
  await sleep(4500); console.log('spread', shot('diag-spread.png'));
  await sleep(3000); console.log('spread2', shot('diag-spread2.png'));

  try { proc.kill(); } catch (_) {}
  await sleep(800);
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
})();
