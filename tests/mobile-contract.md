# 纯手机可玩 · JS ↔ Java 接口契约（冻结版 v1）

本文件是「安卓壳原生侧」与「网页前端侧」两路并行开发的唯一接口约定。双方各自实现，不得单方面改名。

## 1. 页面加载

- WebView 入口 URL：`https://appassets.androidplatform.net/assets/www/index.html`
- 资源根：APK 内 `assets/www/`（由 `android-app/copy-assets.ps1` 从 `E:\NINGBeat\public\game\` 全量同步）
- `WebViewAssetLoader` 注册：
  - `"/assets/"` → `AssetsPathHandler`（映射到 APK `assets/`）
  - `"/media/"` → 自定义 `MediaHandler`（见第 4 节）
- WebView 设置：`setJavaScriptEnabled(true)`、`setDomStorageEnabled(true)`、`setAllowFileAccess(true)`、
  `setMediaPlaybackRequiresUserGesture(false)`、`setMixedContentMode(MIXED_CONTENT_ALWAYS_ALLOW)`、
  `setAllowFileAccessFromFileURLs(true)`、`setAllowUniversalAccessFromFileURLs(true)`（兜底）。
- `WebView.setWebContentsDebuggingEnabled(true)`（保留，便于 CDP 排查）。
- 页面域是 https 同源，`new Worker('js/analysis-worker.js')` 与 `fetch('/media/...')` 均同源，不需要 CORS 也能用；
  但仍必须在所有 `/media/` 响应里带上第 4 节的 CORS 头（保险）。

## 2. window.NbNative 方法表（Java 侧 `@JavascriptInterface`）

| 方法 | 返回 | 说明 |
|---|---|---|
| `getPrefs()` | String(JSON) | 沿用，SharedPreferences 整份 JSON |
| `setPrefs(json)` | void | 沿用 |
| `getInfo()` | String(JSON) | 沿用，追加 `"app":"ningbeat-android"`、`"version"` |
| `openExternal(url)` | void | 沿用 |
| `log(msg)` | void | 追加：写 `filesDir/nb-bridge.log`，用于证据留痕 |
| `pickAudio()` | void | 异步打开系统文件选择器多选 audio/\*；结果通过 JS 回调返回 |
| `addToLibrary(urisJson)` | void | 异步；`urisJson` 为 JSON 数组字符串；结果通过 JS 回调返回 |
| `listLibrary()` | String(JSON) | 同步读 `filesDir/library.json` |
| `removeTrack(key)` | String(JSON) | 同步删除并回写 |
| `readLyrics(key)` | String(JSON) | 读同名 .lrc 侧车（导入时缓存到 `filesDir/lyrics/<id>.lrc`），无则空串 |
| `getCover(key)` | String(JSON) | `{"ok":true,"url":"…/media/cover/<id>"}` 或 `{"ok":true,"url":""}` |
| `clearCache()` | String(JSON) | 清 `filesDir/charts`、`filesDir/covers`、`filesDir/lyrics`、`filesDir/cache` 与 prefs 里的 charts 缓存 |

JS→Java 异步回调（Java 用 `webView.evaluateJavascript` 在 UI 线程调用）：

- `window.__nbPickedAudio(json)` —— `pickAudio()` 完成时：`{"ok":true,"tracks":[…]} | {"ok":false,"error":"…"}`
- `window.__nbLibraryUpdated(json)` —— `addToLibrary()` / `removeTrack()` 完成后：`{"ok":true,"tracks":[…]}`

以上两个回调函数由 `android-bridge.js` 定义（即使前端暂时没用也要定义，避免 Java 调空）。

## 3. Track 对象（手机本地曲目 JSON）

```json
{
  "key": "local:<id>",
  "kind": "local",
  "id": "<16 位 hex>",
  "name": "歌名",
  "title": "歌名",
  "artist": "歌手",
  "album": "专辑",
  "duration": 213,
  "uri": "content://media/external/audio/media/1234",
  "path": "content://media/external/audio/media/1234",
  "cover": "https://appassets.androidplatform.net/media/cover/<id>",
  "sourceLabel": "本地文件",
  "lrc": ""
}
```

- `id` = `sha1(uri)` 前 16 位 hex（稳定、可做 `/media/` 的 key）。
- `duration` 单位秒（`MediaMetadataRetriever.METADATA_KEY_DURATION` 是毫秒，必须 /1000 取整）。
- `cover` 无内嵌封面时为 `""`（前端回退 `assets/cover-default.jpg`）。
- `path` 与 `uri` 同值，兼容 app.js 里 `track.kind === 'local'` 的旧字段。

## 4. /media 端点

| URL | 内容 |
|---|---|
| `GET /media/audio/<id>` | 音频字节流，**必须支持 Range**（`Range: bytes=a-b` → `206` + `Content-Range`）；`Content-Type` 取 ContentResolver 的 type，缺失时 `audio/mpeg` |
| `GET /media/cover/<id>` | 封面 jpg/png，`image/jpeg`；不存在 → 404 |
| `GET /media/lrc/<id>` | 歌词文本 `text/plain; charset=utf-8`；不存在 → 404 |

响应头（全部三个端点）：
```
Accept-Ranges: bytes
Access-Control-Allow-Origin: *
Access-Control-Allow-Headers: *
Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges
Cache-Control: no-store
```

- `id → uri` 由 `filesDir/library.json` 反查；查不到返回 404。
- 打开方式：`ContentResolver.openFileDescriptor(uri, "r")` → `new FileInputStream(pfd.getFileDescriptor())`，
  Range 用 `skip()` + 限定读取长度实现（不要一次性读整首歌进内存）。
- **不要**用 WebView 的 `file://` 访问音频文件。

