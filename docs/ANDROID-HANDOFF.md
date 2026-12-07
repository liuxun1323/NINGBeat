# N.I.N.G. Beat · 安卓移植交接说明

> 面向：拿到本工程压缩包、要在**另一台电脑**上继续的人。
> 写于 2026-12-03。原机器 `E:\NINGBeat`，Windows 10 Pro + PowerShell 7。
> 详细状态与踩坑清单见 `tests\handoff-report.md` 的「交接给外部开发者・当前状态」一节，本文是上手操作手册。

---

## 1. 这是什么项目

**N.I.N.G. Beat** 是基于开源音游 **Phira**（Rust 内核 `libphira.so` + `quad_native` JNI 胶水）二次开发的 **K-pop 音游**。

桌面端是 Electron 应用（`server.js` 自己当服务器，用本机 Cookie 代理 QQ 音乐 / 网易云 / 汽水等平台的非官方接口）。**本次交接只涉及安卓移植部分**，桌面端只读复用它的曲子分析算法和粒子背景，不需要跑起来。

安卓侧有两条线，别搞混：

| 线 | 说明 | 目录 |
|---|---|---|
| **A 线（外包装）** | 拿官方 Phira v0.8.3 的 APK 当外壳，**只替换里面的 `libphira.so`** 再重签。装上去包名仍是 `org.flos.phira`，跑的是官方 UI + 我们编的内核。**这条线真机对局是通的（已验证）。** | `android\` |
| **C 线（自研壳）** | 我们自己写的壳 `com.ningbeat.beat`：全局横屏、三页极简 UI（L1 入口 → L2A Phira 曲库 / L2B QQ 音乐）、内嵌 `PhiraActivity` 想自己跑对局。**这条线页面全部完成，但对局起不来。** | `android-app\` |

**当前最重要的一句话**：C 线的三个页面、AI 写谱、pez 打包、QQ 音乐接入**都已完成并验证**；**唯一没通的是「壳内嵌 PhiraActivity 真正进对局」**。

---

## 2. 当前到什么程度

### 已完成
- 三页横屏 UI，真实数据：L2A 拉 `api.phira.cn`（24 首），L2B 拉 QQ 音乐（aespa 20 首）。
- AI 写谱真链路：取音频 → 解码 → 频谱分析出谱。实测 187 秒的歌 **1.06 秒出谱、1312 个 note**。
- 谱面转 RPE 格式（Phira 原生格式）→ 打包 `.pez` → 交给官方 Phira 打开。端到端校验通过。
- 原生 HTTP 代理（绕 CORS）、QQ 音乐 WebView 登录、`/media/proxy`（支持 Range 206 + SSRF 防护）。
- 隐藏诊断页（齿轮连点 7 次进入）：内核日志、`the_main` 返回码、Surface 回调时间线、so 哈希、一键导出。
- 粒子背景（移植自桌面端），单帧 0.57ms。

### 未完成
- **`PhiraActivity` 进对局**：`the_main()` 早期返回 Err，**Err 原文尚未取到**。最强根因候选见第 8 节。
- `PhiraActivity` 按官方语义重写（对照表已做完，代码未动）。
- x86_64 版 `libphira.so`（模拟器用）——被上游 ffmpeg 预编译包缺失挡住，见第 8 节。
- 真机验收（装机 / 对局 / 结算 / 飞行模式）。

---

## 3. 目录结构

```
NINGBeat/
├─ android/                     A 线：官方包换 so
│  ├─ apk-base/
│  │  ├─ Phira-android-arm64-v8a-v0.8.3.apk   ← 官方原始包（43,835,616 B），A 线的基底，别删
│  │  └─ ext/lib/arm64-v8a/libphira.so        ← 待替换的 so 落点
│  ├─ libs/arm64-v8a/libphira.so               ← 现有 arm64 内核（28,432,760 B）
│  ├─ ningbeat-debug.keystore                  ← debug 签名密钥（口令 android）
│  └─ build-android.ps1                        ← ★ A 线构建脚本
│
├─ android-app/                 C 线：自研壳（Gradle 工程，包名 com.ningbeat.beat）
│  ├─ app/src/main/java/com/ningbeat/beat/
│  │  ├─ MainActivity.java        WebView 宿主 + QQ 登录结果码分支
│  │  ├─ NbBridge.java            ★ JS ↔ 原生桥（httpFetch / qqLogin / launchPhiraPez / openDiag）
│  │  ├─ MediaHandler.java        WebViewAssetLoader + /media/proxy（Range、SSRF 防护）
│  │  ├─ QqLoginActivity.java     QQ 音乐登录 WebView，完成时读 CookieManager
│  │  ├─ DiagActivity.java / DiagLog.java   诊断页 + 环形日志
│  │  └─ (com.ningbeat.phira) PhiraActivity.java  ← ★★ 对局壳，就是这里不通
│  ├─ app/src/main/assets/
│  │  ├─ www/                     ← 从 mobile-www 镜像来的网页（构建时同步）
│  │  └─ (Phira 资源：font.ttf 等)
│  ├─ app/src/main/jniLibs/arm64-v8a/libphira.so + libc++_shared.so
│  ├─ build.ps1                   ★ C 线构建脚本（必须先同步 assets/libs 再 gradle）
│  ├─ copy-assets.ps1             把 mobile-www → assets/www，Phira 资源单独同步
│  └─ copy-libs.ps1               把 android/libs 的 so → jniLibs
│
├─ mobile-www/                  ★ C 线的网页源码（改这里，不要改 assets/www）
│  ├─ index.html / home.css / home.js    三页应用（#scr-home / #scr-phira / #scr-mineradio）
│  ├─ js/qq-api.js               QQ 音乐协议（搜索/取流/歌词，纯浏览器 JS，自实现 sha1/md5）
│  ├─ js/pez-build.js            谱面 → RPE JSON + info.yml
│  ├─ js/analysis-core.js        AI 扒谱引擎（58 KB，从 public/game 逐字节复制）
│  ├─ js/analysis-worker.js      Worker 包装
│  ├─ js/particles.js            粒子背景
│  └─ assets/                    图片等
│
├─ public/game/                 桌面端网页（只读！手机版不要动它，但可以复制算法）
├─ server.js                    桌面端主进程（280 KB，只读参考 QQ 协议的实现）
├─ .phira-ref/phira-main/       Phira 上游源码（只读！编 so 要用；target/ 可删，占 3.5 GB）
├─ .android-sdk/                Android SDK（体积大，不建议打进压缩包）
├─ .toolchain/                  mingw64 + rustup-init.exe（无 MSVC 时的宿主编译工具链）
├─ tests/                       ★ 全部实测证据、状态文件、构建日志都在这里
├─ docs/                        ★ 本文与其它设计文档
└─ tools/                       phira-export.js（桌面端谱面导出，C 线 pez-build.js 的来源）
```

---

## 4. 环境准备

原机器的版本（照这个装最省事，版本不一致时以能编过为准）：

| 组件 | 版本 | 说明 |
|---|---|---|
| JDK | **21** | 原机器在 `E:\java`；`JAVA_HOME` 必须指向它 |
| Android SDK | `platforms;android-35`、`build-tools;34.0.0` + `35.0.0`、`platform-tools 37.0.3` | 原机器 `E:\NINGBeat\.android-sdk` |
| NDK | **r27c（27.2.12479018）** | `ndk\android-ndk-r27c` |
| Gradle | **8.11**（无 wrapper） | `.android-sdk\gradle\gradle-8.11\bin\gradle.bat` |
| Rust | `stable-x86_64-pc-windows-gnu` **1.100.1** + `nightly-2026-01-01-x86_64-pc-windows-gnu`（rustc 1.94.0-nightly, LLVM 21.1.8） | 仓库 `rust-toolchain.toml` 固定 nightly-2026-01-01，**实际编译走 nightly** |
| Rust target | `aarch64-linux-android`（已装） | **`x86_64-linux-android` 没装也装不上，见第 8 节** |
| cargo-ndk | 已在 `~/.cargo/bin` | `cargo ndk` 子命令 |
| MinGW-w64 | 原机器 `.toolchain\mingw64`（源自 `winlibs.zip`） | **没有 MSVC 时，宿主 linker 必须用它**，否则 proc-macro 编不过 |
| Node | 22.x | 只用于跑测试脚本和桌面端，编 APK 不需要 |

### 关键环境变量（A 线脚本里已写好，照抄）

```powershell
$env:JAVA_HOME   = 'E:\java'
$env:ANDROID_HOME= 'E:\NINGBeat\.android-sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:ANDROID_NDK_HOME = 'E:\NINGBeat\.android-sdk\ndk\android-ndk-r27c'
$env:ANDROID_NDK_ROOT = $env:ANDROID_NDK_HOME

