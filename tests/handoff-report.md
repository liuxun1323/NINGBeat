# NING Beat 真机链路验收报告（2026-12-02 17:55）

## 1. 根因结论

### 已修复并验证通过
- **登录不通**：前端 `refreshAccount()` 本就走 HTTP 状态接口（`/api/login/status`、`/api/qq/login/status`、`/api/qishui/status`），服务端读电脑端内存/文件 Cookie，与请求方 Cookie 无关；局域网带 `nb_pair` 即可过鉴权。三接口实测 200，QQ 账号 liuxun / UID 3596481961 / SVIP 已同步到手机账号卡。真正坏的 UX 是手机壳保留了桌面专属「打开 QQ 音乐登录窗口」按钮，而桥 `login.qqWindow()` 是空实现，点了无反应 → 已在手机端隐藏该按钮并显示同步提示。
- **界面显示不完全**：`index.html` viewport 缺 `viewport-fit=cover`；MainActivity WebView 未配 `useWideViewPort/loadWithOverviewMode`；前端按 1440×900 桌面设计、无手机作用域样式。修复全部收在 `.nb-android` 作用域，桌面端无该类、不受影响。

### 剩余卡点（未闭环，范围已锁定在壳 Activity/View 胶水层）
Phira 原生对局**始终未创建 Surface 即返回 WebView**，无成绩文件。三轮崩溃修复后已无 SIGABRT/未捕获异常，但：
- 原生库加载成功（`libc++_shared.so`、`libphira.so` ok）；
- Oboe 音频流打开、启动后约 4–75ms 内停止并关闭；
- 全程**没有任何 `SAPP surfaceCreated/surfaceChanged/surfaceDestroyed` 回调**；
- PhiraActivity 很快回到 MainActivity，`__lastPhiraEnded={code:-1,result:null}`，`files/ningbeat-result.json` 不存在；
- 同机官方参考壳 `org.flos.phira`（同一份 libphira.so，SHA256 与我们包内一致）主菜单与对局均正常出帧、出分、解码音频，证明设备 EGL/音频/原生库/资源均无问题。

**对照实验排除项**：libphira.so 两包 SHA256 完全一致（BBC50E1F…0C7905）；assets 仅差 dexopt baseline.prof；本轮远程谱面 `chart.json` 可解析（Phira 格式：BPMList/META/chartTime/judgeLineGroup/judgeLineList），解压目录完整（audio wav、chart.json、cover、info.yml、lyrics.json）。

## 2. 改动清单

### 前端静态（手机刷新即生效，无需重建 APK）
- `public/game/js/android-bridge.js`：NbNative 守卫后给 documentElement 加 `nb-android` 类（typeof document 守卫）。
- `public/game/index.html`：viewport 补 `viewport-fit=cover`；桌面专属按钮/行加 `nb-desktop-only`；QQ 页签同步提示；`#btn-qq-window` 隐藏。
- `public/game/app.css`：799 行起追加整段 `.nb-android` 响应式（隐藏桌面项、顶栏/导航横滑收窄、卡片 auto-fill、弹层 92vw·86vh 可滚动、日推 `minmax(0,1fr)` 防溢出、设置行换行）。
- `public/game/js/app.js`：`isMobileShell()`；`launchPhiraStage` 手机壳环境跳过本地 WAV/封面路径解析。

### 壳工程（需重建安装）
- `android-app/.../MainActivity.java`：volatile baseUrl + getter；WebSettings `useWideViewPort/loadWithOverviewMode`、禁双指缩放；WebView 调试开启；`onPageFinished` 回写 baseUrl。
- `android-app/.../NbBridge.java`：`resolveUrl` 改用 `activity.getBaseUrl()`，后台线程不再碰 WebView。
- `android-app/.../phira/PhiraActivity.java`：onCreate 顺序对齐参考壳（setContentView → data/temp/dpi → initializeContext 守卫 → initializeEnvironment → setNingEnv → activityOnCreate）；onDestroy releaseContext 链；`setFullScreen(Z)V`、`showKeyboard(Z)V` 宿主桩；QuadSurface 三 SurfaceHolder 回调 + 触摸/按键转发。
- `android-app/.../quad_native/QuadNative.java`：native 方法声明。
- `AndroidManifest.xml`：MainActivity portrait；PhiraActivity sensorLandscape。
- `settings.gradle` / `app/build.gradle`：flatDir；依赖 inputbox-0.1.4.aar、androidx.startup:1.1.1、kotlin-stdlib:1.9.25。
- `app/libs/inputbox-0.1.4.aar`。

### 三轮崩溃修复记录
1. inputbox AAR 的 Java 类未打进 APK → JNI `find_class("moe/mivik/inputbox/InputBox")` 失败后 Rust unwrap 中止（SIGABRT initialize_raw）。放入 AAR 并声明依赖。
2. androidx.startup 的 InitializationProvider 因缺 kotlin-stdlib 启动即崩（NoClassDefFoundError CollectionsKt）。显式加 kotlin-stdlib:1.9.25。解包核验：CollectionsKt 98 处、inputbox 17 处、androidx/startup 16 处均入包。
3. ndk-context 二次初始化 panic（`assert!(previous.is_none())`，initialize_android_context）。加 `contextAttached` 静态守卫，onDestroy 顺序对齐 releaseContext/activityOnDestroy/prprActivityOnDestroy。

## 3. 截图与日志

### 我们壳（com.ningbeat.beat）
- 重装后主页/选曲详情（WebView 渲染正常，stdlib/startup 修复后壳可启动）：
  - `tests/shots/android-reinstall-home.png`（配对页，启动链无崩溃）
  - `tests/shots/android-reinstall-home6.png`（主页：曲库/歌单/记录、芯片、日推双列、头像 S 角标）
  - `tests/shots/android-flow-4-song.png`（Whiplash / aespa 详情，普通难度选中，开始按钮可用）
