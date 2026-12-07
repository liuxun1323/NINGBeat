import fs from 'node:fs';
import path from 'node:path';
const EXT = path.join(process.cwd(), 'dataset', 'extracted');
const dirs = fs.readdirSync(EXT).filter((d) => fs.existsSync(path.join(EXT, d, 'meta.json')));
const rows = [];
const err = [], noAudio = [], zero = [];
const type = { 1: 0, 2: 0, 3: 0, 4: 0 };
let notes = 0, fake = 0, rpe = 0, pec = 0;
for (const d of dirs) {
  const m = JSON.parse(fs.readFileSync(path.join(EXT, d, 'meta.json'), 'utf8'));
  const s = m.stats || {};
  if (s.error) { err.push({ id: m.id, name: m.name, error: s.error }); continue; }
  if (!m.audio) noAudio.push(m.id);
  notes += s.notes || 0; fake += s.fake || 0;
  if (s.format === 'pec') pec++; else rpe++;
  for (const k of [1, 2, 3, 4]) type[k] += (s.type && s.type[k]) || 0;
  rows.push({ id: m.id, name: m.name, notes: s.notes || 0, hold: (s.type && s.type[2]) || 0 });
  if ((s.notes || 0) === 0) zero.push({ id: m.id, name: m.name });
}
const ns = rows.map((r) => r.notes).sort((a, b) => a - b);
const p = (q) => ns[Math.floor(ns.length * q)];
console.log(JSON.stringify({
  charts: rows.length, errors: err.length, noAudio: noAudio.length,
  rpe, pec, notes, fake,
  notesMin: ns[0], p10: p(0.1), median: p(0.5), p90: p(0.9), max: ns[ns.length - 1],
  type,
}, null, 1));
console.log('--- errors ---'); err.forEach((e) => console.log(e.id, e.name, e.error));
console.log('--- zero notes ---'); zero.forEach((z) => console.log(z.id, z.name));
console.log('--- <80 notes (候选剔除) ---'); rows.filter((r) => r.notes < 80).sort((a, b) => a.notes - b.notes).forEach((r) => console.log(r.id, r.notes, r.name));
