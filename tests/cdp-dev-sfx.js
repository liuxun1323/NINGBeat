// CDP: 打击音效离线量化（每种音效单独渲染：峰值 dB、-40dB 衰减时长、主频估计），需要已在游戏中（window.__pulseStage）
const fs = require('fs');
const path = require('path');
const http = require('http');
const PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }).on('error', reject);
});
(async () => {
  let targets = [];
  for (let i = 0; i < 60; i++) { try { targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url)); if (targets.length) break; } catch (e) {} await sleep(500); }
  if (!targets.length) { console.log('no target'); process.exit(1); }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  const send = (method, params) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params: params || {} })); });
  ws.addEventListener('message', (ev) => { const msg = JSON.parse(String(ev.data)); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); } });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r && r.exceptionDetails) console.log('EVAL-ERR', JSON.stringify(r.exceptionDetails).slice(0, 600)); return r && r.result ? r.result.value : null; };
  const res = await ev(`(async () => {
    const st = window.__pulseStage; if (!st) return 'no stage';
    const out = {};
    const saved = st.audioCtx; const savedStyle = st.settings.sfxStyle; const savedVol = st.settings.volSfx;
    for (const style of ['minimal', 'crisp']) {
      out[style] = {};
      for (const k of ['light', 'accent', 'holdStart', 'holdEnd', 'empty']) {
        for (const vel of [1]) {
          const ac = new OfflineAudioContext(1, 44100, 44100);
          st.audioCtx = ac; st._noise = null; st._noiseLong = null; st._sfxBus = null;
          st.settings.sfxStyle = style; st.settings.volSfx = 1;
          st.sfx(k, vel);
          const buf = await ac.startRendering();
          const d = buf.getChannelData(0);
          let peak = 0, pi = 0; for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) { peak = a; pi = i; } }
          let last = 0; const thr = peak * 0.01; for (let i = d.length - 1; i >= 0; i--) { if (Math.abs(d[i]) > thr) { last = i; break; } }
          // 零交叉估计主频（峰值后 30ms 窗）
          let zc = 0; let prev = 0; const s0 = Math.max(0, pi - 441), s1 = Math.min(d.length, pi + 1323);
          for (let i = s0; i < s1; i++) { if (prev < 0 && d[i] >= 0) zc++; prev = d[i]; }
          out[style][k] = { peakDb: +(20 * Math.log10(peak)).toFixed(1), ms: +((last / 44.1)).toFixed(0), peakAtMs: +(pi / 44.1).toFixed(1), freqHz: Math.round(zc / ((s1 - s0) / 44100)) };
        }
      }
    }
    st.audioCtx = saved; st.settings.sfxStyle = savedStyle; st.settings.volSfx = savedVol; st._noise = null; st._noiseLong = null; st._sfxBus = null;
    return JSON.stringify(out);
  })()`);
  console.log(res);
  fs.writeFileSync(path.join(__dirname, 'sfx-measure.txt'), String(res) + '\n');
  ws.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e && e.message); process.exit(1); });
