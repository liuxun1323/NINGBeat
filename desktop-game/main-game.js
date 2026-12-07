// ====================================================================
//  N.I.N.G. Beat · Necessary Idol Note Game —— Electron 主进程
//  音源后端复用 Mineradio (GPL-3.0) 的 server.js，游戏前端在 public/game
// ====================================================================
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, protocol, session, screen, net } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const fsp = fs.promises;
const { Readable } = require('stream');
const { spawn: cpSpawn, spawnSync: cpSpawnSync } = require('child_process');
const { exportChartDir, exportPez } = require('../tools/phira-export');

// 自定义背景协议：pulse-bg://file/<encodeURIComponent(path)>（只允许读取用户数据目录下的 bg/）
protocol.registerSchemesAsPrivileged([{
  scheme: 'pulse-bg',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true },
}]);

// 沿用旧版 PULSE 的用户数据目录（设置 / 谱面缓存 / 记录不丢）
app.setPath('userData', path.join(app.getPath('appData'), 'PULSE'));
app.setName('N.I.N.G. Beat');

// 音频解码 / 自动播放策略
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// 白屏修复：Phira 内核用经典 OpenGL（WGL + SwapBuffers）以跨进程 SetParent 方式嵌入，
// Electron 默认 DirectComposition 合成不会把跨进程 GL 子窗口纳入 DComp 可视树 → 对局区域全白。
// 追加该开关让宿主走传统 GDI 重定向合成路径，子窗口像素才能正常显示。
app.commandLine.appendSwitch('disable-direct-composition');

let win = null;
let serverPort = 0;
let serverStarted = false;
let phiraProc = null;
let phiraChartDir = null;

/* ---------------- Phira 判定内核：嵌入当前窗口 ---------------- */
// Chromium 的 DirectComposition 子窗口会盖在原生子窗口之上，
// 进对局时把它藏起来，退出时再恢复。
function setChromiumSurface(visible) {
  if (process.platform !== 'win32') return;
  const script = path.join(__dirname, '..', 'tools', 'phira-window.ps1');
  if (!fs.existsSync(script)) return;
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', visible ? 'show' : 'hide'];
  // 沙箱启动器（如豆包）继承的 PATH 可能不含 System32\WindowsPowerShell → 裸名 powershell 会 ENOENT，
  // 导致 Phira 退出后 Chromium 表面无法恢复而白屏。绝对路径兜底。
  const psCandidates = [
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'powershell',
  ];
  const exe = psCandidates.find((p) => p === 'powershell' || fs.existsSync(p));
  try {
    const child = cpSpawn(exe || 'powershell', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('close', (code) => logLine('phira-window ' + (visible ? 'show' : 'hide') + ' code=' + code + ' ' + out.trim()));
    child.on('error', (e) => logLine('phira-window spawn error ' + e.message));
  } catch (e) {
    logLine('phira-window throw ' + e.message);
  }
}function phiraRoot() {
  if (!app.isPackaged) {
    return path.join(__dirname, '..', '.phira-ref', 'phira-main', 'target', 'release');
  }
  // 打包后：把 exe + assets 铺到用户目录，保证 data（谱库/配置）可写
  const dst = path.join(app.getPath('userData'), 'phira');
  const src = path.join(process.resourcesPath, 'phira');
  const stampFile = path.join(dst, '.seed');
  const srcStamp = path.join(src, '.seed');
  let need = !fs.existsSync(path.join(dst, 'phira-main.exe'));
  if (!need && fs.existsSync(srcStamp)) {
    try {
      need = fs.readFileSync(stampFile, 'utf8') !== fs.readFileSync(srcStamp, 'utf8');
    } catch (e) { need = true; }
  }
  if (need && fs.existsSync(src)) {
    try {
      fs.mkdirSync(dst, { recursive: true });
      fs.cpSync(src, dst, { recursive: true, force: true });
      logLine('phira seeded to ' + dst);
    } catch (e) {
      logLine('phira seed failed ' + e.message);
    }
  }
  return dst;
}

function phiraWindowRect() {
  let w = 1280;
  let h = 720;
  try {
    const s = win.getContentSize();
    w = s[0] || w;
    h = s[1] || h;
  } catch (e) {}
  let scale = 1;
  try {
    if (win) scale = screen.getDisplayMatching(win.getBounds()).scaleFactor || 1;
  } catch (e) {}
  return [0, 0, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
}

function phiraParentHandle() {
  const buf = win.getNativeWindowHandle();
  if (!buf || !buf.length) throw new Error('无法取得窗口句柄');
  // Windows x64 返回 8 字节 HWND；x86 回退到 4 字节
  if (buf.length >= 8) return buf.readBigUInt64LE(0).toString();
  return String(buf.readUInt32LE(0));
}

function writePcmWav(channels, sampleRate) {
  const list = (channels || []).map((c) => Float32Array.from(c));
  if (!list.length) throw new Error('没有音频通道');
  const frames = list[0].length;
  const chCount = list.length;
  const dataLen = frames * chCount * 2;
  const buf = Buffer.alloc(44 + dataLen);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(chCount, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * chCount * 2, 28);
  buf.writeUInt16LE(chCount * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataLen, 40);
  let o = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < chCount; c++) {
      let v = list[c][i] || 0;
      v = Math.max(-1, Math.min(1, v));
      buf.writeInt16LE(Math.round(v * 32767), o);
      o += 2;
    }
  }
  const dir = path.join(app.getPath('temp'), 'ningbeat-phira');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'audio-' + Date.now().toString(36) + '.wav');
  fs.writeFileSync(file, buf);
  return file;
}

/* 远端曲绘落地成本地文件：Phira 的加载界面只认本地图片 */
async function cacheCover(url) {
  if (!url || typeof url !== 'string') return null;
  const dir = path.join(app.getPath('temp'), 'ningbeat-phira');
  fs.mkdirSync(dir, { recursive: true });
  try {
    if (/^data:image\//i.test(url)) {
      const m = /^data:image\/([a-z0-9+]+);base64,(.*)$/i.exec(url);
      if (!m) return null;
      const ext = m[1].toLowerCase().includes('jpeg') ? 'jpg' : m[1].replace(/[^a-z]/g, '') || 'png';
      const file = path.join(dir, 'cover-' + Date.now().toString(36) + '.' + ext);
      fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
      return file;
    }
    if (!/^https?:/i.test(url)) return null;
    const res = await net.fetch(url, { cache: 'force-cache' });
    if (!res || !res.ok) return null;
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const ext = type.includes('jpeg') ? 'jpg' : type.includes('webp') ? 'webp' : type.includes('png') ? 'png' : 'jpg';
    const file = path.join(dir, 'cover-' + Date.now().toString(36) + '.' + ext);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    return file;
  } catch (e) {
    logLine('cover cache failed ' + e.message);
    return null;
  }
}

