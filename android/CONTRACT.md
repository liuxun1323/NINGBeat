# NING Beat 安卓版 · 局域网联机接口契约（v1）

架构：**手机 App = Capacitor 壳（WebView 直接加载电脑端提供的 NING Beat 网页界面）+ 原生 Phira 模块**。
电脑端（Electron）在局域网开放 HTTP 服务；曲库 / 登录 / 歌词 / 音频代理 / **写谱（含 AI 精修）** 全部由电脑完成，
手机只负责浏览界面、下载谱面包（pez）、用原生 Phira 内核打谱。

## 1. 电脑端 HTTP 服务（server.js，Electron 主进程）

- 设置项：`settings.lan = { enabled: boolean, port: number(默认 23333), pairCode: 6 位数字 }`，持久化在现有 settings 文件。
- `enabled=true` 时监听 `0.0.0.0:port`（桌面窗口仍用同一端口）；端口被占用则依次 +1 重试并在 UI 显示实际端口。
- 鉴权：来源非 loopback 的请求必须携带 cookie `nb_pair=<pairCode>` 或 header `X-NB-Pair: <pairCode>`，否则 403。
  - 免鉴权：`GET /pair?code=<code>&next=<path>`（code 正确则 Set-Cookie nb_pair，302 跳到 next，默认 `/game/index.html`）。
  - `GET /api/pair/check`：已授权返回 `{ok:true, app:'NING Beat', version, lanName}`，否则 401。
  - `GET /api/pair/info`：仅 loopback，返回 `{port, pairCode, ips:[局域网 IPv4...]}`，桌面 UI 用。
- 静态页面：手机 WebView 加载 `http://<pc-ip>:<port>/game/index.html`（现有静态服务即可，需确认带 cookie 的非 loopback 请求能访问 `/game/*`、`/assets/*`）。

### 远程写谱任务
- `POST /api/remote/chart`  body `{ track, diff:'normal'|'hard'|'inferno', refine?:boolean, export?:boolean }` → `{ jobId }`
- `GET  /api/remote/job/:id` →
  `{ status:'queued'|'running'|'done'|'error', progress:0-100, step:string,`
  `  result?: { chart, lyrics:[{t,end,text}], bpm, notes, refineUsed:boolean, pezId?:string }, error?:string }`
- `GET /api/remote/pez/:pezId` → `application/octet-stream`（pez 文件流，响应头 `X-NB-Notes: <notes>`），pezId 30 分钟后过期。
- 实现：主进程把任务发到渲染进程（`remote:job` 事件）；渲染进程在 app.js 里暴露
  `window.__nbRemoteGenerate(track, diff, { refine, export })`：复用 `prepareAudio / loadLyrics / getChart / phiraAudioPath / phiraCoverPath`
  流程；进度通过 `window.pulse.remote.progress(jobId, progress, step)` 回传，结束用 `window.pulse.remote.done(jobId, resultOrError)`。
  `export:true` 时渲染进程再调用新 IPC `phira:export-pez`（主进程用 `tools/phira-export.js` 的 `exportPez`，输出到 `%TEMP%/ningbeat-phira/remote/<id>.pez`）
  拿到 `{ pezId, notes, bytes }` 一并放进 result。

## 2. 手机端（原生 Android App，E:\NINGBeat\android-app，不用 Capacitor）

- 单模块 Gradle 工程（Java 21，AGP 8.x，Gradle 8.11 直接放在 `E:\NINGBeat\.android-sdk\gradle\`，不用 wrapper）。应用名 NING Beat，包名 `com.ningbeat.beat`。
- `MainActivity` = 全屏 WebView，首屏本地 `assets/setup.html`（输入电脑 IP:端口 与配对码 → `GET /pair?code=..&next=/game/index.html`，WebView 持有 cookie）→ 之后所有相对路径 `/api/*`、`/game/*` 直接命中电脑；电脑不可达时显示"请先打开电脑端 NING Beat 并开启手机联机"。
- JS 桥：`webView.addJavascriptInterface(new NbBridge(), "NbNative")`，方法：
  - `String getPrefs()` / `void setPrefs(String json)`（设置/曲库/成绩等持久化，走 SharedPreferences）
  - `void launch(String pezUrl, boolean autoplay, String lyricsJson, String title)`（下载 pez → 解压 → 启动 PhiraActivity；对局结束后在 UI 线程 `evaluateJavascript("window.__nbPhiraEnded(<json>)")`，json = `{code, result}`）
  - `void openExternal(String url)`
  - `String getInfo()` → `{version, sdk}`
- `public/game/js/android-bridge.js`（由电脑端页面加载，放在 app.js 之前）：仅在 `window.NbNative` 存在时定义 `window.pulse`，
  签名与 `desktop-game/game-preload.js` 一致（settings/library/chart 走 NbNative prefs；`refine.info()` 返回 `{exists:false}`；`win.*`/`dialog.*`/`local.*`/`login.*` 为安全空实现；`openExternal` 用 NbNative）。
  - `window.__nbRemoteChart(track, diff, onStage)`：`POST /api/remote/chart` → 轮询 job → 返回与本地 `getChart` 相同结构的 chart（`chart.data.notes`、`bpm` 等），并把 `lyrics` 挂到 `window.__nbRemoteLyrics`、`pezId` 挂到 `chart.__nbPezId`。
  - `pulse.phira.launch({ chart, diff, name, artist, charter, autoplay, lyrics, track })`：
    若 `chart.__nbPezId` 不存在则 `POST /api/remote/chart {track, diff, export:true}` 拿 pezId → `NbNative.launch('/api/remote/pez/'+pezId, autoplay, JSON.stringify(lyrics), name)`
    → 返回 `{ ok:true, notes }`；`window.__nbPhiraEnded(msg)` → `pulse.phira.onEnded` 的回调。
- 原生 Phira：`quad_native.QuadNative`（miniquad + Phira 的全部 native 方法）+ `com.ningbeat.phira.PhiraActivity`（横屏全屏 SurfaceView）。
  onCreate 顺序：`setDataPath(filesDir)` → `setTempDir(cacheDir)` → `setDpi(densityDpi)` → `initializeEnvironment` →
  `setNingEnv(key,value)`×N（`NINGBEAT_CHART`=<解压后的谱面目录>, `NINGBEAT_AUTOPLAY`, `NINGBEAT_LYRICS`, `NINGBEAT_RESULT`, `NINGBEAT_SKIN=1`）
  → `activityOnCreate(this)`（同步阻塞到对局结束）→ `finish()`。插件读取 result JSON 后回调 WebView。
- jniLibs/arm64-v8a：`libphira.so`（来自 Agent A 的 cargo ndk 产物）+ `libc++_shared.so`（官方 APK 解包目录）。
- `assets/`：Phira 运行资源（`font.ttf / phigros.ttf / bold.ttf / *.ogg / respack/(霞皮肤) / rank/ / mod/` 等，取 `E:\NINGBeat\.phira-ref\phira-main\target\release\assets` 覆盖 `phira/assets` 源），注意与 `assets/setup.html` 共存。

## 3. 关键路径
- Phira 源码：`E:\NINGBeat\.phira-ref\phira-main`（已在 `phira/src/lib.rs` 增加 `setNingEnv`、`prprActivityOnDestroy` 在 NING 模式下不再 `process::exit`）
- 官方 APK 解包：`E:\NINGBeat\android\apk-base\ext`
- SDK：`E:\NINGBeat\.android-sdk`；JAVA_HOME=`E:\java`
