'use strict';
/* 开发用：无窗口方式加载 server.js 并开启局域网联机（不启动 Electron，不影响用户正在运行的打包版）
   用法：node tests/lan-server-dev.js            （日志 tests/lan-server-dev.log）
   行为：读写 %APPDATA%\PULSE\settings.json 的 lan 字段（与 main-game.js readSettingsLan 同逻辑），
         loopback 随机端口 + 0.0.0.0:23333（占用则 +1），打印 /api/pair/info 结果后常驻。
*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SETTINGS_FILE = path.join(process.env.APPDATA || path.join(process.env.USERPROFILE, 'AppData', 'Roaming'), 'PULSE', 'settings.json');
const LOG = path.join(__dirname, 'lan-server-dev.log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function log(line) {
  const s = `[${new Date().toISOString()}] ${line}`;
  fs.appendFileSync(LOG, s + '\n');
  console.log(s);
}
function defaultPairCode() { return String(Math.floor(100000 + Math.random() * 900000)); }
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || d; } catch (_) { return d; } }
function writeJson(f, o) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(o, null, 2));
}

(async () => {
  fs.writeFileSync(LOG, '');
  const s = readJson(SETTINGS_FILE, {});
  const lan = Object.assign({ enabled: false, port: 23333, pairCode: '' }, s.lan || {});
  if (!/^\d{6}$/.test(String(lan.pairCode || ''))) lan.pairCode = defaultPairCode();
  lan.enabled = true;
  lan.port = 23333;
  s.lan = lan;
  writeJson(SETTINGS_FILE, s);
  log(`settings written: ${SETTINGS_FILE} lan=${JSON.stringify(lan)}`);

  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  const server = require(path.join(ROOT, 'server.js'));
  server.lan.setPairCode(lan.pairCode);
  server.remote.hooks.dispatch = (job) => {
    try { server.remote.setDone(job.id, { ok: false, error: '桌面渲染进程未连接（lan-server-dev 无窗口模式，无法写谱）' }); } catch (e) { log('dispatch fail ' + e.message); }
  };
  server.remote.hooks.onFirstPair = (dev) => log('first pair ' + JSON.stringify(dev));

  let actual = null;
  for (let i = 0; i < 40 && !server.listening; i++) await sleep(250);
  actual = await server.lan.enable(lan.port);
  const info = server.lan.getInfo();
  log(`lan listening 0.0.0.0:${actual}  loopback port=${server.address() && server.address().port}`);
  log('PAIR_INFO ' + JSON.stringify(info));

  process.on('SIGINT', () => { try { server.lan.disable(); server.close(); } catch (_) {} process.exit(0); });
  process.on('SIGTERM', () => { try { server.lan.disable(); server.close(); } catch (_) {} process.exit(0); });
  setInterval(() => {}, 1 << 30);
})().catch((e) => { log('FATAL ' + (e && e.stack || e)); process.exit(1); });
