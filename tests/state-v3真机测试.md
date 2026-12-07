# v3 真机测试状态（2026-12-03 晚 · C 线自研壳）

## 结论
- **测试 1（诊断页 → 测试对局 → 内核对局 → 结果回传 → 二次开打）：PASS（两连局）**
- **测试 2（QQ 音乐写谱链路）：部分 PASS** —— L2B 页面、真实搜索（HTTP 代理 → QQ 接口）真机可用；点「写谱」被登录门拦截（按钮变「去登录」），QQ 未登录故写谱/开打未测，符合已接受口径「卡在登录也算结论」。

## 外部 APK 分析结论（tests\state-外部APK分析.md 详版）
- 包名 com.ningbeat.beat vc1/1.0，另一把 debug 签名（1c9e:a3e0…dbb0 ≠ 我们 D0:C8:FA…）。
- libphira.so 28,432,760 B 与我们构建逐字节同哈希（BBC50E1F…0C7905）——同一内核。
- 其 PhiraActivity 为修复后重写版（14 步顺序 + surfaceSeen 20s 看门狗 + deliverResult/fail/finishHostProcess），**但删除了 setFullScreen/showKeyboard**。
- 真机首测 panic 实锤：`PANIC at prpr-macroquad fork src/native/android.rs:683`（the_main 早期 JNI 调 setFullScreen，GetMethodID null → SIGABRT）。外部包路线否决。

## v3 修复（我们工程 android-app，vc3/1.2）
1. `PhiraActivity.java`：保留 setFullScreen/showKeyboard；删无条件 setResult+finish；加 surfaceSeen 回调 + 20s 看门狗 + 结果轮询 150ms + deliverResult/deliverError/fail + killHostProcessLater（仅杀 `:phira`）。
2. `DiagActivity.java`：新增「测试对局」按钮（REQUEST_TEST_GAME=101），onActivityResult toast 结算 JSON。
3. `AndroidManifest.xml`：PhiraActivity `android:process=":phira"`（独立进程，每局新起——修掉 v2 同进程二次开局必死）。
4. `build.gradle`：vc3/1.2；`copy-assets.ps1` 加 test-chart-src 镜像；`test-chart-src/*` 内置 E2E 谱（E2E Offline HD Lv.9，1312 notes）。

## v3 真机时间线（trace：run-as com.ningbeat.beat files/nb-trace.log）
- 第一局：onCreate → SURFACE surfaceSeen=true → ~193s 对局 → `poll: result file ready (188 B)` → `MARK result delivered bytes=188` → setResult(OK)+finish → 回诊断页 → `ending :phira process pid=17774`。
- 第二局：新 pid 19033 正常渲染 → 打完 → 188 B result → delivered → ending。**二次开打 PASS**。
- 结果 JSON：accuracy 0.0 / autoplay false / completed true / counts[0,0,0,1312]（无操作全 miss 属预期）。

## 产物
- 正式包：`android-app\app\build\outputs\apk\debug\NINGBeat-android-debug-20261203.apk`（71,990,613 B，vc3/1.2）
- SHA-256：`5638C6922AC7B0B306C2AF1C045C5746850E2EC588C6F42549D2E2052B9E9541`
- 截图：tests\shots\v3-game1-start / v3-game2-start / **v3-game2-result（toast「对局结束：{…completed:true…}」）** / v3-now / v3-mineradio / v3-search / v3-search-results / v3-writechart（去登录按钮）.png
- 日志：tests\dev4-logcat.txt（v3 全程）、tests\dev3-diag-export.txt（诊断页导出功能实测 OK，15,388 B）
- 内核 libphira.so 三轮构建 SHA-256 不变：BBC50E1FD29F94DCCD0D0DC8B58F83EDC7D5E97CCD29ECAA5D4940A69E0C7905

## v4（vc4/1.3，20:49 构建）——曲库真链路接入
- 发现：NbBridge.launch(pezUrl, autoplay, lyricsJson, title) 原生链路早已存在（下载 pez → sha256 去重解包到 filesDir/charts/<hash> → EXTRA_CHART_DIR 启动 PhiraActivity → REQUEST_PHIRA 回传 __nbPhiraEnded），只是前端从未调用。
- 改动仅 1 个文件：mobile-www/home.js —— 新增 window.__nbPhiraEnded 结算回调（toast 对局结束/中断 JSON）；onPhiraPick 改为真链路：无 file 的内置曲目提示走测试对局，有 file 的在线谱面调 NbNative.launch(t.file,false,'[]',title)，phiraLaunching 防重入；downloadChart 保留进度条动画示意。
- 坑：用 powershell(5.1) 跑 copy-assets.ps1 会因 UTF-8 无 BOM 中文注释解析报错，必须用 pwsh 7。
- 产物：app-debug.apk 71,991,237 B（20:49:40）；NINGBeat-android-debug-20261203.apk 已覆盖为 v4。
- v4 SHA-256：17CC985C483D61E4AE414C05C853A85AF28078747D8F3045C5EF8DA9BB7CBE17
- 待真机验证：曲库搜 whiplash → 点卡片 → 下载 pez → 直接进对局。注意在线 pez 的谱面 json 为 prpr 原生格式，与内核同源，理论上兼容；若加载失败看 nb-trace.log 的 chart dir entries。

## 遗留
- 诊断页 the_main/SURFACE 区读 DiagLog 内存记录显示「未记录」（实际 trace 在 nb-trace.log），小瑕疵未修。
- `NINGBeat-android-debug.apk`（无日期名）仍是 v2c 旧内容，未覆盖。
- QQ 登录后写谱→pez→开打的完整测试 2 待用户登录后进行（历史 checklist：tests\qq-native-checklist.txt）。
- 良性已知：exec.rs:52 waking-futures panic ×2/局；libphira.so "NOT FOUND" 为 extractNativeLibs=false 显示特性。