$mingw = 'E:\NINGBeat\.toolchain\mingw64\bin'
$env:PATH = "$mingw;$env:USERPROFILE\.cargo\bin;$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\build-tools\35.0.0;E:\java\bin;$env:PATH"
# 这一条是关键：没有 MSVC 时，宿主侧编译必须显式指定 gnu 链接器
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = "$mingw\gcc.exe"
```

> `.toolchain\` 里现成有 `mingw64\` 和 `rustup-init.exe`。**没有 `setup-*.ps1` 一键脚本**——原机器是手工装的。新机器上：装 Rust（`rustup-init.exe`，选 `x86_64-pc-windows-gnu` 工具链）、解压 mingw64、`rustup target add aarch64-linux-android --toolchain nightly-2026-01-01`、`cargo install cargo-ndk`。

---

## 5. 构建命令

> ⚠️ **两个脚本都必须用 `pwsh`（PowerShell 7）跑，不能用 `powershell`（5.1）。**
> 脚本是无 BOM 的 UTF-8，5.1 会把中文注释按 ANSI 解析，直接报 `Unexpected token '}'`，而且**失败是静默的**——结果就是"代码改了但 APK 里还是旧的"。

### A 线：官方壳换 so（已验证可进对局）

```powershell
pwsh -File E:\NINGBeat\android\build-android.ps1          # 只构建
pwsh -File E:\NINGBeat\android\build-android.ps1 -Install # 构建 + adb 安装
```

它做的事：`cargo ndk -t arm64-v8a --platform 35 build -p phira --release` → 把 `libphira.so` 塞进官方 APK → `zipalign` → `apksigner` 签名 → 可选安装。
产物：`android\NINGBeat-Phira-android-arm64-debug.apk`。
耗时：首次编内核约 5–10 分钟（依赖已缓存时 1–2 分钟）。

> **它为什么不走解包重打包**：官方 APK 的 `resources.arsc` 一旦被 apktool 类工具回编，`res/` 下资源名会被改写，运行期找不到 `res/hq.xml` 之类直接崩。所以脚本是「逐条从原包复制 ZIP 条目、只替换 `libphira.so`、保留原压缩方式」。

### C 线：自研壳

```powershell
pwsh -File E:\NINGBeat\android-app\build.ps1
```

它做的事：`copy-libs.ps1`（so → jniLibs）→ `copy-assets.ps1`（`mobile-www` → `assets/www`，Phira 资源单独同步，**不清理 `www`**）→ gradle `assembleDebug` → 改名 → 有在线设备就装。
产物：`android-app\app\build\outputs\apk\debug\NINGBeat-android-debug.apk`

> 只想快速验证 Java 编译（不打包）：
> `E:\NINGBeat\.android-sdk\gradle\gradle-8.11\bin\gradle.bat -p E:\NINGBeat\android-app compileDebugJavaWithJavac --no-daemon --console=plain`
> **同一个工程不要并发跑两个 gradle**，会 `Timeout waiting to lock`。

---

## 6. 手机调试

```powershell
$adb = 'E:\NINGBeat\.android-sdk\platform-tools\adb.exe'

