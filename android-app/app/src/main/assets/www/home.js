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

  /* 曲库 pez 下载进度：原生 downloadPez 每 1MB 回报一次；按 10% 档位节流 toast。
     镜像源限速 ~70KB/s，24MB 谱要数分钟，给用户明确预期。 */
  var dlLastPct = -1;
  window.__nbDownloadProgress = function (done, total) {
    try {
      if (!total) {
        toast('谱面下载中 ' + (done / 1048576).toFixed(1) + ' MB');
        return;
      }
      var pct = Math.floor(done / total * 100);
      var step = Math.floor(pct / 10) * 10;
      if (step > dlLastPct) {
        dlLastPct = step;
        toast('谱面下载中 ' + pct + '%（镜像源限速，大谱约需数分钟）');
      }
    } catch (e) { /* 静默 */ }
  };

  /* 曲库对局结束回调：NbBridge.launch 启动 PhiraActivity，结算由
     MainActivity.onActivityResult(REQUEST_PHIRA) 转到这里。
     result 为内核写的结算 JSON；error 为下载失败/看门狗超时等。 */
  window.__nbPhiraEnded = function (payload) {
    phiraLaunching = false;
    var msg;
    if (payload && payload.result) {
      try {
        // MainActivity 内嵌 result 时是对象字面量，桥报错路径给的是字符串，两种都要兼容。
        var r = typeof payload.result === 'string' ? JSON.parse(payload.result) : payload.result;
        msg = (r.completed ? '对局结束 ' : '对局中断 ') + JSON.stringify(r);
      } catch (e) { msg = '对局结束：' + JSON.stringify(payload.result); }
    } else if (payload && payload.error) {
      msg = '对局未开始：' + payload.error;
    } else {
      msg = '对局结束（无结算数据）';
    }
    try { toast(msg); } catch (e) { /* 静默 */ }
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
  var phiraQuery = '';
  var phiraList = [];
  var phiraSource = 'offline'; // 'online' | 'offline'
  var phiraLoading = false;
  var phiraLaunching = false; // 对局启动中（下载/解包/进内核），防重复点击

  var qqQuery = '';
  var qqTracks = [];
  var qqLoading = false;
  var qqError = '';
  var mrState = {}; // track id -> 'idle' | 'writing' | 'ready' | 'login'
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
    var re = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
    String(text).split(/\r?\n/).forEach(function (line) {
      var m;
      re.lastIndex = 0;
      while ((m = re.exec(line))) {
        var t = Number(m[1]) * 60 + Number(m[2]);
        var lyricText = line.replace(re, '').trim();
        if (lyricText && isFinite(t)) out.push({ t: t, text: lyricText });
      }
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

  function metaForTrack(track) {
    return {
      name: track.name || '未命名曲目',
      artist: track.artist || 'Unknown',
      charter: 'NING AI',
      level: 'HD Lv.9',
      difficulty: 9,
      diff: 'hard',
      audioFile: 'song.mp3',
      coverFile: 'cover.jpg',
      chartFile: 'chart.json',
      tags: ['ai-generated', 'ning-beat'],
      intro: 'NING Beat AI 生成谱面'
    };
  }

  function launchPezBundle(track, bundle, audioUrl) {
    var payload = {
      reqId: 'pez' + Date.now(),
      title: track.name || '',
      artist: track.artist || '',
      level: 'HD Lv.9',
      difficulty: 'hard',
      chartJson: bundle.chartJson,
      infoYml: bundle.infoYml,
      audioUrl: audioUrl || '',
      coverUrl: track.cover || ''
    };
    if (hasNative && NbNative && typeof NbNative.launchPhiraPez === 'function') {
      try { NbNative.launchPhiraPez(JSON.stringify(payload)); }
      catch (e) { toast('原生打包调用失败：' + e.message); }
    } else {
      // 桌面/无头无原生桥：谱面已在内存生成，对局能力待原生接入
      toast('谱面已生成，对局能力未就绪');
    }
  }

  function setJob(job, phase, value, label) {
    job.phase = phase;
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
    analysisJob.cancelled = true;
    if (analysisJob.abort) { try { analysisJob.abort.abort(); } catch (x) {} }
    if (analysisJob.worker) { try { analysisJob.worker.terminate(); } catch (x) {} }
    if (analysisJob.reject) {
      var rej = analysisJob.reject;
      analysisJob.reject = null;
      rej(new WriteError('已取消', 'cancelled'));
    }
  }

  async function writeChart(track) {
    if (analysisJob) { toast('正在生成另一首谱面，请稍候'); return; }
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
      try {
        audioBuffer = await ctx.decodeAudioData(bytes.slice(0));
      } catch (de) {
        throw new WriteError((de && de.message) || 'decode failed', 'decode');
      }
      bytes = null; // 立即释放字节副本

      // 4. 歌词（尽力而为，失败不阻断）
      var lyrics = null;
      try {
        var lrc = await window.QQApi.lyric(track);
        lyrics = parseLrc(lrc);
      } catch (e) { lyrics = null; }

      // 5. Worker 扒谱
      setJob(job, 'analyze', 0.42, '频谱分析');
      var mono = window.PulseAnalysis.toMono(audioBuffer);
      var chart = await analyzeWithWorker(mono, audioBuffer.sampleRate, 'hard', lyrics, function (v, label) {
        setJob(job, 'analyze', 0.42 + v * 0.5, label || '生成谱面');
      }, job);
      mono = null;

      // 6. 构建 RPE 谱面包字符串
      setJob(job, 'build', 0.94, '打包谱面');
      if (!window.PezBuild) throw new WriteError('谱面构建模块未就绪', 'engine');
      var bundle = window.PezBuild.build(chart, metaForTrack(track));

      // 7. 交原生打包 / 导入 Phira
      launchPezBundle(track, bundle, info.url);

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
        toast(classifyError(e));
      }
    } finally {
      if (job.worker) { try { job.worker.terminate(); } catch (x) {} }
      if (bytes) bytes = null;
      audioBuffer = null;
      analysisJob = null;
      renderMr();
    }
  }

  function onMrAction(t) {
    var state = mrState[t.id] || 'idle';

    if (state === 'ready') {
      toast('对局待接入');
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

  /* 曲库真实链路：chart.file 直连 pez（如 https://phira.5wyxi.com/files/<id>），
     交给原生 NbBridge.launch 下载 → 解包 → 启动 PhiraActivity 对局。
     下载进度仍用细进度条动画示意（原生未提供进度事件），完成回调不再发假提示。 */
  function downloadChart(chart, barEl) {
    if (barEl) runFakeProgress(barEl.querySelector('i'), function () {});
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

  function renderPhira() {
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
      var badge = document.createElement('span');
      badge.className = 'mr-badge-mock phira-src';
      badge.textContent = t.online ? '在线' : '内置';
      metaRow.appendChild(diffs);
      metaRow.appendChild(badge);

      meta.appendChild(title); meta.appendChild(artist); meta.appendChild(metaRow);

      card.appendChild(cover); card.appendChild(meta);
      card.addEventListener('click', function () { onPhiraPick(t, bar); });
      box.appendChild(card);
    });
  }

  function onPhiraPick(t, bar) {
    if (phiraLaunching) {
      toast('已有对局在准备中，请稍候');
      return;
    }
    if (!t.file) {
      // 内置离线曲目没有 pez 直链，暂不能打；提示走测试对局 / MINERADIO。
      toast('内置曲目未接入对局：请用诊断页「测试对局」或 MINERADIO 写谱');
      return;
    }
    if (!(hasNative && NbNative && typeof NbNative.launch === 'function')) {
      toast('曲库对局仅手机 App 内可用（未检测到原生桥）');
      return;
    }
    phiraLaunching = true;
    dlLastPct = -1;
    toast('谱面下载中：' + t.title);
    try {
      NbNative.launch(t.file, false, '[]', t.title || '');
      downloadChart(t, bar); // 进度条动画（原生无进度事件，仅示意）
    } catch (e) {
      phiraLaunching = false;
      toast('启动对局失败：' + (e && e.message ? e.message : e));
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
    // 入口卡片
    $$('.entry-card').forEach(function (card) {
      card.addEventListener('click', function () { goTo(card.dataset.goto); });
    });

    // 返回
    $$('[data-back]').forEach(function (b) { b.addEventListener('click', goBack); });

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

    // 列表事件委托：重试 / 写谱 / 开打
    $('#mr-list').addEventListener('click', function (e) {
      var retry = e.target.closest('.js-mr-retry');
      if (retry) { searchQq(qqQuery); return; }
      var cancel = e.target.closest('.js-mr-cancel');
      if (cancel) { cancelJob(); return; }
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

    // 齿轮：连点 7 次 → 原生诊断入口（1.5s 无输入重置，不弹任何提示）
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
      }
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
