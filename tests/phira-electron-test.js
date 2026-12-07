'use strict';
/* 无鼠标自动化测试：启动 Electron + CDP 触发 Phira 内嵌对局 + 截图 + 子窗口校验 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 9333;
const SHOT = path.join(__dirname, 'shots', 'electron-embed.png');
const WHIP = path.join(ROOT, '.phira-ref', 'phira-main', 'target', 'release', 'data', 'charts', 'custom', 'whiplash');
const AUDIO = path.join(WHIP, '7509410307467324.mp3');
const COVER = path.join(WHIP, '7509410307467324.png');
const LOG = path.join(__dirname, 'phira-electron-test.log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killAll() {
  try { execSync('powershell -NoProfile -Command "Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  try { execSync('powershell -NoProfile -Command "Get-Process phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
}

async function targets() {
  return fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json());
}

function evalOn(url, expression, timeout = 90000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const id = 1;
    const timer = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('CDP 求值超时')); }, timeout);
    ws.onopen = () => ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (msg.id !== id) return;
      clearTimeout(timer); ws.close();
      if (msg.error) return reject(new Error(msg.error.message));
      const r = msg.result || {};
      if (r.exceptionDetails) {
        const d = r.exceptionDetails.exception;
        return reject(new Error((d && (d.description || d.value)) || r.exceptionDetails.text || 'JS exception'));
      }
      resolve(r.result && r.result.value);
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP WebSocket 错误')); };
  });
}

(async () => {
  killAll();
  fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true });
  const log = fs.openSync(LOG, 'w');
  const proc = spawn(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT, stdio: ['ignore', log, log], windowsHide: false,
  });

  const result = { steps: [] };
  try {
    let page = null;
    for (let i = 0; i < 80; i++) {
      try {
        const list = await targets();
        result.targets = list.map((t) => `${t.type} | ${t.title} | ${t.url}`);
        page = list.find((t) => t.type === 'page' && /localhost|index\.html|file:/.test(t.url));
        if (page) break;
      } catch (_) {}
      await sleep(500);
    }
    if (!page) throw new Error('未找到应用页面');
    result.page = `${page.title} | ${page.url}`;

    let ready = false;
    for (let i = 0; i < 60; i++) {
      const s = await evalOn(page.webSocketDebuggerUrl, 'JSON.stringify({ready:document.readyState,pulse:!!window.pulse,phira:!!(window.pulse&&window.pulse.phira),wav:!!(window.pulse&&window.pulse.phira&&window.pulse.phira.writeWav)})');
      result.steps.push(s);
      const o = JSON.parse(s);
      if (o.ready === 'complete' && o.phira) { ready = true; result.preload = o; break; }
      await sleep(500);
    }
    if (!ready) throw new Error('preload 未就绪：' + result.steps[result.steps.length - 1]);

    const notes = [];
    for (let i = 0; i < 30; i++) notes.push({ t: 2 + i * 0.4, lane: i % 4, type: 'tap' });
    notes.push({ t: 14, lane: 0, type: 'hold', dur: 1.2 });
    const payload = {
      chart: { bpm: 126, duration: 40, lanes: 4, notes },
      audioPath: AUDIO,
      coverPath: COVER,
      diff: 'normal',
      name: 'Electron 内嵌测试',
      artist: 'NING Beat',
      charter: 'AUTO TEST',
      autoplay: true,
    };
    result.launch = await evalOn(page.webSocketDebuggerUrl, `(async()=>{const r=await window.pulse.phira.launch(${JSON.stringify(payload)});return JSON.stringify(r)})()`);
    await sleep(5000);

    result.info = await evalOn(page.webSocketDebuggerUrl, 'window.pulse.phira.info().then(r=>JSON.stringify(r))');

    try {
      result.shot = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Out', SHOT], { encoding: 'utf8' }).trim();
    } catch (e) { result.shot = 'capture failed: ' + e.message; }

    try {
      result.child = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'check-child.ps1')], { encoding: 'utf8' }).trim();
    } catch (e) { result.child = 'check failed: ' + e.message; }

    try {
      result.zorder = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'check-zorder.ps1')], { encoding: 'utf8' }).trim();
    } catch (e) { result.zorder = 'zorder check failed: ' + e.message; }
  } catch (e) {
    result.fail = e.message;
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(__dirname, 'phira-electron-test-result.json'), JSON.stringify(result, null, 2), 'utf8');
    console.log(JSON.stringify(result, null, 2));
    try { proc.kill(); } catch (_) {}
    await sleep(500);
    killAll();
    fs.closeSync(log);
  }
})();