& $adb devices                         # 看到设备再往下
& $adb install -r <apk>                # vivo 会弹安装确认页，需点「继续安装」
& $adb shell dumpsys package com.ningbeat.beat | Select-String versionName
& $adb logcat -c; & $adb logcat > E:\NINGBeat\tests\logcat-now.txt
```

**日志位置（App 内部，adb 可直接取）**

| 内容 | 路径 |
|---|---|
| 诊断环形日志 | `/data/data/com.ningbeat.beat/files/logs/diag.log`（超 512 KB 滚动成 `diag.1.log`） |
| 内核日志 | `/data/data/com.ningbeat.beat/files/logs/`（同一目录，`DiagActivity` 会把最近的都并进来） |
| 诊断导出 | `/sdcard/Download/ningbeat-log.txt`（Android 10+ 走 MediaStore，Toast 会显示真实路径） |

**隐藏诊断页入口**：L1 首页右上角**齿轮连点 7 次**（1.5 秒内无输入会重置，界面无任何提示）。
页面里有：环境信息 / `libphira.so` 路径+大小+SHA-256 / 最近一次 `the_main ret=… err=…` / `SURFACE` 回调时间线 / 内核日志最近 200 行，顶部「刷新 / 复制到剪贴板 / 导出」。

**常用救命命令**

```powershell
& $adb shell input keyevent KEYCODE_WAKEUP
& $adb shell wm dismiss-keyguard
& $adb shell settings put global window_animation_scale 0    # 关动画，排障时更稳
cmd /c "`"$adb`" -s <serial> exec-out screencap -p > shot.png"   # 截图必须这样重定向，否则二进制损坏
```

