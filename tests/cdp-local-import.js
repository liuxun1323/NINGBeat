// CDP：本地 .pez 走 IPC 解包 + 渲染端解析 + 音频可读
const fs = require('fs');
const http = require('http');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (p) => new Promise((res, rej) => { http.get({ host: '127.0.0.1', port: 9222, path: p }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej); });
(async () => {
  const ts = (await getJson('/json/list')).filter((t) => /game\/index/.test(t.url));
  const ws = new WebSocket(ts[0].webSocketDebuggerUrl);
  let id = 0, pending = new Map();
  const send = (m, p) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  const ev = async (x) => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, timeout: 120000 }); if (r.exceptionDetails) return { __err: r.exceptionDetails.exception && r.exceptionDetails.exception.description }; return r.result ? r.result.value : null; };
  await send('Page.reload', { ignoreCache: true });
  await sleep(4200);
  const r = await ev(`(async()=>{
    const p='C:\\\\Users\\\\Administrator\\\\Doubao\\\\chats\\\\2026-12-01\\\\new-chat-1\\\\MRBeat\\\\tests\\\\whiplash.pez';
    const imp=await window.pulse.chart.importFile(p);
    if(!imp.ok) return {error:imp.error};
    const d=imp.data;
    const c4=window.ChartImport.parse(d,4);
    const c2=window.ChartImport.parse(d,2);
    const rf=await window.pulse.local.readFile(d.audioPath);
    return {format:d.format,name:d.name,artist:d.artist,charter:d.charter,level:d.level,
      hasCover:!!d.cover,audioOk:rf.ok,audioBytes:rf.ok?rf.data.byteLength:0,
      c4:{lanes:c4.lanes,notes:c4.notes.length,bpm:c4.bpm,dur:Math.round(c4.duration)},
      c2:{lanes:c2.lanes,notes:c2.notes.length},coverLen:(d.cover||'').length};
  })()`);
  console.log(JSON.stringify(r, null, 1));
  // 命中扫光截图：造歌词 + 触发
  await ev(`(()=>{const ly=document.querySelector('#lyric-stage');ly.classList.remove('empty');const st=document.querySelector('#lyric-stack');st.innerHTML='';['I wanna dance','말해줘 say it back','We go up up up'].forEach((t,i)=>{const d=document.createElement('div');d.className='lyric-line '+(i===1?'cur':i===0?'d1':'d2');d.textContent=t;d.style.top=(i*58-29)+'px';st.appendChild(d)});const sw=document.querySelector('#ly-sweep');sw.animate([{transform:'translateX(-135%) skewX(-14deg)',opacity:0},{opacity:1,offset:.32},{transform:'translateX(135%) skewX(-14deg)',opacity:0}],{duration:420,easing:'cubic-bezier(.16,.84,.26,1)'});ly.classList.add('hit');return 1})()`);
  await sleep(150);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(__dirname + '/shots/final-lyric-sweep.png', Buffer.from(shot.data, 'base64'));
  ws.close();
})();