- 对局画面（**FAIL**：未进入原生对局，仍是 WebView 详情浮层，无 Surface/谱面元素）：`tests/shots/android-flow-4-game.png`
- 结算页（**FAIL**：无成绩回传，toast「本局结束 · 未获取到 Phira 成绩」，无 result 节点）：`tests/shots/android-flow-4-result.png`
- 全量日志：`tests/android-flow-4-final.txt`（1.17MB，3987 行；副本 `android-flow-4-final-copy.txt`）。本轮关键行（pid 10752）：
  - `17:45:24.688 D/Linux connect Process com.ningbeat.beat :23333`（拉取 pez）
  - `17:45:25.008/010 nativeloader Load libc++_shared.so / libphira.so … ok`
  - `17:45:25.011 I/OboeAudio openStreamInternal() OUTPUT`；`.018 requestStart(s#2)`；`.022 requestStop(s#2)`；`.088 AAudioStream_close(s#2) returned 0`
  - 无 `SAPP surface*`；无 panic / SIGABRT / FATAL / AndroidRuntime / UnsatisfiedLink / NoClassDefFound。
- Activity 栈（dumpsys）：`topResumedActivity=…/.MainActivity`，`mLastPausedActivity=…phira.PhiraActivity`；进程 10752 存活，未崩溃。

### 官方参考壳（org.flos.phira，第三版 debug 测试包重装）
- 包信息：versionName 0.8.3 / versionCode 40；`installerPackageName=null`（adb 安装在该 OEM 上即留 null；安装时间线与本会话构建产物吻合，属我们测试包，未做卸载）。
- `adb install -r E:\NINGBeat\android\NINGBeat-Phira-android-arm64-debug.apk` → Success（60,482,878 B）。
- 主菜单截图：`tests/shots/android-phira-reinstall.png`（设置子页，SAPP 持续出帧）；`tests/shots/phira-relaunch.png`（PHIRA v0.8.3 主菜单：游玩/活动/资源包/邮件/设置，账号 liuxunsjhdb RKS 0.00）。
- 对局对照：`tests/shots/phira-contr-game.png`（封面渲染）、`tests/shots/phira-contr-game2.png`（谱面进行中：判定线/音符/得分 0020472，Whiplash IN Lv.13）；退出 `phira-exit.png`。
- 对照日志：`tests/android-phira-contr-logcat.txt`（543KB，4849 行）。关键行：
  - 菜单 `phira: FPS 171 … 1372 (capped …)`；对局 `phira: FPS 217 … 4429 (capped …)` 持续出帧；
  - `prpr::ui::text creating cache texture 2048x2048`；symphonia ogg/vorbis 解码正常；
  - 无 panic / FATAL / AndroidRuntime。

## 4. 链路每步 PASS / FAIL

| 步骤 | 结果 | 证据 |
|---|---|---|
| 重装我们 debug APK | PASS | install Success；壳进程 10752 存活 |
| 壳启动 + 主页渲染 | PASS | `android-reinstall-home6.png`；五张 UI 自检图此前已核对 |
| 登录状态同步（QQ liuxun/SVIP） | PASS | 账号卡显示；三状态接口 200 |
| 搜索 Whiplash | PASS | `android-flow-4-list.png`，30 首结果，第 1 条 aespa Whiplash |
| 选曲详情 / 音频解码 / 开始按钮 | PASS | `android-flow-4-song.png`，start 启用 |
| 远程写谱（POST /api/remote/chart → job） | PASS | 此前本机验证 61 音符 · 83.86 BPM；本轮 pez 下载连接 :23333 成功 |
| pez 下载并解压到手机 charts/<hash>/ | PASS | 目录含 audio wav/chart.json/cover/info.yml/lyrics.json；chart.json 可解析 |
| PhiraActivity 横屏对局（autoplay） | **FAIL** | 无 Surface 回调；音频流 4–75ms 内停；Activity 立即返回；无对局帧 |
| 回 WebView 结算页 / 成绩回传 | **FAIL** | `__lastPhiraEnded={code:-1,result:null}`；无 ningbeat-result.json；无结算节点 |
| 官方壳同机对照（菜单+对局渲染/出帧/音频） | PASS | `phira-contr-game2.png`；对照日志 FPS 持续、无崩溃 |

## 5. 待手测 / 待下一轮排查项

### 已知需真人上手
- 汽水扫码登录：必须用户用汽水/抖音 App 扫码确认（服务端生成二维码 + 轮询 check 链路在局域网内可用）。
- 触摸手感、音频播放/延迟、实际对局表现、结算成绩回传，需真人进入对局后核验。
- QQ 第三方 qlogo 头像链接可能过期。

### 下一轮壳胶水排查建议（在 3 轮崩溃限额之外，需新授权）
- 签名不一致：参考 `surfaceOnTouch:(IIFFJ)V`（id, phase, x, y, **long 时间戳**），我们 `QuadNative.surfaceOnTouch(int,int,float,float)` 少一个 long 参数，JNI 签名需对齐。
- `initializeEnvironment()` 在参考壳是 `QuadNative.<clinit>`（类加载时）调用，我们放在 Activity.onCreate 的 initializeContext 之后；顺序需对齐。
- 参考壳 setContentView 后立即用 WindowInsetsController 隐藏系统栏；我们依赖原生 `setFullScreen` 回调（可能未触发）。
- 参考 Activity 父类为 AppCompat 系（dex 中 `e/k`），我们直接继承 `android.app.Activity`；需比对父类差异。
- 下一步先在 QuadSurface 三个 holder 回调与 onResume/onPause/onDestroy 加日志，确认 View 是否附着到窗口；必要时改用 AppCompat 宿主、对齐 clinit 初始化顺序、修正触摸 JNI 签名后重建复测。

