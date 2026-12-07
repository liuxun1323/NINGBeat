/* =====================================================================
   writechart-e2e.js — 写谱真链路端到端（无头 Edge，不打包进 APK）。
   起法：node tests/writechart-e2e.js
   1) 本地静态服务：/ → mobile-www，/tests/ → tests，/__qq 同源代理
   2) 离线：decodeAudioData → Worker analyze → PezBuild.build，结果落 DOM
   3) 在线：relay 搜 aespa → songUrl 取流状态（匿名受限如实记录，不伪造）
   4) 截一张写谱进行中截图：tests/shots/phone-c-mineradio-writing.png
   输出：tests/writechart-e2e-result.txt；中间产物 tests/out-pez/
   ===================================================================== */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MOBILE = path.join(ROOT, 'mobile-www');
const TESTS = __dirname;
const OUT_PEZ = path.join(TESTS, 'out-pez');
const SHOTS = path.join(TESTS, 'shots');
const RESULT_TXT = path.join(TESTS, 'writechart-e2e-result.txt');

const PORT = Number(process.env.E2E_PORT || 8911);
const CDP_PORT = Number(process.env.E2E_CDP || 9333);
const EDGE = process.env.EDGE_PATH ||
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.yml': 'text/plain; charset=utf-8'
};

/* ---------------- 本地静态 + QQ 代理 ---------------- */

function resolveStatic(reqPath) {
  let p = decodeURIComponent(reqPath.split('?')[0]);
  if (p.startsWith('/tests/')) {
    const f = path.normalize(path.join(TESTS, p.slice('/tests/'.length)));
    return f.startsWith(TESTS) ? f : null;
  }
  if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(MOBILE, p));
  return f.startsWith(MOBILE) ? f : null;
}

function proxyQq(req, res) {
  const parsed = new URL(req.url, 'http://127.0.0.1');
  const target = parsed.searchParams.get('u');
  const hB64 = parsed.searchParams.get('h') || '';
  let targetUrl;
  try { targetUrl = new URL(target); } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'invalid url' })); return;
  }
  if (!/^https?:$/.test(targetUrl.protocol)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'only http/https allowed' })); return;
  }
  let headers = {};
  try { if (hB64) headers = JSON.parse(Buffer.from(hB64, 'base64').toString('utf-8')) || {}; } catch (e) { headers = {}; }
  headers['Referer'] = headers['Referer'] || 'https://y.qq.com/';
  headers['User-Agent'] = headers['User-Agent'] ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  delete headers['Host'];

  const lib = targetUrl.protocol === 'https:' ? https : http;
  const upstream = lib.request(targetUrl, { method: req.method || 'GET', headers }, (up) => {
    res.writeHead(up.statusCode || 502, {
      'Content-Type': up.headers['content-type'] || 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*'
    });
    up.pipe(res);
  });
  upstream.on('error', (e) => {
    res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ error: e.message }));
  });
  upstream.setTimeout(15000, () => upstream.destroy());
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (chunks.length) upstream.write(Buffer.concat(chunks));
    upstream.end();
  });
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  if (req.url.startsWith('/__qq')) { proxyQq(req, res); return; }
  const file = resolveStatic(req.url);
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404'); return;
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

/* ---------------- CDP 客户端（无第三方依赖） ---------------- */

function httpJson(p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: CDP_PORT, path: p }, (r) => {
      let b = '';
      r.on('data', (d) => (b += d));
      r.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

function cdpConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({
      send(method, params) {
        return new Promise((res) => {
          const mid = ++id;
          pending.set(mid, res);
          ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
        });
      },
      close() { try { ws.close(); } catch (e) {} }
    }));
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
    });
    ws.addEventListener('error', reject);
  });
}

