/*
 * NING Beat 手机端 JS 桥（C 线 · JS 部分）
 *
 * 本文件由电脑端页面在 app.js 之前加载。桌面端（Electron）环境下由 preload 提供
 * window.pulse；手机 WebView 里没有 Electron，而是由 Java 通过 addJavascriptInterface
 * 注入 window.NbNative。本脚本仅在 window.NbNative 存在时才会定义 window.pulse
 * 以及相关全局钩子；桌面环境下直接返回，不产生任何全局副作用。
 *
 * 签名对齐：desktop-game/game-preload.js
 * 持久化：NbNative.getPrefs() / NbNative.setPrefs(json)（整份 JSON 字符串），
 *         内存中按 key 维护；chart 缓存按 key 存 JSON 字符串。
 */
(function () {
  'use strict';

  if (typeof window === 'undefined' || !window.NbNative) return;
  var NbNative = window.NbNative;

  /* 手机环境标记：越早加到 <html> 上越好，供 app.css 作用域内做小屏 / 桌面项隐藏。
     脚本在 body 之前加载时 documentElement 已存在；测试沙箱无 document 时静默跳过。 */
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.classList.add('nb-android');
  }

  /* ---------------- 持久化（SharedPreferences 整份 JSON） ---------------- */

  function readPrefs() {
    var raw = null;
    try { raw = NbNative.getPrefs(); } catch (e) { raw = null; }
    var parsed = null;
    if (typeof raw === 'string' && raw) {
      try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
    } else if (raw && typeof raw === 'object') {
      parsed = raw;
    }
    if (!parsed || typeof parsed !== 'object') parsed = {};
    if (!parsed.settings || typeof parsed.settings !== 'object') parsed.settings = {};
    if (!parsed.library || typeof parsed.library !== 'object' || !Array.isArray(parsed.library.tracks)) {
      parsed.library = { tracks: [] };
    }
    if (!parsed.charts || typeof parsed.charts !== 'object') parsed.charts = {};
    return parsed;
  }

  var prefs = readPrefs();

  function persist() {
    try { NbNative.setPrefs(JSON.stringify(prefs)); } catch (e) { /* 原生持久化失败时静默 */ }
  }

  /* ---------------- 事件订阅（对应 preload 的 ipcRenderer.on） ---------------- */

  var phiraEndedCbs = [];
  var loginEventCbs = [];
  var remoteJobCbs = [];
  var lanPairedCbs = [];

  function subscribe(list, cb) {
    if (typeof cb !== 'function') return function () {};
    list.push(cb);
    return function () {
      var i = list.indexOf(cb);
      if (i >= 0) list.splice(i, 1);
    };
  }

  /* ---------------- 远程写谱任务（走电脑端 HTTP 接口） ---------------- */

  var JOB_POLL_MS = 800;
  var JOB_TIMEOUT_MS = 10 * 60 * 1000;

  async function postJson(url, body) {
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function pollJob(jobId, onStage) {
    return new Promise(function (resolve, reject) {
      var started = Date.now();
      async function tick() {
        var job = null;
        try {
          var res = await fetch('/api/remote/job/' + encodeURIComponent(jobId));
          if (!res.ok) throw new Error('HTTP ' + res.status);
          job = await res.json();
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
          return;
        }
        var st = job && job.status;
        if (typeof onStage === 'function') {
          var label = job.step || (job.progress != null ? ('进度 ' + Math.round(job.progress) + '%') : '');
          if (label) onStage(label);
        }
        if (st === 'done') { resolve(job.result || {}); return; }
        if (st === 'error') {
          reject(new Error((job && (job.error || (job.result && job.result.error))) || 'remote chart failed'));
          return;
        }
        if (Date.now() - started > JOB_TIMEOUT_MS) {
          reject(new Error('remote chart timeout'));
          return;
        }
        setTimeout(tick, JOB_POLL_MS);
      }
      tick();
    });
  }

  /* 兼容 result.chart 为对象或 JSON 字符串，补齐顶层 bpm/notes 回退字段 */
  function normalizeRemoteChart(result) {
    var chart = result && result.chart;
    if (typeof chart === 'string') {
      try { chart = JSON.parse(chart); } catch (e) { chart = null; }
    }
    if (!chart || typeof chart !== 'object') chart = {};
    if (!Array.isArray(chart.notes)) chart.notes = Array.isArray(result.notes) ? result.notes : [];
    if (chart.bpm == null) chart.bpm = result.bpm;
    if (chart.duration == null) chart.duration = result.duration;
    if (result.pezId) chart.__nbPezId = result.pezId;
    return chart;
  }

  /* ---------------- Phira 启动（手机原生内核） ---------------- */

  async function launchPhira(payload) {
    payload = payload || {};
    var chart = payload.chart || {};
    var pezId = chart.__nbPezId;
    var notes = Array.isArray(chart.notes) ? chart.notes.length : 0;

    if (!pezId) {
      var submitted = await postJson('/api/remote/chart', {
        track: payload.track,
        diff: payload.diff,
        export: true,
      });
      var jobId = submitted && submitted.jobId;
      if (!jobId) return { ok: false, error: '远程谱面任务创建失败' };
      var result = await pollJob(jobId, null);
      pezId = result.pezId;
      if (result.notes != null) notes = result.notes;
      if (!pezId) return { ok: false, error: '远程谱面导出失败：缺少 pezId' };
    }

    var lyrics = Array.isArray(payload.lyrics) ? payload.lyrics : [];
    var title = payload.name || (payload.track && payload.track.name) || 'NING Beat';
    try {
      NbNative.launch('/api/remote/pez/' + pezId, !!payload.autoplay, JSON.stringify(lyrics), String(title));
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
    return { ok: true, notes: notes };
  }

  /* ---------------- window.pulse（签名对齐 game-preload.js） ---------------- */

  window.pulse = {
    appInfo: function () {
      var info = null;
      try { info = NbNative.getInfo(); } catch (e) { info = null; }
      return Promise.resolve({ ok: true, data: info || { mobile: true } });
    },

    win: {
      minimize: function () {},
      toggleMax: function () {},
      close: function () {},
      isMax: function () { return false; },
      setFullscreen: function () { return Promise.resolve({ ok: true, data: false }); },
      isFullscreen: function () { return Promise.resolve({ ok: true, data: false }); },
      setSize: function () { return Promise.resolve({ ok: true, data: false }); },
      setTitle: function () { return Promise.resolve({ ok: true, data: true }); },
    },

    settings: {
      get: function () { return Promise.resolve({ ok: true, data: prefs.settings }); },
      set: function (s) {
        prefs.settings = (s && typeof s === 'object') ? s : {};
        persist();
        return Promise.resolve({ ok: true, data: true });
      },
      update: function (s) {
        if (s && typeof s === 'object') Object.assign(prefs.settings, s);
        persist();
        return Promise.resolve({ ok: true, data: true });
      },
    },

    library: {
      get: function () { return Promise.resolve({ ok: true, data: prefs.library }); },
      set: function (l) {
        prefs.library = (l && typeof l === 'object') ? l : { tracks: [] };
        persist();
        return Promise.resolve({ ok: true, data: true });
      },
    },

    dialog: {
      pickAudio: function () { return Promise.resolve({ ok: true, data: [] }); },
      pickFolder: function () { return Promise.resolve({ ok: true, data: '' }); },
      pickBg: function () { return Promise.resolve({ ok: true, data: null }); },
    },

    bgFileExists: function () { return Promise.resolve({ ok: true, data: false }); },

    login: {
      qqWindow: function () { return Promise.resolve({ ok: false, error: '手机端不支持登录窗口' }); },
      qqClose: function () { return Promise.resolve({ ok: true, data: true }); },
      qqInfo: function () { return Promise.resolve({ ok: true, data: null }); },
      qqClear: function () { return Promise.resolve({ ok: true, data: true }); },
      onEvent: function (cb) { return subscribe(loginEventCbs, cb); },
    },

    local: {
      scan: function () { return Promise.resolve({ ok: true, data: [] }); },
      readFile: function () { return Promise.resolve({ ok: false, error: '手机端不支持本地文件读取' }); },
      readText: function () { return Promise.resolve({ ok: false, error: '手机端不支持本地文本读取' }); },
      exists: function () { return Promise.resolve({ ok: true, data: false }); },
    },

    chart: {
      get: function (key) {
        try {
          var raw = prefs.charts[String(key)];
          if (raw == null) return Promise.resolve({ ok: true, data: null });
          var chart = typeof raw === 'string' ? JSON.parse(raw) : raw;
          return Promise.resolve({ ok: true, data: chart || null });
        } catch (e) {
          return Promise.resolve({ ok: true, data: null });
        }
      },
      set: function (key, chart) {
        try {
          prefs.charts[String(key)] = JSON.stringify(chart == null ? null : chart);
          persist();
          return Promise.resolve({ ok: true, data: true });
        } catch (e) {
          return Promise.resolve({ ok: false, error: (e && e.message) || String(e) });
        }
      },
      clear: function () {
        prefs.charts = {};
        persist();
        return Promise.resolve({ ok: true, data: true });
      },
      importFile: function () {
        return Promise.resolve({ ok: false, error: '手机端不支持导入谱面文件' });
      },
    },

    phira: {
      search: function () { return Promise.resolve({ ok: true, data: [] }); },
      import: function () { return Promise.resolve({ ok: false, error: '手机端不支持下载谱面库' }); },
      launch: launchPhira,
      stop: function () { return Promise.resolve({ ok: true, data: true }); },
      info: function () { return Promise.resolve(null); },
      writeWav: function () { return Promise.resolve({ ok: false, error: '手机端音频由电脑端打包' }); },
      // 远程写谱在电脑端完成导出；手机端不本地生成 pez
      exportPez: function () { return Promise.resolve({ ok: false, error: '手机端不导出 pez' }); },
      onEnded: function (cb) { return subscribe(phiraEndedCbs, cb); },
    },

    openExternal: function (url) {
      try { NbNative.openExternal(url); } catch (e) { /* 忽略原生调用异常 */ }
      return Promise.resolve({ ok: true });
    },

    /* 远程写谱任务：手机端不会收到电脑端派发的远程任务，回调登记留空实现 */
    remote: {
      onJob: function (cb) { return subscribe(remoteJobCbs, cb); },
      progress: function () {},
      done: function () {},
    },

    /* 局域网联机设置：手机作为被控端，不直接开关电脑端联机 */
    lan: {
      info: function () {
        return Promise.resolve({
          ok: true,
          data: { enabled: false, port: 0, pairCode: '', ips: [], devices: [] },
        });
      },
      apply: function () { return Promise.resolve({ ok: false, error: '手机端请在电脑端设置' }); },
      regenerate: function () { return Promise.resolve({ ok: false, error: '手机端请在电脑端设置' }); },
      onPaired: function (cb) { return subscribe(lanPairedCbs, cb); },
    },
  };

  /* ---------------- 远程谱面获取（供 app.js 在手机环境调用） ---------------- */

  window.__nbRemoteChart = async function (track, diff, onStage) {
    var submitted = await postJson('/api/remote/chart', {
      track: track,
      diff: diff,
      export: true,
    });
    var jobId = submitted && submitted.jobId;
    if (!jobId) throw new Error('远程谱面任务创建失败');
    var result = await pollJob(jobId, typeof onStage === 'function' ? onStage : null);
    var chart = normalizeRemoteChart(result);
    window.__nbRemoteLyrics = Array.isArray(result.lyrics) ? result.lyrics : [];
    return chart;
  };

  /* ---------------- Phira 对局结束回调（Java 在 UI 线程注入） ---------------- */

  window.__nbPhiraEnded = function (msg) {
    var m = msg;
    if (typeof m === 'string') {
      try { m = JSON.parse(m); } catch (e) { m = null; }
    }
    var cbs = phiraEndedCbs.slice();
    for (var i = 0; i < cbs.length; i++) {
      try { cbs[i](m); } catch (e) { /* 单个回调异常不影响其余回调 */ }
    }
  };
})();
