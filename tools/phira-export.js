'use strict';

/**
 * NING Beat -> Phira (RPE) 谱面包导出器
 *
 * 输入：analysis-core.js 生成的单难度 chart 对象（v3.3，Phira 自由坐标模型）
 *   { bpm, duration, difficulty, beats, down, notes:[{ t, x, type: click|drag|flick|hold, dur? }] }
 *   兼容旧版 lane 模型：{ lanes, notes:[{ t, lane, type: tap|hold }] }（lane 会被换算成 X）
 * 输出：Phira 可直接读取的原版结构
 *   chart.json  RPE 160 谱面（判定线 + eventLayer + speedEvents + 原版音块类型）
 *   info.yml    Phira 谱面信息
 *   song.wav    音频（调用方保证是 Phira 可解码的格式）
 *   cover.png   曲绘
 *
 * 这个模块只做格式转换，不参与判定；判定/渲染全部由 Phira 原码负责：
 *   - 键盘：任意键命中全局最早的 click/hold；按住任意键时 drag/flick 自动通过
 *   - 音块类型映射（Phira rpe.rs）：1=click 2=hold 3=flick 4=drag
 */

const fs = require('fs');
const path = require('path');

const DIFF_META = {
  normal: { difficulty: 7.0, level: 'HD Lv.7', label: 'normal' },
  hard: { difficulty: 11.0, level: 'IN Lv.11', label: 'hard' },
  expert: { difficulty: 14.0, level: 'AT Lv.14', label: 'expert' },
  relax: { difficulty: 2.0, level: 'RL Lv.2', label: 'relax' },
};

/* ---------------- RPE 常量（与 Phira prpr/src/parse/rpe.rs 一致） ---------------- */
const RPE_WIDTH = 1350; // ±675
const RPE_HEIGHT = 900;
const NOTE_TYPE = { click: 1, hold: 2, flick: 3, drag: 4 };
const LINE_Y = -270;     // Phigros/Phira 原版判定线高度（屏幕 80% 处；moveY 900 = 整屏高）
const NOTE_SPEED = 10;   // 原版谱常用流速（speedEvents）。没有 speedEvents 时 Phira 的判定线高度恒为 0，音块不会下落
const END_BEAT = 9999999;
const EASE = { LINEAR: 1, SINE_INOUT: 6 };

function triple(beat) {
  if (!Number.isFinite(beat) || beat < 0) beat = 0;
  const den = 10000;
  let i = Math.floor(beat + 1e-9);
  let num = Math.round((beat - i) * den);
  if (num >= den) {
    i += 1;
    num = 0;
  }
  return [i, num, den];
}

/** 旧版 lane → X 兼容换算（lane 0..n-1 铺在 ±0.78 屏宽） */
function laneToX(lane, lanes) {
  const n = Math.max(1, Number(lanes) || 1);
  const l = Math.max(0, Math.min(n - 1, Math.round(Number(lane) || 0)));
  return ((l + 0.5) / n - 0.5) * 2 * 0.78 * 675;
}

function noteToRpe(note, bpm, lanes) {
  const t0 = Number(note.t) || 0;
  let kind = NOTE_TYPE[note.type] || 1;
  if (note.type === 'tap') kind = 1; // 旧版 tap = click
  const isHold = kind === 2 && Number(note.dur) > 0.01;
  if (kind === 2 && !isHold) kind = 1;
  const start = triple(t0 * bpm / 60);
  const end = triple((t0 + (isHold ? Number(note.dur) : 0)) * bpm / 60);
  const x = Number.isFinite(note.x) ? note.x : laneToX(note.lane, lanes);
  return {
    above: 1,
    alpha: 255,
    endTime: end,
    isFake: note.fake ? 1 : 0,
    positionX: Math.round(x * 100) / 100,
    size: 1.0,
    speed: 1.0,
    startTime: start,
    type: kind,
    visibleTime: 999999,
    yOffset: 0.0,
  };
}

/* ---------------- 判定线（触发线） ---------------- */

function ev(startTimeBeat, endTimeBeat, start, end, easingType) {
  return {
    bezier: 0,
    bezierPoints: [0, 0, 0, 0],
    easingLeft: 0,
    easingRight: 1,
    easingType: easingType || EASE.LINEAR,
    end,
    endTime: triple(endTimeBeat),
    linkgroup: 0,
    start,
    startTime: triple(startTimeBeat),
  };
}

