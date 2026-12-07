import fs from 'node:fs';
import path from 'node:path';
const EXT = path.join(process.cwd(), 'dataset', 'extracted');
const dirs = fs.readdirSync(EXT).filter((d) => fs.existsSync(path.join(EXT, d, 'meta.json')));
const extCount = {};
let noAudio = 0, totalBytes = 0;
for (const d of dirs) {
  const m = JSON.parse(fs.readFileSync(path.join(EXT, d, 'meta.json'), 'utf8'));
  if (!m.audio) { noAudio++; continue; }
  const e = path.extname(m.audio).toLowerCase();
  extCount[e] = (extCount[e] || 0) + 1;
  const p = path.join(EXT, d, m.audio);
  if (fs.existsSync(p)) totalBytes += fs.statSync(p).size;
}
console.log('charts=', dirs.length, 'noAudio=', noAudio, 'audioMB=', (totalBytes / 1048576).toFixed(1));
console.log(extCount);
// 抽样路径
const sample = dirs.slice(0, 3).map((d) => { const m = JSON.parse(fs.readFileSync(path.join(EXT, d, 'meta.json'), 'utf8')); return path.join(EXT, d, m.audio); });
console.log(sample.join('\n'));