function killPhira() {
  const proc = phiraProc;
  phiraProc = null;
  if (proc && proc.pid) {
    try { cpSpawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }); } catch (e) {}
  }
}

async function launchPhira(payload) {
  const root = phiraRoot();
  const exe = path.join(root, 'phira-main.exe');
  if (!fs.existsSync(exe)) throw new Error('找不到 Phira 内核：' + exe);
  if (!payload || (!payload.chart && !payload.chartDir)) throw new Error('缺少谱面数据');
  if (!payload.audioPath || !fs.existsSync(payload.audioPath)) throw new Error('找不到音频文件');
  let coverPath = payload.coverPath;
  if (!coverPath || !fs.existsSync(coverPath)) coverPath = await cacheCover(payload.coverUrl);
  if (!coverPath) coverPath = path.join(__dirname, '..', 'public', 'game', 'assets', 'cover-default.jpg');
  if (!fs.existsSync(coverPath)) throw new Error('找不到曲绘文件');

  killPhira();
  if (phiraChartDir) {
    try { fs.rmSync(phiraChartDir, { recursive: true, force: true }); } catch (e) {}
  }
  phiraChartDir = null;
  let notes = 0;
  let tempChartDir = false;
  if (payload.chartDir) {
    // 直接使用现成的谱面目录（Phira 原生格式），用于导入社区谱 / 调试
    phiraChartDir = payload.chartDir;
  } else {
    tempChartDir = true;
    phiraChartDir = path.join(app.getPath('temp'), 'ningbeat-phira', 'chart-' + Date.now().toString(36));
    fs.mkdirSync(phiraChartDir, { recursive: true });

    const out = exportChartDir({
      chart: payload.chart,
      audioPath: payload.audioPath,
      coverPath,
      dir: phiraChartDir,
      diff: payload.diff || 'normal',
      name: payload.name || 'NING Beat AI',
      artist: payload.artist || 'Unknown',
      charter: payload.charter || 'NING Beat AI',
      audioName: 'song' + (path.extname(payload.audioPath) || '.mp3'),
      coverName: 'cover' + (path.extname(coverPath) || '.png'),
    });
    notes = out.notes;
  }

  const rect = phiraWindowRect();
  const parent = phiraParentHandle();
  // 成绩回传文件：Phira 在对局结束/中途退出时写入 PlayResult JSON，进程退出后这里读取并回传渲染进程
  const resultPath = path.join(app.getPath('temp'), 'ningbeat-phira', 'result-' + Date.now().toString(36) + '.json');
  try { fs.mkdirSync(path.dirname(resultPath), { recursive: true }); fs.rmSync(resultPath, { force: true }); } catch (e) {}
  // 3D 悬浮歌词：Phira 内核内渲染，传 [{t,end,text}] 的 JSON 文件路径（无歌词则不传）
  let lyricsPath = '';
  if (Array.isArray(payload.lyrics) && payload.lyrics.length) {
    const list = payload.lyrics
      .filter((l) => l && typeof l.text === 'string' && l.text.trim() && Number.isFinite(l.t) && Number.isFinite(l.end))
      .map((l) => ({ t: +l.t, end: +l.end, text: String(l.text).trim() }));
    if (list.length) {
      lyricsPath = path.join(phiraChartDir, 'lyrics.json');
      try { fs.writeFileSync(lyricsPath, JSON.stringify(list), 'utf8'); } catch (e) { lyricsPath = ''; }
    }
  }
  const env = Object.assign({}, process.env, {
    NINGBEAT_PARENT_HWND: parent,
    NINGBEAT_EMBED_RECT: rect.join(','),
    NINGBEAT_CHART: phiraChartDir,
    NINGBEAT_SKIN: '1',
    NINGBEAT_AUTOPLAY: payload.autoplay ? '1' : '0',
    NINGBEAT_WINDOW_TITLE: 'NING Beat Game',
    NINGBEAT_RESULT: resultPath,
  });
  if (lyricsPath) env.NINGBEAT_LYRICS = lyricsPath;

  const proc = cpSpawn(exe, [], {
    cwd: root,
    env,
    windowsHide: true,
    stdio: 'ignore',
    detached: false,
  });
  phiraProc = proc;
  const startedAt = Date.now();
  // Chromium 表面的隐藏由 Phira 在挂上子窗口后自己完成（z 序管不住 DComp），
  // 退出时这里负责恢复。
  proc.on('exit', (code, signal) => {
    const wasCurrent = phiraProc === proc;
    if (wasCurrent) phiraProc = null;
    // 读取 Phira 写回的成绩（没有则表示异常退出/被杀）
    let result = null;
    try {
      if (fs.existsSync(resultPath)) {
        result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
        fs.rmSync(resultPath, { force: true });
      }
    } catch (e) { logLine('read phira result failed ' + e.message); }
    const durMs = Date.now() - startedAt;
    logLine(`phira exited pid=${proc.pid} code=${code} signal=${signal || '-'} wasCurrent=${wasCurrent} result=${result ? 'yes' : 'no'} dur=${durMs}ms`);
    // 连开两局时，旧进程的退出事件晚于新进程启动；此时不能把 Chromium 表面翻回来，
    // 否则会盖住新一局。只有"当前没有新进程"才恢复宿主画面。
    if (wasCurrent && win && !win.isDestroyed()) {
      setChromiumSurface(true);
      try { win.focus(); } catch (e) {}
      try { win.webContents.invalidate(); } catch (e) {}
      win.webContents.send('phira:ended', { code, result });
    }
    // 清掉本次对局的临时谱面目录与 WAV，避免 Temp 越堆越大（用户自带目录不动）
    try {
      if (wasCurrent && tempChartDir && phiraChartDir) fs.rmSync(phiraChartDir, { recursive: true, force: true });
    } catch (e) {}
    if (wasCurrent) phiraChartDir = null;
  });
  logLine('phira launched pid=' + proc.pid + ' notes=' + notes + ' dir=' + phiraChartDir);
  return { pid: proc.pid, notes, dir: phiraChartDir };
}


function defaultPairCode() { return String(Math.floor(100000 + Math.random() * 900000)); }
async function readSettingsLan() {
  const s = await readJson(SETTINGS_FILE(), {});
  const lan = Object.assign({ enabled: false, port: 23333, pairCode: '' }, s.lan || {});
  if (!/^\d{6}$/.test(String(lan.pairCode || ''))) lan.pairCode = defaultPairCode();
  const p = Number(lan.port);
  if (!Number.isFinite(p) || p < 1024 || p > 65535) lan.port = 23333;
  s.lan = lan;
  await writeJson(SETTINGS_FILE(), s);
  return lan;
}