function beatsOf(t, bpm) {
  return Math.max(0, (Number(t) || 0) * bpm / 60);
}

/**
 * 按乐句（2 小节 = 8 拍）给判定线加"原版感"的运动：
 *   - 基准：水平，停在 Phigros 原版底线高度
 *   - 热句（音符密度明显高于全曲均值，通常是副歌/drop）：判定线抬升一点并左右轻微倾斜，句首/句尾回到 0
 *   - 冷句：回到基准位置，平放
 * 所有事件首尾相接、互不重叠（RPE 要求）。
 */
function buildLineEvents(chart, bpm) {
  const beats = Array.isArray(chart.beats) && chart.beats.length >= 8 ? chart.beats : null;
  const down = Number(chart.down) || 0;
  const duration = Number(chart.duration) || 0;
  const endBeat = Math.max(1, beatsOf(duration + 1, bpm));

  const rotate = [ev(0, endBeat, 0, 0, EASE.LINEAR)];
  const moveY = [ev(0, endBeat, LINE_Y, LINE_Y, EASE.LINEAR)];
  const moveX = [ev(0, endBeat, 0, 0, EASE.LINEAR)];
  const notes = Array.isArray(chart.notes) ? chart.notes : [];

  if (beats && notes.length >= 16) {
    // 以 down 所在拍为第 0 拍，每 8 拍一个乐句
    const phraseStarts = [];
    for (let i = down; i + 8 < beats.length; i += 8) phraseStarts.push(i);
    if (phraseStarts.length >= 2) {
      const dens = phraseStarts.map((bi, p) => {
        const t0 = beats[bi], t1 = beats[bi + 8];
        const c = notes.filter((n) => n.t >= t0 && n.t < t1).length;
        return c / Math.max(0.1, t1 - t0);
      });
      const mean = dens.reduce((a, b) => a + b, 0) / dens.length;
      const hot = dens.map((d) => d > mean * 1.25 && d > 0.8);

      rotate.length = 0; moveY.length = 0;
      const tilt = 5;      // 倾斜角度（度）
      const lift = 40;     // 热句抬升（RPE 单位，900 = 整屏高）
      let side = 1;
      // 第一个乐句之前的引导段：平放在基准位（事件必须从第 0 拍开始，否则插值会外推）
      const leadEnd = beatsOf(beats[phraseStarts[0]], bpm);
      if (leadEnd > 0) {
        rotate.push(ev(0, leadEnd, 0, 0, EASE.LINEAR));
        moveY.push(ev(0, leadEnd, LINE_Y, LINE_Y, EASE.LINEAR));
      }
      for (let p = 0; p < phraseStarts.length; p++) {
        const b0 = beatsOf(beats[phraseStarts[p]], bpm);
        const b1 = beatsOf(beats[phraseStarts[p] + 4], bpm);
        const b2 = beatsOf(beats[phraseStarts[p] + 8], bpm);
        if (hot[p]) {
          const dir = side; side = -side;
          rotate.push(ev(b0, b1, 0, dir * tilt, EASE.SINE_INOUT), ev(b1, b2, dir * tilt, 0, EASE.SINE_INOUT));
          moveY.push(ev(b0, b1, LINE_Y, LINE_Y + lift, EASE.SINE_INOUT), ev(b1, b2, LINE_Y + lift, LINE_Y, EASE.SINE_INOUT));
        } else {
          rotate.push(ev(b0, b2, 0, 0, EASE.LINEAR));
          moveY.push(ev(b0, b2, LINE_Y, LINE_Y, EASE.LINEAR));
        }
      }
      const lastB = beatsOf(beats[phraseStarts[phraseStarts.length - 1] + 8], bpm);
      rotate.push(ev(lastB, END_BEAT, 0, 0, EASE.LINEAR));
      moveY.push(ev(lastB, END_BEAT, LINE_Y, LINE_Y, EASE.LINEAR));
    }
  }
  return { rotate, moveY, moveX };
}