### 红线遵守情况
- 未卸载用户应用、未 `pm clear`/清数据；未杀 Electron 13368（核对仍存活）；未起第二个桌面实例；未改 A 线参考包目录与桌面端既有行为。
- 手机「手机联机」面板信息来自桥 `lan.info()` 桩（固定 disabled/空），非 loopback 无暴露给手机的 LAN 状态接口，面板按要求保留。

## 暂停时的状态（2026-12-02 18:3x，UTC+8）

### 一、手机上当前安装的包
- 宿主包名：`com.ningbeat.beat`；对局 Activity：`com.ningbeat.phira.PhiraActivity`。
- 设备侧 lastUpdateTime：2026-12-02 18:23:14；flags 含 DEBUGGABLE；codePath `/data/app/~~EbZldr1b_iRhzdqODDBGbg==/com.ningbeat.beat-HZcfqLnBWP6N1r64qcSRKA==`。
- 本机装机包：`E:\NINGBeat\android-app\app\build\outputs\apk\debug\NINGBeat-android-debug.apk`；大小 62,916,900 B；LastWriteTime 2026-12-02 18:21:12；SHA256 `A0ADD6F3B1622DC36BEAB44525ACF5E95D409E3AA5D11297DD0C68DAA19EC176`。
- 构建链：`E:\NINGBeat\android-app\build.ps1`（copy-libs.ps1 / copy-assets.ps1 → gradle assembleDebug --no-daemon → 复制 app-debug.apk）；libphira.so 与官方参考包 SHA256 一致（BBC50E1F…0C7905，此前核验）。
- 未卸载任何应用、未 `pm clear`/清数据；桌面 Electron 实例 pid 13368 未被触碰（按约束保持存活，CDP 9355；手机 WebView 调试转发 9334）；未起第二个桌面实例；未改 `.phira-ref` 与 A 线包目录。

### 二、本轮已改文件清单（改动以磁盘为准）
1. `E:\NINGBeat\android-app\app\src\main\java\com\ningbeat\phira\PhiraActivity.java`
   - 新增设备端文件追踪：`trace(String)` / `traceThrowable(Throwable)`，追加写 `files/nb-trace.log`（绕开被系统过滤的 logcat）。
   - `onCreate`：逐段 try/catch 包裹 setDataPath / setTempDir / setDpi / initializeContext / setNingEnv(CHART/AUTOPLAY/LYRICS/RESULT/SKIN)，每段记录成功或 Throwable 类名+消息+栈；记录 dataPath/tempDir/chartDir/autoplay/lyricsLen；校验谱面目录关键文件与 entries；`activityOnCreate` 返回后遍历 filesDir 落盘，并尝试回读原生 `data/logs` 目录内容。
   - `logTree(File,String)` 改为写追踪文件（原为 Log.i）。
   - `QuadSurface.onTouch`：前置 `preprocessInput(event,x,y,false,false)`，`surfaceOnTouch` 传入 `event.getEventTime()`，phase 映射对齐参考（DOWN→2 / UP→1 / MOVE→0 / POINTER_UP→1 / POINTER_DOWN→2 / CANCEL→3）。
   - onResume/onPause/onDestroy 原生回调顺序：releaseContext → activityOnDestroy → prprActivityOnDestroy。
2. `E:\NINGBeat\android-app\app\src\main\java\com\ningbeat\beat\NbBridge.java`
   - 新增 `trace(String)` 写 `files/nb-bridge.log`；`launch()` 在下载字节数、chartDir、startActivityForResult dispatched、异常分支打点。
3. `E:\NINGBeat\android-app\app\src\main\java\quad_native\QuadNative.java`（上一轮改动，已含在当前装机包内）
   - `<clinit>`：loadLibrary("phira") 后立即 `initializeEnvironment()`；`initializeContext` 参数为 `Context`；`surfaceOnTouch` 五参（加 long time）；`preprocessInput(MotionEvent,float,float,boolean,boolean)`。
