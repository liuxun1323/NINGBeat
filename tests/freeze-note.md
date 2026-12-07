# public/game 冻结说明（freeze-note）

冻结时间：2026-12-03。
范围：`E:\NINGBeat\public\game\**` 与 `E:\NINGBeat\tests\android-bridge-test.js` 从此**只读**，不再改动；手机版新页面全部落在 `E:\NINGBeat\mobile-www\`。
本说明记录冻结时点上 `public/game` 相对上一个可运行基线（`dist\NINGBeat-1.5.1-win64\resources\app\public\game\`）的实际差异、测试结果与可运行性结论。**未做任何 revert**（按指示保持现状）。

## 1. 差异盘点（逐文件）

基线对比方式：以打包好的 `dist\NINGBeat-1.5.1-win64` 内同名文件为旧版参照，逐文件读取后行级比对；无 git 仓库，未做二进制哈希以外的版本控制。

| 文件（相对 public/game） | 基线大小 | 当前大小 | 差异行数 | 结论 |
|---|---:|---:|---:|---|
| `index.html` | 34130 | 34130 | 1 行 | 仅公告版本号文案：`v1.5.1 · 2026-12-02` → `v1.5.2 · 2026-12-03`（第 479 行附近）。结构、脚本引用、按钮 id 均未变。 |
| `js\app.js` | 115153 | 115175 | 1 行 | 仅 `CHART_VER` 常量：`'v3.5'` → `'v3.6'`，注释同步改为 v3.6 谱面规则说明。其余 2628 行与基线一致。 |
| `js\analysis-core.js` | 39545 | 58628 | 351 行 | 谱面分析核心 v3.5 → v3.6（803 行 → 1132 行）。见下方第 2 节明细。 |
| `app.css` | 63911 | 63911 | 0 | 完全一致。 |
| `js\android-bridge.js` | 13585 | 13585 | 0 | 完全一致。 |
| `js\api.js` | 7012 | 7012 | 0 | 完全一致。 |
| `js\engine.js` | 47004 | 47004 | 0 | 完全一致。 |
| `js\chart-import.js` | 8253 | 8253 | 0 | 完全一致。 |
| `js\analysis-worker.js` | 852 | 852 | 0 | 完全一致。 |
| `js\bgfx.js` | 6100 | 6100 | 0 | 完全一致。 |
| `js\lrc.js` | 2316 | 2316 | 0 | 完全一致。 |
| `assets\stage-bg.jpg` | 257195 | 257195 | — | 一致。 |
| `assets\cover-default.jpg` | 108395 | 108395 | — | 一致。 |

### 2. analysis-core.js v3.5 → v3.6 明细

- 文件头注释：版本号 `v3.5` → `v3.6`。
- 旧的 v3.5 谱面生成器改名为 `buildChartLegacy(...)`，**函数体保留未删**。
- 新增 v3.6 生成器 `buildChart(an, duration, diffKey, lyrics)`：刚性拍格、整拍双押 / 半拍单押 / 16 分接人声、4 轨之字形落键；内置确定性伪随机（种子 `20261202`）。
- 新增辅助函数：`kickEnv(an, ft)`、`gridPhase(env, ft, period, t0, t1, coarseOnly)`、`rigidBeats(an, ft, bpm, duration)`，以及 `buildChart` 内部的 `laneScore / pickChordLanes / pickSingleLane` 等局部函数。
- 导出对象 `analyze(...)` 内部调用点由旧生成器切到新的 `buildChart(...)`；`waveform / toMono / makeFFT` 等基础能力未变。
- 产物 `version: 3.6`，新增 `stats` 字段（total / real / tap / drag / accent / lyric / chord / nps）。

### 3. 这些改动是谁、为什么做

- 本次冻结前的工作会话里，本 agent 只执行了只读操作（Read / Grep / 只读 PowerShell 查询），**没有**对 `public/game` 发起 Write/Edit。
- 上述 v3.6 升级与版本号/公告号更新来自更早的前端迭代（已被 `dist\NINGBeat-1.5.2` 与 `dist\win-unpacked` 打包镜像，两份拷贝与当前 `public/game` 同尺寸同时刻）。
- 改动方向：把 AI 写谱从 v3.5 落键规则切到 v3.6 4K 流谱规则；与桌面端既有流程配套。没有引入任何手机/NbNative 相关代码，也没有改桥。

## 4. 可运行性与半改状态检查

- `node --check` 结果：`analysis-core.js`、`app.js`、`android-bridge.js` 全部**语法通过**，无解析错误。
- `index.html` 第 671–678 行引用的 8 个脚本（analysis-core / chart-import / api / lrc / bgfx / engine / android-bridge / app.js）在 `js\` 目录下**全部存在**，无悬空引用。
- 未发现「引用了不存在的函数」「半成品接线」等半改状态；冻结时点这套前端是完整可运行的，**无需做完整性修复**。
- 桌面端行为：所有手机分支仍以 `window.NbNative` / `html.nb-android` 为开关（`app.js` 第 10–14 行 `isMobileShell()`）；本次盘点到的改动均为谱面算法与版本号文案，不涉及桥接层。

## 5. 测试结果

### 5.1 桥接单测（指定必跑）

命令：`node --test E:\NINGBeat\tests\android-bridge-test.js`

```
# tests 13
# pass 13
# fail 0
```

13/13 全绿，含「app.js 用到的全部 pulse 成员在桥中存在且为函数」的回归断言。

### 5.2 桌面相关 `tests\*.test.js` 批量跑

命令：`node --test tests/*.test.js`（工作目录 `E:\NINGBeat`）

```
# tests 181
# pass 177
# fail 4
```

4 个失败用例及其被测模块（均**不**在 `public\game\` 内，属基线既有失败，与本次冻结范围无关）：

| 失败用例文件 | 被测对象 | 备注 |
|---|---|---|
| `home-hero-mp4-platform-recommend.test.js` | `public\index.html`、`public\js\modules\05-playback\03a-home-dashboard.js`、`public\css\index.css` | 桌面主站模块，非 public/game。 |
| `lyric-active-line-viewport-fit.test.js` | `public\js\modules\02-visual\12-lyrics-row-layers.js` | 桌面主站歌词层，非 public/game。 |
| `qishui-passport-qr-login.test.js` | `qishui-qr-login` 模块（Node 侧） | 音源登录桥，非前端页面。 |
| `update-external-only.test.js` | `server.js`、`public\js\modules\08-account\00-update-preview.js`、`public\index.html` | 桌面更新流程，非 public/game。 |

未对这 4 个失败做任何修复（超出本次冻结边界）。

## 6. 冻结后约束（备忘）

- `public\game\**` 与 `tests\android-bridge-test.js`：只读，不新增功能、不补手机接线。
- 手机新页面：`E:\NINGBeat\mobile-www\`，独立 HTML/CSS/JS，不复用 `app.css` / `app.js`。
- `android-app\**`（Java 侧、构建脚本、APK 内镜像）由并行任务维护，本路不改。
- `.phira-ref\**` 不改。
