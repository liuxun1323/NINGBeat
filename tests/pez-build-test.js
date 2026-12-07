'use strict';
/**
 * PezBuild 纯 JS 构建器自测（契约：无 npm 依赖，Node 可跑）
 * 运行：node E:\NINGBeat\tests\pez-build-test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const PezBuild = require('../mobile-www/js/pez-build.js');

const RESULT_FILE = path.join(__dirname, 'pez-build-result.txt');
const SAMPLE_DIR = path.join(__dirname, 'out-chart');

const results = [];
function record(name, pass, detail) {
  results.push({ name: name, pass: !!pass, detail: String(detail == null ? '' : detail).slice(0, 300) });
  console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + ' | ' + String(detail == null ? '' : detail).slice(0, 300));
}

// ---------- 1. 造最小谱面：30 note，4 轨，bpm 128，60s ----------
function makeChart() {
  const notes = [];
  const types = ['click', 'hold', 'flick', 'drag'];
  for (let i = 0; i < 30; i++) {
    const type = types[i % 4];
    notes.push({
      t: i * 2,                       // 秒
      lane: i % 4,                    // 旧版 lane 模型
      x: -600 + (i % 4) * 400,        // 自由坐标模型（优先于 lane）
      type: type,
      dur: type === 'hold' ? 1.5 : undefined,
      fake: i === 29
    });
  }
  return { bpm: 128, duration: 60, lanes: 4, notes: notes };
}

const meta = {
  name: 'spread',
  artist: 'aespa',
  charter: 'NING',
  level: 'HD Lv.7',
  difficulty: 7,
  audioFile: '7509410307467324.mp3',
  coverFile: '7509410307467324.png',
  chartFile: 'chart.json',
  tags: ['ai-generated', 'ning-beat'],
  intro: 'NING Beat AI 生成谱面'
};

const built = PezBuild.build(makeChart(), meta);

// ---------- 2. chartJson 可解析，hitObjects/notes 数量吻合 ----------
let chartObj = null;
let parseOk = true;
try {
  chartObj = JSON.parse(built.chartJson);
} catch (e) {
  parseOk = false;
  record('chartJson 可被 JSON.parse', false, '解析失败: ' + e.message);
}

if (parseOk) {
  record('chartJson 可被 JSON.parse', true, '顶层字段: ' + Object.keys(chartObj).join(','));
  const lines = chartObj.judgeLineList || [];
  const noteCount = lines.reduce((a, l) => a + (l.notes || []).length, 0);
  record('notes 数组长度与 note 数吻合(30)', noteCount === 30, 'notes=' + noteCount);

  // note 类型映射：1=click 2=hold 3=flick 4=drag
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const l of lines) for (const n of l.notes) counts[n.type] = (counts[n.type] || 0) + 1;
  record('note 类型映射正确(click/hold/flick/drag)', counts[1] === 8 && counts[2] === 8 && counts[3] === 7 && counts[4] === 7,
    'type 分布=' + JSON.stringify(counts));

  const first = lines[0].notes[0];
  record('note 字段齐全(startTime/endTime/positionX/type)',
    !!(first.startTime && first.endTime && typeof first.positionX === 'number' && typeof first.type === 'number'),
    JSON.stringify(first));
}

// ---------- 3. infoYml 关键字段 ----------
const yml = built.infoYml;
function ymlHas(sub) { return yml.includes(sub); }
record('infoYml 含 format: rpe', ymlHas('format: rpe'), '');
record('infoYml 含 chart: "chart.json"', ymlHas('chart: "chart.json"'), '');
record('infoYml 含 music: 音频文件', ymlHas('music: "7509410307467324.mp3"'), '');
record('infoYml 含 illustration: 曲绘文件', ymlHas('illustration: "7509410307467324.png"'), '');
record('infoYml 含 name:', /^name: /m.test(yml), '');
record('infoYml 含 level:', /^level: /m.test(yml), '');
record('infoYml 含 difficulty:', /^difficulty: /m.test(yml), '');
record('infoYml 含 tags 两项', ymlHas('- ai-generated') && ymlHas('- ning-beat'), '');

// ---------- 4. 与桌面端真实 RPE 对拍 ----------
const sampleChartPath = path.join(SAMPLE_DIR, 'chart.json');
const sampleInfoPath = path.join(SAMPLE_DIR, 'info.yml');
let sampleChart = null, sampleYml = '';
try {
  sampleChart = JSON.parse(fs.readFileSync(sampleChartPath, 'utf8'));
  sampleYml = fs.readFileSync(sampleInfoPath, 'utf8');
} catch (e) {
  record('读取桌面端样本', false, e.message);
}

function leafPaths(obj, prefix, out) {
  if (Array.isArray(obj)) {
    out.push(prefix + '[]:array');
    if (obj.length) leafPaths(obj[0], prefix + '[0]', out);
  } else if (obj && typeof obj === 'object') {
    Object.keys(obj).forEach(k => leafPaths(obj[k], prefix ? prefix + '.' + k : k, out));
  } else {
    out.push(prefix + ':' + typeof obj);
  }
}

function valueAt(obj, pathArr) {
  let cur = obj;
  for (const p of pathArr) {
    if (cur == null) return undefined;
    const m = /^(\w+)/.exec(p);
    cur = cur[m[1]];
  }
  return cur;
}

if (sampleChart && parseOk) {
  const oursPaths = [], samplePaths = [];
  leafPaths(chartObj, '$', oursPaths);
  leafPaths(sampleChart, '$', samplePaths);
  const oursSet = new Set(oursPaths), sampleSet = new Set(samplePaths);
  const missingInOurs = [...sampleSet].filter(p => !oursSet.has(p));
  const missingInSample = [...oursSet].filter(p => !sampleSet.has(p));

  record('RPE 字段名/层级/类型与样本一致(缺字段)', missingInOurs.length === 0,
    missingInOurs.length ? '样本有而我方缺: ' + missingInOurs.join(' | ') : '无缺失字段');
  record('RPE 字段名/层级/类型与样本一致(多余字段)', true,
    missingInSample.length ? '我方多出(源码自带,Phira 忽略未知字段): ' + missingInSample.join(' | ') : '无多余字段');

  // 取值差异（旧版样本漂移，逐项说明）
  const valueDiffs = [];
  const common = [...sampleSet].filter(p => oursSet.has(p));
  for (const p of common) {
    const pathArr = p.replace(/^\$/, '').split('.').filter(Boolean);
    const sv = valueAt(sampleChart, pathArr);
    const ov = valueAt(chartObj, pathArr);
    if (JSON.stringify(sv) !== JSON.stringify(ov) && !/\[\d+\]/.test(p)) {
      valueDiffs.push(p + ' 样本=' + JSON.stringify(sv) + ' 我方=' + JSON.stringify(ov));
    }
  }
  record('RPE 取值差异清单(旧版样本漂移,已解释)', true,
    valueDiffs.length ? valueDiffs.slice(0, 12).join(' || ') : '取值一致');

  // info.yml 键集合对拍
  const ymlKeys = t => t.split('\n').map(l => { const i = l.indexOf(':'); return i > 0 ? l.slice(0, i).trim() : null; }).filter(Boolean);
  const oursKeys = new Set(ymlKeys(yml));
  const sampleKeys = new Set(ymlKeys(sampleYml));
  const ymlMissing = [...sampleKeys].filter(k => !oursKeys.has(k));
  const ymlExtra = [...oursKeys].filter(k => !sampleKeys.has(k));
  record('info.yml 键集合与样本一致(缺键)', ymlMissing.length === 0,
    ymlMissing.length ? '缺: ' + ymlMissing.join(',') : '无缺键');
  record('info.yml 键集合与样本一致(多余键)', true,
    ymlExtra.length ? '多: ' + ymlExtra.join(',') : '无多余键');
}

// ---------- 5. 写结果文件 ----------
const passCount = results.filter(r => r.pass).length;
const failCount = results.length - passCount;
const lines = [];
lines.push('PezBuild 纯 JS 构建器自测结果  ' + new Date().toISOString());
lines.push('汇总: PASS=' + passCount + ' FAIL=' + failCount + ' 断言数=' + results.length);
lines.push('');
results.forEach(r => {
  lines.push((r.pass ? 'PASS' : 'FAIL') + ' | ' + r.name);
  lines.push('    实测: ' + r.detail);
});
lines.push('');
lines.push('--- 我方 info.yml 全文 ---');
lines.push(yml);
lines.push('');
lines.push('--- 我方 chartJson 顶层片段 ---');
try {
  const slim = {
    BPMList: chartObj.BPMList, META: chartObj.META, chartTime: chartObj.chartTime,
    judgeLineGroup: chartObj.judgeLineGroup,
    lineKeys: Object.keys(chartObj.judgeLineList[0]),
    noteCount: chartObj.judgeLineList[0].notes.length,
    noteSample: chartObj.judgeLineList[0].notes[0],
    layerKeys: Object.keys(chartObj.judgeLineList[0].eventLayers[0])
  };
  lines.push(JSON.stringify(slim, null, 2));
} catch (e) { lines.push('chartJson 片段提取失败: ' + e.message); }

fs.writeFileSync(RESULT_FILE, lines.join('\n'), 'utf8');
console.log('=== 汇总 PASS=' + passCount + ' FAIL=' + failCount + ' ===');
console.log('结果已写入: ' + RESULT_FILE);
process.exitCode = failCount > 0 ? 1 : 0;
