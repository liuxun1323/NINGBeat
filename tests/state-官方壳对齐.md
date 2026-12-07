# 状态交接：官方壳对齐（Phira 内嵌对局排障）

> 暂停时间：2026-12-03。本轮未改任何代码、未跑构建、未下载新工具。以下全部为已核实事实，未核实项明确标注「未核」。

## 0. 本轮已完成 / 未完成概览

- 已完成：参考源码 + 官方 APK smali 交叉核对，五项对照表已核出 4 项半（第 5 项 SurfaceView 配置已核完）。
- 未完成：PhiraActivity 重写（一行未动）；gradle 构建验证（未执行，无 EXIT 码）；`the_main()` Err 原文（仍未拿到）；真机/模拟器复测（设备离线）。
- 本轮改动文件：**无**。工程内现有 Java/Manifest/gradle 全部保持上一轮磁盘状态。

## 1. 五项对照表（官方写法 vs 我们写法）

### 项 1：`initializeEnvironment()` 在哪个类、哪个时机调

| | 结论 | 出处 |
|---|---|---|
| 官方 | 在 `quad_native.QuadNative` 的 **`<clinit>`（静态块）** 里：先 `System.loadLibrary("phira")`，紧接着 `initializeEnvironment()`。不是 onCreate、不是子线程、不是 `JNI_OnLoad`。clinit 里**没有**单独 load `c++_shared`（它是 libphira.so 的 ELF NEEDED，由动态链接器加载）。 | smali：`ref-dexdump.txt` 555141–555145（`QuadNative.<clinit>:()V`，method@2880） |
| 我们 | `quad_native/QuadNative.java` 16–22 行静态块：先 `loadLibrary("c++_shared")`，再 `loadLibrary("phira")`，再 `initializeEnvironment()`。**时机一致**（类加载 <clinit>），仅多显式加载 c++_shared。 | 我方源码 `QuadNative.java` |
| 原生侧 | `Java_quad_1native_QuadNative_initializeEnvironment` → `inputbox::backend::Android::initialize_raw(env)`。 | `.phira-ref` `phira/src/lib.rs:585–589`（源码） |

**判定：时机对齐，无差异根因。**

### 项 2：`initializeContext(context)` 调几次、传什么 context、在哪个线程

| | 结论 | 出处 |
|---|---|---|
| 官方 | onCreate 内同步调 **1 次**，参数 v4 = `this`（**宿主 Activity**，不是 Application context），UI 线程。签名 `initializeContext:(Landroid/content/Context;)V`。 | smali：`ref-dexdump.txt` 538083（onCreate 008b）；方法签名 555183–555187 |
| 我们 | `PhiraActivity.java:113` `QuadNative.initializeContext(this)`，传 Activity；静态布尔 `contextAttached` 守卫，onDestroy release 后置 false。语义一致。 | 我方源码 |
| 原生侧 | `NewGlobalRef(activity)` → `ndk_context::initialize_android_context(VM, activity_ref)`；再 `rustls_platform_verifier::android::init_with_env(env, context)`。releaseContext 调 `ndk_context::release_android_context()`。 | miniquad fork 源码 `src/native/android.rs:530–550` |

**判定：context 类型（Activity）与次数对齐，未发现「传成 Application / 重复初始化」差异。**

### 项 3：生命周期 `activityOnCreate/Resume/Pause/Destroy` 的线程与顺序

**官方 smali（`org.flos.phira.MainActivity`，均为 UI 线程同步直调，onCreate 内无 `Thread`/`Handler.post` 包裹）：**

