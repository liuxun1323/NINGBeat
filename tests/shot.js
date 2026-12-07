// Electron 截图验证：加载游戏页面并按步骤截图
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const OUT = path.join(__dirname, 'shots');
const URL = process.env.SHOT_URL || 'http://127.0.0.1:3999/game/index.html';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-gpu-sandbox');

async function shot(win, name) {
  const img = await win.webContents.capturePage();
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG());
  console.log('SHOT', name);
}

app.whenReady().then(async () => {
  // 补齐主进程 IPC（正式版由 desktop-game/main-game.js 提供）
  const { ipcMain } = require('electron');
  const userData = app.getPath('userData');
  const p = (f) => path.join(userData, 'test-' + f);
  const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(p(f), 'utf8')); } catch (e) { return d; } };
  const writeJ = (f, d) => { try { fs.writeFileSync(p(f), JSON.stringify(d)); } catch (e) {} };
  ipcMain.handle('app:info', () => ({ ok: true, data: { version: 'test' } }));
  ipcMain.handle('win:minimize', () => {});
  ipcMain.handle('win:toggle-max', () => {});
  ipcMain.handle('win:close', () => {});
  ipcMain.handle('win:is-max', () => false);
  ipcMain.handle('settings:get', () => ({ ok: true, data: readJ('settings.json', {}) }));
  ipcMain.handle('settings:set', (_e, s) => { writeJ('settings.json', s); return { ok: true }; });
  ipcMain.handle('library:get', () => ({ ok: true, data: readJ('library.json', { tracks: [] }) }));
  ipcMain.handle('library:set', (_e, l) => { writeJ('library.json', l); return { ok: true }; });
  ipcMain.handle('chart:get', (_e, k) => ({ ok: true, data: readJ('chart-' + k.replace(/[^\w-]/g, '_') + '.json', null) }));
  ipcMain.handle('chart:set', (_e, a) => { writeJ('chart-' + a.key.replace(/[^\w-]/g, '_') + '.json', a.chart); return { ok: true }; });
  ipcMain.handle('chart:clear', () => ({ ok: true }));
  ipcMain.handle('local:scan', () => ({ ok: true, data: [] }));
  ipcMain.handle('local:read-file', () => ({ ok: false, error: 'no' }));
  ipcMain.handle('local:read-text', () => ({ ok: false, error: 'no' }));
  ipcMain.handle('local:exists', () => ({ ok: false }));
  ipcMain.handle('dialog:pick-audio', () => ({ ok: true, data: [] }));
  ipcMain.handle('dialog:pick-folder', () => ({ ok: true, data: '' }));
  ipcMain.handle('app:open-external', () => ({ ok: true }));

  fs.mkdirSync(OUT, { recursive: true });
  const win = new BrowserWindow({
    width: 1440, height: 900, show: true, backgroundColor: '#08090B',
    webPreferences: { preload: path.join(__dirname, '..', 'desktop-game', 'game-preload.js'), contextIsolation: true },
  });
  win.webContents.on('console-message', (e) => {
    const p = e.level !== undefined ? e : { level: e.level, message: e.message, lineNumber: e.lineNumber };
    console.log('[console:' + p.level + ']', p.message, p.lineNumber || '');
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => console.log('LOAD FAIL', code, desc));
  win.webContents.on('render-process-gone', (_e, d) => console.log('RENDER GONE', JSON.stringify(d)));

  await win.loadURL(URL);
  await sleep(2200);
  await shot(win, '01-home');

  const err = await win.webContents.executeJavaScript(`(() => { try { return window.__err || 'none' } catch(e){ return 'x' } })()`);
  console.log('err flag', err);

  // 搜索
  await win.webContents.executeJavaScript(`(() => {
    const i = document.querySelector('#search-input');
    i.value = 'NewJeans';
    i.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
    return 'ok';
  })()`);
  await sleep(3500);
  await shot(win, '02-results');

  const n = await win.webContents.executeJavaScript(`document.querySelectorAll('#result-list .rcard').length`);
  console.log('results:', n);

  if (n > 0) {
    await win.webContents.executeJavaScript(`document.querySelector('#result-list .rcard').click()`);
    await sleep(6000);
    await shot(win, '03-sheet');
    const ready = await win.webContents.executeJavaScript(`!document.querySelector('#btn-start').disabled`);
    console.log('audio ready:', ready);
    if (ready) {
      await win.webContents.executeJavaScript(`document.querySelector('#btn-start').click()`);
      await sleep(3200);
      await shot(win, '04-analysis-or-game');
      await win.webContents.executeJavaScript(`(() => { if (window.__pulseStage) { window.__pulseStage.auto = true; return 'auto on' } return 'no stage' })()`);
      await sleep(6000);
      await shot(win, '05-game');
      await sleep(3500);
      await shot(win, '06-game2');
      // 暂停
      await win.webContents.executeJavaScript(`document.querySelector('#btn-pause').click()`);
      await sleep(700);
      await shot(win, '07-pause');
      await win.webContents.executeJavaScript(`document.querySelector('#btn-resume').click()`);
      await sleep(600);
      // 直接结算，看结算页
      await win.webContents.executeJavaScript(`(() => { const s = window.__pulseStage; if (s) s.finish(false); return 'fin' })()`);
      await sleep(1400);
      await shot(win, '08-result');
    }
  }
  await sleep(300);
  app.quit();
});
