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
  // 谱通量峰值相对真实起音的时间：帧 f 的窗覆盖 [f·HOP, f·HOP+WIN)，起音进入窗内高权重区域时通量最大，
  // 峰值帧比真实起音晚。0.75·WIN 是窗内补偿量（实测 3 帧 ≈ 35ms）；
  // v3.7 再减 20ms：用 3 首带人工谱面的歌（In the Rain / Time Machine / 樱落繁花）对比制谱人标注的拍位，
  // 检测拍点一致偏晚 +15~+27ms，这里统一校准掉。
  var ONSET_LAT = (WIN * 0.75) / TARGET_SR - 0.020;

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

  /* ---------- 分频段起音包络 ---------- */
  var BANDS_HZ = [[30, 150], [150, 420], [420, 1300], [1300, 3400], [3400, 8000]];
  //        bass(底鼓)      low         mid(人声基频)  vocal(人声泛音)  high(军鼓/镲)

  /* ---------- 频谱：每帧只做一次 FFT，得到全部频点的幅度 ---------- */
  function stftMag(sig, sr, fft, win, frames) {
    var BIN = WIN / 2;
    var mag = new Float32Array(frames * BIN);
    var re = new Float64Array(WIN), im = new Float64Array(WIN);
    for (var f = 0; f < frames; f++) {
      var off = f * HOP;
      for (var i = 0; i < WIN; i++) { re[i] = (sig[off + i] || 0) * win[i]; im[i] = 0; }
      fft(re, im);
      var base = f * BIN;
      for (var k = 0; k < BIN; k++) mag[base + k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    }
    return mag;
  }

  // 5 个宽频段（v3.6 的 bandFlux 数学原样保留）：log1p(m*4)，SuperFlux 与前两帧的最大值比较
  function bandsFromMag(mag, frames, bIdx) {
    var NB = bIdx.length, BIN = WIN / 2;
    var flux = [], magB = [];
    for (var b = 0; b < NB; b++) { flux.push(new Float32Array(frames)); magB.push(new Float32Array(frames)); }
    var prev1 = new Float64Array(NB), prev2 = new Float64Array(NB);
    for (var f = 0; f < frames; f++) {
      var base = f * BIN;
      for (var b2 = 0; b2 < NB; b2++) {
        var lo = bIdx[b2][0], hi = bIdx[b2][1], m = 0;
        for (var k = lo; k <= hi; k++) m += mag[base + k];
        m = Math.log1p(m * 4);
        var ref = prev1[b2] > prev2[b2] ? prev1[b2] : prev2[b2];
        var d = m - ref;
        prev2[b2] = prev1[b2]; prev1[b2] = m;
        flux[b2][f] = d > 0 ? d : 0;
        magB[b2][f] = m;
      }
    }
    for (var q = 0; q < NB; q++) { normalizeBy(flux[q], 0.98); normalizeBy(magB[q], 0.98); }
    return { flux: flux, mag: magB };
  }

  /* ---------- v3.7 鼓 / 人声分离（HPSS 中值滤波，Fitzgerald 2010） ----------
   * 手机端没有分轨，v3.6 的"鼓点包络"只是混音里低频 + 高频的起音，人声一进来就被带偏。
   * 这里把频谱汇成 80 个对数频带（半音宽度），然后：
   *   沿时间取中值 → 谐波成分 H（持续发声：人声、弦乐、pad）
   *   沿频率取中值 → 打击成分 P（鼓：底鼓、军鼓、镲）
   *   软掩码 wP = P² / (H² + P²)
   * 之后的鼓点包络只取 P、人声包络只取 H。 */
  var POOL_N = 80, POOL_LO_HZ = 30, POOL_HI_HZ = 11000;
  var HPSS_T = 12, HPSS_F = 8; // 中值窗口半径：时间 ±12 帧（≈280ms），频率 ±8 个半音
  function poolBands(sr) {
    var binHz = sr / WIN;
    var lo = new Int32Array(POOL_N), hi = new Int32Array(POOL_N);
    for (var b = 0; b < POOL_N; b++) {
      var f0 = POOL_LO_HZ * Math.pow(POOL_HI_HZ / POOL_LO_HZ, b / POOL_N);
      var f1 = POOL_LO_HZ * Math.pow(POOL_HI_HZ / POOL_LO_HZ, (b + 1) / POOL_N);
      lo[b] = Math.max(1, Math.round(f0 / binHz));
      hi[b] = Math.max(lo[b], Math.min(WIN / 2 - 1, Math.round(f1 / binHz)));
    }
    return { lo: lo, hi: hi, binHz: binHz };
  }
  function poolFromMag(mag, frames, pool) {
    var out = new Float32Array(frames * POOL_N), BIN = WIN / 2;
    for (var f = 0; f < frames; f++) {
      var base = f * BIN, o = f * POOL_N;
      for (var b = 0; b < POOL_N; b++) {
        var s = 0, lo = pool.lo[b], hi = pool.hi[b];
        for (var k = lo; k <= hi; k++) s += mag[base + k];
        out[o + b] = s / (hi - lo + 1); // 取均值：频带宽度不影响力的量级
      }
    }
    return out;
  }
  // 滑动窗口中值（窗口里始终有序；每步移出最旧值、插入新值，比每步重排快 3 倍左右）
  function slideMedian(src, stride, n, win, out, outStride) {
    var w = new Float32Array(win * 2 + 1), cnt = 0, half = win;
    function erase(v) {
      var lo = 0, hi = cnt - 1;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (w[mid] < v) lo = mid + 1; else hi = mid; }
      w.copyWithin(lo, lo + 1, cnt); cnt--;
    }
    function insert(v) {
      var lo = 0, hi = cnt;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (w[mid] < v) lo = mid + 1; else hi = mid; }
      w.copyWithin(lo + 1, lo, cnt); w[lo] = v; cnt++;
    }
    function at(i) { var j = i < 0 ? 0 : i >= n ? n - 1 : i; return src[j * stride]; }
    for (var k = -win; k <= win; k++) insert(at(k));
    for (var i = 0; i < n; i++) {
      out[i * outStride] = w[half];
      erase(at(i - win)); insert(at(i + win + 1));
    }
  }
  function hpss(lin, frames) {
    var N = frames * POOL_N;
    var H = new Float32Array(N), P = new Float32Array(N);
    var col = new Float32Array(frames), med = new Float32Array(frames);
    for (var b = 0; b < POOL_N; b++) {
      for (var f = 0; f < frames; f++) col[f] = lin[f * POOL_N + b];
      slideMedian(col, 1, frames, HPSS_T, med, 1);
      for (var f2 = 0; f2 < frames; f2++) H[f2 * POOL_N + b] = med[f2];
    }
    for (var f3 = 0; f3 < frames; f3++) {
      slideMedian(lin.subarray(f3 * POOL_N, f3 * POOL_N + POOL_N), 1, POOL_N, HPSS_F, med, 1);
      for (var b2 = 0; b2 < POOL_N; b2++) P[f3 * POOL_N + b2] = med[b2];
    }
    var perc = new Float32Array(N), harm = new Float32Array(N);
    for (var i = 0; i < N; i++) {
      var h2 = H[i] * H[i], p2 = P[i] * P[i], d = h2 + p2;
      var w = d > 1e-20 ? p2 / d : 0.5;
      perc[i] = lin[i] * w;
      harm[i] = lin[i] * (1 - w);
    }
    return { perc: perc, harm: harm };
  }
  function pooledFlux(arr, frames) {
    var out = new Float32Array(frames * POOL_N);
    var prev1 = new Float64Array(POOL_N), prev2 = new Float64Array(POOL_N);
    for (var f = 0; f < frames; f++) {
      var o = f * POOL_N;
      for (var b = 0; b < POOL_N; b++) {
        var m = Math.log1p(arr[o + b] * 4);
        var ref = prev1[b] > prev2[b] ? prev1[b] : prev2[b];
        out[o + b] = Math.max(0, m - ref);
        prev2[b] = prev1[b]; prev1[b] = m;
      }
    }
    return out;
  }
  // 按频带中心频率给权重：perc 全频段鼓点、kick 底鼓、snare 军鼓、vocal 人声
  function poolWeights(pool) {
    var w = { perc: new Float32Array(POOL_N), kick: new Float32Array(POOL_N), snare: new Float32Array(POOL_N), vocal: new Float32Array(POOL_N), stab: new Float32Array(POOL_N), bgm: new Float32Array(POOL_N) };
    for (var b = 0; b < POOL_N; b++) {
      var fc = (pool.lo[b] + pool.hi[b]) / 2 * pool.binHz;
      w.perc[b] = fc < 150 ? 1.0 : fc < 420 ? 0.75 : fc < 1300 ? 0.6 : fc < 3400 ? 0.5 : 0.6;
      w.kick[b] = fc < 150 ? 1.0 : fc < 420 ? 0.35 : 0;
      w.snare[b] = fc < 150 ? 0.2 : fc < 420 ? 0.6 : fc < 1300 ? 0.3 : fc < 3400 ? 0.6 : 0.3;
      w.vocal[b] = fc < 300 ? 0 : fc < 420 ? 0.6 : fc < 1300 ? 1.0 : fc < 3400 ? 0.9 : 0;
      // 乐器重音 / 延音：人声频段（300–3400Hz）压得很低，靠低音区和高音区的和声成分
      w.stab[b] = fc < 200 ? 1.0 : fc < 300 ? 0.5 : fc < 3400 ? 0.12 : 0.5;
      w.bgm[b] = fc < 200 ? 1.0 : fc < 300 ? 0.5 : fc < 3400 ? 0.25 : 0.6;
    }
    return w;
  }
  function weightedSum(arr, frames, w) {
    var out = new Float32Array(frames);
    for (var f = 0; f < frames; f++) {
      var o = f * POOL_N, s = 0;
      for (var b = 0; b < POOL_N; b++) if (w[b]) s += w[b] * arr[o + b];
      out[f] = s;
    }
    return out;
  }

  function meanOf(arr) { var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return arr.length ? s / arr.length : 0; }

  // stems（可选）：{ drums: Float32Array, vocals: Float32Array }（已重采样到 TARGET_SR 的单声道分轨）
  function onsetEnvelope(mono, sr, stems) {
    var fft = makeFFT(WIN);
    var win = new Float32Array(WIN);
    for (var w = 0; w < WIN; w++) win[w] = 0.5 - 0.5 * Math.cos((2 * Math.PI * w) / (WIN - 1));
    var an = {};

    var binHz = sr / WIN;
    var bIdx = BANDS_HZ.map(function (b) {
      return [Math.max(1, Math.round(b[0] / binHz)), Math.min(WIN / 2 - 1, Math.round(b[1] / binHz))];
    });
    var NB = bIdx.length;

    var frames = Math.max(1, Math.floor((mono.length - WIN) / HOP) + 1);
    var magFull = stftMag(mono, sr, fft, win, frames);
    var m = bandsFromMag(magFull, frames, bIdx);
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
    if (stems && stems.drums && stems.drums.length >= WIN) {
      var fd = bandsFromMag(stftMag(stems.drums, sr, fft, win, frames), frames, bIdx);
      var d2 = new Float32Array(frames);
      for (var i2 = 0; i2 < frames; i2++) d2[i2] = fd.flux[0][i2] * 1.0 + fd.flux[1][i2] * 0.6 + fd.flux[2][i2] * 0.35 + fd.flux[4][i2] * 1.0;
      normalizeBy(d2, 0.98);
      // 鼓轨几乎没能量（无鼓的歌曲）时仍退回混音包络
      if (meanOf(d2) > mixDrumMean * 0.25) { drum = d2; usedStems = usedStems || {}; usedStems.drums = true; }
    }
    if (stems && stems.vocals && stems.vocals.length >= WIN) {
      var fv = bandsFromMag(stftMag(stems.vocals, sr, fft, win, frames), frames, bIdx);
      var v2 = new Float32Array(frames);
      for (var i3 = 0; i3 < frames; i3++) v2[i3] = fv.flux[1][i3] * 0.6 + fv.flux[2][i3] * 1.0 + fv.flux[3][i3] * 1.0;
      normalizeBy(v2, 0.98);
      if (meanOf(v2) > mixVocalMean * 0.25) { vocal = v2; usedStems = usedStems || {}; usedStems.vocals = true; }
    }
    // 没有分轨（手机端）→ HPSS 分离：鼓点包络只取打击成分，人声包络只取谐波成分
    var kickSnare = null;
    if (!usedStems) {
      var pool = poolBands(sr), w = poolWeights(pool);
      var sep = hpss(poolFromMag(magFull, frames, pool), frames);
      var fP = pooledFlux(sep.perc, frames), fH = pooledFlux(sep.harm, frames);
      var d3 = normalizeBy(weightedSum(fP, frames, w.perc), 0.98);
      if (meanOf(d3) > mixDrumMean * 0.25) { drum = d3; usedStems = usedStems || {}; usedStems.hpss = true; }
      var v3 = normalizeBy(weightedSum(fH, frames, w.vocal), 0.98);
      if (meanOf(v3) > mixVocalMean * 0.25) vocal = v3;
      var ks = new Float32Array(frames);
      var kE = weightedSum(fP, frames, w.kick), sE = weightedSum(fP, frames, w.snare);
      for (var i4 = 0; i4 < frames; i4++) ks[i4] = kE[i4] + sE[i4];
      kickSnare = normalizeBy(ks, 0.98);
      // v3.8：和声起音（压低人声频段，用来找钢琴 / 贝斯 / 合成器的重音）与和声能量（找延音）
      an.harm = normalizeBy(weightedSum(fH, frames, w.stab), 0.98);
      an.bgmE = smooth3(weightedSum(sep.harm, frames, w.bgm));
      an.vocalE = smooth3(weightedSum(sep.harm, frames, w.vocal));
      an.percE = smooth3(weightedSum(sep.perc, frames, w.perc));
    }
    if (!an.harm) { // 有分轨（桌面端）：没有 HPSS，用混音包络兜底
      an.harm = normalizeBy(total, 0.98);
      an.bgmE = smooth3(mag[0].map(function (v, i) { return v + (mag[4][i] || 0) * 0.5; }));
      an.vocalE = smooth3(mag[2].map(function (v, i) { return v + (mag[3][i] || 0) * 0.9; }));
      an.percE = null;
    }
    magFull = null; // 全频点幅度约 32MB，用完即释放
    var drumS = smooth3(drum);
    if (kickSnare) kickSnare = smooth3(kickSnare);

    return {
      frames: frames,
      frameTime: HOP / sr,
      drum: drumS,          // 平滑后的鼓点包络（用于节拍跟踪 / 峰值）
      drumRaw: drum,
      vocal: vocal,
      kickSnare: kickSnare, // 底鼓 + 军鼓包络（HPSS；用于定强拍相位）
      harm: an.harm,        // 和声起音包络（钢琴 / 贝斯 / 合成器重音；人声频段已压低）
      bgmE: an.bgmE,        // 伴奏和声能量（找延音）
      vocalE: an.vocalE,    // 人声频段和声能量（找拖长音）
      percE: an.percE,      // 打击成分能量（判断延音期间有没有鼓）
      envelope: total,
      bands: flux,
      mag: mag,
      bassE: bassE, midE: midE, highE: highE,
      stems: usedStems,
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
  var LANES_X = [-480, -160, 160, 480];   // 横向轨道间距 270→320（块宽由内核固定，只拉开空隙）

  /* ---------- v3.7 拍格搜索 ----------
   * v3.6 的问题：BPM 取自相关一个峰（In the Rain 差 2.2%），相位靠"网格能量 − 半格能量"，
   * 镲片一多就锁到反拍；每 32 拍一段 ±0.2 拍的校正范围不够弥补 BPM 误差，拍格左右晃 100ms。
   * 现在：
   *   1) 周期：在 BPM 估计值 ±4% 内精搜，让全曲鼓点最大比例落在格点上（BPM 差 0.16% 就能分辨）
   *   2) 相位：只用底鼓 + 军鼓的起音峰，不会被八分音符的镲片带到反拍
   *   3) 变速：每 32 拍一段单独估周期，连续 ≥2 段一致且明显更贴合才采用（过渡 8 拍渐变）
   *   4) 局部相位：每 16 拍一段在 ±0.3 拍内微调，中值滤波 + 线性插值，拍格保持刚性、不晃 */
  function onsetPeaks(env, ft, minGap, sens) {
    var ps = pickPeaks(env, ft, minGap, sens);
    var out = new Array(ps.length);
    for (var i = 0; i < ps.length; i++) out[i] = { t: ps[i].t + ONSET_LAT, s: ps[i].strength };
    return out;
  }
  // 窗口 [a,b) 内，落在格点 ±tol 的峰强度占比（fill）与峰数量（count）
  function fillAt(peaks, a, b, period, phase, tol) {
    var hit = 0, tot = 0, cnt = 0;
    for (var i = 0; i < peaks.length; i++) {
      var p = peaks[i];
      if (p.t < a) continue;
      if (p.t >= b) break;
      tot += p.s; cnt++;
      var g = (p.t - phase) / period;
      if (Math.abs(g - Math.round(g)) * period <= tol) hit += p.s;
    }
    return { fill: tot > 0 ? hit / tot : 0, energy: tot, count: cnt };
  }
  function tolOf(period) { return Math.max(0.028, period * 0.10); }
  function bestPhase(peaks, a, b, period, lo, hi, steps) {
    var best = { phase: lo, fill: -1 };
    for (var k = 0; k < steps; k++) {
      var ph = lo + (hi - lo) * k / steps;
      var f = fillAt(peaks, a, b, period, ph, tolOf(period)).fill;
      if (f > best.fill) best = { phase: ph, fill: f };
    }
    return best;
  }
  // 周期精搜：粗搜 period×(1±range)（50 步）→ 最优附近再细搜一步（20 步）
  function refinePeriod(peaks, a, b, period, range) {
    function scan(p0, p1, n) {
      var best = null;
      for (var k = 0; k <= n; k++) {
        var p = p0 + (p1 - p0) * k / n;
        var ph = bestPhase(peaks, a, b, p, 0, p, 48);
        if (!best || ph.fill > best.fill) best = { period: p, phase: ph.phase, fill: ph.fill };
      }
      return best;
    }
    var step = period * range / 25;
    var r1 = scan(period * (1 - range), period * (1 + range), 50);
    var r2 = scan(r1.period - step, r1.period + step, 20);
    return { period: r2.period, phase: r2.phase, fill: r2.fill };
  }
  // tempo（可选，手动调拍）：{ bpm, phaseMs, half }
  function buildGrid(an, duration, tempo, ft) {
    var o = tempo || {};
    var all = onsetPeaks(an.drum, ft, 0.06, 1.2);
    var strong = an.kickSnare ? onsetPeaks(an.kickSnare, ft, 0.09, 1.2) : all;
    if (strong.length < 12) strong = all;
    var a = 1.0, b = duration - 1.0;
    var bpmDet = o.bpm || correctBpm(an.drum, ft, estimateTempo(an.drum, ft).bpm);
    var r = all.length >= 12
      ? refinePeriod(all, a, b, 60 / bpmDet, o.bpm ? 0.015 : 0.04)
      : { period: 60 / bpmDet, phase: 0, fill: 0 };
    var period = r.period;
    var phase = strong.length >= 12 ? bestPhase(strong, a, b, period, 0, period, 64).phase : 0;
    var manualPhase = !!(o.phaseMs || o.half);
    if (o.phaseMs) phase += o.phaseMs / 1000;
    if (o.half) phase += period / 2;
    var nb = Math.max(0, Math.floor((duration - 0.5 - phase) / period));

    // ---- 分段周期：检测变速 ----
    var SEG = 32, segN = Math.ceil(nb / SEG);
    var segP = new Array(segN), segUse = new Array(segN);
    for (var z = 0; z < segN; z++) { segP[z] = period; segUse[z] = false; }
    if (all.length >= 40 && !o.bpm) {
      for (var s = 0; s < segN; s++) {
        var sa = phase + s * SEG * period, sb = Math.min(b, phase + Math.min(nb, (s + 1) * SEG) * period);
        if (sb - sa < period * 12) continue;
        var loc = refinePeriod(all, sa, sb, period, 0.03);
        var g = bestPhase(all, sa, sb, period, 0, period, 48).fill;
        if (loc.fill > g + 0.10 && Math.abs(loc.period / period - 1) > 0.008) { segP[s] = loc.period; segUse[s] = true; }
      }
      var keep = segUse.slice();
      for (var s2 = 0; s2 < segN; s2++) {
        if (!segUse[s2]) continue;
        var prevOk = segUse[s2 - 1] && Math.abs(segP[s2 - 1] / segP[s2] - 1) < 0.01;
        var nextOk = segUse[s2 + 1] && Math.abs(segP[s2 + 1] / segP[s2] - 1) < 0.01;
        if (!prevOk && !nextOk) keep[s2] = false;
      }
      segUse = keep;
    }

    // ---- 逐拍生成（raw = 未做局部相位校正的刚性拍格）----
    var raw = new Array(nb);
    var t = phase;
    for (var i = 0; i < nb; i++) {
      raw[i] = t;
      var si = Math.floor(i / SEG), pA = segUse[si] ? segP[si] : period, pb = pA;
      if (segUse[si]) {
        var li = i - si * SEG, ri = (si + 1) * SEG - 1 - i;
        var prevP = si > 0 && segUse[si - 1] ? segP[si - 1] : period;
        var nextP = segUse[si + 1] ? segP[si + 1] : period;
        if (li < 8) pb = prevP + (pA - prevP) * (li / 8);
        else if (ri < 8) pb = nextP + (pA - nextP) * (ri / 8);
      }
      t += pb;
    }
    var tempoMap = [{ t0: phase, beat0: 0, bpm: 60 / period }];
    for (var s3 = 1; s3 < segN; s3++) {
      if (segUse[s3] && Math.abs(segP[s3] / period - 1) > 0.004) tempoMap.push({ t0: raw[s3 * SEG], beat0: s3 * SEG, bpm: 60 / segP[s3] });
    }

    // ---- 局部相位校正：每 16 拍一段 ±0.3 拍（手动调过相位时不再自动校正）----
    var beats = raw.slice();
    if (!manualPhase && all.length >= 40 && nb >= 8) {
      var S16 = 16, n16 = Math.ceil(nb / S16), offs = new Array(n16), val = new Array(n16);
      for (var k = 0; k < n16; k++) {
        var i0 = k * S16, i1 = Math.min(nb - 1, i0 + S16);
        var ka = raw[i0], kb = i1 + 1 < nb ? raw[i1 + 1] : b;
        var pk = (raw[Math.min(nb - 1, i0 + 1)] - raw[i0]) || period;
        var best = { d: 0, fill: -1 }, cnt = 0;
        for (var q = -15; q <= 15; q++) {
          var d = q / 50 * pk;
          var fr = fillAt(all, ka, kb, pk, raw[i0] + d, tolOf(pk));
          cnt = fr.count;
          if (fr.fill > best.fill) best = { d: d, fill: fr.fill };
        }
        offs[k] = best.d; val[k] = cnt >= 12;
      }
      var sm = offs.slice();
      for (var k2 = 0; k2 < n16; k2++) {
        if (!val[k2]) continue;
        var nbv = [];
        for (var q2 = k2 - 2; q2 <= k2 + 2; q2++) if (q2 >= 0 && q2 < n16 && val[q2]) nbv.push(offs[q2]);
        nbv.sort(function (x, y) { return x - y; });
        sm[k2] = nbv[nbv.length >> 1];
      }
      var lastIdx = -1;
      for (var k3 = 0; k3 < n16; k3++) {
        if (val[k3]) { lastIdx = k3; continue; }
        var nxt = k3; while (nxt < n16 && !val[nxt]) nxt++;
        if (lastIdx < 0 && nxt >= n16) sm[k3] = 0;
        else if (lastIdx < 0) sm[k3] = sm[nxt];
        else if (nxt >= n16) sm[k3] = sm[lastIdx];
        else sm[k3] = sm[lastIdx] + (sm[nxt] - sm[lastIdx]) * (k3 - lastIdx) / (nxt - lastIdx);
      }
      for (var i2 = 0; i2 < nb; i2++) {
        var pos = i2 / S16 - 0.5, si2 = Math.floor(pos), f2 = pos - si2;
        var c1 = Math.max(0, Math.min(n16 - 1, si2)), c2 = Math.max(0, Math.min(n16 - 1, si2 + 1));
        beats[i2] = raw[i2] + sm[c1] * (1 - f2) + sm[c2] * f2;
      }
    }

    // ---- 对拍率：有鼓的拍点里，踩到鼓起音（±tol）的比例 ----
    var hit = 0, eligible = 0, bi = 0, tol = tolOf(period);
    for (var i3 = 0; i3 < nb; i3++) {
      if (beats[i3] < a || beats[i3] > b) continue;
      while (bi + 1 < all.length && Math.abs(all[bi + 1].t - beats[i3]) <= Math.abs(all[bi].t - beats[i3])) bi++;
      var dNear = Math.abs(all[bi].t - beats[i3]);
      if (dNear <= period * 0.5) eligible++;
      if (dNear <= tol) hit++;
    }
    return {
      beats: beats,
      period: period,
      bpm: Math.round((60 / period) * 100) / 100,
      bpmDetected: Math.round(bpmDet * 100) / 100,
      gridScore: eligible ? hit / eligible : 0,
      fill: r.fill,
      tempoMap: tempoMap,
    };
  }


  // opts.tempo（可选，手动调拍）：{ bpm, phaseMs, half }
  /* ---------- v3.8 按角色出音符（v3.14 左右平衡排轨）----------
   * 4 条轨道分两组（人声 / 伴奏），但不再固定人声左、伴奏右：
   *   人声：一个音节一块；拖长音（≥0.4s 不换音节）出长条
   *   伴奏：只在鼓点 / 钢琴等重音处出块（很强的重音双块）；乐器延音（≥0.5s 没有新重音）出长条
   * 每个音符实时去当前音符数较少的一侧（左右计数持平），同侧内沿用交替 / 归位规则 */
  function qtile(arr, p) {
    if (!arr.length) return 0;
    var a = Array.prototype.slice.call(arr).sort(function (x, y) { return x - y; });
    return a[Math.min(a.length - 1, Math.max(0, Math.round(p * (a.length - 1))))];
  }
  function snapToGrid(t, beats, period, div, tol) {
    if (!beats.length) return t;
    var lo = 0, hi = beats.length - 1;
    if (t < beats[0]) { var c0 = Math.round((t - beats[0]) / (period / div)); var s0 = beats[0] + c0 * period / div; return Math.abs(s0 - t) <= tol ? s0 : t; }
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (beats[mid] <= t) lo = mid; else hi = mid - 1; }
    var cell = ((beats[lo + 1] !== undefined ? beats[lo + 1] : beats[lo] + period) - beats[lo]) / div;
    if (!(cell > 0)) return t;
    var c = Math.round((t - beats[lo]) / cell);
    var s = beats[lo] + c * cell;
    return Math.abs(s - t) <= tol ? s : t;
  }
  // 从 t0 起 env 持续 ≥ frac×(t0 后 0.15s 内的峰值) 的时长（允许短暂掉 4 帧）
  function sustainLen(env, ft, t0, frac, maxLen) {
    if (!env) return 0;
    var f0 = Math.max(0, Math.round(t0 / ft)), f1 = Math.min(env.length - 1, Math.round((t0 + 0.15) / ft)), pk = 0;
    for (var i = f0; i <= f1; i++) if (env[i] > pk) pk = env[i];
    if (pk <= 0) return 0;
    var thr = pk * frac, end = f0, miss = 0, fEnd = Math.min(env.length - 1, Math.round((t0 + maxLen) / ft));
    for (var j = f0; j <= fEnd; j++) {
      if (env[j] >= thr) { end = j; miss = 0; } else if (++miss > 4) break;
    }
    return (end - f0) * ft;
  }
  function at(env, f) { return env && env.length ? env[Math.max(0, Math.min(env.length - 1, f))] : 0; }
  // 峰位置的抛物线插值：把起音时间从「一帧 11.6ms」细化到几毫秒
  function peakTime(env, frame, ft) {
    var i = Math.max(1, Math.min(env.length - 2, frame | 0));
    var y0 = env[i - 1], y1 = env[i], y2 = env[i + 1], den = y0 - 2 * y1 + y2;
    var d = den < 0 ? 0.5 * (y0 - y2) / den : 0;
    if (!(d > -0.5)) d = 0; else if (d > 0.5) d = 0.5;
    return (i + d) * ft;
  }

  function buildChart(an, duration, diffKey, lyrics, opts) {
    var ft = an.frameTime;
    var grid = buildGrid(an, duration, (opts && opts.tempo) || null, ft);
    var bpm = grid.bpm, bpm0 = grid.bpmDetected;
    var period = grid.period, beats = grid.beats;
    if (beats.length < 8) {
      beats = [];
      for (var t0 = period; t0 < duration - 0.5; t0 += period) beats.push(t0);
    }
    var down = downbeatOffset(an, beats, ft);
    var T0 = 0.6, T1 = duration - 0.6;
    function snap(t) { return Math.round(snapToGrid(t, beats, period, 4, 0.035) * 1000) / 1000; }
    // 轨道占用到期时间（长条期间同轨不能再出音符）
    var busy = [-9, -9, -9, -9];
    var notes = [];
    // 难度：hard（困难）= 全部音节 + 全部强重音；normal（普通）= 只留强音节且相邻 ≥0.20s、伴奏只留最强的重音、不出双押。长条两档相同。
    var easy = diffKey === 'normal';
    var di = easy ? 0 : 1;
    function beatIdx(t) {
      var lo = 0, hi = beats.length - 1;
      if (hi < 0) return -1;
      if (t < beats[0]) return 0;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (beats[mid] <= t) lo = mid; else hi = mid - 1; }
      return lo;
    }
    function nearBeat(t) { var k = beatIdx(t); return k >= 0 && (Math.abs(beats[k] - t) <= 0.05 || (beats[k + 1] !== undefined && beats[k + 1] - t <= 0.05)); }
    var rel = easy ? 0.25 : 0.18;   // 长条松手后同轨再出块的最短间隔

    /* ---- 人声轨：音节 = 人声频段起音峰；拖长音 = 该音节后 0.4s 内没有新音节且人声能量持续 ---- */
    var syl = [], sp = pickPeaks(an.vocal, ft, 0.11, 1.0);
    // 弱峰多半是伴奏（钢琴 / 合成器）而不是音节：按全曲中位数的 45% 设门限
    var spMed = qtile(sp.map(function (q) { return q.strength; }), 0.5);
    for (var si = 0; si < sp.length; si++) {
      var stRaw = peakTime(an.vocal, sp[si].frame, ft), st = stRaw + ONSET_LAT;
      if (st >= T0 && st <= T1 && sp[si].strength >= spMed * (easy ? 0.75 : 0.45)) syl.push({ t: st, raw: stRaw, s: sp[si].strength });
    }
    var sStrong = qtile(syl.map(function (q) { return q.s; }), 0.67);

    /* ---- 伴奏轨：重音 = 明显强于前后鼓点的鼓（或小节头的鼓 / 稳定鼓点段至少每秒留一个）
     *         ∪ 乐器起音（较强的 25%，且不和人声音节重合）
     *         有人声的段落：只留真正的强重音，且相邻伴奏块 ≥0.30s ---- */
    // ±0.8s 内有 ≥2 个音节 = 有人在唱
    function vocalActive(t) {
      var n = 0;
      for (var q = 0; q < syl.length; q++) { var u = syl[q].t; if (u > t + 0.8) break; if (u >= t - 0.8 && ++n >= 2) return true; }
      return false;
    }
    var perc = pickPeaks(an.drum, ft, 0.10, 1.2).filter(function (q) { return q.t + ONSET_LAT >= T0 && q.t + ONSET_LAT <= T1; });
    var acc = [], lastAccT = -9;
    for (var pi = 0; pi < perc.length; pi++) {
      var pq = perc[pi], pqRaw = peakTime(an.drum, pq.frame, ft), pt = pqRaw + ONSET_LAT;
      var nb = [], isDown = false;
      for (var pj = 0; pj < perc.length; pj++) { if (Math.abs(perc[pj].t - pq.t) <= 4.0) nb.push(perc[pj].strength); }
      var med = qtile(nb, 0.5) || 1e-6;
      for (var bj = 0; bj < beats.length; bj++) { if (beats[bj] > pt + 0.04) break; if (beats[bj] >= pt - 0.04 && ((bj - down) % 4 + 4) % 4 === 0) isDown = true; }
      var voc0 = vocalActive(pt);
      var ok = easy
        ? (pq.strength >= med * 1.45 || (!voc0 && pt - lastAccT >= 1.5 && pq.strength >= med * 1.1))
        : (pq.strength >= med * 1.25 || (!voc0 && ((isDown && pq.strength >= med * 0.9) || (pt - lastAccT >= 1.0 && pq.strength >= med * 0.9))));
      if (ok) { acc.push({ t: pt, raw: pqRaw, s: pq.strength, k: 'perc' }); lastAccT = pt; }
    }
    var percTop = qtile(acc.map(function (q) { return q.s; }), 0.88);
    // 乐器起音峰（全部，后面用来截断延音：乐器重新发声 = 这次延音结束）
    var stbAll = an.harm ? pickPeaks(an.harm, ft, 0.12, 1.3).map(function (q) { var r = peakTime(an.harm, q.frame, ft); return { t: r + ONSET_LAT, raw: r, s: q.strength }; }) : [];
    var stbMed = qtile(stbAll.map(function (q) { return q.s; }), 0.5);
    var stbOn = stbAll.filter(function (q) { return q.s >= stbMed * 0.5; });
    function nextInstOnset(t) {
      for (var q = 0; q < stbOn.length; q++) { if (stbOn[q].t > t) return stbOn[q].t; }
      return Infinity;
    }
    if (an.harm) {
      var stb = stbAll.filter(function (q) { return q.t >= T0 && q.t <= T1; });
      var stabThr = qtile(stb.map(function (q) { return q.s; }), easy ? 0.90 : 0.75);
      for (var ti = 0; ti < stb.length; ti++) {
        var tt = stb[ti].t;
        var nearVocal = false;
        for (var sj = 0; sj < syl.length; sj++) { if (syl[sj].t > tt + 0.06) break; if (syl[sj].t >= tt - 0.06) { nearVocal = true; break; } }
        if (nearVocal || stb[ti].s < stabThr) continue;
        acc.push({ t: tt, raw: stb[ti].raw, s: stb[ti].s, k: 'stab' });
      }
    }
    acc.sort(function (a, b) { return a.t - b.t; });
    // 合并 60ms 内的重音；有人声段相邻伴奏块至少隔 0.30s（普通难度 0.45s），留强的
    var acc2 = [];
    for (var ai = 0; ai < acc.length; ai++) {
      var lastA = acc2[acc2.length - 1];
      var minGapA = !lastA ? 0.12 : easy ? 0.45 : (vocalActive(acc[ai].t) && vocalActive(lastA.t) ? 0.30 : 0.12);
      if (lastA && acc[ai].t - lastA.t < minGapA) { if (acc[ai].s > lastA.s) acc2[acc2.length - 1] = acc[ai]; }
      else acc2.push(acc[ai]);
    }

    /* ---- 节奏型库（方向 6）：按小节活跃度把曲子分成 安静 / 普通 / 密集 三种段落，各套一套节奏型。
     *   安静：人声「重音归位」（强音节外侧轨、弱音节内侧轨），伴奏固定内侧轨、每小节最多 1~3 块
     *   普通：人声两轨交替，伴奏两轨交替，每小节最多 3~6 块，困难档最强重音可双押
     *   密集：同普通，但放宽到每小节 6~10 块、每秒上限更高、同轨最小间隔更短
     *   （v3.15 起「左轨 / 右轨」指同侧内的内外轨；音符落点由全局左右计数 + 各轨实际音符数共同决定，四轨尽量持平）
     *   bgmBar / nps / hps = [普通, 困难]：每小节伴奏块上限、每秒音符上限、半秒音符上限；gap = 同一个轨道两个块的最短间隔 */
    var PATS = [
      { name: '安静', vocal: 'anchor',    bgmBar: [1, 3],  nps: [3, 4],  hps: [2, 3], gap: 0.30 },
      { name: '普通', vocal: 'alternate', bgmBar: [3, 6],  nps: [5, 6],  hps: [3, 4], gap: 0.22 },
      { name: '密集', vocal: 'alternate', bgmBar: [6, 10], nps: [6, 9],  hps: [4, 5], gap: 0.18 },
    ];
    // 同时要按住的手指数上限（长条永远保留，单块放不下就不出）：普通 2 根、困难 3 根
    var maxTouch = easy ? 2 : 3;
    var bars = [];
    if (beats.length >= 8) {
      for (var bi2 = 0; ; bi2++) {
        var i0 = down + bi2 * 4, i1 = Math.min(down + (bi2 + 1) * 4, beats.length - 1);
        if (i0 >= beats.length - 1) break;
        bars.push({ t0: beats[i0], t1: beats[i1], nb: (i1 - i0) || 4 });
      }
    }
    // 每小节：音节 / 拍 ≥1.6 = 密集；音节 ≥0.5 或鼓点 ≥0.8 = 普通；否则安静
    var barLv = bars.map(function (bar) {
      var ns = 0, np = 0;
      for (var q = 0; q < syl.length; q++) { if (syl[q].t >= bar.t0 && syl[q].t < bar.t1) ns++; }
      for (var r = 0; r < perc.length; r++) { var pt0 = perc[r].t + ONSET_LAT; if (pt0 >= bar.t0 && pt0 < bar.t1) np++; }
      var sr = ns / bar.nb, dr = np / bar.nb;
      return sr >= 1.6 ? 2 : (sr >= 0.5 || dr >= 0.8) ? 1 : 0;
    });
    // ±2 小节中值平滑 → 合并成段落（不足 2 小节的并入后一段）
    var sm = barLv.map(function (v, i) {
      var w = [];
      for (var k = -2; k <= 2; k++) { var j = i + k; if (j >= 0 && j < barLv.length) w.push(barLv[j]); }
      w.sort(function (a, b) { return a - b; });
      return w[w.length >> 1];
    });
    var sections = [];
    for (var si2 = 0; si2 < bars.length; si2++) {
      var lastS = sections[sections.length - 1];
      if (lastS && (lastS.level === sm[si2] || lastS.n < 2)) { lastS.n++; lastS.t1 = bars[si2].t1; lastS.level = sm[si2]; }
      else sections.push({ t0: bars[si2].t0, t1: bars[si2].t1, level: sm[si2], n: 1 });
    }
    function levelAt(t) {
      var lo = 0, hi = sections.length - 1;
      if (hi < 0) return 1;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (sections[mid].t1 <= t) lo = mid + 1; else hi = mid; }
      return sections[lo].level;
    }
    function patAt(t) { return PATS[levelAt(t)]; }

    /* ---- 人声轨排轨 ---- */
    // pickPeaks 已保证相邻音节 ≥0.11s（≈9 音节/秒以内）
    // v3.15 四轨均衡：左右两侧按全局计数持平（v3.14）；同侧内改为按两条轨各自的实际音符数选轨
    //（v3.14 的 vSub ? 1 : 0 是锁存不是交替，导致人声锁死一条轨、伴奏锁死另一条，四轨 42/7/42/7）
    // 安静段保留「强音节外侧轨、弱音节内侧轨」；停顿 ≥0.6s 且两轨计数接近时回内侧轨
    var sideCnt = [0, 0], laneCnt = [0, 0, 0, 0];
    var vLane = 0, vLast = -9;
    for (var vi = 0; vi < syl.length; vi++) {
      var p = syl[vi];
      if (p.t < vLast + (easy ? 0.20 : 0.09)) continue;
      var ts = snap(p.t);   // 先吸附再排轨：间隔、长条避让都按谱面上的最终时间算
      var next = null;
      for (var vj = vi + 1; vj < syl.length; vj++) { if (syl[vj].t >= p.t + 0.12) { next = syl[vj]; break; } }
      var cap = next ? next.t - p.t - 0.08 : 3.0;
      var holdDur = 0;
      if (cap >= 0.40) {
        var sl = sustainLen(an.vocalE, ft, p.raw - 0.02, 0.45, Math.min(4.0, cap));
        if (sl >= 0.40) holdDur = Math.min(sl, cap);
      }
      var pat = patAt(ts), strong = nearBeat(ts) || p.s >= sStrong;
      // 选侧：去当前音符较少的一侧（持平）
      var side = sideCnt[0] <= sideCnt[1] ? 0 : 1;
      // 同侧内选轨：默认去音符较少的那条轨；安静段强音节归外侧轨、弱音节归内侧轨；
      // 停顿 ≥0.6s 且同侧两轨计数接近时回内侧轨
      var sub;
      if (pat.vocal === 'anchor') {
        sub = strong ? side : (1 - side);
      } else if (ts - vLast > 0.60 && Math.abs(laneCnt[side * 2] - laneCnt[side * 2 + 1]) <= 2) {
        sub = 1 - side;
      } else {
        sub = laneCnt[side * 2] <= laneCnt[side * 2 + 1] ? 0 : 1;
      }
      var pref = side * 2 + sub;
      var lane = busy[pref] <= ts ? pref : (busy[pref ^ 1] <= ts ? (pref ^ 1) : -1);
      if (lane < 0) {
        // 同侧两条轨都被长条占着 → 跨侧兜底（另一侧去音符较少的那条），避免人声被长条挤没
        var ob = (1 - side) * 2;
        var alt = ob + (laneCnt[ob] <= laneCnt[ob + 1] ? 0 : 1);
        lane = busy[alt] <= ts ? alt : (busy[alt ^ 1] <= ts ? (alt ^ 1) : -1);
      }
      if (lane < 0) continue;
      if (holdDur >= 0.40) {
        notes.push({ t: ts, lane: lane, x: LANES_X[lane], type: 'hold', dur: Math.round(holdDur * 1000) / 1000, src: 'vocal', p: 4 });
        busy[lane] = ts + holdDur + rel;
      } else {
        notes.push({ t: ts, lane: lane, x: LANES_X[lane], type: 'click', src: 'vocal', p: strong ? 3 : 2 });
        busy[lane] = ts + pat.gap;
      }
      sideCnt[lane >> 1]++;
      laneCnt[lane]++;
      vLane = lane; vLast = ts;
      // 长条覆盖到的音节跳过
      if (holdDur >= 0.40) { while (vi + 1 < syl.length && syl[vi + 1].t < p.t + holdDur + 0.05) vi++; }
    }

    /* ---- 伴奏轨占轨查询：notes 尚未排序，但人声/伴奏各自按时间序入列，
       同一轨内时间升序 → 倒序扫描，遇到早于窗口的即可判定空闲。
       不能用 busy[] 静态数组：人声循环结束后残留曲末长条到期时间，伴奏循环会全程误判被占 ---- */
    function laneFree(lane, t, dur) {
      for (var fi = notes.length - 1; fi >= 0; fi--) {
        var fn = notes[fi];
        if (fn.lane !== lane) continue;
        var fEnd = fn.t + (fn.type === 'hold' ? fn.dur : 0.25);
        if (fEnd <= t) return true;
        if (fn.t >= t + dur + rel) continue;
        return false;
      }
      return true;
    }

    /* ---- 伴奏轨：延音（不看有没有鼓，只要乐器能量在持续就出长条；到乐器下一次重新发声为止，≥0.5s 才算）
     *   + 每小节伴奏块预算（长条一定保留，单块按强弱留前 K 个）---- */
    var bg = acc2.map(function (a) {
      var holdDur2 = 0, s2 = sustainLen(an.bgmE, ft, a.raw - 0.02, 0.40, 4.0);
      if (s2 >= 0.50) {
        var endH = Math.min(a.t + s2, nextInstOnset(a.t + 0.40) - 0.08);
        if (endH - a.t >= 0.50) holdDur2 = endH - a.t;
      }
      return { a: a, t: snap(a.t), dur: holdDur2, strong: a.k === 'perc' && a.s >= percTop, drop: false };
    });
    var barK = {}, bgClicks = bg.filter(function (q) { return !q.dur; }).sort(function (x, y) { return x.a.s - y.a.s; });
    for (var qi = 0; qi < bgClicks.length; qi++) {
      var q2 = bgClicks[qi], kb = (beatIdx(q2.t) - down) >> 2, K = patAt(q2.t).bgmBar[di];
      barK[kb] = (barK[kb] || 0) + 1;
      if (barK[kb] > K) q2.drop = true;
    }
    var bLane = 2, bLast = -9;
    for (var bi3 = 0; bi3 < bg.length; bi3++) {
      var q3 = bg[bi3], a = q3.a, t2 = q3.t;
      if (q3.drop) continue;
      var pat2 = patAt(t2);
      // 最强重音双押（普通难度不出；放到当前人少的一侧，该侧两条轨都没被长条占着才出，否则当单块）
      var ds = sideCnt[0] <= sideCnt[1] ? 0 : 1;
      if (q3.strong && !q3.dur && !easy && laneFree(ds * 2, t2, 0) && laneFree(ds * 2 + 1, t2, 0)) {
        notes.push({ t: t2, lane: ds * 2, x: LANES_X[ds * 2], type: 'click', src: 'bgm', a: 1, p: 1.5 });
        notes.push({ t: t2, lane: ds * 2 + 1, x: LANES_X[ds * 2 + 1], type: 'click', src: 'bgm', a: 1, p: 1.5 });
        busy[ds * 2] = busy[ds * 2 + 1] = t2 + pat2.gap;
        sideCnt[ds] += 2;
        laneCnt[ds * 2]++; laneCnt[ds * 2 + 1]++;
        bLast = t2;
        continue;
      }
      // 选侧：去当前较少的一侧（持平）；同侧内选轨同样按各轨实际音符数（四轨均衡）；
      // 停顿 ≥0.6s 或安静段：计数接近时回内侧轨，否则仍去较少的那条
      var side2 = sideCnt[1] <= sideCnt[0] ? 1 : 0;
      var sub2;
      if ((t2 - bLast > 0.60 || pat2.vocal === 'anchor') && Math.abs(laneCnt[side2 * 2] - laneCnt[side2 * 2 + 1]) <= 2) {
        sub2 = 1 - side2;
      } else {
        sub2 = laneCnt[side2 * 2] <= laneCnt[side2 * 2 + 1] ? 0 : 1;
      }
      var pref2 = side2 * 2 + sub2;
      // 同侧两条轨都被占 → 跨侧兜底：人声已均匀铺满四轨，伴奏按「较少轨优先」在四轨里找空闲
      var qDur = q3.dur >= 0.50 ? q3.dur : 0;
      var lane2 = laneFree(pref2, t2, qDur) ? pref2 : (laneFree(pref2 ^ 1, t2, qDur) ? (pref2 ^ 1) : -1);
      if (lane2 < 0) {
        var ob2 = (1 - side2) * 2;
        var alt2 = ob2 + (laneCnt[ob2] <= laneCnt[ob2 + 1] ? 0 : 1);
        lane2 = laneFree(alt2, t2, qDur) ? alt2 : (laneFree(alt2 ^ 1, t2, qDur) ? (alt2 ^ 1) : -1);
      }
      if (lane2 < 0) continue;
      if (q3.dur >= 0.50) {
        notes.push({ t: t2, lane: lane2, x: LANES_X[lane2], type: 'hold', dur: Math.round(q3.dur * 1000) / 1000, src: 'bgm', p: 4 });
      } else {
        notes.push({ t: t2, lane: lane2, x: LANES_X[lane2], type: 'click', src: 'bgm', a: 1, p: q3.strong ? 1.5 : 1 });
      }
      sideCnt[lane2 >> 1]++;
      laneCnt[lane2]++;
      bLane = lane2; bLast = t2;
    }

    notes.sort(function (x, y) { return x.t - y.t || x.lane - y.lane; });
    /* ---- 每秒音符上限：滑动 1 秒窗口，超过本段上限时丢掉窗口里优先级最低的（长条 4 > 强音节 3 > 音节 2 > 强重音 1.5 > 伴奏块 1）---- */
    var capped = 0;
    for (var ci = 0; ci < notes.length; ci++) {
      var cn = notes[ci];
      if (cn.cut) continue;
      var patC = patAt(cn.t), capN = patC.nps[di], w = 0, wh = 0;
      for (var cj = ci; cj >= 0 && notes[cj].t >= cn.t - 1.0; cj--) if (!notes[cj].cut) { w++; if (notes[cj].t >= cn.t - 0.5) wh++; }
      if (w <= capN && wh <= patC.hps[di]) continue;
      var low = -1, lowP = cn.p;
      for (var ck = ci; ck >= 0 && notes[ck].t >= cn.t - 1.0; ck--) if (!notes[ck].cut && notes[ck].p < lowP) { lowP = notes[ck].p; low = ck; }
      notes[low >= 0 ? low : ci].cut = true; capped++;
    }
    // 护栏：吸附到格点后同轨撞在一起 → 去掉后一个；长条还没结束同轨又来音符 → 去掉（现在不应出现）
    // 手指数：正在进行的长条 + 0.10s 内已出的单块 ≥ 上限时，单块不出（长条永远保留）
    var out = [], lastAt = {}, lastEnd = [-9, -9, -9, -9], liveHolds = [], fingerCut = 0;
    for (var ni = 0; ni < notes.length; ni++) {
      var n2 = notes[ni];
      if (n2.cut) continue;
      var key = n2.lane;
      if (n2.t < lastEnd[key]) continue;
      if (lastAt[key] !== undefined && n2.t - lastAt[key].t < 0.10 && lastAt[key].type !== 'hold') continue;
      for (var hl = liveHolds.length - 1; hl >= 0; hl--) if (liveHolds[hl] <= n2.t) liveHolds.splice(hl, 1);
      if (n2.type === 'hold') {
        // 手指已经全部按着长条：再来的伴奏长条出不了（人声长条优先保留）
        if (liveHolds.length >= maxTouch && n2.src === 'bgm') { fingerCut++; continue; }
        liveHolds.push(n2.t + n2.dur);
      } else {
        var touch = liveHolds.length;
        for (var ti2 = out.length - 1; ti2 >= 0 && out[ti2].t >= n2.t - 0.10; ti2--) if (out[ti2].type !== 'hold') touch++;
        if (touch >= maxTouch) { fingerCut++; continue; }
      }
      lastAt[key] = n2; lastEnd[key] = n2.t + (n2.dur || 0) + 0.001;
      var o = { t: n2.t, x: n2.x, lane: n2.lane, type: n2.type, src: n2.src };
      if (n2.dur) o.dur = n2.dur;
      if (n2.a) o.a = 1;
      out.push(o);
    }
    var peakNps = 0;
    for (var pk = 0, pkj = 0; pk < out.length; pk++) { while (out[pk].t - out[pkj].t > 1.0) pkj++; if (pk - pkj + 1 > peakNps) peakNps = pk - pkj + 1; }
    var nV = 0, nB = 0, nH = 0, nHv = 0, nHb = 0, nD = 0;
    for (var oi = 0; oi < out.length; oi++) {
      var o3 = out[oi];
      if (o3.src === 'vocal') nV++; else nB++;
      if (o3.type === 'hold') { nH++; if (o3.src === 'vocal') nHv++; else nHb++; }
    }
    var byT = {};
    for (var oj = 0; oj < out.length; oj++) byT[out[oj].t] = (byT[out[oj].t] || 0) + 1;
    for (var k2 in byT) if (byT[k2] > 1) nD++;
    var intervals = [];
    for (var b2 = 1; b2 < beats.length; b2++) intervals.push(beats[b2] - beats[b2 - 1]);
    var meanBeat = intervals.length ? intervals.reduce(function (x, y) { return x + y; }, 0) / intervals.length : period;
    return {
      version: 3.15,
      lanes: 4,
      bpm: bpm,
      bpmRaw: bpm0,
      bpmCorrected: bpm !== bpm0,
      gridScore: Math.round(grid.gridScore * 1000) / 1000,
      tempoMap: grid.tempoMap,
      beat: Math.round(meanBeat * 1000) / 1000,
      firstBeat: Math.round((beats[down] || beats[0] || 0) * 1000) / 1000,
      beats: beats.map(function (x) { return Math.round(x * 1000) / 1000; }),
      down: down,
      duration: duration,
      difficulty: diffKey,
      notes: out,
      // 节奏型分段：{ t0, t1, level 0 安静 / 1 普通 / 2 密集, name, n 小节数 }
      sections: sections.map(function (s3) { return { t0: Math.round(s3.t0 * 1000) / 1000, t1: Math.round(s3.t1 * 1000) / 1000, level: s3.level, name: PATS[s3.level].name, n: s3.n }; }),
      stats: {
        total: out.length, real: out.length, tap: out.length - nH, click: out.length - nH, drag: 0, flick: 0, hold: nH, holdVocal: nHv, holdBgm: nHb,
        vocal: nV, bgm: nB, accent: out.filter(function (n4) { return n4.a; }).length, lyric: 0, chord: nD,
        nps: Math.round((out.length / Math.max(1, duration)) * 100) / 100,
        peakNps: peakNps, capped: capped, fingerCut: fingerCut, maxTouch: maxTouch,
        bars: [0, 1, 2].map(function (lv) { return sections.filter(function (s4) { return s4.level === lv; }).reduce(function (x, s5) { return x + s5.n; }, 0); }),
      },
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
    VERSION: 3.15,
    TARGET_SR: TARGET_SR,
    ONSET_LAT: ONSET_LAT,
    toMono: toMono,
    resample: resample,
    onsetEnvelope: onsetEnvelope,
    estimateTempo: estimateTempo,
    correctBpm: correctBpm,
    buildGrid: buildGrid,
    gridStrength: gridStrength,
    tatumPeriod: tatumPeriod,
    trackBeats: trackBeats,
    pickPeaks: pickPeaks,
    buildChart: buildChart,
    DIFFS: DIFFS,
    waveform: waveform,
    /** 两段式：prepare 做重采样 + 频谱 + HPSS（慢，只需一次），build 只生成谱面（快）。
     *  调拍面板改 BPM / 相位时反复调 build，不重复做频谱分析。 */
    prepare: function (mono, sr, stemsIn, onProgress) {
      var progress = typeof onProgress === 'function' ? onProgress : function () {};
      progress(0.10, '重采样');
      var m = resample(mono, sr, TARGET_SR);
      var stems = null;
      if (stemsIn && stemsIn.drums && stemsIn.vocals) {
        var ssr = stemsIn.sr || TARGET_SR;
        stems = {
          drums: ssr === TARGET_SR ? stemsIn.drums : resample(stemsIn.drums, ssr, TARGET_SR),
          vocals: ssr === TARGET_SR ? stemsIn.vocals : resample(stemsIn.vocals, ssr, TARGET_SR),
        };
      }
      progress(0.20, stems ? '分轨频谱分析' : '鼓 / 人声分离');
      var an = onsetEnvelope(m, TARGET_SR, stems);
      progress(0.62, '频谱分析完成');
      var wave = Array.prototype.slice.call(waveform(mono, 160)).map(function (v) { return Math.round(v * 1000) / 1000; });
      return { an: an, duration: mono.length / sr, wave: wave };
    },
    /** prep = prepare() 的返回值；opts.tempo = { bpm, phaseMs, half } 为手动调拍 */
    build: function (prep, diffKey, onProgress, opts) {
      var progress = typeof onProgress === 'function' ? onProgress : function () {};
      var o = opts || {};
      progress(0.74, '估计速度与生成谱面');
      var chart = buildChart(prep.an, prep.duration, diffKey, o.lyrics, o);
      if (prep.an.stems && !prep.an.stems.hpss) { chart.refined = true; chart.stems = prep.an.stems; }
      chart.wave = prep.wave;
      progress(1, '完成');
      return chart;
    },
    /** 完整流程：Float32Array mono @ sr → 谱面；opts.lyrics = [{t, text}]；
     *  opts.stems = { sr, drums: Float32Array, vocals: Float32Array }（AI 分轨，可选） */
    analyze: function (mono, sr, diffKey, onProgress, opts) {
      var o = opts || {};
      var progress = typeof onProgress === 'function' ? onProgress : function () {};
      var prep = API.prepare(mono, sr, o.stems, progress);
      progress(0.62, '估计速度与节拍跟踪');
      return API.build(prep, diffKey, progress, o);
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.PulseAnalysis = API;
})(typeof self !== 'undefined' ? self : this);
