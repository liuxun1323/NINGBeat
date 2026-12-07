/* 采样 Phira 在线谱库真实谱面，统计音块落点 / 类型 / 密度 / X / fake 比例。
 * 运行：node sample.mjs [最大谱面数]
 * 产物：report.json（明细+汇总）、report.txt（人读）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileP = promisify(execFile);

const ROOT = path.dirname(new URL(import.meta.url).pathname.replace(/^\//, ''));
const PEZ_DIR = path.join(ROOT, 'pez');
const UA = 'NINGBeat/1.2';
const API = 'https://api.phira.cn';

const KPOP = [
  'aespa', 'Blackpink', 'NewJeans', 'IVE', 'LE SSERAFIM', 'NMIXX', 'ITZY',
  'Red Velvet', 'TWICE', 'GIDLE', 'Babymonster', 'KISS OF LIFE', 'STAYC',
  '少女时代', 'TAEYEON', 'IU', 'HYUNA', 'BTS', 'Stray Kids',
  'SEVENTEEN', 'NCT', 'EXO', 'TXT', 'ENHYPEN', 'RIIZE', 'BOYNEXTDOOR',
  'PLAVE', 'XG', 'PURPLE KISS', 'Billlie', 'loona', 'Ditto', 'Supernova',
];
const OTHERS = ['Kobaryo', 'HyuN', 'Atena', 'Matryoshka', 'HOYO-MiX', 'ado', 'Utada'];
const KEYWORDS = [...KPOP, ...OTHERS];

const LIMIT = Number(process.argv[2] || 30);

function num(v, d) { const x = Number(v); return Number.isFinite(x) ? x : (d || 0); }
function beatOf(t) {
  if (Array.isArray(t)) return num(t[0]) + (num(t[2], 1) ? num(t[1]) / num(t[2], 1) : 0);
  return num(t);
}
function makeTimeAt(bpmList, offsetSec) {
  let segs = (bpmList || []).map(b => ({ beat: beatOf(b.startTime), bpm: num(b.bpm, 120) })).filter(s => s.bpm > 0);
  segs.sort((a, b) => a.beat - b.beat);
  if (!segs.length) segs = [{ beat: 0, bpm: 120 }];
  if (segs[0].beat > 0) segs.unshift({ beat: 0, bpm: segs[0].bpm });
  return beat => {
    let t = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i].beat, e = i + 1 < segs.length ? segs[i + 1].beat : Infinity;
      if (beat <= s) break;
      const end = Math.min(beat, e);
      t += (end - s) * 60 / segs[i].bpm;
      if (beat <= e) return t + offsetSec;
    }
    const last = segs[segs.length - 1];
    return t + Math.max(0, beat - last.beat) * 60 / last.bpm + offsetSec;
  };
}

async function search(kw) {
  try {
    const r = await fetch(`${API}/chart?pageNum=20&page=1&search=${encodeURIComponent(kw)}`, { headers: { 'User-Agent': UA } });
    const j = await r.json();
    return j.results || [];
  } catch (e) { return []; }
}

async function detail(id) {
  const r = await fetch(`${API}/chart/${id}`, { headers: { 'User-Agent': UA } });
  return r.json();
}

async function unpack(zip, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  await execFileP(tar, ['-xf', zip, '-C', dest], { windowsHide: true });
}

function findChart(dir) {
  // 1) info.yml 的 chart 字段指明主谱面文件
  const yml = ['info.yml', 'info.txt'].map(f => path.join(dir, f)).find(p => fs.existsSync(p));
  if (yml) {
    const m = fs.readFileSync(yml, 'utf8').match(/^\s*chart\s*:\s*['"]?([^\s'"]+)['"]?/m);
    if (m) {
      const cand = path.join(dir, m[1]);
      if (fs.existsSync(cand)) return cand;
    }
  }
  // 2) 兜底：排除 extra.json，取体积最大的 .json
  let best = null, bestSize = 0;
  const walk = d => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.json$/i.test(f.name) && f.name.toLowerCase() !== 'extra.json') {
        const s = fs.statSync(p).size;
        if (s > bestSize) { best = p; bestSize = s; }
      }
    }
  };
  walk(dir);
  return best;
}

function analyzeChart(obj, kw) {
  const meta = obj.META || {};
  const bpmList = obj.BPMList || (obj.bpm ? [{ bpm: obj.bpm, startTime: [0, 0, 1] }] : []);
  const offsetSec = (num(obj.offset, 0) + num(meta.offset, 0)) / 1000;
  const timeAt = makeTimeAt(bpmList, offsetSec);
  const firstBpm = bpmList[0] ? num(bpmList[0].bpm, 120) : 120;

  const notes = [];
  let fake = 0;
  const push = nt => {
    if (!nt) return;
    if (nt.isFake) { fake++; return; }
    const startBeat = beatOf(nt.startTime);
    const t = timeAt(startBeat);
    if (!(t >= 0)) return;
    const type = nt.type === 2 ? 'hold' : nt.type === 3 ? 'flick' : nt.type === 4 ? 'drag' : 'click';
    notes.push({ t, beat: startBeat, type, x: num(nt.positionX, 0) });
  };
  (obj.judgeLineList || []).forEach(jl => {
    (jl.notes || []).forEach(push);
    (jl.eventLayers || []).forEach(ev => { if (ev && ev.notes) ev.notes.forEach(push); });
  });

  if (notes.length < 5) return null;

  notes.sort((a, b) => a.t - b.t);
  const duration = Math.max(notes[notes.length - 1].t + 2, 1);

  // 网格偏移（16 分网格：每拍 4 格）。d = 离最近 16 分格的拍差。
  const bins = { on16: 0, on8: 0, on4: 0, off: 0 };
  const phase = []; // 0..0.5 拍距离
  let minGap = Infinity, gaps = [];
  const typeCount = { click: 0, hold: 0, flick: 0, drag: 0 };
  const xBucket = { center: 0, inner: 0, outer: 0 };

  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const d = Math.abs(n.beat - Math.round(n.beat * 4) / 4); // 离 16 分格
    phase.push(Math.round(d * 1000) / 1000);
    if (d <= 0.0625) bins.on16++;
    else if (d <= 0.125) bins.on8++;
    else if (d <= 0.25) bins.on4++;
    else bins.off++;
    typeCount[n.type] = (typeCount[n.type] || 0) + 1;
    const ax = Math.abs(n.x) / 450;
    if (ax < 0.15) xBucket.center++; else if (ax < 0.5) xBucket.inner++; else xBucket.outer++;
    if (i > 0) { const g = n.t - notes[i - 1].t; gaps.push(g); minGap = Math.min(minGap, g); }
  }
  gaps.sort((a, b) => a - b);
  const gapMed = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;

  return {
    name: meta.name || obj.name || '', composer: meta.composer || obj.composer || '',
    level: meta.level || obj.level || '', charter: meta.charter || obj.charter || '',
    kw: kw || '', kpop: KPOP.some(k => (kw || '').toLowerCase().includes(k.toLowerCase())),
    bpm: Math.round(firstBpm * 100) / 100,
    notes: notes.length, fake, fakeRatio: Math.round(fake / (notes.length + fake) * 1000) / 1000,
    duration: Math.round(duration * 10) / 10,
    nps: Math.round(notes.length / duration * 100) / 100,
    gapMedian: Math.round(gapMed * 1000) / 1000,
    gapMin: Math.round(minGap * 1000) / 1000,
    type: typeCount,
    typeRatio: Object.fromEntries(Object.entries(typeCount).map(([k, v]) => [k, Math.round(v / notes.length * 1000) / 1000])),
    grid: {
      on16: Math.round(bins.on16 / notes.length * 1000) / 1000,
      on8: Math.round(bins.on8 / notes.length * 1000) / 1000,
      on4: Math.round(bins.on4 / notes.length * 1000) / 1000,
      off: Math.round(bins.off / notes.length * 1000) / 1000,
    },
    x: {
      center: Math.round(xBucket.center / notes.length * 1000) / 1000,
      inner: Math.round(xBucket.inner / notes.length * 1000) / 1000,
      outer: Math.round(xBucket.outer / notes.length * 1000) / 1000,
    },
  };
}

function avg(arr) { return arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length * 1000) / 1000 : 0; }
function median(arr) { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }

async function main() {
  // 1. 聚合搜索结果，去重
  const seen = new Map();
  for (const kw of KEYWORDS) {
    const rs = await search(kw);
    for (const r of rs) if (r && r.id && !seen.has(r.id)) seen.set(r.id, Object.assign({}, r, { kw }));
  }
  let candidates = [...seen.values()];
  // 优先有人气/稳定的，再按评分排
  candidates.sort((a, b) => ((b.rating || 0) - (a.rating || 0)) || ((b.ratingCount || 0) - (a.ratingCount || 0)));
  candidates = candidates.slice(0, LIMIT);
  console.log(`[search] 去重后 ${seen.size} 个，取前 ${candidates.length} 个采样`);

  const charts = [];
  let i = 0;
  for (const c of candidates) {
    i++;
    try {
      const d = await detail(c.id);
      if (!d.file) { console.log(`  skip #${i} ${c.name}（无文件）`); continue; }
      const zip = path.join(PEZ_DIR, `${c.id}.pez`);
      const res = await fetch(d.file, { headers: { 'User-Agent': UA } });
      if (!res.ok) { console.log(`  skip #${i} ${c.name}（下载 ${res.status}）`); continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(zip, buf);
      const dest = path.join(PEZ_DIR, String(c.id));
      await unpack(zip, dest);
      const chartPath = findChart(dest);
      if (!chartPath) { console.log(`  skip #${i} ${c.name}（无 chart.json）`); continue; }
      const obj = JSON.parse(fs.readFileSync(chartPath, 'utf8'));
      const stat = analyzeChart(obj, c.kw);
      if (!stat) { console.log(`  skip #${i} ${c.name}（音符过少）`); continue; }
      charts.push(stat);
      console.log(`  ok  #${i} ${stat.name} / ${stat.composer} | ${stat.level} | notes=${stat.notes} nps=${stat.nps} off=${stat.grid.off} hold=${stat.typeRatio.hold}`);
      fs.rmSync(zip, { force: true });
      fs.rmSync(dest, { recursive: true, force: true });
    } catch (e) {
      console.log(`  err #${i} ${c.name}：${e.message}`);
    }
  }

  // 2. 汇总
  function buildSummary(list) {
    const sum = {
      count: list.length,
      nps: { mean: avg(list.map(c => c.nps)), median: Math.round(median(list.map(c => c.nps)) * 100) / 100 },
      gapMedian: { mean: avg(list.map(c => c.gapMedian)), median: Math.round(median(list.map(c => c.gapMedian)) * 1000) / 1000 },
      typeRatio: {}, grid: {}, x: {},
      fakeRatio: { mean: avg(list.map(c => c.fakeRatio)), median: Math.round(median(list.map(c => c.fakeRatio)) * 1000) / 1000 },
    };
    for (const k of ['click', 'hold', 'flick', 'drag']) sum.typeRatio[k] = avg(list.map(c => c.typeRatio[k]));
    for (const k of ['on16', 'on8', 'on4', 'off']) sum.grid[k] = avg(list.map(c => c.grid[k]));
    for (const k of ['center', 'inner', 'outer']) sum.x[k] = avg(list.map(c => c.x[k]));
    return sum;
  }
  const all = buildSummary(charts);
  const kpop = buildSummary(charts.filter(c => c.kpop));
  const sum = { all, kpop };

  fs.writeFileSync(path.join(ROOT, 'report.json'), JSON.stringify({ summary: sum, charts }, null, 2));

  function fmt(label, s) {
    const l = [];
    l.push(`【${label}】谱面数：${s.count}`);
    l.push(`NPS 均值=${s.nps.mean} 中位=${s.nps.median}；间隔(秒) 中位=${s.gapMedian.median}`);
    l.push(`类型：click=${s.typeRatio.click} hold=${s.typeRatio.hold} flick=${s.typeRatio.flick} drag=${s.typeRatio.drag}`);
    l.push(`网格：on16=${s.grid.on16} on8=${s.grid.on8} on4=${s.grid.on4} off(切分)=${s.grid.off}`);
    l.push(`X：center=${s.x.center} inner=${s.x.inner} outer=${s.x.outer}；fake 中位=${s.fakeRatio.median}`);
    return l.join('\n');
  }
  const lines = [fmt('全部', all), '', fmt('KPOP', kpop), ''];
  for (const c of charts) {
    lines.push(`${c.kpop ? '[K]' : '[ ]'} ${c.name} / ${c.composer} | ${c.level} | bpm=${c.bpm} notes=${c.notes} nps=${c.nps} gap=${c.gapMedian} | click=${c.typeRatio.click} hold=${c.typeRatio.hold} flick=${c.typeRatio.flick} drag=${c.typeRatio.drag} | on16=${c.grid.on16} on8=${c.grid.on8} on4=${c.grid.on4} off=${c.grid.off} | xC=${c.x.center} xI=${c.x.inner} xO=${c.x.outer} fake=${c.fakeRatio}`);
  }
  fs.writeFileSync(path.join(ROOT, 'report.txt'), lines.join('\n'));
  console.log('\n[summary]');
  console.log(fmt('全部', all));
  console.log('');
  console.log(fmt('KPOP', kpop));
}

main().catch(e => { console.error(e); process.exit(1); });
