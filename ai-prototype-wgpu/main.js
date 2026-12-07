// 可行性测试：onnxruntime-web WebGPU EP 在 Electron 渲染进程里跑 HT-Demucs ONNX（RTX 4060 Ti）
// 用法：..\node_modules\electron\dist\electron.exe . [--ep webgpu|wasm] [--segs 3]
const { app, BrowserWindow } = require('electron');
const path = require('path');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
app.commandLine.appendSwitch('enable-unsafe-webgpu');
app.commandLine.appendSwitch('enable-features', 'WebGPU');
const t0 = Date.now();
const fs = require('fs');
const LOG = path.join(__dirname, 'wgpu-log.txt');
fs.writeFileSync(LOG, '');
const out = (s) => { const line = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`; fs.appendFileSync(LOG, line); try { process.stdout.write(line); } catch (e) {} };
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 900, height: 700, show: false,
    webPreferences: { webSecurity: false, backgroundThrottling: false, nodeIntegration: false, contextIsolation: true },
  });
  win.webContents.on('console-message', (_e, level, message) => {
    out(message);
    if (/RESULT/.test(message)) setTimeout(() => app.exit(0), 500);
  });
  const ep = opt('ep', 'webgpu'), segs = opt('segs', '3');
  const model = opt('model', '') ? path.resolve(opt('model', '')) : path.resolve(__dirname, '..', 'models', 'htdemucs_fp16weights.onnx');
  win.loadFile(path.join(__dirname, 'index.html'), { query: { ep, segs, model } });
  setTimeout(() => { out('RESULT TIMEOUT'); app.exit(1); }, 300000);
});
