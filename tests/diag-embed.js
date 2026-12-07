'use strict';
/* 诊断：用社区 Phira 原生谱面在内嵌窗口里跑一局，对比原版观感并打印窗口尺寸 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9337;
const WHIP = path.join(ROOT, '.phira-ref', 'phira-main', 'target', 'release', 'data', 'charts', 'custom', 'whiplash');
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
  const log = fs.openSync(path.join(__dirname, 'diag-embed.log'), 'w');
  const proc = spawn(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'], { cwd: ROOT, stdio: ['ignore', log, log] });
  let page = null;
  for (let i = 0; i < 100 && !page; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json());
      page = list.find((t) => t.type === 'page' && /game\/index\.html/.test(t.url));
    } catch (_) {}
    if (!page) await sleep(400);
  }
  if (!page) { console.error('no page'); process.exit(1); }
  for (let i = 0; i < 40; i++) {
    if (await evalOn(page.webSocketDebuggerUrl, '!!(window.pulse&&window.pulse.phira)').catch(() => false)) break;
    await sleep(400);
  }
  const payload = {
    chartDir: WHIP,
    audioPath: path.join(WHIP, '7509410307467324.mp3'),
    coverPath: path.join(WHIP, '7509410307467324.png'),
    diff: 'insane', name: 'Whiplash', artist: 'aespa', charter: 'community', autoplay: true,
  };
  console.log('launch', await evalOn(page.webSocketDebuggerUrl, `(async()=>{const r=await window.pulse.phira.launch(${JSON.stringify(payload)});return JSON.stringify(r)})()`));
  const shot = (name) => {
    try {
      return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Out', path.join(__dirname, 'shots', name)], { encoding: 'utf8' }).trim();
    } catch (e) { return 'shot failed ' + e.message; }
  };
  const rects = () => {
    try { return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'diag-rect.ps1')], { encoding: 'utf8' }).trim(); }
    catch (e) { return 'rect failed ' + e.message; }
  };
  await sleep(3000); console.log('3s', shot('diag-1.png')); console.log(rects());
  await sleep(4000); console.log('7s', shot('diag-2.png'));
  await sleep(5000); console.log('12s', shot('diag-3.png'));
  try { proc.kill(); } catch (_) {}
  await sleep(800);
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  console.log(fs.readFileSync(path.join(__dirname, 'diag-embed.log'), 'utf8').split('\n').filter((l) => /phira|seed/.test(l)).slice(-6).join('\n'));
})();
