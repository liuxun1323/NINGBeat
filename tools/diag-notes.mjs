import fs from 'node:fs';
const id = process.argv[2];
const j = JSON.parse(fs.readFileSync(`dataset/extracted/${id}/chart.json`, 'utf8'));
let top = 0, ev = 0, fakeTop = 0, fakeEv = 0;
for (const jl of j.judgeLineList || []) {
  top += (jl.notes || []).length;
  fakeTop += (jl.notes || []).filter(n => n && n.isFake).length;
  for (const e of jl.eventLayers || []) { if (e.notes) { ev += e.notes.length; fakeEv += e.notes.filter(n => n && n.isFake).length; } }
}
console.log({ top, ev, fakeTop, fakeEv, groups: (j.judgeLineGroup||[]).length, lineCount: (j.judgeLineList||[]).length });
let gNotes = 0;
for (const g of j.judgeLineGroup || []) gNotes += (g.notes || []).length;
console.log('groupNotes=', gNotes);
function walk(o, path, depth) {
  if (depth > 4) return;
  if (Array.isArray(o)) { o.forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1)); return; }
  if (o && typeof o === 'object') {
    for (const k of Object.keys(o)) if (/note/i.test(k) && Array.isArray(o[k])) console.log('notes at', path + '.' + k, o[k].length);
    for (const k of Object.keys(o)) walk(o[k], path + '.' + k, depth + 1);
  }
}
walk(j, '$', 0);
