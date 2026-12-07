// 用新算法重跑 charts 缓存里的旧谱面：
//  1. 扫 %APPDATA%\PULSE\charts\*.json，按文件名反推 track(key) + diff（跳过 import_/undefined/two/stems）
//  2. 通过 CDP 连到 dev 实例（--remote-debugging-port）的游戏页，调用 window.__nbRemoteGenerate 重新生成
//  3. 每谱先跑 refine:true（AI 精修，复用已缓存分轨），再跑 refine:false（纯算法，兜底键）
//  4. 每次调用新建 CDP 连接，避免长连接被回收后一直等超时
// 用法：node tests/regen-charts.mjs [port=9333]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.argv[2] || 9333);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHART_DIR = path.join(process.env.APPDATA, 'PULSE', 'charts');
const LOG_FILE = path.join(HERE, 'regen-charts.log');

function parseJobs() {
  const files = fs.readdirSync(CHART_DIR).filter((f) => f.endsWith('.json'));
  const map = new Map();
  const re = /^(qq|netease)_(.+?)_(easy|normal|hard|expert|two)_(\d+)_\d+(?:_(v[\d_]+))?(_ai1)?$/;
  for (const f of files) {
    if (f.startsWith('stems_')) continue;
    const m = re.exec(f.replace(/\.json$/, ''));
    if (!m || m[3] === 'two') continue;
    const id = m[2];
    const track = m[1] === 'qq'
      ? { kind: 'qq', key: 'qq:' + id, mid: id, id, name: 'QQ ' + id, artist: '' }
      : { kind: 'netease', key: 'netease:' + id, id, name: '网易 ' + id, artist: '' };
    const cur = map.get(track.key) || { track, diffs: new Set() };
    cur.diffs.add(m[3]);
    map.set(track.key, cur);
  }
  return [...map.values()];
}

async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  const page = list.find((t) => t.type === 'page' && /\/game\/index\.html/.test(t.url));
  if (!page) throw new Error('game page not found');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  return ws;
}

function call(ws, expression, timeoutMs) {
  return new Promise((res) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); try { ws.close(); } catch (e) {} res(v); };
    const timer = setTimeout(() => finish({ ok: false, error: 'timeout ' + timeoutMs + 'ms' }), timeoutMs);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      if (msg.result && msg.result.exceptionDetails) {
        const d = msg.result.exceptionDetails;
        return finish({ ok: false, error: 'exc ' + (d.exception && d.exception.description || d.text) });
      }
      finish({ ok: true, value: msg.result && msg.result.result && msg.result.result.value });
    };
    ws.onerror = () => finish({ ok: false, error: 'ws error' });
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
}

async function evaluate(expression, timeoutMs) {
  let ws;
  try { ws = await connect(); } catch (e) { return { ok: false, error: 'connect ' + e.message }; }
  return call(ws, expression, timeoutMs);
}

const log = [];
const out = (s) => { console.log(s); log.push(s); fs.writeFileSync(LOG_FILE, log.join('\n') + '\n'); };

const jobs = parseJobs();
out(`[regen] ${jobs.length} tracks, ${jobs.reduce((n, j) => n + j.diffs.size, 0)} charts`);
const ready = await evaluate('typeof window.__nbRemoteGenerate === "function" && !!window.pulse', 15000);
if (!ready.ok || !ready.value) { out('[regen] page not ready ' + JSON.stringify(ready)); process.exit(2); }

let idx = 0;
for (const { track, diffs } of jobs) {
  for (const diff of diffs) {
    idx++;
    const t0 = Date.now();
    const run = (refine) => evaluate(
      `(async()=>{ try { await window.__nbRemoteGenerate('regen-${idx}', ${JSON.stringify(track)}, '${diff}', { refine: ${refine}, export: false }); return 'ok'; } catch (e) { return 'err:' + (e && e.message || e); } })()`,
      refine ? 240000 : 120000,
    );
    const a = await run(true);
    const b = await run(false);
    out(`[${idx}] ${track.key} ${diff} refine=${a.ok ? a.value : a.error} plain=${b.ok ? b.value : b.error} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}
out('[regen] done');
