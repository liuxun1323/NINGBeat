/* =====================================================================
   N.I.N.G. BEAT · 手机横屏端（mobile-www）
   单页三屏：L1 入口 / L2A PHIRA 曲库 / L2B MINERADIO（QQ 音乐）。
   纯本地脚本，无外部依赖；接口/原生桥不可达时回退内置离线 / demo 数据。
   ===================================================================== */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* ---------------- 接口适配层 ----------------
     L2A PHIRA：公网免登录，CORS `*`；base 失败时切 mirror。
     L2B QQ 音乐：走 window.QQApi（js/qq-api.js，另一路实现）；HTTP 由宿主
     注入（手机原生代理 / 浏览器 dev relay）。qq-api.js 缺失时回退 demo。 */
  var PHIRA_API = {
    base: 'https://api.phira.cn',
    mirror: 'https://phira.5wyxi.com',
    list: '/chart',
    popular: '/chart/popular'
  };

  var FETCH_TIMEOUT_MS = 15000;
  var QQ_CACHE_KEY = 'nb_qq';

  var hasNative = !!(window.NbNative);
  var NbNative = window.NbNative || null;

  /* ---------------- 原生异步回调（必须最早定义） ----------------
     __nbHttp：原生 httpFetch 完成回调；__nbQqLogin：QQ 登录完成回调。
     Java/原生侧会无条件调用，打空会抛错，这里先挂好空实现再接线。 */
  var httpSeq = 0;
  var httpPending = {};

  window.__nbHttp = function (id, respJson) {
    var p = httpPending[id];
    if (!p) return;
    delete httpPending[id];
    var r = safeParse(respJson);
    if (r && r.error) p.reject(new Error(r.error)); else p.resolve(r);
  };

  window.__nbQqLogin = function (msg) {
    var j = safeParse(msg);
    if (j && j.ok) {
      if (window.QQApi) {
        window.QQApi.setCookie(j.cookie || '');
        window.QQApi.setUin(j.uin || '');
      }
      try {
        localStorage.setItem(QQ_CACHE_KEY, JSON.stringify({
          cookie: j.cookie || '', uin: j.uin || '', nickname: j.nickname || ''
        }));
      } catch (e) { /* 存储不可用静默 */ }
      refreshUserUI();
      toast('QQ 音乐已登录');
      searchQq(qqQuery, true);
    } else {
      toast((j && j.error) || 'QQ 登录失败');
    }
  };

  /* ---------------- 内置离线数据（网络失败 / 超时时兜底） ----------------
     来源：.phira-ref/phira-test/assets/res/song/{jumping23,snow}/info.yml。
     Phira 原始 `cover` 是加密 blob（魔数 28 DD 64 57，非 PNG/JPEG），浏览器
     无法解码；这里用 CSS 渐变 + 首字母占位，真封面解码留到第二阶段。 */
  var PHIRA_OFFLINE = [
    {
      id: 'jumping23', title: 'Jumping23!', artist: 'Shiroi-Ice',
      hue: 318, online: false,
      diffs: [
        { tag: 'EZ', label: 'EZ Lv.7' },
        { tag: 'HD', label: 'HD Lv.12' },
        { tag: 'IN', label: 'EX Lv.14' }
      ]
    },
    {
      id: 'snow', title: '[in the petals of snow.]', artist: 'Shiroi-Ice / lunari.io',
      hue: 205, online: false,
      diffs: [
        { tag: 'EZ', label: 'EZ Lv.6' },
        { tag: 'HD', label: 'HD Lv.10' },
        { tag: 'IN', label: 'EX Lv.14' }
      ]
    }
  ];

  /* QQApi 模块缺失 / 未登录可浏览时的演示数据，明确标 demo。 */
  var MR_DEMO = [
    { id: 'd1', name: 'Demo · 春日序曲', artist: '本地演示', duration: 204, cover: '', vip: false, source: 'demo' },
    { id: 'd2', name: 'Demo · 午夜霓虹', artist: '本地演示', duration: 231, cover: '', vip: false, source: 'demo' },
    { id: 'd3', name: 'Demo · 海风路径', artist: '本地演示', duration: 187, cover: '', vip: true, source: 'demo' }
  ];

  /* ---------------- 状态 ---------------- */
  var phiraDiff = 'all';
  // 已下载谱面：key -> {key,name,level,composer,charter,size,time,cover,url}；phiraDlOrder 保持列表顺序
  var phiraDownloaded = {};
  var phiraDlOrder = [];
  var phiraQuery = '';
  var phiraList = [];
  var phiraSource = 'offline'; // 'online' | 'offline'
  var phiraLoading = false;

  var qqQuery = '';
  var qqTracks = [];
  var qqLoading = false;
  var qqError = '';
  var mrState = {}; // track id -> 'idle' | 'writing' | 'ready' | 'login'
  var mrBundle = {}; // track id -> { bundle, audioUrl }，已生成谱面的缓存，供「再次开打」复用
  var analysisJob = null; // 当前写谱任务（可取消）

  /* ---------------- 工具 ---------------- */
  var toastT = 0;
  function toast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  function safeParse(msg) {
    if (msg == null) return null;
    if (typeof msg === 'object') return msg;
    try { return JSON.parse(String(msg)); } catch (e) { return null; }
  }

  function fmtTime(s) {
    s = Math.max(0, Math.round(s || 0));
    var m = Math.floor(s / 60);
    var ss = s % 60;
    return m + ':' + (ss < 10 ? '0' : '') + ss;
  }

  function coverStyle(hue) {
    return 'background:linear-gradient(150deg,hsl(' + hue + ',55%,38%) 0%,hsl(' + (hue + 30) + ',60%,22%) 100%)';
  }

  function firstLetter(name) {
    var ch = (name || '?').trim().charAt(0).toUpperCase();
    return /[A-Z0-9]/.test(ch) ? ch : '♪';
  }

  function hueFor(name) {
    var h = 0;
    var s = name || '';
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return h;
  }

  function levelTag(level) {
    var m = /^(EZ|HD|IN|AT|SP|BD)\b/i.exec(level || '');
    return m ? m[1].toUpperCase() : '';
  }

  /* ---------------- L2B QQ HTTP 注入 ---------------- */

  function injectHttp() {
    if (!window.QQApi) return;
    if (hasNative && NbNative && typeof NbNative.httpFetch === 'function') {
      // 手机：原生代理绕开 CORS，异步回调 __nbHttp。
      window.QQApi.setHttp(function (req) {
        return new Promise(function (resolve, reject) {
          var id = 'h' + (++httpSeq);
          httpPending[id] = { resolve: resolve, reject: reject };
          try {
            NbNative.httpFetch(id, JSON.stringify(req || {}));
          } catch (e) {
            delete httpPending[id];
            reject(e);
          }
          setTimeout(function () {
            if (httpPending[id]) {
              delete httpPending[id];
              reject(new Error('native http timeout'));
            }
          }, 15000);
        });
      });
    } else {
      // 浏览器（Edge 截图 / 桌面自测）：打本地 dev relay 同源代理。
      window.QQApi.setHttp(function (req) {
        var headersB64 = '';
        try { headersB64 = btoa(JSON.stringify((req && req.headers) || {})); } catch (e) { headersB64 = ''; }
        return fetch('/__qq?u=' + encodeURIComponent(req.url) + '&h=' + encodeURIComponent(headersB64), {
          method: req.method || 'GET',
          body: req.body || null,
          headers: { 'Content-Type': 'application/json;charset=UTF-8' }
        })
          .then(function (r) {
            return r.text().then(function (t) {
              return { status: r.status, headers: {}, text: t };
            });
          });
      });
    }
  }

  function restoreQq() {
    if (!window.QQApi) return;
    try {
      var raw = localStorage.getItem(QQ_CACHE_KEY);
      if (!raw) return;
      var s = JSON.parse(raw);
      if (s && s.cookie) {
        window.QQApi.setCookie(s.cookie);
        if (s.uin) window.QQApi.setUin(s.uin);
      }
    } catch (e) { /* 缓存损坏忽略 */ }
  }

  function refreshUserUI() {
    var loginBtn = $('#btn-qq-login');
    var profile = $('#mr-profile');
    var nick = $('#mr-nick');
    var loggedIn = !!(window.QQApi && window.QQApi.isLoggedIn && window.QQApi.isLoggedIn());
    if (loginBtn) loginBtn.style.display = loggedIn ? 'none' : '';
    if (profile) profile.style.display = loggedIn ? 'flex' : 'none';
    if (loggedIn && nick) {
      var p = (window.QQApi.getProfile && window.QQApi.getProfile()) || {};
      var saved = null;
      try { saved = JSON.parse(localStorage.getItem(QQ_CACHE_KEY) || '{}'); } catch (e) {}
      nick.textContent = p.nickname || (saved && saved.nickname) || 'QQ 用户';
    }
  }

  function qqLogin() {
    if (hasNative && NbNative && typeof NbNative.qqLogin === 'function') {
      try { NbNative.qqLogin(); } catch (e) { toast('打开登录页失败'); }
    } else {
      toast('请在手机 App 内登录 QQ 音乐');
    }
  }

  function qqLogout() {
    if (window.QQApi && window.QQApi.clearCookie) window.QQApi.clearCookie();
    try { localStorage.removeItem(QQ_CACHE_KEY); } catch (e) {}
    if (hasNative && NbNative && typeof NbNative.qqLogout === 'function') {
      try { NbNative.qqLogout(); } catch (e) {}
    }
    refreshUserUI();
    toast('已退出登录');
  }

  /* ---------------- L2B QQ 搜索 / 渲染 ---------------- */

  async function searchQq(keyword, silent) {
    if (!window.QQApi) { qqTracks = MR_DEMO; renderMr(); return; }
    qqLoading = true;
    qqError = '';
    if (!silent) renderMr();
    try {
      var list = await window.QQApi.search(keyword || 'aespa', 1, 20);
      qqTracks = Array.isArray(list) ? list : [];
    } catch (e) {
      qqTracks = [];
      qqError = '网络异常，请稍后重试';
    }
    qqLoading = false;
    renderMr();
  }

  function renderMr() {
    var box = $('#mr-list');
    var note = $('#mr-note');
    box.innerHTML = '';

    var qqReady = !!window.QQApi;
    if (note) note.textContent = qqReady ? '' : 'QQ 模块未就绪，当前为演示数据';

    // 加载骨架：3 条灰色占位卡
    if (qqLoading) {
      for (var i = 0; i < 3; i++) {
        var sk = document.createElement('div');
        sk.className = 'mr-card skeleton';
        sk.innerHTML = '<div class="sk-cover"></div><div class="sk-meta"><div class="sk-line w60"></div><div class="sk-line w40"></div></div>';
        box.appendChild(sk);
      }
      return;
    }

    if (qqError) {
      var err = document.createElement('div');
      err.className = 'mr-empty';
      err.innerHTML = '<p class="mr-empty-title">' + escapeHtml(qqError) + '</p>' +
        '<button class="btn primary js-mr-retry" type="button">重试</button>';
      box.appendChild(err);
      return;
    }

    var list = qqTracks;
    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'mr-empty';
      empty.innerHTML = '<p class="mr-empty-title">没有找到相关歌曲</p>' +
        '<span class="mr-empty-sub">换个关键词试试，或登录 QQ 音乐后搜索 VIP 曲目</span>';
      box.appendChild(empty);
      return;
    }

    var loggedIn = !!(window.QQApi && window.QQApi.isLoggedIn && window.QQApi.isLoggedIn());

    list.forEach(function (t) {
      var state = mrState[t.id] || 'idle';
      var row = document.createElement('div');
      row.className = 'mr-card';
      row.dataset.id = t.id;

      var cover = document.createElement('div');
      cover.className = 'mr-cover';
      cover.style.cssText = coverStyle(hueFor(t.name));
      if (t.cover) {
        var img = document.createElement('img');
        img.alt = '';
        img.src = t.cover;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.addEventListener('error', function () { img.remove(); });
        img.addEventListener('load', function () { letter.remove(); });
        cover.appendChild(img);
      }
      var letter = document.createElement('span');
      letter.className = 'cover-letter';
      letter.textContent = firstLetter(t.name);
      cover.appendChild(letter);

      var meta = document.createElement('div');
      meta.className = 'mr-meta';
      var titleRow = document.createElement('div');
      titleRow.className = 'mr-title-row';
      var title = document.createElement('div');
      title.className = 'mr-title';
      title.textContent = t.name || '未命名';
      titleRow.appendChild(title);
      if (t.vip) {
        var vip = document.createElement('span');
        vip.className = 'vip-badge' + (loggedIn ? '' : ' dim');
        vip.textContent = 'VIP';
        titleRow.appendChild(vip);
      }
      var artist = document.createElement('div');
      artist.className = 'mr-artist';
      var badge = document.createElement('span');
      badge.className = 'mr-badge-mock';
      badge.textContent = t.source === 'demo' ? 'demo' : 'QQ';
      artist.appendChild(document.createTextNode(t.artist || '未知歌手'));
      artist.appendChild(badge);
      meta.appendChild(titleRow);
      meta.appendChild(artist);

      var right = document.createElement('div');
      right.className = 'mr-right';
      var dur = document.createElement('div');
      dur.className = 'mr-duration';
      dur.textContent = t.duration ? fmtTime(t.duration) : '—';

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mr-btn' + (state === 'writing' ? ' ghost' : '');
      btn.dataset.id = t.id;

      var job = analysisJob && String(analysisJob.track.id) === String(t.id) ? analysisJob : null;

      if (state === 'writing') {
        row.classList.add('writing');
        var pct = job ? Math.round((job.value || 0) * 100) : 0;

        var writeBlock = document.createElement('div');
        writeBlock.className = 'mr-write';

        var writeTop = document.createElement('div');
        writeTop.className = 'mr-write-top';
        var progWrap = document.createElement('div');
        progWrap.className = 'mr-progress';
        progWrap.innerHTML = '<i></i>';
        var pctEl = document.createElement('span');
        pctEl.className = 'mr-write-pct';
        pctEl.textContent = pct + '%';
        writeTop.appendChild(progWrap);
        writeTop.appendChild(pctEl);

        var progText = document.createElement('div');
        progText.className = 'mr-progress-text';
        progText.textContent = job && job.label ? job.label : '正在生成谱面';

        writeBlock.appendChild(writeTop);
        writeBlock.appendChild(progText);
        right.appendChild(writeBlock);

        var cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'mr-cancel js-mr-cancel';
        cancelBtn.dataset.id = t.id;
        cancelBtn.textContent = '取消';
        right.appendChild(cancelBtn);

        var barEl = progWrap.querySelector('i');
        if (barEl) barEl.style.width = pct + '%';
      } else {
        if (state === 'login') {
          btn.textContent = '去登录';
          btn.classList.add('js-mr-login');
        } else if (state === 'ready') {
          btn.textContent = '开打';
          // 已生成过谱面：除快速「开打」外，提供「调拍」入口重新弹出调拍面板
          // （可换难度、用自动演示），否则第一次选了困难后就永远换不回普通。
          var retuneBtn = document.createElement('button');
          retuneBtn.type = 'button';
          retuneBtn.className = 'mr-btn ghost js-mr-retune';
          retuneBtn.dataset.id = t.id;
          retuneBtn.textContent = '调拍';
          right.appendChild(retuneBtn);
        } else {
          btn.textContent = '写谱';
        }
        if (t.duration) right.appendChild(dur);
        right.appendChild(btn);
      }
      row.appendChild(cover); row.appendChild(meta); row.appendChild(right);
      box.appendChild(row);
    });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- 写谱真链路：取流 → 代理取字节 → 解码 → Worker 分析 → PezBuild → 原生 ---------------- */

  function WriteError(message, code) {
    this.message = message;
    this.code = code || 'unknown';
    this.name = 'WriteError';
  }

  function classifyError(e) {
    if (e && e.code) {
      if (e.code === 'login_required') return '需要登录 QQ 音乐（VIP 曲需会员）';
      if (e.code === 'no_url') return '曲目暂不可取流，请换一首试试';
      if (e.code === 'decode') return '音频解码失败：' + e.message;
      if (e.code === 'analyze') return '谱面分析失败：' + e.message;
      if (e.code === 'engine') return '扒谱引擎未就绪';
      if (e.code === 'network') return '网络异常：' + e.message;
    }
    return '写谱失败：' + ((e && e.message) || e);
  }

  /* LRC 文本 → [{t, text}]（引擎要 {t,text} 结构） */
  function parseLrc(text) {
    if (!text) return null;
    var out = [];
    // 用 matchAll 一次性取本行所有时间戳；不要在 exec 循环里再对同一正则做 replace，
    // replace 会把 lastIndex 重置为 0，导致 exec 反复命中同一个时间戳而死循环。
    var stampRe = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
    String(text).split(/\r?\n/).forEach(function (line) {
      var stamps = line.match(stampRe) || [];
      var lyricText = line.replace(stampRe, '').trim();
      if (!lyricText) return;
      stamps.forEach(function (s) {
        var m = /^\[(\d+):(\d+(?:\.\d+)?)\]$/.exec(s);
        if (!m) return;
        var t = Number(m[1]) * 60 + Number(m[2]);
        if (isFinite(t)) out.push({ t: t, text: lyricText });
      });
    });
    return out.length ? out : null;
  }

  function audioProxyUrl(url) {
    if (/^\//.test(url)) return url; // 同源相对直链（测试/本地素材）直取
    var h = '';
    try { h = btoa(JSON.stringify({ Referer: 'https://y.qq.com/' })); } catch (e) { h = ''; }
    if (hasNative) {
      // 手机：原生 MediaHandler 字节代理（支持 Range、防盗链头由 h 传）
      return 'https://appassets.androidplatform.net/media/proxy?u=' +
        encodeURIComponent(url) + '&h=' + encodeURIComponent(h);
    }
    // 桌面/无头：dev relay 同源代理
    return '/__qq?u=' + encodeURIComponent(url) + '&h=' + encodeURIComponent(h);
  }

  async function fetchAudioBytes(url, signal) {
    var res = await fetch(audioProxyUrl(url), {
      signal: signal,
      headers: { Referer: 'https://y.qq.com/' }
    });
    nbLog('audio fetch status=' + res.status + ' type=' + res.headers.get('content-type') + ' len=' + res.headers.get('content-length'));
    if (!res.ok) throw new WriteError('音频读取失败 ' + res.status, 'network');
    return await res.arrayBuffer();
  }

  var analysisCtx = null;
  function getAnalysisCtx() {
    if (!analysisCtx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new WriteError('当前环境不支持音频解码', 'engine');
      analysisCtx = new AC();
    }
    return analysisCtx;
  }

  function analyzeWithWorker(mono, sr, diff, lyrics, onProgress, job) {
    return new Promise(function (resolve, reject) {
      var w = new Worker('js/analysis-worker.js');
      if (job) { job.worker = w; job.reject = reject; }
      var copy = new Float32Array(mono); // 转移副本，主线程释放引用
      var onMsg = function (ev) {
        var d = ev.data || {};
        if (d.type === 'progress') {
          onProgress(Number(d.value) || 0, d.label);
        } else if (d.type === 'done') {
          w.removeEventListener('message', onMsg);
          if (job) job.reject = null;
          resolve(d.chart);
        } else if (d.type === 'error') {
          w.removeEventListener('message', onMsg);
          if (job) job.reject = null;
          reject(new WriteError(d.message || '分析失败', 'analyze'));
        }
      };
      w.addEventListener('message', onMsg);
      try {
        w.postMessage(
          { type: 'analyze', mono: copy, sampleRate: sr, diff: diff, lyrics: lyrics || [] },
          [copy.buffer]
        );
      } catch (e) {
        reject(new WriteError(e.message || 'worker 启动失败', 'engine'));
      }
    });
  }

  // 难度：只有两档。normal = 普通，hard = 困难（默认）。上次选的会记住。
  var DIFF_KEY = 'nb.diff.v1';
  function defaultDiff() {
    try { return localStorage.getItem(DIFF_KEY) === 'normal' ? 'normal' : 'hard'; } catch (e) { return 'hard'; }
  }
  function rememberDiff(d) {
    try { localStorage.setItem(DIFF_KEY, d); } catch (e) { /* 忽略 */ }
  }
  // 自动演示：只做「看一遍」的动作，不是常驻状态、不记忆。
  // 调拍面板左下角点「自动演示」才带 autoplay 开局（内核自动打，成绩标「自动演示」、不计入最佳）；
  // 右下角「开始对局」永远是手打。
  var DIFF_META = {
    normal: { level: 'EZ Lv.5', difficulty: 5 },
    hard: { level: 'HD Lv.9', difficulty: 9 },
  };
  function metaForTrack(track, diff) {
    var dm = DIFF_META[diff] || DIFF_META.hard;
    return {
      name: track.name || '未命名曲目',
      artist: track.artist || 'Unknown',
      charter: 'NING AI',
      level: dm.level,
      difficulty: dm.difficulty,
      diff: DIFF_META[diff] ? diff : 'hard',
      audioFile: 'song.mp3',
      coverFile: 'cover.jpg',
      chartFile: 'chart.json',
      tags: ['ai-generated', 'ning-beat'],
      intro: 'NING Beat AI 生成谱面'
    };
  }

  // V35 防连点：开局请求在飞期间（原生打包下载/对局进行中）不允许再次发起。
  // 连点会导致同一谱面目录被并发下载/打包，内核带着写了一半的谱面开局 → 黑屏。
  // JS 层做软锁（即时反馈），原生 NbBridge 另有在飞硬锁兜底。
  var launchLockUntil = 0;
  var LAUNCH_LOCK_MS = 20000;

  // V36：在线曲库等所有开局入口统一走这把软锁（原生硬锁兜底）。
  // V37：launchEpoch——每次成功抢锁或对局结束都 +1；点击时排队的延迟回调
  // （假进度动画完成等）带旧纪元，到点后纪元已变即作废，根治「退局后被
  // 排队连点拉回对局」。
  var launchEpoch = 0;

  function tryLaunchLock() {
    if (Date.now() < launchLockUntil) { toast('正在开局，请勿重复点击'); return false; }
    launchLockUntil = Date.now() + LAUNCH_LOCK_MS;
    launchEpoch++;
    return true;
  }

  // V37：全屏加载遮罩——从点击起挡住所有输入，对局结束/失败时由
  // __nbPhiraEnded / __nbPez / __nbChartGone 收起。
  function showLoading(text) {
    var el = $('#ov-loading');
    if (!el) return;
    var t = $('#ov-loading-text');
    if (t) t.textContent = text || '加载中…';
    el.classList.add('show');
    if (window.NbNative && typeof NbNative.uiOverlay === 'function') NbNative.uiOverlay(true);
  }
  function hideLoading() {
    var el = $('#ov-loading');
    if (el) el.classList.remove('show');
    if (window.NbNative && typeof NbNative.uiOverlay === 'function') NbNative.uiOverlay(false);
  }
  // 加载中按返回键：收起遮罩、转入后台继续下载（原生锁仍持有，完成后照常开局），
  // 期间重复点击会被 tryLaunchLock 拦下。
  window.__nbOverlayBack = function () {
    var el = $('#ov-loading');
    if (el && el.classList.contains('show')) {
      hideLoading();
      toast('仍在准备中，完成后自动开局');
      return;
    }
    if (window.NbNative && typeof NbNative.uiOverlay === 'function') NbNative.uiOverlay(false);
  };
  // V39：对局窗口已拉起 → 立即收起加载遮罩（原生在 startActivityForResult 后回调）
  window.__nbGameStarted = function () { hideLoading(); };

  function launchPezBundle(track, bundle, audioUrl, diff, auto) {
    if (Date.now() < launchLockUntil) { toast('正在开局，请勿重复点击'); return; }
    launchLockUntil = Date.now() + LAUNCH_LOCK_MS;
    diff = DIFF_META[diff] ? diff : 'hard';
    var payload = {
      reqId: 'pez' + Date.now(),
      title: track.name || '',
      artist: track.artist || '',
      level: DIFF_META[diff].level,
      difficulty: diff,
      chartJson: bundle.chartJson,
      infoYml: bundle.infoYml,
      audioUrl: audioUrl || '',
      coverUrl: track.cover || '',
      // 自动演示：原生把 autoplay 传给 PhiraActivity（NINGBEAT_AUTOPLAY=1），内核自动打，成绩标「自动演示」
      autoplay: !!auto,
      // 在自研壳内用内嵌 Phira 内核打歌；设为 false 则交给官方 Phira 打开。
      embedded: true
    };
    if (hasNative && NbNative && typeof NbNative.launchPhiraPez === 'function') {
      nbBeginChart('ai:' + track.id, track.name, payload.level, function () { launchPezBundle(track, bundle, audioUrl, diff, false); });
      showLoading('准备对局…'); // V37
      try { NbNative.launchPhiraPez(JSON.stringify(payload)); }
      catch (e) { hideLoading(); toast('原生打包调用失败：' + e.message); }
    } else {
      // 桌面/无头无原生桥：谱面已在内存生成，对局能力待原生接入
      toast('谱面已生成，对局能力未就绪');
    }
  }

  // V34：原生开局失败回传（NbBridge.launchPhiraPez → reportPez）。此前无人监听，
  // 失败（典型：音频直链 vkey 过期导致下载 403）时页面静默关闭面板跳回列表，
  // 用户只看到"点自动演示跳回上一界面"。现在给出明确提示。
  window.__nbPez = function (res) {
    res = res || {};
    if (res.ok) return;
    nbLog('launchPhiraPez failed code=' + res.code + ' msg=' + res.msg);
    // V35：开局失败立即释放防连点锁（非 embedded 交官方 Phira 的路径同样会走到这）
    launchLockUntil = 0;
    hideLoading(); // V37
    toast('开局失败：' + ((res.msg || res.code || '未知原因')) + '，请重新写谱');
  };

  // V34：开局前刷新音频直链。QQ 直链 vkey 有时效，重放保存的谱面包（ready 态
  // 开打/自动演示）或面板放置过久时旧链可能过期，导致原生下载失败静默返回。
  // 刷新失败沿用旧链（可能仍有效），由 __nbPez 兜底提示。
  function refreshAudioUrl(track, oldUrl, cb) {
    if (!hasNative || !window.QQApi || typeof window.QQApi.songUrl !== 'function') { cb(oldUrl); return; }
    window.QQApi.songUrl(track).then(function (info) {
      if (info && info.url) nbLog('audio url refreshed before launch');
      cb(info && info.url ? info.url : oldUrl);
    }).catch(function () { cb(oldUrl); });
  }

  // 内嵌对局结束：MainActivity.onActivityResult(REQUEST_PHIRA) → __nbPhiraEnded({code, result, error})
  // result 是内核写到 ningbeat-result.json 的成绩 JSON：
  //   {accuracy, score, maxCombo, numOfNotes, counts:[perfect, good, bad, miss], completed, autoplay}
  window.__nbPhiraEnded = function (res) {
    res = res || {};
    // V35：对局结束（无论成败）都释放防连点锁
    launchLockUntil = 0;
    launchEpoch++; // V37：对局结束，作废所有还在排队的点击回调
    hideLoading(); // V37：收起加载遮罩
    var result = null;
    // 原生注入时 result 已是对象（直接拼进 JS）；兼容字符串形式
    try {
      if (res.result && typeof res.result === 'string') result = JSON.parse(res.result);
      else if (res.result && typeof res.result === 'object') result = res.result;
    } catch (e) { result = null; }
    if (result) {
      // 一个音符都没打就退出：只提示，不弹结算
      if (!result.completed && !(Number(result.numOfNotes) > 0) && !(Number(result.maxCombo) > 0)) {
        hideResult();
        toast('对局已退出');
        return;
      }
      showResult(result);
      return;
    }
    if (res.error) {
      // V37：在飞锁拒绝（上一局还在进行中）不属于「首次开局失败」，不能触发
      // 自动重开——否则退局瞬间会被立刻拉回对局。
      if (String(res.error).indexOf('上一局还在准备') >= 0) {
        toast('请等待当前对局结束');
        return;
      }
      // 在线谱面首次开局的已知缺陷兜底：谱面此时已下载完成，自动改走本地缓存再开一次
      if (nbFirstLaunch && !nbFirstLaunch.retried && hasNative && NbNative && typeof NbNative.chartKeyFor === 'function') {
        nbFirstLaunch.retried = true;
        var retryKey = '';
        try { retryKey = NbNative.chartKeyFor(nbFirstLaunch.pezUrl) || ''; } catch (e) { retryKey = ''; }
        if (retryKey) {
          toast('首次加载异常，自动用本地缓存重开…');
          setTimeout(function () {
            try { NbNative.launchChart(retryKey, false, '[]', nbFirstLaunch.title || ''); }
            catch (e) { toast('自动重开失败：' + (e && e.message ? e.message : e)); }
          }, 600);
          return;
        }
      }
      toast('内嵌对局未能开始：' + res.error);
    } else {
      toast('对局已退出');
    }
  };

  /* ---------------- 结算界面 ---------------- */

  var BEST_KEY = 'nb.best.v1';
  var nbCurrent = null;      // 本次开局的歌曲信息 {id,title,level}
  var nbRetry = null;        // 「再来一局」回调
  var nbResultShown = false;
  // 在线谱面首次开局记录：内核对「刚下载完、磁盘冷读」的谱面有一个已知的异步竞态缺陷
  // （macroquad does not support waking futures → 进程 code=0 退出），首次失败后谱面其实已缓存，
  // 本地重开即可正常进对局。这里记住首次开局参数，失败时自动用本地缓存重开一次。
  var nbFirstLaunch = null;  // { pezUrl, title, retried }

  // 每次开局前调用：id 用于记录最佳成绩（同一首歌两次要一致）
  function nbBeginChart(id, title, level, retry) {
    nbCurrent = { id: String(id), title: title || '', level: level || '' };
    nbRetry = typeof retry === 'function' ? retry : null;
  }

  function loadBest() {
    try { return JSON.parse(localStorage.getItem(BEST_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function fmtInt(n) {
    return String(Math.max(0, Math.round(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  // 评级（按准确率）：Z = 100%；S ≥ 90%；A ≥ 70%；B ≥ 50%；再低为 C
  function gradeOf(result) {
    var c = Array.isArray(result.counts) ? result.counts : [0, 0, 0, 0];
    var perfect = Number(c[0]) || 0, good = Number(c[1]) || 0;
    var bad = Number(c[2]) || 0, miss = Number(c[3]) || 0;
    var total = Number(result.numOfNotes) || 0;
    var score = Math.round(Number(result.score) || 0);
    var acc = Number(result.accuracy) || 0;
    if (!result.completed) return { rank: 'none', tag: '中途退出', dim: true };
    var rank;
    if (acc >= 0.999999) {
      rank = 'Z';
    } else if (acc >= 0.9) {
      rank = 'S';
    } else if (acc >= 0.7) {
      rank = 'A';
    } else if (acc >= 0.5) {
      rank = 'B';
    } else {
      rank = 'C';
    }
    var fc = total > 0 && bad + miss === 0;
    return { rank: rank, tag: rank === 'Z' ? 'ALL PERFECT' : (fc ? 'FULL COMBO' : ''), dim: rank !== 'Z' && !fc };
  }

  function showResult(result) {
    var g = gradeOf(result);
    var score = Math.round(Number(result.score) || 0);
    var autoplay = !!result.autoplay;
    var song = nbCurrent || { id: '', title: '', level: '' };

    // 记录最佳成绩（自动演示不计入）
    var bestEl = $('#rs-best');
    bestEl.className = 'rs-best';
    bestEl.textContent = '';
    if (g.rank !== 'none' && !autoplay && song.id) {
      var all = loadBest();
      var prev = all[song.id];
      if (!prev || (Number(prev.score) || 0) < score) {
        all[song.id] = { score: score, rank: g.rank, acc: Number(result.accuracy) || 0, time: Date.now() };
        try { localStorage.setItem(BEST_KEY, JSON.stringify(all)); } catch (e) { /* 忽略 */ }
        bestEl.textContent = prev ? '新纪录！超过上次 ' + fmtInt(prev.score) + '（' + prev.rank + '）' : '首次成绩已记录';
      } else {
        bestEl.className = 'rs-best old';
        bestEl.textContent = '历史最佳 ' + fmtInt(prev.score) + ' · ' + prev.rank;
      }
    }

    var gradeEl = $('#rs-grade');
    gradeEl.className = 'rs-grade g-' + g.rank;
    gradeEl.textContent = g.rank === 'none' ? '—' : g.rank;
    // 重新触发入场动画
    gradeEl.style.animation = 'none';
    void gradeEl.offsetWidth;
    gradeEl.style.animation = '';

    var tagEl = $('#rs-tag');
    var tags = [];
    if (g.tag) tags.push(g.tag);
    if (autoplay) tags.push('自动演示');
    tagEl.className = 'rs-tag' + (g.rank === 'Z' ? ' z' : (g.dim ? ' dim' : ''));
    tagEl.textContent = tags.join(' · ');

    $('#rs-title').textContent = song.title || '未知曲目';
    $('#rs-sub').textContent = [song.level, autoplay ? '成绩不计入最佳' : ''].filter(Boolean).join(' · ');
    $('#rs-score').textContent = fmtInt(score);
    $('#rs-acc').textContent = ((Number(result.accuracy) || 0) * 100).toFixed(2) + '%';
    $('#rs-combo').textContent = fmtInt(result.maxCombo);
    $('#rs-notes').textContent = fmtInt(result.numOfNotes);
    var c = Array.isArray(result.counts) ? result.counts : [0, 0, 0, 0];
    for (var i = 0; i < 4; i++) $('#rs-c' + i).textContent = fmtInt(c[i]);

    $('#rs-retry').style.display = nbRetry ? '' : 'none';
    $('#ov-result').classList.add('show');
    nbResultShown = true;
    if (window.NbNative && typeof NbNative.uiOverlay === 'function') NbNative.uiOverlay(true);
    nbLog('result rank=' + g.rank + ' score=' + score + ' completed=' + result.completed);
  }

  function hideResult() {
    if (!nbResultShown) return;
    nbResultShown = false;
    $('#ov-result').classList.remove('show');
    if (window.NbNative && typeof NbNative.uiOverlay === 'function') NbNative.uiOverlay(false);
  }

  // 手机返回键：调拍面板 / 结算界面打开时只关当前这一层
  window.__nbOverlayBack = function () {
    if (tp) { closeTempoPanel(true); return; }
    hideResult();
  };

  /* ---------------- 调拍面板（AI 写谱后） ---------------- */

  var TEMPO_PANEL_KEY = 'nb.tempo.panel.v1';
  function tempoPanelEnabled() {
    try { return localStorage.getItem(TEMPO_PANEL_KEY) !== '0'; } catch (e) { return true; }
  }
  var tp = null;      // 打开中的面板状态
  var tpTimer = 0;    // 试听节拍的结束计时

  // 让 Worker 用已有的频谱结果按新参数重出谱面（不重做分析，约 0.1s）
  function rebuildInWorker(worker, tempo, diff) {
    return new Promise(function (resolve, reject) {
      var onMsg = function (ev) {
        var d = ev.data || {};
        if (d.type === 'rebuilt') { worker.removeEventListener('message', onMsg); resolve(d.chart); }
        else if (d.type === 'error') { worker.removeEventListener('message', onMsg); reject(new Error(d.message || 'rebuild failed')); }
      };
      worker.addEventListener('message', onMsg);
      worker.postMessage({ type: 'rebuild', tempo: tempo || null, diff: diff || null });
    });
  }

  function tpTempo() {
    return { bpm: tp.bpm, phaseMs: tp.phaseMs, half: tp.half };
  }

  function tpRender() {
    $('#tp-bpm').textContent = (Math.round(tp.chart.bpm * 10) / 10).toFixed(1);
    $('#tp-phase').textContent = (tp.phaseMs > 0 ? '+' : '') + tp.phaseMs + ' ms' + (tp.half ? ' · 半拍' : '');
    var pct = Math.round((Number(tp.chart.gridScore) || 0) * 100);
    var s = $('#tp-score');
    s.textContent = pct + '%';
    s.className = 'tp-val big ' + (pct >= 70 ? 'ok' : pct >= 50 ? 'mid' : 'low');
    $('#tp-score-hint').textContent = pct >= 70 ? '拍格和鼓点对得很好' : pct >= 50 ? '大致对得上，建议试听确认' : '对得不好：试试 ÷2 / ×2 或移半拍';
    var manual = tp.bpm != null || tp.phaseMs !== 0 || !!tp.half;
    $('#tp-reset').style.visibility = manual ? 'visible' : 'hidden';
    $('#tp-shift-half').classList.toggle('on', !!tp.half);
    $('#tp-bpm').classList.toggle('manual', tp.bpm != null);
    $('#tp-diff-normal').classList.toggle('on', tp.diff === 'normal');
    $('#tp-diff-hard').classList.toggle('on', tp.diff !== 'normal');
    // 右下角永远是手打开局；自动演示是左下角单独的一个动作
    $('#tp-launch').textContent = '开始对局';
    var nh = 0;
    for (var i = 0; i < (tp.chart.notes || []).length; i++) if (tp.chart.notes[i].type === 'hold') nh++;
    $('#tp-count').textContent = (tp.chart.notes || []).length + ' 个音符 · ' + nh + ' 个长条';
    // 节奏型分段：按小节活跃度分成 安静 / 普通 / 密集 三种段落，各套一套节奏型（analysis-core v3.11）
    var st = tp.chart.stats || {}, b = st.bars, el = $('#tp-section');
    if (!b) { el.textContent = ''; return; }
    el.textContent = '安静 ' + b[0] + ' · 普通 ' + b[1] + ' · 密集 ' + b[2] + ' · 峰值 ' + st.peakNps + ' 个/秒 · ' + (tp.diff === 'normal' ? '2 指' : '3 指');
  }

  function tpApply() {
    if (!tp) return;
    tp.seq = (tp.seq || 0) + 1;
    var seq = tp.seq;
    tp.chartPending = true;
    $('#tp-launch').disabled = true;
    rebuildInWorker(tp.worker, tpTempo(), tp.diff).then(function (chart) {
      if (!tp || tp.seq !== seq) return;
      tp.chart = chart;
      tp.chartPending = false;
      $('#tp-launch').disabled = false;
      tpRender();
    }).catch(function (e) {
      if (!tp || tp.seq !== seq) return;
      tp.chartPending = false;
      $('#tp-launch').disabled = false;
      toast('重新生成谱面失败：' + (e && e.message || e));
    });
  }

  function openTempoPanel(ctx) {
    tp = {
      track: ctx.track, audio: ctx.audio, worker: ctx.worker, chart: ctx.chart, job: ctx.job, url: ctx.url,
      bpm: null,          // null = 用自动检测的 BPM
      phaseMs: 0,         // 手动相位：正数 = 拍子延后
      half: false,        // 整体移半拍
      diff: ctx.diff === 'normal' ? 'normal' : 'hard', // 难度
      seq: 0, chartPending: false, src: null,
    };
    $('#tp-title').textContent = ctx.track.name || '未知曲目';
    $('#tp-launch').disabled = false;
    tpRender();
    $('#ov-tempo').classList.add('show');
    if (window.NbNative && typeof NbNative.uiOverlay === 'function') NbNative.uiOverlay(true);
    nbLog('tempo panel open bpm=' + ctx.chart.bpm + ' raw=' + ctx.chart.bpmRaw + ' score=' + ctx.chart.gridScore + ' notes=' + (ctx.chart.notes || []).length);
  }

  function tpStopAudition() {
    clearTimeout(tpTimer);
    if (tp && tp.src) { try { tp.src.onended = null; tp.src.stop(); } catch (x) {} tp.src = null; }
    $('#tp-audition').classList.remove('on');
  }

  // 释放面板持有的资源（worker + 解码后的音频）；cancelled=true 表示不开局
  function tpRelease() {
    tpStopAudition();
    if (tp.worker) { try { tp.worker.terminate(); } catch (x) {} }
    $('#ov-tempo').classList.remove('show');
    if (window.NbNative && typeof NbNative.uiOverlay === 'function') NbNative.uiOverlay(false);
    analysisJob = null;
  }

  function closeTempoPanel() {
    if (!tp) return;
    var track = tp.track;
    tpRelease();
    tp = null;
    mrState[track.id] = 'idle';
    renderMr();
    toast('已取消');
  }

  // auto=true：自动演示（看一遍）；false：手打
  function tpLaunch(auto) {
    if (!tp || tp.chartPending) return;
    var ctx = tp;
    tpRelease();
    tp = null;
    var bundle;
    try {
      bundle = window.PezBuild.build(ctx.chart, metaForTrack(ctx.track, ctx.diff));
    } catch (e) {
      mrState[ctx.track.id] = 'idle';
      renderMr();
      toast('谱面打包失败：' + (e && e.message || e));
      return;
    }
    mrBundle[ctx.track.id] = { bundle: bundle, audioUrl: ctx.url, diff: ctx.diff };
    mrState[ctx.track.id] = 'ready';
    renderMr();
    rememberDiff(ctx.diff);
    nbLog('tempo panel launch bpm=' + ctx.chart.bpm + ' phaseMs=' + ctx.phaseMs + ' half=' + ctx.half + ' score=' + ctx.chart.gridScore + ' diff=' + ctx.diff + ' auto=' + !!auto + ' notes=' + (ctx.chart.notes || []).length);
    // V34：面板可能放置较久，开局前刷新直链
    refreshAudioUrl(ctx.track, ctx.url, function (url) {
      if (url !== ctx.url) mrBundle[ctx.track.id].audioUrl = url;
      launchPezBundle(ctx.track, bundle, url, ctx.diff, !!auto);
    });
  }

  // 节拍器音：强拍高音，其余低音
  function metronomeClick(ctx, when, strong) {
    var osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = strong ? 1760 : 1175;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(strong ? 0.30 : 0.16, when + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(when);
    osc.stop(when + 0.08);
  }

  // 试听 8 秒：放歌曲最密的一段，同时在拍点上打节拍器；再点一次停止
  function tpAudition() {
    if (!tp) return;
    if (tp.src) { tpStopAudition(); return; }
    if (!tp.audio) { toast('音频已释放'); return; }
    var ctx = getAnalysisCtx();
    if (ctx.state === 'suspended') ctx.resume();
    var beats = tp.chart.beats || [], notes = tp.chart.notes || [], dur = 8;
    if (!beats.length) { toast('没有拍点'); return; }
    var best = beats[0], bestN = -1;
    for (var i = 0; i < beats.length; i++) {
      var t0 = beats[i];
      if (t0 + dur > tp.audio.duration - 0.5) break;
      var n = 0;
      for (var j = 0; j < notes.length; j++) { var nt = notes[j].t; if (nt >= t0 && nt < t0 + dur) n++; }
      if (n > bestN) { bestN = n; best = t0; }
    }
    var start = Math.max(0, Math.min(best - 0.5, tp.audio.duration - dur));
    var now = ctx.currentTime + 0.08;
    var src = ctx.createBufferSource();
    src.buffer = tp.audio;
    src.connect(ctx.destination);
    src.start(now, start, dur);
    var down = Number(tp.chart.down) || 0;
    for (var k = 0; k < beats.length; k++) {
      var b = beats[k];
      if (b < start || b >= start + dur) continue;
      metronomeClick(ctx, now + (b - start), ((k - down) % 4 + 4) % 4 === 0);
    }
    tp.src = src;
    src.onended = function () { if (tp && tp.src === src) tpStopAudition(); };
    $('#tp-audition').classList.add('on');
    tpTimer = setTimeout(tpStopAudition, (dur + 0.8) * 1000);
    nbLog('audition start=' + start.toFixed(2) + 's bpm=' + tp.chart.bpm);
  }

  function bindTempoPanel() {
    $('#tp-close').addEventListener('click', closeTempoPanel);
    $('#tp-launch').addEventListener('click', function () { tpLaunch(false); });
    $('#tp-audition').addEventListener('click', tpAudition);
    $('#tp-mul2').addEventListener('click', function () {
      if (!tp) return;
      var v = (tp.bpm != null ? tp.bpm : tp.chart.bpm) * 2;
      tp.bpm = v > 400 ? tp.bpm : Math.round(v * 100) / 100;
      if (v <= 400) tpApply();
    });
    $('#tp-div2').addEventListener('click', function () {
      if (!tp) return;
      var v = (tp.bpm != null ? tp.bpm : tp.chart.bpm) / 2;
      tp.bpm = v < 30 ? tp.bpm : Math.round(v * 100) / 100;
      if (v >= 30) tpApply();
    });
    $('#tp-early').addEventListener('click', function () { if (!tp) return; tp.phaseMs = Math.max(-300, tp.phaseMs - 10); tpApply(); });
    $('#tp-late').addEventListener('click', function () { if (!tp) return; tp.phaseMs = Math.min(300, tp.phaseMs + 10); tpApply(); });
    $('#tp-shift-half').addEventListener('click', function () { if (!tp) return; tp.half = !tp.half; tpApply(); });
    $('#tp-reset').addEventListener('click', function () { if (!tp) return; tp.bpm = null; tp.phaseMs = 0; tp.half = false; tpApply(); });
    // 难度：两档，切换后约 0.3s 重新出谱面（不重做分析）
    function setDiff(d) { if (!tp || tp.diff === d) return; tp.diff = d; rememberDiff(d); tpApply(); }
    $('#tp-diff-normal').addEventListener('click', function () { setDiff('normal'); });
    $('#tp-diff-hard').addEventListener('click', function () { setDiff('hard'); });
    // 自动演示：点一下就用当前难度、当前调拍自动打一遍（一次性的，不影响「开始对局」）
    $('#tp-autoplay').addEventListener('click', function () { tpLaunch(true); });

    // 设置里的开关：写谱后是否弹出调拍面板
    var sw = $('#sw-tempo-panel');
    sw.classList.toggle('on', tempoPanelEnabled());
    sw.addEventListener('click', function () {
      var on = !tempoPanelEnabled();
      try { localStorage.setItem(TEMPO_PANEL_KEY, on ? '1' : '0'); } catch (e) { /* 忽略 */ }
      sw.classList.toggle('on', on);
      toast(on ? '写谱后会先调拍再进对局' : '写谱后直接进对局');
    });
  }

  function nbLog(msg) {
    try { if (window.NbNative && typeof NbNative.log === 'function') NbNative.log(String(msg)); } catch (x) {}
  }

  function setJob(job, phase, value, label) {
    job.phase = phase;
    nbLog('writeChart ' + job.track.id + ' phase=' + phase + ' label=' + label);
    job.value = value;
    job.label = label;
    var row = $('.mr-card[data-id="' + job.track.id + '"]');
    if (!row) return;
    var barEl = row.querySelector('.mr-progress i');
    var textEl = row.querySelector('.mr-progress-text');
    var pctEl = row.querySelector('.mr-write-pct');
    var pct = Math.round(value * 100) + '%';
    if (barEl) barEl.style.width = pct;
    if (textEl) textEl.textContent = label;
    if (pctEl) pctEl.textContent = pct;
  }

  function cancelJob() {
    if (!analysisJob) return;
    if (tp) { closeTempoPanel(true); return; } // 调拍面板打开中：取消 = 关面板
    analysisJob.cancelled = true;
    if (analysisJob.abort) { try { analysisJob.abort.abort(); } catch (x) {} }
    if (analysisJob.worker) { try { analysisJob.worker.terminate(); } catch (x) {} }
    if (analysisJob.reject) {
      var rej = analysisJob.reject;
      analysisJob.reject = null;
      rej(new WriteError('已取消', 'cancelled'));
    }
  }

  async function writeChart(track, forcePanel) {
    if (analysisJob) { toast('正在生成另一首谱面，请稍候'); return; }
    // 保护：没有拿到歌曲（搜索超时 / 结果为空）时不要进写谱，否则任务会卡在「准备获取音频」
    if (!track || !track.id) { toast('没有拿到歌曲信息，请重新搜索'); return; }
    if (!window.QQApi) { toast('QQ 模块未就绪'); return; }
    if (!window.PulseAnalysis) {
      mrState[track.id] = 'idle';
      toast('扒谱引擎未就绪');
      return;
    }

    var job = {
      track: track,
      worker: null,
      abort: null,
      phase: 'url',
      value: 0,
      label: '准备获取音频',
      cancelled: false
    };
    analysisJob = job;
    mrState[track.id] = 'writing';
    renderMr();

    var bytes = null;
    var audioBuffer = null;
    var handedOff = false;
    try {
      // 1. 取播放直链（未登录 / 非 VIP 匿名 vkey 回空 url）
      setJob(job, 'url', 0.05, '获取播放地址');
      var info = await window.QQApi.songUrl(track);
      if (!info || !info.url) {
        var reason = (info && info.reason) || (info && info.error) || 'no_url';
        if (reason === 'login_required' || reason === 'paid_required' || track.vip) {
          throw new WriteError('需要登录 QQ 音乐（VIP 曲需会员）', 'login_required');
        }
        throw new WriteError('曲目暂不可取流：' + ((info && info.message) || reason), 'no_url');
      }

      // 2. 经代理取整段音频（可取消）
      setJob(job, 'download', 0.12, '下载音频');
      var ctrl = new AbortController();
      job.abort = ctrl;
      bytes = await fetchAudioBytes(info.url, ctrl.signal);

      // 3. 解码为 AudioBuffer
      setJob(job, 'decode', 0.30, '解码音频');
      var ctx = getAnalysisCtx();
      nbLog('decode start bytes=' + bytes.byteLength + ' sr=' + ctx.sampleRate);
      try {
        var decodePromise = ctx.decodeAudioData(bytes.slice(0));
        var decodeTimeout = new Promise(function (_, rej) {
          setTimeout(function () { rej(new Error('decode timeout 90s')); }, 90000);
        });
        audioBuffer = await Promise.race([decodePromise, decodeTimeout]);
        nbLog('decode ok dur=' + audioBuffer.duration + ' sr=' + audioBuffer.sampleRate + ' ch=' + audioBuffer.numberOfChannels);
      } catch (de) {
        throw new WriteError((de && de.message) || 'decode failed', 'decode');
      }
      bytes = null; // 立即释放字节副本

      // 4. 歌词（尽力而为，失败不阻断）
      var lyrics = null;
      try {
        var lrc = await window.QQApi.lyric(track);
        nbLog('lyric ok len=' + (lrc ? String(lrc).length : 0));
        lyrics = parseLrc(lrc);
        nbLog('lyric parsed lines=' + (lyrics ? lyrics.length : 0));
      } catch (e) { lyrics = null; nbLog('lyric failed ' + (e && e.message)); }

      // 5. Worker 扒谱
      setJob(job, 'analyze', 0.42, '频谱分析');
      nbLog('toMono start');
      var mono = window.PulseAnalysis.toMono(audioBuffer);
      nbLog('toMono done len=' + mono.length);
      var chart = await analyzeWithWorker(mono, audioBuffer.sampleRate, defaultDiff(), lyrics, function (v, label) {
        setJob(job, 'analyze', 0.42 + v * 0.5, label || '生成谱面');
      }, job);
      mono = null;

      // 6. 调拍面板（设置里可关）：显示 BPM / 对拍率，可选难度，可 ×2 ÷2、调相位、试听后再进对局
      if (tempoPanelEnabled() || forcePanel) {
        setJob(job, 'done', 1, '请确认拍子');
        openTempoPanel({ track: track, audio: audioBuffer, worker: job.worker, chart: chart, job: job, url: info.url, diff: chart.difficulty || defaultDiff() });
        handedOff = true; // worker / audioBuffer 的所有权交给调拍面板，由它负责释放
        return;
      }

      // 7. 构建 RPE 谱面包字符串
      setJob(job, 'build', 0.94, '打包谱面');
      if (!window.PezBuild) throw new WriteError('谱面构建模块未就绪', 'engine');
      var d0 = chart.difficulty || defaultDiff();
      var bundle = window.PezBuild.build(chart, metaForTrack(track, d0));

      // 8. 交原生：内嵌 Phira 内核开局（NbBridge.launchPhiraPez，embedded 默认开启）
      mrBundle[track.id] = { bundle: bundle, audioUrl: info.url, diff: d0 };
      launchPezBundle(track, bundle, info.url, d0);

      mrState[track.id] = 'ready';
      setJob(job, 'done', 1, '谱面已生成');
      toast('谱面已生成');
    } catch (e) {
      if (job.cancelled) {
        mrState[track.id] = 'idle';
      } else if (e && e.code === 'login_required') {
        mrState[track.id] = 'login';
        toast(e.message);
      } else {
        mrState[track.id] = 'idle';
        nbLog('writeChart failed phase=' + job.phase + ' code=' + (e && e.code) + ' : ' + (e && (e.message || e.stack) || e));
        toast(classifyError(e));
      }
    } finally {
      // 调拍面板接管了 worker / audioBuffer，由它在开局或取消时释放
      if (!handedOff) {
        if (job.worker) { try { job.worker.terminate(); } catch (x) {} }
        audioBuffer = null;
        analysisJob = null;
        renderMr();
      }
      if (bytes) bytes = null;
    }
  }

  function onMrAction(t) {
    var state = mrState[t.id] || 'idle';

    if (state === 'ready') {
      // 谱面已生成过：直接用上次的结果再开一局，不重新分析。
      var saved = mrBundle[t.id];
      if (saved) {
        // V34：重放前先刷新直链（旧 vkey 可能已过期）
        refreshAudioUrl(t, saved.audioUrl, function (url) {
          saved.audioUrl = url;
          launchPezBundle(t, saved.bundle, url, saved.diff);
        });
      } else {
        mrState[t.id] = 'idle';
        writeChart(t);
      }
      return;
    }
    if (state === 'writing') return;
    if (state === 'login') { qqLogin(); return; }

    writeChart(t);
  }

  /* ---------------- L2A PHIRA 数据层 ---------------- */

  function mapChart(c) {
    var tag = levelTag(c.level);
    return {
      id: c.id,
      title: c.name || '未命名谱面',
      artist: c.composer || c.charter || '',
      level: c.level || '',
      tag: tag,
      illustration: c.illustration || '',
      file: c.file || '',
      online: true
    };
  }

  async function httpJson(url) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, FETCH_TIMEOUT_MS);
    try {
      var res = await fetch(url, { signal: ctrl.signal, headers: { Accept: '*/*' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchPhira(query) {
    var qs = new URLSearchParams();
    if (query) qs.set('search', query);
    qs.set('page', '1');
    qs.set('pageNum', query ? '20' : '24');
    var path = PHIRA_API.list + '?' + qs.toString();

    var lastErr = null;
    var bases = [PHIRA_API.base, PHIRA_API.mirror];
    for (var i = 0; i < bases.length; i++) {
      try {
        var json = await httpJson(bases[i] + path);
        var results = Array.isArray(json.results) ? json.results : [];
        return results.map(mapChart);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('phira api unavailable');
  }

  async function loadPhira() {
    // 「已下载」视图只读本地目录，不联网
    if (phiraDiff === 'DL') {
      phiraLoading = false;
      renderPhira();
      return;
    }
    phiraLoading = true;
    renderPhira();
    try {
      var online = await fetchPhira(phiraQuery);
      if (online.length) {
        phiraList = online;
        phiraSource = 'online';
      } else {
        phiraList = PHIRA_OFFLINE;
        phiraSource = 'offline';
      }
    } catch (e) {
      phiraList = PHIRA_OFFLINE;
      phiraSource = 'offline';
    }
    phiraLoading = false;
    renderPhira();
  }

  /* 下载谱面包占位：TODO(第二阶段) 用 chart.file 直连下载 pez，
     本轮只跑进度动画，不发真实下载请求。 */
  function downloadChart(chart) {
    // var url = chart.file; // https://phira.5wyxi.com/files/<id>
  }

  /* ---------------- L2A PHIRA 渲染 ---------------- */

  function phiraMatches(t) {
    if (phiraDiff !== 'all') {
      if (t.online) {
        if (t.tag !== phiraDiff) return false;
      } else if (!t.diffs.some(function (d) { return d.tag === phiraDiff; })) {
        return false;
      }
    }
    if (phiraQuery) {
      var q = phiraQuery.toLowerCase();
      if ((t.title || '').toLowerCase().indexOf(q) < 0 && (t.artist || '').toLowerCase().indexOf(q) < 0) return false;
    }
    return true;
  }

  /* ---------------- 已下载谱面 ---------------- */

  function refreshDownloaded() {
    if (!(hasNative && NbNative && typeof NbNative.listCharts === 'function')) return;
    try {
      var arr = JSON.parse(NbNative.listCharts() || '[]');
      var next = {};
      var order = [];
      (Array.isArray(arr) ? arr : []).forEach(function (c) {
        if (!c || !c.key) return;
        next[c.key] = c;
        order.push(c.key);
      });
      // 最近下载/游玩的排前面
      order.sort(function (a, b) { return (next[b].time || 0) - (next[a].time || 0); });
      phiraDownloaded = next;
      phiraDlOrder = order;
    } catch (e) {
      phiraDownloaded = {};
      phiraDlOrder = [];
    }
  }

  function pezUrlOf(t) {
    var file = t && t.file;
    if (!file) return '';
    return /^https?:\/\//i.test(file) ? file : ('https://phira.5wyxi.com/files/' + file);
  }

  function cachedChartKey(t) {
    if (!(hasNative && NbNative && typeof NbNative.chartKeyFor === 'function')) return '';
    var url = pezUrlOf(t);
    if (!url) return '';
    try { return NbNative.chartKeyFor(url) || ''; } catch (e) { return ''; }
  }

  function launchDownloaded(c) {
    if (!(hasNative && NbNative && typeof NbNative.launchChart === 'function')) {
      toast('对局能力未就绪');
      return;
    }
    nbBeginChart(c.url ? 'pez:' + c.url : 'key:' + c.key, c.name, c.level, function () { launchDownloaded(c); });
    NbNative.launchChart(c.key, false, '[]', c.name || '');
  }

  function fmtMB(bytes) {
    var mb = (Number(bytes) || 0) / 1048576;
    return (mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)) + ' MB';
  }

  // 内核启动时发现本地目录已不存在 → 从列表移除
  window.__nbChartGone = function (key) {
    launchLockUntil = 0; // V36：开局没成，释放软锁
    hideLoading(); // V37
    if (key && phiraDownloaded[key]) {
      delete phiraDownloaded[key];
      phiraDlOrder = phiraDlOrder.filter(function (k) { return k !== key; });
      renderPhira();
    }
  };

  function renderDownloaded(box) {
    var q = (phiraQuery || '').toLowerCase();
    var items = phiraDlOrder.map(function (k) { return phiraDownloaded[k]; }).filter(function (c) {
      if (!q) return true;
      return ((c.name || '') + ' ' + (c.composer || '') + ' ' + (c.charter || '')).toLowerCase().indexOf(q) >= 0;
    });
    var statusLine = $('#phira-status');
    if (statusLine) {
      var total = 0;
      items.forEach(function (c) { total += Number(c.size) || 0; });
      statusLine.textContent = items.length
        ? ('已下载 · ' + items.length + ' 首 · ' + fmtMB(total) + '（点击直接开局，右上角可删除）')
        : '';
    }
    if (!items.length) {
      var empty = document.createElement('div');
      empty.className = 'phira-empty';
      empty.textContent = q ? '没有匹配的已下载谱面' : '还没有已下载的谱面。在「全部 / EZ / HD / IN」里点过的在线谱面会自动保存到这里。';
      box.appendChild(empty);
      return;
    }
    items.forEach(function (c) {
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'phira-card';

      var cover = document.createElement('div');
      cover.className = 'phira-cover';
      cover.style.cssText = coverStyle(220);
      var letter = document.createElement('span');
      letter.className = 'cover-letter';
      letter.textContent = firstLetter(c.name);
      cover.appendChild(letter);
      if (c.cover) {
        var img = document.createElement('img');
        img.alt = '';
        img.src = c.cover;
        img.addEventListener('error', function () { img.remove(); });
        img.addEventListener('load', function () { letter.remove(); });
        cover.appendChild(img);
      }

      var del = document.createElement('span');
      del.className = 'phira-del';
      del.setAttribute('role', 'button');
      del.textContent = '删除';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        e.preventDefault();
        if (!del.classList.contains('confirm')) {
          del.classList.add('confirm');
          del.textContent = '确认删除';
          setTimeout(function () { del.classList.remove('confirm'); del.textContent = '删除'; }, 3000);
          return;
        }
        try { NbNative.deleteChart(c.key); } catch (err) { /* 忽略 */ }
        delete phiraDownloaded[c.key];
        phiraDlOrder = phiraDlOrder.filter(function (k) { return k !== c.key; });
        toast('已删除：' + (c.name || ''));
        renderPhira();
      });
      cover.appendChild(del);

      var meta = document.createElement('div');
      meta.className = 'phira-meta';
      var title = document.createElement('div');
      title.className = 'phira-title';
      title.textContent = c.name || c.key;
      var artist = document.createElement('div');
      artist.className = 'phira-artist';
      artist.textContent = c.composer || '';
      var metaRow = document.createElement('div');
      metaRow.className = 'phira-diffs';
      var diffs = document.createElement('div');
      diffs.className = 'phira-diffs';
      var tag = document.createElement('span');
      tag.className = 'diff-tag';
      tag.textContent = c.level || '—';
      diffs.appendChild(tag);
      var badge = document.createElement('span');
      badge.className = 'mr-badge-mock phira-src dl';
      badge.textContent = '本地';
      metaRow.appendChild(diffs);
      metaRow.appendChild(badge);
      var size = document.createElement('div');
      size.className = 'phira-dl-size';
      size.textContent = fmtMB(c.size) + (c.charter ? (' · 谱师 ' + c.charter) : '');
      meta.appendChild(title); meta.appendChild(artist); meta.appendChild(metaRow); meta.appendChild(size);

      card.appendChild(cover); card.appendChild(meta);
      card.addEventListener('click', function () { launchDownloaded(c); });
      box.appendChild(card);
    });
  }

  function renderPhira() {
    refreshDownloaded();
    var box = $('#phira-grid');
    box.innerHTML = '';

    if (phiraLoading) {
      for (var i = 0; i < 10; i++) {
        var sk = document.createElement('div');
        sk.className = 'phira-card sk';
        sk.innerHTML =
          '<div class="phira-cover"></div>' +
          '<div class="phira-meta">' +
          '<div class="phira-skel-line sk-w60"></div>' +
          '<div class="phira-skel-line sk-w40"></div>' +
          '</div>';
        box.appendChild(sk);
      }
      return;
    }

    if (phiraDiff === 'DL') {
      renderDownloaded(box);
      return;
    }

    var list = phiraList.filter(phiraMatches);

    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'phira-empty';
      empty.textContent = '没有匹配的谱面';
      box.appendChild(empty);
      return;
    }

    var statusLine = $('#phira-status');
    if (statusLine) statusLine.textContent = phiraSource === 'online'
      ? ('曲库 · 在线（' + list.length + ' 首）')
      : '内置曲目（离线）';

    list.forEach(function (t) {
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'phira-card';

      var cover = document.createElement('div');
      cover.className = 'phira-cover';
      cover.style.cssText = coverStyle(t.hue || 220);

      var letter = document.createElement('span');
      letter.className = 'cover-letter';
      letter.textContent = firstLetter(t.title);
      cover.appendChild(letter);

      if (t.illustration) {
        var img = document.createElement('img');
        img.alt = '';
        img.src = t.illustration;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.addEventListener('error', function () { img.remove(); });
        img.addEventListener('load', function () { letter.remove(); });
        cover.appendChild(img);
      }

      var bar = document.createElement('div');
      bar.className = 'phira-progress';
      bar.innerHTML = '<i></i>';
      cover.appendChild(bar);

      var meta = document.createElement('div');
      meta.className = 'phira-meta';
      var title = document.createElement('div');
      title.className = 'phira-title';
      title.textContent = t.title;
      var artist = document.createElement('div');
      artist.className = 'phira-artist';
      artist.textContent = t.artist;

      var metaRow = document.createElement('div');
      metaRow.className = 'phira-diffs';
      var diffs = document.createElement('div');
      diffs.className = 'phira-diffs';
      if (t.online) {
        var tag = document.createElement('span');
        tag.className = 'diff-tag';
        tag.textContent = t.level || '—';
        diffs.appendChild(tag);
      } else {
        t.diffs.forEach(function (d) {
          var tag2 = document.createElement('span');
          tag2.className = 'diff-tag';
          tag2.textContent = d.label;
          diffs.appendChild(tag2);
        });
      }
      var cachedKey = t.online ? cachedChartKey(t) : '';
      var badge = document.createElement('span');
      badge.className = 'mr-badge-mock phira-src' + (cachedKey ? ' dl' : '');
      badge.textContent = cachedKey ? '已下载' : (t.online ? '在线' : '内置');
      metaRow.appendChild(diffs);
      metaRow.appendChild(badge);

      meta.appendChild(title); meta.appendChild(artist); meta.appendChild(metaRow);

      card.appendChild(cover); card.appendChild(meta);
      card.addEventListener('click', function () { onPhiraPick(t, bar, cachedKey); });
      box.appendChild(card);
    });
  }

  function onPhiraPick(t, bar, cachedKey) {
    if (!(hasNative && NbNative && typeof NbNative.launch === 'function')) {
      toast('对局能力未就绪');
      return;
    }
    // 已下载的谱面：不联网、不跑假进度，直接用本地目录开局
    if (cachedKey && typeof NbNative.launchChart === 'function') {
      if (!tryLaunchLock()) return;
      showLoading('进入对局…'); // V37
      nbBeginChart('pez:' + pezUrlOf(t), t.title, t.level, function () { onPhiraPick(t, bar, cachedKey); });
      NbNative.launchChart(cachedKey, false, '[]', t.title || '');
      return;
    }
    // V38：点击瞬间弹加载遮罩并后台静默下载，完成后自动开局
    // （不再先跑 3~5s 假进度动画才弹遮罩）。
    launchOnlineChart(t);
  }

  /* 在线谱面 → pez 直链 → 原生下载解包 → 内嵌内核开局 */
  async function launchOnlineChart(t) {
    try {
      if (!tryLaunchLock()) return;
      showLoading('正在准备谱面…'); // V37：遮罩挡输入直到对局结束/失败
      var file = t.file;
      if (!file) {
        var detail = await httpJson(PHIRA_API.base + '/chart/' + encodeURIComponent(t.id));
        file = detail && detail.file;
      }
      if (!file) throw new Error('谱面文件信息缺失');
      // 接口的 file 字段通常已是完整直链；只有纯 UUID 时才拼前缀。
      var pezUrl = /^https?:\/\//i.test(file) ? file : ('https://phira.5wyxi.com/files/' + file);
      nbBeginChart('pez:' + pezUrl, t.title, t.level, function () { launchOnlineChart(t); });
      var key = cachedChartKey({ file: pezUrl });
      if (key && typeof NbNative.launchChart === 'function') {
        // 下载过的谱面本地还在：直接开局
        showLoading('进入对局…'); // V37
        NbNative.launchChart(key, false, '[]', t.title || '');
        return;
      }
      showLoading('正在下载谱面，完成后自动开局…'); // V37
      nbFirstLaunch = { pezUrl: pezUrl, title: t.title || '', retried: false };
      NbNative.launch(pezUrl, false, '[]', t.title || '');
    } catch (e) {
      hideLoading(); // V37
      toast('获取谱面失败：' + (e && e.message ? e.message : e));
    }
  }

  /* 细进度条假动画 0 → 100%（在线卡片占位，真实下载接第二阶段） */
  function runFakeProgress(barEl, done) {
    var w = 0;
    barEl.parentElement.classList.add('on');
    var timer = setInterval(function () {
      w += Math.random() * 14;
      if (w >= 100) {
        w = 100;
        clearInterval(timer);
        setTimeout(function () { barEl.parentElement.classList.remove('on'); done && done(); }, 240);
      }
      barEl.style.width = w + '%';
    }, 160);
  }

  /* ---------------- 画面切换 ---------------- */
  var home = $('#scr-home');
  var screens = { home: home, phira: $('#scr-phira'), mineradio: $('#scr-mineradio') };

  function activate(id) {
    Object.keys(screens).forEach(function (k) { screens[k].classList.toggle('is-active', k === id); });
  }

  function goTo(id) {
    if (id === 'home') { activate('home'); return; }
    // L1 → L2：卡片放大 + 背景模糊淡出，240ms cubic-bezier(.2,.8,.2,1)
    home.classList.add('leaving');
    setTimeout(function () {
      home.classList.remove('is-active');
      screens[id].classList.add('is-active');
      home.classList.remove('leaving');
    }, 240);
  }

  function goBack() {
    var target = $('.scr.is-active');
    if (target) target.classList.remove('is-active');
    home.classList.add('is-active');
    home.classList.remove('leaving');
  }

  /* ---------------- 事件接线 ---------------- */
  function bindEvents() {
    bindTempoPanel();
    // 入口卡片
    $$('.entry-card').forEach(function (card) {
      card.addEventListener('click', function () { goTo(card.dataset.goto); });
    });

    // 返回
    $$('[data-back]').forEach(function (b) { b.addEventListener('click', goBack); });

    // 结算界面按钮
    $('#rs-close').addEventListener('click', hideResult);
    $('#rs-retry').addEventListener('click', function () {
      var fn = nbRetry;
      hideResult();
      if (fn) fn();
    });

    // PHIRA 搜索（300ms debounce）/ 难度筛选
    var phiraInput = $('#phira-search');
    var debounceT = 0;
    phiraInput.addEventListener('input', function () {
      phiraQuery = phiraInput.value.trim();
      clearTimeout(debounceT);
      debounceT = setTimeout(loadPhira, 300);
    });
    $$('#phira-diff button').forEach(function (b) {
      b.addEventListener('click', function () {
        phiraDiff = b.dataset.diff;
        $$('#phira-diff button').forEach(function (x) { x.classList.toggle('active', x === b); });
        renderPhira();
      });
    });

    // MINERADIO 搜索（300ms debounce，走 QQApi）
    var mrInput = $('#mineradio-search');
    var mrDebounce = 0;
    mrInput.addEventListener('input', function () {
      qqQuery = mrInput.value.trim();
      clearTimeout(mrDebounce);
      mrDebounce = setTimeout(function () { searchQq(qqQuery); }, 300);
    });

    // 列表事件委托：重试 / 写谱 / 开打 / 调拍（已生成谱面的歌重新弹出调拍面板）
    $('#mr-list').addEventListener('click', function (e) {
      var retry = e.target.closest('.js-mr-retry');
      if (retry) { searchQq(qqQuery); return; }
      var cancel = e.target.closest('.js-mr-cancel');
      if (cancel) { cancelJob(); return; }
      var retune = e.target.closest('.js-mr-retune');
      if (retune) {
        var rt = qqTracks.filter(function (t) { return String(t.id) === String(retune.dataset.id); })[0];
        if (rt) {
          if (tp) closeTempoPanel(); // 面板开着时点别的歌的调拍：先收面板
          writeChart(rt, true);
        }
        return;
      }
      var btn = e.target.closest('.mr-btn');
      if (!btn) return;
      var track = qqTracks.filter(function (t) { return String(t.id) === String(btn.dataset.id); })[0];
      if (track) onMrAction(track);
    });

    // QQ 登录 / 退出
    $('#btn-qq-login').addEventListener('click', qqLogin);
    $('#btn-qq-logout').addEventListener('click', qqLogout);

    // AI 写谱胶囊：引导到卡片上的写谱按钮
    $('#btn-ai-write').addEventListener('click', function () {
      if (!qqTracks.length) toast('先搜索并选一首歌');
      else toast('在卡片上点「写谱」开始');
    });

    // 齿轮：单击打开设置浮层；连点 7 次（1.5s 内）改为打开原生诊断（不弹提示）
    var gearTaps = 0, gearTimer = 0;
    $('#btn-settings').addEventListener('click', function () {
      gearTaps++;
      clearTimeout(gearTimer);
      gearTimer = setTimeout(function () { gearTaps = 0; }, 1500);
      if (gearTaps >= 7) {
        gearTaps = 0;
        clearTimeout(gearTimer);
        if (window.NbNative && typeof window.NbNative.openDiag === 'function') {
          try { window.NbNative.openDiag(); } catch (e) { /* 静默：桥未就绪时不提示 */ }
        }
        return;
      }
      $('#ov-settings').classList.add('show');
    });
    $$('[data-close="ov-settings"]').forEach(function (b) {
      b.addEventListener('click', function () { $('#ov-settings').classList.remove('show'); });
    });
    $('#ov-settings').addEventListener('click', function (e) {
      if (e.target === this) this.classList.remove('show');
    });
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    bindEvents();

    // 背景粒子星云（纯渲染，无音频/设置面板依赖）；暴露实例供无头性能测试读取 stats
    var fxCanvas = $('#bg-particles');
    if (fxCanvas && window.Particles) {
      window.__nbParticles = window.Particles.mount(fxCanvas, { accent: '#00F5D4', count: 1200 });
    }

    // L2B：注入 HTTP 适配器 → 恢复登录态 → 拉默认推荐
    injectHttp();
    restoreQq();
    refreshUserUI();
    searchQq('', true);

    loadPhira();

    // 无头测试钩子：暴露写谱入口与状态（生产页面不依赖）。
    window.__nbDebug = {
      writeChart: writeChart,
      tracks: function () { return qqTracks; },
      job: function () { return analysisJob; }
    };

    // 调试直进参数：?screen=phira / ?screen=mineradio（供无头截图使用）
    var params = new URLSearchParams(location.search);
    var direct = params.get('screen');
    if (direct === 'phira' || direct === 'mineradio') {
      home.classList.remove('is-active');
      screens[direct].classList.add('is-active');
    }

    // 截图模式：禁用所有过渡/动画，避免截到中间态
    if (params.get('static') === '1') {
      var kill = document.createElement('style');
      kill.textContent = '*{transition:none!important;animation:none!important}';
      document.head.appendChild(kill);
    }
  }

  init();
})();