async function startServer() {
  if (serverStarted) return serverPort;
  const lan = await readSettingsLan();
  process.env.PORT = '0';           // 随机空闲端口
  process.env.HOST = '127.0.0.1';
  // server.js 在 require 时开始监听（异步），需等待 listening 才能拿到真实端口
  const server = require('../server.js');
  serverState = server;
  server.lan.setPairCode(lan.pairCode);
  if (lan.enabled) {
    try { await server.lan.enable(lan.port); } catch (e) { logLine('lan listen fail ' + (e && e.message)); }
  }
  // 远程写谱：主进程把排队任务派给渲染进程；首次配对成功通知桌面 toast
  server.remote.hooks.dispatch = (job) => {
    if (win && !win.isDestroyed()) win.webContents.send('remote:job', { jobId: job.id, track: job.track, diff: job.diff, refine: job.refine, export: job.export });
  };
  server.remote.hooks.onFirstPair = (dev) => {
    if (win && !win.isDestroyed()) win.webContents.send('remote:paired', dev);
  };
  await new Promise((resolve, reject) => {
    if (server.listening) return resolve();
    const t = setTimeout(() => reject(new Error('server listen timeout')), 15000);
    server.once('listening', () => { clearTimeout(t); resolve(); });
    server.once('error', (e) => { clearTimeout(t); reject(e); });
  });
  const addr = server.address();
  serverPort = (addr && addr.port) || 3000;
  serverStarted = true;
  return serverPort;
}
let serverState = null;

const USER_DIR = () => app.getPath('userData');

function logLine(msg) {
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'pulse.log'),
      `[${new Date().toISOString()}] ${msg}\n`, 'utf8');
  } catch (e) {}
}
const LIB_FILE = () => path.join(USER_DIR(), 'local-library.json');
const SETTINGS_FILE = () => path.join(USER_DIR(), 'settings.json');
const CHART_DIR = () => path.join(USER_DIR(), 'charts');

const AUDIO_EXT = ['.mp3', '.flac', '.m4a', '.wav', '.ogg', '.aac', '.opus', '.wma'];

async function ensureDirs() {
  await fsp.mkdir(CHART_DIR(), { recursive: true }).catch(() => {});
}

/* ---------------- 本地音乐扫描 ---------------- */
async function walkAudio(root, out, limit = 4000, depth = 0) {
  if (out.length >= limit || depth > 6) return;
  let entries = [];
  try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (out.length >= limit) return;
    const p = path.join(root, e.name);
    if (e.isDirectory()) {
      if (e.name.startsWith('.' ) || e.name === 'node_modules') continue;
      await walkAudio(p, out, limit, depth + 1);
    } else if (AUDIO_EXT.includes(path.extname(e.name).toLowerCase())) {
      out.push(p);
    }
  }
}