## 5. 前端接线点（app.js 必须改的三处）

1. `fetchTrackBytes(track)`：`if (isMobileShell() && track.kind === 'local')` →
   `const r = await fetch('/media/audio/' + encodeURIComponent(track.id)); return await r.arrayBuffer();`
2. `getChart(...)` 第 632 行的 `window.__nbRemoteChart` 分支：**只有连了电脑才定义该函数**
   （`prefs.lan && prefs.lan.base` 存在时才挂），手机离线默认不定义 → 走本地 `analysis-worker`。
3. `launchStage(...)`：**不要**在 `window.pulse.phira` 上暴露 `launch` 方法 → 自动落到 L1105 之后的画布引擎分支。
   `pulse.phira` 其余成员（search/import/info/onEnded/stop…）保留空实现，避免 app.js 报错。

## 6. 设置面板（手机端）

- 隐藏：所有 `nb-desktop-only`（已有）。
- 新增（仅手机可见，`nb-android-only`）：
  - 曲库：`导入音乐`（调用 `NbNative.pickAudio()`）／`管理曲库`（切到「本地」页签）
  - 存储：`清除缓存`（`NbNative.clearCache()` + `pulse.chart.clear()`）
  - `Phira 内核（实验）`：灰置 disabled，右侧标「暂不可用」
  - `连接电脑（可选）`：打开二级面板，输入 `http://ip:port` + 配对码，保存到 `prefs.lan={base,pairCode}`；
    文案「可选：连接电脑后可用 QQ/汽水曲库与 AI 精修」
- 原 `set-lan`（手机联机）行整体并入「连接电脑」二级面板。

## 7. 不变量（两路都必须遵守）

- 桌面端行为零变化：一切手机分支都以 `window.NbNative` / `html.nb-android` 为开关。
- 不改 `E:\NINGBeat\.phira-ref`。
- `PhiraActivity` 与 `libphira.so` 保留在包里不删（本轮不调用）。
- `assets/` 根目录原有 Phira 资源（font.ttf 等）必须保留，`assets/www/` 与之并存。
