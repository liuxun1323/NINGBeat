'use strict';
/* 3D 悬浮歌词回归：12s 合成 WAV + 3 行歌词 → 内嵌 Phira → 5s / 8s 截图 → ESC 退出 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9343;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function evalOn(url, expression, timeout) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url); const id = 1;
    const t = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('timeout')); }, timeout || 180000);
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
  try { return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'capture-window.ps1'), '-Out', path.join(__dirname, 'shots', name)], { encoding: 'utf8' }).trim(); }
  catch (e) { return 'shot fail ' + e.message; }
}

(async () => {
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  const log = fs.openSync(path.join(__dirname, 'lyrics-test.log'), 'w');
  const proc = spawn(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.', `--remote-debugging-port=${PORT}`], { cwd: ROOT, env: Object.assign({}, process.env, { RUST_LOG: 'debug' }, process.argv[2] === 'debug' ? { NINGBEAT_LYRICS_DEBUG: '1' } : {}), stdio: ['ignore', log, log] });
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
    const wsUrl = page.webSocketDebuggerUrl;
    for (let i = 0; i < 50; i++) {
      if (await evalOn(wsUrl, '!!(window.pulse&&window.pulse.phira&&window.PulseAnalysis)').catch(() => false)) break;
      await sleep(400);
    }
    const whip = path.join(ROOT, '.phira-ref', 'phira-main', 'target', 'release', 'data', 'charts', 'custom', 'whiplash');
    const png = path.join(whip, '7509410307467324.png').replace(/\\/g, '/');
    const wav = path.join(__dirname, 'short-12s.wav').replace(/\\/g, '/');
    if (!fs.existsSync(wav)) throw new Error('run phira-result-test.js first to generate ' + wav);
    const lyrics = [
      { t: 0.3, end: 3.5, text: 'Short Test 悬浮歌词' },
      { t: 3.5, end: 7.0, text: 'Whiplash 直接爽飞 Whiplash' },
      { t: 7.0, end: 11.8, text: 'NING Beat × PHIRA' },
    ];
    out.stats = await evalOn(wsUrl, `(async()=>{
      const buf=(await window.pulse.local.readFile(${JSON.stringify(wav)})).data;
      const ac=new OfflineAudioContext(1,1,44100);
      const audio=await ac.decodeAudioData(buf);
      const chart=PulseAnalysis.analyze(audio.getChannelData(0), audio.sampleRate, 'hard', null, {});
      window.__nbChartB=chart;
      return JSON.stringify({stats:chart.stats,bpm:chart.bpm});
    })()`);
    out.launch = await evalOn(wsUrl, `(async()=>{const r=await window.pulse.phira.launch({chart:window.__nbChartB,audioPath:${JSON.stringify(wav)},coverPath:${JSON.stringify(png)},diff:'hard',name:'Short Test',artist:'NING',charter:'NING',autoplay:true,lyrics:${JSON.stringify(lyrics)}});return JSON.stringify(r);})()`);
    await sleep(5500); out.shot1 = shot('lyrics-1.png');
    await sleep(2500); out.shot2 = shot('lyrics-2.png');
    await sleep(2500); out.shot3 = shot('lyrics-3.png');
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'send-esc.ps1')], { encoding: 'utf8' });
    await sleep(2500);
    out.ended = await evalOn(wsUrl, "JSON.stringify(window.__lastPhiraEnded||null)", 20000);
  } catch (e) {
    out.err = e.message;
  } finally {
    console.log(JSON.stringify(out, null, 2));
    fs.writeFileSync(path.join(__dirname, 'lyrics-test-result.json'), JSON.stringify(out, null, 2), 'utf8');
    try { proc.kill(); } catch (_) {}
    await sleep(600);
    try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
    fs.closeSync(log);
  }
})();
