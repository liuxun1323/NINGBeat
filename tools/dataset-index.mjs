import fs from 'node:fs';
import path from 'node:path';
const EXT = path.join(process.cwd(), 'dataset', 'extracted');
const dirs = fs.readdirSync(EXT).filter((d) => fs.existsSync(path.join(EXT, d, 'meta.json')));

const MIN_NOTES = 80;
const HIGH_DENSITY = 2500; // 疑似拼接/超密谱，训练时降权或剔除
const FAKE_RATIO = 0.3;

const kept = [], dropped = [];
for (const d of dirs) {
  const m = JSON.parse(fs.readFileSync(path.join(EXT, d, 'meta.json'), 'utf8'));
  const s = m.stats || {};
  if (s.error) { dropped.push({ id: m.id, name: m.name, reason: 'parse_error' }); continue; }
  const notes = s.notes || 0;
  const fake = s.fake || 0;
  const fakeRatio = notes + fake ? fake / (notes + fake) : 0;
  const flags = [];
  if (notes < MIN_NOTES) { dropped.push({ id: m.id, name: m.name, reason: `only ${notes} notes` }); continue; }
  if (notes > HIGH_DENSITY) flags.push('high_density');
  if (fakeRatio > FAKE_RATIO) flags.push('high_fake_ratio');
  if (!m.audio) flags.push('no_audio');
  kept.push({
    id: m.id, name: m.name, composer: m.composer, charter: m.charter, level: m.level,
    format: s.format || 'rpe', notes, fake, fakeRatio: +fakeRatio.toFixed(3),
    type: s.type, audio: m.audio,
    chartFile: fs.existsSync(path.join(EXT, d, 'chart.json')) ? 'chart.json' : 'chart.pec',
    dir: `extracted/${d}`, flags,
  });
}
kept.sort((a, b) => b.notes - a.notes);
const index = {
  generatedAt: new Date().toISOString(),
  thresholds: { minNotes: MIN_NOTES, highDensity: HIGH_DENSITY, fakeRatio: FAKE_RATIO },
  total: dirs.length, kept: kept.length, dropped: dropped.length,
  typeTotals: kept.reduce((acc, c) => { for (const k of [1,2,3,4]) acc[k] += c.type[k] || 0; return acc; }, {1:0,2:0,3:0,4:0}),
  kept, dropped,
};
fs.writeFileSync(path.join(process.cwd(), 'dataset', 'index.json'), JSON.stringify(index, null, 1));
console.log(JSON.stringify({ total: index.total, kept: index.kept, dropped: index.dropped, typeTotals: index.typeTotals }, null, 1));
console.log('flagged:', kept.filter((c) => c.flags.length).map((c) => `${c.id} ${c.name} [${c.flags.join(',')}] n=${c.notes} fake=${c.fake}`).join('\n'));