---

## 7. 账号相关（重要）

**不要复用原机器的任何 Cookie / 登录态。** 原机器的 QQ、汽水（qishui）、网易云登录态都是绑定账号的，换机器也用不了。

新机器上**用自己的账号重新登录**：

- **QQ 音乐**：App 里 L2B 顶部「登录 QQ 音乐」→ 内嵌 WebView 打开 `https://y.qq.com/` → 手动扫码/账密登录 → 点顶栏「完成」。Cookie 由原生 `CookieManager` 读取并落到 `prefs.qq`。**VIP 曲必须登录后才给播放直链**（匿名会被拒：`login_required` / `qqCode 104003`）。
- **汽水音乐**：本次交接的安卓链路**没有用到**，桌面端才有（`.qishui-qr-login.json`、`qishui-auth-v6`）。需要时自己重新扫码。

**打交接包前必须剔除的敏感文件**（原机器上真实存在）：

```
.qq-cookie                     942 B    ← 真实 QQ Cookie
.qishui-qr-login.json          328 B    ← 汽水登录凭据
srv.log                                 ← 可能含请求 URL / token
C:\Users\<用户>\AppData\Roaming\PULSE\Network\Cookies*                     ← Chromium Cookie 库（DPAPI 加密，仍应剔除）
C:\Users\<用户>\AppData\Roaming\PULSE\Partitions\qqlogin\Network\Cookies*
C:\Users\<用户>\AppData\Roaming\PULSE\Partitions\mineradio-qishui-auth-v6\Network\Cookies*
tests\ 下的登录抓包/二维码截图
```

`qq-vip-api.js` / `qishui-api.js` / `qishui-auth-v6.js` 是**桌面端源码**，属于工程本体应保留，但如果里面硬编码了 token/密钥，自行确认后决定。

---

## 8. 现在卡在哪 + 已知死路

### 8.1 `PhiraActivity` 起不来（唯一的核心阻塞）

症状：`the_main()` 早期返回 `Err`；Oboe 打开约 4ms 就 stop；**全程没有 `surfaceCreated`**；Activity 约 75ms 就返回。

**已经被彻底排除的方向**（照官方 APK 的 smali 逐项核对过，别再往这些方向查）：

| 检查项 | 官方 | 我们 | 结论 |
|---|---|---|---|
| `initializeEnvironment()` 时机 | `QuadNative.<clinit>` 里 `loadLibrary("phira")` 后紧接 | 相同 | 一致 |
| `initializeContext(ctx)` | onCreate 同步 1 次，传 **Activity**，UI 线程 | 相同 | 一致 |
| `surfaceOnTouch` 签名 | `(IIFFJ)V`，phase 0=Moved/1=Ended/2=Started/3=Cancelled | 相同 | 一致 |
| SurfaceView 配置 | `SurfaceHolder.Callback`（非 Callback2），**无** `setZOrderOnTop`、**无** `setFormat` | 相同 | 一致 |
| 是否在子线程调生命周期 | 全部 UI 线程（渲染线程由 native 内部 `thread::spawn`） | —— | 原猜测不成立 |

**最强根因候选（下一轮第一件事）**：
> `PhiraActivity.onCreate` 末尾**无条件 `setResult` + `finish()`**（约 209–214 行）。官方 onCreate **从不 finish**。
> Activity 在 SurfaceView attach 之前就 finish → 永远等不到 `surfaceCreated`。