4. 诊断用源码副本：`E:\NINGBeat\tests\so-dbg\`（从 `.phira-ref\phira-main` 复制，已排除 target/.git/node_modules/*.so；**尚未打补丁、尚未编译**）。

### 三、当前轮根因判断与已取证据
**现象复核（与"the_main() 早期 Err 返回 → cleanup_audio"判断吻合）**：进程不崩溃、PhiraActivity 很快回 MainActivity；音频流刚打开即停；全程无 Surface 回调；`files/ningbeat-result.json` 不存在；WebView 收到 `__nbPhiraEnded`（code -1/RESULT_OK，result null），toast「本局结束 · 未获取到 Phira 成绩」。

设备文件追踪（本轮 1796207401xxx 时间戳，`run-as com.ningbeat.beat cat files/nb-trace.log` / `nb-bridge.log`）：
- bridge：pez 下载 5,906,663 B → 解压到 `files/charts/d66433553478d314` → startActivityForResult dispatched。
- trace 头段：`setDataPath ok`、`setTempDir ok`、`setDpi ok`、`initializeContext ok`、四条 `setNingEnv ... ok`；谱面目录 `exists=true chart.json=true info.yml=true`，entries = chart.json,info.yml,audio-*.wav,cover-default.jpg,lyrics.json。
- `activityOnCreate returned normally`，距 onCreate 起点约 79–80ms；返回后 filesDir 树只有 `charts/` + `nb-bridge.log` + `nb-trace.log`；**无 `files/data` 目录、无 `files/data/logs`**；trace 记录 `no native logs dir`。

logcat（全缓冲 `-b all`，pid 31606，18:30:01 时段）：
- `wm_on_create_called PhiraActivity performCreate` 18:30:01.329；`wm_on_destroy_called PhiraActivity performDestroy` 18:30:01.362（存活约 33ms）。
- Oboe `openStreamInternal() OUTPUT` 18:30:01.245；AudioTrack .252 start、.257 与 .323 stop；之后无 `surfaceCreated/surfaceChanged`（SAPP 标签无记录）。
- 无 panic、无 SIGABRT、无 AndroidRuntime/System.err 崩溃栈；主进程后续仍存活（pid 31606）。

静态排除项：
- APK assets 双向差集：仅参考包多 `assets/dexopt/baseline.prof` + `baseline.profm`；我方多 `assets/respack/click|drag|flick.ogg` 与 `assets/setup.html`；字体 `phigros.ttf / font.ttf / bold.ttf` 均在 assets 根目录，路径无错位。
- libphira.so 导出 JNI 符号齐全（29 个 `Java_quad_1native_QuadNative_*` + quad_main）。
- 参考 dex 复核：`activityOnCreate` 在 onCreate 内**同步**调用，无 `new Thread` / `Handler.post` 包裹；`surfaceOnTouch:(IIFFJ)V`；`initializeEnvironment` 在 `QuadNative.<clinit>` 调；`initializeContext:(Landroid/content/Context;)V`。以上我方壳已对齐。

**尚未闭环的关键点**：Rust `the_main()` 返回的 Err 原文未取得。tracing 订阅在 `dir::root()?` 之后才挂日志文件；logcat 中也没有原生 Rust/macroquad 标签输出。无 `files/data` 目录 → 失败点在 `dir::root()` 之前或其本身；但 filesDir 可写（NbBridge 写 charts 成功），因此"setDataPath 是否真正落到原生静态变量"还是"更早的 macroquad/EGL 初始化失败"，目前都未排除。

### 四、下一步建议（从哪里继续、预判的坎）
1. **先拿 Err 原文（诊断性重建 .so）**：在副本 `E:\NINGBeat\tests\so-dbg` 的 `phira/src/lib.rs` `quad_main()` 包一层——装 panic hook，并在 `if let Err(err) = the_main().await` 处把 `format!("{err:?}")` 写到 `/data/data/com.ningbeat.beat/files/nb-rust-error.txt`；复用参考工程现有暖 target 缓存（`CARGO_TARGET_DIR` 指向 `E:\NINGBeat\.phira-ref\phira-main\target`，只读复用产物）；构建命令沿用 `android/build-android.ps1` 第 34 行：`cargo ndk -t arm64-v8a --platform 35 build -p phira --release`（JAVA_HOME=E:\java，NDK=`E:\NINGBeat\.android-sdk\ndk\android-ndk-r27c`，MinGW=`E:\NINGBeat\.toolchain\mingw64\bin`）。产物 .so 换进 `android-app/app/src/main/jniLibs/arm64-v8a/`，走 build.ps1 重装；跑完链路后 `run-as com.ningbeat.beat cat files/nb-rust-error.txt`。
2. **装机卡点**：vivo `PackageInterceptActivity` 拦截页「继续安装」按钮约在屏幕坐标 (540,2190)（1080×2400 竖屏）；弹窗出现后需尽快点按，约 2 秒无操作会自动取消（INSTALL_FAILED_ABORTED: User rejected permissions）。`adb install -r` / `pm install -r` 都会触发该拦截。
3. **拿到 Err 后按根因修**；并列待对齐的壳差异（参考 `Le/k` = androidx ComponentActivity 系）：我方 `PhiraActivity` 直接继承 `android.app.Activity`；Manifest 主题（我方 `@android:style/Theme.NoTitleBar.Fullscreen`，参考为其自有主题 0x7f1002b9）与 configChanges（我方 0x4a0，参考 0x5a0）；参考 onCreate 内另有 WindowInsetsController edge-to-edge 隐藏系统栏处理，我方未复刻。
4. **已知无需再查**：JNI 方法签名、clinit 初始化顺序、资产字体路径、.so 符号完整性；参考壳 `activityOnCreate` 并非子线程执行，不要按"子线程调起"方向改。

### 五、剩余手测项（真人上手）
- 汽水/抖音扫码登录须用户本人扫码确认；触摸手感、音频播放/延迟、真实对局表现、结算成绩回传需进对局核验；QQ 第三方 qlogo 头像链接可能过期；手机设置面板「手机联机」信息来自桥 `lan.info()` 桩（固定 disabled/空），按要求保留。

---

## 交接给外部开发者・当前状态（2026-12-03 16:50，UTC+8）

> 用户叫停，工程原样封存。本轮所有 agent 已停手，只做落盘，未启动新的构建/下载/装机。
> 各线原始状态文件在 `E:\NINGBeat\tests\state-*.md`（粒子 / 官方壳对齐 / x86_64内核 / 模拟器），本节是汇总。

### 0. 一句话

手机版三个页面（L1 入口 / L2A Phira 曲库 / L2B QQ 音乐）**已完成并验证**；AI 写谱 → pez 打包 → 交 Phira 打开这条链**已端到端跑通**；**唯一没通的是「壳内嵌 PhiraActivity 真正进对局」**，卡在 `the_main()` 早期返回 Err，且 x86_64 模拟器验证路线被上游 ffmpeg 预编译包缺失挡住。

### 1. 已完成（逐条 + 证据）

| # | 事项 | 状态 | 证据文件 |
|---|---|---|---|
| 1 | C 稿三页横屏应用（真实数据） | ✅ | `tests\shots\phone-c-home.png`、`phone-c-phira.png`（24 首真实 Phira 曲）、`phone-c-mineradio.png`（aespa 20 首真实 QQ 结果） |
| 2 | L2A 网格 bug 修复（`repeat(5,1fr)` 被长标题 min-content 撑宽） | ✅ | `mobile-www\home.css`；改后五列等宽、第 5 张卡不裁切 |
| 3 | QQ 音乐协议移植（搜索/取流/歌词） | ✅ Node 11/11 PASS | `mobile-www\js\qq-api.js`、`tests\qq-port.md`、`tests\qq-port-result.txt` |
| 4 | AI 扒谱真链路（解码→分析→出谱） | ✅ 实测 187.032s 音频：解码 314.6ms、分析 611.1ms、总 1059.5ms、note 1312 | `tests\writechart-e2e-result.txt`、`tests\writechart-e2e.js` |
| 5 | RPE 谱面转换（纯 JS，17/17 PASS，与桌面端真实 RPE 对拍零缺失） | ✅ | `mobile-www\js\pez-build.js`、`tests\pez-build.md`、`tests\pez-build-result.txt` |
| 6 | pez 打包 + Intent 交给官方 Phira | ✅ 代码完成并构建通过 | `NbBridge.launchPhiraPez`；校验 `tests\pez-verify.js` → `tests\out-pez\result.pez`（8,090,474 B，条目与 info.yml 一致） |
| 7 | 原生侧 HTTP 代理 / QQ 登录 WebView / `/media/proxy`（Range 206 + SSRF 防护） | ✅ 构建通过 | `NbBridge.java`、`QqLoginActivity.java`、`MediaHandler.java` |
| 8 | 隐藏诊断页（内核日志 200 行、the_main 返回码、Surface 时间线、so 哈希、一键导出） | ✅ 编译 EXIT=0 | `DiagActivity.java`、`DiagLog.java`、`android-app\tests\diag-hooks.md` |
| 9 | 粒子背景移植（桌面 `bgfx.js` → 手机 `particles.js`） | ✅ 单帧 0.57ms / 0.55ms（目标 <8ms） | `mobile-www\js\particles.js`、`tests\particles-perf.txt`、`tests\shots\phone-c-home-particles.png` |
| 10 | 模拟器环境（AEHD + Android 15 x86_64 + 独显渲染） | ✅ 在跑 | `tests\state-模拟器.md` |
| 11 | 官方壳五项对齐（源码 + smali 双路核对） | ✅ 4 项对齐、1 项发现壳层差异 | `tests\state-官方壳对齐.md` |
| 12 | 构建脚本编码 bug（`build.ps1` 被 PS 5.1 执行时中文注释按 ANSI 解析报错，导致 assets 一直是旧的） | ✅ 改用 pwsh 7 后修复 | APK 已重建，`assets\www` 8 文件 / 420,267 B |

### 2. 未完成

| # | 事项 | 卡点 |
|---|---|---|
| 1 | **壳内嵌 PhiraActivity 进对局** | `the_main()` 早期 Err；**Err 原文仍未取到**（设备离线 + 诊断版 so 未编） |
| 2 | PhiraActivity 按官方语义重写 | **一行未动**（本轮只做完对照表就暂停） |
| 3 | x86_64 `libphira.so` | **未产出**，两道上游阻塞（见第 5 节） |
| 4 | 模拟器上跑通全链路并逐环节截图 | 模拟器活着，但 APK 未装（暂停打断） |
| 5 | 真机验收（装机/冷启动/对局/结算/飞行模式） | 手机未连（`adb devices` 只有 emulator-5554） |
| 6 | L2 两个屏的运行时异常核查、齿轮 7 连击手势 | 被中断，仅 L1 实测过 |

### 3. 当前最新 APK 与 so

| 项 | 值 |
|---|---|
| APK | `E:\NINGBeat\android-app\app\build\outputs\apk\debug\NINGBeat-android-debug.apk` |
| 大小 | **64,827,316 B（≈61.82 MB）** |
| 构建时间 | **2026-12-03 16:22:07** |
| SHA-256 | `98EDF7DD65036E6DE5348915945A0A0CE1DD42131135D78E92B4F55CA8F6F919` |
| `libphira.so` | 28,432,760 B，SHA-256 `BBC50E1FD29F94DCCD0D0DC8B58F83EDC7D5E97CCD29ECAA5D4940A69E0C7905`（与官方包内、ext 内三处一致） |
| `libc++_shared.so` | 1,794,776 B，SHA-256 `46B51D661454B9CFAF42C1DC90893B5AD601B7A7FFC2E09D44BB3CC9D20E7AE2` |
| ABI | 仅 `arm64-v8a`（无 x86_64） |

⚠️ 这是**暂停后未再重建**的包：它包含三页前端 + QQ/写谱/pez/诊断页全部原生代码，但 `PhiraActivity` 还是修不通的那一版。

### 4. Phira 内置这条线现在卡在哪

**已彻底排除的方向**（本轮核对完）：
- `initializeEnvironment()` 时机：官方在 `QuadNative.<clinit>` 里 `loadLibrary("phira")` 后紧接调用 —— 我们一致。
- `initializeContext(this)`：官方 onCreate 同步调 1 次、传 **Activity**（不是 Application）、UI 线程 —— 我们一致。
- `surfaceOnTouch`：官方 `(IIFFJ)V`，phase `0=Moved / 1=Ended / 2=Started / 3=Cancelled` —— 我们签名与映射一致。
- SurfaceView 配置：官方用 `SurfaceHolder.Callback`（非 Callback2），**没有** `setZOrderOnTop`、**没有** `setFormat(TRANSLUCENT)` —— 我们一致。
- 「官方在子线程调生命周期」的猜测**不成立**：Java 侧全在 UI 线程，渲染线程是 `activityOnCreate` 内部由 native `thread::spawn` 拉起的。

**最强根因候选（下一轮第一件事）**：
> 我们 `PhiraActivity.onCreate` 末尾**无条件 `setResult` + `finish()`**（当前源码 209–214 行）。官方 onCreate **从不 finish**，Activity 一直存活到原生回调退出。
> Activity 在 SurfaceView attach 之前就 finish → **全程没有 `surfaceCreated`**，与"无 Surface 回调 + 75ms 返回 + Oboe 4ms 就 stop"的症状完全吻合。

其余壳层差异（次要，需一并做）：
- 父类：官方是 `Le/k; → androidx/activity/n`（androidx Activity 链），我们直接 `android.app.Activity`。
- 系统栏：官方 `setContentView` 后立刻用 WindowInsetsController 隐藏；我们依赖原生 `setFullScreen` 回调（对局没起来时该回调永不触发）。
- Manifest：官方 `configChanges=0x5a0`、`launchMode=singleTask`、自有主题；我们 `configChanges` 偏小、无 `launchMode`。

**`the_main()` Err 原文：仍未拿到。** 已有线索（上一轮 logcat，非本轮新证据）：无 panic / SIGABRT / UnsatisfiedLink；进程存活；`files/` 下未生成 `data/` 与 `data/logs/`，trace 记录 `no native logs dir`。
Rust 侧早期可能返回 Err 的位置（读源码得出，未运行验证）：`phira/src/lib.rs:405 dir::root()?`（需 `DATA_PATH/data`）、`:411 data.init().await?`、`:432 load_file("phigros.ttf")`、`:435 load_file("font.ttf")`、`:439 direct_game_scene(&path).await?`。

### 5. 模拟器 与 x86_64 so

**模拟器：可用，且是硬件加速。**
- AVD 名 `ningbeat`，Android 15 / API 35 / `google_apis` / x86_64，1280×720、density 320、横屏、RAM 4096。
- 加速：**AEHD 2.2.0**（`sc query aehd` → `STATE 4 RUNNING`，驱动 `C:\Windows\system32\DRIVERS\aehd.sys`，签名 Valid / Google LLC）。**没有动 Hyper-V，不需要重启。**
- 冷启动 **48.5 秒**；`adb devices` → `emulator-5554 device`；`sys.boot_completed=1`。
- GLES：`Android Emulator OpenGL ES Translator (NVIDIA GeForce RTX 4060 Ti/PCIe/SSE2), OpenGL ES 3.1` → **宿主机独显渲染，非软件渲染**。
- `ro.product.cpu.abilist` = **`x86_64,arm64-v8a`** ← 注意这条，可能带 ARM 翻译层（未验证）。
- 存活依赖：当前实例靠一个后台包装进程持有，**持有它的任务结束可能一起退出**。发现设备离线先查 `Get-Process emulator*,qemu*` 与 `adb devices`。

**x86_64 `libphira.so`：未产出。这是本轮最大的死路，必须知道。**

两道硬阻塞，都已用原文确认：

1. **`prpr-avc` 的 ffmpeg 预编译包没有 x86_64 的 Android 版。**
   - 依赖链：`phira` 默认 `default=["video"]` → `prpr/video` → `prpr-avc`，绕不开。
   - `prpr-avc/build.rs` 会去 `github.com/TeamFlos/prpr-avc-ffmpeg/releases/download/20260730_v0/<target>.tar.gz` 取 5 个 `.a`。
   - 该 release 的资产清单里 Android **只有** `aarch64-linux-android` 和 `armv7-linux-androideabi`，**没有 `x86_64-linux-android`**；直接 HEAD → `HTTP 404 NotFound`（是资产不存在，不是网络问题，`github.com`/`api.github.com` 本轮实测 200 可达）。
   - 本地 `prpr-avc/static-lib/` 也只有 `aarch64-linux-android/`。

2. **nightly 工具链拿不到 x86_64-linux-android 的 rust-std。**
   ```
   error: component download failed for rust-std-x86_64-linux-android: could not download file from
   'https://mirrors.tuna.tsinghua.edu.cn/rustup/dist/2026-01-01/rust-std-nightly-x86_64-linux-android.tar.xz' ...: 404
   ```
   rustup 已自动回滚，target 未装上。仓库 `rust-toolchain.toml` 固定 `nightly-2026-01-01`。

**工具链本身是齐的**（机器上原本就有，不用重装）：`C:\Users\Administrator\.cargo` / `.rustup`；`stable-x86_64-pc-windows-gnu`（1.100.1）与 `nightly-2026-01-01-x86_64-pc-windows-gnu`（1.94.0-nightly，LLVM 21.1.8）；`cargo-ndk.exe` 已在 bin；NDK r27c（27.2.12479018）。nightly 已装 `aarch64-linux-android` target。**`x86_64-linux-android` 两个工具链都没有。**

### 6. 下一步建议（按优先级）

1. **【最省事，先做这个】直接在现有 x86_64 模拟器上装 arm64 APK，验证 ARM 翻译是否可用。**
   `abilist` 里带 `arm64-v8a`，说明镜像可能自带翻译层。装当前 APK 试冷启动 + 进 L1，能跑就说明整条验证链不用编 x86_64 so。
   若 `INSTALL_FAILED_NO_MATCHING_ABIS` 或 dlopen 失败，才落到方案 2/3。
2. **去掉 `PhiraActivity.onCreate` 末尾的无条件 `finish()`**，按官方 14 步顺序重排 onCreate，再装到模拟器看 `surfaceCreated` 是否出现。这一步是纯 Java 改动、可立即验证，**不需要任何 so 重编**。
3. 若仍无 surface：用 `DiagLog` 把 5 个接线点（onCreate 入口 / surfaceCreated / surfaceChanged / surfaceDestroyed / the_main 前后）插进 `PhiraActivity`（照 `android-app\tests\diag-hooks.md` 一行一处），从诊断页导出日志看断在哪。
4. 要拿 `the_main()` 的 Err 原文：在 `the_main()` 的 `format!("{err:?}")` 处补一次写盘到 `files/nb-rust-error.txt`，单独编一个 **arm64 诊断版 so**（arm64 编译链路是通的，只有 x86_64 不通）。
5. x86_64 so 只在方案 1 失败时才值得投入，且必须先解决 ffmpeg：自编 x86_64 ffmpeg 静态库（产出 5 个 `.a` 放 `prpr-avc/static-lib/x86_64-linux-android/`，或用 `PRPR_AVC_LIBS` 指向外置目录）+ 解决 nightly rust-std（换官方源或换一个仍分发该 target 的 Rust 版本）。**不要改 `build.rs` 硬绕。**
6. 最后才是真机：装机 → 冷启动 → L1/L2A/L2B → 点开打进对局 → 结算回传 `ningbeat-result.json` → 飞行模式。

### 7. 已知坑与死路清单

**安卓打包/构建类**
- **重打包 `resources.arsc` 会坏**：A 线换 so 时不要整包重签重排；官方包 `resources.arsc` 一旦被 apktool 回编，运行期资源解析会失败。现成脚本 `android\build-android.ps1` 走的是"只替换 so + 重签"的路子。
- **res 文件名不能改**：`res/` 下资源名（含 `-v4` 等限定符）被 `resources.arsc` 按名字索引，改名后在原包里找不到就崩。
- **`build.ps1` 必须用 pwsh 7 跑**：脚本是无 BOM 的 UTF-8，用 Windows PowerShell 5.1 执行会把中文注释按 ANSI 解析，直接在 `copy-assets.ps1` 报 `Unexpected token '}'`，然后 **assets 静默保持旧版**（`build.ps1` 里没有 `$ErrorActionPreference` 之外的硬失败传播）。表现是"代码改了但 APK 里还是老的"。
- **并发构建会锁冲突**：同工程两个 `--no-daemon` gradle 同时跑会 `Timeout waiting to lock`；串行做。
- **vivo 装机**：debug 包会弹安装确认页，需点「继续安装」，或先 `adb push` 到 `/data/local/tmp` 再 `pm install -r`。

**Phira 内核/JNI 类**
- **`inputbox` AAR 缺失**曾导致 `PANIC: thread=tokio-rt-worker`（SIGABRT），已修，但换 so/换包时容易复发。
- **`kotlin-stdlib` 版本冲突**：官方包带自己的 kotlin 运行时，我们壳里若再带一份不同版本，会在 `activityOnCreate` 前就 `NoClassDefFound`。
- **`ndk-context` 二次初始化会 panic**：`ndk_context::initialize_android_context` 全局只能设一次；Activity 重建（旋转/返回）时若再调 `initializeContext`，原生侧直接崩。必须用静态守卫 + `release_android_context` 成对。
- **`surfaceOnTouch` 是五参 `(IIFFJ)V`**，末参是 `long` 时间戳（`getEventTime()`）。少传时间戳或把 phase 常量搞错（0=Moved/1=Ended/2=Started/3=Cancelled），原生会 `panic!("Unsupported touch phase")`。
- **`WebView.getUrl()` 必须在 UI 线程调**，否则某些 ROM 上直接抛 `RuntimeException`；`QqLoginActivity` 里取 Cookie 要注意线程。
- **`CookieManager.getCookie` 能读 HttpOnly Cookie**（HttpOnly 只禁 `document.cookie`），所以 QQ 登录态必须走 CookieManager，不能靠页面 JS 取。
- **`surfaceRedrawNeeded` 官方没实现**（用的是 `SurfaceHolder.Callback` 不是 `Callback2`），别自作聪明加上去。

**网络/接口类**
- **`mineradioplay.cn` 没有任何公开接口**（40 条实测：`/api/*` 全 404、子域不解析），电脑端不是接云端，而是**电脑自己当服务器**（`server.js` 打 `y.qq.com`/`u.y.qq.com`/`music.163.com` 等非官方接口，用本机 Cookie）。
- **网页内直接 fetch 平台接口必被 CORS 拦**（网易接口 200 但无 `Access-Control-Allow-Origin`）；`c.y.qq.com` 搜索裸请求 400（需签名 + 完整 header）。手机端必须走原生代发（`NbBridge.httpFetch` 或 `/media/proxy`）。
- **QQ 匿名取流必被拒**：vkey 接口 200、sip 下发，但返回 `url:''` / `vip:true` / `reason=login_required` / `qqCode=104003`。VIP 曲必须登录后才给直链，**不要以为协议写错了**。
- **Phira 曲库接口单页上限**：`pageNum` 超过 ~24 会返回 400 `INVALID_INPUT`，别一次要 40 页。

**前端/渲染类**
- **`repeat(5, 1fr)` 会被长标题撑宽**：`1fr` = `minmax(auto,1fr)`，配合 `white-space:nowrap` 的标题，min-content 宽度 = 整串文字宽，轨道被顶开。必须 `minmax(0,1fr)` + 子项 `min-width:0`。
- **UMD 判空写法**：`typeof module && module.exports` 是错的——`typeof` 返回的是字符串 `'undefined'`（真值），会去求值 `module.exports` 抛 `ReferenceError`。必须 `typeof module !== 'undefined'`。
- **无头 Edge 的 rAF 没有垂直同步封顶**，fps 读数会虚高（实测 240），性能判断以 `avgFrameMs` 为准。
- **无头 Edge 视口与 `--window-size` 不一致**：`924,416` 实际 inner 901×325；`1920,1080` 实际 1896×988。
- **`pageNum=40` 的 400 在无头里会表现为 4s 超时被 AbortController 提前触发**，容易误判成"网络不通"。

### 8. 本轮状态文件索引

| 文件 | 内容 |
|---|---|
| `tests\state-官方壳对齐.md` | 五项对照表全文、smali 行号、根因候选、Err 原文缺失说明 |
| `tests\state-x86_64内核.md` | 工具链清单、两道阻塞的命令与报错原文、4 个备选方向 |
| `tests\state-模拟器.md` | SDK 组件版本与体积、AEHD 输出原文、AVD config、GLES、冷启动计时 |
| `tests\state-粒子.md` | 粒子模块规格、实测数字、UMD 坑、未跑完的 L2 核查 |
| `tests\handoff-report.md` | 本文（含更早的 2026-12-02 真机验收报告） |
| `docs\ANDROID-HANDOFF.md` | 给外部开发者的独立说明（环境/构建/调试/账号） |

---

## 真机测试阶段交接（2026-12-03 21:45，UTC+8）★ 新电脑接手先读这节

> 用户要把工程带到**另一台电脑连手机继续测试**。手机（vivo V2309A，Android 16 / SDK 36，2400×1080）已从本机拔线。

### A. 手机上现在装的是什么

| 项 | 值 |
|---|---|
| 包名 | `com.ningbeat.beat`（自研壳） |
| versionCode / Name | **5 / 1.4** |
| 安装时间 | **2026-12-03 21:07:43** |
| 对应产物 | `E:\NINGBeat\android-app\app\build\outputs\apk\debug\app-debug.apk`（68.7 MB，21:04 构建） |

⚠️ **V5 不是 organize 主线的产物**。主线验证通过的版本是 **v2（versionCode 2 / versionName 1.1）**；21:04 的 V5 是主线之外（用户或另一个豆包）构建安装的。用户报告「**V5 后对局又启动不了**」——**这个回归尚未定位**。接手后第一件事就是：连手机 → 齿轮 7 连击 → 诊断页 →「测试对局」→ 抓 logcat 拿 panic / `the_main ret` 原文。

### B. v2 已验证的里程碑（真实进展，别推翻）

v2 修复包在真机上**内核确实跑通了**：

- 外部包（另一豆包发的 59.3MB 包）启动秒崩的根因已确认并修复：**它删掉了 `PhiraActivity` 里的 `setFullScreen(Z)V` / `showKeyboard(Z)V` 两个 JNI 回调**，内核 `quad_main` 最早期调 `set_full_screen()` → `GetMethodID` 拿到 null → panic（miniquad fork `android.rs:683`）→ SIGABRT。v2 保留了这两个回调。
- 外部包的可取之处已合入 v2：去掉 `onCreate` 末尾无条件 `finish()`（这正是此前「75ms 无 Surface 秒回」的根因）、surface 20 秒看门狗、结果轮询回传、诊断页「测试对局」按钮 + 内置 E2E 测试谱。
- v2 真机实测：`SAPP surfaceCreated` 出现 ✓、内置谱完整加载（chart.json / song.mp3 音频解码（symphonia）/ 歌词 / 字体纹理）✓、**对局画面稳定渲染 60 秒**（四轨下落、计分、combo，FPS 60–90 封顶线）✓。
- 有两条**非致命** panic 记录（`prpr-macroquad/exec.rs:52`），游戏未中断，待查。
- 内核退出模型：对局结束 → `should_exit` → `the_main` 正常返回、**进程存活** → Java 侧需轮询结果文件 + setResult/finish（外部包 `finishHostProcess` 已合入）。

### C. 未闭环（按优先级）

1. **V5 回归定位**（若接手时手机上还是 V5）：复现「测试对局」拿日志；若 V5 与 v2 源码 diff 无异常，直接回退到 v2 验证过的代码重新构建 V6。
2. **对局收尾链路**：打完 → 结果文件 `ningbeat-result.json` → 诊断页「对局结束：{…}」toast——上次验证到 60% 被打断，未闭环。
3. **连续开局**：同一谱面二次进对局（内核退出模型要求 Java 侧正确回收 + 守卫 `ndk_context` 二次初始化）。
4. **测试 2（QQ 音乐写谱）**：需 QQ 登录（App 内 WebView 扫码），登录前记录「卡在登录」即可。
5. 两条非致命 panic 待查。

### D. 磁盘上的 APK 产物清单

| 文件 | 大小 | 时间 | 说明 |
|---|---|---|---|
| `android-app\app\build\outputs\apk\debug\app-debug.apk` | 68.7 MB | 12-03 21:04 | **V5 源头**，手机上装的就是它，启动问题未定位 |
| `tests\ext-apk\ext.apk` | 59.3 MB | 12-03 18:24 | 外部豆包的包（缺两个 JNI 回调，启动必崩，仅作分析标本） |
| `tests\device-base.apk\base.apk` | 60.0 MB | 12-02 18:16 | 手机上曾装的旧版抽取 |
| `tests\ref-flos.apk` | 57.7 MB | 12-02 17:20 | A 线官方壳换 so（真机可打歌） |
| `android\NINGBeat-Phira-android-arm64-debug.apk` | 57.7 MB | — | A 线产物 |
| `dist\NINGBeat-android-debug.apk` | 64.8 MB | 12-03 16:22 | v2 之前的构建（PhiraActivity 还是坏版） |

### E. 新电脑上手 5 步

1. 解压到纯英文路径；装环境（`setup-build-env.ps1`，或复用 `toolchain` 包）；`. .\env.ps1`。
2. 连手机，`adb devices` 确认（vivo 会弹 USB 调试授权）。
3. **先复测现状**：直接用手机上已装的 V5 → 诊断页「测试对局」→ 抓 logcat（`adb logcat -b all`）定位启动失败原因。
4. 按结果修：V5 源码就在 `android-app\`（与 21:04 构建同步）；`pwsh -File android-app\build.ps1` 重构建（必须 pwsh 7！）→ `adb install -r`（vivo 弹确认页需手点，约 (540,2190) 位置，2 秒不点会自动取消）。
5. 通过后补收尾验证（C 节 2/3/4）。

诊断页入口：首页右上角齿轮 1.5 秒内连点 7 次；日志导出到 `/sdcard/Download/ningbeat-diag-*.txt`；内核 trace 在 `/data/data/com.ningbeat.beat/files/nb-trace.log`（`adb shell run-as com.ningbeat.beat cat files/nb-trace.log`）。