- onCreate（`ref-dexdump.txt` 538019–538085）顺序：
  1. `super.onCreate`
  2. `new SurfaceView(this)`（内部类 `Lx2/f;`）
  3. `holder.addCallback(this)`
  4. `setFocusable(true)`
  5. `setFocusableInTouchMode(true)`
  6. `requestFocus()`
  7. `setOnTouchListener(this)`
  8. `setContentView(view)`
  9. WindowInsetsController 按 SDK 分支隐藏系统栏（SDK>=30 / 26–29 / <26 三套包装）
  10. `setDataPath(getFilesDir().getAbsolutePath())`
  11. `setTempDir(getCacheDir().getAbsolutePath())`
  12. `setDpi((int)Math.min(xdpi, ydpi))`
  13. `initializeContext(this)`
  14. `activityOnCreate(this)`（参数 Object）
- onResume（538309–538313）：`super.onResume` → `activityOnResume()` → `prprActivityOnResume()`
- onPause（538280–538284）：`super.onPause` → `activityOnPause()` → `prprActivityOnPause()`
- onDestroy（538247–538252）：`super.onDestroy` → `releaseContext()` → `activityOnDestroy()` → `prprActivityOnDestroy()`

**我方：** onResume/onPause/onDestroy 顺序与官方一致（`PhiraActivity.java:267–290`）。onCreate 顺序：setContentView → setDataPath/setTempDir/setDpi → initializeContext → **setNingEnv 等 NINGBEAT 附加环境变量** → activityOnCreate(this)。

**线程归属（源码 + smali 双向印证）：** Java 生命周期回调全部在 UI 线程；原生渲染线程是在 `activityOnCreate` 内部由 native `thread::spawn` 拉起的（miniquad `android.rs:426`），Java 侧不另起线程。**官方不是子线程调 `the_main`**，上一轮怀疑的「子线程调起」方向不成立。

**已发现的壳层差异（候选根因，待下一轮在工程里对齐）：**
- (a) 我方 `PhiraActivity.onCreate` 末尾**无条件 `setResult` + `finish()`**（209–214 行）；官方 onCreate **不 finish**，Activity 存活到原生回调 `finish()` / 进程退出。Activity 在 SurfaceView 尚未 attach 前就被 finish，是「全程无 surfaceCreated」的强候选。
- (b) 父类：官方 `Le/k;` → 超类 `androidx/activity/n`（androidx Activity 链）；我方直接继承 `android.app.Activity`。
- (c) 系统栏：官方 setContentView 后立即用 WindowInsetsController 隐藏；我方依赖原生 `setFullScreen` 回调（对局未起来时该回调不会触发）。
- (d) Manifest：官方 `launchMode=singleTask`、`configChanges=0x5a0`、自有主题 `0x7f1002b9`；我方 `configChanges` 偏小、主题 `@android:style/Theme.NoTitleBar.Fullscreen`、无 launchMode。

### 项 4：`surfaceOnTouch` 真实签名与 phase 常量表

| | 结论 | 出处 |
|---|---|---|
| 签名 | 官方 `surfaceOnTouch:(IIFFJ)V` = `(int id, int phase, float x, float y, long time)`，**末参 long 时间戳**。 | smali 555291–555295；onTouch 内以宽寄存器 v4/v5 传 `getEventTime()`（640876–640877） |
| phase 常量 | `0 = Moved`；`1 = Ended（UP / POINTER_UP）`；`2 = Started（DOWN / POINTER_DOWN）`；`3 = Cancelled`；其它值原生 `panic!("Unsupported touch phase")`。 | miniquad fork `android.rs:632–638`（源码）；官方 onTouch smali 640872–640967 分支映射一致 |
| 我方 | `QuadNative.surfaceOnTouch(int id, int phase, float x, float y, long time)` 签名一致；`QuadSurface.onTouch` phase 映射：MOVE→0、UP/POINTER_UP→1、DOWN/POINTER_DOWN→2、CANCEL→3，与官方一致；时间戳传 `event.getEventTime()`。 | 我方源码 `PhiraActivity.java:345–407`、`QuadNative.java:36` |
| 附带 | `preprocessInput:(Landroid/view/MotionEvent;FFZZ)V`（官方 555207–555211）；我方声明一致。官方 onTouch 先取 deviceId/InputDevice.isMouse / isVirtual 两个布尔再调 preprocessInput。 | smali 640878–640896 |