async function readAudioMeta(file) {
  const base = {
    path: file,
    name: path.basename(file),
    title: path.basename(file, path.extname(file)),
    artist: '未知歌手',
    album: '',
    duration: 0,
    cover: '',
    hasLyric: false,
    size: 0,
  };
  try {
    const st = await fsp.stat(file);
    base.size = st.size;
  } catch {}
  try {
    const mm = require('music-metadata');
    const meta = await mm.parseFile(file, { duration: false, skipCovers: false });
    const c = meta.common || {};
    if (c.title) base.title = c.title;
    if (c.artist) base.artist = c.artist;
    if (c.album) base.album = c.album;
    base.duration = (meta.format && meta.format.duration) || 0;
    const pic = (c.picture && c.picture[0]) || null;
    if (pic && pic.data) {
      const b64 = Buffer.from(pic.data).toString('base64');
      base.cover = `data:${pic.format || 'image/jpeg'};base64,${b64}`;
    } else if (pic && pic.data === undefined) {}
    const lyr = c.lyrics;
    const lyrText = Array.isArray(lyr) ? lyr.join('\n') : (typeof lyr === 'string' ? lyr : '');
    if (lyrText && /\[\d{1,2}:\d{2}/.test(lyrText)) { base.lyric = lyrText; base.hasLyric = true; }
  } catch {}
  return base;
}

/* ---------------- 设置 / 曲库持久化 ---------------- */
async function readJson(file, fallback) {
  try { return JSON.parse(String(await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/, '')); } catch { return fallback; }
}
async function writeJson(file, data) {
  try { await fsp.writeFile(file, JSON.stringify(data), 'utf8'); } catch {}
}

/* ---------------- 窗口 ---------------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#08090B',
    frame: false,
    show: false,
    title: 'N.I.N.G. Beat · Necessary Idol Note Game',
    webPreferences: {
      preload: path.join(__dirname, 'game-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      webSecurity: true,
    },
  });

  Menu.setApplicationMenu(null);
  win.loadURL(`http://127.0.0.1:${serverPort}/game/index.html`);
  win.webContents.on('did-finish-load', () => logLine('window loaded on port ' + serverPort));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => logLine('LOAD FAIL ' + code + ' ' + desc + ' ' + url));
  win.webContents.on('render-process-gone', (_e, d) => logLine('RENDER GONE ' + JSON.stringify(d)));
  win.once('ready-to-show', () => { win.show(); });
  win.on('closed', () => { win = null; killPhira(); });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

/* ---------------- IPC ---------------- */
function ok(data) { return { ok: true, data }; }
function fail(msg) { return { ok: false, error: String(msg) }; }

ipcMain.handle('app:info', () => ok({ version: app.getVersion(), port: serverPort, userData: USER_DIR() }));

ipcMain.handle('win:minimize', () => { win && win.minimize(); });
ipcMain.handle('win:toggle-max', () => {
  if (!win) return;
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
});
ipcMain.handle('win:close', () => { win && win.close(); });
ipcMain.handle('win:is-max', () => (win ? win.isMaximized() : false));
ipcMain.handle('win:set-fullscreen', (_e, on) => {
  if (!win) return ok(false);
  win.setFullScreen(!!on);
  return ok(win.isFullScreen());
});
ipcMain.handle('win:is-fullscreen', () => ok(win ? win.isFullScreen() : false));
ipcMain.handle('win:set-size', (_e, w, h) => {
  if (!win) return ok(false);
  const width = Math.max(1120, Number(w) || 1440);
  const height = Math.max(700, Number(h) || 900);
  if (win.isFullScreen()) win.setFullScreen(false);
  if (win.isMaximized()) win.unmaximize();
  win.setContentSize(width, height);
  win.center();
  return ok(true);
});
ipcMain.handle('win:set-title', (_e, t) => { if (win) win.setTitle(String(t || 'N.I.N.G. Beat')); return ok(true); });

ipcMain.handle('phira:launch', async (_e, payload) => {
  try { return ok(await launchPhira(payload)); } catch (e) { return fail(e && e.message ? e.message : e); }
});
ipcMain.handle('phira:stop', () => { killPhira(); return ok(true); });
ipcMain.handle('phira:info', () => ok({ running: !!(phiraProc && phiraProc.pid), root: phiraRoot() }));
ipcMain.handle('phira:write-wav', (_e, payload) => {
  try {
    if (!payload || !payload.channels || !payload.sampleRate) throw new Error('缺少音频数据');
    return ok({ path: writePcmWav(payload.channels, Number(payload.sampleRate) || 44100) });
  } catch (e) { return fail(e && e.message ? e.message : e); }
});

ipcMain.handle('settings:get', async () => ok(await readJson(SETTINGS_FILE(), {})));
ipcMain.handle('settings:set', async (_e, s) => {
  await writeJson(SETTINGS_FILE(), s);
  try {
    if (serverState && serverState.lan && s && s.lan) {
      const cur = serverState.lan.getInfo();
      if (!!s.lan.enabled !== !!cur.enabled) {
        if (s.lan.enabled) await serverState.lan.enable(s.lan.port || 23333);
        else serverState.lan.disable();
      }
      serverState.lan.setPairCode(s.lan.pairCode || '');
    }
  } catch (e) { logLine('lan sync fail ' + (e && e.message)); }
  return ok(true);
});

/* ---------------- 局域网联机 / 远程写谱 ---------------- */
ipcMain.handle('remote:progress', (_e, jobId, progress, step) => {
  if (serverState && serverState.remote) serverState.remote.setProgress(jobId, progress, step);
  return ok(true);
});
ipcMain.handle('remote:done', (_e, jobId, payload) => {
  if (serverState && serverState.remote) serverState.remote.setDone(jobId, payload);
  return ok(true);
});

ipcMain.handle('phira:export-pez', async (_e, payload) => {
  try {
    if (!payload || !payload.chart) throw new Error('缺少谱面数据');
    if (!payload.audioPath || !fs.existsSync(payload.audioPath)) throw new Error('找不到音频文件');
    const id = String(payload.jobId || ('pez_' + Date.now().toString(36)));
    const dir = path.join(app.getPath('temp'), 'ningbeat-phira', 'remote');
    await fsp.mkdir(dir, { recursive: true });
    const outPath = path.join(dir, id + '.pez');
    let coverPath = payload.coverPath;
    if (!coverPath || !fs.existsSync(coverPath)) coverPath = await cacheCover(payload.coverUrl);
    if (!coverPath) coverPath = path.join(__dirname, '..', 'public', 'game', 'assets', 'cover-default.jpg');
    if (!fs.existsSync(coverPath)) throw new Error('找不到曲绘文件');
    const out = exportPez({
      chart: payload.chart,
      audioPath: payload.audioPath,
      coverPath,
      outPath,
      diff: payload.diff || 'normal',
      name: payload.name || 'NING Beat AI',
      artist: payload.artist || 'Unknown',
      charter: payload.charter || 'NING Beat AI',
    });
    if (serverState && serverState.remote) {
      serverState.remote.registerPez({ pezId: id, path: outPath, notes: out.notes, bytes: out.bytes, createdAt: Date.now() });
    }
    return ok({ pezId: id, notes: out.notes, bytes: out.bytes });
  } catch (e) { return fail(e && e.message ? e.message : e); }
});

ipcMain.handle('lan:info', async () => {
  if (serverState && serverState.lan) return ok(serverState.lan.getInfo());
  return ok({ enabled: false, port: 0, pairCode: '', ips: [], devices: [] });
});
ipcMain.handle('lan:apply', async (_e, cfg) => {
  try {
    const s = await readJson(SETTINGS_FILE(), {});
    const lan = Object.assign({ enabled: false, port: 23333, pairCode: '' }, s.lan || {});
    if (cfg && cfg.enabled !== undefined) lan.enabled = !!cfg.enabled;
    if (cfg && Number(cfg.port)) lan.port = Number(cfg.port);
    if (!/^\d{6}$/.test(String(lan.pairCode || ''))) lan.pairCode = defaultPairCode();
    s.lan = lan;
    await writeJson(SETTINGS_FILE(), s);
    if (serverState && serverState.lan) {
      if (lan.enabled) lan.port = await serverState.lan.enable(lan.port);
      else serverState.lan.disable();
      serverState.lan.setPairCode(lan.pairCode);
      return ok(serverState.lan.getInfo());
    }
    return ok({ enabled: lan.enabled, port: lan.port, pairCode: lan.pairCode, ips: [], devices: [] });
  } catch (e) { return fail(e.message); }
});
ipcMain.handle('lan:regenerate', async () => {
  const code = defaultPairCode();
  const s = await readJson(SETTINGS_FILE(), {});
  s.lan = Object.assign({ enabled: false, port: 23333, pairCode: '' }, s.lan || {});
  s.lan.pairCode = code;
  await writeJson(SETTINGS_FILE(), s);
  if (serverState && serverState.lan) serverState.lan.setPairCode(code);
  return ok({ pairCode: code });
});

ipcMain.handle('library:get', async () => ok(await readJson(LIB_FILE(), { tracks: [] })));
ipcMain.handle('library:set', async (_e, lib) => { await writeJson(LIB_FILE(), lib); return ok(true); });

ipcMain.handle('dialog:pick-audio', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择音乐文件',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '音频', extensions: AUDIO_EXT.map((x) => x.slice(1)) }],
  });
  if (r.canceled) return ok([]);
  return ok(r.filePaths);
});

ipcMain.handle('dialog:pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { title: '选择音乐文件夹', properties: ['openDirectory'] });
  if (r.canceled) return ok('');
  return ok(r.filePaths[0] || '');
});

