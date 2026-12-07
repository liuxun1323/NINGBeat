// 验证 phira-export 的判定线事件结构与音块类型映射（合成谱，不需要音频）
'use strict';
const ex = require('../tools/phira-export.js');
const notes = []; const types = ['click', 'drag', 'flick', 'hold'];
for (let i = 0; i < 80; i++) {
  const t = 1 + i * 0.25;
  const n = { t, x: Math.round(-526 + 1052 * ((i * 7) % 13) / 12), type: types[i % 4] };
  if (n.type === 'hold') n.dur = 0.5;
  notes.push(n);
}
const beats = []; for (let i = 0; i < 200; i++) beats.push(i * 0.5);
const chart = { version: 3.3, bpm: 120, duration: 100, beats, down: 0, notes };
const j = ex.buildChart(chart, { name: 'T', diff: 'normal' });
const L = j.judgeLineList[0]; const el = L.eventLayers[0];
const out = [];
out.push('notes ' + L.notes.length + ' types ' + [...new Set(L.notes.map((n) => n.type))]);
for (const k of ['rotateEvents', 'moveYEvents', 'moveXEvents', 'alphaEvents', 'speedEvents']) {
  const arr = el[k]; let ok = true;
  for (let i = 1; i < arr.length; i++) if (arr[i].startTime[0] < arr[i - 1].endTime[0]) ok = false;
  out.push(k + ' ' + arr.length + ' contiguous=' + ok + ' first=' + JSON.stringify(arr[0].startTime) + ' lastEnd=' + JSON.stringify(arr[arr.length - 1].endTime) + ' vals=' + [...new Set(arr.map((e) => e.start))].slice(0, 8).join(','));
}
out.push(JSON.stringify(L.notes[0]));
out.push('alphaControl ' + JSON.stringify(L.alphaControl));
require('fs').writeFileSync(__dirname + '/export-check.txt', out.join('\n'), 'utf8');
console.log(out.join('\n'));