**判定：签名与 phase 表已对齐，无差异根因。**

### 项 5：SurfaceView 配置（zOrder / format / Callback 类型 / 注册顺序）

| | 结论 | 出处 |
|---|---|---|
| 官方 View 类 | `Lx2/f; extends SurfaceView`，实现 `View$OnTouchListener` + `SurfaceHolder$Callback`（**不是 Callback2**，无 `surfaceRedrawNeeded` 覆写）。构造期仅：`getHolder().addCallback(this)`、`setFocusable`、`setFocusableInTouchMode`、`requestFocus`、`setOnTouchListener`。**smali 中无 `setZOrderOnTop`、无 `setFormat(TRANSLUCENT)` 调用**。 | smali 640853–640858（接口列表）、538027–538033（onCreate 注册序列）；三个回调方法 641147–641253 |
| 我方 | `QuadSurface extends SurfaceView`，实现 OnTouchListener、**OnKeyListener**、`SurfaceHolder.Callback`；构造期 addCallback + focus + 两个 listener；同样无 zOrder/format 调用。 | 我方源码 `PhiraActivity.java:313–324` |
| 差异 | 官方**未注册 OnKeyListener**，且官方 dex 的 `QuadNative` 里**没有** `surfaceOnKeyDown/Up/Character` 原生方法（我方包内 libphira.so 符号表则导出了这三个，见 `symbols.txt` 28–30 行）。按键链路属我方附加项，不影响 Surface 回调。 | smali 555159–555295 方法清单；我方 `symbols.txt` |

**判定：Surface 注册方式与官方一致（Callback、无 zOrder/format），未发现 SurfaceView 配置层根因。**

## 2. `the_main()` 报错原文

**未拿到。** 本轮设备离线、未重建带诊断的 .so。已有线索（来自上一轮交接，非本轮新证据）：
- 上一轮 logcat 无 panic / SIGABRT / AndroidRuntime / UnsatisfiedLink / NoClassDefFound；进程存活，Activity 约 33ms 存活，`activityOnCreate` 约 79ms 返回。
- Oboe 输出流打开后约 4–75ms 内 stop/close；全程无 `SAPP surfaceCreated/surfaceChanged/surfaceDestroyed`。
- `files/` 下未生成 `data/` 目录与 `data/logs/`；trace 记录 `no native logs dir`。
- 旧一轮崩溃记录 `tests/phiraerr.txt`：`PANIC: thread=tokio-rt-worker`（20 行），属更早的 SIGABRT 轮次（inputbox 类缺失，已修），**不是当前轮次的 Err**。
- Rust `the_main()` 早期可能返回 Err 的位置（源码读得，未运行验证）：`.phira-ref/phira/src/lib.rs:405` `dir::root()?`（ensure `DATA_PATH/data`）、`:411` `data.init().await?`、`:432` `load_file("phigros.ttf")`、`:435` `load_file("font.ttf")`、`:439` `direct_game_scene(&path).await?`（谱面解压/info/LoadingScene）。

## 3. 结论来源标注（源码 vs smali，不许混淆）

**来自 `.phira-ref` / cargo checkout 源码（第一手）：**
- Rust JNI 函数清单与名称、`the_main()` 流程、`dir::root()/cache()` 逻辑、`direct_game_scene` 分支、pause/resume/destroy 消息语义：`phira/src/lib.rs`。
- 原生 `initializeContext/releaseContext/activityOnCreate` 行为、渲染线程 `thread::spawn`、消息通道、TouchPhase 映射、EGL 等待首个 `SurfaceChanged` 的循环：miniquad fork `src/native/android.rs`（checkout `138679c`）。
- 上游 Java 模板（MainActivity/QuadNative/QuadSurface 原型）：同 checkout `java/MainActivity.java`、`java/QuadNative.java`。

