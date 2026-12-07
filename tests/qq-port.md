# QQ 音乐接入移植说明（手机版纯 JS 模块）

> 对照只读参考：`E:\NINGBeat\server.js`（桌面端，未改动）。
> 冻结契约：`tests/qq-api-contract.md`。
> 交付模块：`mobile-www/js/qq-api.js`；自测：`tests/qq-port-test.js`；实测结果：`tests/qq-port-result.txt`。

## 1. 模块结构

`qq-api.js` 是 UMD 纯浏览器 JS：浏览器环境挂到 `window.QQApi`，Node 环境 `module.exports` 同一份对象。
文件内部分为以下几块（与 server.js 行号一一对应）：

| 区块 | 对应 server.js | 说明 |
|---|---|---|
| 常量（URL / UA / 音质模板） | 1840–1845、1311–1317 | musicu / smartbox / musics / 旧版歌词四个端点；5 档音质文件名模板 |
| 自实现哈希 `_sha1` / `_md5` | 替代 `crypto.createHash` | UTF-8 字节流；sha1 用于搜索签名，md5 仅做自测向量校验 |
| Cookie 解析 | 1105–1238 | `parseCookieString` / `normalizeQQUin` / `qqCookieUin` / `qqCookieMusicKey` / `qqCookiePlaybackKey` / `decodeQQCookieValue` / `qqCookieNickname` |
| HTTP 适配层 | 1849–1877、2619–2634、2897–2907 | `requestText` / `qqMusicRequest` / `qqGetJSON`，一切请求走注入的 `setHttp` |
| 字段映射 | 3325–3397 | `qqAlbumCover` / `mapQQArtists` / `mapQQSmartSong` / `mapQQTrack` |
| 搜索 | 3399–3415、3417–3478、3480–3492、3587–3614 | smartbox 兜底 + musics.fcg 签名搜索 + 详情补全 + 去重 |
| 取流 vkey | 3621–3633、1318–1332、1277–1299、3705–3811 | 音质候选、会员提示、受限分类、vkey 解析 |
| 歌词 | 3872–3898、3900–3976 | HTML 实体反转义、base64 歌词解码、musicu 优先 + 旧版 fcg 兜底 |

模块内**没有** `require` / `process` / `fs` / Node `crypto` / `Buffer`；唯一外部输入是宿主注入的 HTTP 适配器。

## 2. 公开方法与实现要点

接口面严格按契约第 1 节：`setHttp / setCookie / setUin / isLoggedIn / getProfile / clearCookie / search / songUrl / lyric`。

### 2.1 注入与状态

- `setHttp(fn)`：注入请求适配器。`fn({url, method, headers, body}) => Promise<{status, headers, text}>`。模块自身不做 `fetch`。
- `setCookie(cookieStr)`：保存原始 Cookie 头字符串；空串表示匿名。
- `setUin(uin)`：登录 QQ 号（字符串），Cookie 里解析不到 uin 时回退使用。
- `isLoggedIn()`：Cookie 中能解析出非空 `uin` **且**有 `qqmusic_key / qm_keyst / music_key / p_skey / skey / psrf_* / wx*` 任一播放/会话 key 才算登录。
- `getProfile()`：返回 `{uin, nickname}`；昵称从 `ptnick_<uin>` / `ptnick_0<uin>` / `ptnick` / `nick` / `nickname` / `qq_nickname` 依次取值并解码。
- `clearCookie()`：清空 Cookie 与 uin 覆盖值。

### 2.2 `search(keywords, page = 1, limit = 20)`

1. 空关键词直接返回 `[]`；`limit` 夹到 1–30，`offset = (page-1)*limit`。
2. 先走 `musics.fcg?sign=<签名>` 全量搜索；失败或首屏为空且 `offset=0` 时，用 smartbox 接口兜底。
3. 对前 8 条逐条请求歌曲详情补全封面/专辑/时长（补全失败降级回搜索条目）；按 `mid/id/name|artist` 去重。
4. 返回契约 Track 数组：`id, mid, mediaMid, qqId, name, artist, album, cover, duration(秒), vip, playable`，字段名与契约一致。
   - `duration` 取自 `interval`（QQ 原始单位为秒，桌面端映射为毫秒；手机契约按秒，模块直接用秒）。
   - `vip`：`pay.pay_play` 为真即标记付费曲。
   - 任何 HTTP 非 200、JSON 解析失败、字段缺失都被吞成降级结果（`[]` / 保留原条目），不向上抛异常。

### 2.3 `songUrl(track)`

1. 取 `mid/ id`、`mediaMid`、`quality`；缺 mid 返回 `{url:'', error:'MISSING_MID'}`。
2. 生成 8 位随机 `guid`；从 Cookie 解析 `uin` 与播放 key。
3. 按音质偏好（默认 `hires`）从 5 档模板生成候选文件名，请求 `vkey.GetVkeyServer / CgiGetVkey`。
4. 响应有 `purl`：拼 `sip[0] + purl` 返回直链，附带 `quality/level/filename`。
5. 无 `purl`：按受限分类返回 `{url:'', vip, error, reason, qqCode, rawMessage, tried}`，不抛异常。
6. 与桌面端的差异：桌面端会对每个候选 URL 发 8KB 字节探针校验音频魔数；手机模块把这一步留给宿主/原生代理（契约第 4 节的字节代理负责 Range 流式转发），模块只做 vkey 解析与状态判定。

