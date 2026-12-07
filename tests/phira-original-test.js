'use strict';
/* 原版结构回归：渲染进程内用新写谱器（自由 X + click/drag/flick/hold）分析 Whiplash → 导出 → 内嵌 Phira → 多时刻截图 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9341;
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
  const log = fs.openSync(path.join(__dirname, 'original-test.log'), 'w');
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
      if (await evalOn(page.webSocketDebuggerUrl, '!!(window.pulse&&window.pulse.phira&&window.PulseAnalysis)').catch(() => false)) break;
      await sleep(400);
    }
    const whip = path.join(ROOT, '.phira-ref', 'phira-main', 'target', 'release', 'data', 'charts', 'custom', 'whiplash');
    const mp3 = path.join(whip, '7509410307467324.mp3').replace(/\\/g, '/');
    const png = path.join(whip, '7509410307467324.png').replace(/\\/g, '/');
    const diff = process.argv[2] || 'hard';

    // 1) 渲染进程内：解码 + 新写谱器
    out.stats = await evalOn(page.webSocketDebuggerUrl, `(async()=>{
      const buf=(await window.pulse.local.readFile(${JSON.stringify(mp3)})).data;
      const ac=new OfflineAudioContext(1,1,44100);
      const audio=await ac.decodeAudioData(buf);
      const ch0=audio.getChannelData(0), ch1=audio.numberOfChannels>1?audio.getChannelData(1):ch0;
      const n=ch0.length; const mono=new Float32Array(n); for(let i=0;i<n;i++) mono[i]=(ch0[i]+ch1[i])*0.5;
      const chart=PulseAnalysis.analyze(mono, audio.sampleRate, ${JSON.stringify(diff)}, null, {});
      window.__nbChart=chart;
      const xs=chart.notes.map(x=>x.x);
      return JSON.stringify({version:chart.version,stats:chart.stats,xmin:Math.min(...xs),xmax:Math.max(...xs),sample:chart.notes.slice(0,12)});
    })()`);
    // 2) 导出并内嵌启动
    out.launch = await evalOn(page.webSocketDebuggerUrl, `(async()=>{
      const r=await window.pulse.phira.launch({chart:window.__nbChart,audioPath:${JSON.stringify(mp3)},coverPath:${JSON.stringify(png)},diff:${JSON.stringify(diff)},name:'Whiplash',artist:'aespa',charter:'NING',autoplay:true});
      return JSON.stringify(r);
    })()`);
    await sleep(6000); out.shot1 = shot('orig-1.png');
    await sleep(5000); out.shot2 = shot('orig-2.png');
    await sleep(6000); out.shot3 = shot('orig-3.png');
    await sleep(8000); out.shot4 = shot('orig-4.png');
    out.view = await evalOn(page.webSocketDebuggerUrl, "document.body.classList.contains('phira-mode')?'phira-mode':document.body.className", 20000);
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'send-esc.ps1')], { encoding: 'utf8' });
    await sleep(3500);
    out.afterEsc = await evalOn(page.webSocketDebuggerUrl, "JSON.stringify({phira:document.body.classList.contains('phira-mode'),view:(document.querySelector('.view.show')||{}).id||''})", 20000);
    out.shotAfter = shot('orig-after-esc.png');
  } catch (e) {
    out.err = e.message;
  } finally {
    console.log(JSON.stringify(out, null, 2));
    fs.writeFileSync(path.join(__dirname, 'original-test-result.json'), JSON.stringify(out, null, 2), 'utf8');
    try { proc.kill(); } catch (_) {}
    await sleep(600);
    try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
    fs.closeSync(log);
  }
})();
