import fs from 'node:fs';
import path from 'node:path';
const EXT = path.join(process.cwd(), 'dataset', 'extracted');
const dirs = fs.readdirSync(EXT).filter((d) => fs.existsSync(path.join(EXT, d, 'meta.json')));
const agg = { charts: 0, notes: 0, fake: 0, type: { 1: 0, 2: 0, 3: 0, 4: 0 }, noAudio: [] };
const rows = [];
for (const d of dirs) {
  const m = JSON.parse(fs.readFileSync(path.join(EXT, d, 'meta.json'), 'utf8'));
  const s = m.stats || {};
  agg.charts++;
  agg.notes += s.notes || 0;
  agg.fake += s.fake || 0;
  for (const k of [1, 2, 3, 4]) agg.type[k] += (s.type && s.type[k]) || 0;
  if (!m.audio) agg.noAudio.push(m.id);
  rows.push({ id: m.id, name: m.name, composer: m.composer, fmt: s.format || 'rpe', notes: s.notes, hold: (s.type && s.type[2]) || 0, t3: (s.type && s.type[3]) || 0, t4: (s.type && s.type[4]) || 0, fake: s.fake, audio: m.audio });
}
rows.sort((a, b) => b.notes - a.notes);
console.table(rows);
console.log('AGG', JSON.stringify(agg, null, 1));
const holdPct = agg.notes ? (agg.type[2] / agg.notes * 100).toFixed(1) : 0;
console.log(`hold=${holdPct}%  tap/click=${(agg.type[1] / agg.notes * 100).toFixed(1)}%  type3=${(agg.type[3] / agg.notes * 100).toFixed(1)}%  type4=${(agg.type[4] / agg.notes * 100).toFixed(1)}%`);