function buildChart(chart, meta) {
  const bpm = Number(chart.bpm) || 120;
  const lanes = Number(chart.lanes) || 4; // 仅旧版 lane 模型兼容
  const notes = (chart.notes || []).map((n) => noteToRpe(n, bpm, lanes));
  const chartName = meta.name || 'NING Beat AI';
  const audioName = meta.audioName || 'song.wav';
  const coverName = meta.coverName || 'cover.png';
  const line = buildLineEvents(chart, bpm);
  const endT = END_BEAT;

  return {
    BPMList: [{ bpm, startTime: [0, 0, 1] }],
    META: {
      RPEVersion: 160,
      background: coverName,
      charter: meta.charter || 'NING Beat AI',
      composer: meta.composer || meta.artist || 'Unknown',
      duration: Number(chart.duration) || 0,
      id: 'ning-ai-' + String(meta.diff || chart.difficulty || 'normal'),
      illustration: coverName,
      level: meta.level || 'HD Lv.7',
      name: chartName,
      offset: 0,
      song: audioName,
    },
    chartTime: 0,
    judgeLineGroup: ['Default'],
    judgeLineList: [
      {
        Group: 0,
        Name: 'NING AI Line',
        Texture: 'line.png',
        // 原版写法：两条 alpha=1 的事件 = "默认"（Phira 解析为无控制，等价于 255）
        alphaControl: [
          { alpha: 1, easing: 1, x: 0.0 },
          { alpha: 1, easing: 1, x: 9999999.0 },
        ],
        anchor: [0.5, 0.5],
        bpmfactor: 1.0,
        eventLayers: [
          {
            // alphaEvents 是 0~255：曾经写成 1 → 1/255 ≈ 0.4%，判定线几乎透明
            alphaEvents: [ev(0, endT, 255, 255, EASE.LINEAR)],
            moveXEvents: line.moveX,
            moveYEvents: line.moveY,
            rotateEvents: line.rotate,
            speedEvents: [ev(0, endT, NOTE_SPEED, NOTE_SPEED, EASE.LINEAR)],
          },
        ],
        extended: {},
        notes,
        isCover: 0,
        zOrder: 0,
        attachUI: null,
        posControl: [],
        sizeControl: [],
        yControl: [],
      },
    ],
  };
}

function yamlString(v) {
  return JSON.stringify(String(v == null ? '' : v));
}

function buildInfo(chart, meta) {
  const audioName = meta.audioName || 'song.wav';
  const coverName = meta.coverName || 'cover.png';
  const lines = [
    'id: null',
    'uploader: null',
    'name: ' + yamlString(meta.name || 'NING Beat AI'),
    'difficulty: ' + Number(meta.difficulty != null ? meta.difficulty : (DIFF_META[meta.diff] || DIFF_META.normal).difficulty),
    'level: ' + yamlString(meta.level || (DIFF_META[meta.diff] || DIFF_META.normal).level),
    'charter: ' + yamlString(meta.charter || 'NING Beat AI'),
    'composer: ' + yamlString(meta.composer || meta.artist || 'Unknown'),
    'illustrator: ' + yamlString(meta.illustrator || meta.artist || 'Unknown'),
    'chart: ' + yamlString('chart.json'),
    'format: rpe',
    'music: ' + yamlString(audioName),
    'illustration: ' + yamlString(coverName),
    'unlockVideo: null',
    'previewStart: 0.0',
    'previewEnd: null',
    'aspectRatio: 1.7777778',
    'backgroundDim: 0.55',
    'lineLength: 6.0',
    'offset: 0.0',
    'tip: null',
    'tags:',
    '- ai-generated',
    '- ning-beat',
    'intro: ' + yamlString(meta.intro || 'NING Beat AI 生成谱面'),
    'holdPartialCover: false',
    'created: null',
    'updated: null',
    'chartUpdated: null',
    '',
  ];
  return lines.join('\n');
}