### 2.4 `lyric(track)`

1. 先用 musicu `PlayLyricInfo / GetPlayLyricInfo`（带 songMID / songID）。
2. 拿不到再兜底旧版 `fcg_query_lyric_new.fcg`。
3. 歌词文本先反转义 HTML 实体；外观是 base64 且不含 `[` 时按 UTF-8 解码；返回纯 LRC 字符串，失败返回 `''`。

## 3. QQ 侧接口实际形态

### 3.1 全量搜索（POST）

- URL：`https://u.y.qq.com/cgi-bin/musics.fcg?sign=<签名>`
- Method：`POST`；`Content-Type: application/json`
- UA：`QQMusic 14090508(android 12)`（注意：与其余接口的浏览器 UA 不同）
- Body：
  - `comm`：`ct:'11', cv:'14090508', v:'14090508', tmeAppID:'qqmusic', phonetype:'EBG-AN10', os_ver:'12', OpenUDID:'0', QIMEI36:'0', udid:'0', chid:'0', aid:'0', oaid:'0', taid:'0', tid:'0', wid:'0', uid:'0', sid:'0', modeSwitch:'6', teenMode:'0', ui_mode:'2', nettype:'1020'`
  - `req`：`module: music.search.SearchCgiService`，`method: DoSearchForQQMusicMobile`，`param: {search_type:0, searchid, query, page_num, num_per_page, highlight:0, nqc_flag:0, multi_zhida:0, cat:2, grp:1, sin:offset, sem:0}`
- **签名算法**（`qqSearchSign`，逐字照搬 server.js 3417–3425）：
  1. 对请求体原文做 **SHA1** hex；
  2. `part1` 取哈希位 `[23,14,6,36,16,40,7,19]`，`part2` 取 `[16,1,32,12,19,27,8,5]`；
  3. 20 字节固定乱序表 `[89,39,179,150,218,82,58,252,177,52,186,123,120,64,242,133,143,161,121,179]` 依次与哈希每两字节 XOR，结果 base64 后去掉 `\ / + =`；
  4. 拼 `zzc` + `part1` + `middle` + `part2`，整体转小写。
- 响应路径：`json.req.data.body.item_song`（或 `body.song.list` / `body.list`），条目内层可能是 `track_info / songInfo / songinfo / song`。

### 3.2 联想词兜底（GET）

- URL：`https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg`
- 参数：`format=json&key=<kw>&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`
- Header：`Referer: https://y.qq.com/`，浏览器 UA。
- 响应：`data.song.itemlist`。

### 3.3 歌曲详情（POST musicu）

- URL：`https://u.y.qq.com/cgi-bin/musicu.fcg`
- Header：`Referer: https://y.qq.com/`，浏览器 UA，`Content-Type: application/json;charset=UTF-8`；登录态带 `Cookie`。
- Body：`comm:{ct:24, cv:0}`，`songinfo:{module: music.pf_song_detail_svr, method: get_song_detail_yqq, param:{song_mid}}`。
- 响应：`json.songinfo.data.track_info`。

### 3.4 vkey 取流（POST musicu）

- URL：`https://u.y.qq.com/cgi-bin/musicu.fcg`
- Body：
  - `comm`：`{uin, format:'json', ct: musicKey?19:24, cv:0}`；有播放 key 时加 `authst=musicKey`。
  - `req_0`：`module: vkey.GetVkeyServer`，`method: CgiGetVkey`，`param:{guid, songmid[], songtype[], uin, loginflag:1, platform:'20', filename[]}`。
- 音质文件名模板：

  | prefix | ext | level | 标签 |
  |---|---|---|---|
  | RS01 | .flac | hires | Hi-Res FLAC |
  | F000 | .flac | lossless | 无损 FLAC |
  | M800 | .mp3 | exhigh | 320k MP3 |
  | M500 | .mp3 | standard | 128k MP3 |
  | C400 | .m4a | aac | AAC/M4A |

- 响应：`req_0.data.midurlinfo[]`（`purl / filename / result / code / msg / tips`），`req_0.data.sip[]`（直链前缀，缺省 `https://ws.stream.qqmusic.qq.com/`）。
- 受限判定：无会话 → `login_required`；`104003` 缺播放 key → `login_required`；`104003` 有会话 → `copyright_unavailable`；文案含 vip/会员/付费/购买/数字专辑/pay → `paid_required`；其余非零码 → `copyright_unavailable`；无地址 → `url_unavailable`。

### 3.5 歌词（优先 POST musicu，兜底 GET）

