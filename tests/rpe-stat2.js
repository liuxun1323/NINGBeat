const fs = require('fs');
const j = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const jl = j.judgeLineList[0];
console.log('line keys', Object.keys(jl));
const el = (jl.eventLayers || [])[0];
console.log('layer keys', el && Object.keys(el));
console.log('layer0 notes?', el && Array.isArray(el.notes), el && el.notes && el.notes.length);
const keys = Object.keys(el || {});
for (const k of keys) {
  const v = el[k];
  if (Array.isArray(v) && v.length && typeof v[0] === 'object' && v[0] && 'startTime' in v[0]) console.log('array with notes:', k, v.length, Object.keys(v[0]));
}
