# N.I.N.G. Beat · Necessary Idol Note Game（必备偶像音符游戏）

一个 Windows 独立桌面音游（Electron 单机程序），玩法接近《节奏大师》：选歌 → 自动生成谱面 → 下落式打歌 → 结算评级。
**曲库直接复用 [Mineradio](https://mineradioplay.cn/)（GPL-3.0，作者 XxHuberrr）的音源引擎**，因此可以在游戏里搜索网易云 / QQ 音乐 / 汽水音乐的歌曲，也能玩本地音乐文件。

> 本项目是 Mineradio 的**独立二创作品**，与作者无隶属关系，不沿用其 Logo 与产品名。项目整体以 GPL-3.0 授权发布，详见 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md)。

---

## 1. 直接运行

打包好的绿色版在：

```
dist\win-unpacked\NINGBeat.exe
```

双击即可，无需安装、无需浏览器、无需另开服务。首次启动会在 `%APPDATA%\PULSE` 生成设置、本地曲库索引与谱面缓存。

从源码运行：

```bash
npm install
npm start                      # 开发模式（Electron 直接起窗口）
npm run build:win              # 重新打包到 dist/win-unpacked
```

重新编译判定内核（Phira，GPL-3.0，需要 Rust nightly + WinLibs GCC）：

```powershell
$env:PATH = "E:\NINGBeat\.toolchain\mingw64\bin;$env:USERPROFILE\.cargo\bin;$env:PATH"
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = "E:\NINGBeat\.toolchain\mingw64\bin\gcc.exe"
Set-Location "E:\NINGBeat\.phira-ref\phira-main"
cargo build -p phira-main --release --no-default-features
node "E:\NINGBeat\tools\stage-phira.js"     # 把 exe + assets 摆进 phira-dist/ 并写 .seed
```

`--no-default-features` 会关掉 Phira 的 video 特性（其 FFmpeg 依赖在离线环境拉不下来）；判定、谱面解析与渲染不受影响。
打包时 `phira-dist/` 作为 `extraResources` 进 `resources/phira`，首次启动 seed 到 `%APPDATA%\PULSE\phira` 以便谱面数据可写。

## 2. 玩法与操作

| 场景 | 操作 |
| --- | --- |
| 搜索 | 顶部搜索框输入歌名 / 歌手，回车；可切换 网易云 / QQ / 汽水 |
| 选歌 | 点任意卡片 → 难度面板（普通 / 困难 / 地狱）→「开始游戏」或「试听 20 秒」 |
| 操作 | **没有 4K / 6K / 双指键位概念。**对局由 Phira 内核接管：音符是自由 X 坐标（原版音块 click / drag / hold / flick），键盘为"全局最早命中"——按任意键命中最早的未判定 click / hold，按住任意键时 drag / flick 自动通过；鼠标 / 触屏按位置判定 |
| 暂停 / 继续 | `Esc` |

判定与计分全部由 Phira 原版内核负责：PERFECT ±80ms，GOOD ±140ms，BAD ±180ms，其余 MISS；分数 0～1,000,000（Acc = (Perfect + 0.65×Good) / 总音符数）。

评级（NING 结算页）：ACC ≥99.2% 为 S+，≥96% 为 S，≥91% A，≥84% B，≥74% C，其余 D；中途 `Esc` 退出计 F 且不计入成绩。对局结束 Phira 把成绩写回 JSON，由 NING Beat 自己的结算页展示（不显示 Phira 原版结算画面）。

外观：音块 / 判定线 / 打击特效 / 打击音效使用 **「霞」respack**（作者 星鹿ELEC，打击音效 小赵同学；源文件在 `phira-skin-xia/`，发布二创前需征得作者同意）；歌词为 Phira 内核内渲染的 **悬浮歌词**，画在背景层、音块之下，随 BPM 节拍做缩放脉冲、轻微倾斜与上下浮动。

## 3. 谱面是怎么来的（AI 分析）

选歌后 1 秒内自动生成，不需要联网、不需要预置谱面：

1. 音频重采样到 22.05kHz，做 1024 点 FFT，按 **贝斯 / 低频 / 中频 / 高频 / 超高频** 五段分别算谱通量；
2. 取多频段包络的峰值做 onset（起音）检测，自适应阈值 + 局部极大值筛选；
3. 用自相关估计 BPM，再在 0.5×~2× 的候选周期上做梳状滤波细扫，挑出与 onset 最贴合的节拍；
4. 把 onset 吸附到 16 分音符网格 → 按难度（每拍上限、最小间距、细分程度）做密度筛选；
5. 按 kick / hat 双通道音色给每个音一个"倾向落点"，在 ±526（RPE ±675 坐标系）的自由 X 上按手型代价落点；弱起音 / 密集段写 drag 链，段落重音写 flick，持续发声处写**长按**（v3.3：不再有轨道概念；v3.4：响亮段落的空隙里按 16 分格插入 fake 假音符作装饰，Phira 只显示不判定；AUTOPLAY 下 fake 也会触发打击特效与音效、不计分）；
6. `tools/phira-export.js` 把谱面写成 Phira 原版 RPE 结构：一条判定线（原版底线高度 -270，热句轻微抬升 / 倾斜）+ `speedEvents`（流速 10，没有它音块不会下落）+ 原版音块类型（1 click / 2 hold / 3 flick / 4 drag）。

