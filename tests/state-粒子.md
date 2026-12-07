# 交接状态 · 粒子/光影背景移植到手机版（N.I.N.G. BEAT）

更新时间：2026-12-03（任务被用户叫停时的事实记录）

## 一、已完成项

### 1. 粒子模块（新建）
- 文件：`E:\NINGBeat\mobile-www\js\particles.js`
- 来源：移植自桌面端 `E:\NINGBeat\public\game\js\bgfx.js`（桌面端 `#bgfx` canvas 的粒子星云；`public\game` 未做任何改动，只读）。
- UMD 风格，暴露 `window.Particles.mount(canvas, opts)`，返回 `{ destroy(), setCount(n), stats(), resize() }`。
- 已剥离：设置面板、音频分析对象、Electron 桥依赖，纯 Canvas 渲染。
- 性能/规格：
  - devicePixelRatio 上限 2（超出按 2 算）。
  - 初始粒子 1200；fps <50 时按 ×0.8 递减，最低 300；恢复后按 ×1.1 缓慢回升（暖机 3s 内不自适应）。
  - rAF 主循环；`document.visibilityState === 'hidden'` 时 cancelAnimationFrame 暂停，可见后恢复。
  - `stats()` 返回 `{ fps, avgFrameMs, count, dpr }`（1s 滑动窗口采样，`performance.now()` 计时）。
- Node 冒烟测试通过：dpr 从 2.6 封顶到 2；setCount 生效；destroy 正常。

### 2. 接入三页（改 3 个文件）
- `E:\NINGBeat\mobile-www\index.html`
  - 原 `<div class="bg-collage" id="bg-collage"></div>` 替换为 `<canvas id="bg-particles"></canvas>`。
  - 在 `home.js` 之前加入 `<script src="js/particles.js"></script>`。
- `E:\NINGBeat\mobile-www\home.css`
  - 删除 `.bg-collage` 的 `assets/stage-bg.jpg` 背景用法与 `collage-drift` 动画 keyframes（舞台图不再当背景）。
  - 新增 `#bg-particles { position:fixed; inset:0; z-index:0; pointer-events:none; width:100%; height:100%; }`。
  - 压暗层保留：`.bg-vignette` z-index:1、`.bg-noise` z-index:2（噪点 opacity .04 未动）。
  - `.entry-card` 加 `position:relative`；`::before` 为底部 20% 黑色径向渐变垫底（`radial-gradient(ellipse 90% 70% at 50% 100%, rgba(0,0,0,.20), transparent 72%)`）；卡片内 `<span>` 提至 z-index:1。
  - 标题/副标题/角标/页脚加 `text-shadow` 保可读性。
- `E:\NINGBeat\mobile-www\home.js`
  - `init()` 中挂载实例：`window.__nbParticles = window.Particles.mount(fxCanvas, { accent:'#00F5D4', count:1200 })`，供无头测试读 stats。
  - 齿轮按钮改为「连点 7 次」手势：计数 1.5s 无输入重置；满 7 次后 `if (window.NbNative && typeof NbNative.openDiag === 'function') NbNative.openDiag()`，try/catch 静默，不弹任何提示。

### 3. 性能与视觉证据（无头 Edge 实测）
- 驱动脚本：`E:\NINGBeat\tests\particles-perf-driver.js`（本机无 Chrome、无 puppeteer/playwright；Node 22 全局 WebSocket 直连 CDP）。
- 报告：`E:\NINGBeat\tests\particles-perf.txt`
- 截图：
  - `E:\NINGBeat\tests\shots\phone-c-home-particles.png`（924×416 视口）
  - `E:\NINGBeat\tests\shots\phone-c-home-particles-1920.png`（1920×1080 视口）
- 实测数字（页面内跑满 3.5s 后读数）：

| 视口/scale | 页面上报 inner | dpr（封顶后） | canvas 背衬 | fps | avgFrameMs | count | 结论 |
|---|---|---|---|---|---|---|---|
| 924×416 @2.6 | 901×325 | 2.6 → 2 | 1802×650 | 240 | 0.57 ms | 1200 | 单帧达标（<8ms） |
| 1920×1080 @1 | 1896×988 | 1 | 1896×988 | 240 | 0.55 ms | 1200 | 单帧达标（<8ms） |

- 口径已写进报告：无头 Edge 的 rAF 无垂直同步封顶，fps 读数偏高、不代表真机刷新率；瓶颈判断以 avgFrameMs 为准。两端单帧均远低于 8ms 目标，未出现软渲染/粒子数/单帧逻辑瓶颈记录。
- 截图目视确认：粒子（青/白/品红光点）铺满背景，无演唱会舞台图，两张入口大卡与文字清晰可读，未裁切变形。

## 二、未完成 / 做到一半的

- **L2 两屏（phira / mineradio）运行时报错核查被中断**：临时脚本 `C:\Users\Administrator\AppData\Local\Temp\check-l2.js` 已写好但未跑完即被叫停，未采集到 L2 屏的 console 异常 / 卡片渲染数量证据。仅 L1 首页已实测通过。
- **齿轮 7 连击手势未做运行时验证**：代码已按审查通过，未在浏览器里真点 7 次确认 `openDiag` 触发路径。
- `tests/particles-perf-run.log` 为驱动 stdout 留痕，内容与报告重复，可删可留。

## 三、改过 / 新建的文件清单

新建：
- `E:\NINGBeat\mobile-www\js\particles.js`
- `E:\NINGBeat\tests\particles-perf-driver.js`
- `E:\NINGBeat\tests\particles-perf.txt`
- `E:\NINGBeat\tests\shots\phone-c-home-particles.png`
- `E:\NINGBeat\tests\shots\phone-c-home-particles-1920.png`

修改：
- `E:\NINGBeat\mobile-www\index.html`
- `E:\NINGBeat\mobile-www\home.css`
- `E:\NINGBeat\mobile-www\home.js`

TEMP 临时文件（不在工程目录，可不交接）：
- `C:\Users\Administrator\AppData\Local\Temp\particles-smoke.js`、`vm-umd.js`、`check-l2.js`

## 四、坑 / 死路 / 报错原文（原样记录）

1. **UMD 分支 ReferenceError（已修）**：初版写的是 `else if (typeof module && module.exports)`。`typeof module` 返回字符串 `'undefined'`，是非空真值，导致右侧 `module.exports` 被求值，浏览器里抛：
   `Uncaught ReferenceError: module is not defined`
   页面表现：`window.Particles` 未定义，canvas 保持默认 300×150，`__nbParticles` 为空。
   修法：改为与同级脚本一致的 `typeof module !== 'undefined' && module.exports`（见 particles.js 第 12 行）。

2. **无头 Edge 视口与请求尺寸不一致**：`--window-size=924,416` 实际 inner 901×325；`1920,1080` 实际 inner 1896×988（宽约少 24px、高约少 92px，headless 预留）。canvas 跟随 inner 尺寸铺满，未变形；接手时若要精确 924×416 需留意这一偏差。

3. **边界遵守情况**：未碰 `js/qq-api.js`、`js/pez-build.js`、`js/analysis-core.js`、`js/analysis-worker.js`；未碰 `public\game`、`server.js`、`android-app`、`.phira-ref`。`assets\stage-bg.jpg` 文件仍在磁盘上，但已无任何引用。
4. 设备未连（按任务要求未尝试 adb / 装机）；本轮无后台模拟器或长任务在跑（被中断的 check-l2 为一次性无头 Edge 调用，未保留常驻进程）。
