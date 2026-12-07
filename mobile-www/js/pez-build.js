/*!
 * N.I.N.G. Beat — Phira (RPE) 谱面纯 JS 构建器（UMD）
 *
 * 移植自桌面端 tools/phira-export.js（只读参考，未改动）。
 * 只做格式转换：输出 RPE chart.json 字符串 + info.yml 字符串；
 * ZIP 打包由安卓原生 java.util.zip 完成，本模块不写文件、不打包。
 *
 * 公开接口：
 *   PezBuild.build(chart, meta) -> { chartJson: "<RPE JSON 字符串>", infoYml: "<info.yml>" }
 *
 * 本文件禁止出现：require / fs / path / Buffer / Node API。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.PezBuild = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ---------------- RPE 常量（与 phira-export.js 一致） ----------------
  var RPE_WIDTH = 1350; // ±675
  var RPE_HEIGHT = 900;
  var NOTE_TYPE = { click: 1, hold: 2, flick: 3, drag: 4 };
  var LINE_Y = -270;    // Phigros/Phira 原版判定线高度
  var NOTE_SPEED = 10;  // 原版谱常用流速（speedEvents）
  var END_BEAT = 9999999;
  var EASE = { LINEAR: 1, SINE_INOUT: 6 };

  var DIFF_META = {
    normal: { difficulty: 7.0, level: 'HD Lv.7', label: 'normal' },
    hard: { difficulty: 11.0, level: 'IN Lv.11', label: 'hard' },
    expert: { difficulty: 14.0, level: 'AT Lv.14', label: 'expert' },
    relax: { difficulty: 2.0, level: 'RL Lv.2', label: 'relax' }
  };

  // ---------------- 纯函数（逐字移植自 phira-export.js） ----------------

  function triple(beat) {
    if (!Number.isFinite(beat) || beat < 0) beat = 0;
    var den = 10000;
    var i = Math.floor(beat + 1e-9);
    var num = Math.round((beat - i) * den);
    if (num >= den) {
      i += 1;
      num = 0;
    }
    return [i, num, den];
  }

  /** 旧版 lane → X 兼容换算（lane 0..n-1 铺在 ±0.78 屏宽） */
  function laneToX(lane, lanes) {
    var n = Math.max(1, Number(lanes) || 1);
    var l = Math.max(0, Math.min(n - 1, Math.round(Number(lane) || 0)));
    return ((l + 0.5) / n - 0.5) * 2 * 0.78 * 675;
  }

  // 秒 → 拍位。恒速：beat = t·bpm/60（与旧版完全一致）；变速：按 tempoMap 分段累加。
  // tempoMap = [{ t0 秒, beat0 拍, bpm }]（analysis-core buildGrid 输出）
  function makeBeatFn(chart, bpm) {
    var map = Array.isArray(chart.tempoMap) && chart.tempoMap.length > 1 ? chart.tempoMap.slice() : null;
    if (!map) {
      return {
        beat: function (t) { return Math.max(0, (Number(t) || 0) * bpm / 60); },
        bpmList: [{ bpm: bpm, beat0: 0 }],
      };
    }
    map.sort(function (a, b) { return a.beat0 - b.beat0; });
    return {
      beat: function (t) {
        t = Math.max(0, Number(t) || 0);
        var i = 0;
        while (i + 1 < map.length && map[i + 1].t0 <= t) i++;
        return map[i].beat0 + (t - map[i].t0) * map[i].bpm / 60;
      },
      bpmList: map.map(function (m) { return { bpm: m.bpm, beat0: m.beat0 }; }),
    };
  }

  function noteToRpe(note, beatOf, lanes) {
    var t0 = Number(note.t) || 0;
    var kind = NOTE_TYPE[note.type] || 1;
    if (note.type === 'tap') kind = 1; // 旧版 tap = click
    var isHold = kind === 2 && Number(note.dur) > 0.01;
    if (kind === 2 && !isHold) kind = 1;
    var start = triple(beatOf(t0));
    var end = triple(beatOf(t0 + (isHold ? Number(note.dur) : 0)));
    var x = Number.isFinite(note.x) ? note.x : laneToX(note.lane, lanes);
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
      yOffset: 0.0
    };
  }

  function ev(startTimeBeat, endTimeBeat, start, end, easingType) {
    return {
      bezier: 0,
      bezierPoints: [0, 0, 0, 0],
      easingLeft: 0,
      easingRight: 1,
      easingType: easingType || EASE.LINEAR,
      end: end,
      endTime: triple(endTimeBeat),
      linkgroup: 0,
      start: start,
      startTime: triple(startTimeBeat)
    };
  }

  function beatsOf(t, bpm) {
    return Math.max(0, (Number(t) || 0) * bpm / 60);
  }

  /**
   * 按乐句（2 小节 = 8 拍）给判定线加运动：
   * 基准水平停在原版底线高度；热句抬升并左右倾斜，句首/句尾回到 0；冷句平放。
   * 事件首尾相接、互不重叠（RPE 要求）。
   */
  function buildLineEvents(chart, beatOf) {
    var beats = Array.isArray(chart.beats) && chart.beats.length >= 8 ? chart.beats : null;
    var down = Number(chart.down) || 0;
    var duration = Number(chart.duration) || 0;
    var endBeat = Math.max(1, beatOf(duration + 1));

    var rotate = [ev(0, endBeat, 0, 0, EASE.LINEAR)];
    var moveY = [ev(0, endBeat, LINE_Y, LINE_Y, EASE.LINEAR)];
    var moveX = [ev(0, endBeat, 0, 0, EASE.LINEAR)];
    var notes = Array.isArray(chart.notes) ? chart.notes : [];

    if (beats && notes.length >= 16) {
      var phraseStarts = [];
      for (var i = down; i + 8 < beats.length; i += 8) phraseStarts.push(i);
      if (phraseStarts.length >= 2) {
        var dens = phraseStarts.map(function (bi, p) {
          var t0 = beats[bi], t1 = beats[bi + 8];
          var c = notes.filter(function (n) { return n.t >= t0 && n.t < t1; }).length;
          return c / Math.max(0.1, t1 - t0);
        });
        var mean = dens.reduce(function (a, b) { return a + b; }, 0) / dens.length;
        var hot = dens.map(function (d) { return d > mean * 1.25 && d > 0.8; });

        rotate.length = 0; moveY.length = 0;
        var tilt = 5;
        var lift = 40;
        var side = 1;
        var leadEnd = beatOf(beats[phraseStarts[0]]);
        if (leadEnd > 0) {
          rotate.push(ev(0, leadEnd, 0, 0, EASE.LINEAR));
          moveY.push(ev(0, leadEnd, LINE_Y, LINE_Y, EASE.LINEAR));
        }
        for (var p = 0; p < phraseStarts.length; p++) {
          var b0 = beatOf(beats[phraseStarts[p]]);
          var b1 = beatOf(beats[phraseStarts[p] + 4]);
          var b2 = beatOf(beats[phraseStarts[p] + 8]);
          if (hot[p]) {
            var dir = side; side = -side;
            rotate.push(ev(b0, b1, 0, dir * tilt, EASE.SINE_INOUT), ev(b1, b2, dir * tilt, 0, EASE.SINE_INOUT));
            moveY.push(ev(b0, b1, LINE_Y, LINE_Y + lift, EASE.SINE_INOUT), ev(b1, b2, LINE_Y + lift, LINE_Y, EASE.SINE_INOUT));
          } else {
            rotate.push(ev(b0, b2, 0, 0, EASE.LINEAR));
            moveY.push(ev(b0, b2, LINE_Y, LINE_Y, EASE.LINEAR));
          }
        }
        var lastB = beatOf(beats[phraseStarts[phraseStarts.length - 1] + 8]);
        rotate.push(ev(lastB, END_BEAT, 0, 0, EASE.LINEAR));
        moveY.push(ev(lastB, END_BEAT, LINE_Y, LINE_Y, EASE.LINEAR));
      }
    }
    return { rotate: rotate, moveY: moveY, moveX: moveX };
  }

  function buildChart(chart, meta) {
    var bpm = Number(chart.bpm) || 120;
    var lanes = Number(chart.lanes) || 4; // 仅旧版 lane 模型兼容
    var tf = makeBeatFn(chart, bpm);
    var notes = (chart.notes || []).map(function (n) { return noteToRpe(n, tf.beat, lanes); });
    var chartName = meta.name || 'NING Beat AI';
    var audioName = meta.audioName || 'song.wav';
    var coverName = meta.coverName || 'cover.png';
    var line = buildLineEvents(chart, tf.beat);
    var endT = END_BEAT;

    return {
      BPMList: tf.bpmList.map(function (b) { return { bpm: b.bpm, startTime: triple(b.beat0) }; }),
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
        song: audioName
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
            { alpha: 1, easing: 1, x: 9999999.0 }
          ],
          anchor: [0.5, 0.5],
          bpmfactor: 1.0,
          eventLayers: [
            {
              // alphaEvents 是 0~255
              alphaEvents: [ev(0, endT, 255, 255, EASE.LINEAR)],
              moveXEvents: line.moveX,
              moveYEvents: line.moveY,
              rotateEvents: line.rotate,
              speedEvents: [ev(0, endT, NOTE_SPEED, NOTE_SPEED, EASE.LINEAR)]
            }
          ],
          extended: {},
          notes: notes,
          isCover: 0,
          zOrder: 0,
          attachUI: null,
          posControl: [],
          sizeControl: [],
          yControl: []
        }
      ]
    };
  }

  function yamlString(v) {
    return JSON.stringify(String(v == null ? '' : v));
  }

  function buildInfo(chart, meta) {
    var audioName = meta.audioName || 'song.wav';
    var coverName = meta.coverName || 'cover.png';
    var chartFile = meta.chartFile || 'chart.json';
    var diffMeta = DIFF_META[meta.diff] || DIFF_META.normal;
    var tags = Array.isArray(meta.tags) && meta.tags.length ? meta.tags : ['ai-generated', 'ning-beat'];
    var lines = [
      'id: null',
      'uploader: null',
      'name: ' + yamlString(meta.name || 'NING Beat AI'),
      'difficulty: ' + Number(meta.difficulty != null ? meta.difficulty : diffMeta.difficulty),
      'level: ' + yamlString(meta.level || diffMeta.level),
      'charter: ' + yamlString(meta.charter || 'NING Beat AI'),
      'composer: ' + yamlString(meta.composer || meta.artist || 'Unknown'),
      'illustrator: ' + yamlString(meta.illustrator || meta.artist || 'Unknown'),
      'chart: ' + yamlString(chartFile),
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
      'tags:'
    ];
    tags.forEach(function (t) { lines.push('- ' + String(t)); });
    lines.push(
      'intro: ' + yamlString(meta.intro || 'NING Beat AI 生成谱面'),
      'holdPartialCover: false',
      'created: null',
      'updated: null',
      'chartUpdated: null',
      ''
    );
    return lines.join('\n');
  }

  // ---------------- 对外入口 ----------------

  /**
   * @param chart  analysis-core 谱面对象 { notes:[{t,x,lane,type,dur?,fake?}], bpm, duration, beats?, down?, lanes? }
   * @param meta  { name, artist, charter, level, difficulty, audioFile, coverFile, chartFile, tags, intro, diff? }
   * @returns {{chartJson: string, infoYml: string}}
   */
  function build(chart, meta) {
    chart = chart || {};
    meta = meta || {};
    var m = {
      diff: meta.diff,
      name: meta.name,
      artist: meta.artist,
      composer: meta.composer || meta.artist,
      illustrator: meta.illustrator,
      charter: meta.charter,
      intro: meta.intro,
      level: meta.level,
      difficulty: meta.difficulty,
      audioName: meta.audioFile || meta.audioName || 'song.wav',
      coverName: meta.coverFile || meta.coverName || 'cover.png',
      chartFile: meta.chartFile || 'chart.json',
      tags: meta.tags
    };
    var chartObj = buildChart(chart, m);
    return {
      chartJson: JSON.stringify(chartObj, null, 2),
      infoYml: buildInfo(chart, m)
    };
  }

  return {
    build: build,
    // 内部纯函数导出，仅供自测与调试
    _triple: triple,
    _laneToX: laneToX,
    _noteToRpe: noteToRpe,
    _ev: ev,
    _beatsOf: beatsOf,
    _buildLineEvents: buildLineEvents,
    _buildChart: buildChart,
    _buildInfo: buildInfo,
    _yamlString: yamlString,
    NOTE_TYPE: NOTE_TYPE,
    LINE_Y: LINE_Y,
    NOTE_SPEED: NOTE_SPEED
  };
});