生成在 Web Worker 里跑，不卡界面；同一首歌 + 同一难度会缓存到 `%APPDATA%\PULSE\charts`，下次秒开。

## 4. 歌词

游戏过程中当前句歌词以 **悬浮歌词** 的形式显示在 Phira 背景层（音块之下），半透明白字，随节拍律动；没有歌词时不显示。

- 网易云：逐行 JSON 歌词，带 `[offset:]` 修正；
- QQ 音乐：标准 LRC；
- 本地音乐：优先读内嵌歌词，其次读同名 `.lrc` 侧车文件。

## 5. 音源说明（很重要）

游戏本身不含任何音乐，播放能力来自 Mineradio 的本地代理服务，因此受各平台规则限制：

- **网易云音乐**：可搜索、可播放免费曲目；**会员曲目未登录时只返回 30–45 秒试听片段**（游戏会用整段试听音频做谱，结算按片段计）。右上角人像图标 → 扫码登录后可玩完整会员曲。
- **QQ 音乐**：搜索可用；未登录时拿不到播放链接（提示 `login_required`），需要先在 Mineradio 主程序里保持登录态。
- **汽水音乐**：需要本机汽水 PC 客户端处于登录态。
- **酷狗**：当前接口不可用，界面未提供。
- **本地音乐**：「本地音乐」页可导入单个文件或整个文件夹（mp3 / flac / m4a / wav / ogg / aac / opus / wma），自动读取封面、歌手、时长与内嵌歌词。

请只播放你有权访问的内容，遵守各平台用户协议与版权规则。

## 6. 设置项

齿轮图标打开设置：下落速度、判定严格度、判定偏移、打击音效、血量失败、舞台亮度、清空谱面缓存、清空成绩记录。
「谱面」分组里的「全自动打谱」开关会在开局时把 Phira 判定内核切到 AUTOPLAY，所有音符自动 Perfect，用于看谱和录屏。
成绩记录保存在本地 `localStorage`，可在「记录」页查看历史最佳。

## 7. 目录结构

```
desktop-game/          Electron 主进程（启动内置服务、窗口、IPC、本地曲库扫描）
  main-game.js
  game-preload.js
public/game/           游戏前端（不依赖 Mineradio 原播放器界面）
  index.html  app.css
  js/app.js            UI / 状态 / 选曲 / 结算
  js/engine.js         下落轨道渲染、判定、连击、血量
  js/analysis-core.js  谱面分析算法（可在 Node 里离线跑）
  js/analysis-worker.js
  js/api.js            搜索 / 取流 / 歌词 / 扫码登录 / 封面代理
  js/lrc.js  js/bgfx.js
server.js              Mineradio 音源服务（原样复用）
phira-dist/            判定内核分发产物（phira-main.exe + assets，由 tools/stage-phira.js 生成）
.phira-ref/phira-main  Phira v0.8.3 修改版源码（GPL-3.0，含窗口嵌入、成绩回传 NINGBEAT_RESULT、3D 歌词 NINGBEAT_LYRICS 改动）
phira-skin-xia/      「霞」音块皮肤（respack + 打击音效），stage-phira.js 默认打包进去
tools/                 phira-export.js（谱面导出）、stage-phira.js（内核暂存）、phira-window.ps1
tests/                 离线算法回归与截图脚本
```

## 8. 开发辅助

```bash
node tests/test-analysis.mjs        # 谱面算法离线回归（输出各难度音符数 / NPS / BPM）
node tests/cdp-shot.js              # 连接已运行的 NING Beat，走一遍搜索→选歌→开局并截图
```

## 9. 授权与致谢

- 本项目基于 **Mineradio**（Copyright (C) 2026 XxHuberrr，GPL-3.0）二创，复用其后端音源服务与视觉语言；Mineradio 的 Logo、名称与原创视觉表达归原作者所有。
- 本项目整体以 **GPL-3.0** 发布，修改与再分发请遵循同一协议。
- 对局判定与谱面内核来自 **Phira** v0.8.3（TeamFlos，GPL-3.0），修改后的源码见 `.phira-ref/phira-main/`，详细改动清单见 NOTICE。
- 第三方依赖与社区贡献说明见 [NOTICE.md](./NOTICE.md)。
- 游戏内的音乐、封面、歌词版权归各权利人所有，本项目不分发任何音频内容。
