'use strict';
/*
 * 局域网联机 + 远程写谱 + pez 导出 验证脚本（B 线）
 * - 独立 CDP 端口隐藏启动一个新 Electron 实例；不杀用户正在运行的旧实例
 * - 以本机局域网 IPv4（非 127.0.0.1）为目标验证配对鉴权 / 搜索 / 远程写谱 / pez 下载
 * - 日志：tests/lan-test.log；最后一行输出 PASS/FAIL 汇总
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const CDP_PORT = 9344;
const LOG = path.join(__dirname, 'lan-test.log');
const EL_LOG = path.join(__dirname, 'lan-test-electron.log');
const PAIR_CODE = '233333';
const SETTINGS_FILE = path.join(process.env.APPDATA || '', 'PULSE', 'settings.json');
const SETTINGS_BAK = path.join(__dirname, '_lan-test-settings.bak');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const steps = [];

function log(line) {
  const stamp = new Date().toISOString();
  fs.appendFileSync(LOG, `[${stamp}] ${line}\n`, 'utf8');
  console.log(line);
}

function record(name, pass, detail) {
  steps.push({ name, pass: !!pass, detail: String(detail || '') });
  log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

async function targets() {
  return fetch(`http://127.0.0.1:${CDP_PORT}/json`).then((r) => r.json());
}

function evalOn(wsUrl, expression, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = 1;
    const timer = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('CDP 求值超时')); }, timeout);
    ws.onopen = () => ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (msg.id !== id) return;
      clearTimeout(timer); ws.close();
      if (msg.error) return reject(new Error(msg.error.message));
      const r = msg.result || {};
      if (r.exceptionDetails) {
        const d = r.exceptionDetails.exception;
        return reject(new Error((d && (d.description || d.value)) || r.exceptionDetails.text || 'JS exception'));
      }
      resolve(r.result && r.result.value);
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP WebSocket 错误')); };
  });
}

async function httpReq(method, url, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (opts.cookie) headers.Cookie = opts.cookie;
  let body = opts.body;
  if (body && typeof body !== 'string') {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers, body, redirect: 'manual' });
  const setCookie = res.headers.get('set-cookie') || '';
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = buf.length ? JSON.parse(buf.toString('utf8')) : null; } catch (_) {}
  return { status: res.status, setCookie, buffer: buf, json,
    notes: res.headers.get('x-nb-notes') || '',
    location: res.headers.get('location') || '' };
}

function localLanIPv4() {
  const nets = os.networkInterfaces();
  const out = [];
  for (const name of Object.keys(nets)) {
    for (const it of nets[name] || []) {
      if (it.family === 'IPv4' && !it.internal) out.push(it.address);
    }
  }
  return out;
}

function parsePairCookie(setCookie) {
  const m = /nb_pair=([^;]+)/.exec(setCookie);
  return m ? decodeURIComponent(m[1]) : '';
}

(async () => {
  fs.writeFileSync(LOG, '', 'utf8');
  log('=== NING Beat 局域网联机测试开始 ===');

  // 1. 备份并改写 settings：开启 LAN，固定配对码
  let bakDone = false;
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      fs.copyFileSync(SETTINGS_FILE, SETTINGS_BAK);
      bakDone = true;
    }
    const settings = bakDone ? JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8').replace(/^\uFEFF/, '')) : {};
    settings.lan = { enabled: true, port: 23333, pairCode: PAIR_CODE };
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings), 'utf8');
    record('settings 写入（lan.enabled=true, pairCode=' + PAIR_CODE + '）', true, SETTINGS_FILE);
  } catch (e) {
    record('settings 写入', false, e.message);
  }

  const elLog = fs.openSync(EL_LOG, 'w');
  let proc = null;
  try {
    // 2. 启动独立 Electron 实例（自带 CDP 端口；不动其它已在运行的进程）
    proc = spawn(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
      ['.', `--remote-debugging-port=${CDP_PORT}`],
      { cwd: ROOT, stdio: ['ignore', elLog, elLog], windowsHide: true });
    log(`electron pid=${proc.pid}`);

    let page = null;
    for (let i = 0; i < 80; i++) {
      try {
        const list = await targets();
        page = list.find((t) => t.type === 'page' && /index\.html|localhost|file:/.test(t.url));
        if (page) break;
      } catch (_) {}
      await sleep(500);
    }
    if (!page) throw new Error('未找到应用页面（CDP target）');
    log(`page: ${page.title} | ${page.url}`);

    // 3. 等待渲染进程与 preload 就绪
    let ready = false;
    for (let i = 0; i < 60; i++) {
      const s = await evalOn(page.webSocketDebuggerUrl,
        'JSON.stringify({ready:document.readyState,pulse:!!window.pulse,lan:!!(window.pulse&&window.pulse.lan)})').catch(() => null);
      if (s) {
        const o = JSON.parse(s);
        if (o.ready === 'complete' && o.pulse && o.lan) { ready = true; break; }
      }
      await sleep(500);
    }
    if (!ready) throw new Error('preload 未就绪');
    record('渲染进程 / preload 就绪', true, 'pulse.lan 可用');

    // 4. 从 loopback 拉 LAN 信息（实际端口 / IP / 配对码 / 设备）
    const infoRaw = await evalOn(page.webSocketDebuggerUrl,
      'window.pulse.lan.info().then(r=>JSON.stringify(r))');
    const info = JSON.parse(infoRaw).data;
    log(`lan info: ${JSON.stringify(info)}`);
    record('GET /api/pair/info（loopback）', !!info.port, `port=${info.port} ips=${(info.ips || []).join(',')}`);

    const lanIps = (info.ips && info.ips.length) ? info.ips : localLanIPv4();
    const ip = lanIps.find((x) => x !== '127.0.0.1') || lanIps[0];
    if (!ip || ip === '127.0.0.1') throw new Error('未取得非 loopback 局域网 IPv4 地址');
    const port = info.port || 23333;
    const base = `http://${ip}:${port}`;
    log(`目标（非 loopback）: ${base}`);

    // 5. 无 cookie 访问受保护接口 → 403
    const rForbid = await httpReq('GET', `${base}/api/search?keywords=aespa&limit=3`);
    record('未配对访问 /api/search → 403', rForbid.status === 403, `status=${rForbid.status}`);

    // 6. /api/pair/check 无凭证 → 401
    const rCheckNo = await httpReq('GET', `${base}/api/pair/check`);
    record('/api/pair/check 无 cookie → 401', rCheckNo.status === 401, `status=${rCheckNo.status}`);

    // 7. 错误配对码 → 401
    const rBad = await httpReq('GET', `${base}/pair?code=000000&next=/game/index.html`);
    record('/pair 错误码 → 401', rBad.status === 401, `status=${rBad.status}`);

    // 8. 正确配对码 → 302 + Set-Cookie
    const rPair = await httpReq('GET', `${base}/pair?code=${PAIR_CODE}&next=/game/index.html`);
    const pairCookie = parsePairCookie(rPair.setCookie);
    record('/pair 正确码 → 302 并下发 nb_pair', rPair.status === 302 && !!pairCookie,
      `status=${rPair.status} cookie=${pairCookie ? 'nb_pair=***' : '缺失'} location=${rPair.location}`);

    // 9. 带 cookie 的 check → 200
    const rCheck = await httpReq('GET', `${base}/api/pair/check`, { cookie: `nb_pair=${pairCookie}` });
    record('/api/pair/check 带 cookie → 200', rCheck.status === 200 && rCheck.json && rCheck.json.ok,
      `status=${rCheck.status} body=${rCheck.buffer.toString('utf8').slice(0, 120)}`);

    // 10. 带 cookie 搜索 → 成功（非 403）
    const rSearch = await httpReq('GET', `${base}/api/search?keywords=aespa&limit=5`, { cookie: `nb_pair=${pairCookie}` });
    const songs = (rSearch.json && (rSearch.json.songs || rSearch.json.result)) || [];
    record('带 cookie 搜索 aespa → 200 且有结果', rSearch.status === 200 && songs.length > 0,
      `status=${rSearch.status} 结果=${songs.length}`);

    // 11. 远程写谱（export:true）
    let jobId = null;
    let pezId = null;
    let jobResult = null;
    if (songs.length) {
      const s0 = songs[0];
      const artist = Array.isArray(s0.artists) ? s0.artists.map((a) => (typeof a === 'string' ? a : a.name)).join(' / ') : (s0.artist || '未知歌手');
      const track = {
        key: 'netease:' + (s0.id || s0.mid || Math.random()),
        kind: 'netease',
        id: s0.id, mid: s0.mid,
        name: s0.name || '未知曲目',
        artist,
        album: s0.album || '',
        cover: s0.pic || s0.cover || '',
        duration: Math.round((s0.duration || 0) / 1000),
        fee: s0.fee || 0,
      };
      log(`写谱曲目: ${track.name} / ${track.artist} (id=${track.id})`);

      const rPost = await httpReq('POST', `${base}/api/remote/chart`, {
        cookie: `nb_pair=${pairCookie}`,
        body: { track, diff: 'hard', refine: false, export: true },
      });
      jobId = rPost.json && rPost.json.jobId;
      record('POST /api/remote/chart 受理', rPost.status === 200 && !!jobId,
        `status=${rPost.status} jobId=${jobId || '—'} body=${rPost.buffer.toString('utf8').slice(0, 160)}`);

      // 12. 轮询任务状态直到 done / error / 超时
      if (jobId) {
        let final = null;
        for (let i = 0; i < 160; i++) {
          await sleep(1500);
          const rJob = await httpReq('GET', `${base}/api/remote/job/${jobId}`, { cookie: `nb_pair=${pairCookie}` });
          const j = rJob.json;
          if (j) {
            final = j;
            log(`job ${jobId}: ${j.status} ${j.progress}% ${j.step || ''}${j.error ? ' err=' + j.error : ''}`);
            if (j.status === 'done' || j.status === 'error') break;
          }
        }
        jobResult = final;
        record('远程写谱任务完成', final && final.status === 'done',
          final ? `status=${final.status} progress=${final.progress}% notes=${final.result && final.result.notes} bpm=${final.result && final.result.bpm}${final.error ? ' error=' + final.error : ''}` : '轮询超时');
        if (final && final.result) pezId = final.result.pezId;
      }

      // 13. 下载 pez 并校验 ZIP 结构 + chart.json / info.yml
      if (pezId) {
        const rPez = await httpReq('GET', `${base}/api/remote/pez/${pezId}`, { cookie: `nb_pair=${pairCookie}` });
        const isZip = rPez.buffer.length > 4 && rPez.buffer[0] === 0x50 && rPez.buffer[1] === 0x4b && rPez.buffer[2] === 0x03 && rPez.buffer[3] === 0x04;
        const names = rPez.buffer.toString('latin1');
        const hasChart = names.includes('chart.json');
        const hasInfo = names.includes('info.yml');
        record('GET /api/remote/pez 下载并校验', rPez.status === 200 && isZip && hasChart && hasInfo,
          `status=${rPez.status} bytes=${rPez.buffer.length} zip=${isZip} chart.json=${hasChart} info.yml=${hasInfo} X-NB-Notes=${rPez.notes}`);
      } else {
        record('GET /api/remote/pez 下载', false, '任务未返回 pezId（可能写谱失败或未导出）');
      }
    } else {
      record('远程写谱（无可用曲目，跳过）', false, '搜索结果为空，无法构造 track；如因未登录 / 网络受限导致，属外部依赖失败');
    }
  } catch (e) {
    record('测试过程异常', false, e.message);
  } finally {
    try { if (proc) proc.kill(); } catch (_) {}
    await sleep(400);
    // 还原 settings
    try {
      if (bakDone) fs.copyFileSync(SETTINGS_BAK, SETTINGS_FILE);
      else if (fs.existsSync(SETTINGS_FILE)) fs.rmSync(SETTINGS_FILE, { force: true });
    } catch (e) { log('还原 settings 失败: ' + e.message); }
    try { fs.rmSync(SETTINGS_BAK, { force: true }); } catch (_) {}
    fs.closeSync(elLog);
  }

  const pass = steps.filter((s) => s.pass).length;
  const fail = steps.length - pass;
  log('=== 汇总: PASS=' + pass + ' FAIL=' + fail + ' 共 ' + steps.length + ' 步 ===');
  process.exitCode = fail > 0 ? 1 : 0;
})();
