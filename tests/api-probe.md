# 第三方数据源公开接口侦察报告（N.I.N.G. Beat）

- 探测时间：2026-12-03（UTC+8）
- 方式：只读公开 HTTP 探测（PowerShell 7.6.4 / Invoke-WebRequest / System.Net.Http.HttpClient），未改动任何工程代码；未使用浏览器自动化。
- 机器可读版本：同目录 `api-probe.json`；原始响应落盘于 `tests/probe-out/raw-*.txt`，下载的前端 bundle 见 `tests/probe-js/`。
- 原则：探测不到即记「不可用」，不猜、不编。

## 一、结论速览

| 数据源 | 是否有公开接口 | 最小可用调用方式 |
| --- | --- | --- |
| Phira 官方谱面库 | **通（公开 GET，免登录）** | `GET https://api.phira.cn/chart?search=<关键词>&page=1&pageNum=20` → `{count, results[]}`；详情 `GET /chart/<id>`；谱面整包与曲绘取 `file` / `illustration` 字段里的 `/files/<uuid>` 地址 |
| Mineradio（mineradioplay.cn） | **不通（无公开搜索/取流接口）** | 公网仅是静态落地/下载站；搜索与取流逻辑在桌面端内置的本机 Node 服务（`server.js`，127.0.0.1:3000），不是可被我方 App 直接 fetch 的云接口 |

---

## 二、Phira 官方谱面库

### 2.1 线索来源（先读源码再打网络）

本地只读参考仓 `.phira-ref/phira-main`（Rust 客户端）里写死了接口约定：

- `phira/src/client.rs`：`API_URL`、查询构造 `order/tags/search/pageNum/page`、分页信封 `{count, results}`。
- `phira/src/client/model/chart.rs` / `collection.rs`：`Chart` 结构与 `QUERY_PATH = "chart"`。
- 官网前端 bundle `https://phira.moe/assets/main-Dt26WPeq.js`（已下载至 `probe-js/`）：常量 `Ws = "https://phira.5wyxi.com"`，axios 风格 `GET("/chart", {params})`、`/chart/{id}`、`/chart/popular`、`/chart/multi-get?ids=`。

### 2.2 接口规格（实测 200）

| 项 | 内容 |
| --- | --- |
| 主 Base（实测） | `https://api.phira.cn`（Cloudflare） |
| 备用镜像（实测） | `https://phira.5wyxi.com`（nginx，返回同构 JSON） |
| 列表/搜索 | `GET /chart?search=<kw>&page=<n>&pageNum=<size>` |
| 热门 | `GET /chart/popular?page=<n>` |
| 详情 | `GET /chart/<id>` |
| 批量（bundle 可见，未单独实测） | `GET /chart/multi-get?ids=<id1,id2,...>` |
| 方法 | GET |
| 鉴权 | **公开读不需要 token / Cookie**；仅登录、评分、审核、合集修改等写接口才需要 Bearer token |
| 请求头 | UA 任意；`Accept: */*` 即返回 JSON；实测带 `Origin: https://example.com` 响应头 `Access-Control-Allow-Origin: *` |

**查询参数**

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `search` | string | 曲名/曲师关键词；空串返回默认全量列表（实测 `count=9810`） |
| `page` | int | 1-based 页码 |
| `pageNum` | int | 每页条数（页面大小） |
| `order` | string | 可选，排序方式 |
| `tags` | string | 可选，逗号分隔标签，`-` 前缀排除 |
| `rating` | string | 可选，评分区间 `lo,hi` |
| `uploader` | int | 可选，按上传者筛选 |
| `type` / `division` | string | 可选，筛选条件 |

### 2.3 响应结构

外层信封：`{ "count": int, "results": Chart[] }`。

单个 Chart 对象字段（以实测 id=39468 样本为准）：

| 字段 | 类型 | 样本值 |
| --- | --- | --- |
| `id` | int | `39468` |
| `name` | string | `"Whiplash"` |
| `level` | string | `"IN Lv.13"` |
| `difficulty` | float | `13.500002`（定数） |
| `charter` | string | `"封茗云冰"`（谱师） |
| `composer` | string | `"aespa"`（曲师） |
| `illustrator` | string | `""`（画师，可能为空串） |
| `description` | string\|null | 简介文本 |
| `ranked` / `reviewed` / `stable` / `stableRequest` | bool | 状态位 |
| `illustration` | url（绝对） | `https://phira.5wyxi.com/files/02af94ee-7f05-4775-985f-f1c8120a4847` |
| `preview` | url（绝对） | `https://phira.5wyxi.com/files/6e05275f-5e7e-4196-8b79-a7c5642ebff2`（预览音频） |
| `file` | url（绝对） | `https://phira.5wyxi.com/files/e515d0da-9921-4f04-b964-865e20610b88`（谱面整包） |
| `uploader` | int | `886454` |
| `tags` | string[] | `["aespa","regular"]` |
| `rating` | float\|null | `0.93020195` |
| `ratingCount` | int | `8359` |
| `created` / `updated` / `chartUpdated` | ISO8601 string | `2025-06-10T09:41:03.670645Z` |
| `hidden` | bool | `false` |

