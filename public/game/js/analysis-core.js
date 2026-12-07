/* =====================================================================
   N.I.N.G. Beat 谱面分析核心 v3.6（Web Worker 与主线程共用）
   设计目标：生成的每一个音符都"有依据"，玩家踩在歌曲的人声 / 起音上。
   - 分频段谱通量：鼓点包络（底鼓/军鼓/镲）与人声包络分开
   - 全曲自相关估 BPM（抛物线插值到小数）
   - 动态规划节拍跟踪（Ellis 2007 思路）：允许局部速度微漂，
     "全曲用同一个 BPM+相位 → 越到后面越踩不上拍" 的问题
   - 重拍（小节第一拍）相位估计
   - 谱面规则：人声起音为一等候选，鼓点为骨架/兜底；所有音符吸附到
     局部 16 分网格（真实谱 100% 贴 16 格），离格太远的弱起音丢弃。
     v3.5 起移除 fake 装饰音；fill 补拍仅限间奏长间隙。
   ===================================================================== */
(function (global) {
  'use strict';

  var TARGET_SR = 22050;
  var HOP = 256;         // ≈11.6ms / 帧
  var WIN = 1024;
  // 谱通量峰值相对真实起音的时间：帧 f 的窗覆盖 [f·HOP, f·HOP+WIN)，尖锐起音首次进入窗
  // 时通量最大，此时起音位于窗末端附近 → 峰值帧比真实起音早约 0.75·WIN（实测 3 帧 ≈ 35ms）
  var ONSET_LAT = (WIN * 0.75) / TARGET_SR;

  /* ---------- 重采样（线性插值） ---------- */
  function resample(mono, from, to) {
    if (from === to) return mono;
    var ratio = from / to;
    var n = Math.floor(mono.length / ratio);
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var x = i * ratio;
      var i0 = x | 0;
      var f = x - i0;
      var a = mono[i0] || 0;
      var b = mono[i0 + 1] || a;
      out[i] = a + (b - a) * f;
    }
    return out;
  }

  function toMono(buffer) {
    var chs = buffer.numberOfChannels;
    if (chs === 1) return buffer.getChannelData(0);
    var len = buffer.length;
    var out = new Float32Array(len);
    for (var c = 0; c < chs; c++) {
      var d = buffer.getChannelData(c);
      for (var i = 0; i < len; i++) out[i] += d[i];
    }
    var k = 1 / chs;
    for (var j = 0; j < len; j++) out[j] *= k;
    return out;
  }

  /* ---------- FFT（原地，radix-2） ---------- */
  function makeFFT(n) {
    var levels = Math.log2(n) | 0;
    var cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (var i = 0; i < n / 2; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / n);
      sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    var rev = new Uint32Array(n);
    for (var k = 0; k < n; k++) {
      var r = 0, x = k;
      for (var b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[k] = r;
    }
    return function (re, im) {
      var i2;
      for (i2 = 0; i2 < n; i2++) {
        var j = rev[i2];
        if (j > i2) {
          var t = re[i2]; re[i2] = re[j]; re[j] = t;
          t = im[i2]; im[i2] = im[j]; im[j] = t;
        }
      }
      for (var size = 2; size <= n; size <<= 1) {
        var half = size >> 1, step = n / size;
        for (var i3 = 0; i3 < n; i3 += size) {
          for (var j2 = i3, k2 = 0; j2 < i3 + half; j2++, k2 += step) {
            var c = cos[k2], s = sin[k2];
            var a = j2 + half;
            var tr = re[a] * c + im[a] * s;
            var ti = im[a] * c - re[a] * s;
            re[a] = re[j2] - tr; im[a] = im[j2] - ti;
            re[j2] += tr; im[j2] += ti;
          }
        }
      }
    };
  }

  /* ---------- 工具 ---------- */
  function percentile(arr, p) {
    if (!arr.length) return 0;
    var tmp = Array.prototype.slice.call(arr).sort(function (a, b) { return a - b; });
    return tmp[Math.min(tmp.length - 1, Math.floor(tmp.length * p))];
  }
  function normalizeBy(arr, p) {
    var v = percentile(arr, p || 0.98) || 1e-6;
    for (var i = 0; i < arr.length; i++) arr[i] /= v;
    return arr;
  }
  function smooth3(arr) {
    var out = new Float32Array(arr.length);
    for (var i = 0; i < arr.length; i++) {
      out[i] = (arr[i - 1] || 0) * 0.25 + arr[i] * 0.5 + (arr[i + 1] || 0) * 0.25;
    }
    return out;
  }

  /* ---------- 写谱可调参数（桌面端设置面板可覆盖） ----------
   * vocalThreshold：段落人声置信度阈值（>阈值的段落只踩人声起音，鼓点整段抑制）。
   * 长按分级：tapThresholdMs 以下 → Tap；[tap, minHold) → 保守 Tap；
   * [minHold, dragThreshold) → 保留 Hold；>dragThreshold → 转 Drag。
   * dragForm：超长 Hold 形态 —— A=起点 Tap + 区间内若干 Drag 点（默认）；B=单个超长 Drag。 */
  var WRITE_DEFAULTS = {
    vocalGate: true,
    vocalThreshold: 0.60,
    tapThresholdMs: 250,
    minHoldMs: 400,
    dragThresholdMs: 1200,
    dragForm: 'A',
    dragStepMs: 600,
  };
  function writeCfg(over) { return Object.assign({}, WRITE_DEFAULTS, over || {}); }
  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  /* ---------- 分频段起音包络 ---------- */
  var BANDS_HZ = [[30, 150], [150, 420], [420, 1300], [1300, 3400], [3400, 8000]];
  //        bass(底鼓)      low         mid(人声基频)  vocal(人声泛音)  high(军鼓/镲)

  // 对单路信号做 5 频段谱通量（混音 / 鼓轨 / 人声轨共用）
  // 用 SuperFlux（Böck & Widmer 2013）思路：与"前两帧的最大值"比较而不是只比上一帧，
  // 对人声颤音 / 合成器滑音更稳，软起音（人声、弦乐）不会被淹没
  function bandFlux(sig, sr, fft, win, bIdx, frames) {
    var NB = bIdx.length;
    var flux = [], mag = [];
    for (var bi = 0; bi < NB; bi++) { flux.push(new Float32Array(frames)); mag.push(new Float32Array(frames)); }
    var prev1 = new Float64Array(NB), prev2 = new Float64Array(NB);
    var re = new Float64Array(WIN), im = new Float64Array(WIN);
    for (var f = 0; f < frames; f++) {
      var off = f * HOP;
      for (var i = 0; i < WIN; i++) { re[i] = (sig[off + i] || 0) * win[i]; im[i] = 0; }
      fft(re, im);
      for (var b = 0; b < NB; b++) {
        var lo = bIdx[b][0], hi = bIdx[b][1], m = 0;
        for (var k = lo; k <= hi; k++) m += Math.hypot(re[k], im[k]);
        m = Math.log1p(m * 4);
        var ref = prev1[b] > prev2[b] ? prev1[b] : prev2[b];
        var d = m - ref;
        prev2[b] = prev1[b]; prev1[b] = m;
        flux[b][f] = d > 0 ? d : 0;
        mag[b][f] = m;
      }
    }
    for (var q = 0; q < NB; q++) { normalizeBy(flux[q], 0.98); normalizeBy(mag[q], 0.98); }
    return { flux: flux, mag: mag };
  }

  function meanOf(arr) { var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return arr.length ? s / arr.length : 0; }

  /* ---------- 段落级人声门控 ----------
   * 按 5s 窗算每段人声置信度：
   *   stems 路线：vocals/(vocals+drums) 能量比 + 人声轨谱通量密度；
   *   回退路线（无 stems）：人声频段(300–4000Hz)能量占比 + 谐波度（中频段相对高/低频）。
   * 置信度沿 ±1 窗做滑动平滑，边界线性过渡，避免段落切换生硬。 */
  function computeVocalGate(opt) {
    var frames = opt.frames, ft = opt.frameTime;
    var win = Math.max(8, Math.round(5 / ft)); // 5s 一档
    var nWin = Math.ceil(frames / win);
    var raw = new Float32Array(nWin), segs = [];
    for (var w = 0; w < nWin; w++) {
      var a = w * win, b = Math.min(frames, a + win);
      var vE = 0, dE = 0, vF = 0, dF = 0, c = 0;
      for (var f = a; f < b; f++) {
        vE += opt.vocalE[f] || 0; dE += opt.drumE[f] || 0;
        vF += opt.vocalFlux[f] || 0; dF += opt.drumFlux[f] || 0; c++;
      }
      vE /= c; dE /= c; vF /= c; dF /= c;
      var ratio = vE / (vE + dE + 1e-6);
      var density = vF / (vF + dF + 1e-6);
      // 跨窗归一化到全曲相对强弱（避免安静段被误判成人声段）
      segs.push({ t0: a * ft, t1: b * ft, vocalE: vE, drumE: dE, ratio: ratio, density: density });
      raw[w] = opt.source === 'stems'
        ? clamp01(0.65 * ratio + 0.35 * density)
        : clamp01(0.55 * ratio + 0.45 * density);
    }
    // 全曲归一：最低 20% 段压到 0，最高段映射到 1
    var lo = percentile(Array.prototype.slice.call(raw), 0.20) || 0;
    var hi = percentile(Array.prototype.slice.call(raw), 0.80) || 1;
    if (hi - lo < 1e-4) hi = lo + 1e-4;
    for (var w2 = 0; w2 < nWin; w2++) raw[w2] = clamp01((raw[w2] - lo) / (hi - lo));
    // 滑动平滑（±1 窗，即约 5–10s 的线性过渡带）
    var smooth = new Float32Array(frames);
    for (var f2 = 0; f2 < frames; f2++) {
      var w3 = Math.min(nWin - 1, Math.floor(f2 / win));
      var wL = Math.max(0, w3 - 1), wR = Math.min(nWin - 1, w3 + 1);
      smooth[f2] = (raw[wL] + raw[w3] + raw[wR]) / 3;
      segs[w3].conf = raw[w3];
      segs[w3].confSm = smooth[f2];
    }
    return { conf: smooth, segments: segs, threshold: opt.threshold, source: opt.source, winSec: 5 };
  }

  // stems（可选）：{ drums: Float32Array, vocals: Float32Array }（已重采样到 TARGET_SR 的单声道分轨）
  function onsetEnvelope(mono, sr, stems) {
    var fft = makeFFT(WIN);
    var win = new Float32Array(WIN);
    for (var w = 0; w < WIN; w++) win[w] = 0.5 - 0.5 * Math.cos((2 * Math.PI * w) / (WIN - 1));

    var binHz = sr / WIN;
    var bIdx = BANDS_HZ.map(function (b) {
      return [Math.max(1, Math.round(b[0] / binHz)), Math.min(WIN / 2 - 1, Math.round(b[1] / binHz))];
    });
    var NB = bIdx.length;

    var frames = Math.max(1, Math.floor((mono.length - WIN) / HOP) + 1);
    var m = bandFlux(mono, sr, fft, win, bIdx, frames);
    var flux = m.flux, mag = m.mag;

    var drum = new Float32Array(frames), vocal = new Float32Array(frames), total = new Float32Array(frames);
    var bassE = mag[0], midE = mag[2], highE = mag[4];
    for (var f2 = 0; f2 < frames; f2++) {
      drum[f2] = flux[0][f2] * 1.0 + flux[1][f2] * 0.55 + flux[4][f2] * 0.9;
      vocal[f2] = flux[2][f2] * 1.0 + flux[3][f2] * 0.9;
      total[f2] = flux[0][f2] * 1.0 + flux[1][f2] * 0.7 + flux[2][f2] * 0.85 + flux[3][f2] * 0.7 + flux[4][f2] * 0.6;
    }
    normalizeBy(drum, 0.98); normalizeBy(vocal, 0.98); normalizeBy(total, 0.98);
    var mixDrumMean = meanOf(drum), mixVocalMean = meanOf(vocal);

    // 分轨可用：鼓点包络取鼓轨（干净、无合成器干扰），人声包络取人声轨（无伴奏污染）
    var usedStems = null;
    var fd = null, fv = null;
    if (stems && stems.drums && stems.drums.length >= WIN) {
      fd = bandFlux(stems.drums, sr, fft, win, bIdx, frames);
      var d2 = new Float32Array(frames);
      for (var i2 = 0; i2 < frames; i2++) d2[i2] = fd.flux[0][i2] * 1.0 + fd.flux[1][i2] * 0.6 + fd.flux[2][i2] * 0.35 + fd.flux[4][i2] * 1.0;
      normalizeBy(d2, 0.98);
      // 鼓轨几乎没能量（无鼓的歌曲）时仍退回混音包络
      if (meanOf(d2) > mixDrumMean * 0.25) { drum = d2; usedStems = usedStems || {}; usedStems.drums = true; }
    }
    if (stems && stems.vocals && stems.vocals.length >= WIN) {
      fv = bandFlux(stems.vocals, sr, fft, win, bIdx, frames);
      var v2 = new Float32Array(frames);
      for (var i3 = 0; i3 < frames; i3++) v2[i3] = fv.flux[1][i3] * 0.6 + fv.flux[2][i3] * 1.0 + fv.flux[3][i3] * 1.0;
      normalizeBy(v2, 0.98);
      if (meanOf(v2) > mixVocalMean * 0.25) { vocal = v2; usedStems = usedStems || {}; usedStems.vocals = true; }
    }
    var drumS = smooth3(drum);

    // 段落级人声门控能量（stems 优先；缺失的一路退回混音对应频段）
    var gateSource = usedStems && usedStems.vocals && usedStems.drums ? 'stems' : 'mix';
    var drumE = new Float32Array(frames), vocalE = new Float32Array(frames);
    var useDStem = !!(usedStems && usedStems.drums && fd);
    var useVStem = !!(usedStems && usedStems.vocals && fv);
    for (var ge = 0; ge < frames; ge++) {
      drumE[ge] = useDStem
        ? (fd.mag[0][ge] + 0.35 * (fd.mag[1][ge] || 0) + (fd.mag[4][ge] || 0))
        : (mag[0][ge] + 0.35 * (mag[1][ge] || 0) + (mag[4][ge] || 0));
      vocalE[ge] = useVStem
        ? ((fv.mag[1][ge] || 0) + (fv.mag[2][ge] || 0) + (fv.mag[3][ge] || 0))
        : ((mag[2][ge] || 0) + (mag[3][ge] || 0));
    }

    var vocalGate = computeVocalGate({
      frames: frames, frameTime: HOP / sr,
      drumE: drumE, vocalE: vocalE,
      drumFlux: drum, vocalFlux: vocal,
      source: gateSource,
    });

    return {
      frames: frames,
      frameTime: HOP / sr,
      drum: drumS,          // 平滑后的鼓点包络（用于节拍跟踪 / 峰值）
      drumRaw: drum,
      vocal: vocal,
      envelope: total,
      bands: flux,
      mag: mag,
      bassE: bassE, midE: midE, highE: highE,
      stems: usedStems,
      vocalGate: vocalGate,
    };
  }

  /* ---------- 峰值拾取（自适应阈值 + 最小间隔） ---------- */
  function pickPeaks(env, frameTime, minGap, sensitivity) {
    var sens = typeof sensitivity === 'number' ? sensitivity : 1;
    var n = env.length;
    var W = Math.max(4, Math.round(0.5 / frameTime));
    var positions = [];
    for (var i = 2; i < n - 2; i++) {
      var s = Math.max(0, i - W), e = Math.min(n - 1, i + W);
      var sum = 0, sum2 = 0, cnt = 0;
      for (var j = s; j <= e; j += 2) { sum += env[j]; sum2 += env[j] * env[j]; cnt++; }
      var mean = sum / cnt;
      var std = Math.sqrt(Math.max(0, sum2 / cnt - mean * mean));
      var thr = mean + Math.max(std * (1.35 - 0.35 * sens), 0.05);
      var v = env[i];
      if (v > thr && v >= env[i - 1] && v >= env[i + 1] && v > 0.04) {
        positions.push({ t: i * frameTime, strength: v, frame: i });
      }
    }
    var out = [];
    for (var k = 0; k < positions.length; k++) {
      var cur = positions[k];
      var last = out[out.length - 1];
      if (last && cur.t - last.t < minGap) {
        if (cur.strength > last.strength) out[out.length - 1] = cur;
      } else out.push(cur);
    }
    return out;
  }

  // 取时刻 t 的段落人声置信度（0=器乐主导，1=人声主导）
  function gateAt(an, t) {
    var g = an && an.vocalGate;
    if (!g || !g.conf || !g.conf.length) return 0;
    var f = Math.round((t - ONSET_LAT) / g.frameTime);
    if (f < 0) f = 0;
    if (f >= g.conf.length) f = g.conf.length - 1;
    return g.conf[f] || 0;
  }
  // 鼓点在该时刻是否被人声段落门控抑制：高于阈值整段抑制；过渡带（阈值下 0.15）线性让位
  function drumSuppressed(an, t, threshold) {
    var c = gateAt(an, t);
    var lo = threshold - 0.15;
    if (c <= lo) return 0;
    if (c >= threshold) return 1;
    return (c - lo) / (threshold - lo);
  }

  /* ---------- 超长 Hold 拆 Drag 点 ----------
   * 区间 (t0, t1) 内优先落在内含的人声/鼓点 onset 上；没有 onset 则约每 step 秒一个。 */
  function dragPoints(t0, t1, onsetTimes, step) {
    var pts = [];
    var ref = (onsetTimes || []).filter(function (x) { return x > t0 + 0.08 && x < t1 - 0.08; });
    if (ref.length) {
      var last = t0;
      for (var i = 0; i < ref.length; i++) {
        if (ref[i] - last >= step * 0.5) { pts.push(Math.round(ref[i] * 1000) / 1000); last = ref[i]; }
      }
    }
    if (!pts.length) {
      for (var tt = t0 + step; tt < t1 - 0.08; tt += step) pts.push(Math.round(tt * 1000) / 1000);
    }
    return pts;
  }

  /* ---------- Hold 时长分级（出谱后处理） ----------
   * <tapThresholdMs → Tap；[tap,minHold) → 保守 Tap；[minHold,drag) → 保留 Hold；
   * >dragThreshold → Drag（A：起点 Tap + 区间若干 Drag 点；B：单个超长 Drag）。
   * 返回 { notes, before, after, moved }，before/after 为四类计数，moved 为分级改写明细。 */
  function classifyHolds(notes, cfg, onsetTimes) {
    var c = writeCfg(cfg);
    var tap = c.tapThresholdMs / 1000, keep = c.minHoldMs / 1000, drag = c.dragThresholdMs / 1000;
    var step = Math.max(0.2, c.dragStepMs / 1000);
    var before = { tap: 0, hold: 0, drag: 0, flick: 0 };
    var after = { tap: 0, hold: 0, drag: 0, flick: 0 };
    var moved = [];
    var out = [];
    function bump(map, type) {
      if (type === 'hold') map.hold++;
      else if (type === 'drag') map.drag++;
      else if (type === 'flick') map.flick++;
      else map.tap++;
    }
    for (var i = 0; i < notes.length; i++) {
      var n = notes[i];
      bump(before, n.type);
      if (n.type !== 'hold' || !(n.dur > 0.01)) { bump(after, n.type); out.push(n); continue; }
      var dur = n.dur;
      if (dur < tap) {
        moved.push({ t: n.t, dur: dur, from: 'hold', to: 'tap', reason: '<' + c.tapThresholdMs + 'ms' });
        n.type = 'click'; n.dur = 0; bump(after, 'click'); out.push(n); continue;
      }
      if (dur < keep) {
        moved.push({ t: n.t, dur: dur, from: 'hold', to: 'tap', reason: c.tapThresholdMs + '-' + c.minHoldMs + 'ms 保守转 Tap' });
        n.type = 'click'; n.dur = 0; bump(after, 'click'); out.push(n); continue;
      }
      if (dur <= drag) { bump(after, 'hold'); out.push(n); continue; }
      // 超长 Hold → Drag
      var t0 = n.t, t1 = n.t + dur;
      if (c.dragForm === 'B') {
        moved.push({ t: t0, dur: dur, from: 'hold', to: 'drag', reason: '单长 Drag（形态 B）' });
        n.type = 'drag'; n.dur = 0; bump(after, 'drag'); out.push(n); continue;
      }
      // 形态 A：起点 Tap + 区间内按 onset 分布的 Drag 点
      moved.push({ t: t0, dur: dur, from: 'hold', to: 'tap+drag', reason: '拆 Tap + Drag 点（形态 A）' });
      var start = {}; for (var k in n) start[k] = n[k];
      start.type = 'click'; start.dur = 0;
      bump(after, 'click'); out.push(start);
      var pts = dragPoints(t0, t1, onsetTimes, step);
      for (var p = 0; p < pts.length; p++) {
        var dn = {}; for (var k2 in n) dn[k2] = n[k2];
        dn.t = pts[p]; dn.type = 'drag'; dn.dur = 0;
        bump(after, 'drag'); out.push(dn);
      }
    }
    out.sort(function (a, b) { return a.t - b.t || (a.x || 0) - (b.x || 0); });
    return { notes: out, before: before, after: after, moved: moved, cfg: c };
  }

  /* ---------- BPM 估计：全曲自相关 + 抛物线插值 + 倍频选择 ---------- */
  function estimateTempo(env, frameTime) {
    var n = env.length;
    var mean = 0;
    for (var i = 0; i < n; i++) mean += env[i];
    mean /= Math.max(1, n);
    var x = new Float32Array(n);
    for (var i2 = 0; i2 < n; i2++) x[i2] = env[i2] - mean;

    var lagMin = Math.max(2, Math.round((60 / 210) / frameTime));   // 210 BPM
    var lagMax = Math.min(n - 2, Math.round((60 / 55) / frameTime));  // 55 BPM
    var acf = new Float64Array(lagMax + 2);
    for (var lag = lagMin; lag <= lagMax; lag++) {
      var s = 0;
      for (var t = 0; t + lag < n; t++) s += x[t] * x[t + lag];
      acf[lag] = s / Math.max(1, n - lag);
    }
    function pref(bpm) {
      // KPOP 常见 95~140 BPM，温和的先验（不以先验压过真实峰值）
      var lo = Math.log2(bpm / 122);
      return Math.exp(-0.5 * (lo / 0.6) * (lo / 0.6));
    }
    function score(lag) {
      var bpm = 60 / (lag * frameTime);
      return acf[lag] * (0.55 + 0.45 * pref(bpm));
    }
    var bestLag = lagMin, bestS = -Infinity;
    for (var l = lagMin; l <= lagMax; l++) { var sc = score(l); if (sc > bestS) { bestS = sc; bestLag = l; } }

    // 倍频选择：比较 lag/2、lag、2lag 的原始 ACF（不加先验），选更"干净"的那个，再折回 80~175
    function fold(b) { while (b < 80) b *= 2; while (b > 175) b /= 2; return b; }
    var cands = [bestLag / 2, bestLag, bestLag * 2].filter(function (l) { return l >= lagMin && l <= lagMax && l === Math.round(l); });
    var chosen = bestLag;
    var chosenScore = acf[bestLag];
    cands.forEach(function (l) {
      // 同一倍频族里，取 ACF 最强者；平手时偏向接近 120 BPM
      var s2 = acf[Math.round(l)] * (1 + 0.08 * pref(60 / (l * frameTime)));
      if (s2 > chosenScore * 1.02) { chosenScore = s2; chosen = Math.round(l); }
    });
    // 抛物线插值到小数 lag
    var y0 = acf[chosen - 1] || 0, y1 = acf[chosen], y2 = acf[chosen + 1] || 0;
    var den = (y0 - 2 * y1 + y2);
    var frac = den !== 0 ? 0.5 * (y0 - y2) / den : 0;
    var lagF = chosen + Math.max(-0.5, Math.min(0.5, frac));
    var bpm = 60 / (lagF * frameTime);
    bpm = fold(bpm);
    return { bpm: Math.round(bpm * 100) / 100 };
  }

  /* ---------- v3.2 BPM 倍频纠错 ----------
   * 自相关容易把 126 BPM 判成 63 / 83.9（半速/错频）。用"拍点网格能量"复核：
   * 对 bpm/2、bpm、bpm×2 三个候选，各扫一遍相位，取底鼓包络在网格上
   * 的平均能量减去格间能量，再叠加 110~140 BPM 的温和先验。 */
  function gridStrength(env, frameTime, bpm) {
    var n = env.length;
    if (n < 8) return -1;
    var P = (60 / bpm) / frameTime;
    if (P < 2) return -1;
    var best = -1;
    var phases = Math.min(48, Math.max(8, Math.round(P)));
    for (var ph = 0; ph < phases; ph++) {
      var p0 = (ph / phases) * P;
      var on = 0, cn = 0, off = 0, co = 0;
      for (var p = p0; p < n - 1; p += P) {
        var i = Math.round(p);
        on += env[i] + 0.5 * (env[i + 1] || 0);
        cn++;
        var j = Math.round(p + P / 2);
        if (j < n) { off += env[j]; co++; }
      }
      if (!cn) continue;
      var s = (on / cn) - 0.65 * (co ? off / co : 0);
      if (s > best) best = s;
    }
    return best;
  }
  /* 最快满脉冲（tatum）：在基础拍长 ×{1/4,1/3,1/2,1} 里从快到慢找第一个"网格点 ≥70% 有鼓点起音"的周期。
   * 周期误差 0.5% 在 3 分钟歌里会漂 1 秒，所以每个候选周期都在 ±3% 内按 0.1% 精搜填充率。
   * 直拍流行歌里拍长 = 2 或 4 个 tatum；3 的倍数（复合拍）极少。 */
  function tatumPeriod(env, frameTime, basePeriod) {
    var peaks = pickPeaks(env, frameTime, 0.05, 1.3);
    var n = env.length, dur = n * frameTime;
    var base = basePeriod || 0.47;
    if (!peaks.length || dur < 8) return base;
    var lo = 2, hi = dur - 2;
    var ts = [];
    for (var i = 0; i < peaks.length; i++) { var t = peaks[i].t + ONSET_LAT; if (t > lo && t < hi) ts.push(t); }
    if (!ts.length) return base;
    function fill(p) {
      var tol = Math.max(0.03, 0.22 * p);
      var best = 0, phases = 24;
      for (var ph = 0; ph < phases; ph++) {
        var p0 = lo + (ph / phases) * p, ok = 0, tot = 0, pi = 0;
        for (var t = p0; t < hi; t += p) {
          tot++;
          while (pi < ts.length && ts[pi] < t - tol) pi++;
          if (pi < ts.length && ts[pi] <= t + tol) ok++;
        }
        var f = tot ? ok / tot : 0;
        if (f > best) best = f;
      }
      return best;
    }
    function refined(p) {
      var bestF = 0, bestP = p;
      for (var k = -30; k <= 30; k++) { var pp = p * (1 + k * 0.001); var f = fill(pp); if (f > bestF) { bestF = f; bestP = pp; } }
      return { f: bestF, p: bestP };
    }
    var divs = [4, 3, 2, 1];
    for (var d = 0; d < divs.length; d++) {
      var r = refined(base / divs[d]);
      if (r.f >= 0.70) return r.p;
    }
    return refined(base).p;
  }
  function correctBpm(env, frameTime, bpm) {
    // 除了 ×2 / ÷2，还要处理三拍子常见的 2/3、3/2 错频（126 常被自相关判成 84）
    var cands = [bpm / 2, bpm * 2 / 3, bpm, bpm * 3 / 2, bpm * 2]
      .filter(function (b) { return b >= 70 && b <= 185; });
    var tatum = tatumPeriod(env, frameTime, 60 / bpm);
    var best = bpm, bestS = -Infinity;
    cands.forEach(function (b) {
      var g = gridStrength(env, frameTime, b);
      if (g < 0) return;
      // KPOP 主歌/副歌多在 100~135；只做轻先验，不压过真实网格
      var lo = Math.log2(b / 118);
      var prior = Math.exp(-0.5 * (lo / 0.55) * (lo / 0.55));
      // 拍长必须是 tatum 的整数倍：2/4 直拍正常；3/6（复合拍）重罚；非整数倍基本排除
      var ratio = (60 / b) / tatum;
      var r = Math.round(ratio);
      var mult = 1;
      if (ratio < 0.95 || Math.abs(ratio - r) > 0.06) mult = 0.3;
      else if (r === 3 || r === 6) mult = 0.6;
      var s = g * (0.82 + 0.30 * prior) * mult;
      if (s > bestS) { bestS = s; best = b; }
    });
    return Math.round(best * 100) / 100;
  }

  /* ---------- 节拍跟踪（动态规划，允许局部速度漂移） ---------- */
  function trackBeats(env, frameTime, bpm) {
    var n = env.length;
    if (n < 16) return [];
    var P = (60 / bpm) / frameTime;
    var tMin = Math.max(2, Math.round(P * 0.72));
    var tMax = Math.min(n - 1, Math.round(P * 1.38));
    var tightness = 120;
    // 归一化：均值≈1，使 tightness 与 librosa 的量级一致
    var mean = 0;
    for (var i = 0; i < n; i++) mean += env[i];
    mean /= n;
    var scale = mean > 1e-6 ? 1 / mean : 1;
    var e = new Float32Array(n);
    for (var i2 = 0; i2 < n; i2++) e[i2] = Math.min(6, env[i2] * scale);

    var C = new Float64Array(n), back = new Int32Array(n);
    for (var i3 = 0; i3 < n; i3++) { back[i3] = -1; }
    var log2 = Math.log(2);
    for (var i4 = 0; i4 < n; i4++) {
      var best = -Infinity, bt = -1;
      var lo = tMin, hi = Math.min(tMax, i4);
      for (var t = lo; t <= hi; t++) {
        var j = i4 - t;
        var ld = Math.log(t / P) / log2;
        var s = C[j] - tightness * ld * ld;
        if (s > best) { best = s; bt = j; }
      }
      C[i4] = e[i4] + (bt >= 0 ? best : 0);
      back[i4] = bt;
    }
    // 从末尾一个周期内累计得分最高处回溯
    var start = n - 1, bestC = -Infinity;
    for (var k = Math.max(0, n - Math.round(P * 1.5)); k < n; k++) { if (C[k] > bestC) { bestC = C[k]; start = k; } }
    var rev = [];
    var cur = start;
    while (cur >= 0) { rev.push(cur); cur = back[cur]; }
    rev.reverse();
    // 过滤：只保留在有效音频范围内、且间隔合理的拍子
    var beats = [];
    for (var q = 0; q < rev.length; q++) {
      var tt = rev[q] * frameTime + ONSET_LAT;
      if (beats.length && tt - beats[beats.length - 1] < (60 / bpm) * 0.5) continue;
      beats.push(tt);
    }
    return beats;
  }

  /* ---------- 重拍（小节第一拍）相位：底鼓能量最大的那组 ---------- */
  function downbeatOffset(an, beats, frameTime) {
    var best = 0, bestS = -Infinity;
    for (var ph = 0; ph < 4; ph++) {
      var s = 0, cnt = 0;
      for (var i = ph; i < beats.length; i += 4) {
        var f = Math.round((beats[i] - ONSET_LAT) / frameTime);
        if (f < 0 || f >= an.bassE.length) continue;
        s += an.bassE[f] + 0.5 * (an.bassE[f + 1] || 0);
        cnt++;
      }
      if (cnt && s / cnt > bestS) { bestS = s / cnt; best = ph; }
    }
    return best;
  }

  /* ---------- 难度参数 ----------
   * 没有任何"轨道数/键位"概念：音符只有自由 X（RPE 坐标），判定由 Phira 内核负责。
   * flick：是否允许段落重音写成滑动；dragRate：连音段里写 drag 的倾向（0~1）。 */
  var DIFFS = {
    normal: { key: 'normal', name: '普通', subs: [0, 2],       maxPerBeat: 2, minGap: 0.20, chord: 0.06, holdRate: 0.16, sens: 1.0,  thr: 0.30, fillGapBeats: 1, flick: 1, dragRate: 0.5 },
    hard:   { key: 'hard',   name: '困难', subs: [0, 1, 2, 3], maxPerBeat: 4, minGap: 0.085, chord: 0.14, holdRate: 0.18, sens: 1.15, thr: 0.22, fillGapBeats: 1, flick: 1, dragRate: 0.55 },
    expert: { key: 'expert', name: '地狱', subs: [0, 1, 2, 3], maxPerBeat: 4, minGap: 0.07, chord: 0.22, holdRate: 0.18, sens: 1.3,  thr: 0.18, fillGapBeats: 1, flick: 1, dragRate: 0.6 },
  };

  /* ---------- 生成谱面 ---------- */
  function buildChartLegacy(an, duration, diffKey, lyrics) {
    var diff = DIFFS[diffKey] || DIFFS.normal;
    var ft = an.frameTime;
    var L = Array.isArray(lyrics) ? lyrics.filter(function (l) { return l && isFinite(l.t) && l.text; }) : [];

    var tempo = estimateTempo(an.drum, ft);
    var bpm0 = tempo.bpm;
    var bpm = correctBpm(an.drum, ft, bpm0);
    var beats = trackBeats(an.drum, ft, bpm);
    if (beats.length < 8) {
      // 兜底：等间隔网格
      var period = 60 / bpm;
      beats = [];
      for (var t0 = period; t0 < duration - 0.5; t0 += period) beats.push(t0);
    }
    var down = downbeatOffset(an, beats, ft);

    // 局部响度（每拍的鼓点包络均值），用于区分安静段（前奏/尾奏）与主歌
    var perBeat = [];
    for (var i = 0; i < beats.length; i++) {
      var f0 = Math.round(beats[i] / ft), f1 = Math.round((beats[i + 1] || beats[i] + 0.5) / ft);
      var s = 0, c = 0;
      for (var f = f0; f < f1 && f < an.drum.length; f += 2) { s += an.drum[f]; c++; }
      perBeat.push(c ? s / c : 0);
    }
    var loudRef = percentile(perBeat, 0.85) || 1e-6;

    // 起音：鼓点 / 人声
    var peaks = pickPeaks(an.drum, ft, 0.06, diff.sens);
    var vpeaks = pickPeaks(an.vocal, ft, 0.08, 1.0);

    // 工具：时间 → (拍索引 i, 16分格 k, 格时间)
    function locate(t) {
      var lo = 0, hi = beats.length - 1;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (beats[mid] <= t) lo = mid; else hi = mid - 1; }
      var bi = Math.max(0, lo);
      var b0 = beats[bi], b1 = beats[bi + 1] || (b0 + 60 / bpm);
      var cell = (b1 - b0) / 4;
      var k = Math.round((t - b0) / cell);
      if (k >= 4) { bi++; k = 0; b0 = beats[bi] || b1; b1 = beats[bi + 1] || (b0 + 60 / bpm); cell = (b1 - b0) / 4; }
      if (k < 0) k = 0;
      return { i: bi, k: k, sub: b0 + k * cell, cell: cell, loud: perBeat[bi] / loudRef };
    }

    var cands = [];
    function push(t, s, src, k, i, loud) {
      cands.push({ t: t, s: s, src: src, k: k, i: i, loud: loud });
    }

    // (A) 鼓点起音 → 吸附局部 16 分网格
    // 显著度门槛：只收留"这首歌里明显比我弱起音更强"的鼓点，弱击（ghost note）不进谱，避免音符撒得太散
    var pkStrengths = [];
    for (var ps = 0; ps < peaks.length; ps++) pkStrengths.push(peaks[ps].strength);
    var pkRef = percentile(pkStrengths, 0.75) || 1;
    var minDrumS = Math.max(0.14, 0.2 * pkRef);
    var allowSubs = diff.subs;
    var allowOff = diff.key === 'expert';
    for (var p = 0; p < peaks.length; p++) {
      var pk = peaks[p];
      var tt = pk.t + ONSET_LAT;
      if (tt < 0.8 || tt > duration - 0.5) continue;
      var loc = locate(tt);
      var isDownbeat = ((loc.i - down) % 4 + 4) % 4 === 0 && loc.k === 0;
      if (pk.strength < minDrumS && !isDownbeat) continue;
      if (allowSubs.indexOf(loc.k) < 0) {
        // 该难度不用的细分（如 16 分）：若起音很强且落在拍点附近则提升到最近的可用格
        var alt = allowSubs.reduce(function (a, b) { return Math.abs(b - loc.k) < Math.abs(a - loc.k) ? b : a; }, allowSubs[0]);
        var newSub = loc.sub + (alt - loc.k) * loc.cell;
        var distAlt = Math.abs(tt - newSub);
        if (pk.strength > 0.7 && distAlt < loc.cell * 0.3) { loc.k = alt; loc.sub = newSub; }
        else continue;
      }
      var d = Math.abs(tt - loc.sub);
      var dupDrum = cands.find(function (c) { return c.i === loc.i && c.k === loc.k; });
      if (dupDrum && dupDrum.src !== 'drum') continue; // 人声/歌词已占该格，弱鼓点让位
      if (d <= loc.cell * 0.34) push(loc.sub, pk.strength, 'drum', loc.k, loc.i, loc.loud);
      else if (allowOff && d <= loc.cell * 0.5 && pk.strength > 0.6) push(tt, pk.strength, 'drum', -1, loc.i, loc.loud);
    }

    // (B) 歌词：每行行首必有音符（行首时间附近最强人声起音修正）
    var lyricTimes = [];
    for (var li = 0; li < L.length; li++) {
      var rawT = L[li].t;
      var bestV = null;
      for (var v = 0; v < vpeaks.length; v++) {
        var vt = vpeaks[v].t + ONSET_LAT;
        if (vt < rawT - 0.2) continue;
        if (vt > rawT + 0.4) break;
        if (!bestV || vpeaks[v].strength > bestV.strength) bestV = vpeaks[v];
      }
      var Lt = (bestV && bestV.strength > 0.25) ? bestV.t + ONSET_LAT : rawT;
      if (Lt < 0.5 || Lt > duration - 0.3) continue;
      lyricTimes.push({ t: Lt, text: L[li].text, raw: rawT });
      var loc2 = locate(Lt);
      var d2 = Math.abs(Lt - loc2.sub);
      // 允许歌词踩在任意 16 分格上（即便难度不细分）；离格超过 0.35 格则保留人声起音原时间（人声切分）
      if (d2 <= loc2.cell * 0.35) {
        var snapT = loc2.sub;
        var ex = cands.find(function (c) { return Math.abs(c.t - snapT) < 1e-3; });
        if (ex) { ex.src = 'lyric'; ex.s = Math.max(ex.s, 1.0); ex.lt = li; }
        else { push(snapT, 1.0, 'lyric', loc2.k, loc2.i, loc2.loud); cands[cands.length - 1].lt = li; }
      } else {
        push(Lt, 0.9, 'lyric', -1, loc2.i, loc2.loud);
        cands[cands.length - 1].lt = li;
      }
    }

    // (B2) 人声起音 → 一等候选：人声是 KPOP 谱面的主要落点，吸附最近 16 分格。
    // 不再要求"有歌词 / 鼓点弱段"；离格太远的弱起音丢弃（真实谱 100% 贴 16 分网格）。
    var vocalMinS = Math.max(0.30, diff.thr * 1.4);
    for (var vi = 0; vi < vpeaks.length; vi++) {
      var vpk = vpeaks[vi];
      var vt2 = vpk.t + ONSET_LAT;
      if (vt2 < 0.8 || vt2 > duration - 0.5) continue;
      if (vpk.strength < vocalMinS) continue;
      var loc3 = locate(vt2);
      var d3 = Math.abs(vt2 - loc3.sub);
      if (d3 > loc3.cell * 0.4) continue; // 贴不上 16 格的切分直接丢（对齐真实谱）
      // 同一 16 格已有候选：强的留下；人声与鼓点同格时优先人声
      var dup = cands.find(function (c) { return c.i === loc3.i && c.k === loc3.k; });
      if (dup) {
        if (dup.src !== 'lyric' && vpk.strength > dup.s) { dup.s = vpk.strength; dup.src = 'vocal'; }
        continue;
      }
      // 60ms 内已有其它候选：不重复打点
      if (cands.some(function (c) { return Math.abs(c.t - loc3.sub) < 0.06; })) continue;
      push(loc3.sub, vpk.strength * 0.9, 'vocal', loc3.k, loc3.i, loc3.loud);
    }

    // (C) 补拍：仅在"既无人声也无鼓点"的间奏长间隙（>1 拍）里轻补一个拍点，
    // 不再往人声/鼓点密集段落塞拍点音（避免谱面变成"踩拍子"）。
    for (var bi = 0; bi < beats.length; bi++) {
      var bt = beats[bi];
      if (bt < 0.8 || bt > duration - 0.5) continue;
      if (perBeat[bi] / loudRef < 0.6) continue;
      if (cands.some(function (c) { return c.i === bi; })) continue;
      var prevBeat = bi > 0 ? beats[bi - 1] : 0;
      var nextBeat = bi + 1 < beats.length ? beats[bi + 1] : duration;
      if (bt - prevBeat < 60 / bpm || nextBeat - bt < 60 / bpm) continue;
      push(bt, 0.25, 'fill', 0, bi, perBeat[bi] / loudRef);
    }

    // 按时间排序后按难度筛选（每拍上限 + 最小间隔 + 优先级）
    cands.sort(function (a, b) { return a.t - b.t || pri(a) - pri(b); });
    function pri(c) { return c.src === 'lyric' ? 0 : c.src === 'vocal' ? 1 : c.src === 'drum' ? 2 : 3; }

    var perBeatCount = [];
    var kept = [];
    var lastT = -9;
    for (var c = 0; c < cands.length; c++) {
      var cd = cands[c];
      var cnt = perBeatCount[cd.i] || 0;
      // 动态密度：副歌 / 高潮拍子上允许更密，安静段落自动稀疏（谱面跟着歌"呼吸"）
      var cap = Math.max(1, Math.round(diff.maxPerBeat * (0.6 + 0.9 * Math.min(1.3, cd.loud || 0))));
      if (cd.src !== 'lyric' && cnt >= cap) continue;
      var gap = cd.t - lastT;
      if (gap < diff.minGap) {
        // 最小间隔冲突：歌词优先，其次强鼓点；弱者让位
        var prevN = kept[kept.length - 1];
        var replace = (cd.src === 'lyric' && prevN.src !== 'lyric') || (cd.s > (prevN.s || 0) * 1.6 && prevN.src === 'fill');
        if (!replace) continue;
        kept.pop(); perBeatCount[prevN.i]--;
        lastT = kept.length ? kept[kept.length - 1].t : -9;
      }
      kept.push(cd);
      perBeatCount[cd.i] = (perBeatCount[cd.i] || 0) + 1;
      lastT = cd.t;
    }

    if (!kept.length) return { version: 3.5, bpm: bpm, notes: [], duration: duration, beats: beats, down: down };

    // 重音标记：歌词行首 / 拍点上的强鼓点 / 极强起音；控制比例 ≤ 30%
    var accents = 0;
    for (var a = 0; a < kept.length; a++) {
      var k2 = kept[a];
      var isDown = ((k2.i - down) % 4 + 4) % 4 === 0;
      var isAcc = k2.src === 'lyric'
        || (k2.k === 0 && k2.src === 'drum' && k2.s > (isDown ? 0.34 : 0.85))
        || (isDown && k2.s > 0.45) || k2.s > 1.3;
      k2.a = isAcc ? 1 : 0;
      if (isAcc) accents++;
    }
    if (accents > kept.length * 0.30) {
      // 过多重音：非歌词的按起音强度从弱到强降级
      var sorted = kept.filter(function (k3) { return k3.a && k3.src !== 'lyric'; }).sort(function (x, y) { return x.s - y.s; });
      var excess = Math.round(accents - kept.length * 0.30);
      for (var e2 = 0; e2 < excess && e2 < sorted.length; e2++) sorted[e2].a = 0;
    }

    /* ---------- v3.3 落点：Phira 自由 X + 原版音块类型 ----------
     * 没有轨道、没有键位：每个音符只有一个 RPE 自由 X（±675 坐标系，实际铺在 ±X_MAX）。
     * 判定完全交给 Phira 内核——键盘任意键命中全局最早的 click/hold，按住任意键时
     * drag/flick 自动通过。所以 X 与类型只服务于"看起来/玩起来像原版谱"：
     *   click（type 1）：歌词行首、强鼓点、拍点
     *   drag （type 4）：弱起音、密集段里的 hat/人声、紧跟前音的连音（贴着前一个音游走）
     *   flick（type 3）：段落重音（极强起音 / 小节头强拍），比例 ≤ 8%
     *   hold （type 2）：后面按"持续发声"逻辑决定
     * 先按 <150Hz（kick）与 3.4–8kHz（hat）两条 flux 通道判定音色，给每个音一个
     * "倾向落点"（kick 去外侧、hat/人声去内侧），再在候选 X 上按代价排序：
     *   - 0.20s 内同点重按重罚、0.34s 内轻罚；0.24s 内跨半屏以上重罚
     *   - 方向交替（左→右→左）给奖励；长按存续期间避开长按所在 X
     *   - drag 连音贴着前一个音左右小幅游走，形成原版谱的"drag 链"
     */
    var X_MAX = 526; // 0.78 × 675：原版谱常见 ±405~±540，铺满画面但不出界

    function chanAt(arr, t) {
      var fr = Math.round((t - ONSET_LAT) / ft);
      if (fr < 1 || fr >= arr.length) return 0;
      return (arr[fr] || 0) * 0.7 + (arr[fr - 1] || 0) * 0.2 + (arr[fr + 1] || 0) * 0.1;
    }
    // 音色：kick（底鼓）/ hat（镲片、碎拍）/ mixed
    function drumKind(t) {
      var k = chanAt(an.bands[0], t) + 0.35 * chanAt(an.bands[1], t);
      var h = chanAt(an.bands[4], t);
      if (k > 0.10 && k > h * 1.35) return 'kick';
      if (h > 0.10 && h > k * 1.35) return 'hat';
      return 'mixed';
    }
    // ---- 长按预判（先于落点，这样落点能避开进行中的长按）----
    // 起音后人声/合成器仍在持续发声（能量高于全曲中位），且接下来一段时间没有其它音符
    var holdRate = diff.holdRate;
    var vArr = new Array(an.mag[2].length);
    for (var vf = 0; vf < vArr.length; vf++) vArr[vf] = (an.mag[2][vf] || 0) + (an.mag[3][vf] || 0);
    var vBase = percentile(vArr, 0.5) || 0.01;
    var minHoldGap = diff.key === 'normal' ? 0.30 : 0.32;
    for (var z = 0; z < kept.length; z++) {
      var nn = kept[z];
      nn.type = 'tap';
      if (nn.src === 'fill') continue;
      var nextN = kept[z + 1];
      var nextGap = nextN ? nextN.t - nn.t : 9;
      var isLongLyric = false, lineDur = 0;
      if (nn.src === 'lyric' && nn.lt != null) {
        var lt0 = lyricTimes[nn.lt];
        if (lt0) {
          lineDur = (lyricTimes[nn.lt + 1] ? lyricTimes[nn.lt + 1].t : lt0.t + 2) - lt0.t;
          isLongLyric = lineDur >= (120 / bpm) && bpm < 112;
        }
      }
      if (!isLongLyric && nextGap < minHoldGap) continue;
      var fr2 = Math.round((nn.t - ONSET_LAT) / ft);
      var sus = 0, cnt2 = 0;
      var fEnd = fr2 + Math.round(Math.min(0.8, Math.max(0.2, nextGap - 0.1)) / ft);
      for (var f3 = fr2 + Math.round(0.12 / ft); f3 < fEnd && f3 < an.mag[2].length; f3 += 2) { sus += vArr[f3] || 0; cnt2++; }
      var sustained = cnt2 > 0 && (sus / cnt2) > vBase * 0.9;
      if (!(isLongLyric || (sustained && Math.random() < holdRate * 2.2))) continue;
      var maxDur;
      if (isLongLyric) maxDur = Math.min(lineDur - 0.15, 2.6);
      else if (diff.key === 'normal') maxDur = Math.min(1.1, nextGap + 0.4); // 普通允许长按与后续音符并行
      else maxDur = Math.min(1.4, nextGap + 0.6); // 高难允许长按与其它音符并行
      if (maxDur >= 0.35) { nn.type = 'hold'; nn.dur = Math.round(maxDur * 100) / 100; }
    }

    function clampX(v) { return Math.max(-X_MAX, Math.min(X_MAX, v)); }
    // 手型代价：d = |Δx|（RPE 单位），gap = 与上一个音的时间间隔
    function moveCost(d, gap) {
      var c = 0;
      if (d < 48) c += gap < 0.20 ? 7.0 : (gap < 0.34 ? 3.2 : 0.9);
      if (d > 600) c += gap < 0.24 ? 5.2 : (gap < 0.40 ? 2.0 : 0);
      else if (d > 380 && gap < 0.16) c += 2.4;
      return c;
    }
    // 倾向落点：kick 去外侧、hat 去内侧、人声/歌词居中、mixed 居中偏外；sideSign 决定左右
    function targetX(ch, src, sideSign) {
      if (src === 'lyric' || src === 'vocal') return 0.12 * X_MAX * sideSign;
      if (ch === 'kick') return 0.78 * X_MAX * sideSign;
      if (ch === 'hat') return 0.34 * X_MAX * sideSign;
      return 0.5 * X_MAX * sideSign;
    }
    // 候选 X：-X_MAX ~ X_MAX 的 13 个锚点
    var CANDS = [];
    for (var ci = 0; ci <= 12; ci++) CANDS.push(Math.round(-X_MAX + (2 * X_MAX) * ci / 12));

    // flick 门槛：鼓点强度的 90 分位（只有"这首歌里最强的那一档"才写滑动），总数 ≤ 8%
    var drumS = [];
    for (var fs = 0; fs < kept.length; fs++) if (kept[fs].src === 'drum') drumS.push(kept[fs].s);
    var flickThr = percentile(drumS, 0.90) || 1.2;
    var maxFlick = Math.round(kept.length * 0.08);
    var flickCount = 0;

    var notes = [];
    var lastX = null, lastT2 = -9, lastDir = 0;
    var useCount = new Array(CANDS.length).fill(0);
    var holds = []; // 进行中的长按 {x, until}
    for (var n = 0; n < kept.length; n++) {
      var kn = kept[n];
      var gapN = kn.t - lastT2;
      var ch = drumKind(kn.t);
      var sideSign = lastX === null ? (((n * 7) % 2) ? 1 : -1) : (lastX >= 0 ? -1 : 1); // 左右交替

      /* --- 音块类型（Phira：click / drag / flick / hold）--- */
      var kind = 'click';
      var isDown2 = ((kn.i - down) % 4 + 4) % 4 === 0 && kn.k === 0;
      var dense = gapN < 0.24;
      if (kn.type === 'hold') kind = 'hold';
      else if (kn.src === 'fill') kind = 'drag';
      else if (dense && (ch === 'hat' || kn.s < 0.55) && Math.random() < diff.dragRate) kind = 'drag';
      if (kind === 'click' && diff.flick && kn.src === 'drum' && kn.s >= flickThr && (isDown2 || kn.a) && gapN > 0.45 && flickCount < maxFlick) {
        kind = 'flick'; flickCount++;
      }

      /* --- 落点 X --- */
      var x;
      if (kind === 'drag' && lastX !== null && gapN < 0.30) {
        // drag 链：贴着前一个音左右小幅游走；撞边缘则反向
        var step = 48 + ((n * 29) % 5) * 14; // 48~104
        if (!lastDir) lastDir = lastX >= 0 ? -1 : 1;
        x = clampX(lastX + lastDir * step);
        if (Math.abs(x) >= X_MAX - 1) { lastDir = -lastDir; x = clampX(lastX + lastDir * step); }
      } else {
        var tx = targetX(ch, kn.src, sideSign);
        var bestScore = -Infinity, bestC = 0;
        for (var xc = 0; xc < CANDS.length; xc++) {
          var cx = CANDS[xc];
          var s = 1.35 * (1 - Math.min(1, Math.abs(cx - tx) / (2 * X_MAX)));
          if (lastX !== null) {
            s -= moveCost(Math.abs(cx - lastX), gapN) * 0.20;
            var dir = Math.sign(cx - lastX);
            if (dir && dir === -lastDir) s += 0.10;
          }
          for (var h = 0; h < holds.length; h++) {
            if (holds[h].until > kn.t - 0.05 && Math.abs(cx - holds[h].x) < 96) { s -= 2.5; break; }
          }
          s -= 0.05 * useCount[xc];
          s += ((n * 37 + xc * 11) % 7) * 0.004;
          if (s > bestScore) { bestScore = s; bestC = xc; }
        }
        x = CANDS[bestC];
        // 0.26s 内仍撞到同一点（候选都被罚）→ 往另一侧让半屏
        if (lastX !== null && Math.abs(x - lastX) < 24 && gapN < 0.26) {
          x = clampX(x + (x >= 0 ? -1 : 1) * X_MAX * 0.5);
        }
        useCount[bestC]++;
        var dir2 = lastX !== null ? Math.sign(x - lastX) : 0;
        if (dir2) lastDir = dir2;
      }
      if (kind === 'hold') holds.push({ x: x, until: kn.t + kn.dur });

      notes.push({ t: kn.t, x: x, type: kind, a: kn.a, s: kn.s, src: kn.src, k: kn.k, i: kn.i, lt: kn.lt, dur: kind === 'hold' ? kn.dur : 0, ch: ch, loud: kn.loud });
      // 强拍和弦（困难/地狱）：镜像另一只手，跨半屏
      if (kn.a && diff.chord > 0 && gapN > 60 / bpm * 0.9 && Math.random() < diff.chord) {
        var alt = Math.abs(x) > 150 ? -x : clampX(x + (x >= 0 ? 360 : -360));
        if (Math.abs(alt - x) > 140) notes.push({ t: kn.t, x: alt, type: kind === 'flick' ? 'click' : kind, a: 1, s: kn.s * 0.8, src: kn.src, k: kn.k, i: kn.i, dur: 0, ch: 'mixed' });
      }
      lastX = x; lastT2 = kn.t;
    }

    // 排序 & 近点去重（同刻且几乎同 X 才算重复；长按不删）
    notes.sort(function (a, b) { return a.t - b.t || a.x - b.x; });
    var clean = [];
    for (var q = 0; q < notes.length; q++) {
      var nt = notes[q];
      var dup = false;
      for (var q2 = clean.length - 1; q2 >= 0 && clean[q2].t >= nt.t - 0.05; q2--) {
        if (clean[q2].type !== 'hold' && nt.type !== 'hold' && Math.abs(clean[q2].x - nt.x) < 40) { dup = true; break; }
      }
      if (dup) continue;
      clean.push(nt);
    }

    var counts = { click: 0, drag: 0, flick: 0, hold: 0, accent: 0, lyric: 0 };
    var out = clean.map(function (n2) {
      if (n2.type === 'hold') counts.hold++; else if (n2.type === 'drag') counts.drag++; else if (n2.type === 'flick') counts.flick++; else counts.click++;
      if (n2.a) counts.accent++;
      if (n2.src === 'lyric') counts.lyric++;
      var o = { t: Math.round(n2.t * 1000) / 1000, x: Math.round(n2.x), type: n2.type };
      if (n2.type === 'hold') o.dur = n2.dur;
      if (n2.a) o.a = 1;
      o.src = n2.src; // 自检/统计用，前端不消费
      return o;
    });

    var intervals = [];
    for (var b2 = 1; b2 < beats.length; b2++) intervals.push(beats[b2] - beats[b2 - 1]);
    var meanBeat = intervals.length ? intervals.reduce(function (x, y) { return x + y; }, 0) / intervals.length : 60 / bpm;

    return {
      version: 3.5,
      bpm: bpm,
      bpmRaw: bpm0,
      bpmCorrected: bpm !== bpm0,
      beat: Math.round(meanBeat * 1000) / 1000,
      firstBeat: Math.round((beats[down] || beats[0] || 0) * 1000) / 1000,
      beats: beats.map(function (x) { return Math.round(x * 1000) / 1000; }),
      down: down,
      duration: duration,
      difficulty: diff.key,
      // 音符：{ t, x (RPE ±675 自由坐标), type: click|drag|flick|hold, dur?, a? }
      notes: out,
      stats: { total: out.length, real: out.length, tap: counts.click, click: counts.click, drag: counts.drag, flick: counts.flick, hold: counts.hold, accent: counts.accent, lyric: counts.lyric, nps: Math.round((out.length / Math.max(1, duration)) * 100) / 100 },
    };
  }

  /* =====================================================================
     v3.6 谱面生成：模仿 Malody 4K"进阶"流谱的写法（参考 aespa - LEMONADE 4K Lv.21）
     分析结论（tests/chart-analyze*.mjs / chart-logic.mjs）：
       - 节奏 100% 贴 16 分网格；八分音符流（整拍 + 半拍）占 80%，16 分占 20%，无三连音
       - 整拍 → 双押为主（82% 的整拍是 2~4 押），半拍 → 单押为主
       - 16 分音符主要是 .75 位置的"接人声"尾音（人声 16 分音节），.25 位置较少
       - 双押偏好外侧 1+4 与内侧 2+3 交替，其次相邻对；很少同键连打（jack 4%）
       - 单押在 2~3 条相邻轨之间之字形游走（方向反转率 75%），偶尔隔轨跳
       - drag 占 13%：主要是双押里"刚按过的那条轨"（保持不松的 drag）和接人声的弱 16 分
       - 密度跟随段落：主歌/副歌每小节 12~16 音（≈3.5 音/拍），没有空小节，最大间隙 1.5 拍
     实现要点：
       - 拍格是刚性的（全局相位 + 每 16 拍局部相位校正），不再逐拍 DP（逐拍会被军鼓/镲带偏）
       - 先按段落活跃度决定节奏骨架（整拍必有音、半拍流、16 分接人声），再排轨道、定类型
     ===================================================================== */
  var DIFFS4 = {
    normal: { key: 'normal', chordP: 0.35, andP: 0.80, sixP: 0.10, threeP: 0.06, fourP: 0.00, skipP: 0.12, dragP: 0.35 },
    hard:   { key: 'hard',   chordP: 0.65, andP: 1.00, sixP: 0.24, threeP: 0.16, fourP: 0.16, skipP: 0.16, dragP: 0.42 },
    expert: { key: 'expert', chordP: 0.80, andP: 1.00, sixP: 0.38, threeP: 0.22, fourP: 0.22, skipP: 0.20, dragP: 0.45 },
  };
  var LANES_X = [-405, -135, 135, 405];

  // 底鼓/军鼓低鼓包络（定相位用；比全鼓包络抗镲片/合成器污染）
  function kickEnv(an, ft) {
    var out = new Float32Array(an.bands[0].length);
    for (var i = 0; i < out.length; i++) out[i] = an.bands[0][i] + 0.35 * (an.bands[1][i] || 0);
    // 3 帧平滑
    var s = smooth3(out);
    return s;
  }

  // 全局/局部拍格相位：网格点鼓能量 − 0.65×半格能量 最大者（返回相位秒）
  function gridPhase(env, ft, period, t0, t1, coarseOnly) {
    var best = 0, bestS = -Infinity;
    var steps = coarseOnly ? 32 : 64;
    for (var ph = 0; ph < steps; ph++) {
      var p0 = t0 + (ph / steps) * period, on = 0, cn = 0, off = 0, co = 0;
      for (var t = p0; t < t1; t += period) {
        var i = Math.round((t - ONSET_LAT) / ft);
        if (i < 0 || i >= env.length) continue;
        on += env[i] + 0.5 * (env[i + 1] || 0); cn++;
        var j = i + Math.round(period / 2 / ft);
        if (j < env.length) { off += env[j]; co++; }
      }
      if (!cn) continue;
      var sc = on / cn - 0.65 * (co ? off / co : 0);
      if (sc > bestS) { bestS = sc; best = p0; }
    }
    return best;
  }
  // 刚性拍格 + 缓慢漂移校正：每 32 拍一段在 ±0.2 拍内找局部相位；局部证据不足时保持全局。
  function rigidBeats(an, ft, bpm, duration) {
    var period = 60 / bpm;
    var env = kickEnv(an, ft);
    var t0 = Math.max(0, gridPhase(env, ft, period, 1.5, duration - 1.5, false));
    var nb = Math.floor((duration - t0) / period);
    if (nb < 8) { var fb = []; for (var q = t0; q < duration - 0.5; q += period) fb.push(q); return fb; }
    var globalScore = 0;
    (function () { var on = 0, cn = 0; for (var t = t0; t < duration - 1.5; t += period) { var i = Math.round((t - ONSET_LAT) / ft); if (i < env.length) { on += env[i]; cn++; } } globalScore = cn ? on / cn : 1; })();
    var SEG = 32, segs = [];
    for (var s = 0; s + SEG <= nb; s += SEG) {
      var a = t0 + s * period, b = t0 + (s + SEG) * period;
      var ph = gridPhase(env, ft, period, a, b, true);
      var d = ph - a; d = d - Math.round(d / period) * period;
      // 局部网格能量不及全局 70%：视为噪声段，不做漂移
      var loc = 0, lc = 0; for (var t = a; t < b; t += period) { var fi = Math.round((t - ONSET_LAT) / ft); if (fi < env.length) { loc += env[fi]; lc++; } }
      if (!lc || loc / lc < globalScore * 0.7) d = 0;
      segs.push(Math.max(-0.2 * period, Math.min(0.2 * period, d)));
    }
    if (!segs.length) { var fb2 = []; for (var q2 = t0; q2 < duration - 0.5; q2 += period) fb2.push(q2); return fb2; }
    var sm = segs.map(function (v, i) { var w = segs.slice(Math.max(0, i - 2), i + 3).sort(function (x, y) { return x - y; }); return w[w.length >> 1]; });
    var beats = [];
    for (var i = 0; i < nb; i++) {
      var pos = i / SEG, si = Math.min(sm.length - 1, Math.floor(pos)), f = pos - si;
      var off = sm[si] * (1 - f) + (sm[si + 1] != null ? sm[si + 1] : sm[si]) * f;
      beats.push(t0 + i * period + off);
    }
    return beats;
  }

  function buildChart(an, duration, diffKey, lyrics) {
    var diff = DIFFS4[diffKey] || DIFFS4.normal;
    var ft = an.frameTime;
    var L = Array.isArray(lyrics) ? lyrics.filter(function (l) { return l && isFinite(l.t) && l.text; }) : [];
    var rnd = (function () { var s = 20261202; return function () { s = (s * 16807) % 2147483647; return s / 2147483647; }; })();

    var tempo = estimateTempo(an.drum, ft);
    var bpm0 = tempo.bpm;
    var bpm = correctBpm(an.drum, ft, bpm0);
    var period = 60 / bpm;
    var beats = rigidBeats(an, ft, bpm, duration);
    if (beats.length < 8) {
      beats = [];
      for (var t0 = period; t0 < duration - 0.5; t0 += period) beats.push(t0);
    }
    var down = downbeatOffset(an, beats, ft);

    // 段落活跃度（每拍）：鼓能量 + 人声能量，相对全曲 85 分位
    var vArr = new Array(an.mag[2].length);
    for (var vf = 0; vf < vArr.length; vf++) vArr[vf] = (an.mag[2][vf] || 0) + (an.mag[3][vf] || 0);
    var perBeat = [], perVocal = [];
    for (var i = 0; i < beats.length; i++) {
      var f0 = Math.round((beats[i] - ONSET_LAT) / ft), f1 = Math.round(((beats[i + 1] || beats[i] + period) - ONSET_LAT) / ft);
      var s = 0, sv = 0, c = 0;
      for (var f = f0; f < f1 && f < an.drum.length; f += 2) { s += an.drum[f]; sv += vArr[f] || 0; c++; }
      perBeat.push(c ? s / c : 0); perVocal.push(c ? sv / c : 0);
    }
    var dRef = percentile(perBeat, 0.85) || 1e-6, vRef = percentile(perVocal, 0.85) || 1e-6;
    var act = perBeat.map(function (d, k) { return Math.min(1.3, 0.55 * d / dRef + 0.45 * perVocal[k] / vRef); });
    var actS = act.map(function (v, k) { var a = 0, c = 0; for (var q = k - 2; q <= k + 1; q++) if (q >= 0 && q < act.length) { a += act[q]; c++; } return a / c; });

    // 小节级活跃度 + 峰值/过渡标记（爽点位置）
    var nBar = Math.ceil(beats.length / 4);
    var barAct = new Array(nBar).fill(0), barC = new Array(nBar).fill(0);
    for (var b = 0; b < beats.length; b++) { var br = Math.floor(b / 4); barAct[br] += actS[b]; barC[br]++; }
    barAct = barAct.map(function (v, i) { return barC[i] ? v / barC[i] : 0; });
    var barPeak = new Array(nBar).fill(false), barQuiet = new Array(nBar).fill(true);
    for (var br = 0; br < nBar; br++) barQuiet[br] = barAct[br] < 0.45;
    function beatBar(b) { return Math.min(nBar - 1, Math.floor(b / 4)); }

    // 人声起音（16 分接人声用）
    var vpeaks = pickPeaks(an.vocal, ft, 0.08, 1.0);
    function vocalNear(t, tol) { for (var q = 0; q < vpeaks.length; q++) { var vt = vpeaks[q].t + ONSET_LAT; if (vt > t + tol) break; if (vt >= t - tol && vpeaks[q].strength > 0.35) return true; } return false; }
    // 歌词行首 → 最近 16 分格
    var lyricCells = {};
    for (var li = 0; li < L.length; li++) {
      var lt = L[li].t; if (lt < 0.5 || lt > duration - 0.3) continue;
      var bi = Math.max(0, Math.min(beats.length - 1, Math.round((lt - beats[0]) / period) - 1));
      while (bi + 1 < beats.length && beats[bi + 1] <= lt) bi++;
      var cell = ((beats[bi + 1] || beats[bi] + period) - beats[bi]) / 4;
      var k = Math.max(0, Math.min(3, Math.round((lt - beats[bi]) / cell)));
      lyricCells[bi + ':' + k] = true;
    }

    // 小节峰值阈值放宽：段落高点（句首副歌/推进段）都能成为爽点拍
    for (var br2 = 0; br2 < nBar; br2++) {
      var prevA = br2 > 0 ? barAct[br2 - 1] : 0;
      barPeak[br2] = barAct[br2] >= 0.90 && (prevA < 0.80 || barAct[br2] >= 1.05);
    }

    /* ---- 第一遍：每拍骨架标记（爽点：句首 / 段落峰值 / 安静后释放） ---- */
    var flags = new Array(beats.length);
    for (var b = 0; b < beats.length; b++) {
      var bt0 = beats[b];
      if (bt0 < 0.8 || bt0 > duration - 0.5) continue;
      var a0 = actS[b], br0 = beatBar(b);
      var isDown0 = ((b - down) % 4 + 4) % 4 === 0;
      var isPhrase0 = ((b - down) % 16 + 16) % 16 === 0;
      var isPeak0 = barPeak[br0] && isDown0;
      var prevQuiet0 = br0 > 0 && barQuiet[br0 - 1];
      var quiet0 = barQuiet[br0];
      var lyricBeat0 = !!lyricCells[b + ':0'];
      var chordP = diff.chordP * (0.6 + 0.6 * Math.min(1, a0)) + (isDown0 ? 0.20 : 0) + (isPeak0 || (prevQuiet0 && a0 >= 0.6) ? 0.25 : 0);
      var chord = lyricBeat0 || (!quiet0 && rnd() < chordP);
      var three = chord && (isPhrase0 || isPeak0 || (isDown0 && a0 >= 0.8)) && rnd() < diff.threeP + (isPhrase0 ? 0.20 : 0);
      var four = chord && (isPeak0 || isPhrase0 || (diff.key === 'expert' && isDown0 && a0 >= 1.0)) && rnd() < diff.fourP;
      flags[b] = { a: a0, down: isDown0, phrase: isPhrase0, peak: isPeak0, quiet: quiet0, chord: chord, three: three, four: four, lyric: lyricBeat0 };
    }

    /* ---- 第二遍：出事件（整拍 k=0 / 半拍 k=2 / 16 分 k=1,3） ---- */
    var events = [];
    for (var b2 = 0; b2 < beats.length; b2++) {
      var f = flags[b2];
      if (!f) continue;
      var bt = beats[b2];
      var nextT = beats[b2 + 1] || bt + period;
      var cell = (nextT - bt) / 4;
      var nextChord = flags[b2 + 1] && flags[b2 + 1].chord;

      if (f.quiet) {
        // 安静段：小节头/歌词必留，其余拍弱单拍，不铺半拍流
        if (f.down || f.lyric || rnd() < 0.70) events.push({ i: b2, k: 0, t: bt, chord: false, a: f.a, down: f.down, lyric: f.lyric });
        continue;
      }
      events.push({ i: b2, k: 0, t: bt, chord: f.chord, three: f.three, four: f.four, lyric: f.lyric, a: f.a, down: f.down });
      // 半拍单押
      if (rnd() < diff.andP) events.push({ i: b2, k: 2, t: bt + 2 * cell, chord: false, a: f.a });
      // 16 分：.75 接拍（人声 / 下一拍双押前置挑音），.25 只接人声
      var t3 = bt + 3 * cell, t1 = bt + cell;
      var pick3 = lyricCells[b2 + ':3'] || (vocalNear(t3, 0.035) && rnd() < 0.55) || (nextChord && rnd() < 0.35 * f.a) || rnd() < diff.sixP * f.a * 0.5;
      if (pick3) events.push({ i: b2, k: 3, t: t3, chord: false, six: true, a: f.a });
      var pick1 = lyricCells[b2 + ':1'] || (vocalNear(t1, 0.03) && rnd() < 0.25) || rnd() < diff.sixP * f.a * 0.15;
      if (pick1) events.push({ i: b2, k: 1, t: t1, chord: false, six: true, a: f.a });
      if (lyricCells[b2 + ':2'] && !events.some(function (e) { return e.i === b2 && e.k === 2; })) events.push({ i: b2, k: 2, t: bt + 2 * cell, chord: false, lyric: true, a: f.a });
    }
    var seen = {};
    events = events.filter(function (e) { var key = e.i + ':' + e.k; if (seen[key]) return false; seen[key] = true; return true; });
    // 安全补隙：相邻事件间隙 >1.25 拍时在中间拍格补单押，安静段也不留可感知的空当
    var preFill = events.slice();
    for (var gi = 0; gi < preFill.length - 1; gi++) {
      var cur = preFill[gi], nxt = preFill[gi + 1], gapG = nxt.t - cur.t;
      if (gapG > period * 1.25 && nxt.t > 1 && cur.t < duration - 1) {
        events.push({ i: cur.i, k: 2, t: (cur.t + nxt.t) / 2, chord: false, a: 0.3, gapFill: true });
      }
    }
    events.sort(function (x, y) { return x.t - y.t; });
    if (!events.length) return { version: 3.6, lanes: 4, bpm: bpm, notes: [], duration: duration, beats: beats.map(function (x) { return Math.round(x * 1000) / 1000; }), down: down };

    /* ---- 4 轨走位 + 类型；护栏：同轨近距不双按、双押轨位不重复、≤4 轨、轨位均衡 ---- */
    var notes = [];
    var lastLane = null, dir = rnd() < 0.5 ? 1 : -1, lastT = -9, lastLanes = [];
    var laneCount = [0, 0, 0, 0];
    function laneScore(l, overlapPenalty) {
      var sc = rnd() * 0.5;
      if (lastLanes.indexOf(l) >= 0) sc -= overlapPenalty;
      var minC = Math.min(laneCount[0], laneCount[1], laneCount[2], laneCount[3]);
      sc -= 0.25 * (laneCount[l] - minC);
      return sc;
    }
    function pickChordLanes(e) {
      var candidates;
      if (e.four) return [0, 1, 2, 3];
      if (e.three) candidates = [[1, 2, 3], [0, 1, 2], [0, 1, 3], [0, 2, 3]];
      else candidates = [[0, 3], [1, 2], [0, 1], [2, 3], [0, 2], [1, 3]];
      var best = null, bestSc = -Infinity;
      for (var q = 0; q < candidates.length; q++) {
        var pair = candidates[q], sc = 0;
        for (var p = 0; p < pair.length; p++) sc += laneScore(pair[p], 1.4);
        if (sc > bestSc) { bestSc = sc; best = pair; }
      }
      // 离上一轨远的放前面：减少相邻双押首轨重复（jack）
      return best.slice().sort(function (x, y) { return Math.abs(x - lastLane) - Math.abs(y - lastLane); });
    }
    function pickSingleLane() {
      var cand = [0, 1, 2, 3].filter(function (l) { return lastLane === null || Math.abs(l - lastLane) <= 2; });
      var best = cand[0], bestSc = -Infinity;
      for (var q = 0; q < cand.length; q++) {
        var sc = laneScore(cand[q], 1.6);
        if (lastLane !== null && cand[q] === lastLane) sc -= 1.2;
        if (sc > bestSc) { bestSc = sc; best = cand[q]; }
      }
      if (lastLane !== null) dir = best > lastLane ? 1 : -1;
      return best;
    }
    var minGap = Math.min(0.12, period * 0.25);
    for (var e = 0; e < events.length; e++) {
      var ev = events[e];
      var gap = ev.t - lastT;
      var lanes = ev.chord ? pickChordLanes(ev) : [pickSingleLane(ev)];
      // 护栏：同轨在 minGap 内重复 → 换到相邻空轨；双押去重
      var uniq = [], used = {};
      for (var q = 0; q < lanes.length; q++) {
        var lane = lanes[q];
        if (used[lane]) continue;
        if (!ev.chord && lastLanes.indexOf(lane) >= 0 && gap < minGap) {
          var alt2 = lane + dir; if (alt2 < 0 || alt2 > 3) alt2 = lane - dir;
          if (alt2 >= 0 && alt2 <= 3 && used[alt2] == null) lane = alt2;
        }
        used[lane] = true; uniq.push(lane);
      }
      lanes = uniq.slice(0, 4);
      for (var q2 = 0; q2 < lanes.length; q2++) {
        var lane2 = lanes[q2];
        var recent = lastLanes.indexOf(lane2) >= 0 && gap <= period * 0.6;
        var type = 'click';
        if (ev.chord && recent && !ev.lyric && rnd() < diff.dragP + 0.35) type = 'drag';
        else if (!ev.chord && ev.six && gap <= period * 0.5 && rnd() < diff.dragP) type = 'drag';
        else if (!ev.chord && gap <= period * 0.35 && rnd() < 0.30) type = 'drag';
        notes.push({ t: ev.t, lane: lane2, x: LANES_X[lane2], type: type, a: ev.chord || ev.down ? 1 : 0, src: ev.lyric ? 'lyric' : ev.six ? 'vocal' : ev.chord ? 'chord' : 'beat', k: ev.k, i: ev.i, chord: lanes.length });
        laneCount[lane2]++;
      }
      lastLanes = lanes;
      lastLane = lanes.reduce(function (best, l) { return lastLane === null || Math.abs(l - lastLane) < Math.abs(best - lastLane) ? l : best; }, lanes[0]);
      lastT = ev.t;
    }
    notes.sort(function (x, y) { return x.t - y.t || x.lane - y.lane; });

    var counts = { click: 0, drag: 0, hold: 0, flick: 0, chord: 0, lyric: 0 };
    var out = notes.map(function (n2) {
      if (n2.type === 'drag') counts.drag++; else counts.click++;
      if (n2.chord > 1) counts.chord++;
      if (n2.src === 'lyric') counts.lyric++;
      var o = { t: Math.round(n2.t * 1000) / 1000, x: n2.x, lane: n2.lane, type: n2.type };
      if (n2.a) o.a = 1;
      o.src = n2.src;
      return o;
    });
    var intervals = [];
    for (var b2 = 1; b2 < beats.length; b2++) intervals.push(beats[b2] - beats[b2 - 1]);
    var meanBeat = intervals.length ? intervals.reduce(function (x, y) { return x + y; }, 0) / intervals.length : period;
    return {
      version: 3.6,
      lanes: 4,
      bpm: bpm,
      bpmRaw: bpm0,
      bpmCorrected: bpm !== bpm0,
      beat: Math.round(meanBeat * 1000) / 1000,
      firstBeat: Math.round((beats[down] || beats[0] || 0) * 1000) / 1000,
      beats: beats.map(function (x) { return Math.round(x * 1000) / 1000; }),
      down: down,
      duration: duration,
      difficulty: diff.key,
      notes: out,
      stats: { total: out.length, real: out.length, tap: counts.click, click: counts.click, drag: counts.drag, flick: 0, hold: 0, accent: out.filter(function (n3) { return n3.a; }).length, lyric: counts.lyric, chord: counts.chord, nps: Math.round((out.length / Math.max(1, duration)) * 100) / 100 },
    };
  }

  /* ---------- 波形概览（用于选曲界面） ---------- */
  function waveform(mono, bins) {
    var out = new Float32Array(bins);
    var step = Math.floor(mono.length / bins) || 1;
    for (var i = 0; i < bins; i++) {
      var s = i * step, peak = 0;
      for (var j = 0; j < step; j += 8) {
        var v = Math.abs(mono[s + j] || 0);
        if (v > peak) peak = v;
      }
      out[i] = peak;
    }
    return out;
  }

  var API = {
    VERSION: 3.6,
    TARGET_SR: TARGET_SR,
    ONSET_LAT: ONSET_LAT,
    toMono: toMono,
    resample: resample,
    onsetEnvelope: onsetEnvelope,
    estimateTempo: estimateTempo,
    correctBpm: correctBpm,
    gridStrength: gridStrength,
    tatumPeriod: tatumPeriod,
    trackBeats: trackBeats,
    pickPeaks: pickPeaks,
    buildChart: buildChart,
    DIFFS: DIFFS,
    waveform: waveform,
    /** 完整流程：Float32Array mono @ sr → 谱面；opts.lyrics = [{t, text}]；
     *  opts.stems = { sr, drums: Float32Array, vocals: Float32Array }（AI 分轨，可选） */
    analyze: function (mono, sr, diffKey, onProgress, opts) {
      var progress = typeof onProgress === 'function' ? onProgress : function () {};
      var o = opts || {};
      progress(0.10, '重采样');
      var m = resample(mono, sr, TARGET_SR);
      var stems = null;
      if (o.stems && o.stems.drums && o.stems.vocals) {
        var ssr = o.stems.sr || TARGET_SR;
        stems = {
          drums: ssr === TARGET_SR ? o.stems.drums : resample(o.stems.drums, ssr, TARGET_SR),
          vocals: ssr === TARGET_SR ? o.stems.vocals : resample(o.stems.vocals, ssr, TARGET_SR),
        };
      }
      progress(0.20, stems ? '分轨频谱分析' : '分频段频谱分析');
      var an = onsetEnvelope(m, TARGET_SR, stems);
      var duration = mono.length / sr;
      progress(0.62, '估计速度与节拍跟踪');
      var tempo = estimateTempo(an.drum, an.frameTime);
      progress(0.74, '生成谱面');
      var chart = buildChart(an, duration, diffKey, o.lyrics);
      if (an.stems) { chart.refined = true; chart.stems = an.stems; }
      chart.wave = Array.prototype.slice.call(waveform(mono, 160)).map(function (v) { return Math.round(v * 1000) / 1000; });
      progress(1, '完成');
      return chart;
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.PulseAnalysis = API;
})(typeof self !== 'undefined' ? self : this);