/* ---------------- 最小 ZIP 写入器（store，无第三方依赖） ---------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(d) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((Math.floor(d.getSeconds() / 2)) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

function makeZip(entries) {
  const now = new Date();
  const { time, date } = dosTime(now);
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8
    local.writeUInt16LE(0, 8); // store
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    locals.push(local, data);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);

    offset += local.length + data.length;
  }

  const centralSize = centrals.reduce((a, b) => a + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, ...centrals, eocd]);
}

function noteStats(chartJson) {
  const counts = { click: 0, hold: 0, flick: 0, drag: 0 };
  for (const line of chartJson.judgeLineList) {
    for (const n of line.notes) {
      if (n.type === 2) counts.hold++;
      else if (n.type === 3) counts.flick++;
      else if (n.type === 4) counts.drag++;
      else counts.click++;
    }
  }
  return counts;
}

function exportChartDir(options) {
  const {
    chart,
    audioPath,
    coverPath,
    dir,
    diff,
    name,
    artist,
    charter,
    intro,
    audioName,
    coverName,
  } = options;

  if (!chart || !Array.isArray(chart.notes)) throw new Error('chart.notes is required');
  if (!audioPath || !fs.existsSync(audioPath)) throw new Error('audio file not found: ' + audioPath);
  if (!coverPath || !fs.existsSync(coverPath)) throw new Error('cover file not found: ' + coverPath);
  if (!dir) throw new Error('dir is required');

  const d = DIFF_META[diff] || DIFF_META[chart.difficulty] || DIFF_META.normal;
  const meta = {
    diff: diff || chart.difficulty || 'normal',
    name: name || 'NING Beat AI',
    composer: artist || 'Unknown',
    artist: artist || 'Unknown',
    charter: charter || 'NING Beat AI',
    intro: intro || 'NING Beat AI 生成谱面',
    level: d.level,
    difficulty: d.difficulty,
    audioName: audioName || path.basename(audioPath),
    coverName: coverName || path.basename(coverPath),
  };

  const chartJson = buildChart(chart, meta);
  const infoYml = buildInfo(chart, meta);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'chart.json'), JSON.stringify(chartJson, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'info.yml'), infoYml, 'utf8');
  fs.copyFileSync(audioPath, path.join(dir, meta.audioName));
  fs.copyFileSync(coverPath, path.join(dir, meta.coverName));
  const stats = noteStats(chartJson);
  return { dir, notes: chartJson.judgeLineList.reduce((a, l) => a + l.notes.length, 0), stats, meta };
}

/* ---------------- 导出 ---------------- */

function exportPez(options) {
  const {
    chart,
    audioPath,
    coverPath,
    outPath,
    diff,
    name,
    artist,
    charter,
    intro,
    audioName,
    coverName,
  } = options;

  if (!chart || !Array.isArray(chart.notes)) throw new Error('chart.notes is required');
  if (!audioPath || !fs.existsSync(audioPath)) throw new Error('audio file not found: ' + audioPath);
  if (!coverPath || !fs.existsSync(coverPath)) throw new Error('cover file not found: ' + coverPath);

  const d = DIFF_META[diff] || DIFF_META[chart.difficulty] || DIFF_META.normal;
  const meta = {
    diff: diff || chart.difficulty || 'normal',
    name: name || 'NING Beat AI',
    composer: artist || 'Unknown',
    artist: artist || 'Unknown',
    charter: charter || 'NING Beat AI',
    intro: intro || 'NING Beat AI 生成谱面',
    level: d.level,
    difficulty: d.difficulty,
    audioName: audioName || path.basename(audioPath),
    coverName: coverName || path.basename(coverPath),
  };

  const chartJson = buildChart(chart, meta);
  const infoYml = buildInfo(chart, meta);
  const entries = [
    { name: 'chart.json', data: Buffer.from(JSON.stringify(chartJson, null, 2), 'utf8') },
    { name: 'info.yml', data: Buffer.from(infoYml, 'utf8') },
    { name: meta.audioName, data: fs.readFileSync(audioPath) },
    { name: meta.coverName, data: fs.readFileSync(coverPath) },
  ];

  const buf = makeZip(entries);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
  const stats = noteStats(chartJson);
  return { path: outPath, bytes: buf.length, notes: chartJson.judgeLineList.reduce((a, l) => a + l.notes.length, 0), stats, meta };
}

function main() {
  const args = process.argv.slice(2);
  const opt = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
  }
  if (!opt.chart || !opt.audio || !opt.cover || !opt.out) {
    console.error('usage: node phira-export.js --chart chart.json --audio song.wav --cover cover.png --out out.pez [--diff normal] [--name ...] [--artist ...]');
    process.exit(2);
  }
  const chart = JSON.parse(fs.readFileSync(opt.chart, 'utf8'));
  const res = exportPez({
    chart,
    audioPath: opt.audio,
    coverPath: opt.cover,
    outPath: opt.out,
    diff: opt.diff,
    name: opt.name,
    artist: opt.artist,
    charter: opt.charter,
    intro: opt.intro,
  });
  console.log(JSON.stringify(res, null, 2));
}

if (require.main === module) main();

module.exports = { exportPez, exportChartDir, buildChart, buildInfo, laneToX, triple, makeZip, NOTE_TYPE, LINE_Y, NOTE_SPEED };
