# NOTICE

## N.I.N.G. Beat（本仓库，前称 PULSE）

N.I.N.G. Beat 是一个基于 Mineradio 源码的独立二创桌面音游，并非 Mineradio 官方作品，也未获得作者背书。

- 复用部分：`server.js` 及其依赖的各平台音源适配模块（`*-api.js`、`qishui-*`、`cuefield`、`dj-analyzer.js` 等）与整体视觉语言取样自 Mineradio。
- 新增部分：`desktop-game/`（Electron 主进程、窗口与 IPC）、`public/game/`（游戏前端、谱面分析算法、下落引擎、结算系统）。
- 本项目不沿用 Mineradio 的 Logo 与产品名称，游戏内与文档中均标注来源。
- 授权：本项目整体遵循 GPL-3.0（见 [LICENSE](./LICENSE)），与上游一致；Mineradio 的原创视觉设计与品牌标识仍归原作者 XxHuberrr 所有。
- 游戏内不包含、也不分发任何音乐文件，播放能力来自用户本机对各平台的访问权限。
- AI 精修谱面：`desktop-game/demucs-process.js` 使用 [Meta HT-Demucs](https://github.com/adefossez/demucs)（MIT）的 ONNX 导出权重
  `htdemucs_fp16weights.onnx`（来自 [StemSplitio/htdemucs-onnx](https://huggingface.co/StemSplitio/htdemucs-onnx)，MIT），
  通过 [onnxruntime-node](https://github.com/microsoft/onnxruntime)（MIT）在本机把歌曲分离为鼓 / 人声两轨，仅用于谱面分析，分轨结果不会保存或回放。
- 音游手感参考 Pigeon Games 的 Phigros（判定线 / 液态玻璃质感 / 打击音效思路），未使用其任何素材。
- 判定与谱面内核：`phira-dist/`（随包分发的 `phira-main.exe` 与 `assets/`）由开源项目 [Phira](https://github.com/TeamFlos/phira) v0.8.3（GPL-3.0）修改而来，
  仅保留其判定、谱面解析（RPE / PEC）、渲染与音频能力，接入本程序的曲库流程；修改点（直入对局、原生子窗口嵌入、NING 皮肤 HUD、全自动打谱开关、
  Chromium 表面避让）的完整源码见本仓库 `.phira-ref/phira-main/`，同样以 GPL-3.0 提供。
  Phira 的谱面与音乐版权归各自作者所有，本程序不分发任何来自 Phira 社区的谱面。
- `phira-dist/` 由 `tools/stage-phira.js` 从编译产物生成；Phira 资源（字体、着色器、贴图）来自其上游仓库的 `assets/`。

---

以下为上游 Mineradio 的第三方说明原文。

Mineradio 使用了以下第三方项目或服务。各项目版权归其原作者所有。

## Third-party Libraries

- Electron
- Three.js
- GSAP
- music-tempo
- NeteaseCloudMusicApi
- mpg123-decoder

## Community Contributions

- Cuefield AutoMix planner/runtime: adapted for experimental local testing from [SLYysl/cuefield-mineradio](https://github.com/SLYysl/cuefield-mineradio) at revision `c16f05a0bc731a49da7d42c135337fcac58f6dba` (GPL-3.0). The optional remote-feedback component from that repository is not included; Mineradio stores Cuefield ratings locally in the current user's data directory.
- Wallpaper Engine local-library detection and import UX: independently adapted from the approach used by [ww085213/Mineradio-LX-Music](https://github.com/ww085213/Mineradio-LX-Music) at commit `a5ef80a219709080700be5b1d00f1ea71a5a2576` (GPL-3.0). Mineradio only indexes local `project.json` metadata; it does not execute imported Web/Application projects or replace the user's existing background-media settings.
- Full-desktop main-window mode and home-dashboard information hierarchy: initially adapted from [ww085213/Mineradio-LX-Music](https://github.com/ww085213/Mineradio-LX-Music) at commit `82826df814c32853d99697c0ee60f749a2fcad79`, with the homepage refreshed against `812e2dc2e18bbc263e61dbd0206cb765e003d6e9` (GPL-3.0). Mineradio keeps its own provider, queue, playlist, listening-history, WorkerW validation, DPI, lifecycle, and cleanup implementations; see `docs/THIRD_PARTY_PORTS.md` in the corresponding source distribution.
- Qishui Passport Web QR authentication bridge: focused port from [Wx2yZx/Mineradio-Qishui-QR-Login](https://github.com/Wx2yZx/Mineradio-Qishui-QR-Login) at commit `aaadaab7d011714f94fbe45b382ba8dcc7cf17b9` (declared `GPL-3.0-only`). Only the official QR create/poll, security-signing host, session persistence, and second-verification path are integrated; Mineradio keeps its own catalogue, playlist, entitlement, and playback adapters. The bundled ByteDance/Qishui web security runtime resources remain the property of their respective rights holders and are used only to interoperate with the user's own official account session.

## Third-party Services

Mineradio 可能与网易云音乐、QQ 音乐等第三方音乐服务进行用户自有账号相关的本地客户端交互。

Mineradio 不是任何音乐平台的官方客户端，也不隶属于网易云音乐、QQ 音乐或腾讯音乐娱乐集团。请用户自行遵守对应平台的服务协议、版权规则和会员权益规则。

## Original Design

Mineradio 名称、MR Logo、界面视觉设计、启动动画方向、粒子视觉体验和电影镜头系统的产品表达属于作者原创设计。

emily 作为 Mineradio 早期视觉底层想法与 `emily` 视觉预设改进方向的共创者和灵感来源之一，特此致谢。

感谢小天才e宝、应春日、锋将军、軌跡、林中、骊、风痕、花椰菜🥦在早期体验、测试反馈和发布准备中的帮助。
