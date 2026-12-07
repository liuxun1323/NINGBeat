# N.I.N.G. Beat

一款 K-pop 风格的移动端音游。安卓壳应用（WebView 前端 + 自研桥接层）内嵌
[Phira](https://github.com/TeamFlos/phira) 内核（prpr 引擎）进行打歌，
并自带一套基于音频分析的 AI 写谱管线（人声/伴奏分轨 → 节拍网格 → 可打性规则 → 谱面生成）。

> 本仓库为**开源版**：不内置任何音乐平台的接入代码。README 中涉及的
> 「在线搜索歌曲并写谱」功能需要自行接入合法授权的音源（见下文「音源接入」）。

## 仓库结构

| 目录 | 内容 |
|---|---|
| `android-app/` | 安卓壳工程（Java，Gradle）：MainActivity（WebView 宿主）、NbBridge（JS↔原生桥）、PhiraActivity（内嵌内核对局页） |
| `mobile-www/` | 前端单页应用（原生 JS/CSS，无框架）：首页、AI 写谱（mineradio）、调拍面板、结算界面、在线曲库 |
| `docs/` | 构建说明、架构说明 |

打歌内核（Rust，含全部修改）在独立仓库 **`ningbeat-prpr`**，以 GPL-3.0 同步开源，
本仓库构建时通过 `NINGBEAT_KERNEL_DIR` 引用其 assets 与产物。

## 功能

- **打歌内核**：Phira（prpr）4 轨下落式音游，含判定、长按、变轨与结算
- **AI 写谱**：本地音频 → 鼓/人声分离（HPSS）→ 分段 BPM 与拍格修正 → 按角色出音符（人声 2 轨 + 伴奏 2 轨）→ 节奏型库与可打性规则 → 谱面
- **调拍面板**：BPM 显示与 ×2/÷2、相位微调、试听节拍、对拍率评分
- **自动演示**：内核级 autoplay，用于验证谱面可打性
- **评级**：Z（100%）/ S ≥90% / A ≥70% / B ≥50% / C，Z 级彩色
- **在线曲库**：通过社区镜像源浏览/下载 Phira 格式谱面（.pez）
- **开局保护**：防连点双层锁（JS 软锁 + 原生在飞锁）、加载遮罩、看门狗 CPU 心跳防误杀、触屏 CANCEL 宽限

## 音源接入（重要）

开源版删除了所有第三方音乐平台 API 代码（搜索、直链、登录）。前端保留
`window.QQApi` 调用面（`mobile-www/js/music-source.js` 为占位实现），接入方法：

1. 实现 `search(keywords, page, limit)` → 歌曲列表（`{id, mid, name, artist, cover, vip, fee, mediaMid}`）
2. 实现 `songUrl(track)` → `{url, quality, trial, vip, error}`（音频直链）
3. 实现 `lyric(track)` → LRC 文本（可留空）

请只接入**拥有合法授权**的来源。涉及平台非公开接口或绕过技术措施的实现请勿公开分发。

## 构建

见 [docs/BUILD.md](docs/BUILD.md)。快速路径：

```powershell
# 1. clone 本仓库与内核仓库（同级目录）
git clone https://github.com/<you>/ningbeat.git
git clone https://github.com/<you>/ningbeat-prpr.git

# 2. 构建（需要 JDK 21 与 Android SDK）
$env:JAVA_HOME = "<JDK21>"
$env:ANDROID_HOME = "<AndroidSDK>"
pwsh -NoProfile -File android-app\build.ps1
```

## 许可证

- 本仓库与内核仓库均以 **GPL-3.0** 发布（内核基于 Phira/prpr，见 NOTICE）
- `jniLibs` 中的 `libphira.so` 为内核仓库的构建产物；修改内核后请以相同许可重新分发源码
- 第三方依赖：inputbox-android（Phira 项目组件）、AndroidX

## 免责声明

本项目仅供学习交流。使用者需自行确保音频、谱面等内容的来源合法，
因使用本项目产生的任何版权纠纷与作者无关。