- 优先：`musicu.fcg`，`lyric:{module: music.musichallSong.PlayLyricInfo, method: GetPlayLyricInfo, param:{songMID?, songID?}}`，响应 `lyric.data.lyric / trans / qrc / roma`。
- 兜底：`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg`，参数 `songmid, songtype=0, format=json, nobase64=1, g_tk=5381, loginUin=<uin|0>, hostUin=0, inCharset=utf8, outCharset=utf-8, notice=0, platform=yqq.json, needNewCode=0`，`Referer: https://y.qq.com/portal/player.html`。

## 4. 匿名态 vs 登录态差异

| 能力 | 匿名（Cookie 空） | 登录态 |
|---|---|---|
| 全量搜索 | 可用（本次实测中文/英文均 200 返回 10 条） | 可用，结果一致 |
| 联想词兜底 | 可用 | 可用 |
| 歌曲详情 | 可用 | 可用 |
| 歌词 | 可用（本次实测拿到完整 LRC） | 可用 |
| vkey 取流 | 免费曲可能返回低音质直链；付费/会员曲返回 `url:''` + `login_required/paid_required`，本次实测匿名返回 `qqCode=104003`，未抛异常 | 带 `uin + qm_keyst/qqmusic_key` 后 `comm.ct=19` 并带 `authst`，按会员等级返回对应音质 purl |

登录态判定只依赖本地 Cookie 解析，不主动拉取会员信息；是否 VIP 曲以搜索/详情里的 `pay.pay_play`、`privilege` 为准。

## 5. 已知脆弱点（QQ 侧一旦改动就会失效）

1. **搜索签名**：`musics.fcg?sign=` 的 SHA1 取位、XOR 乱序表、base64 去字符规则全部硬编码；QQ 换签名算法或下线该 CGI，搜索即失效。
2. **搜索 comm 字段**：`cv/v=14090508`、`phonetype=EBG-AN10`、`nettype=1020`、`tmeAppID=qqmusic` 等安卓端伪装字段，版本号过期可能被降级或风控。
3. **vkey 文件名前缀/扩展名**：`RS01/F000/M800/M500/C400` 五档模板对应音质，前缀调整会导致 filename 不被识别。
4. **响应字段路径**：搜索条目内层 `track_info/songInfo/songinfo/song`、详情 `songinfo.data.track_info`、vkey `req_0.data.midurlinfo`、歌词 `lyric.data.lyric` 都是历史兼容路径，QQ 改结构需同步映射器。
5. **风控**：匿名高频请求可能触发 403 / 滑块验证；适配器需自行限速（自测适配器串行 + 400–800ms 间隔）。若匿名搜索被风控，应按实际状态码上报，不做绕过。
6. **Cookie 解码**：昵称等字段存在 hex / percent / unicode 转义 / 拉丁-UTF8 混码多种形态；浏览器环境无 `Buffer` 与 gb18030 `TextDecoder`，模块只保留了 utf8 解码与转义反转义，极少数中文昵称可能解码不完整（不影响取流/搜索/歌词）。
7. **歌词 base64**：旧版接口部分歌词以 base64 返回；`atob` 在宿主 WebView 需可用（现代 WebView 均支持）。
8. **详情补全上限**：模块为控制请求数只补全前 8 条；靠详情补齐的封面/专辑在第 9 条之后可能为空。

## 6. 手机端如何等价运行

手机 WebView 里只需要注入一个 HTTP 适配器，业务逻辑与 Node 自测完全同一份：

```js
// 1. 加载 qq-api.js 后，注入原生代理（契约 2.1）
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
// 原生完成后：window.__nbHttp(id, respJson)，respJson = {status, headers, text}

// 2. 冷启动恢复登录态（契约第 5 节）
QQApi.setCookie(prefs.qq.cookie || '');
QQApi.setUin(prefs.qq.uin || '');

// 3. 之后直接调用：const songs = await QQApi.search('Whiplash');
```

- 模块不区分运行环境：浏览器 / Node / WebView 行为一致，差异只在 `setHttp` 背后是原生代理还是 `node:https`。
- 取流直链在手机端走契约第 4 节的音频字节代理（带 Referer，支持 Range）；模块本身不发音频请求。
- 自测复现：`node E:\NINGBeat\tests\qq-port-test.js`（无 npm 依赖）。

## 7. 本次自测结论（2026-12-03）

- PASS：sha1 / md5 测试向量、匿名中文搜索（周杰伦，10 条，首条《发如雪》299s）、匿名英文搜索（whiplash，10 条，aespa《Whiplash》183s）、假 Cookie 登录态解析（uin `123456`）、songUrl 降级状态可读、lyric 拿到完整 LRC。
- 受限项：匿名态 vkey 返回 `url:''`，`reason=login_required`，`qqCode=104003`；链路已通（vkey 接口 200、sip 已下发），仅匿名无播放授权，未拿到可探测直链，因此音频 Range 探针未执行。登录态接入后可补测直链 200/206 与 `audio/*` Content-Type。