/* ---------------- 自定义背景（图片 / 视频） ---------------- */
const BG_DIR = () => path.join(USER_DIR(), 'bg');
const BG_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska' };
const BG_IMG = Object.keys(BG_MIME).filter((e) => BG_MIME[e].startsWith('image/'));
const BG_VIDEO = Object.keys(BG_MIME).filter((e) => BG_MIME[e].startsWith('video/'));
function installBgProtocol() {
  protocol.handle('pulse-bg', async (req) => {
    try {
      const u = new URL(req.url);
      // pulse-bg://file/<encodeURIComponent(path)> → pathname 以 "/C%3A%5C..." 形式给出
      const p = path.normalize(decodeURIComponent(u.pathname).replace(/^[\\/]+/, ''));
      const root = path.normalize(BG_DIR()) + path.sep;
      if (!p.startsWith(root)) return new Response('forbidden', { status: 403 });
      const st = await fsp.stat(p).catch(() => null);
      if (!st || !st.isFile()) return new Response('not found', { status: 404 });
      const mime = BG_MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';
      const range = req.headers.get('range');
      if (range) {
        const m = /bytes=(\d*)-(\d*)/i.exec(range) || [];
        let start = m[1] ? parseInt(m[1], 10) : 0;
        let end = m[2] ? Math.min(parseInt(m[2], 10), st.size - 1) : st.size - 1;
        if (!m[1] && m[2]) { start = Math.max(0, st.size - parseInt(m[2], 10)); end = st.size - 1; }
        if (start > end || start >= st.size) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + st.size } });
        const body = Readable.toWeb(fs.createReadStream(p, { start, end }));
        return new Response(body, { status: 206, headers: { 'Content-Type': mime, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' } });
      }
      const body = Readable.toWeb(fs.createReadStream(p));
      return new Response(body, { status: 200, headers: { 'Content-Type': mime, 'Content-Length': String(st.size), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' } });
    } catch (e) {
      logLine('bg protocol error ' + (e && e.message));
      return new Response('error', { status: 500 });
    }
  });
}
// 把选中的文件复制到用户数据目录（原文件被移动也不受影响），返回 { path, name, type }
async function importBgFile(src) {
  const ext = path.extname(src).toLowerCase();
  const type = BG_VIDEO.includes(ext) ? 'video' : (BG_IMG.includes(ext) ? 'image' : '');
  if (!type) throw new Error('不支持的文件类型：' + ext);
  await fsp.mkdir(BG_DIR(), { recursive: true });
  const dst = path.join(BG_DIR(), Date.now().toString(36) + '_' + path.basename(src).replace(/[^\w.\-\u4e00-\u9fa5 ]+/g, '_'));
  await fsp.copyFile(src, dst);
  // 只保留最近 6 个背景文件，避免目录无限增长
  try {
    const files = (await fsp.readdir(BG_DIR())).map((f) => path.join(BG_DIR(), f));
    const withTime = await Promise.all(files.map(async (f) => ({ f, t: (await fsp.stat(f)).mtimeMs })));
    withTime.sort((a, b) => b.t - a.t).slice(6).forEach((x) => fsp.unlink(x.f).catch(() => {}));
  } catch (e) {}
  return { path: dst, name: path.basename(src), type };
}
ipcMain.handle('dialog:pick-bg', async (_e, kind) => {
  try {
    const exts = kind === 'video' ? BG_VIDEO : (kind === 'image' ? BG_IMG : BG_IMG.concat(BG_VIDEO));
    const r = await dialog.showOpenDialog(win, { title: kind === 'video' ? '选择背景视频' : '选择背景图片', properties: ['openFile'], filters: [{ name: kind === 'video' ? '视频' : '图片', extensions: exts.map((x) => x.slice(1)) }] });
    if (r.canceled || !r.filePaths[0]) return ok(null);
    return ok(await importBgFile(r.filePaths[0]));
  } catch (e) { return fail(e.message); }
});
ipcMain.handle('bg:file-exists', async (_e, p) => {
  try { const root = path.normalize(BG_DIR()) + path.sep; const n = path.normalize(String(p || '')); if (!n.startsWith(root)) return ok(false); await fsp.access(n); return ok(true); } catch { return ok(false); }
});

/* ---------------- QQ 音乐登录窗口 ----------------
 * 后端没有 QQ 扫码接口，这里打开 y.qq.com 官方登录页（扫码 / 密码由官方页面提供），
 * 轮询该会话的 Cookie：拿到 uin + 播放票据后交给本地后端 /api/qq/login/cookie 校验。 */
const QQ_PARTITION = 'persist:qqlogin';
let qqLoginWin = null, qqLoginTimer = 0;
function sendLogin(m) { if (win && !win.isDestroyed()) win.webContents.send('login:event', m); }
function openQQLoginWindow() {
  return new Promise((resolve, reject) => {
    try {
      if (qqLoginWin && !qqLoginWin.isDestroyed()) { qqLoginWin.show(); qqLoginWin.focus(); return resolve(true); }
      const ses = session.fromPartition(QQ_PARTITION);
      qqLoginWin = new BrowserWindow({
        width: 1040, height: 760, minWidth: 900, minHeight: 640, parent: win || undefined, modal: false,
        show: false, title: 'QQ 音乐登录 · N.I.N.G. Beat', backgroundColor: '#ffffff', autoHideMenuBar: true,
        webPreferences: { partition: QQ_PARTITION, nodeIntegration: false, contextIsolation: true, sandbox: true },
      });
      qqLoginWin.setMenuBarVisibility(false);
      qqLoginWin.loadURL('https://y.qq.com/');
      qqLoginWin.once('ready-to-show', () => qqLoginWin && qqLoginWin.show());
      const t0 = Date.now();
      let lastNote = 0;
      clearInterval(qqLoginTimer);
      qqLoginTimer = setInterval(async () => {
        if (!qqLoginWin || qqLoginWin.isDestroyed()) return clearInterval(qqLoginTimer);
        try {
          const cookies = await ses.cookies.get({});
          const obj = {};
          for (const c of cookies) if (!(c.name in obj)) obj[c.name] = c.value;
          const uin = obj.uin || obj.qqmusic_uin || obj.p_uin || obj.wxuin || '';
          const key = obj.qm_keyst || obj.qqmusic_key || obj.music_key || obj.wxskey || '';
          if (uin && key) {
            const cookieStr = cookies.filter((c) => /(^|\.)qq\.com$/i.test(c.domain)).map((c) => c.name + '=' + c.value).join('; ');
            const r = await fetch(`http://127.0.0.1:${serverPort}/api/qq/login/cookie`, {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cookie: cookieStr }),
            }).then((x) => x.json()).catch(() => null);
            if (r && r.loggedIn) {
              clearInterval(qqLoginTimer);
              logLine('qq login ok uin=' + uin);
              sendLogin({ type: 'qq', loggedIn: true, info: r });
              setTimeout(() => { if (qqLoginWin && !qqLoginWin.isDestroyed()) qqLoginWin.close(); }, 600);
            } else if (Date.now() - lastNote > 8000) {
              lastNote = Date.now();
              sendLogin({ type: 'qq', loggedIn: false, info: r || { message: '已检测到账号，正在等待播放授权…' } });
            }
          } else if (uin && Date.now() - t0 > 20000 && Date.now() - lastNote > 10000) {
            lastNote = Date.now();
            sendLogin({ type: 'qq', loggedIn: false, info: { message: '账号已登录，正在获取 QQ 音乐播放授权…' } });
            try { qqLoginWin.loadURL('https://y.qq.com/portal/profile.html'); } catch (e) {}
          }
        } catch (e) { logLine('qq login poll error ' + (e && e.message)); }
      }, 1500);
      qqLoginWin.on('closed', () => { qqLoginWin = null; clearInterval(qqLoginTimer); sendLogin({ type: 'qq', loggedIn: false, closed: true }); });
      resolve(true);
    } catch (e) { reject(e); }
  });
}
ipcMain.handle('login:qq-window', () => openQQLoginWindow().then(() => ok(true)).catch((e) => fail(e.message)));
ipcMain.handle('login:qq-close', () => { try { if (qqLoginWin && !qqLoginWin.isDestroyed()) qqLoginWin.close(); } catch (e) {} return ok(true); });
ipcMain.handle('login:qq-info', () => ok({ open: !!(qqLoginWin && !qqLoginWin.isDestroyed()), title: qqLoginWin && !qqLoginWin.isDestroyed() ? qqLoginWin.getTitle() : '', url: qqLoginWin && !qqLoginWin.isDestroyed() ? qqLoginWin.webContents.getURL() : '' }));
ipcMain.handle('login:qq-clear', async () => { try { await session.fromPartition(QQ_PARTITION).clearStorageData(); } catch (e) {} return ok(true); });

ipcMain.handle('local:scan', async (_e, { dirs }) => {
  try {
    const files = [];
    for (const d of dirs || []) {
      let st;
      try { st = await fsp.stat(d); } catch { continue; }
      if (st.isDirectory()) await walkAudio(d, files);
      else if (AUDIO_EXT.includes(path.extname(d).toLowerCase())) files.push(d);
    }
    const seen = new Set();
    const uniq = files.filter((f) => (seen.has(f) ? false : (seen.add(f), true)));
    const tracks = [];
    for (const f of uniq) tracks.push(await readAudioMeta(f));
    return ok(tracks);
  } catch (e) { return fail(e.message); }
});

ipcMain.handle('local:read-file', async (_e, file) => {
  try {
    const buf = await fsp.readFile(file);
    return ok(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  } catch (e) { return fail(e.message); }
});

ipcMain.handle('local:exists', async (_e, file) => {
  try { await fsp.access(file); return ok(true); } catch { return ok(false); }
});

ipcMain.handle('local:read-text', async (_e, file) => {
  try {
    let txt = await fsp.readFile(file, 'utf8');
    if (txt.charCodeAt(0) === 0xFEFF) txt = txt.slice(1);
    // 简单处理 GBK 文本（部分 LRC）
    if (!/[\u4e00-\u9fa5]/.test(txt.slice(0, 400)) && /\uFFFD/.test(txt)) {
      try { txt = new TextDecoder('gbk').decode(await fsp.readFile(file)); } catch (e2) {}
    }
    return ok(txt);
  } catch (e) { return fail(e.message); }
});

// 谱面缓存
ipcMain.handle('chart:get', async (_e, key) => {
  const f = path.join(CHART_DIR(), String(key).replace(/[^a-zA-Z0-9_\-]/g, '_') + '.json');
  return ok(await readJson(f, null));
});
ipcMain.handle('chart:set', async (_e, { key, chart }) => {
  const f = path.join(CHART_DIR(), String(key).replace(/[^a-zA-Z0-9_\-]/g, '_') + '.json');
  await writeJson(f, chart);
  return ok(true);
});
ipcMain.handle('chart:clear', async () => {
  try {
    const fs2 = await fsp.readdir(CHART_DIR());
    await Promise.all(fs2.map((f) => fsp.unlink(path.join(CHART_DIR(), f)).catch(() => {})));
  } catch {}
  return ok(true);
});

/* ---------------- 外部谱面导入（Phira .pez / RPE .json / PEC .pec） ----------------
 * .pez 是 ZIP 容器（chart.json + info.yml + 音频 + 曲绘），用 Windows 自带 tar 解包，
 * 不额外引入 zip 依赖。解析成音符在渲染端 chart-import.js 里做。 */
const PHIRA_DIR = () => path.join(USER_DIR(), 'phira');
const AUDIO_EXT_SET = ['.mp3', '.ogg', '.wav', '.flac', '.m4a', '.aac'];
const IMG_EXT_SET = ['.png', '.jpg', '.jpeg', '.webp'];

function parseInfoYml(txt) {
  const out = {};
  String(txt || '').split(/\r?\n/).forEach((line) => {
    const m = /^([A-Za-z_][\w]*)\s*:\s*(.*)$/.exec(line);
    if (!m) return;
    let v = m[2].trim();
    if ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'")) v = v.slice(1, -1);
    if (v === 'null' || v === '~') v = '';
    out[m[1]] = v;
  });
  return out;
}
function listDir(dir) {
  return fsp.readdir(dir, { withFileTypes: true }).then((list) => list.filter((d) => d.isFile()).map((d) => d.name)).catch(() => []);
}
async function dataUrlOf(p) {
  try {
    const st = await fsp.stat(p);
    if (st.size > 4 * 1024 * 1024) return '';
    const ext = path.extname(p).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : (ext === '.webp' ? 'image/webp' : 'image/jpeg');
    return 'data:' + mime + ';base64,' + (await fsp.readFile(p)).toString('base64');
  } catch { return ''; }
}
async function unpackZip(zip, dest) {
  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.mkdir(dest, { recursive: true });
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  await new Promise((resolve, reject) => {
    const ex = cpSpawn(tar, ['-xf', zip, '-C', dest], { windowsHide: true });
    let err = '';
    ex.stderr.on('data', (d) => { err += d.toString(); });
    ex.on('error', reject);
    ex.on('close', (code) => (code === 0 ? resolve() : reject(new Error('解包失败（tar ' + code + '）：' + err.slice(0, 300)))));
  }).catch(async (e) => {
    // 部分系统没有 tar：用 PowerShell 的 Expand-Archive 兜底（只接受 .zip）
    if (process.platform !== 'win32') throw e;
    await new Promise((resolve, reject) => {
      const ps = cpSpawn('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`], { windowsHide: true });
      let err = '';
      ps.stderr.on('data', (d) => { err += d.toString(); });
      ps.on('error', reject);
      ps.on('close', (code) => (code === 0 ? resolve() : reject(new Error('解包失败：' + (err || e.message).slice(0, 300)))));
    });
  });
}
async function loadChartBundle(dir, fallback) {
  const files = await listDir(dir);
  let info = {};
  try { info = parseInfoYml(await fsp.readFile(path.join(dir, 'info.yml'), 'utf8')); } catch {}
  const pick = (name, exts, exclude) => {
    if (name && files.includes(name)) return name;
    return files.find((f) => exts.includes(path.extname(f).toLowerCase()) && !(exclude || []).includes(f)) || '';
  };
  const chartFile = pick(info.chart, ['.json', '.pec', '.txt'], ['extra.json']);
  if (!chartFile) throw new Error('压缩包里没找到谱面文件（chart.json / .pec）');
  const chartText = await fsp.readFile(path.join(dir, chartFile), 'utf8');
  const audioFile = pick(info.music, AUDIO_EXT_SET);
  if (!audioFile) throw new Error('压缩包里没找到音频文件');
  const coverFile = pick(info.illustration, IMG_EXT_SET);
  return {
    format: chartText.trim()[0] === '{' ? 'rpe' : 'pec',
    chartText,
    name: info.name || (fallback && fallback.name) || chartFile.replace(/\.[^.]+$/, ''),
    artist: info.composer || (fallback && fallback.composer) || '',
    charter: info.charter || (fallback && fallback.charter) || '',
    level: info.level || (fallback && fallback.level) || '',
    audioPath: path.join(dir, audioFile),
    cover: coverFile ? await dataUrlOf(path.join(dir, coverFile)) : '',
  };
}

ipcMain.handle('chart:import-file', async (_e, presetPath) => {
  try {
    let src = typeof presetPath === 'string' && presetPath ? presetPath : '';
    if (!src) {
      const r = await dialog.showOpenDialog(win, {
        title: '导入谱面（.pez / RPE .json / .pec）',
        properties: ['openFile'],
        filters: [
          { name: 'Phira / 谱面包', extensions: ['pez', 'zip'] },
          { name: '谱面文件', extensions: ['json', 'pec', 'txt'] },
          { name: '全部文件', extensions: ['*'] },
        ],
      });
      if (r.canceled || !r.filePaths[0]) return ok(null);
      src = r.filePaths[0];
    }
    const ext = path.extname(src).toLowerCase();
    if (ext === '.pez' || ext === '.zip') {
      await fsp.mkdir(PHIRA_DIR(), { recursive: true });
      const dest = path.join(PHIRA_DIR(), 'local_' + Date.now().toString(36));
      await unpackZip(src, dest);
      return ok(await loadChartBundle(dest, { name: path.basename(src, ext) }));
    }
    const chartText = await fsp.readFile(src, 'utf8');
    const base = src.replace(/\.[^.]+$/, '');
    const sibling = async (exts) => {
      for (const e of exts) {
        const p = base + e;
        try { await fsp.access(p); return p; } catch {}
      }
      return '';
    };
    const audioPath = await sibling(AUDIO_EXT_SET);
    const coverPath = await sibling(IMG_EXT_SET);
    return ok({
      format: chartText.trim()[0] === '{' ? 'rpe' : 'pec',
      chartText,
      name: path.basename(base),
      artist: '',
      charter: '',
      level: '',
      audioPath,
      cover: coverPath ? await dataUrlOf(coverPath) : '',
    });
  } catch (e) { return fail(e.message); }
});

async function phiraSearch(q) {
  const url = 'https://api.phira.cn/chart?pageNum=20&page=1&search=' + encodeURIComponent(String(q || ''));
  const res = await fetch(url, { headers: { 'User-Agent': 'NINGBeat/1.2' } });
  if (!res.ok) throw new Error('Phira API HTTP ' + res.status);
  const j = await res.json();
  return (j.results || []).map((x) => ({
    id: x.id, name: x.name, level: x.level, difficulty: x.difficulty, charter: x.charter,
    composer: x.composer, illustration: x.illustration, rating: x.rating, ratingCount: x.ratingCount,
  }));
}
async function phiraImport(id) {
  const metaRes = await fetch('https://api.phira.cn/chart/' + encodeURIComponent(id), { headers: { 'User-Agent': 'NINGBeat/1.2' } });
  if (!metaRes.ok) throw new Error('Phira 谱面信息 HTTP ' + metaRes.status);
  const meta = await metaRes.json();
  if (!meta.file) throw new Error('该谱面没有可下载文件');
  const dir = path.join(PHIRA_DIR(), 'chart_' + id);
  await fsp.mkdir(dir, { recursive: true });
  const zip = path.join(dir, 'chart.pez');
  let need = true;
  try { const st = await fsp.stat(zip); need = st.size < 1024 * 1024; } catch {}
  if (need) {
    const res = await fetch(meta.file, { headers: { 'User-Agent': 'NINGBeat/1.2' } });
    if (!res.ok) throw new Error('Phira 谱面下载 HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    await fsp.writeFile(zip, buf);
  }
  const unpacked = path.join(dir, 'pkg');
  await unpackZip(zip, unpacked);
  const bundle = await loadChartBundle(unpacked, meta);
  bundle.phiraId = meta.id;
  bundle.remoteCover = meta.illustration || '';
  return bundle;
}
ipcMain.handle('phira:search', async (_e, q) => {
  try { return ok(await phiraSearch(q)); } catch (e) { return fail(e.message); }
});
ipcMain.handle('phira:import', async (_e, id) => {
  try { return ok(await phiraImport(id)); } catch (e) { return fail(e.message); }
});


ipcMain.handle('app:open-external', async (_e, url) => { shell.openExternal(url); return ok(true); });

/* ---------------- ML 写谱共用的 Python 探测与工具 ---------------- */
function execFileP(exe, args, opts) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', done = false;
    const fin = (code) => { if (done) return; done = true; resolve({ code, stdout, stderr }); };
    let child;
    try { child = cpSpawn(exe, args, Object.assign({ windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }, opts)); }
    catch (e) { return fin(-1); }
    const to = setTimeout(() => { try { child.kill(); } catch (e) {} fin(-2); }, opts && opts.timeout || 60000);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', () => { clearTimeout(to); fin(-3); });
    child.on('exit', (code) => { clearTimeout(to); fin(code); });
  });
}
// 本机可用的 Python 解释器：随包 GPU 运行库（gpu-runtime）→ py 启动器登记的版本 → PATH 上的 python
// （跳过商店占位符与豆包沙箱自带解释器）
let pyCandsCache;
function pythonCandidates() {
  if (pyCandsCache) return pyCandsCache;
  const out = [], seen = new Set();
  const add = (p) => { p = String(p || '').trim(); if (p && !seen.test(p) && !/WindowsApps|sandbox_runtime/i.test(p)) { try { if (fs.statSync(p).isFile()) { seen.add(p); out.push(p); } } catch (e) {} } };
  // ① 随包 GPU 运行库：解压后放在 exe 同级 gpu-runtime\python\python.exe，零安装即用
  for (const base of [process.resourcesPath, path.join(__dirname, '..'), process.cwd()]) {
    if (base) add(path.join(base, 'gpu-runtime', 'python', 'python.exe'));
  }
  // 系统解释器只做兜底：扫描有 3-4s 超时，绝不允许拖住随包 python 的探测
  const r = cpSpawnSync('py', ['-0p'], { encoding: 'utf8', timeout: 4000, windowsHide: true });
  if (r && r.stdout) for (const line of r.stdout.split(/\r?\n/)) { const m = line.match(/([A-Za-z]:\\[^\r\n]*?python\.exe)\s*$/i); if (m) add(m[1]); }
  for (const name of ['python', 'python3']) {
    const w = cpSpawnSync('where', [name], { encoding: 'utf8', timeout: 4000, windowsHide: true });
    if (w && w.stdout) for (const p of w.stdout.split(/\r?\n/)) add(p);
  }
  try {
    const base = path.join(app.getPath('localAppData'), 'Programs', 'Python');
    for (const d of fs.readdirSync(base)) add(path.join(base, d, 'python.exe'));
  } catch (e) {}
  pyCandsCache = out.slice(0, 5);
  return pyCandsCache;
}
// 设置页「安装 GPU 运行库」：
// ① 随包 embeddable Python 3.13（gpu-runtime/python）→ 用 get-pip 装到自带 site-packages，用户零安装；
// ② 没有随包运行时则退回本机 Python：pip --user 安装
function embeddedPython() {
  for (const base of [process.resourcesPath, path.join(__dirname, '..'), process.cwd()]) {
    if (!base) continue;
    const p = path.join(base, 'gpu-runtime', 'python', 'python.exe');
    try { if (fs.statSync(p).isFile()) return p; } catch (e) {}
  }
  return '';
}
function gpuRuntimeRoot() {
  for (const base of [process.resourcesPath, path.join(__dirname, '..'), process.cwd()]) {
    if (!base) continue;
    const p = path.join(base, 'gpu-runtime');
    try { if (fs.statSync(p).isDirectory()) return p; } catch (e) {}
  }
  return '';
}
/* ---------------- ML 写谱：ChartNet ONNX 推理（Python sidecar） ----------------
 * 渲染端把 22050Hz 单声道 PCM 发来，主进程落盘后调 chartnet-infer.py：
 * numpy 提特征（与训练完全同构）→ onnxruntime 推理 → 谱面 JSON。
 * 随包 gpu-runtime 的 python 自带 numpy/onnxruntime；没装则回退系统 python（需 pip 装 onnxruntime）。 */
const ML_SIDE = path.join(__dirname, 'chartnet-infer.py');
const ML_MODEL = () => {
  for (const base of [process.resourcesPath, app.getAppPath(), process.cwd()]) {
    if (!base) continue;
    const p = path.join(base, 'models', 'chartnet.onnx');
    try { if (fs.statSync(p).isFile()) return p; } catch (e) {}
  }
  return '';
};
let mlPythonCache;
let mlPythonProbing;
function mlPython() {
  if (mlPythonCache) return mlPythonCache;
  const embed = embeddedPython();
  if (embed) {
    // 随包 python 一定有 numpy；onnxruntime 只有装了 GPU 运行库才有
    const r = cpSpawnSync(embed, ['-c', 'import numpy,onnxruntime'], { timeout: 15000, windowsHide: true, encoding: 'utf8' });
    if (r.status === 0) { mlPythonCache = embed; return embed; }
  }
  for (const py of pythonCandidates().filter((p) => p !== embed)) {
    const r = cpSpawnSync(py, ['-c', 'import numpy,onnxruntime'], { timeout: 15000, windowsHide: true, encoding: 'utf8' });
    if (r.status === 0) { mlPythonCache = py; return py; }
  }
  // 失败不缓存：打包中/临时占用导致的探测失败不该让整个会话一直不可用，下次调用重探
  return '';
}
async function mlPythonAsync() {
  if (mlPythonCache) return mlPythonCache;
  if (mlPythonProbing) return mlPythonProbing;
  mlPythonProbing = (async () => {
    const embed = embeddedPython();
    if (embed && (await probePy(embed))) { mlPythonCache = embed; return embed; }
    for (const py of pythonCandidates().filter((p) => p !== embed)) {
      if (await probePy(py)) { mlPythonCache = py; return py; }
    }
    return '';
  })();
  try { return await mlPythonProbing; } finally { mlPythonProbing = null; }
}
function probePy(py) {
  return execFileP(py, ['-c', 'import numpy,onnxruntime'], { timeout: 30000, windowsHide: true })
    .then((r) => r.code === 0);
}
ipcMain.handle('ml:info', async () => {
  const model = ML_MODEL();
  const py = await mlPythonAsync();
  return ok({ exists: !!model, path: model, python: py || '', sidecar: fs.existsSync(ML_SIDE) });
});
ipcMain.handle('ml:generate', async (_e, job) => {
  const model = ML_MODEL();
  if (!model) return fail('MODEL_MISSING');
  if (!fs.existsSync(ML_SIDE)) return fail('SIDECAR_MISSING');
  const py = mlPython();
  if (!py) return fail('NO_PYTHON_RUNTIME');
  const job2 = job || {};
  const L = job2.samples;
  if (!L || !L.length) return fail('EMPTY_PCM');
  const tmpDir = path.join(USER_DIR(), 'tmp');
  await fsp.mkdir(tmpDir, { recursive: true });
  const base = path.join(tmpDir, 'ml-' + process.pid + '-' + Date.now());
  const pcmPath = base + '.f32', outPath = base + '.json';
  try {
    await fsp.writeFile(pcmPath, Buffer.from(L.buffer, L.byteOffset, L.byteLength));
    // 随包 GPU 运行库的 DLL 目录加进 PATH，让 CUDA EP 能加载（加载失败自动回退 CPU）
    // CUDA/cuDNN 以 pip 包形式装在 python\Lib\site-packages\nvidia\<pkg>\bin 与 site-packages\bin
    const env = Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' });
    const gr = gpuRuntimeRoot();
    if (gr) {
      const dllDirs = [];
      try {
        const sp = path.join(gr, 'python', 'Lib', 'site-packages');
        if (fs.existsSync(sp)) {
          const nv = path.join(sp, 'nvidia');
          if (fs.existsSync(nv)) {
            for (const d of fs.readdirSync(nv)) {
              const bin = path.join(nv, d, 'bin');
              if (fs.existsSync(bin)) dllDirs.push(bin);
            }
          }
          const binSp = path.join(sp, 'bin');
          if (fs.existsSync(binSp)) dllDirs.push(binSp);
        }
      } catch (e) {}
      if (dllDirs.length) env.PATH = dllDirs.join(';') + ';' + (env.PATH || '');
    }
    const r = await execFileP(py, ['-u', ML_SIDE, '--pcm', pcmPath, '--diff', String(job2.diff || 'normal'),
      '--model', model, '--out', outPath, '--sr', String(Number(job2.sr) || 22050)],
      { timeout: 180000, env });
    if (r.code !== 0) return fail('sidecar exit ' + r.code + ' ' + String(r.stderr || '').slice(-400));
    const line = String(r.stdout || '').split(/\r?\n/).filter((l) => l.trim().startsWith('{')).pop();
    let res = null; try { res = JSON.parse(line); } catch (e) {}
    if (!res || !res.ok) return fail('sidecar output bad');
    const chart = JSON.parse(await fsp.readFile(outPath, 'utf8'));
    logLine('[ml] chart ' + chart.notes.length + ' notes bpm=' + chart.bpm + ' diff=' + job2.diff);
    return ok(chart);
  } catch (e) {
    return fail(e.message);
  } finally {
    for (const p of [pcmPath, outPath]) { try { fs.unlinkSync(p); } catch (e) {} }
  }
});

/* ---------------- 启动 ---------------- */
app.whenReady().then(async () => {
  await ensureDirs();
  installBgProtocol();
  logLine('app start v' + app.getVersion() + ' packaged=' + app.isPackaged + ' dir=' + app.getAppPath());
  try {
    await startServer();
    logLine('server ready port ' + serverPort);
  } catch (e) {
    logLine('SERVER FAIL ' + String(e && e.stack || e));
    dialog.showErrorBox('音源服务启动失败', String(e && e.stack || e));
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  try { serverState && serverState.close && serverState.close(); } catch {}
  if (process.platform !== 'darwin') app.quit();
});
