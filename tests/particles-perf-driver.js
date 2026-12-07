'use strict';
/* 粒子背景性能实测驱动：本机无头 Edge 直连 CDP，两视口跑 ≥3s 后 dump stats + 截图。
   用法: node tests/particles-perf-driver.js
   产出: tests/particles-perf.txt, tests/shots/phone-c-home-particles.png,
         tests/shots/phone-c-home-particles-1920.png
*/
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const ROOT = path.join(__dirname, '..');
const WWW = path.join(ROOT, 'mobile-www');
const SHOTS = path.join(__dirname, 'shots');
const REPORT = path.join(__dirname, 'particles-perf.txt');
const PAGE_URL = 'file:///' + WWW.replace(/\\/g, '/') + '/index.html?static=1';

const SCENARIOS = [
  { key: 'phone', w: 924, h: 416, scale: 2.6, shot: 'phone-c-home-particles.png' },
  { key: 'desktop', w: 1920, h: 1080, scale: 1, shot: 'phone-c-home-particles-1920.png' }
];

const WARMUP_MS = 3500; // ≥3s

function getJson(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function runScenario(sc, idx) {
  const port = 9300 + idx;
  const profile = path.join(os.tmpdir(), 'nb-edge-prof-' + idx);
  fs.rmSync(profile, { recursive: true, force: true });

  const args = [
    '--headless=new',
    '--remote-debugging-port=' + port,
    '--window-size=' + sc.w + ',' + sc.h,
    '--force-device-scale-factor=' + sc.scale,
    '--user-data-dir=' + profile,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-scrollbars',
    PAGE_URL
  ];

  const proc = spawn(EDGE, args, { stdio: 'ignore', detached: false });
  const result = { sc, target: null, stats: null, viewport: null, errors: [], shot: null };

  try {
    // 等待 CDP 页面目标
    let target = null;
    for (let i = 0; i < 40; i++) {
      try {
        const list = await getJson(port, '/json/list');
        target = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
        if (target) break;
      } catch (e) {}
      await sleep(250);
    }
    if (!target) throw new Error('Edge 页面目标未出现（CDP 端口 ' + port + '）');
    result.target = target.url;

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const send = (method, params) => new Promise((res) => {
      const mid = ++id;
      pending.set(mid, res);
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
    });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails || {};
        const loc = d.url ? (d.url.split('/').pop() + ':' + d.lineNumber + ':' + d.columnNumber) : '';
        result.errors.push(loc + ' ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception'));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        result.errors.push('console: ' + JSON.stringify((msg.params.args || []).map((a) => a.value || a.description)).slice(0, 300));
      }
    });
    await new Promise((r) => ws.addEventListener('open', r));
    await send('Runtime.enable');
    await send('Page.enable');

    // 跑满 ≥3s 再读数
    await sleep(WARMUP_MS);

    const expr = `(() => {
      const c = document.getElementById('bg-particles');
      const s = window.__nbParticles ? window.__nbParticles.stats() : null;
      const data = {
        stats: s,
        innerW: window.innerWidth, innerH: window.innerHeight,
        dpr: window.devicePixelRatio,
        canvasW: c ? c.width : 0, canvasH: c ? c.height : 0,
        cssW: c ? c.style.width : '', cssH: c ? c.style.height : ''
      };
      let el = document.getElementById('perf-report');
      if (!el) { el = document.createElement('div'); el.id = 'perf-report'; el.style.display = 'none'; document.body.appendChild(el); }
      el.textContent = JSON.stringify(data);
      return el.textContent;
    })()`;
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    const data = JSON.parse((r && r.result && r.result.value) || '{}');
    result.stats = data.stats;
    result.viewport = data;

    const shotR = await send('Page.captureScreenshot', { format: 'png' });
    if (shotR && shotR.data) {
      fs.writeFileSync(path.join(SHOTS, sc.shot), Buffer.from(shotR.data, 'base64'));
      result.shot = sc.shot;
    }
    ws.close();
  } finally {
    try { proc.kill(); } catch (e) {}
    try { execSync('taskkill /pid ' + proc.pid + ' /T /F', { stdio: 'ignore' }); } catch (e) {}
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return result;
}