**来自官方 APK smali（dexdump，反推）：**
- 官方 `MainActivity` 父类链、onCreate/onResume/onPause/onDestroy 调用顺序与寄存器传参、`Lx2/f;` 接口列表与回调方法、`QuadNative` 全部 native 方法签名（含 `(IIFFJ)V`、`(Landroid/view/MotionEvent;FFZZ)V`）、`<clinit>` 内容、官方未注册按键 listener。
- 版本/包体：`route2-static.txt`、`ref-manifest.txt`（versionName 0.8.3 / versionCode 40 / minSdk 22 / target 33）。
- `.so` 符号与 SHA256：`symbols.txt`、`so-symbols.txt`（built / in-ext / apk 三处哈希一致：`BBC50E1F…0C7905`）。

**jadx 状态：** 本机无 jadx；Maven Central `repo1.maven.org/maven2/io/github/skylot/jadx-cli/` 实测 HTTP 200，但本轮按暂停指令未下载、未解析依赖树。Java 侧结论全部基于 smali 核对，未声称有 Java 源码。

## 4. 工程改动清单

- 已改文件：**无（0 个）**。
- `PhiraActivity.java` 重写程度：**未开始**，仍为磁盘上现有版本（16708 B，路径 `E:\NINGBeat\android-app\app\src\main\java\com\ningbeat\phira\PhiraActivity.java`）。
- 构建状态：**未执行 gradle**，无 EXIT 码、无 APK 体积记录。上一轮构建产物信息仅见交接报告：`app\build\outputs\apk\debug\NINGBeat-android-debug.apk` 62,916,900 B（2026-12-02 18:21，哈希 `A0ADD6F3…19EC176`），非本轮产物。
- 边界遵守：未动 `NbBridge.java`、`mobile-www`、`public\game`、`server.js`、`.phira-ref`（只读）、`tools\phira-export.js`。

## 5. 下一轮未做完的部分与判断

1. 按官方语义重写 `PhiraActivity`（保留我方 NINGBEAT 附加项：chart_dir/autoplay/lyrics/title extras、lyrics.json 落盘、result 文件回读）：
   - 去掉 onCreate 末尾无条件 `finish()`（对齐官方：Activity 存活到原生退出）。
   - onCreate 序列对齐官方 14 步；补 setContentView 后的系统栏隐藏（WindowInsetsControllerCompat）。
   - 评估父类是否从 `android.app.Activity` 换到 androidx ComponentActivity（需加 `androidx.activity:activity` 依赖；官方 dex 父类链 `e.k → androidx/activity/n`）。
   - Manifest 对齐：`configChanges=0x5a0`、必要时 `launchMode=singleTask`、主题核对。
2. 构建验证（按任务指定，**不用 build.ps1**，直接 gradle）：
   - `$env:JAVA_HOME='E:\java'; $env:ANDROID_HOME='E:\NINGBeat\.android-sdk'`
   - `E:\NINGBeat\.android-sdk\gradle\gradle-8.11\bin\gradle.bat -p E:\NINGBeat\android-app assembleDebug --no-daemon --console=plain`
   - 要求 `BUILD SUCCESSFUL`，回报 APK 体积/字节数、`libphira.so` 是否仍在包内。
3. Err 原文仍需设备/模拟器：上一轮建议的诊断性 .so 补丁（`quad_main` 把 `the_main()` 的 `format!("{err:?}")` 写到 `files/nb-rust-error.txt`）尚未做；`.phira-ref` 只读，副本在 `tests/so-dbg/`（上一轮留档，未编译）。
4. 待核：官方 `e.k`/`androidx/activity/n` 完整父类链与所依赖的 androidx 类；官方自有主题 `0x7f1002b9` 的样式内容（resid 未反解）。
5. 设备仍离线，本轮不做 adb 重试、不装机；另有一路在装模拟器。