其余需要一并修的壳层差异：
- 父类：官方是 `androidx.activity` 链，我们是 `android.app.Activity`。
- 系统栏隐藏：官方 `setContentView` 后立刻用 WindowInsetsController；我们依赖原生回调（对局没起来时永不触发）。
- Manifest：官方 `configChanges=0x5a0` + `launchMode=singleTask`。

**`the_main()` 的 Err 原文还没拿到。** 拿它的办法：在 `the_main()` 的 `format!("{err:?}")` 处补一次写盘到 `files/nb-rust-error.txt`，编一个 arm64 诊断版 so（arm64 链路是通的）。
Rust 侧早期可能失败的位置（读源码得出，未验证）：`phira/src/lib.rs` 的 `:405 dir::root()?`（需 `DATA_PATH/data`）、`:411 data.init().await?`、`:432 load_file("phigros.ttf")`、`:435 load_file("font.ttf")`、`:439 direct_game_scene(&path).await?`。

### 8.2 x86_64 内核编不出来（模拟器路线的死路）

想在 x86_64 模拟器里跑，必须有 x86_64 的 `libphira.so`。**编不出来，两道硬阻塞：**

1. **`prpr-avc` 的 ffmpeg 预编译包没有 x86_64 的 Android 资产。**
   `phira` 默认 feature `default=["video"]` → `prpr/video` → `prpr-avc`（躲不开）。
   `prpr-avc/build.rs` 去 `github.com/TeamFlos/prpr-avc-ffmpeg/releases/download/20260730_v0/<target>.tar.gz` 取 5 个 `.a`。该 release 的 Android 资产**只有** `aarch64-linux-android` 和 `armv7-linux-androideabi`，**没有 `x86_64-linux-android`**（HTTP 404，是资产不存在，不是网络问题）。本地 `prpr-avc/static-lib/` 也只有 aarch64。
2. **`nightly-2026-01-01` 的 `rust-std-x86_64-linux-android` 拿不到**（清华镜像 404，rustup 已回滚）。

**绕法（按性价比排序）**：
1. **先试最省事的**：现有 x86_64 模拟器的 `ro.product.cpu.abilist` 是 `x86_64,arm64-v8a`，**可能自带 ARM 翻译层**。直接把 arm64 的 APK 装进去试，能跑就完全不用编 x86_64。
2. 自编 x86_64 ffmpeg 静态库（5 个 `.a` + `.version`）放 `prpr-avc/static-lib/x86_64-linux-android/`，或用 `PRPR_AVC_LIBS` 环境变量指向外置目录（build.rs 已支持，不算改代码）。
3. `--no-default-features` 关掉 video 绕开 prpr-avc（代价：视频/背景谱面功能缺失）。
4. 用 arm64 系统镜像跑 TCG 翻译（慢，但零编译成本）。
5. 兜底：直接上真机。

**绝对不要改 `prpr-avc/build.rs` 硬绕。**

### 8.3 模拟器现状（原机器上已搭好）

- AVD 名 **`ningbeat`**，Android 15 / API 35 / `google_apis` / **x86_64**，1280×720、density 320、横屏、RAM 4096。
- 加速用 **AEHD 2.2.0**（不是 Hyper-V，**不需要重启**）：`sc query aehd` → `STATE 4 RUNNING`。
- 冷启动 48.5 秒；GLES 走宿主机独显（RTX 4060 Ti），非软件渲染。
- 启动：`emulator -avd ningbeat -no-snapshot-load -no-boot-anim -gpu host -no-audio`
- 注意：原机器上这个实例靠一个后台包装进程持有，**持有者结束它可能一起退出**。

### 8.4 其它高频坑（详见 `tests\handoff-report.md` 第 7 节）

- `resources.arsc` 不能重打包；`res/` 下资源名不能改。
- `ndk_context::initialize_android_context` 全局只能初始化一次，Activity 重建时重复调用会崩。
- 网页里直接 `fetch` 平台接口必被 CORS 拦；QQ 搜索裸请求返回 400（要签名 + 完整 header）。手机端必须走原生代发。
- `mineradioplay.cn` **没有任何公开接口**，桌面端是自己当服务器打平台接口，别去找它的 API。
- 前端 `grid-template-columns: repeat(5,1fr)` 会被 `nowrap` 长标题的 min-content 撑宽，必须 `minmax(0,1fr)`。
- UMD 判空不能写 `typeof module && module.exports`（`typeof` 返回字符串恒为真）。