### 2.4 证据片段（原始响应，截断）

**搜索 `search=aespa`，HTTP 200，`application/json`，CORS `*`：**

```json
{"count":5,"results":[{"id":39468,"name":"Whiplash","level":"IN Lv.13","difficulty":13.500002,
"charter":"封茗云冰","composer":"aespa","illustrator":"",
"illustration":"https://phira.5wyxi.com/files/02af94ee-7f05-4775-985f-f1c8120a4847",
"preview":"https://phira.5wyxi.com/files/6e05275f-5e7e-4196-8b79-a7c5642ebff2",
"file":"https://phira.5wyxi.com/files/e515d0da-9921-4f04-b964-865e20610b88",
"uploader":886454,"tags":["aespa","regular"],"rating":0.93020195,"ratingCount":8217,
"created":"2025-06-10T09:41:03.670645Z","hidden":false}, ...]}
```

**无匹配关键词 `search=blackpink`，HTTP 200：**

```json
{"count":0,"results":[]}
```

**详情 `GET /chart/39468`，HTTP 200：**

```json
{"id":39468,"name":"Whiplash","level":"IN Lv.13","difficulty":13.500002,"charter":"封茗云冰",
"composer":"aespa","illustrator":"","description":"b站封茗云冰视频BV1PJT2zrEVo ...",
"ranked":false,"reviewed":true,"stable":false,"stableRequest":false,
"illustration":"https://phira.5wyxi.com/files/02af94ee-7f05-4775-985f-f1c8120a4847",
"preview":"https://phira.5wyxi.com/files/6e05275f-5e7e-4196-8b79-a7c5642ebff2",
"file":"https://phira.5wyxi.com/files/e515d0da-9921-4f04-b964-865e20610b88",
"uploader":886454,"tags":["aespa","regular"],"rating":0.93020195,"ratingCount":8359,
"created":"2025-06-10T09:41:03.670645Z","updated":"2025-06-10T09:41:03.670645Z",
"chartUpdated":"2025-06-10T09:41:03.670645Z","hidden":false}
```

### 2.5 曲绘 / 文件下载与防盗链

- **URL 形态**：JSON 内为**绝对地址** `https://phira.5wyxi.com/files/<uuid>`；曲绘、预览音频、整包共用同一 `/files/<uuid>` 命名空间。
- **Referer 防盗链：未观察到。** 分别在「不带 Referer」与「带 `Referer: https://phira.moe/`」下 GET 曲绘，均返回 200，字节一致（4,287,082 B，WebP，首字节 `82 73 70 70` = RIFF/WEBP）。`<img>` 可直接加载。
- **302 签名 CDN**：GET `/files/<uuid>` 会 302 跳到腾讯 COS 上的限时签名链接：

  ```
  https://phira-cdn.5wyxi.com/02af94ee-...?sign=718bd455ba8992ff16eec55b07623da2&t=1796282263
  ```

  `sign` 为 md5 签名、`t` 为 Unix 时间戳；CDN 链接本身**限时**。应持久化稳定的 `/files/<uuid>` 句柄，播放/加载时再重新解析，不要缓存过期的签名 CDN 地址。
- **整包格式**：对 `file` 地址发 `Range: bytes=0-1023` 返回 **206**，首字节 `80 75 3 4` = `PK`（ZIP/PEZ 整包），压缩包内首条目为 `<id>.json`（样本 `909410307467324.json`）。
- **备用文件主机**：`https://api.phira.cn/files/<uuid>` 返回 **303** 跳转 CDN（与 5wyxi 主机等价）。
- 缩略图变体：`/files/<uuid>.thumbnail` 同样 200（样本 271,165 B WebP）。

### 2.6 官网 SPA 路径澄清

`https://phira.moe/` 是 Cloudflare 上的官网前端 SPA；猜测的 `https://phira.moe/api/v1/charts`、`/api/charts`、`/api/v3/chart` 全部回退到同一 HTML 首页（200 但 `text/html`，非 JSON）。真正的数据接口在 `api.phira.cn` / `phira.5wyxi.com`，不在 `phira.moe` 域下。

---

## 三、Mineradio（mineradioplay.cn）

### 3.1 结论：**未找到公开的搜索 / 取流接口（不可用）**

公网 `mineradioplay.cn` 是一个**静态营销 + 下载站**，不提供 Web 播放器，也不暴露任何 `/api/*`。

### 3.2 页面路径探测

