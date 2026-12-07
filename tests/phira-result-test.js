'use strict';
/* P2 回归：Phira 成绩回传 → NING Beat 结算页
   A) Whiplash（autoplay）打 ~14s 后 ESC 中途退出 → 结算页显示「中途退出」rank F
   B) 12s 合成 WAV 自然打完 → 结算页 completed=true，rank 来自 Phira 成绩 */
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = 9342;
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

const READ_RESULT = "JSON.stringify((()=>{const q=s=>document.querySelector(s);const ov=q('#ov-result');return {show:ov&&ov.classList.contains('show'),ended:window.__lastPhiraEnded,rank:(q('#rs-rank')||{}).textContent,score:(q('#rs-score')||{}).textContent,acc:(q('#rs-acc')||{}).textContent,combo:(q('#rs-combo')||{}).textContent,perfect:(q('#rs-perfect')||{}).textContent,good:(q('#rs-great')||{}).textContent,bad:(q('#rs-good')||{}).textContent,miss:(q('#rs-miss')||{}).textContent,artist:(q('#rs-artist')||{}).textContent,labels:[...document.querySelectorAll('#ov-result .rs-grid span')].map(e=>e.textContent),phira:document.body.classList.contains('phira-mode')}})())";

function makeWav(file, seconds, bpm) {
  const sr = 44100, n = Math.floor(sr * seconds);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  const beat = 60 / bpm;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const dt = t % beat;
    let v = 0;
    if (dt < 0.08) v = Math.sin(2 * Math.PI * 1000 * dt) * Math.exp(-dt * 60) * 0.9;         // click 每 拍
    const dt2 = (t + beat / 2) % (beat * 2);
    if (dt2 < 0.12) v += Math.sin(2 * Math.PI * 220 * dt2) * Math.exp(-dt2 * 30) * 0.6;     // 低音 每 2 拍
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2);
  }
  fs.writeFileSync(file, buf);
}

(async () => {
  try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
  const log = fs.openSync(path.join(__dirname, 'result-test.log'), 'w');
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
    const wsUrl = page.webSocketDebuggerUrl;
    for (let i = 0; i < 50; i++) {
      if (await evalOn(wsUrl, '!!(window.pulse&&window.pulse.phira&&window.PulseAnalysis)').catch(() => false)) break;
      await sleep(400);
    }
    const whip = path.join(ROOT, '.phira-ref', 'phira-main', 'target', 'release', 'data', 'charts', 'custom', 'whiplash');
    const mp3 = path.join(whip, '7509410307467324.mp3').replace(/\\/g, '/');
    const png = path.join(whip, '7509410307467324.png').replace(/\\/g, '/');

    // ---------- A) Whiplash 中途 ESC ----------
    out.A = {};
    out.A.stats = await evalOn(wsUrl, `(async()=>{
      const buf=(await window.pulse.local.readFile(${JSON.stringify(mp3)})).data;
      const ac=new OfflineAudioContext(1,1,44100);
      const audio=await ac.decodeAudioData(buf);
      const ch0=audio.getChannelData(0), ch1=audio.numberOfChannels>1?audio.getChannelData(1):ch0;
      const n=ch0.length; const mono=new Float32Array(n); for(let i=0;i<n;i++) mono[i]=(ch0[i]+ch1[i])*0.5;
      const chart=PulseAnalysis.analyze(mono, audio.sampleRate, 'hard', null, {});
      window.__nbChart=chart;
      return JSON.stringify({version:chart.version,stats:chart.stats,sample:chart.notes.slice(0,10)});
    })()`);
    out.A.launch = await evalOn(wsUrl, `(async()=>{const r=await window.pulse.phira.launch({chart:window.__nbChart,audioPath:${JSON.stringify(mp3)},coverPath:${JSON.stringify(png)},diff:'hard',name:'Whiplash',artist:'aespa',charter:'NING',autoplay:true});return JSON.stringify(r);})()`);
    await sleep(12000);
    out.A.ingame = shot('result-A-ingame.png');
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'send-esc.ps1')], { encoding: 'utf8' });
    await sleep(3500);
    out.A.result = await evalOn(wsUrl, READ_RESULT, 20000);
    out.A.shot = shot('result-A.png');

    // ---------- B) 12s 合成音 自然打完 ----------
    out.B = {};
    const wav = path.join(__dirname, 'short-12s.wav').replace(/\\/g, '/');
    makeWav(wav, 12, 120);
    out.B.stats = await evalOn(wsUrl, `(async()=>{
      const buf=(await window.pulse.local.readFile(${JSON.stringify(wav)})).data;
      const ac=new OfflineAudioContext(1,1,44100);
      const audio=await ac.decodeAudioData(buf);
      const mono=audio.getChannelData(0);
      const chart=PulseAnalysis.analyze(mono, audio.sampleRate, 'hard', null, {});
      window.__nbChartB=chart;
      return JSON.stringify({version:chart.version,stats:chart.stats,bpm:chart.bpm});
    })()`);
    const lyrics = [
      { t: 0.5, end: 3.5, text: 'Short Test 悬浮歌词' },
      { t: 3.5, end: 7.0, text: 'Whiplash 直接爽飞' },
      { t: 7.0, end: 11.8, text: 'NING Beat × PHIRA' },
    ];
    out.B.launch = await evalOn(wsUrl, `(async()=>{document.querySelector('#ov-result').classList.remove('show');const r=await window.pulse.phira.launch({chart:window.__nbChartB,audioPath:${JSON.stringify(wav)},coverPath:${JSON.stringify(png)},diff:'hard',name:'Short Test',artist:'NING',charter:'NING',autoplay:true,lyrics:${JSON.stringify(lyrics)}});return JSON.stringify(r);})()`);
    await sleep(5000);
    out.B.ingame = shot('result-B-ingame.png');
    await sleep(2500);
    out.B.ingame2 = shot('result-B-ingame2.png');
    // 等自然结束：12s 曲 + 尾奏等待 + 结算回传
    let res = null;
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      res = await evalOn(wsUrl, READ_RESULT, 20000).catch(() => null);
      if (res && JSON.parse(res).show && JSON.parse(res).ended !== out.A.result && JSON.parse(res).ended && JSON.parse(res).ended.result && JSON.parse(res).ended.result.completed) break;
    }
    out.B.running = await evalOn(wsUrl, "(async()=>JSON.stringify(await window.pulse.phira.info()))()", 20000).catch((e) => 'err ' + e.message);
    out.B.result = res;
    out.B.shot = shot('result-B.png');
  } catch (e) {
    out.err = e.message;
  } finally {
    console.log(JSON.stringify(out, null, 2));
    fs.writeFileSync(path.join(__dirname, 'result-test-result.json'), JSON.stringify(out, null, 2), 'utf8');
    try { proc.kill(); } catch (_) {}
    await sleep(600);
    try { execSync('powershell -NoProfile -Command "Get-Process electron,phira-main -ErrorAction SilentlyContinue | Stop-Process -Force"', { stdio: 'ignore' }); } catch (_) {}
    fs.closeSync(log);
  }
})();
