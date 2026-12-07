// Phira 谱面采集器 · 列表元数据采集 / 本地筛选 / 下载解包入库
// 用法：
//   node tools/collect-charts.mjs list            联网分页拉全量列表
//   node tools/collect-charts.mjs filter         读本地 manifest-all 重算筛选
//   node tools/collect-charts.mjs regular1000   生成常规 1000 候选清单（本地，不下载）
//   node tools/collect-charts.mjs download [manifest] [limit]
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';

const API = 'https://api.phira.cn/chart';
const DATA = path.join(process.cwd(), 'dataset');
const RAW = path.join(DATA, 'raw');
const EXT = path.join(DATA, 'extracted');
const HEADERS = { 'User-Agent': 'NINGBeat/1.5 (local research chart collector)' };
const PAGE_SIZE = 30;

// 无歧义长词/多词团名：子串匹配（仅 composer/charter）
const KPOP_SUBSTR = [
  'aespa', 'newjeans', 'new jeans', 'blackpink', 'black pink', 'le sserafim', 'lesserafim',
  'nmixx', 'itzy', 'red velvet', '(g)i-dle', 'gidle', '여자아이들', 'stray kids',
  'seventeen', 'enhypen', 'stayc', 'mamamoo', 'dreamcatcher', 'loona', 'everglow',
  'gfriend', 'oh my girl', 'lovelyz', 'wjsn', "girls' generation", 'snsd', '2ne1',
  'hyuna', 'bigbang', 'bolbbalgan4', 'shinee', 'irene', 'jisoo', 'jennie',
];
// 短缩写/易撞词：必须整词边界匹配（仅 composer，不看 charter）
const KPOP_BOUNDARY = ['ive', 'ikon', 'kara', 'exid', 'akmu', 'zico', 'got7', 'bts', 'nct', 'psy', 'bol4'];
const HANGUL = /[\uac00-\ud7af]/;
// 非常规/高干扰风格标签：多指、键盘、多K、变轨、协调、读谱、SV 特效、整活
const EXCLUDE_TAGS = ['多指', '键盘', '多k', '多K', '变轨', '协调', '读谱', 'sv', '特效', '整活', '4k', '多指协调'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const boundaryRe = KPOP_BOUNDARY.map((t) => new RegExp(`\\b${esc(t)}\\b`, 'i'));

async function fetchJson(url, retries = 2) {
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      if (i === retries) throw e;
      await sleep(600 * (i + 1));
    }
  }
}

function kpopHit(c) {
  const artist = (c.composer || '').toLowerCase();
  if (!artist) return false;
  if (KPOP_SUBSTR.some((a) => artist.includes(a))) return true;
  if (boundaryRe.some((re) => re.test(artist))) return true;
  return false;
}

function hangulHit(c) {
  return HANGUL.test([c.name, c.composer, c.description].join(' '));
}

