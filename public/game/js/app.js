/* =====================================================================
   PULSE 应用层：界面、搜索、谱面生成、对局流程、设置与记录
   ===================================================================== */
(function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  /* 手机壳 WebView 环境：由 android-bridge.js 注入 NbNative / nb-android 类。
     桌面 Electron 下两者都不存在，走原桌面流程。 */
  function isMobileShell() {
    return (typeof window !== 'undefined' && !!window.NbNative)
      || (typeof document !== 'undefined' && !!document.documentElement
        && document.documentElement.classList.contains('nb-android'));
  }

  const DIFF_NAME = { normal: '普通', hard: '困难' };
  const KEYS_TEXT = { normal: 'PHIRA', hard: 'PHIRA' };

  const state = {
    view: 'home',
    source: 'netease',
    results: [],
    local: [],
    current: null,
    difficulty: 'normal',
    buffer: null,
    lyrics: [],
    chart: null,
    loadingAudio: false,
    records: [],
    settings: {
      offset: 0, speed: 1.3, strict: 'normal', brightness: 70, sfx: true, fail: true,
      volMusic: 0.9, volSfx: 0.8, sfxStyle: 'minimal',
      fps: 120, fullscreen: false, resolution: '1440x900',
      accent: '#00F5D4', bgMode: 'particles', pDensity: 1, pSpeed: 1,
      // AI 模型写谱（ChartNet 神经网络推理）：默认开，失败自动回退普通生成
      mlChart: true,
      // 全自动打谱：开启后无需操作，Phira 判定内核自动完美触发
      autoplay: false,
      keys2: 'dk', keys4: 'dfjk', keys6: 'sdfjkl',
      // 手机联机（局域网）：enabled / port / pairCode 持久化在同一 settings 文件
      lan: { enabled: false, port: 23333, pairCode: '' },
    },
    loggedIn: false,
    account: null,
    // 我的歌单
    mineProv: 'netease',
    minePlaylists: [],
    mineTracks: [],
    minePl: null,
  };

  let audioCtx = null;
  let worker = null;
  let bgfx = null;

  /* ---------------- 基础工具 ---------------- */
  function fmtTime(s) {
    s = Math.max(0, Math.round(s || 0));
    const m = Math.floor(s / 60);
    const ss = s % 60;
    return m + ':' + (ss < 10 ? '0' : '') + ss;
  }
  let toastT = 0;
  function toast(msg, ms) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => el.classList.remove('show'), ms || 2400);
  }
  function fmtNum(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  function getCtx() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }

  /* ---------------- 视图切换 ---------------- */
  function setView(v) {
    state.view = v;
    $$('.view').forEach((el) => el.classList.remove('is-active'));
    const el = $('#view-' + v);
    if (el) el.classList.add('is-active');
    $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
    const particles = (state.settings.bgMode || 'particles') === 'particles';
    if (v === 'mine') loadMyPlaylists();
    if (v === 'game') {
      document.body.classList.add('in-game');
      if (bgfx) bgfx.stop();
      // 主界面的自定义视频在游戏里不可见，暂停以免浪费解码性能
      const hv = $('#fx-custom video'); if (hv) hv.pause();
    } else {
      document.body.classList.remove('in-game');
      if (bgfx && particles) bgfx.start(); else if (bgfx) bgfx.stop();
      const hv = $('#fx-custom video'); if (hv) hv.play().catch(() => {});
    }
  }

  /* ---------------- 设置 ---------------- */
  async function loadSettings() {
    let saved = null;
    try {
      const r = await window.pulse.settings.get();
      if (r && r.ok && r.data) { saved = r.data; Object.assign(state.settings, r.data); }
    } catch (e) {}
    if (!state.settings.lan || typeof state.settings.lan !== 'object') {
      state.settings.lan = { enabled: false, port: 23333, pairCode: '' };
    } else {
      state.settings.lan = Object.assign({ enabled: false, port: 23333, pairCode: '' }, state.settings.lan);
    }
    // 旧版 sfx 布尔 → 新版音效风格
    if (!state.settings.sfxStyle) state.settings.sfxStyle = state.settings.sfx === false ? 'off' : 'minimal';
    state.settings.sfx = state.settings.sfxStyle !== 'off';
    // v1.5.3：AI 模型写谱默认开（老配置文件没有该字段时补默认值）
    if (saved && saved.mlChart === undefined) { state.settings.mlChart = true; saveSettings(); }
    applySettingsUI();
  }
  function saveSettings() {
    if (window.pulse) window.pulse.settings.set(state.settings);
  }
  function applySettingsUI() {
    $('#set-offset').textContent = state.settings.offset + ' ms';
    $('#set-speed').value = state.settings.speed;
    $('#set-speed-v').textContent = Number(state.settings.speed).toFixed(2);
    $('#set-bright').value = state.settings.brightness;
    $('#set-bright-v').textContent = state.settings.brightness;
    $$('#set-strict button').forEach((b) => b.classList.toggle('active', b.dataset.v === state.settings.strict));
    $$('#set-fail button').forEach((b) => b.classList.toggle('active', (b.dataset.v === 'on') === !!state.settings.fail));
    const s = state.settings;
    const seg = (sel, val) => $$(sel + ' button').forEach((b) => b.classList.toggle('active', b.dataset.v === String(val)));
    seg('#set-fullscreen', s.fullscreen ? 'on' : 'off');
    seg('#set-fps', s.fps);
    seg('#set-bgmode', s.bgMode);
    seg('#set-sfxstyle', s.sfxStyle || 'minimal');
    seg('#set-mlchart', s.mlChart === false ? 'off' : 'on');
    seg('#set-autoplay', s.autoplay ? 'on' : 'off');
    seg('#set-lan', s.lan && s.lan.enabled ? 'on' : 'off');
    const cbn = $('#custombg-name');
    if (cbn) cbn.textContent = s.customBg && s.customBg.name ? (s.customBg.type === 'video' ? '🎬 ' : '🖼 ') + s.customBg.name : '未设置';
    $('#set-resolution').value = s.resolution || '1440x900';
    $('#set-pdensity').value = s.pDensity;
    $('#set-pdensity-v').textContent = Number(s.pDensity).toFixed(1);
    $('#set-pspeed').value = s.pSpeed;
    $('#set-pspeed-v').textContent = Number(s.pSpeed).toFixed(1);
    $('#set-vol-music').value = s.volMusic;
    $('#set-vol-music-v').textContent = Math.round(s.volMusic * 100) + '%';
    $('#set-vol-sfx').value = s.volSfx;
    $('#set-vol-sfx-v').textContent = Math.round(s.volSfx * 100) + '%';
    $$('#set-accent button').forEach((b) => b.classList.toggle('active', b.dataset.c.toLowerCase() === String(s.accent).toLowerCase()));
    $('#set-accent-custom').value = s.accent;
  }

  /* ---------------- 主题 / 背景 ---------------- */
  function hexToRgb(hex) {
    const h = String(hex || '#00F5D4').replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    if (Number.isNaN(n)) return [0, 245, 212];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function applyTheme() {
    const rgb = hexToRgb(state.settings.accent);
    const root = document.documentElement;
    root.style.setProperty('--accent-rgb', rgb.join(','));
    root.style.setProperty('--mint', state.settings.accent);
  }
  /* ---------------- 自定义背景（图片 / 视频） ---------------- */
  function customBgSrc(bg) {
    if (!bg || !bg.path) return '';
    return 'pulse-bg://file/' + encodeURIComponent(bg.path);
  }
  function ensureCustomMedia(container, bg) {
    const src = customBgSrc(bg);
    if (!src || container.dataset.src === src) return;
    container.dataset.src = src;
    container.innerHTML = '';
    let el;
    if (bg.type === 'video') {
      el = document.createElement('video');
      el.muted = true; el.loop = true; el.autoplay = true; el.playsInline = true; el.disablePictureInPicture = true;
    } else {
      el = document.createElement('img'); el.alt = '';
    }
    el.src = src;
    container.appendChild(el);
    if (bg.type === 'video') { el.play().catch(() => {}); }
  }
  function clearCustomMedia(container) { container.dataset.src = ''; container.innerHTML = ''; }
  function applyBackground() {
    let mode = state.settings.bgMode || 'particles';
    const custom = $('#fx-custom');
    const cbg = state.settings.customBg;
    if (mode === 'custom' && !cbg) mode = 'particles';
    document.body.dataset.bg = mode;
    const aurora = $('#fx-aurora');
    const cover = $('#fx-cover');
    if (aurora) aurora.classList.toggle('on', mode === 'aurora');
    if (cover) {
      cover.classList.toggle('on', mode === 'cover');
      if (mode === 'cover') {
        const src = (player && player.track && player.track.cover) || $('#mp-cover').src || '';
        if (src) cover.style.backgroundImage = 'url("' + src + '")';
      }
    }
    if (custom) {
      custom.classList.toggle('on', mode === 'custom');
      if (mode === 'custom') ensureCustomMedia(custom, cbg); else clearCustomMedia(custom);
    }
    if (bgfx) {
      if (mode === 'particles') bgfx.start(); else bgfx.stop();
      if (bgfx.setDensity) bgfx.setDensity(state.settings.pDensity, state.settings.pSpeed);
      bgfx.setAccent && bgfx.setAccent(state.settings.accent);
    }
  }
  async function pickCustomBg(kind) {
    if (!window.pulse || !window.pulse.dialog || !window.pulse.dialog.pickBg) return toast('当前环境不支持选择文件');
    const r = await window.pulse.dialog.pickBg(kind).catch(() => null);
    if (!r || !r.ok) { if (r && r.error) toast('选择失败：' + r.error); return; }
    if (!r.data) return;
    state.settings.customBg = r.data;
    state.settings.bgMode = 'custom';
    applySettingsUI(); applyBackground(); saveSettings();
    toast('已设为' + (r.data.type === 'video' ? '视频' : '图片') + '背景：' + r.data.name, 2600);
  }
  function applyAudioVolumes() {
    if (player && player.audio) player.audio.volume = Number(state.settings.volMusic);
  }

  /* ---------------- 开场动画 ---------------- */
  function runSplash() {
    const sp = $('#splash');
    if (!sp) return;
    const logs = ['booting beat engine…', 'loading audio pipeline…', 'syncing idol note grid…', 'ready to drop the beat'];
    const logEl = $('#sp-log');
    let i = 0;
    const t = setInterval(() => {
      i += 1;
      if (i < logs.length) logEl.textContent = logs[i];
    }, 560);
    setTimeout(() => {
      clearInterval(t);
      sp.classList.add('hide');
      setTimeout(() => { sp.style.display = 'none'; }, 760);
    }, 2350);
  }


  function loadRecords() {
    try { state.records = JSON.parse(localStorage.getItem('pulse.records') || '[]'); } catch (e) { state.records = []; }
    renderRecords();
  }
  function addRecord(rec) {
    state.records.unshift(rec);
    state.records = state.records.slice(0, 30);
    localStorage.setItem('pulse.records', JSON.stringify(state.records));
    renderRecords();
  }
  function renderRecords() {
    const list = $('#record-list');
    $('#record-empty').style.display = state.records.length ? 'none' : 'block';
    list.innerHTML = '';
    state.records.forEach((r) => {
      const d = document.createElement('div');
      d.className = 'rec-row';
      d.innerHTML = `<span class="rk ${r.rank && r.rank.indexOf('S') === 0 ? 's' : ''}">${r.rank}</span>
        <div class="rt"><b></b><span></span></div>
        <span class="rv">${fmtNum(r.score)}</span>`;
      d.querySelector('b').textContent = r.name;
      d.querySelector('span').textContent = `${r.artist} · ${DIFF_NAME[r.diff] || r.diff} · ${r.acc.toFixed(2)}%`;
      list.appendChild(d);
    });
  }

  /* ---------------- 卡片 ---------------- */
  function cardEl(track, opts) {
    const o = opts || {};
    const el = document.createElement('div');
    el.className = 'rcard';
    const vip = track.fee === 1;
    const tag = track.kind === 'local'
      ? '<span class="tag">本地</span>'
      : vip ? '<span class="tag vip">VIP</span>' : '<span class="tag free">免费</span>';
    el.innerHTML = `<img class="cover" alt="" src="" />
      <div class="meta"><div class="t1"></div><div class="t2"></div></div>
      <div class="tail">${tag}<span class="dur">${fmtTime(track.duration)}</span></div>
      <div class="acts">
        <button class="rc-go" title="选这首歌打歌">开始</button>
        <button class="rc-play" title="直接听"><svg viewBox="0 0 24 24"><path d="M8 5.5 19 12 8 18.5z" fill="currentColor"/></svg></button>
      </div>`;
    el.dataset.key = track.key;
    const playBtn = el.querySelector('.rc-play');
    playBtn.onclick = (e) => {
      e.stopPropagation();
      const q = (state.view === 'local' ? state.local : state.view === 'mine' ? state.mineTracks : state.results) || [track];
      playerPlay(track, q);
    };
    const img = el.querySelector('img');
    img.src = track.cover || 'assets/cover-default.jpg';
    img.onerror = () => { img.src = 'assets/cover-default.jpg'; };
    el.querySelector('.t1').textContent = track.name;
    el.querySelector('.t2').textContent = track.artist + (track.album ? ' · ' + track.album : '');
    el.addEventListener('click', () => openSong(track));
    return el;
  }

  function renderResults(list) {
    const box = $('#result-list');
    box.innerHTML = '';
    $('#empty-state').style.display = list.length ? 'none' : 'block';
    list.forEach((t) => box.appendChild(cardEl(t)));
  }

  /* ---------------- 搜索 ---------------- */
  async function doSearch(q) {
    if (!q) return;
    $('#list-title').textContent = '搜索结果';
    $('#list-sub').textContent = '正在搜索“' + q + '”…';
    $('#result-list').innerHTML = '';
    try {
      const list = await API.search(state.source, q, 30);
      state.results = list;
      $('#list-sub').textContent = `${API.SRC_LABEL[state.source]} · ${list.length} 首`;
      renderResults(list);
      if (!list.length) toast('没有找到结果，换个关键词或音源试试');
    } catch (e) {
      $('#list-sub').textContent = '搜索失败';
      toast('搜索失败：' + e.message);
    }
  }

  /* ---------------- 选曲详情 ---------------- */
  async function openSong(track) {
    state.current = track;
    state.buffer = null;
    state.lyrics = [];
    state.chart = null;

    $('#sd-cover').src = track.cover || 'assets/cover-default.jpg';
    $('#sd-title').textContent = track.name;
    $('#sd-artist').textContent = track.artist;
    $('#sd-album').textContent = track.album || track.sourceLabel || '';
    $('#sd-duration').textContent = fmtTime(track.duration);
    $('#sd-source').textContent = track.kind === 'local' ? 'LOCAL FILE' : (API.SRC_LABEL[track.kind] || track.kind).toUpperCase();
    $('#sd-lyric').textContent = '正在读取歌词…';
    $('#sd-wave').innerHTML = '';
    $$('#diff-picker .diff-card').forEach((b) => b.classList.toggle('active', b.dataset.diff === state.difficulty));
    const kEl = $('#sdf-keys');
    if (kEl) kEl.textContent = KEYS_TEXT[state.difficulty] || 'D F J K';
    $('#btn-start').disabled = true;
    $('#btn-start').style.opacity = .5;
    $('#ov-song').classList.add('show');

    // 歌词
    loadLyrics(track).then((lines) => {
      state.lyrics = lines;
      if (lines.length) {
        $('#sd-lyric').textContent = lines.slice(0, 4).map((l) => l.text).join('\n');
      } else {
        $('#sd-lyric').textContent = '这首歌暂时没有歌词，游戏里就专心听歌吧';
      }
    });

    // 音频
    await prepareAudio(track);
  }

  async function loadLyrics(track) {
    try {
      if (track.kind === 'local') {
        if (track.lyric) return LRC.parse(track.lyric);
        if (window.pulse && track.path) {
          // 同名 .lrc 侧车文件
          const p = track.path.replace(/\.[^.]+$/, '.lrc');
          const r = await window.pulse.local.readText(p).catch(() => null);
          if (r && r.ok && r.data) return LRC.parse(r.data);
        }
        return [];
      }
      const raw = await API.lyric(track);
      return LRC.parse(raw);
    } catch (e) { return []; }
  }

  // 取音频字节（本地文件 / 在线代理），不依赖当前 UI 选中状态
  async function fetchTrackBytes(track) {
    if (track.kind === 'local') {
      const r = await window.pulse.local.readFile(track.path);
      if (!r || !r.ok) throw new Error('读取本地文件失败');
      return r.data;
    }
    const info = await API.songUrl(track);
    if (!info.url) {
      const reason = (info.restriction && info.restriction.message) || info.message || '该曲目暂时无法播放';
      throw new Error(reason);
    }
    if (info.trial) toast('会员歌曲：当前只能玩试听片段（约 30–45 秒），登录后可玩完整版', 4200);
    const bytes = await API.fetchAudio(info.url);
    track.playUrl = info.url;
    track.trial = !!info.trial;
    return bytes;
  }
  // 解码成 AudioBuffer，远程写谱与本地流程共用；不写 state.buffer
  async function decodeTrackAudio(track) {
    const bytes = await fetchTrackBytes(track);
    const ctx = getCtx();
    const buf = await ctx.decodeAudioData(bytes.slice(0));
    track.realDuration = buf.duration;
    return buf;
  }

  async function prepareAudio(track) {
    state.loadingAudio = true;
    try {
      const buf = await decodeTrackAudio(track);
      state.buffer = buf;
      // 波形
      const mono = PulseAnalysis.toMono(buf);
      const wave = PulseAnalysis.waveform(mono, 96);
      const box = $('#sd-wave');
      box.innerHTML = '';
      let mx = 0.0001;
      for (let i = 0; i < wave.length; i++) mx = Math.max(mx, wave[i]);
      for (let i = 0; i < wave.length; i++) {
        const bar = document.createElement('i');
        bar.style.height = Math.max(2, (wave[i] / mx) * 42) + 'px';
        box.appendChild(bar);
      }
      if (track.duration && Math.abs(track.duration - buf.duration) > 3) {
        $('#sd-duration').textContent = fmtTime(buf.duration);
      }
      $('#btn-start').disabled = false;
      $('#btn-start').style.opacity = 1;
      updateAiBadge(track, buf);
    } catch (e) {
      $('#sd-lyric').textContent = '无法获取音频：' + e.message;
      toast('无法播放：' + e.message, 4200);
      $('#btn-start').disabled = true;
    } finally {
      state.loadingAudio = false;
    }
  }

  /* ---------------- 谱面生成 ---------------- */
  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker('js/analysis-worker.js');
    return worker;
  }

  function analyzeChart(buffer, diff, lyrics) {
    return new Promise((resolve, reject) => {
      const w = ensureWorker();
      const mono = PulseAnalysis.toMono(buffer);
      const copy = new Float32Array(mono); // 可转移副本
      const onMsg = (ev) => {
        const d = ev.data;
        if (d.type === 'progress') {
          $('#an-fill').style.width = Math.round(d.value * 100) + '%';
          $('#an-step').textContent = d.label;
        } else if (d.type === 'done') {
          w.removeEventListener('message', onMsg);
          resolve(d.chart);
        } else if (d.type === 'error') {
          w.removeEventListener('message', onMsg);
          reject(new Error(d.message));
        }
      };
      w.addEventListener('message', onMsg);
      // 歌词只传 {t,text}，让分析器把音符踩在每行歌词的行首上
      const ly = Array.isArray(lyrics) ? lyrics.map((l) => ({ t: l.t, text: l.text })) : [];
      const msg = { type: 'analyze', mono: copy, sampleRate: buffer.sampleRate, diff, lyrics: ly };
      const transfer = [copy.buffer];
      w.postMessage(msg, transfer);
    });
  }

  // 缓存键：谱面算法版本（改算法必须 bump，否则命中旧谱）
  const CHART_VER = 'v3.6'; // v3.6：模仿 Malody 4K 进阶流谱（刚性拍格、整拍双押/半拍单押/16 分接人声、4 轨之字形）
  const chartKey = (track, buffer, diff) => `${track.key}|${diff}|${buffer.duration.toFixed(1)}|${CHART_VER}`;
  const validChart = (c) => !!(c && c.ok && c.data && c.data.notes && c.data.notes.length && c.data.version === PulseAnalysis.VERSION);

  /* ---------------- 谱面获取（AI 模型写谱优先，失败回退即时 v3） ---------------- */

  /* ---------------- AI 模型写谱（ChartNet） ---------------- */
  const ML_VER = 'ml9'; // v8：VocalNet 特征融合重训（165ch）+ 音节锚定 + 密度规划
  let mlInfoCache = null;
  async function mlChartEnabled() {
    if (state.settings.mlChart === false) return false;
    if (!(window.pulse && window.pulse.ml)) return false;
    if (mlInfoCache === null) {
      const r = await window.pulse.ml.info().catch(() => null);
      mlInfoCache = r && r.ok ? r.data : { exists: false };
      if (!mlInfoCache.exists || !mlInfoCache.python) {
        console.warn('[ml] 不可用：', mlInfoCache.exists ? '缺 Python+onnxruntime 运行时' : '缺 models/chartnet.onnx');
      }
    }
    return !!(mlInfoCache.exists && mlInfoCache.python && mlInfoCache.sidecar !== false);
  }
  async function mlGenerate(buffer, diff) {
    const mono = PulseAnalysis.toMono(buffer);
    const m = PulseAnalysis.resample(mono, buffer.sampleRate, PulseAnalysis.TARGET_SR);
    const r = await window.pulse.ml.generate({ samples: m, sr: PulseAnalysis.TARGET_SR, diff: (diff && diff.key) || diff || 'normal' });
    if (!r || !r.ok) throw new Error((r && r.error) || 'ML 推理失败');
    return r.data;
  }
  async function updateMlHint() {
    const hint = $('#ml-hint');
    if (!hint) return;
    const on = state.settings.mlChart !== false;
    if (!on) { hint.textContent = '已关闭：谱面生成走原有分析算法'; return; }
    if (!(window.pulse && window.pulse.ml)) { hint.textContent = '⚠ 仅桌面版支持 AI 模型写谱'; return; }
    const r = await window.pulse.ml.info().catch(() => null);
    const info = r && r.ok ? r.data : null;
    if (!info || !info.exists) { hint.textContent = '⚠ 缺 models/chartnet.onnx，AI 模型写谱不可用，将回退普通生成'; return; }
    hint.textContent = info.python
      ? '✓ 模型就绪（' + (info.python.includes('gpu-runtime') ? '随包运行时' : '系统 Python') + '），推理约 3–10 秒，结果走缓存'
      : '⚠ 未找到带 numpy/onnxruntime 的 Python：装好 GPU 运行库或本机 Python 后可用，否则回退普通生成';
  }
  function anProgress(pct, step, meta) {
    $('#an-fill').style.width = Math.round(Math.max(0, Math.min(1, pct)) * 100) + '%';
    if (step) $('#an-step').textContent = step;
    if (meta !== undefined) $('#an-meta').textContent = meta;
  }
  async function getChart(track, buffer, diff, onStage, lyricsOverride) {
    // 手机端：谱面由电脑端远程生成（android-bridge.js 注入 __nbRemoteChart）；桌面端没有该函数，走原流程
    if (typeof window.__nbRemoteChart === 'function') return window.__nbRemoteChart(track, diff, onStage);
    const lyrics = Array.isArray(lyricsOverride) ? lyricsOverride : state.lyrics;
    const key = chartKey(track, buffer, diff);
    const v3 = async (label) => {
      if (window.pulse) {
        const cached = await window.pulse.chart.get(key).catch(() => null);
        if (validChart(cached)) return cached.data;
      }
      if (label && onStage) onStage(0.9, label);
      const chart = await analyzeChart(buffer, diff, lyrics);
      if (window.pulse) window.pulse.chart.set(key, chart).catch(() => {});
      return chart;
    };
    // AI 模型写谱：独立缓存键，失败静默回退普通生成
    if (state.settings.mlChart !== false && (window.pulse && window.pulse.ml)) {
      const mlOk = await mlChartEnabled();
      if (mlOk) {
        const mlKey = key + '|' + ML_VER;
        if (window.pulse) {
          const mc = await window.pulse.chart.get(mlKey).catch(() => null);
          if (validChart(mc) && mc.data.ml) return mc.data;
        }
        try {
          onStage && onStage(0.12, 'AI 模型听歌写谱…');
          const chart = await mlGenerate(buffer, diff);
          if (window.pulse) window.pulse.chart.set(mlKey, chart).catch(() => {});
          onStage && onStage(0.95, 'AI 模型谱面已生成');
          return chart;
        } catch (e) {
          console.warn('[ml] 回退普通生成：', e && e.message);
        }
      }
    }
    return v3();
  }

  // 选曲页脚注：显示谱面生成方式说明
  async function updateAiBadge(track, buffer) {
    const b = $('#sdf-ai'), d = $('#sdf-ai-desc');
    if (!b || !d) return;
    if (state.settings.mlChart !== false && window.pulse && window.pulse.ml) {
      b.textContent = 'AI 模型谱面';
      d.textContent = '神经网络听歌写谱：起音贴人声 / 鼓点，推理约 3–10 秒，结果走缓存';
    } else {
      b.textContent = 'AI 谱面';
      d.textContent = '低频打鼓点、高频打碎拍，自动分配 4 / 6 轨';
    }
  }

  async function startGame() {
    const track = state.current;
    if (!track || !state.buffer) return;
    $('#ov-song').classList.remove('show');
    $('#ov-analyze').classList.add('show');
    $('#an-fill').style.width = '6%';
    $('#an-step').textContent = '解析音频波形…';
    $('#an-title').textContent = 'AI 正在听这首歌';
    $('#an-meta').textContent = `${track.name} · ${DIFF_NAME[state.difficulty]}`;
    // 频谱条
    const bars = $('#an-bars');
    if (!bars.children.length) {
      for (let i = 0; i < 40; i++) {
        const b = document.createElement('i');
        b.style.animationDelay = (i * 0.045) + 's';
        b.style.animationDuration = (0.7 + (i % 5) * 0.12) + 's';
        bars.appendChild(b);
      }
    }
    await new Promise((r) => setTimeout(r, 60));
    try {
      const t0 = performance.now();
      const onStage = (p, step, meta) => anProgress(p, step, meta);
      const chart = await getChart(track, state.buffer, state.difficulty, onStage);
      const cost = performance.now() - t0;
      state.chart = chart;
      $('#an-fill').style.width = '100%';
      $('#an-step').textContent = `${chart.stats.total} 个音符 · ${chart.bpm} BPM`;
      $('#an-meta').textContent = `谱面已生成 · ${(cost / 1000).toFixed(1)}s`;
      await new Promise((r) => setTimeout(r, 320));
      $('#ov-analyze').classList.remove('show');
      launchStage(track, chart);
    } catch (e) {
      $('#ov-analyze').classList.remove('show');
      toast('谱面生成失败：' + e.message, 4000);
    }
  }

  /* ---------------- 导入谱面：本地 .pez / RPE json / PEC，或 Phira 谱面库 ---------------------------- */
  let importedBundle = null;
  function openChartLib() {
    $('#ov-chart').classList.add('show');
    setTimeout(() => { const q = $('#chart-q'); if (q) q.focus(); }, 80);
  }
  // 旧格式谱面包解析器仍按 4 列存储；导出给 Phira 时 lane 会换算成自由 X，不涉及键位
  function importedLanes() { return 4; }

  function useImportedBundle(b) {
    if (!b || !b.audioPath) return toast('谱面包里没有音频，无法游玩', 3200);
    let chart;
    try {
      chart = window.ChartImport.parse(b, importedLanes());
    } catch (e) {
      return toast('谱面解析失败：' + e.message, 3600);
    }
    if (!chart.notes.length) return toast('这个谱面没有可游玩的音符', 3200);
    const track = {
      key: 'import|' + Date.now().toString(36),
      kind: 'local',
      path: b.audioPath,
      name: b.name || '导入谱面',
      artist: b.artist || b.charter || 'IMPORT',
      album: b.charter ? ('谱师 ' + b.charter) : 'IMPORTED CHART',
      cover: b.cover || b.remoteCover || '',
      duration: chart.duration,
      sourceLabel: 'IMPORTED',
    };
    importedBundle = b;
    state.current = track;
    state.lyrics = [];
    state.importedChart = chart;
    $('#ov-chart').classList.remove('show');
    $('#ov-song').classList.remove('show');
    toast(`已载入「${track.name}」· ${chart.stats.total} 音符 · Phira 判定`, 3000);
    prepareAudio(track).then(() => {
      if (!state.buffer) return;
      chart.duration = state.buffer.duration;
      state.chart = chart;
      pauseHomePlayer();
      launchStage(track, chart);
    });
  }

  async function importLocalChart() {
    if (!window.pulse || !window.pulse.chart || !window.pulse.chart.importFile) return toast('桌面版才能导入曲谱');
    const r = await window.pulse.chart.importFile().catch(() => null);
    if (!r) return toast('无法打开文件选择器');
    if (!r.ok) return toast('导入失败：' + (r.error || '未知错误'), 3600);
    if (!r.data) return;
    useImportedBundle(r.data);
  }

  let phiraSearching = false;
  async function searchPhiraCharts() {
    if (phiraSearching) return;
    const q = $('#chart-q').value.trim();
    if (!q) return toast('先输入曲名 / 曲师');
    const list = $('#chart-list');
    phiraSearching = true;
    list.innerHTML = '<div class="chart-empty">正在 Phira 谱面库搜索…</div>';
    try {
      const r = await window.pulse.phira.search(q);
      if (!r || !r.ok) throw new Error((r && r.error) || '搜索失败');
      if (!r.data.length) { list.innerHTML = '<div class="chart-empty">没有找到，换个曲名或曲师试试</div>'; return; }
      list.innerHTML = '';
      r.data.forEach((x) => {
        const el = document.createElement('div');
        el.className = 'citem';
        el.dataset.id = x.id;
        el.innerHTML = `<img alt="" src="${escapeHtml(x.illustration || 'assets/cover-default.jpg')}" />
          <div class="cm"><b></b><span></span></div>
          <span class="cl"></span><span class="cr"></span>`;
        el.querySelector('b').textContent = x.name || ('#' + x.id);
        el.querySelector('span').textContent = `${x.composer || '—'} · 谱师 ${x.charter || '—'}`;
        el.querySelector('.cl').textContent = x.level || ('Lv.' + x.difficulty);
        el.querySelector('.cr').textContent = '★ ' + (Math.round((x.rating || 0) * 100) / 100);
        list.appendChild(el);
      });
    } catch (e) {
      list.innerHTML = '<div class="chart-empty">搜索失败：' + escapeHtml(e.message) + '</div>';
    } finally {
      phiraSearching = false;
    }
  }

  async function importPhiraChart(id, el) {
    if (el) el.style.opacity = .45;
    toast('正在下载谱面包…', 2200);
    const r = await window.pulse.phira.import(id).catch(() => null);
    if (el) el.style.opacity = 1;
    if (!r || !r.ok) return toast('下载失败：' + ((r && r.error) || '网络错误'), 4000);
    useImportedBundle(r.data);
  }

  /* ---------------- 进入对局 ---------------- */
  /* ---------------- Phira 判定内核（嵌入当前窗口） ---------------- */
  async function phiraAudioPath(track, bufferOverride) {
    const p = track && track.path;
    if (p && /\.(mp3|wav|ogg|flac)$/i.test(p)) {
      const r = await window.pulse.local.exists(p).catch(() => null);
      if (r && r.ok && r.data) return p;
    }
    const buf = bufferOverride || state.buffer;
    if (!buf) throw new Error('音频尚未解码');
    const channels = [];
    for (let i = 0; i < buf.numberOfChannels; i++) channels.push(buf.getChannelData(i));
    const r = await window.pulse.phira.writeWav({ sampleRate: buf.sampleRate, channels });
    if (!r || !r.ok) throw new Error((r && r.error) || '音频转 WAV 失败');
    return r.data.path;
  }

  async function phiraCoverPath(track) {
    const p = track && track.cover;
    if (p && !/^(https?:|data:|blob:|pulse-bg:)/i.test(p)) {
      const r = await window.pulse.local.exists(p).catch(() => null);
      if (r && r.ok && r.data) return p;
    }
    return '';
  }

  async function launchPhiraStage(track, chart) {
    pauseHomePlayer();
    $('#ov-song').classList.remove('show');
    $('#ov-result').classList.remove('show');
    document.body.classList.add('phira-mode');
    setView('game');

    // 手机端：音频 / 封面由电脑端打进 pez 包，壳内核直接下载 pez，不需要本地 WAV / 封面路径。
    let audioPath = '';
    let coverPath = '';
    if (!isMobileShell()) {
      audioPath = await phiraAudioPath(track);
      coverPath = await phiraCoverPath(track);
    }
    let coverUrl = '';
    try { coverUrl = track.cover ? new URL(track.cover, location.href).href : ''; } catch (e) { coverUrl = ''; }
    // 3D 悬浮歌词（Phira 内核内渲染）：远程写谱时优先用回传歌词，再回退当前界面歌词
    const remoteLyrics = (typeof window.__nbRemoteLyrics !== 'undefined') ? window.__nbRemoteLyrics : null;
    const lyricSource = (Array.isArray(remoteLyrics) && remoteLyrics.length) ? remoteLyrics : (state.lyrics || []);
    const lyr = lyricSource.filter((l) => l && Number.isFinite(l.t) && l.text && l.text.trim()).map((l, i, arr) => ({
      t: l.t, end: arr[i + 1] ? Math.max(l.t + 0.5, arr[i + 1].t) : l.t + 6, text: l.text.trim(),
    }));
    const r = await window.pulse.phira.launch({
      chart,
      audioPath,
      coverPath,
      coverUrl,
      diff: state.difficulty,
      name: track.name,
      artist: track.artist,
      charter: 'NING Beat AI',
      autoplay: !!state.settings.autoplay,
      lyrics: lyr,
    });
    if (!r || !r.ok) throw new Error((r && r.error) || 'Phira 内核启动失败');
  }

  /* ---------------- 远程写谱（局域网手机请求 → 桌面渲染进程执行，不依赖当前 UI 选中状态） ---------------- */
  window.__nbRemoteGenerate = async function (jobId, track, diff, opts) {
    opts = opts || {};
    if (!window.pulse || !window.pulse.remote) throw new Error('remote bridge unavailable');
    const prog = (pct, step) => { try { window.pulse.remote.progress(jobId, pct, step); } catch (e) {} };
    try {
      prog(0.05, '读取歌词…');
      const lyrics = await loadLyrics(track);
      prog(0.15, '解码音频…');
      const buffer = await decodeTrackAudio(track);
      prog(0.25, '生成谱面…');
      const chart = await getChart(track, buffer, diff, (p, s) => prog(0.25 + p * 0.65, s), lyrics);
      let pezId;
      let notes = (chart.notes || []).length;
      if (opts.export) {
        prog(0.9, '导出谱面包…');
        const audioPath = await phiraAudioPath(track, buffer);
        const coverPath = await phiraCoverPath(track);
        const r = await window.pulse.phira.exportPez({
          jobId, chart, audioPath, coverPath, coverUrl: track.cover, diff,
          name: track.name, artist: track.artist, charter: 'NING Beat AI',
        });
        if (!r || !r.ok) throw new Error((r && r.error) || '导出谱面包失败');
        pezId = r.data.pezId;
        notes = r.data.notes;
      }
      await window.pulse.remote.done(jobId, { ok: true, chart, lyrics, bpm: chart.bpm, notes, pezId });
    } catch (e) {
      await window.pulse.remote.done(jobId, { ok: false, error: (e && e.message) || String(e) });
    }
  };

  function initRemoteJobs() {
    if (!window.pulse || !window.pulse.remote) return;
    window.pulse.remote.onJob((msg) => {
      if (!msg || !msg.jobId) return;
      // 主进程队列保证同一时间只有一个 running，这里不阻塞回调
      window.__nbRemoteGenerate(msg.jobId, msg.track, msg.diff, { export: msg.export });
    });
  }

  function endPhiraStage(msg) {
    window.__lastPhiraEnded = msg || null;
    document.body.classList.remove('phira-mode');
    const r = msg && msg.result;
    if (r && typeof r.score === 'number' && r.numOfNotes > 0) {
      showPhiraResult(r);
      return;
    }
    // 没拿到成绩（内核异常退出/被杀）：直接回主页
    setView('home');
    if (state.current) $('#ov-song').classList.add('show');
    toast('本局结束 · 未获取到 Phira 成绩', 2600);
  }

  // Phira 内核成绩 → NING Beat 自己的结算页（Phira 判定分档：Perfect / Good / Bad / Miss）
  function showPhiraResult(r) {
    const track = state.current || { name: 'NING Beat', artist: '', cover: '' };
    // 结算页刚弹出时忽略 ESC（Phira 退出时按住的 ESC 可能连发到宿主窗口）
    const ov = $('#ov-result');
    ov._openedAt = Date.now();
    $('#rs-l-great').textContent = 'GOOD';
    $('#rs-l-good').textContent = 'BAD';
    // 封面：优先当前曲目，没有则用默认图
    const coverUrl = (track.cover && typeof track.cover === 'string' && !/cover-default/.test(track.cover)) ? track.cover : 'assets/cover-default.jpg';
    const acc = Math.max(0, Math.min(100, r.accuracy * 100));
    const perfect = r.counts[0], good = r.counts[1], bad = r.counts[2], miss = r.counts[3];
    let rank = 'D';
    if (!r.completed) rank = 'F';
    else if (acc >= 99.2) rank = 'S+';
    else if (acc >= 96) rank = 'S';
    else if (acc >= 91) rank = 'A';
    else if (acc >= 84) rank = 'B';
    else if (acc >= 74) rank = 'C';
    const rk = $('#rs-rank');
    rk.textContent = rank;
    rk.className = 'rank' + (rank === 'S+' ? ' splus' : '');
    const rsCover = $('#rs-cover');
    rsCover.style.opacity = '1';
    rsCover.src = coverUrl;
    $('#rs-title').textContent = track.name;
    $('#rs-artist').textContent = track.artist + ' · ' + DIFF_NAME[state.difficulty] + ' · PHIRA' + (r.autoplay ? ' · AUTOPLAY' : '');
    $('#rs-acc').textContent = acc.toFixed(2) + '%';
    $('#rs-combo').textContent = r.maxCombo + ' MAX COMBO  ·  ' + r.numOfNotes + ' NOTES' + (r.completed ? '' : '  ·  中途退出');
    $('#rs-perfect').textContent = perfect;
    $('#rs-great').textContent = good;
    $('#rs-good').textContent = bad;
    $('#rs-miss').textContent = miss;
    $('#rs-score').textContent = '0';
    const sheet = $('.result-sheet');
    if (sheet) { sheet.classList.remove('reveal'); void sheet.offsetWidth; sheet.classList.add('reveal'); }
    $('#ov-result').classList.add('show');
    animateScore(r.score, 900);
    if (r.completed && !r.autoplay) {
      addRecord({
        name: track.name, artist: track.artist, diff: state.difficulty,
        score: r.score, acc, rank, combo: r.maxCombo, ts: Date.now(),
      });
    }
  }

  function initPhiraEvents() {
    if (window.pulse && window.pulse.phira && window.pulse.phira.onEnded) {
      window.pulse.phira.onEnded((m) => endPhiraStage(m));
    }
  }

  function launchStage(track, chart) {
    // Phira 判定内核：直接嵌入当前窗口。旧版 canvas 渲染器与游戏 HUD 已删除，
    // 对局期间 Chromium 页面保持纯黑，全部画面由内核渲染。
    if (!(window.pulse && window.pulse.phira && window.pulse.phira.launch)) {
      toast('当前环境不支持 Phira 判定内核', 4200);
      return;
    }
    // 进游戏前：暂停主页播放器 / 试听片段，避免两路声音叠加
    pauseHomePlayer();
    launchPhiraStage(track, chart).catch((e) => {
      document.body.classList.remove('phira-mode');
      setView('home');
      toast('Phira 内核启动失败：' + (e && e.message ? e.message : e), 4200);
    });
  }

  function animateScore(to, dur) {
    const el = $('#rs-score');
    const start = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - start) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      el.textContent = fmtNum(Math.round(to * e));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /* ---------------- 本地音乐 ---------------- */
  async function loadLocal() {
    if (!window.pulse) return;
    const r = await window.pulse.library.get();
    state.local = (r && r.ok && r.data && r.data.tracks) || [];
    renderLocal();
  }
  function saveLocal() {
    if (window.pulse) window.pulse.library.set({ tracks: state.local });
  }
  function renderLocal() {
    const box = $('#local-list');
    box.innerHTML = '';
    $('#local-empty').style.display = state.local.length ? 'none' : 'block';
    $('#local-sub').textContent = state.local.length ? `${state.local.length} 首本地曲目 · 完全离线` : '导入电脑里的歌，离线也能玩';
    state.local.forEach((t) => box.appendChild(cardEl(Object.assign({ kind: 'local', fee: 0 }, t))));
  }

  async function importPaths(paths) {
    if (!paths || !paths.length) return;
    $('#scan-status').textContent = '读取元信息…';
    const r = await window.pulse.local.scan(paths);
    $('#scan-status').textContent = '';
    if (!r || !r.ok) { toast('导入失败'); return; }
    const map = new Map(state.local.map((t) => [t.path, t]));
    let added = 0;
    r.data.forEach((t) => {
      if (!map.has(t.path)) { added++; state.local.push(Object.assign({ key: 'local:' + t.path }, t)); }
    });
    saveLocal();
    renderLocal();
    toast(added ? `已导入 ${added} 首` : '这些歌已经在曲库里了');
    if (added) { state.local.sort((a, b) => a.title.localeCompare(b.title)); saveLocal(); renderLocal(); }
  }

  /* ---------------- 我的歌单（登录账号的歌单与曲目） ---------------- */
  const MINE_PROV = { netease: '网易云音乐', qq: 'QQ 音乐', qishui: '汽水音乐' };
  let mineLoading = false, mineReqSeq = 0;
  function renderMineChips() {
    $$('#mine-prov .chip').forEach((c) => {
      const p = c.dataset.p;
      c.classList.toggle('active', p === state.mineProv);
      const has = !!accounts[p];
      c.style.opacity = has ? '' : '.62';
      c.title = has ? (accounts[p].nickname || MINE_PROV[p]) : '未登录' + MINE_PROV[p];
    });
  }
  function renderMinePlaylists() {
    const box = $('#mine-playlists');
    box.innerHTML = '';
    state.minePlaylists.forEach((pl) => {
      const el = document.createElement('div');
      el.className = 'pl-card' + (state.minePl && state.minePl.id === pl.id ? ' active' : '');
      const cover = pl.cover ? coverProxy(pl.cover) : '';
      el.innerHTML = `
        <div class="pl-cover">${cover ? `<img alt="" src="${escapeHtml(cover)}" />` : '<span>♪</span>'}</div>
        <div class="pl-meta">
          <div class="pl-name">${escapeHtml(pl.name || '未命名歌单')}</div>
          <div class="pl-sub">${Number(pl.trackCount || 0) || '—'} 首${pl.creator ? ' · ' + escapeHtml(pl.creator) : ''}</div>
        </div>`;
      el.onclick = () => openMinePlaylist(pl);
      box.appendChild(el);
    });
  }
  function renderMineTracks() {
    const box = $('#mine-tracks');
    box.innerHTML = '';
    state.mineTracks.forEach((t) => box.appendChild(cardEl(t)));
    const head = $('#mine-tracks-head');
    if (state.minePl) {
      head.style.display = 'flex';
      $('#mine-pl-name').textContent = state.minePl.name || '歌单曲目';
      $('#mine-pl-sub').textContent = `${state.mineTracks.length} 首 · 点一首直接进谱`;
    } else head.style.display = 'none';
  }
  async function loadMyPlaylists() {
    if (!window.pulse && !state.minePlaylists.length) { /* dev 浏览器也可用 */ }
    const seq = ++mineReqSeq;
    await refreshAccount().catch(() => {});
    // 当前音源没登录就用第一个已登录的音源
    if (!accounts[state.mineProv]) {
      const first = Object.keys(MINE_PROV).find((p) => accounts[p]);
      if (first) state.mineProv = first;
    }
    renderMineChips();
    const status = $('#mine-status');
    const empty = $('#mine-empty');
    if (!accounts[state.mineProv]) {
      state.minePlaylists = []; state.mineTracks = []; state.minePl = null;
      renderMinePlaylists(); renderMineTracks();
      empty.style.display = 'block';
      empty.querySelector('p').textContent = '还没登录' + MINE_PROV[state.mineProv];
      empty.querySelector('.empty-sub').textContent = '点右上角头像登录，或者点上面的「登录账号」，账号里的歌单、收藏和最近播放都会出现在这里';
      status.textContent = '';
      return;
    }
    if (mineLoading) return;
    mineLoading = true;
    status.textContent = '正在读取 ' + (accounts[state.mineProv].nickname || MINE_PROV[state.mineProv]) + ' 的歌单…';
    try {
      const r = await API.myPlaylists(state.mineProv);
      if (seq !== mineReqSeq) return;
      state.minePlaylists = r.playlists || [];
      state.minePl = null;
      state.mineTracks = [];
      renderMinePlaylists(); renderMineTracks();
      const n = state.minePlaylists.length;
      status.textContent = n ? `${n} 个歌单` : '';
      empty.style.display = n ? 'none' : 'block';
      if (!n) {
        empty.querySelector('p').textContent = '这个账号里还没有歌单';
        empty.querySelector('.empty-sub').textContent = '在 ' + MINE_PROV[state.mineProv] + ' 里创建或收藏歌单后再刷新';
      } else {
        openMinePlaylist(state.minePlaylists[0]); // 默认展开第一个歌单
      }
    } catch (e) {
      status.textContent = '读取歌单失败：' + e.message;
      empty.style.display = state.minePlaylists.length ? 'none' : 'block';
    } finally {
      if (seq === mineReqSeq) mineLoading = false;
    }
  }
  async function openMinePlaylist(pl) {
    state.minePl = pl;
    state.mineTracks = [];
    renderMinePlaylists(); renderMineTracks();
    const status = $('#mine-status');
    status.textContent = '正在读取「' + (pl.name || '歌单') + '」…';
    try {
      const r = await API.playlistTracks(state.mineProv, pl.id);
      if (!state.minePl || state.minePl.id !== pl.id) return;
      state.mineTracks = r.tracks || [];
      if (r.playlist && r.playlist.name && !pl.name) pl.name = r.playlist.name;
      if (r.playlist && r.playlist.trackCount && !pl.trackCount) pl.trackCount = r.playlist.trackCount;
      renderMineTracks();
      status.textContent = `${pl.name || '歌单'} · ${state.mineTracks.length} 首`;
      if (!state.mineTracks.length) toast('这个歌单里暂时没有可玩的曲目');
    } catch (e) { status.textContent = '读取曲目失败：' + e.message; }
  }

  /* ---------------- 音源账号登录 ----------------
   * 网易云 / 汽水音乐：扫码登录（后端二维码 + 轮询）
   * QQ 音乐：后端无扫码能力 → 主进程打开官方登录页窗口（扫码/密码由官方页面提供），
   *          登录后读取会话 Cookie 交给后端校验；Cookie 粘贴为备用。
   * 登录后：标题栏显示头像 + VIP 徽章，登录面板显示账号卡。 */
  const PROV = { netease: { label: '网易云音乐', qr: true }, qishui: { label: '汽水音乐', qr: true }, qq: { label: 'QQ 音乐', qr: false } };
  const accounts = { netease: null, qishui: null, qq: null };
  let loginProv = 'netease';
  let qrTimer = 0, qrGen = 0;
  const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const coverProxy = (u) => (/^https?:/i.test(u || '') ? '/api/cover?url=' + encodeURIComponent(u) : (u || ''));

  function normAcct(p, st) {
    if (!st || !st.loggedIn) return null;
    const isSvip = !!st.isSvip || st.vipLevel === 'svip';
    const isVip = isSvip || !!st.isVip || st.vipLevel === 'vip';
    return {
      provider: p, loggedIn: true,
      userId: st.userId || '',
      nickname: st.nickname || (PROV[p].label + '用户'),
      avatar: st.avatar || '',
      isSvip, isVip,
      vipLevel: isSvip ? 'svip' : (isVip ? 'vip' : 'none'),
      vipLabel: st.vipLabel || (isSvip ? 'SVIP' : (isVip ? 'VIP' : '非会员')),
    };
  }
  async function refreshAccount() {
    const [n, q, k] = await Promise.all([
      API.loginStatus().catch(() => ({ loggedIn: false })),
      API.qishuiStatus().catch(() => ({ loggedIn: false })),
      API.qqStatus().catch(() => ({ loggedIn: false })),
    ]);
    accounts.netease = normAcct('netease', n);
    accounts.qishui = normAcct('qishui', q);
    accounts.qq = normAcct('qq', k);
    const primary = accounts.netease || accounts.qishui || accounts.qq;
    state.account = primary;
    state.loggedIn = !!primary;
    renderAccountBtn();
    renderAcctCard();
    return primary;
  }
  function renderAccountBtn() {
    const btn = $('#btn-account');
    if (!btn) return;
    const mini = $('#acct-mini'), badge = $('#acct-vip-badge');
    const a = state.account;
    const hasAvatar = !!(a && a.avatar);
    btn.classList.toggle('has-acct', hasAvatar);
    btn.style.color = a ? 'var(--mint)' : '';
    if (mini) { mini.style.display = hasAvatar ? 'block' : 'none'; if (hasAvatar) mini.src = coverProxy(a.avatar); }
    if (badge) {
      const lvl = !a ? 'none' : a.vipLevel;
      badge.style.display = lvl === 'none' ? 'none' : 'block';
      badge.className = 'acct-vip-badge' + (lvl === 'svip' ? ' svip' : '');
      badge.textContent = lvl === 'svip' ? 'S' : 'V';
    }
    btn.title = a
      ? `已登录 ${PROV[a.provider].label}：${a.nickname}` + (a.isVip ? ' · ' + (a.isSvip ? 'SVIP' : 'VIP') : ' · 非会员')
      : '登录音源账号';
  }
  function renderAcctCard() {
    const card = $('#acct-card');
    if (!card) return;
    const a = state.account;
    if (!a) { card.style.display = 'none'; return; }
    card.style.display = 'flex';
    const av = $('#acct-avatar');
    if (a.avatar) av.src = coverProxy(a.avatar); else av.removeAttribute('src');
    $('#acct-name').textContent = a.nickname;
    $('#acct-provider').textContent = PROV[a.provider].label + (a.userId ? ' · UID ' + a.userId : '');
    const v = $('#acct-vip');
    v.className = 'acct-vip ' + a.vipLevel;
    v.textContent = a.isSvip ? 'SVIP' : (a.isVip ? 'VIP' : '非会员');
  }
  async function openLogin() {
    $('#ov-login').classList.add('show');
    await refreshAccount();
    switchProv(loginProv);
  }
  function switchProv(p) {
    loginProv = p;
    $$('#prov-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.p === p));
    clearInterval(qrTimer); qrGen++;
    const isQr = PROV[p].qr;
    $('#qr-box').style.display = isQr ? 'grid' : 'none';
    $('#qr-state').style.display = isQr ? 'block' : 'none';
    $('#qq-login').style.display = p === 'qq' ? 'block' : 'none';
    $('#btn-qr-refresh').style.display = isQr ? '' : 'none';
    const a = accounts[p];
    $('#prov-status').innerHTML = a
      ? `<b>已登录</b> ${escapeHtml(a.nickname)}` + (a.isVip ? ' · ' + (a.isSvip ? 'SVIP' : 'VIP') : '')
      : '未登录';
    $('#btn-logout').textContent = a ? `退出${PROV[p].label}` : '退出当前平台登录';
    $('#btn-logout').style.display = a ? '' : 'none';
    if (isQr) refreshQR();
  }
  function showQr(img) {
    if (!img) throw new Error('二维码为空');
    $('#qr-img').src = (String(img).startsWith('data:') || /^https?:/i.test(img)) ? img : 'data:image/png;base64,' + img;
    $('#qr-img').style.display = 'block';
    $('#qr-loading').style.display = 'none';
  }
  function setQrState(text, cls) { const el = $('#qr-state'); el.textContent = text; el.className = 'qr-state' + (cls ? ' ' + cls : ''); }
  async function refreshQR() {
    const p = loginProv;
    const gen = ++qrGen;
    clearInterval(qrTimer);
    $('#qr-img').style.display = 'none';
    $('#qr-loading').style.display = 'block';
    $('#qr-loading').textContent = '生成中…';
    setQrState(p === 'qishui' ? '请使用抖音 / 汽水音乐 App 扫码' : '请使用网易云音乐 App 扫码');
    try {
      if (p === 'netease') {
        const keyR = await API.qrKey();
        const key = keyR.key || (keyR.data && keyR.data.unikey);
        const cr = await API.qrCreate(key);
        if (gen !== qrGen) return;
        showQr(cr.img || (cr.data && cr.data.qrimg));
        qrTimer = setInterval(async () => {
          if (gen !== qrGen) return;
          try {
            const ck = await API.qrCheck(key);
            if (ck.code === 800) { clearInterval(qrTimer); setQrState('二维码已过期，请点击「刷新二维码」', 'err'); }
            else if (ck.code === 802) setQrState('已扫码，请在手机上确认登录');
            else if (ck.code === 803) { clearInterval(qrTimer); onLoginSuccess('netease'); }
          } catch (e) {}
        }, 2000);
      } else if (p === 'qishui') {
        const r = await API.qishuiQr();
        if (gen !== qrGen) return;
        if (!r || !r.token) throw new Error((r && (r.message || r.error)) || '生成汽水音乐二维码失败');
        showQr(r.qrcode || r.qrcodeIndexUrl);
        qrTimer = setInterval(async () => {
          if (gen !== qrGen) return;
          try {
            const ck = await API.qishuiQrCheck(r.token);
            const s = String(ck.status || (ck.data && ck.data.status) || '');
            if (s === 'expired') { clearInterval(qrTimer); setQrState('二维码已过期，请点击「刷新二维码」', 'err'); }
            else if (s === 'scanned') setQrState('已扫码，请在手机上确认登录');
            else if (s === 'confirmed' || ck.loggedIn) { clearInterval(qrTimer); onLoginSuccess('qishui'); }
            else if (s === 'rate_limited') setQrState('查询过于频繁，稍等片刻…');
          } catch (e) {}
        }, 2500);
      }
    } catch (e) {
      $('#qr-loading').textContent = '二维码获取失败：' + (e.message || e);
    }
  }
  async function onLoginSuccess(p) {
    setQrState('登录成功！会员曲目可以完整游玩了', 'ok');
    await refreshAccount();
    switchProv(p);
    toast('已登录 ' + PROV[p].label + (state.account && state.account.isVip ? '（' + (state.account.isSvip ? 'SVIP' : 'VIP') + '）' : ''), 2600);
    setTimeout(() => {
      if ($('#ov-login').classList.contains('show') && state.account && state.account.provider === p) $('#ov-login').classList.remove('show');
    }, 1400);
  }
  async function logoutCurrent() {
    const p = loginProv;
    if (p === 'netease') await API.logout();
    else if (p === 'qishui') await API.qishuiLogout();
    else if (p === 'qq') {
      await API.qqLogout();
      if (window.pulse && window.pulse.login && window.pulse.login.qqClear) window.pulse.login.qqClear().catch(() => {});
    }
    clearInterval(qrTimer); qrGen++;
    await refreshAccount();
    switchProv(p);
    toast('已退出 ' + PROV[p].label + ' 登录');
  }
  function initLoginEvents() {
    if (!window.pulse || !window.pulse.login || !window.pulse.login.onEvent) return;
    window.pulse.login.onEvent(async (m) => {
      if (!m) return;
      if (m.type === 'qq') {
        const ps = $('#prov-status');
        if (m.loggedIn) {
          await onLoginSuccess('qq');
        } else if (m.closed) {
          if (ps && loginProv === 'qq') ps.innerHTML = '登录窗口已关闭，未检测到登录';
        } else if (m.info && m.info.message && ps && loginProv === 'qq') {
          ps.innerHTML = '<span style="color:#ff7aa8">' + escapeHtml(m.info.message) + '</span>';
        }
      }
    });
  }
  // 兼容旧调用名
  const updateAccountBtn = refreshAccount;

  /* ================= 主界面播放器 ================= */
  const player = { audio: null, queue: [], idx: -1, track: null, loading: false, seekDragging: false };
  function stopPreview() {
    if (state.previewSrc) { try { state.previewSrc.stop(); } catch (e) {} state.previewSrc = null; }
  }
  // 进游戏时调用：主页播放器暂停（保留进度），试听片段停止
  function pauseHomePlayer() {
    stopPreview();
    if (player.audio && !player.audio.paused) { try { player.audio.pause(); } catch (e) {} }
  }

  function initPlayer() {
    const a = new Audio();
    a.preload = 'auto';
    a.volume = Number(state.settings.volMusic);
    player.audio = a;
    a.addEventListener('timeupdate', () => {
      if (player.seekDragging) return;
      const dur = a.duration || player.track && player.track.realDuration || 0;
      $('#mp-cur').textContent = fmtTime(a.currentTime);
      $('#mp-dur').textContent = fmtTime(dur);
      $('#mp-fill').style.width = dur ? Math.min(100, (a.currentTime / dur) * 100) + '%' : '0%';
    });
    a.addEventListener('play', () => {
      $('#mp-play').innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5h3v14H8zM14 5h3v14h-3z" fill="currentColor"/></svg>';
      $('.panel-player').classList.add('playing');
      $('#mp-src').textContent = 'PLAYING';
      $('#mp-src').classList.add('on');
    });
    a.addEventListener('pause', () => {
      $('#mp-play').innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5.5 19 12 8 18.5z" fill="currentColor"/></svg>';
      $('.panel-player').classList.remove('playing');
      $('#mp-src').textContent = 'PAUSED';
    });
    a.addEventListener('ended', () => {
      if (player.queue.length > 1) playerNext(); else { $('#mp-src').textContent = 'IDLE'; $('#mp-src').classList.remove('on'); }
    });
    a.addEventListener('error', () => { $('#mp-artist').textContent = '这首暂时播放不了，换一首试试'; });

    $('#mp-play').onclick = () => {
      if (!player.audio.src) { toast('先在卡片上点 ▶ 选一首歌'); return; }
      if (player.audio.paused) player.audio.play().catch(() => toast('播放失败，可能需要登录该平台')); else player.audio.pause();
    };
    $('#mp-next').onclick = playerNext;
    $('#mp-prev').onclick = playerPrev;
    $('#mp-volume').oninput = (e) => {
      state.settings.volMusic = Number(e.target.value);
      player.audio.volume = state.settings.volMusic;
      const v = $('#set-vol-music');
      if (v) { v.value = state.settings.volMusic; $('#set-vol-music-v').textContent = Math.round(state.settings.volMusic * 100) + '%'; }
      saveSettings();
    };
    const bar = $('.mp-bar');
    const seek = (e) => {
      const r = bar.getBoundingClientRect();
      const p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      if (player.audio.duration) player.audio.currentTime = p * player.audio.duration;
      $('#mp-fill').style.width = p * 100 + '%';
    };
    bar.addEventListener('pointerdown', (e) => { player.seekDragging = true; seek(e); });
    window.addEventListener('pointermove', (e) => { if (player.seekDragging) seek(e); });
    window.addEventListener('pointerup', () => { player.seekDragging = false; });
  }

  function setPlayerTrack(track) {
    player.track = track;
    $('#mp-cover').src = track.cover || 'assets/cover-default.jpg';
    $('#mp-title').textContent = track.name;
    $('#mp-artist').textContent = track.artist + ' · ' + (track.sourceLabel || '');
    $('#mp-cur').textContent = '0:00';
    $('#mp-dur').textContent = fmtTime(track.duration);
    $('#mp-fill').style.width = '0%';
    document.querySelectorAll('.rcard.playing').forEach((c) => c.classList.remove('playing'));
    document.querySelectorAll('.rcard').forEach((c) => { if (c.dataset.key === track.key) c.classList.add('playing'); });
    if (state.settings.bgMode === 'cover') applyBackground();
  }

  async function playerPlay(track, queue) {
    if (!player.audio) return;
    const same = player.track && player.track.key === track.key;
    if (queue && queue.length) {
      player.queue = queue.slice();
      player.idx = Math.max(0, queue.findIndex((t) => t.key === track.key));
    } else if (!player.queue.some((t) => t.key === track.key)) {
      player.queue = [track];
      player.idx = 0;
    } else {
      player.idx = player.queue.findIndex((t) => t.key === track.key);
    }
    setPlayerTrack(track);
    $('#mp-src').textContent = 'LOADING';
    $('#mp-src').classList.add('on');
    if (same && player.audio.src) {
      player.audio.play().catch(() => {});
      return;
    }
    try {
      const info = await API.songUrl(track);
      if (!info.url) {
        const reason = (info.restriction && info.restriction.message) || info.message || '该曲目暂时无法播放';
        toast('无法播放：' + reason, 3200);
        $('#mp-src').textContent = 'BLOCKED';
        $('#mp-artist').textContent = reason;
        return;
      }
      if (info.trial) toast('会员曲目：只能听试听片段，扫码登录后可听完整版', 3200);
      player.audio.src = API.audioUrl(info.url);
      player.audio.play().catch(() => {});
    } catch (e) {
      toast('播放失败：' + e.message, 3000);
      $('#mp-src').textContent = 'ERROR';
    }
  }
  function playerStep(d) {
    if (!player.queue.length) return;
    player.idx = (player.idx + d + player.queue.length) % player.queue.length;
    playerPlay(player.queue[player.idx], player.queue);
  }
  function playerNext() { playerStep(1); }
  function playerPrev() { playerStep(-1); }

  /* ================= 今日推荐 ================= */
  const KPOP_SEEDS = ['NewJeans', 'aespa', 'IVE', 'LE SSERAFIM', 'TWICE', 'BLACKPINK', '(G)I-DLE', 'ITZY', 'STAYC', 'Kep1er', 'ILLIT', 'BABYMONSTER'];
  let dailyPool = [];
  let dailyOffset = 0;

  async function loadDaily(force) {
    const box = $('#daily-list');
    if (!box) return;
    if (!force && state.dailyCache && state.dailyCache.list && state.dailyCache.list.length) {
      dailyPool = state.dailyCache.list;
      renderDaily();
      return;
    }
    box.innerHTML = new Array(8).fill('<div class="d-skel"></div>').join('');
    $('#daily-sub').textContent = '正在按你的口味挑选…';
    let list = [];
    try {
      const d = await API.discover();
      const songs = (d && d.dailySongs) || [];
      list = songs.map((t) => API.norm(t, 'netease')).filter((t) => t.name);
    } catch (e) {}
    if (!list.length) {
      const day = new Date();
      const seed = day.getFullYear() * 372 + day.getMonth() * 31 + day.getDate() + (force ? Math.floor(Math.random() * 7) : 0);
      const picks = [KPOP_SEEDS[seed % KPOP_SEEDS.length], KPOP_SEEDS[(seed + 3) % KPOP_SEEDS.length]];
      const res = await Promise.all(picks.map((q) => API.search('netease', q, 6).catch(() => [])));
      const merged = [];
      for (let i = 0; i < 6; i++) res.forEach((r) => { if (r[i]) merged.push(r[i]); });
      list = merged;
    }
    dailyPool = list;
    dailyOffset = 0;
    state.dailyCache = { day: new Date().toDateString(), list };
    try { localStorage.setItem('ning.daily', JSON.stringify(state.dailyCache)); } catch (e) {}
    renderDaily();
    $('#daily-sub').textContent = list.length ? '点击卡片开始打歌 · ▶ 直接听' : '暂时没拿到推荐，先搜一首吧';
  }

  function renderDaily() {
    const box = $('#daily-list');
    if (!box) return;
    const items = dailyPool.slice(dailyOffset, dailyOffset + 8);
    if (!items.length) { box.innerHTML = '<div class="d-skel"></div>'; return; }
    box.innerHTML = '';
    items.forEach((t) => {
      const el = document.createElement('div');
      el.className = 'd-item';
      el.innerHTML = '<img alt="" /><div class="di-txt"><div class="di-t"></div><div class="di-a"></div></div><span class="di-n"></span><button class="di-play" title="直接听"><svg viewBox="0 0 24 24"><path d="M8 5.5 19 12 8 18.5z" fill="currentColor"/></svg></button>';
      const img = el.querySelector('img');
      img.src = t.cover || 'assets/cover-default.jpg';
      img.onerror = () => { img.src = 'assets/cover-default.jpg'; };
      el.querySelector('.di-t').textContent = t.name;
      el.querySelector('.di-a').textContent = t.artist;
      el.querySelector('.di-n').textContent = fmtTime(t.duration);
      el.onclick = () => openSong(t);
      el.querySelector('.di-play').onclick = (e) => { e.stopPropagation(); playerPlay(t, dailyPool); };
      if (player.track && player.track.key === t.key) el.classList.add('playing');
      el.title = t.name + ' · ' + t.artist;
      box.appendChild(el);
    });
  }

  /* ================= 偶像便签墙 ================= */
  let memo = [];
  let memoZ = 10;

  function loadMemo() {
    try { memo = JSON.parse(localStorage.getItem('ning.memo') || '[]'); } catch (e) { memo = []; }
    renderMemo();
  }
  function saveMemo() {
    try { localStorage.setItem('ning.memo', JSON.stringify(memo)); } catch (e) { toast('便签太多，存不下了，删掉一些吧'); }
  }
  function renderMemo() {
    const board = $('#memo-board');
    if (!board) return;
    board.querySelectorAll('.memo-item').forEach((n) => n.remove());
    $('#memo-empty').style.display = memo.length ? 'none' : 'grid';
    memo.forEach((m) => board.appendChild(memoEl(m)));
  }
  function memoEl(m) {
    const el = document.createElement('div');
    el.className = 'memo-item ' + m.type + (m.color ? ' ' + m.color : '');
    el.dataset.id = m.id;
    el.style.left = m.x + '%';
    el.style.top = m.y + '%';
    el.style.transform = `rotate(${m.rot || 0}deg) scale(${m.scale || 1})`;
    el.style.zIndex = m.z || 10;
    if (m.type === 'photo') {
      el.innerHTML = '<img alt="" /><span class="memo-tape"></span><button class="memo-del">×</button>';
      el.querySelector('img').src = m.src;
    } else {
      el.innerHTML = '<div class="memo-text"></div><span class="memo-tape"></span><button class="memo-del">×</button>';
      el.querySelector('.memo-text').textContent = m.text || '双击写字';
    }
    el.querySelector('.memo-del').onclick = (e) => {
      e.stopPropagation();
      memo = memo.filter((x) => x.id !== m.id);
      saveMemo(); renderMemo();
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.target.classList.contains('memo-del')) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      m.z = ++memoZ;
      el.style.zIndex = m.z;
      const board = $('#memo-board').getBoundingClientRect();
      const sx = e.clientX, sy = e.clientY;
      const ox = m.x, oy = m.y;
      const move = (ev) => {
        m.x = Math.max(0, Math.min(88, ox + ((ev.clientX - sx) / board.width) * 100));
        m.y = Math.max(0, Math.min(84, oy + ((ev.clientY - sy) / board.height) * 100));
        el.style.left = m.x + '%';
        el.style.top = m.y + '%';
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        saveMemo();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.shiftKey) m.rot = (m.rot || 0) + (e.deltaY > 0 ? 5 : -5);
      else m.scale = Math.max(0.6, Math.min(1.8, (m.scale || 1) + (e.deltaY > 0 ? -0.06 : 0.06)));
      el.style.transform = `rotate(${m.rot || 0}deg) scale(${m.scale || 1})`;
      saveMemo();
    }, { passive: false });
    if (m.type === 'note') {
      el.addEventListener('dblclick', () => editMemoText(m, el));
    }
    return el;
  }
  function editMemoText(m, el) {
    const ta = document.createElement('textarea');
    ta.className = 'memo-edit';
    ta.value = m.text || '';
    ta.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:none;background:rgba(255,255,255,.92);color:#3A2E12;font-size:10.5px;line-height:1.5;padding:8px;resize:none;border-radius:4px;outline:none;z-index:5';
    el.appendChild(ta);
    ta.focus(); ta.select();
    const done = () => { m.text = ta.value.slice(0, 120); saveMemo(); renderMemo(); };
    ta.addEventListener('blur', done);
    ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') { ta.blur(); } });
  }
  function addMemoNote() {
    const colors = ['', 'pink', 'mint'];
    memo.push({
      id: 'n' + Date.now() + Math.floor(Math.random() * 99), type: 'note', text: '写下你的应援语 ♡',
      color: colors[memo.length % 3], x: 6 + Math.random() * 60, y: 8 + Math.random() * 55,
      rot: -6 + Math.random() * 12, scale: 1, z: ++memoZ,
    });
    saveMemo(); renderMemo();
  }
  function compressImage(file, max) {
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => {
        const img = new Image();
        img.onload = () => {
          const k = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', 0.82));
        };
        img.onerror = () => resolve(null);
        img.src = fr.result;
      };
      fr.onerror = () => resolve(null);
      fr.readAsDataURL(file);
    });
  }
  async function addMemoPhotos(files) {
    let added = 0;
    for (const f of Array.from(files).slice(0, 6)) {
      if (!/^image\//.test(f.type)) continue;
      const src = await compressImage(f, 640);
      if (!src) continue;
      memo.push({
        id: 'p' + Date.now() + added, type: 'photo', src,
        x: 4 + Math.random() * 66, y: 6 + Math.random() * 56,
        rot: -8 + Math.random() * 16, scale: 1, z: ++memoZ,
      });
      added += 1;
    }
    if (added) { saveMemo(); renderMemo(); }
    else toast('没有可用的图片');
  }
  function bindMemo() {
    $('#memo-add-photo').onclick = () => $('#memo-file').click();
    $('#memo-add-note').onclick = addMemoNote;
    $('#memo-clear').onclick = () => {
      if (!memo.length) return;
      memo = []; saveMemo(); renderMemo();
    };
    $('#memo-file').onchange = async (e) => {
      await addMemoPhotos(e.target.files);
      e.target.value = '';
    };
    const board = $('#memo-board');
    board.addEventListener('dragover', (e) => { e.preventDefault(); board.style.borderColor = 'rgba(var(--accent-rgb),.5)'; });
    board.addEventListener('dragleave', () => { board.style.borderColor = ''; });
    board.addEventListener('drop', async (e) => {
      e.preventDefault(); board.style.borderColor = '';
      if (e.dataTransfer.files && e.dataTransfer.files.length) await addMemoPhotos(e.dataTransfer.files);
    });
  }


  /* ---------------- 扩展设置：画面 / 主题 / 音频 / 键位 ---------------- */
  async function refreshLanPanel() {
    if (!window.pulse || !window.pulse.lan) return;
    const r = await window.pulse.lan.info().catch(() => null);
    const info = r && r.ok ? r.data : null;
    if (!info) return;
    state.settings.lan.enabled = !!info.enabled;
    state.settings.lan.port = info.port || state.settings.lan.port;
    state.settings.lan.pairCode = info.pairCode || state.settings.lan.pairCode;
    const portEl = $('#lan-port');
    if (portEl) portEl.textContent = info.port ? String(info.port) : '—';
    const codeEl = $('#lan-code');
    if (codeEl) codeEl.textContent = info.pairCode || '------';
    const list = $('#lan-addr-list');
    if (list) {
      list.innerHTML = '';
      if (info.enabled && info.ips && info.ips.length) {
        info.ips.forEach((ip) => {
          const d = document.createElement('div');
          d.className = 'lan-addr';
          d.textContent = `http://${ip}:${info.port}/pair?code=${info.pairCode}`;
          list.appendChild(d);
        });
      } else {
        list.innerHTML = '<div class="lan-empty">开启联机后显示本机地址</div>';
      }
    }
    const dev = $('#lan-devices');
    if (dev) {
      dev.innerHTML = info.devices && info.devices.length
        ? info.devices.map((d) => `<div class="lan-dev">${escapeHtml(d.ip)}${d.ua ? ' · ' + escapeHtml(d.ua) : ''}</div>`).join('')
        : '<div class="lan-empty">暂无设备</div>';
    }
  }

  function bindExtendedSettings() {
    const onOff = (sel, key, apply) => {
      $$(sel + ' button').forEach((b) => {
        b.onclick = () => { state.settings[key] = b.dataset.v; applySettingsUI(); saveSettings(); apply && apply(); };
      });
    };
    // 全屏
    $$('#set-fullscreen button').forEach((b) => {
      b.onclick = async () => {
        const want = b.dataset.v === 'on';
        if (window.pulse && window.pulse.win.setFullscreen) await window.pulse.win.setFullscreen(want);
        state.settings.fullscreen = want;
        applySettingsUI(); saveSettings();
      };
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'F11' && window.pulse && window.pulse.win.setFullscreen) {
        e.preventDefault();
        const want = !state.settings.fullscreen;
        window.pulse.win.setFullscreen(want);
        state.settings.fullscreen = want;
        applySettingsUI(); saveSettings();
      }
    });
    // 分辨率
    $('#set-resolution').onchange = (e) => {
      state.settings.resolution = e.target.value;
      const [w, h] = e.target.value.split('x').map(Number);
      if (window.pulse && window.pulse.win.setSize) window.pulse.win.setSize(w, h);
      saveSettings();
    };
    // 帧率
    $$('#set-fps button').forEach((b) => {
      b.onclick = () => { state.settings.fps = Number(b.dataset.v); applySettingsUI(); saveSettings(); };
    });
    // 主题色
    const setAccent = (hex) => {
      state.settings.accent = hex;
      applySettingsUI(); applyTheme(); applyBackground(); saveSettings();
    };
    $$('#set-accent button').forEach((b) => { b.onclick = () => setAccent(b.dataset.c); });
    $('#set-accent-custom').oninput = (e) => setAccent(e.target.value);
    // 背景模式 / 粒子
    onOff('#set-bgmode', 'bgMode', applyBackground);
    $('#btn-bg-img').onclick = () => pickCustomBg('image');
    $('#btn-bg-video').onclick = () => pickCustomBg('video');
    $('#btn-bg-clear').onclick = () => {
      state.settings.customBg = null;
      if (state.settings.bgMode === 'custom') state.settings.bgMode = 'particles';
      applySettingsUI(); applyBackground(); saveSettings();
      toast('已清除自定义背景');
    };
    $('#set-pdensity').oninput = (e) => { state.settings.pDensity = Number(e.target.value); applySettingsUI(); applyBackground(); saveSettings(); };
    $('#set-pspeed').oninput = (e) => { state.settings.pSpeed = Number(e.target.value); applySettingsUI(); applyBackground(); saveSettings(); };
    // 全自动打谱：开启后不需要任何操作，全部音符自动 Perfect
    $$('#set-autoplay button').forEach((b) => {
      b.onclick = () => {
        state.settings.autoplay = b.dataset.v === 'on';
        applySettingsUI(); saveSettings();
        toast(state.settings.autoplay ? '全自动打谱已开启：开局无需操作' : '全自动打谱已关闭', 2400);
      };
    });
    // AI 模型写谱开关
    $$('#set-mlchart button').forEach((b) => {
      b.onclick = () => {
        state.settings.mlChart = b.dataset.v === 'on';
        applySettingsUI(); saveSettings();
        updateMlHint();
        toast(state.settings.mlChart ? 'AI 模型写谱已开启：下次生成谱面时生效' : 'AI 模型写谱已关闭', 2600);
      };
    });
    // 手机联机：开关 / 重新生成配对码 / 刷新地址与设备列表
    $$('#set-lan button').forEach((b) => {
      b.onclick = async () => {
        const want = b.dataset.v === 'on';
        const r = await (window.pulse && window.pulse.lan ? window.pulse.lan.apply({ enabled: want, port: state.settings.lan.port || 23333 }) : null).catch(() => null);
        if (r && r.ok) {
          state.settings.lan.enabled = !!r.data.enabled;
          state.settings.lan.port = r.data.port;
          state.settings.lan.pairCode = r.data.pairCode;
          saveSettings();
        }
        applySettingsUI();
        refreshLanPanel();
      };
    });
    const btnCode = $('#btn-lan-code');
    if (btnCode) btnCode.onclick = async () => {
      const r = await (window.pulse && window.pulse.lan ? window.pulse.lan.regenerate() : null).catch(() => null);
      if (r && r.ok) {
        state.settings.lan.pairCode = r.data.pairCode;
        saveSettings();
        refreshLanPanel();
        toast('配对码已刷新');
      }
    };
    // 打击音效风格
    $$('#set-sfxstyle button').forEach((b) => {
      b.onclick = () => { state.settings.sfxStyle = b.dataset.v; state.settings.sfx = b.dataset.v !== 'off'; applySettingsUI(); saveSettings(); };
    });
    // 音量
    $('#set-vol-music').oninput = (e) => {
      state.settings.volMusic = Number(e.target.value);
      $('#set-vol-music-v').textContent = Math.round(state.settings.volMusic * 100) + '%';
      applyAudioVolumes(); saveSettings();
    };
    $('#set-vol-sfx').oninput = (e) => {
      state.settings.volSfx = Number(e.target.value);
      $('#set-vol-sfx-v').textContent = Math.round(state.settings.volSfx * 100) + '%';
      applyAudioVolumes(); saveSettings();
    };
    // 键位：4K / 双指已移除，判定统一交给 Phira 内核（自由 X + 全局最早命中）
    const bindKeys = (containerSel, key) => {
      const box = $(containerSel);
      if (!box) return;
      const render = () => {
        box.innerHTML = '';
        (state.settings[key] || '').split('').forEach((k, i) => {
          const b = document.createElement('button');
          b.className = 'kb';
          b.textContent = k.toUpperCase();
          b.onclick = () => {
            b.classList.add('listening');
            b.textContent = '?';
            const handler = (ev) => {
              ev.preventDefault(); ev.stopPropagation();
              if (ev.key === 'Escape') { render(); document.removeEventListener('keydown', handler, true); return; }
              const nk = ev.key.toLowerCase();
              if (!/^[a-z0-9;,\-\.\/]'/.test(nk) && nk.length !== 1) return;
              const arr = (state.settings[key] || '').split('');
              arr[i] = nk;
              state.settings[key] = arr.join('');
              document.removeEventListener('keydown', handler, true);
              applySettingsUI(); saveSettings(); syncStageKeys(); render();
            };
            document.addEventListener('keydown', handler, true);
          };
          box.appendChild(b);
        });
      };
      render();
    };
    bindKeys('#set-keys2', 'keys2');
    bindKeys('#set-keys4', 'keys4');
    bindKeys('#set-keys6', 'keys6');
  }
  // 键位设置（仅供旧版兼容 / 显示用；Phira 内核使用自己的键位配置）
  function syncStageKeys() {
    if (window.PULSE_KEYS) {
      window.PULSE_KEYS[2] = (state.settings.keys2 || 'dk').split('');
      window.PULSE_KEYS[4] = (state.settings.keys4 || 'dfjk').split('');
      window.PULSE_KEYS[6] = (state.settings.keys6 || 'sdfjkl').split('');
    }
  }

  /* ---------------- 事件绑定 ---------------- */
  function bind() {
    // 窗口
    $('#win-min').onclick = () => window.pulse.win.minimize();
    $('#win-max').onclick = () => window.pulse.win.toggleMax();
    $('#win-close').onclick = () => window.pulse.win.close();
    $('#btn-settings').onclick = () => { $('#ov-settings').classList.add('show'); refreshLanPanel(); };
    $('#btn-account').onclick = openLogin;
    // 公告：头像旁的小喇叭；爱发电链接走系统浏览器
    $('#btn-notice').onclick = () => {
      $('#ov-notice').classList.add('show');
      $('#notice-dot').style.display = 'none';
    };
    $('#notice-afdian').onclick = (e) => {
      e.preventDefault();
      if (window.pulse && window.pulse.openExternal) window.pulse.openExternal(e.currentTarget.href);
    };

    $$('[data-close]').forEach((b) => {
      b.onclick = () => $('#' + b.dataset.close).classList.remove('show');
    });
    $$('.overlay').forEach((ov) => {
      ov.addEventListener('mousedown', (e) => {
        if (e.target === ov && ov.id !== 'ov-analyze' && ov.id !== 'ov-result') {
          ov.classList.remove('show');
        }
      });
    });

    // 导航
    $$('.nav-btn').forEach((b) => { b.onclick = () => setView(b.dataset.view); });

    // 搜索
    $('#search-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doSearch(e.target.value.trim());
    });
    $$('#source-chips .chip').forEach((c) => {
      c.onclick = () => {
        $$('#source-chips .chip').forEach((x) => x.classList.remove('active'));
        c.classList.add('active');
        state.source = c.dataset.src;
        const q = $('#search-input').value.trim();
        if (q) doSearch(q);
      };
    });
    $$('#quick-tags .qt').forEach((b) => {
      b.onclick = () => {
        $('#search-input').value = b.dataset.q;
        doSearch(b.dataset.q);
      };
    });

    // 我的歌单
    $$('#mine-prov .chip').forEach((c) => {
      c.onclick = () => {
        if (!accounts[c.dataset.p]) { toast('先登录 ' + MINE_PROV[c.dataset.p], 2600); return; }
        state.mineProv = c.dataset.p;
        state.minePlaylists = []; state.mineTracks = []; state.minePl = null;
        loadMyPlaylists();
      };
    });
    const mineRefresh = $('#btn-mine-refresh');
    if (mineRefresh) mineRefresh.onclick = () => { state.minePlaylists = []; state.mineTracks = []; state.minePl = null; loadMyPlaylists(); };
    const mineLogin = $('#btn-mine-login');
    if (mineLogin) mineLogin.onclick = () => openLogin();

    // 选曲
    $$('#diff-picker .diff-card').forEach((b) => {
      b.onclick = () => {
        state.difficulty = b.dataset.diff;
        $$('#diff-picker .diff-card').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        const k = $('#sdf-keys');
        if (k) k.textContent = KEYS_TEXT[state.difficulty] || 'D F J K';
        if (state.current && state.buffer) updateAiBadge(state.current, state.buffer);
      };
    });
    $('#btn-start').onclick = startGame;

    // 导入曲谱 / Phira 谱面库
    $('#btn-import-chart').onclick = openChartLib;
    $('#btn-phira-chart').onclick = openChartLib;
    $('#btn-chart-local').onclick = importLocalChart;
    $('#btn-chart-search').onclick = searchPhiraCharts;
    $('#chart-q').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); searchPhiraCharts(); }
    });
    $('#chart-list').addEventListener('click', (e) => {
      const it = e.target.closest ? e.target.closest('.citem') : null;
      if (it && it.dataset.id) importPhiraChart(it.dataset.id, it);
    });
    $('#btn-preview').onclick = async () => {
      if (!state.buffer) { toast('音频还没准备好'); return; }
      stopPreview();
      const ctx = getCtx();
      const s = ctx.createBufferSource();
      s.buffer = state.buffer;
      s.connect(ctx.destination);
      const start = Math.min(state.buffer.duration * 0.28, 30);
      s.start(0, start, 20);
      s.onended = () => { if (state.previewSrc === s) state.previewSrc = null; };
      state.previewSrc = s;
      toast('试听 20 秒…');
    };

    // 结算
    $('#btn-again').onclick = () => {
      $('#ov-result').classList.remove('show');
      setTimeout(() => launchStage(state.current, state.chart), 60);
    };
    $('#btn-back').onclick = () => { $('#ov-result').classList.remove('show'); setView('home'); };

    // 偏移微调
    const adjustOffset = (d) => {
      state.settings.offset = Math.max(-200, Math.min(200, state.settings.offset + d));
      applySettingsUI();
      saveSettings();
    };
    $$('[data-off]').forEach((b) => { b.onclick = () => adjustOffset(Number(b.dataset.off)); });

    // 设置项
    $('#set-speed').oninput = (e) => {
      state.settings.speed = Number(e.target.value);
      $('#set-speed-v').textContent = state.settings.speed.toFixed(2);
      saveSettings();
    };
    $('#set-bright').oninput = (e) => {
      state.settings.brightness = Number(e.target.value);
      $('#set-bright-v').textContent = state.settings.brightness;
      saveSettings();
    };
    $$('#set-strict button').forEach((b) => {
      b.onclick = () => {
        state.settings.strict = b.dataset.v;
        applySettingsUI();
        saveSettings();
      };
    });
    $$('#set-fail button').forEach((b) => {
      b.onclick = () => { state.settings.fail = b.dataset.v === 'on'; applySettingsUI(); saveSettings(); };
    });
    $('#btn-clear-chart').onclick = async () => {
      if (window.pulse) await window.pulse.chart.clear();
      toast('已清空谱面缓存');
    };
    $('#btn-clear-records').onclick = () => {
      state.records = [];
      localStorage.removeItem('pulse.records');
      renderRecords();
      toast('已清空成绩记录');
    };

    // ---- 画面 / 主题 / 音频 / 键位 ----
    bindExtendedSettings();

    // 每日推荐 / 播放器 / 便签
    $('#btn-daily-refresh').onclick = () => loadDaily(true);
    bindMemo();

    // 本地音乐
    $('#btn-import-files').onclick = async () => {
      const r = await window.pulse.dialog.pickAudio();
      if (r && r.ok) importPaths(r.data);
    };
    $('#btn-import-folder').onclick = async () => {
      const r = await window.pulse.dialog.pickFolder();
      if (r && r.ok && r.data) importPaths([r.data]);
    };
    $('#btn-rescan').onclick = async () => {
      if (!state.local.length) { toast('先导入一些歌吧'); return; }
      const dirs = [...new Set(state.local.map((t) => t.path.replace(/[\\/][^\\/]+$/, '')))];
      await importPaths(dirs);
    };

    // 登录
    $$('#prov-tabs button').forEach((b) => { b.onclick = () => switchProv(b.dataset.p); });
    $('#btn-qr-refresh').onclick = refreshQR;
    $('#btn-logout').onclick = logoutCurrent;
    $('#btn-qq-window').onclick = () => {
      if (window.pulse && window.pulse.login && window.pulse.login.qqWindow) {
        $('#prov-status').innerHTML = '已打开 QQ 音乐登录窗口，请在窗口内扫码登录…';
        window.pulse.login.qqWindow().catch(() => toast('打开登录窗口失败'));
      } else toast('QQ 音乐登录窗口仅在桌面版可用');
    };
    $('#btn-qq-cookie').onclick = async () => {
      const ck = $('#qq-cookie-input').value.trim();
      if (!ck) return toast('请先粘贴 Cookie');
      $('#prov-status').innerHTML = '正在校验 Cookie…';
      const r = await API.qqCookieLogin(ck).catch((e) => ({ loggedIn: false, message: e.message }));
      if (r && r.loggedIn) onLoginSuccess('qq');
      else $('#prov-status').innerHTML = '<span style="color:#ff7aa8">登录失败：' + escapeHtml((r && (r.message || r.error)) || 'Cookie 无效') + '</span>';
    };

    // 键盘
    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea';
      if (e.key === 'Escape') {
        if ($('#ov-settings').classList.contains('show')) { $('#ov-settings').classList.remove('show'); return; }
        if ($('#ov-chart').classList.contains('show')) { $('#ov-chart').classList.remove('show'); return; }
        if ($('#ov-song').classList.contains('show')) { $('#ov-song').classList.remove('show'); return; }
        if ($('#ov-result').classList.contains('show')) {
          const rov = $('#ov-result');
          if (e.repeat || (rov._openedAt && Date.now() - rov._openedAt < 900)) return;
          rov.classList.remove('show'); setView('home'); return; }
        // 对局内 ESC 由 Phira 内核自己处理（暂停/退出），渲染层不拦截
      }
      if (typing) return;
      if ($('#ov-song').classList.contains('show') && e.code === 'Space') {
        e.preventDefault();
        if (!$('#btn-start').disabled) startGame();
        return;
      }
    });
  }

  /* ---------------- 启动 ---------------- */
  async function init() {
    runSplash();
    bgfx = new BGFX($('#bgfx'));
    bind();
    await loadSettings();
    loadRecords();
    await loadLocal();
    updateAccountBtn();
    initLoginEvents();
    renderResults([]);
    // 主题 / 动态背景 / 音量 / 键位
    applyTheme();
    applyBackground();
    applyAudioVolumes();
    syncStageKeys();
    initPhiraEvents();
    initRemoteJobs();
    if (window.pulse && window.pulse.lan && window.pulse.lan.onPaired) {
      window.pulse.lan.onPaired(() => toast('手机已连接', 3000));
    }
    // AI 模型写谱状态提示
    updateMlHint();
    // 主页模块：播放器 / 每日推荐 / 便签墙
    initPlayer();
    loadDaily();
    loadMemo();
    // 调试/自检句柄（本地单机，无联网风险；也给控制台排查用）
    window.__nin = { state, accounts, loadMyPlaylists, openMinePlaylist, renderMinePlaylists };
    // 首屏轻微的入场动画
    document.body.style.opacity = '0';
    requestAnimationFrame(() => {
      document.body.style.transition = 'opacity .6s ease';
      document.body.style.opacity = '1';
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