| 候选 | 状态 | 说明 |
| --- | --- | --- |
| `https://mineradioplay.cn/` | 200 | 落地页 HTML 14,621 B，nginx，标题「Mineradio音乐播放器 - 沉浸式可视化开源播放器」 |
| `http://mineradioplay.cn/` | 200 | 同上 |
| `/app` | 404 | 无此路由 |
| `/play` | 404 | 无此路由 |
| `/m` | 404 | 无此路由 |
| `https://play.mineradioplay.cn/` | DNS 失败 | 「不知道这样的主机」 |
| `https://api.mineradioplay.cn/` | DNS 失败 | 子域无解析 |
| `https://www.mineradioplay.cn/` | DNS 失败 | 子域无解析 |
| `/tools/`、`/tools`、`/tools/index.html` | 404 | robots 提及但目录不存在 |
| `/robots.txt` | 200 | `Disallow: /go/`、`Disallow: /tools/` |
| `/sitemap.xml` | 200 | 仅收录根路径一条 |

**首页原始片段：**

```html
<title>Mineradio音乐播放器 - 沉浸式可视化开源播放器</title>
<meta name="description" content="Mineradio是一款专注沉浸式视听体验的开源音乐播放器，
支持粒子光影随节奏律动、全屏歌词舞台与桌面悬浮歌词，可登录主流音乐平台账号同步个人歌单...">
```

### 3.3 前端 JS 分析

首页只引用一个脚本 `js/script.js`（已下载至 `probe-js/mineradio-script.js`，4,757 B）。全文检索结果：

- `fetch(`、`axios`、`/api/`、`search`、`playUrl`、`song/url` —— **均无匹配**。
- 脚本只做：移动端菜单开合、图片灯箱、回到顶部、下载弹窗；唯一的 URL 表是下载二维码资源映射：

```js
const qrAssets = {"android": {"src": "images/...webp", "url": "https://mineradioplay.cn/go/android"},
"windows": {"src": "images/...webp", "url": "https://mineradioplay.cn/go/windows"},
"macos":   {"src": "images/...webp", "url": "https://mineradioplay.cn/go/macos"}};
```

即前端**没有任何到后端接口的网络调用**，不存在可从 JS 还原的搜索/取流路径。

### 3.4 接口猜测路径实测（全部 404）

| URL | 状态码 |
| --- | --- |
| `https://mineradioplay.cn/api` | 404 |
| `https://mineradioplay.cn/api/v1/search?keywords=a` | 404 |
| `https://mineradioplay.cn/api/search?keywords=a&limit=3` | 404 |
| `https://mineradioplay.cn/api/search?keywords=BLACKPINK` | 404 |
| `https://mineradioplay.cn/api/song/url?id=1` | 404 |
| `https://mineradioplay.cn/api/lyric?id=1` | 404 |
| `https://mineradioplay.cn/api/playlist` | 404 |
| `https://mineradioplay.cn/search?keywords=a` | 404 |

### 3.5 下载跳转

三个下载入口均 **302** 到同一个夸克网盘分享页（不是音频/API 资源）：

```
/go/android  -> 302 -> https://pan.quark.cn/s/bc35f1a49247
/go/windows  -> 302 -> https://pan.quark.cn/s/bc35f1a49247
/go/macos    -> 302 -> https://pan.quark.cn/s/bc35f1a49247
```

### 3.6 为什么公网取不到流

Mineradio 的搜索/取流能力来自桌面端**内置的本机 Node 服务**（上游 `server.js`，默认 `127.0.0.1:3000`），在本机代理网易云 / QQ / 酷狗 / 汽水等平台，路由形如 `/api/search`、`/api/qq/search`、`/api/kugou/search`、`/api/song/url`、`/api/lyric`，且依赖本机登录 Cookie/扫码态。这套服务：

- 不部署在 `mineradioplay.cn` 公网；
- 受本机回环地址与登录态约束；
- 音频地址多为平台侧临时签名链接，随平台会话与时效失效。

因此**我方 App 无法通过 fetch `mineradioplay.cn` 完成音乐搜索或取流**；若需要音乐源，只能走各平台官方/第三方公开渠道，或沿用本工程已有的本机代理方案。

### 3.7 CORS / 防盗链 / 签名结论

- CORS：公网无接口可测；落地页响应未返回 `Access-Control-Allow-Origin`。
- Referer / UA 防盗链：无接口可测；下载跳转 302 到第三方网盘。
- 音频 URL 签名：公网未返回任何播放地址，无样本可判；平台侧取流链接为临时签名、会过期（见 3.6）。

---

## 四、附：探测请求清单

完整的 URL / 状态码 / 备注见 `api-probe.json` 的 `attempted` 字段（共 40 条）。原始响应文件：`tests/probe-out/raw-*.txt`；下载 bundle：`tests/probe-js/phira-main-Dt26WPeq.js`、`tests/probe-js/mineradio-script.js`。
