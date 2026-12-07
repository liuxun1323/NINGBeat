/* =====================================================================
   N.I.N.G. BEAT · 手机横屏端 · 背景粒子星云（纯渲染模块）
   移植自桌面端 public/game/js/bgfx.js（Mineradio 式流动光尘），
   已剥离：设置面板 / 音频分析对象 / Electron 桥依赖，仅保留纯 Canvas 渲染。

   UMD：window.Particles.mount(canvas, opts)
   返回 { destroy(), setCount(n), stats(), resize() }
   ===================================================================== */
(function (root, factory) {
  'use strict';
  if (typeof define === 'function' && define.amd) define([], factory);
  else if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.Particles = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DPR_CAP = 2;          // devicePixelRatio 上限，4K 机型按 2 算
  var DEFAULT_COUNT = 1200; // 初始粒子数
  var MIN_COUNT = 300;      // 自适应下限
  var ADAPT_DOWN = 0.8;     // 帧率不达标时按 0.8 递减
  var ADAPT_UP = 1.1;       // 恢复后按 1.1 缓慢回升（可选）
  var ADAPT_MIN_FPS = 50;   // 低于 50fps 触发降密度
  var ADAPT_RECOVER_FPS = 57; // 高于此值缓慢回升
  var ADAPT_INTERVAL = 2000;  // 自适应检查间隔（ms）
  var WARMUP_MS = 3000;       // 启动暖机期，期间不自适应

  /* hex 主题色 → {acc, acc2} 三色组（移植自桌面端 setAccent） */
  function parseAccent(hex) {
    var h = (hex || '#00F5D4').replace('#', '');
    var n = parseInt(h.length === 3 ? h.split('').map(function (x) { return x + x; }).join('') : h, 16);
    if (!n) return { acc: '0,245,212', acc2: '60,123,255' };
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    var acc = r + ',' + g + ',' + b;
    var max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255;
    var hue = 0, sat = 0, l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r / 255) hue = ((g - b) / 255) / d + (g < b ? 6 : 0);
      else if (max === g / 255) hue = ((b - r) / 255) / d + 2;
      else hue = ((r - g) / 255) / d + 4;
      hue *= 60;
    }
    var h2 = (hue + 150) % 360;
    var s2 = Math.min(1, sat + 0.15), l2 = Math.max(0.45, Math.min(0.7, l + 0.1));
    function f(n2, s, l3) {
      var k = (n2 + h2 / 30) % 12;
      var a2 = s * Math.min(l3, 1 - l3);
      return Math.round(255 * (l3 - a2 * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    }
    var acc2 = f(0, s2, l2) + ',' + f(8, s2, l2) + ',' + f(4, s2, l2);
    return { acc: acc, acc2: acc2 };
  }

  function mount(canvas, opts) {
    opts = opts || {};
    var ctx = canvas.getContext('2d');

    var dpr = Math.min(DPR_CAP, window.devicePixelRatio || 1);
    var W = 0, H = 0;
    var count = Math.max(MIN_COUNT, Math.round(opts.count || DEFAULT_COUNT));
    var initialCount = count;
    var speed = Math.max(0.3, Math.min(2.5, opts.speed || 1));
    var colors = parseAccent(opts.accent);

    var parts = [];
    var glow = [];

    var raf = 0;
    var running = false;
    var destroyed = false;
    var lastTs = 0;
    var t = 0;

    /* ---- 性能采样（1s 滑动窗口） ---- */
    var samples = []; // { ts, ms }
    var avgFrameMs = 0;
    var fps = 0;

    /* ---- 自适应 ---- */
    var lastAdaptAt = 0;

    function resize() {
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.width = W + 'px';
      canvas.style.height = H + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function build() {
      parts = [];
      for (var i = 0; i < count; i++) {
        var arm = i % 3;
        var r = Math.pow(Math.random(), 0.62);
        var a = r * 3.4 + arm * 2.09 + (Math.random() - 0.5) * 0.75;
        var hue = Math.random();
        parts.push({
          r: r,
          a: a,
          speed: 0.012 + Math.random() * 0.03,
          size: 0.5 + Math.random() * 1.7,
          alpha: 0.12 + Math.random() * 0.62,
          tw: Math.random() * Math.PI * 2,
          cat: hue > 0.72 ? 0 : (hue > 0.42 ? 1 : 2), // 0 白 / 1 副色 / 2 主色
          drift: (Math.random() - 0.5) * 0.5
        });
      }
      glow = [];
      for (var g = 0; g < 16; g++) {
        glow.push({
          r: 0.25 + Math.random() * 0.9,
          a: Math.random() * 6.28,
          s: 0.004 + Math.random() * 0.01,
          sz: 30 + Math.random() * 70,
          al: 0.05 + Math.random() * 0.09
        });
      }
    }

    function applyCount(n) {
      count = Math.max(MIN_COUNT, Math.min(initialCount, Math.round(n)));
      build();
    }

    function sampleFrame(ts, ms) {
      var now = ts || performance.now();
      samples.push({ ts: now, ms: ms });
      while (samples.length > 2 && samples[0].ts < now - 1000) samples.shift();
      if (samples.length >= 2) {
        var span = samples[samples.length - 1].ts - samples[0].ts;
        fps = span > 0 ? (samples.length - 1) * 1000 / span : fps;
        var sum = 0;
        for (var i = 0; i < samples.length; i++) sum += samples[i].ms;
        avgFrameMs = sum / samples.length;
      }
    }

    function adapt(now) {
      if (now - lastAdaptAt < ADAPT_INTERVAL) return;
      if (now - (mountedAt) < WARMUP_MS) { lastAdaptAt = now; return; }
      lastAdaptAt = now;
      if (fps < ADAPT_MIN_FPS && count > MIN_COUNT) {
        applyCount(count * ADAPT_DOWN);
      } else if (fps > ADAPT_RECOVER_FPS && count < initialCount) {
        applyCount(count * ADAPT_UP);
      }
    }

    function draw() {
      var c = ctx, Wd = W, Hd = H;
      c.clearRect(0, 0, Wd, Hd);

      // 缓慢漂移的中心（无鼠标依赖，纯时间驱动）
      var cx = Wd * (0.5 + Math.sin(t * 0.12) * 0.03);
      var cy = Hd * (0.52 + Math.cos(t * 0.09) * 0.03);
      var scale = Math.max(Wd, Hd) * 0.62;

      c.globalCompositeOperation = 'lighter';

      // 大颗光斑
      var i, g, x, y, grd;
      for (i = 0; i < glow.length; i++) {
        g = glow[i];
        g.a += g.s;
        x = cx + Math.cos(g.a) * g.r * scale * 1.1;
        y = cy + Math.sin(g.a * 1.3) * g.r * scale * 0.62;
        grd = c.createRadialGradient(x, y, 0, x, y, g.sz);
        grd.addColorStop(0, 'rgba(' + colors.acc + ',' + (g.al).toFixed(3) + ')');
        grd.addColorStop(0.45, 'rgba(' + colors.acc2 + ',' + (g.al * 0.5).toFixed(3) + ')');
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = grd;
        c.beginPath(); c.arc(x, y, g.sz, 0, 6.2832); c.fill();
      }

      // 粒子（三类配色，fillStyle 缓存，alpha 走 globalAlpha）
      var fills = [
        'rgba(255,255,255,1)',
        'rgba(' + colors.acc2 + ',1)',
        'rgba(' + colors.acc + ',1)'
      ];
      var lastCat = -1;
      for (i = 0; i < parts.length; i++) {
        var p = parts[i];
        p.a += p.speed * 0.5 * 0.016 * speed;
        var rr = p.r * scale;
        var ang = p.a + p.drift * 0.2;
        x = cx + Math.cos(ang) * rr * 1.5;
        y = cy + Math.sin(ang * 0.92 + p.r * 1.4) * rr * 0.48;
        if (x < -40 || x > Wd + 40 || y < -40 || y > Hd + 40) continue;
        var tw = 0.55 + 0.45 * Math.sin(t * 1.6 + p.tw);
        var a = p.alpha * tw;
        var sz = p.size;
        if (p.cat !== lastCat) { c.fillStyle = fills[p.cat]; lastCat = p.cat; }
        c.globalAlpha = a;
        c.beginPath();
        c.arc(x, y, sz, 0, 6.2832);
        c.fill();
      }
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
    }

    function loop(ts) {
      if (!running || destroyed) return;
      var frameStart = performance.now();
      var dt = Math.min(0.05, (ts - (lastTs || ts)) / 1000);
      lastTs = ts;
      t += dt;
      draw();
      var ms = performance.now() - frameStart;
      sampleFrame(ts, ms);
      adapt(ts);
      raf = requestAnimationFrame(loop);
    }

    function start() {
      if (running || destroyed) return;
      running = true;
      lastTs = 0;
      raf = requestAnimationFrame(loop);
    }

    function stop() {
      running = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    }

    function onVisibility() {
      if (document.visibilityState === 'hidden') stop();
      else start();
    }

    function onResize() { resize(); }

    var mountedAt = performance.now();
    resize();
    build();
    start();

    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);

    return {
      destroy: function () {
        destroyed = true;
        stop();
        window.removeEventListener('resize', onResize);
        document.removeEventListener('visibilitychange', onVisibility);
        parts = []; glow = []; samples = [];
        ctx.clearRect(0, 0, W, H);
      },
      setCount: function (n) { applyCount(n); },
      resize: function () { resize(); },
      stats: function () {
        return {
          fps: Math.round(fps * 10) / 10,
          avgFrameMs: Math.round(avgFrameMs * 100) / 100,
          count: count,
          dpr: dpr
        };
      }
    };
  }

  return { mount: mount };
});
