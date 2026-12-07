// 用 Electron/Chromium 从本地视频抽帧（无需 ffmpeg）
// 用法: electron tests/video-frames.js <video> <outDir> <t1,t2,...>
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const [video, outDir, timesArg] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const times = (timesArg || '0,1,2,3').split(',').map(Number);
fs.mkdirSync(outDir, { recursive: true });

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1280, height: 720 });
  await win.loadURL('data:text/html,<body style="margin:0;background:#000"><video id="v" src="' + encodeURI('file:///' + video.replace(/\\/g, '/')) + '" muted></video><canvas id="c"></canvas></body>');
  const info = await win.webContents.executeJavaScript(`new Promise((res,rej)=>{const v=document.getElementById('v');v.onloadedmetadata=()=>res({d:v.duration,w:v.videoWidth,h:v.videoHeight});v.onerror=()=>rej(new Error('video load error'));setTimeout(()=>rej(new Error('timeout')),15000)})`);
  console.log('video', JSON.stringify(info));
  for (const t of times) {
    const dataUrl = await win.webContents.executeJavaScript(`new Promise((res)=>{const v=document.getElementById('v');const c=document.getElementById('c');v.onseeked=()=>{c.width=v.videoWidth;c.height=v.videoHeight;c.getContext('2d').drawImage(v,0,0);res(c.toDataURL('image/jpeg',0.85))};v.currentTime=${t};})`);
    const f = path.join(outDir, `f_${String(t).replace('.', '_')}.jpg`);
    fs.writeFileSync(f, Buffer.from(dataUrl.split(',')[1], 'base64'));
    console.log('frame', t, '->', f);
  }
  app.quit();
});
