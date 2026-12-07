// CDP：真歌 30s A/B —— v3.2 BPM 纠错 / onsetHit / pattern 熵 / 手型违规率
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
  for (let i = 0; i < 40; i++) {
    try { targets = (await getJson('/json/list')).filter((t) => t.type === 'page' && /game\/index\.html/.test(t.url)); if (targets.length) break; } catch (e) {}
    await sleep(500);
  }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  const send = (method, params) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params: params || {} })); });
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails || {}; errors.push((d.exception && d.exception.description) || d.text); }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 120000 });
    if (r && r.exceptionDetails) return { __err: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text };
    return r && r.result ? r.result.value : null;
  };
  await send('Page.reload', { ignoreCache: true });
  await sleep(4000);
  const out = await ev(`(async()=>{
    const b = await window.pulse.phira.import('39468');
    if(!b.ok) return {step:'import',error:b.error};
    const d = b.data;
    const rf = await window.pulse.local.readFile(d.audioPath);
    if(!rf.ok) return {step:'readFile',error:rf.error};
    const ab = rf.data;
    const ctx = new AudioContext();
    const audio = await ctx.decodeAudioData(ab);
    const sr = audio.sampleRate;
    const mono = PulseAnalysis.toMono(audio);
    const cut = mono.slice(0, Math.min(mono.length, sr*30));
    const res = {};
    for (const diff of ['easy','normal','hard','two']) {
      const t0 = performance.now();
      const chart = PulseAnalysis.analyze(cut, sr, diff, ()=>{}, null);
      const ms = Math.round(performance.now()-t0);
      const an = PulseAnalysis.onsetEnvelope(cut, sr);
      const peaks = PulseAnalysis.pickPeaks(an.drum, an.frameTime).map(p=>p.t);
      const beat = 60/chart.bpm;
      let onGrid=0, hit=0, jump=0, jack=0, prev=null;
      const laneHist=[0,0,0,0,0,0];
      for (const nt of chart.notes) {
        const k=(nt.t-chart.firstBeat)/beat; const frac=k-Math.floor(k);
        if (Math.abs(frac-Math.round(frac*4)/4)*beat < 0.045) onGrid++;
        let best=9; for (const pt of peaks){ const dd=Math.abs(pt-nt.t); if(dd<best) best=dd; if(best<0.001) break; }
        if (best<=0.045) hit++;
        laneHist[nt.lane]++;
        if (prev) {
          const dt=nt.t-prev.t;
          if (Math.abs(nt.lane-prev.lane)>=3 && dt<0.25) jump++;
          if (nt.lane===prev.lane && dt<0.20) jack++;
        }
        prev=nt;
      }
      let H=0; for(const c of laneHist){ if(c){ const p=c/chart.notes.length; H-=p*Math.log2(p); } }
      res[diff]={ms,bpm:chart.bpm,bpmRaw:chart.bpmRaw,corrected:chart.bpmCorrected,
        notes:chart.notes.length,nps:chart.stats.nps,holds:chart.stats.hold,
        onsetHit:Math.round(hit/chart.notes.length*1000)/10,
        grid:Math.round(onGrid/chart.notes.length*1000)/10,
        entropy:Math.round(H*100)/100,
        handJumpPct:Math.round(jump/chart.notes.length*1000)/10,
        jackPct:Math.round(jack/chart.notes.length*1000)/10, laneHist};
    }
    return {durMs:Math.round(audio.duration*1000), sr, res};
  })()`);
  console.log(JSON.stringify(out, null, 1));
  console.log('ERRORS', errors.slice(0, 5));
  ws.close();
})();
