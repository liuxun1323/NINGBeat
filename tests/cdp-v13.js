// CDP v1.3 验证：2K/导入入口/Phira 搜索与下载/ESC 设置/命中反馈/2K 渲染
const fs = require('fs');
const path = require('path');
const http = require('http');
const PORT = Number(process.env.CDP_PORT || 9222);
const OUT = path.join(__dirname, 'shots');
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
  if (!targets.length) { console.log('no target'); process.exit(1); }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  const send = (method, params) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params: params || {} })); });
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails || {}; errors.push((d.exception && d.exception.description) || d.text); }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(JSON.stringify(msg.params.args.map((a) => a.value || a.description)));
  });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await send('Page.enable');
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r && r.exceptionDetails) return { __err: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text };
    return r && r.result ? r.result.value : null;
  };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); };
  const t0 = Date.now();
  const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

  await send('Page.reload', { ignoreCache: true });
  await sleep(4200);

  log('diffCards', await ev(`[...document.querySelectorAll('#diff-picker .diff-card')].map(x=>x.dataset.diff).join(',')`));
  log('importBtns', await ev(`!!document.querySelector('#btn-import-chart') && !!document.querySelector('#btn-phira-chart')`));
  log('keys2Row', await ev(`!!document.querySelector('#set-keys2')`));
  log('lySweep', await ev(`!!document.querySelector('#ly-sweep') && !!document.querySelector('#sc-hit') && getComputedStyle(document.querySelector('.sc-reflect')).display`));

  await ev(`document.querySelector('#btn-import-chart').click()`);
  await sleep(500);
  log('ovChartShow', await ev(`document.querySelector('#ov-chart').classList.contains('show')`));
  await shot('v13-chart-lib');

  await ev(`(()=>{const q=document.querySelector('#chart-q');q.value='Whiplash';document.querySelector('#btn-chart-search').click();return 1})()`);
  await sleep(5000);
  log('phiraResults', await ev(`document.querySelectorAll('#chart-list .citem').length`));
  log('firstItem', await ev(`(document.querySelector('#chart-list .citem')||{}).textContent`));
  await shot('v13-phira-list');

  await ev(`document.querySelector('#chart-list .citem').click()`);
  // 下载 40MB 谱面包 + 解包 + 解码音频
  await sleep(30000);
  log('imported', await ev(`(()=>{const s=window.__nin.state;return s.chart&&{notes:s.chart.notes.length,lanes:s.chart.lanes,bpm:s.chart.bpm,dur:Math.round(s.chart.duration),name:s.current&&s.current.name,idx:s.chart.imported}})()`));
  log('stageLanes', await ev(`window.__pulseStage && window.__pulseStage.lanes`));
  await shot('v13-imported-game');
  log('lyricGlass', await ev(`!!document.querySelector('#lyric-stage .ly-glass')`));
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(900);
  log('esc', await ev(`({pause:document.querySelector('#ov-pause').classList.contains('show'),settings:document.querySelector('#ov-settings').classList.contains('show')})`));
  await shot('v13-esc-settings');

  // 关闭设置 → 应该回到暂停层；继续游戏
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(500);
  log('esc2', await ev(`({pause:document.querySelector('#ov-pause').classList.contains('show'),settings:document.querySelector('#ov-settings').classList.contains('show')})`));
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(600);

  // 2K 渲染直接换谱
  const two = await ev(`(()=>{const s=window.__nin.state;if(!window.__pulseStage||!s.buffer)return 'no-stage';const st=window.__pulseStage;st.stop();const notes=[];for(let i=0;i<18;i++)notes.push({t:1+i*0.5,lane:i%2,type:i%5===0?'hold':'tap',dur:i%5===0?0.6:0,a:i%4===0?1:0});const ch={version:3.2,bpm:126,lanes:2,duration:12,notes};st.load({chart:ch,buffer:s.buffer,track:s.current,lyrics:[]});st.begin();return {lanes:st.lanes,keys:st.keysOrder&&st.keysOrder.join('')}})()`);
  log('twoK', two);
  await sleep(2200);
  await shot('v13-2k');

  log('errors', errors.slice(0, 8));
  ws.close();
})();
