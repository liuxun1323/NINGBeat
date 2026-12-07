/* =====================================================================
   pez-verify.js — 解包校验 .pez（无第三方依赖）。
   起法：node tests/pez-verify.js
   输入：tests/out-pez/chart.json、info.yml（writechart-e2e.js 落盘）
   步骤：
   1) 按 info.yml 的 chart:/music:/illustration: 条目名打包 result.pez（store ZIP）
   2) 回读 ZIP：条目名与 yml 引用一致；chart.json 可 JSON.parse
   3) note 数与 e2e 结果文件里的 RPE note 数吻合
   输出：tests/out-pez/result.pez + 控制台/PASS 行；失败进程退出码 1
   ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const { makeZip } = require('../tools/phira-export');

const TESTS = __dirname;
const OUT_PEZ = path.join(TESTS, 'out-pez');
const CHART = path.join(OUT_PEZ, 'chart.json');
const INFO = path.join(OUT_PEZ, 'info.yml');
const PEZ = path.join(OUT_PEZ, 'result.pez');
const RESULT_TXT = path.join(TESTS, 'writechart-e2e-result.txt');
const FIXTURE_MP3 = path.join(TESTS, 'out-chart', '7509410307467324.mp3');

const ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function ymlValue(line) {
  const i = line.indexOf(':');
  let v = line.slice(i + 1).trim();
  if (/^".*"$/.test(v)) v = v.slice(1, -1);
  return v;
}

function parseInfo(text) {
  const refs = {};
  for (const line of String(text).split(/\r?\n/)) {
    if (/^chart:/i.test(line)) refs.chart = ymlValue(line);
    else if (/^music:/i.test(line)) refs.music = ymlValue(line);
    else if (/^illustration:/i.test(line)) refs.illustration = ymlValue(line);
  }
  return refs;
}

/* ---------- 最小 ZIP 读取器（仅支持 store，与 makeZip 对应） ---------- */

function readZip(buf) {
  // 找 EOCD
  let eocd = -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('EOCD not found');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('central header sig mismatch @' + off);
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    // 本地头定位数据
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('local header sig mismatch @' + localOff);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const data = buf.slice(dataStart, dataStart + compSize);
    entries.push({ name, method, size: compSize, data });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function expectedRpeNoteCount() {
  try {
    const txt = fs.readFileSync(RESULT_TXT, 'utf8');
    const m = txt.match(/RPE note 数\s*:\s*(\d+)/);
    return m ? Number(m[1]) : null;
  } catch (e) { return null; }
}

function main() {
  const errors = [];
  if (!fs.existsSync(CHART)) errors.push('缺少 ' + CHART + '（先跑 writechart-e2e.js）');
  if (!fs.existsSync(INFO)) errors.push('缺少 ' + INFO);
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }

  const chartJson = fs.readFileSync(CHART, 'utf8');
  const infoText = fs.readFileSync(INFO, 'utf8');
  const refs = parseInfo(infoText);

  if (!refs.chart) errors.push('info.yml 缺 chart: 引用');
  if (!refs.music) errors.push('info.yml 缺 music: 引用');
  if (!refs.illustration) errors.push('info.yml 缺 illustration: 引用');

  const audioData = fs.existsSync(FIXTURE_MP3)
    ? fs.readFileSync(FIXTURE_MP3)
    : Buffer.from('placeholder audio');

  const entries = [
    { name: refs.chart || 'chart.json', data: Buffer.from(chartJson, 'utf8') },
    { name: refs.music || 'song.mp3', data: audioData },
    { name: refs.illustration || 'cover.jpg', data: ONE_PNG }
  ];

  const pezBuf = makeZip(entries);
  fs.writeFileSync(PEZ, pezBuf);

  // 回读校验
  const back = readZip(pezBuf);
  const names = back.map((e) => e.name);

  for (const ref of [refs.chart, refs.music, refs.illustration]) {
    if (ref && !names.includes(ref)) errors.push('条目缺失：' + ref);
  }

  let parsed = null;
  const chartEntry = back.find((e) => e.name === refs.chart);
  try {
    parsed = JSON.parse(chartEntry.data.toString('utf8'));
  } catch (e) {
    errors.push('chart.json JSON.parse 失败：' + e.message);
  }

  let rpeNotes = -1;
  if (parsed) {
    const lines = parsed.judgeLineList || [];
    rpeNotes = lines.reduce((a, l) => a + (Array.isArray(l.notes) ? l.notes.length : 0), 0);
  }

  const expected = expectedRpeNoteCount();
  if (expected != null && rpeNotes >= 0 && rpeNotes !== expected) {
    errors.push('note 数不吻合：ZIP 内 ' + rpeNotes + '，e2e 结果 ' + expected);
  }

  console.log('---- pez-verify 结果 ----');
  console.log('pez 路径      : ' + PEZ);
  console.log('pez 字节数    : ' + pezBuf.length);
  console.log('条目          : ' + names.join(', '));
  console.log('info.yml 引用 : chart=' + refs.chart + ' music=' + refs.music + ' illustration=' + refs.illustration);
  console.log('RPE note 数   : ' + rpeNotes + (expected != null ? '（e2e 结果 ' + expected + '）' : ''));

  if (errors.length) {
    console.error('\nFAIL:');
    errors.forEach((e) => console.error('  - ' + e));
    process.exit(1);
  }
  console.log('\nPASS: 条目名与 info.yml 一致，chart.json 可解析，note 数吻合。');
}

main();