function badTag(c) {
  const tags = (c.tags || []).map((t) => t.toLowerCase());
  return EXCLUDE_TAGS.some((x) => tags.includes(x.toLowerCase()));
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((c) => {
    const k = `${(c.composer || '').toLowerCase().trim()}|${(c.name || '').toLowerCase().trim()}`;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}

async function list() {
  fs.mkdirSync(DATA, { recursive: true });
  const first = await fetchJson(`${API}?page=1`);
  const total = first.count;
  const pages = Math.ceil(total / PAGE_SIZE);
  const all = [...(first.results || [])];
  console.error(`total=${total} pages=${pages}`);
  for (let p = 2; p <= pages; p++) {
    const r = await fetchJson(`${API}?page=${p}`);
    all.push(...(r.results || []));
    if (p % 30 === 0) console.error(`  fetched ${all.length}/${total}`);
    await sleep(120);
  }
  fs.writeFileSync(path.join(DATA, 'manifest-all.json'), JSON.stringify(all, null, 1));
  applyFilter(all);
}

function applyFilter(all) {
  const regular = all.filter((c) => !c.hidden && !badTag(c));
  const kpop = dedupe(regular.filter(kpopHit));
  const hangul = dedupe(regular.filter((c) => !kpopHit(c) && hangulHit(c)));
  const kpopReviewed = kpop.filter((c) => c.reviewed);
  const byTag = {};
  for (const c of all) for (const t of c.tags || []) byTag[t] = (byTag[t] || 0) + 1;
  fs.writeFileSync(path.join(DATA, 'manifest-kpop.json'), JSON.stringify(kpop, null, 1));
  fs.writeFileSync(path.join(DATA, 'manifest-hangul.json'), JSON.stringify(hangul, null, 1));

  console.log(JSON.stringify({
    total: all.length,
    regular: regular.length,
    kpopConfirmed: kpop.length,
    kpopReviewed: kpopReviewed.length,
    hangulSuspect: hangul.length,
    topTags: Object.entries(byTag).sort((a, b) => b[1] - a[1]).slice(0, 20),
  }, null, 1));
  console.log('--- 确认 KPOP ---');
  for (const c of kpop) console.log(`${c.id}\t${c.name}\t${c.composer}\t${c.level}`);
  console.log('--- 韩文疑似（待人工看）---');
  for (const c of hangul.slice(0, 40)) console.log(`${c.id}\t${c.name}\t${c.composer}\t${c.level}`);
}

// 通用训练池再排除：高难/底力/故事板/特效端移植谱（hold/flick/滑动占位多）
const POOL_EXCLUDE = [
  '高难', '底力', '故事板', '故事版', 'shader', 'maimai', 'chunithm', 'arcaea',
  'orzmic', 'rotaeno', '6thpecjam', '0thpecjam', 'bof', 'bofnt', 'lnc', 'ltc', 'wrc',
  'dfc', '多指', '键盘', '多k', '多k', '变轨', '协调', '读谱', 'sv', '特效', '整活',
];

function poolBadTag(c) {
  const tags = (c.tags || []).map((t) => t.toLowerCase());
  return POOL_EXCLUDE.some((x) => tags.includes(x.toLowerCase()));
}

function buildPool(all, n = 1000) {
  const seen = new Set();
  const pool = [];
  for (const c of all) {
    if (c.hidden || poolBadTag(c)) continue;
    if (!c.reviewed) continue;
    const k = `${(c.composer || '').toLowerCase().trim()}|${(c.name || '').toLowerCase().trim()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    pool.push(c);
  }
  pool.sort((a, b) => (b.ratingCount || 0) - (a.ratingCount || 0) || (b.rating || 0) - (a.rating || 0));
  return pool.slice(0, n);
}

const AUDIO_EXT = ['.mp3', '.ogg', '.wav', '.m4a', '.opus', '.flac'];
const IMG_EXT = ['.jpg', '.jpeg', '.png', '.webp'];

function rpeStats(chartJson) {
  const st = { notes: 0, fake: 0, type: { 1: 0, 2: 0, 3: 0, 4: 0, other: 0 }, lines: 0, dur: 0 };
  const lines = chartJson.judgeLineList || [];
  st.lines = lines.length;
  const bump = (nt) => {
    if (!nt) return;
    if (nt.isFake) { st.fake++; return; }
    st.notes++;
    const t = nt.type;
    if (t === 1 || t === 2 || t === 3 || t === 4) st.type[t]++; else st.type.other++;
  };
  for (const jl of lines) {
    (jl.notes || []).forEach(bump);
    (jl.eventLayers || []).forEach((ev) => (ev && ev.notes || []).forEach(bump));
  }
  return st;
}

function pecStats(text) {
  const st = { notes: 0, fake: 0, type: { 1: 0, 2: 0, 3: 0, 4: 0 }, lines: 1, format: 'pec' };
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^n([1-4])\s+(\d+)\s+(.*)$/i.exec(raw.trim());
    if (!m) continue;
    const type = +m[1];
    const f = m[3].split(/\s+/).map(Number);
    const fake = type === 2 ? f[4] : f[3];
    if (fake === 1) { st.fake++; continue; }
    st.notes++;
    if (st.type[type] !== undefined) st.type[type]++;
  }
  return st;
}

async function downloadManifest(manifestFile, limit) {
  fs.mkdirSync(RAW, { recursive: true });
  fs.mkdirSync(EXT, { recursive: true });
  const list = JSON.parse(fs.readFileSync(path.join(DATA, manifestFile), 'utf8'));
  const jobs = list.slice(0, limit || list.length);
  const report = { ok: 0, skipped: 0, failed: [], charts: [] };
  for (const rec of jobs) {
    const dir = path.join(EXT, String(rec.id));
    const metaPath = path.join(dir, 'meta.json');
    if (fs.existsSync(metaPath)) { report.skipped++; continue; }
    if (!rec.file) { report.failed.push({ id: rec.id, reason: 'no file url' }); continue; }
    try {
      let buf;
      const rawPath = path.join(RAW, `${rec.id}.pez`);
      if (fs.existsSync(rawPath)) {
        buf = fs.readFileSync(rawPath);
      } else {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 30000);
        const res = await fetch(rec.file, { headers: HEADERS, signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(rawPath, buf);
        await sleep(150);
      }
      const zip = new AdmZip(buf);
      fs.mkdirSync(dir, { recursive: true });
      // 空间紧张模式：解压成功即删 raw 包（环境变量 KEEP_RAW=1 保留）
      const keepRaw = process.env.KEEP_RAW === '1';
      let audio = null, image = null, chartBuf = null, pecText = null;
      const jsonEntries = zip.getEntries().filter((e) => path.extname(e.entryName).toLowerCase() === '.json');
      // 谱面 json：体积最大的那个（info 类 json 很小）
      if (jsonEntries.length) {
        const chartEntry = jsonEntries.sort((a, b) => b.header.size - a.header.size)[0];
        chartBuf = chartEntry.getData();
        fs.writeFileSync(path.join(dir, 'chart.json'), chartBuf);
      }
      const pecEntry = zip.getEntries().find((e) => /\.pec$/i.test(e.entryName));
      if (pecEntry) {
        pecText = pecEntry.getData().toString('utf8');
        fs.writeFileSync(path.join(dir, 'chart.pec'), pecText);
      }
      for (const e of zip.getEntries()) {
        const base = path.basename(e.entryName);
        if (!base || base.startsWith('._')) continue;
        const ext = path.extname(base).toLowerCase();
        if (AUDIO_EXT.includes(ext)) { audio = base; fs.writeFileSync(path.join(dir, base), e.getData()); }
        else if (IMG_EXT.includes(ext)) { image = base; fs.writeFileSync(path.join(dir, base), e.getData()); }
        else if (/^info\.(yml|txt|csv)$/i.test(base)) fs.writeFileSync(path.join(dir, base), e.getData());
      }
      let stats = null;
      try {
        if (chartBuf) {
          const txt = chartBuf.toString('utf8');
          if (/^(bp|cp|cm|n[1-4])\b/m.test(txt.trim())) {
            // PEC 内容被存成 .json
            pecText = txt;
            fs.writeFileSync(path.join(dir, 'chart.pec'), txt);
            stats = pecStats(txt);
          } else {
            stats = rpeStats(JSON.parse(txt));
          }
        } else if (pecText) {
          stats = pecStats(pecText);
        } else {
          stats = { error: 'no chart entry' };
        }
      } catch (e) { stats = { error: String(e.message || e) }; }
      const meta = { ...rec, audio, image, extractedAt: new Date().toISOString(), stats };
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 1));
      if (!keepRaw && rawPath && fs.existsSync(rawPath)) { try { fs.unlinkSync(rawPath); } catch (e) {} }
      report.ok++;
      report.charts.push({ id: rec.id, name: rec.name, composer: rec.composer, stats });
      console.error(`[${report.ok}] ${rec.id} ${rec.name} notes=${stats && stats.notes}`);
    } catch (e) {
      report.failed.push({ id: rec.id, reason: String(e.message || e) });
      console.error(`[fail] ${rec.id} ${e.message}`);
    }
  }
  fs.writeFileSync(path.join(DATA, 'download-report.json'), JSON.stringify(report, null, 1));
  console.log(JSON.stringify({ ok: report.ok, skipped: report.skipped, failed: report.failed.length }, null, 1));
}

const cmd = process.argv[2] || 'list';
if (cmd === 'filter') {
  const all = JSON.parse(fs.readFileSync(path.join(DATA, 'manifest-all.json'), 'utf8'));
  applyFilter(all);
} else if (cmd === 'regular1000') {
  const n = process.argv[3] ? parseInt(process.argv[3], 10) : 1000;
  const all = JSON.parse(fs.readFileSync(path.join(DATA, 'manifest-all.json'), 'utf8'));
  const pool = buildPool(all, n);
  const outFile = path.join(DATA, `manifest-pool${n}.json`);
  fs.writeFileSync(outFile, JSON.stringify(pool, null, 1));
  console.log(`pool${n} candidate=${pool.length} -> ${outFile}`);
  for (const c of pool.slice(0, 25)) console.log(`${c.id}\t${c.name}\t${c.composer}\t${(c.tags || []).join('/')}`);
} else if (cmd === 'download') {
  downloadManifest(process.argv[3] || 'manifest-kpop.json', process.argv[4] ? parseInt(process.argv[4], 10) : 0)
    .catch((e) => { console.error(e); process.exit(1); });
} else {
  list().catch((e) => { console.error(e); process.exit(1); });
}