async function waitTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await httpJson('/json/list');
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch (e) { /* retry */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('CDP target not found');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evaluate(cdp, expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  return r && r.result ? r.result.value : null;
}

async function main() {
  fs.mkdirSync(OUT_PEZ, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });

  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  console.log('[e2e] server http://127.0.0.1:' + PORT);

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-edge-'));
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars',
    '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + profile,
    'about:blank'
  ], { stdio: 'ignore' });

  let cdp;
  try {
    const target = await waitTarget();
    cdp = await cdpConnect(target.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    /* ---------- 1. 离线 + 在线：e2e 测试页 ---------- */
    await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/tests/e2e-writechart.html' });

    let resultText = 'PENDING';
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      resultText = await evaluate(cdp, "document.getElementById('result') ? document.getElementById('result').textContent : 'NO_RESULT'");
      if (resultText && resultText !== 'PENDING') break;
    }

    let R = { offline: {}, online: {} };
    try { R = JSON.parse(resultText); } catch (e) { R = { parseError: String(e), raw: String(resultText).slice(0, 2000) }; }

    // 持久化谱面包，供 pez-verify.js 解包校验
    if (R.offline && R.offline.chartJsonBytes != null) {
      const files = await evaluate(cdp, `(() => {
        const j = document.getElementById('chart-json');
        const y = document.getElementById('info-yml');
        return JSON.stringify({ chartJson: j ? j.textContent : '', infoYml: y ? y.textContent : '' });
      })()`);
      const f = JSON.parse(files);
      if (f.chartJson) fs.writeFileSync(path.join(OUT_PEZ, 'chart.json'), f.chartJson, 'utf8');
      if (f.infoYml) fs.writeFileSync(path.join(OUT_PEZ, 'info.yml'), f.infoYml, 'utf8');
    }

    /* ---------- 2. 写谱进行中截图（真实链路，素材走本地离线 mp3） ---------- */
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 924, height: 416, deviceScaleFactor: 2.6, mobile: false });
    await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/index.html?screen=mineradio&static=1' });
    await sleep(1500);

    const boot = await evaluate(cdp, `(() => {
      const t = { id: 'e2e-write', name: 'E2E Offline Demo', artist: 'E2E', vip: false, cover: '' };
      if (!window.__nbDebug) return 'no-debug-hook';
      const list = __nbDebug.tracks();
      list.length = 0; // 仅保留演示曲目，保证写谱行在视口内可见
      list.push(t);
      if (window.QQApi) {
        QQApi.search = async () => [];
        QQApi.songUrl = async () => ({ url: '/tests/out-chart/7509410307467324.mp3', playable: true, vip: false });
        QQApi.lyric = async () => '';
      }
      __nbDebug.writeChart(t);
      return 'started';
    })()`);
    console.log('[e2e] writing boot:', boot);

    let shotTaken = false;
    for (let i = 0; i < 60; i++) {
      await sleep(300);
      const state = await evaluate(cdp, `(() => {
        const row = document.querySelector('.mr-card[data-id="e2e-write"]');
        if (!row) return { row: false };
        const text = row.querySelector('.mr-progress-text');
        const bar = row.querySelector('.mr-progress i');
        return { row: true, label: text ? text.textContent : '', width: bar ? bar.style.width : '', job: __nbDebug.job() ? __nbDebug.job().phase : null };
      })()`);
      if (state && state.row && state.label && state.width && state.width !== '0%') {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        if (shot && shot.data) {
          fs.writeFileSync(path.join(SHOTS, 'phone-c-mineradio-writing.png'), Buffer.from(shot.data, 'base64'));
          shotTaken = true;
        }
        console.log('[e2e] writing shot:', state.label, state.width);
        break;
      }
    }
    if (!shotTaken) console.log('[e2e] WARN: writing screenshot not captured');

    // 写谱完成后：同一行变为「开打」按钮，截第二张
    let doneTaken = false;
    for (let i = 0; i < 60; i++) {
      await sleep(300);
      const doneState = await evaluate(cdp, `(() => {
        const row = document.querySelector('.mr-card[data-id="e2e-write"]');
        if (!row) return { row: false };
        const btn = row.querySelector('.mr-btn');
        return { row: true, btn: btn ? btn.textContent : '' };
      })()`);
      if (doneState && doneState.row && doneState.btn === '开打') {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        if (shot && shot.data) {
          fs.writeFileSync(path.join(SHOTS, 'phone-c-mineradio-done.png'), Buffer.from(shot.data, 'base64'));
          doneTaken = true;
        }
        console.log('[e2e] done shot: 开打');
        break;
      }
    }
    if (!doneTaken) console.log('[e2e] WARN: done screenshot not captured');

    /* ---------- 3. 结果落盘 ---------- */
    const lines = [];
    lines.push('==== NINGBeat 写谱链路端到端实测（' + new Date().toISOString() + '）====');
    lines.push('');
    lines.push('[离线段] decodeAudioData → Worker analyze → PezBuild.build');
    const o = R.offline || {};
    lines.push('  输入字节数      : ' + (o.bytes ?? 'N/A'));
    lines.push('  sampleRate      : ' + (o.sampleRate ?? 'N/A'));
    lines.push('  声道数          : ' + (o.channels ?? 'N/A'));
    lines.push('  时长(s)         : ' + (o.duration ?? 'N/A'));
    lines.push('  解码耗时(ms)    : ' + (o.decodeMs ?? 'N/A'));
    lines.push('  分析耗时(ms)    : ' + (o.analyzeMs ?? 'N/A'));
    lines.push('  引擎 note 数    : ' + (o.noteCount ?? 'N/A'));
    lines.push('  RPE note 数     : ' + (o.rpeNoteCount ?? 'N/A'));
    lines.push('  BPM             : ' + (o.bpm ?? 'N/A'));
    lines.push('  输出时长(s)     : ' + (o.durationOut ?? 'N/A'));
    lines.push('  chartJson 字节  : ' + (o.chartJsonBytes ?? 'N/A'));
    lines.push('  进度 label      : ' + (o.label ?? 'N/A'));
    lines.push('  总耗时(ms)      : ' + (o.totalMs ?? 'N/A'));
    if (o.error) lines.push('  错误            : ' + o.error);
    lines.push('');
    lines.push('[在线段] relay 搜 aespa → songUrl 取流');
    const n = R.online || {};
    lines.push('  搜索结果数      : ' + (n.trackCount ?? 'N/A'));
    if (n.firstTrack) lines.push('  首曲            : ' + JSON.stringify(n.firstTrack));
    lines.push('  取流状态        : ' + (n.urlState ?? 'N/A'));
    lines.push('  reason          : ' + (n.reason ?? 'N/A'));
    lines.push('  message         : ' + (n.message ?? 'N/A'));
    lines.push('  qqCode          : ' + (n.code ?? 'N/A'));
    lines.push('  url 前缀        : ' + (n.urlPrefix || '(空)'));
    if (n.error) lines.push('  错误            : ' + n.error);
    lines.push('');
    lines.push('[截图-进行中] ' + (shotTaken ? 'tests/shots/phone-c-mineradio-writing.png' : '未捕获'));
    lines.push('[截图-完成]   ' + (doneTaken ? 'tests/shots/phone-c-mineradio-done.png' : '未捕获'));
    fs.writeFileSync(RESULT_TXT, lines.join('\n'), 'utf8');
    console.log('[e2e] result -> ' + RESULT_TXT);
  } finally {
    try { edge.kill(); } catch (e) {}
    server.close();
  }
}

main().catch((e) => {
  console.error('[e2e] FATAL', e && e.message ? e.message : e);
  try { server.close(); } catch (x) {}
  process.exit(1);
});