---

## 9. 建议的上手顺序

1. 装环境（第 4 节），跑通 **A 线构建**（`build-android.ps1`）——它能编出 so 就说明工具链齐了。
2. 把 arm64 APK 装进 x86_64 模拟器，验证 ARM 翻译是否可用（第 8.2 节方案 1）。**这一步决定后面所有验证要不要等真机。**
3. 修 `PhiraActivity`：去掉 onCreate 末尾的 `finish()`、按官方 14 步顺序重排（第 8.1 节）。纯 Java 改动，立即可验证。
4. 仍无 surface → 按 `android-app\tests\diag-hooks.md` 插 5 处 `DiagLog.mark`，从诊断页导出日志看断在哪。
5. 需要 Err 原文 → 编 arm64 诊断版 so，把 `the_main()` 的 err 写文件。
6. 打通后按真机清单跑完整链路：冷启动 → L1 → L2A/L2B → 点开打 → 对局 → 结算 → 飞行模式。

---

## 10. 怎么打这个交接包

工程全量约 **45 GB**（`dist\` 22.7 GB、`dataset\` 15.4 GB、`ml\` 3.9 GB、`gpu-runtime\` 3.1 GB、`.phira-ref\target\` 3.5 GB、`tests\` 1.8 GB），**绝对不要整包压缩**。

建议按下面这份清单打（目标 600 MB ~ 1.2 GB）：

**必须带**
```
NINGBeat\*.js  *.json  *.md  *.bat  *.txt          （根目录脚本与配置，不含 .qq-cookie / .qishui-qr-login.json / srv.log）
NINGBeat\android\                                  （含 apk-base 官方原包 43 MB、libs、keystore、build-android.ps1；剔除 60 MB×2 的调试包）
NINGBeat\android-app\                              （剔除 .gradle\ 和 build\，源码约 65 MB）
NINGBeat\mobile-www\
NINGBeat\public\                                   （7.7 MB，桌面网页与算法，写谱引擎来源）
NINGBeat\docs\  tools\  scripts\  desktop\  desktop-game\  cuefield\
NINGBeat\.phira-ref\phira-main\                    （★ 剔除 target\ 后约 200 MB；编 so 必需）
NINGBeat\.toolchain\                               （mingw64 + rustup-init.exe；如果嫌大，新机器自己装 MinGW 也行）
NINGBeat\tests\                                    （剔除 ort122\、*.wav、*.mp3、大于 50 MB 的二进制；dexdump/*.txt 建议保留，是反编译证据）
```

**不要带**
```
dist\            （22.7 GB 打包产物，新机器自己 build）
dataset\         （15.4 GB 训练数据）
ml\ models\      （3.9 GB + 487 MB 模型权重）
gpu-runtime\     （3.1 GB Python 运行时）
.ai-prototype*\node_modules   node_modules   任何 node_modules
.phira-ref\phira-main\target\ （3.5 GB 编译缓存）
.android-sdk\    （十几 GB，让新机器自己装，版本见第 4 节）
build-x86_64\    如果存在
```

一条命令示例（robocopy 到暂存目录再压缩，避免把敏感文件带进去）：

```powershell
$stage = 'D:\ningbeat-handoff'
robocopy 'E:\NINGBeat' $stage /E /XD dist dataset ml models gpu-runtime node_modules .android-sdk build .gradle target ai-prototype\node_modules ai-prototype-wgpu\node_modules /XF .qq-cookie .qishui-qr-login.json srv.log *.wav *.mp3
Compress-Archive -Path "$stage\*" -DestinationPath 'D:\ningbeat-handoff.zip' -CompressionLevel Optimal
```

---

## 11. 联系与出处

- 完整状态与证据：`tests\handoff-report.md`（「交接给外部开发者・当前状态」一节）
- 各线原始状态：`tests\state-官方壳对齐.md`、`state-x86_64内核.md`、`state-模拟器.md`、`state-粒子.md`
- 官方壳五项对照（含 smali 行号）：`tests\state-官方壳对齐.md`
- QQ 协议说明与 8 项脆弱点：`tests\qq-port.md`
- pez 格式说明：`tests\pez-build.md`
- 诊断接线说明：`android-app\tests\diag-hooks.md`（注意实际落在 `android-app\tests\`）
