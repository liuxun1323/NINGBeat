# 手机版 QQ 音乐接入 · 三方接口契约（冻结 v1）

目标：手机 App 内「登录 QQ 音乐（WebView）→ 搜全部歌（含 VIP）→ 取直链 → 本地写谱 → 对局」。
三份工作（QQ 逻辑移植 / 安卓原生代理 / L2B 页面）各自独立开发，靠本文件对齐。**任何一方不得单方面改名。**

---

## 1. `window.QQApi`（页面侧模块，文件 `mobile-www/js/qq-api.js`）

```js
window.QQApi = {
  // —— 注入（由宿主环境调用一次）——
  setHttp(fn),          // fn({url, method='GET', headers={}, body=null}) => Promise<{status, headers, text}>
  setCookie(cookieStr), // 原始 Cookie 头字符串；空串表示未登录
  setUin(uin),          // 登录 QQ 号（字符串，可空）

  // —— 状态 ——
  isLoggedIn(),         // => boolean（cookie 里有 uin + qqmusic_key/skey 才算登录）
  getProfile(),         // => {uin, nickname}
  clearCookie(),

  // —— 业务 ——
  search(keywords, page = 1, limit = 20),
  //   => Promise<Array<Track>>
  songUrl(track),       // => Promise<{url, quality, trial:boolean, error?:string}>
  lyric(track),         // => Promise<string>（LRC 文本，失败返回 ''）
}
```

### Track 结构（`search` 返回，字段名照抄，不许自创）
```js
{
  id:      "000NVIwc0ezTOD",   // songmid（QQ 的 mid 串）
  mid:     "000NVIwc0ezTOD",
  mediaMid:"003...",           // 取流用（缺失时回退 mid）
  qqId:    123456789,          // 数字 songid（部分接口要）
  name:    "歌名",
  artist:  "歌手A / 歌手B",     // 多歌手用 " / " 连接
  album:   "专辑名",
  cover:   "https://y.gtimg.cn/music/photo_new/T002R300x300M000<albumMid>.jpg",
  duration:213,                // 秒
  vip:     false,              // 是否 VIP 曲（搜到但未登录可能取不到流）
  playable:true
}
```

---

## 2. HTTP 适配器 `setHttp` 的两种实现

### 2.1 手机（安卓原生代理，绕开 CORS）
页面注入：
```js
QQApi.setHttp(function (req) {
  return new Promise(function (resolve, reject) {
    var id = 'h' + (++seq);
    pending[id] = { resolve, reject };
    try { NbNative.httpFetch(id, JSON.stringify(req)); }
    catch (e) { delete pending[id]; reject(e); }
    setTimeout(function () {
      if (pending[id]) { delete pending[id]; reject(new Error('native http timeout')); }
    }, 15000);
  });
});
// 原生完成后调用：
window.__nbHttp = function (id, respJson) {
  var p = pending[id]; if (!p) return; delete pending[id];
  var r = JSON.parse(respJson);
  if (r && r.error) p.reject(new Error(r.error)); else p.resolve(r);
};
```

### 2.2 Node（离线自测，`tests/qq-port-test.js` 用）
用 `node:https` 直接发，不经过任何代理。**这份自测必须在没有手机的情况下跑通**。

---

## 3. 原生桥新增（`NbBridge.java`）

| 方法 | 形态 | 说明 |
|---|---|---|
| `httpFetch(String reqId, String reqJson)` | void（异步） | `reqJson = {"url","method","headers","body"}`；后台线程执行；完成后 `runOnUiThread` 调 `window.__nbHttp('<reqId>', '<respJson>')` |
| `qqLogin()` | void（异步） | 打开 `QqLoginActivity`（内置 WebView 加载 `https://y.qq.com/`），用户登录完成后回调 `window.__nbQqLogin(json)` |
| `qqLogout()` | void | 清 CookieManager 里 y.qq.com 域 Cookie + 清 prefs.qq |

`window.__nbHttp(reqId, respJson)` 的 `respJson`：
```json
{"status":200,"headers":{"content-type":"application/json"},"text":"<响应正文，UTF-8 解码>"}
```
失败时：`{"error":"<原因>"}`（超时/网络异常/DNS 失败）。

`window.__nbQqLogin(json)`：
```json
{"ok":true,"cookie":"uin=o123; qqmusic_key=...; ...","uin":"123","nickname":"昵称"}
```
取消/失败：`{"ok":false,"error":"..."}`

---

## 4. 音频字节代理（给 `decodeAudioData` 用）

```
GET https://appassets.androidplatform.net/media/proxy?u=<encodeURIComponent(音频直链)>
    &h=<base64url(JSON.stringify(请求头对象))>      // 可选，用于带 Referer/Cookie
```
- **必须支持 Range**（`206` + `Content-Range`），因为音频可能 10 MB+ 且 WebAudio 会分段要。
- 必须回 `Access-Control-Allow-Origin: *`、`Accept-Ranges: bytes`、`Cache-Control: no-store`。
- 只允许 `http/https` 的 `u`，拒绝 `file://`、`content://`、`javascript:` 等；对 `u` 做一次 `URL` 解析校验（防止 SSRF 打本机）。
- 响应体直接流式转发，不要整体读进内存。
- 失败：502 + JSON `{"error":"..."}`（同样带 CORS 头）。

页面侧使用：
```js
const url = 'https://appassets.androidplatform.net/media/proxy?u=' + encodeURIComponent(audioUrl);
const buf = await (await fetch(url)).arrayBuffer();
const audio = await ctx.decodeAudioData(buf);
```

---

## 5. 登录态存储

`prefs.qq = { cookie, uin, nickname, ts }`（存在 SharedPreferences 的整份 prefs JSON 里，与现有 `settings/library/charts` 同级）。
- 冷启动时页面读 `prefs.qq` → `QQApi.setCookie(prefs.qq.cookie)` + `setUin(prefs.qq.uin)`。
- `__nbQqLogin` 成功后页面写入 `prefs.qq` 并持久化。
- 退出登录：清 `prefs.qq` + `NbNative.qqLogout()`。

---

## 6. 不变量

- `E:\NINGBeat\server.js` **只读参考，禁止修改**（桌面端要照常工作）。
- `E:\NINGBeat\public\game\**` 冻结，禁止修改。
- 移植后的 `qq-api.js` 必须**浏览器可直接运行**（无 `require`、无 Node API），仅靠 `setHttp` 注入。
- 所有对外网络请求都要能被 Node 版适配器复现（保证"桌面验证通过 = 手机同一套逻辑"）。
