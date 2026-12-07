// 离线解码：Electron 隐藏窗口用 decodeAudioData 把 mp3/flac 解成
//   <out>.pcm   : float32 交错立体声 44100Hz（给 demucs-cuda.py）
//   <out>.mono  : float32 单声道 22050Hz（给 analysis-core 节拍/起音分析）
// 用法：node_modules\.bin\electron.cmd tools/decode-audio.js <in> <out-base>
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const [inPath, outBase] = process.argv.slice(2);
if (!inPath || !outBase) { console.error('usage: decode-audio.js <in> <out-base>'); app.exit(2); }

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, contextIsolation: false, nodeIntegration: true } });
  await win.loadURL('data:text/html,<html><body></body></html>');
  const bytes = fs.readFileSync(inPath);
  const r = await win.webContents.executeJavaScript(`(async () => {
    const buf = new Uint8Array(${JSON.stringify(Array.from(bytes))}).buffer;
    const ac = new OfflineAudioContext(2, 44100, 44100);
    const ab = await ac.decodeAudioData(buf);
    const L = ab.getChannelData(0), R = ab.numberOfChannels > 1 ? ab.getChannelData(1) : L;
    const n = ab.length, st = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { st[2 * i] = L[i]; st[2 * i + 1] = R[i]; }
    // 线性重采样到 22050 单声道
    const ratio = ab.sampleRate / 22050, m = Math.floor(n / ratio), mono = new Float32Array(m);
    for (let i = 0; i < m; i++) { const p = i * ratio, i0 = Math.floor(p), f = p - i0; mono[i] = 0.5 * ((L[i0] * (1 - f) + (L[i0 + 1] || 0) * f) + (R[i0] * (1 - f) + (R[i0 + 1] || 0) * f)); }
    const toB64 = (arr) => { const u8 = new Uint8Array(arr.buffer); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
    return { sr: ab.sampleRate, st: toB64(st), mono: toB64(mono) };
  })()`);
  const b64 = (s) => Buffer.from(s, 'base64');
  fs.writeFileSync(outBase + '.pcm', b64(r.st));
  fs.writeFileSync(outBase + '.mono', b64(r.mono));
  console.log('decoded sr=' + r.sr + ' stereoBytes=' + b64(r.st).length + ' monoSamples=' + (b64(r.mono).length / 4));
  app.exit(0);
});
