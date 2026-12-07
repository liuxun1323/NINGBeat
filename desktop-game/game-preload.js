const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('pulse', {
  appInfo: () => invoke('app:info'),
  win: {
    minimize: () => invoke('win:minimize'),
    toggleMax: () => invoke('win:toggle-max'),
    close: () => invoke('win:close'),
    isMax: () => invoke('win:is-max'),
    setFullscreen: (on) => invoke('win:set-fullscreen', !!on),
    isFullscreen: () => invoke('win:is-fullscreen'),
    setSize: (w, h) => invoke('win:set-size', { w, h }),
    setTitle: (t) => invoke('win:set-title', t),
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (s) => invoke('settings:set', s),
  },
  library: {
    get: () => invoke('library:get'),
    set: (l) => invoke('library:set', l),
  },
  dialog: {
    pickAudio: () => invoke('dialog:pick-audio'),
    pickFolder: () => invoke('dialog:pick-folder'),
    pickBg: (kind) => invoke('dialog:pick-bg', kind),
  },
  bgFileExists: (p) => invoke('bg:file-exists', p),
  // QQ 音乐登录窗口（官方页面扫码 / 密码），结果通过 'login:event' 推送
  login: {
    qqWindow: () => invoke('login:qq-window'),
    qqClose: () => invoke('login:qq-close'),
    qqInfo: () => invoke('login:qq-info'),
    qqClear: () => invoke('login:qq-clear'),
    onEvent: (cb) => { const h = (_e, m) => cb(m); ipcRenderer.on('login:event', h); return () => ipcRenderer.removeListener('login:event', h); },
  },
  local: {
    scan: (dirs) => invoke('local:scan', { dirs }),
    readFile: (p) => invoke('local:read-file', p),
    readText: (p) => invoke('local:read-text', p),
    exists: (p) => invoke('local:exists', p),
  },
  chart: {
    get: (key) => invoke('chart:get', key),
    set: (key, chart) => invoke('chart:set', { key, chart }),
    clear: () => invoke('chart:clear'),
    importFile: (p) => invoke('chart:import-file', p),
  },
  phira: {
    search: (q) => invoke('phira:search', q),
    import: (id) => invoke('phira:import', id),
    launch: (payload) => invoke('phira:launch', payload),
    stop: () => invoke('phira:stop'),
    info: () => invoke('phira:info'),
    // 把 Web Audio 解出的 PCM 写成 Phira 能读的 WAV
    writeWav: (payload) => invoke('phira:write-wav', payload),
    // 远程写谱：导出 .pez 谱面包，返回 { pezId, notes, bytes }
    exportPez: (payload) => invoke('phira:export-pez', payload),
    onEnded: (cb) => { const h = (_e, m) => cb(m); ipcRenderer.on('phira:ended', h); return () => ipcRenderer.removeListener('phira:ended', h); },
  },
  // 远程写谱任务（主进程派发 → 渲染进程执行 → 进度/结果回传）
  remote: {
    onJob: (cb) => { const h = (_e, m) => cb(m); ipcRenderer.on('remote:job', h); return () => ipcRenderer.removeListener('remote:job', h); },
    progress: (jobId, progress, step) => invoke('remote:progress', jobId, progress, step),
    done: (jobId, res) => invoke('remote:done', jobId, res),
  },
  // 局域网联机设置（桌面 UI）
  lan: {
    info: () => invoke('lan:info'),
    apply: (cfg) => invoke('lan:apply', cfg),
    regenerate: () => invoke('lan:regenerate'),
    onPaired: (cb) => { const h = (_e, m) => cb(m); ipcRenderer.on('remote:paired', h); return () => ipcRenderer.removeListener('remote:paired', h); },
  },
  // ML 写谱：ChartNet 模型推理（主进程 → Python sidecar），PCM 进 / v3.6 谱面出
  ml: {
    info: () => invoke('ml:info'),
    generate: (job) => invoke('ml:generate', job),
  },
  openExternal: (url) => invoke('app:open-external', url),
});
