/* =====================================================================
   N.I.N.G. Beat 谱面导入：RPE（Phira / Re:PhiEdit 的 chart.json）与 PEC
   输出与 analysis-core.buildChart 相同的谱面结构：
   { version, bpm, duration, lanes, notes:[{t,lane,type,a,dur}] }
   - RPE 的 positionX 是相对判定线中心的屏幕坐标（±450 为屏幕边缘）
   - PEC 的 X 坐标是 0..2048（1024 为中心），这里统一归一化到 [-1,1]
   - 动态判定线的旋转/位移不模拟，只保留音符的 X 位置 + 时间
   ===================================================================== */
(function (global) {
  'use strict';

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function num(v, d) { var x = Number(v); return isFinite(x) ? x : (d || 0); }

  function beatOf(t) {
    if (Array.isArray(t)) return num(t[0]) + (num(t[2], 1) ? num(t[1]) / num(t[2], 1) : 0);
    return num(t);
  }

  function makeTimeAt(bpmList, offsetSec) {
    var segs = (bpmList || []).map(function (b) {
      return { beat: beatOf(b.startTime), bpm: num(b.bpm, 120) };
    }).filter(function (s) { return s.bpm > 0; });
    segs.sort(function (a, b) { return a.beat - b.beat; });
    if (!segs.length) segs = [{ beat: 0, bpm: 120 }];
    if (segs[0].beat > 0) segs.unshift({ beat: 0, bpm: segs[0].bpm });

    return function (beat) {
      var t = 0;
      for (var i = 0; i < segs.length; i++) {
        var s = segs[i].beat;
        var e = i + 1 < segs.length ? segs[i + 1].beat : Infinity;
        if (beat <= s) break;
        var end = Math.min(beat, e);
        t += (end - s) * 60 / segs[i].bpm;
        if (beat <= e) return t + offsetSec;
      }
      // 超过最后一个 BPM 段：用最后一段继续外推
      var last = segs[segs.length - 1];
      return t + Math.max(0, beat - last.beat) * 60 / last.bpm + offsetSec;
    };
  }

  function laneFromX(nx, lanes, bias) {
    // nx ∈ [-1,1] → 0..lanes-1；边界音落在最外轨
    // RPE/PEC 里大量音符正好在正中心（x=0），直接 floor 会全挤到中右一轨；
    // 中心附近按序号在中间两轨交替，手感才像 Phigros 的左右手交替。
    if (Math.abs(nx) < 0.03 && lanes >= 2) {
      if (lanes === 4) return (bias || 0) % 2 ? 1 : 2;
      return (bias || 0) % 2;
    }
    return clamp(Math.floor((nx + 1) * 0.5 * lanes), 0, lanes - 1);
  }

  function finish(notes, meta, lanes, duration) {
    notes.sort(function (a, b) { return a.t - b.t || a.lane - b.lane; });
    // 同轨 30ms 内去重（导入谱里偶发重叠）
    var clean = [];
    for (var i = 0; i < notes.length; i++) {
      var n = notes[i], p = clean[clean.length - 1];
      if (p && p.lane === n.lane && Math.abs(p.t - n.t) < 0.03) {
        if (n.type === 'hold' && p.type !== 'hold') clean[clean.length - 1] = n;
        continue;
      }
      clean.push(n);
    }
    var holds = 0, accents = 0;
    clean.forEach(function (n2) { if (n2.type === 'hold') holds++; if (n2.a) accents++; });
    var maxT = clean.length ? clean[clean.length - 1].t : 0;
    return {
      version: 3.2,
      imported: true,
      bpm: Math.round(num(meta.bpm, 120) * 100) / 100,
      duration: Math.max(num(duration, 0), maxT + 0.5),
      lanes: lanes,
      difficulty: meta.level || 'IN',
      notes: clean,
      stats: {
        total: clean.length, tap: clean.length - holds, hold: holds, accent: accents,
        lyric: 0, nps: Math.round((clean.length / Math.max(1, num(duration, maxT))) * 100) / 100,
      },
      title: meta.name || '', artist: meta.composer || '', charter: meta.charter || '',
    };
  }

  /* ---------------- RPE (Re:PhiEdit / Phira chart.json) ---------------- */
  function parseRpe(obj, lanes, opts) {
    lanes = lanes || 4;
    var meta = obj.META || {};
    var bpmList = obj.BPMList || (obj.bpm ? [{ bpm: obj.bpm, startTime: [0, 0, 1] }] : []);
    var offsetSec = (num(obj.offset, 0) + num(meta.offset, 0)) / 1000;
    var timeAt = makeTimeAt(bpmList, offsetSec);
    var notes = [];
    var seq = 0;
    (obj.judgeLineList || []).forEach(function (jl) {
      var list = jl.notes || [];
      // 兼容部分导出器把音符放在 eventLayers[].notes
      (jl.eventLayers || []).forEach(function (ev) { if (ev && ev.notes) list = list.concat(ev.notes); });
      list.forEach(function (nt) {
        if (!nt || nt.isFake) return;
        var startBeat = beatOf(nt.startTime);
        var t = timeAt(startBeat);
        if (!(t >= 0)) return;
        var x = num(nt.positionX, 0) / 450;
        var lane = laneFromX(clamp(x, -1, 1), lanes, seq++);
        var type = nt.type === 2 ? 'hold' : 'tap';
        var dur = 0;
        if (type === 'hold') {
          dur = timeAt(beatOf(nt.endTime)) - t;
          dur = Math.max(0.12, Math.min(6, dur));
        }
        notes.push({
          t: Math.round(t * 1000) / 1000, lane: lane, type: type,
          a: nt.type === 3 || nt.type === 4 ? 1 : (nt.type === 2 ? 0 : 0),
          dur: dur,
        });
      });
    });
    var firstBpm = bpmList[0] ? num(bpmList[0].bpm, 120) : 120;
    return finish(notes, {
      bpm: firstBpm, name: meta.name, composer: meta.composer, charter: meta.charter,
      level: meta.level,
    }, lanes, num(meta.duration, opts && opts.duration) || (notes.length ? notes[notes.length - 1].t + 3 : 0));
  }

  /* ---------------- PEC (PhiEditer Chart) ---------------- */
  function parsePec(text, lanes, opts) {
    lanes = lanes || 4;
    var lines = String(text || '').split(/\r?\n/);
    var offsetMs = 0, bpmList = [], notes = [];
    var sawOffset = false;
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i].trim();
      if (!raw || raw[0] === '#') continue;
      if (!sawOffset && /^[-+]?\d+(\.\d+)?$/.test(raw)) { offsetMs = num(raw); sawOffset = true; continue; }
      if (/^bp\b/i.test(raw)) {
        var bp = raw.split(/\s+/);
        if (bp.length >= 3) bpmList.push({ bpm: num(bp[2]), startTime: [num(bp[1]), 0, 1] });
        continue;
      }
      var m = /^n([1-4])\s+(\d+)\s+(.*)$/i.exec(raw);
      if (!m) continue;
      var type = +m[1];
      var f = m[3].split(/\s+/).map(Number);
      // n1/3/4: line beat x above fake   n2: line startBeat endBeat x above fake
      var beat, endBeat, x, fake;
      if (type === 2) {
        beat = f[0]; endBeat = f[1]; x = f[2]; fake = f[4];
      } else {
        beat = f[0]; endBeat = beat; x = f[1]; fake = f[3];
      }
      if (!isFinite(beat) || !isFinite(x)) continue;
      if (fake === 1) continue;
      notes.push({ beat: beat, end: endBeat, x: x, type: type });
    }
    var timeAt = makeTimeAt(bpmList, offsetMs / 1000);
    var out = [];
    notes.forEach(function (n, i) {
      var t = timeAt(n.beat);
      if (!(t >= 0)) return;
      var nx = clamp((n.x - 1024) / 1024, -1, 1);
      var dur = n.type === 2 ? Math.max(0.12, Math.min(6, timeAt(n.end) - t)) : 0;
      out.push({
        t: Math.round(t * 1000) / 1000,
        lane: laneFromX(nx, lanes, i),
        type: n.type === 2 ? 'hold' : 'tap',
        a: n.type === 3 ? 1 : 0,
        dur: dur,
      });
    });
    return finish(out, {
      bpm: bpmList[0] ? num(bpmList[0].bpm) : 120,
      name: opts && opts.name, composer: opts && opts.artist, charter: opts && opts.charter,
      level: opts && opts.level,
    }, lanes, opts && opts.duration);
  }

  function parse(data, lanes) {
    var raw = data && data.chart;
    if (!raw && data && data.chartText) {
      var txt = String(data.chartText).trim();
      if (data.format === 'rpe' || txt[0] === '{') {
        try { raw = JSON.parse(txt); } catch (e) { throw new Error('谱面 JSON 解析失败：' + e.message); }
      } else {
        return parsePec(txt, lanes, data);
      }
    }
    if (!raw) throw new Error('谱面内容为空');
    if (raw.judgeLineList) return parseRpe(raw, lanes, data);
    if (typeof raw === 'string') return parsePec(raw, lanes, data);
    throw new Error('不认识的谱面格式：需要 RPE chart.json 或 PEC 文本');
  }

  global.ChartImport = { parse: parse, parseRpe: parseRpe, parsePec: parsePec };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.ChartImport;
})(typeof self !== 'undefined' ? self : this);