function verdict(stats) {
  if (!stats) return '无 stats（模块未挂载）';
  const ok = stats.fps >= 55 && stats.avgFrameMs <= 8;
  return ok ? '达标（fps≥55 且单帧≤8ms）' : '未达标';
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const results = [];
  for (let i = 0; i < SCENARIOS.length; i++) {
    console.log('--- scenario', SCENARIOS[i].key, SCENARIOS[i].w + 'x' + SCENARIOS[i].h, '@' + SCENARIOS[i].scale);
    results.push(await runScenario(SCENARIOS[i], i));
  }

  const lines = [];
  lines.push('N.I.N.G. BEAT · 粒子背景（#bg-particles）性能实测');
  lines.push('生成时间: ' + new Date().toLocaleString('zh-CN'));
  lines.push('环境: 本机无头 Edge (' + EDGE + '), --headless=new; 页面 mobile-www/index.html?static=1');
  lines.push('目标: 稳定 ≥55fps, 单帧 <8ms; DPR 上限 2; 初始 1200, 自适应下限 300');
  lines.push('口径: 无头 Edge 的 rAF 无垂直同步封顶, fps 读数偏高(不代表真机刷新率); 瓶颈判断以 avgFrameMs(单帧耗时) 为准, 目标 <8ms。');
  lines.push('');

  results.forEach((res, i) => {
    const sc = res.sc, v = res.viewport || {};
    const s = res.stats || {};
    lines.push('[' + (i + 1) + '] 视口 ' + sc.w + '×' + sc.h + ', force-device-scale-factor=' + sc.scale);
    lines.push('  页面上报: innerWidth=' + v.innerW + ' innerHeight=' + v.innerH + ' devicePixelRatio=' + v.dpr);
    lines.push('  canvas 背衬: ' + v.canvasW + '×' + v.canvasH + ' (CSS ' + v.cssW + ' × ' + v.cssH + ')');
    lines.push('  fps: ' + (s.fps == null ? '—' : s.fps));
    lines.push('  avgFrameMs: ' + (s.avgFrameMs == null ? '—' : s.avgFrameMs) + ' ms');
    lines.push('  count: ' + (s.count == null ? '—' : s.count));
    lines.push('  dpr(模块封顶后): ' + (s.dpr == null ? '—' : s.dpr));
    lines.push('  结论: ' + verdict(res.stats));
    if (res.errors.length) lines.push('  页面报错: ' + res.errors.join(' | '));
    lines.push('  截图: tests/shots/' + sc.shot);
    lines.push('');
  });

  // 瓶颈如实说明
  lines.push('说明:');
  results.forEach((res, i) => {
    const s = res.stats;
    if (!s) { lines.push('  [' + (i + 1) + '] 模块未挂载，需排查 particles.js 加载。'); return; }
    if (s.fps < 55 || s.avgFrameMs > 8) {
      lines.push('  [' + (i + 1) + '] 未达标: fps=' + s.fps + ', 单帧=' + s.avgFrameMs + 'ms, count=' + s.count + '。');
      lines.push('         可能瓶颈: 无头环境 SwiftShader 软渲染 / 粒子数偏多 / 单帧 1200 次 arc 填充; 模块已按 <50fps 自动 ×0.8 降密度至最低 300。');
    } else {
      lines.push('  [' + (i + 1) + '] 达标: 帧率与单帧耗时均在目标内。');
    }
  });

  fs.writeFileSync(REPORT, lines.join('\n'), 'utf8');
  console.log('REPORT ->', REPORT);
  console.log(lines.join('\n'));
})().catch((e) => { console.error('ERR', e && e.stack || e); process.exit(1); });
