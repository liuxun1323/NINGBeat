'use strict';
/* 对已运行的桌面端（Electron 开发实例）做 HTTP 级远程写谱验证：POST → 轮询 → 下载 pez 校验 */
const fs = require('fs');
const path = require('path');
const base = process.argv[2] || 'http://192.168.0.194:23333';
const code = process.argv[3] || '284108';
const out = [];
const rec = (k, v) => { out.push(`${new Date().toISOString()} ${k}: ${v}`); console.log(`${k}: ${v}`); };
const H = { Cookie: `nb_pair=${code}` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const track = { id: 2638637134, name: 'Whiplash', artist: 'aespa', source: 'netease', duration: 180 };
  let r = await fetch(`${base}/api/remote/chart`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ track, diff: 'hard', refine: false, export: true }) });
  let j = await r.json(); rec('POST /api/remote/chart', `${r.status} ${JSON.stringify(j)}`);
  if (!r.ok) process.exit(1);
  const id = j.jobId; let last = '';
  for (let i = 0; i < 300; i++) {
    r = await fetch(`${base}/api/remote/job/${id}`, { headers: H }); j = await r.json();
    const line = `${j.status} ${j.progress}% ${j.step || ''}${j.error ? ' err=' + j.error : ''}`;
    if (line !== last) { rec('job', line); last = line; }
    if (j.status === 'done' || j.status === 'error') break;
    await sleep(1000);
  }
  if (j.status !== 'done') { rec('RESULT', 'FAIL'); fs.writeFileSync(path.join(__dirname, 'remote-chart-http.txt'), out.join('\n')); process.exit(2); }
  const pezId = j.result && j.result.pezId; rec('result', `notes=${j.result.notes} bpm=${j.result.bpm} pezId=${pezId} lyrics=${(j.result.lyrics || []).length}`);
  r = await fetch(`${base}/api/remote/pez/${pezId}`, { headers: H }); const buf = Buffer.from(await r.arrayBuffer());
  rec('GET pez', `${r.status} bytes=${buf.length} X-NB-Notes=${r.headers.get('x-nb-notes')} zip=${buf[0] === 0x50 && buf[1] === 0x4b}`);
  const save = path.join(__dirname, 'remote-sample.pez'); fs.writeFileSync(save, buf); rec('saved', save);
  fs.writeFileSync(path.join(__dirname, 'remote-chart-http.txt'), out.join('\n'));
})().catch((e) => { console.error(e); process.exit(3); });
