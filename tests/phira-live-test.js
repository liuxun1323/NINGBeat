'use strict';
/* 起一次真实内嵌对局，保持 N 秒，期间截图，便于人工/脚本核对 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9335;
const WHIP = path.join(ROOT, '.phira-ref', 'phira-main', 'target', 'release', 'data', 'charts', 'custom', 'whiplash');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEEP = Number(process.argv[2] || 25);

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

(async () => {
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  const log = fs.openSync(path.join(__dirname, 'phira-live.log'), 'w');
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
  const notes = [];
  for (let i = 0; i < 80; i++) notes.push({ t: 2 + i * 0.35, lane: i % 4, type: 'tap' });
  notes.push({ t: 20, lane: 1, type: 'hold', dur: 2 });
  const payload = {
    chart: { bpm: 126, duration: 90, lanes: 4, notes },
    audioPath: path.join(WHIP, '7509410307467324.mp3'),
    coverPath: path.join(WHIP, '7509410307467324.png'),
    diff: 'normal', name: 'Whiplash · 内嵌验证', artist: 'aespa', charter: 'NING Beat', autoplay: true,
  };
  const r = await evalOn(page.webSocketDebuggerUrl, `(async()=>{const r=await window.pulse.phira.launch(${JSON.stringify(payload)});return JSON.stringify(r)})()`);
  console.log('launch', r);
  const shot = (name) => {
    try {
      return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Out', path.join(__dirname, 'shots', name)], { encoding: 'utf8' }).trim();
    } catch (e) { return 'shot failed ' + e.message; }
  };
  await sleep(2500);
  console.log(shot('live-1.png'));
  await sleep(4000);
  console.log(shot('live-2.png'));
  await sleep(3000);
  console.log(shot('live-3.png'));
  console.log(execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'check-zorder.ps1')], { encoding: 'utf8' }).trim());
  try { proc.kill(); } catch (_) {}
  await sleep(800);
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
})();
