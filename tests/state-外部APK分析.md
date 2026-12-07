# 外部 APK 分析（2026-12-03 18:3x，UTC+8）

来源文件：`E:\NINGBeat\测试\NINGBeat-android-debug.apk.1.apk.1_tmp.apk.1_tmp`（62,213,891 B，即用户说 59.3MB 的包）
分析副本：`E:\NINGBeat\tests\ext-apk\ext.apk`（ASCII 路径，aapt 不认中文路径，原路径 dump 报 Illegal byte sequence）

## 1. 身份
- 包名 `com.ningbeat.beat`，versionCode=1 versionName=1.0，targetSdk 35 / minSdk 26，label "NING Beat"
- 权限：INTERNET / ACCESS_NETWORK_STATE / ACCESS_WIFI_STATE + 自定义 DYNAMIC_RECEIVER 权限
- 组件：MainActivity(LAUNCHER) / QqLoginActivity / **DiagActivity** / **com.ningbeat.phira.PhiraActivity** / FileProvider —— 与我们 android-app 同构，且带诊断页
- classes.dex(5,082,688) + classes2/3/4/5；PhiraActivity 在 classes5.dex，DiagActivity/MainActivity/NbBridge 在 classes3.dex
- 诊断页含「测试对局」「对局结束」「导出」字符串（classes3.dex 实测 True）

## 2. 内核与资源
- `lib/arm64-v8a/libphira.so` **28,432,760 B，SHA-256 = BBC50E1F…0C7905 —— 与我们 16:22 构建逐字节相同**（同一个内核）
- `libc++_shared.so` 1,794,776 B，SHA-256 = 46B51D66…E7AE2，同
- assets/www：8 文件，**含 js/particles.js(9,226 B)**；home.js **37,627 B**（我们本地 35,924）、home.css 15,791（我们 15,519）、index.html 6,749（我们 6,718）→ 粒子轮之后的更新版前端
- 其余 assets 为 Phira 原资源（font.ttf 等）

## 3. PhiraActivity —— 已是修复后的重写版（我们本地源码不是）
对 classes5.dex 反汇编（ext-dexdump-c5.txt L796 起）核对：
- 新字段/常量：`surfaceSeen`、`resultDelivered`、`resultPath`、`SURFACE_TIMEOUT_MS=20000`、`RESULT_GRACE_MS=5000`
- 新方法：`startWatchdog`、`finishHostProcess`（含 `isIsolatedProcess` 判断，:phira 进程才自杀）、`applyImmersive`（WindowInsetsController 30+ 分支，与官方 14 步一致）、`deliverResult`、`fail`
- **onCreate 顺序（反汇编逐条）**：super.onCreate → DiagLog.init → requestWindowFeature → addFlags(128) → 读 chart_dir/autoplay/lyrics → **若 chart_dir 为 null 或非目录 → fail 分支**；有效则：new QuadSurface → setContentView → applyImmersive → QuadNative.setHost → setDataPath(filesDir) → setTempDir(cacheDir) → setDpi(min(xdpi,ydpi)) → initializeContext(带 contextAttached 守卫) → setEnv(NINGBEAT_CHART/AUTOPLAY/LYRICS/RESULT/SKIN) → 写 lyrics.json → 删除陈旧 ningbeat-result.json → mark("the_main enter") → activityOnCreate 计时 → **startWatchdog() → return**
- **onCreate 末尾没有无条件 setResult+finish()**（我们本地 213–214 行的问题在外部包已修）；finish 仅出现在失败路径
- 结论：**外部包 = B1 重写版 + 诊断页 + 粒子前端，正是「点开打」卡点已修的候选包**

## 4. 签名与装机决策
- 外部包证书：CN=Android Debug，SHA-256 `1c9e:a3e0…dbb0`
- 我们 keystore（android\ningbeat-debug.keystore）：SHA-256 `D0:C8:FA…D1:62` —— **不同签名**
- 手机上已装 com.ningbeat.beat：2026-12-02 15:30 首装 / 18:23 更新（我们的测试包，DEBUGGABLE）
- 决策：同包名不同签名无法 `install -r`，须先卸载我们自己的测试包再装外部包；不动 org.flos.phira、不清数据、不动其它应用
