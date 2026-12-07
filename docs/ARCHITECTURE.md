# 架构说明

## 总览

```
┌────────────────────────────────────────────────────────┐
│ MainActivity（WebView 宿主，全屏沉浸）                  │
│  └─ WebView（appassets.androidplatform.net 同源加载）   │
│      └─ mobile-www/ 前端 SPA                            │
│          ├─ 首页入口 / AI 写谱(mineradio) / 在线曲库     │
│          └─ NbNative.* JS 桥（@JavascriptInterface）    │
│              └─ NbBridge.java                          │
│                  ├─ 本地曲库/谱面缓存（files/charts）    │
│                  ├─ 音频分析任务（ analysis-worker ）    │
│                  ├─ .pez 打包/下载（httpPool 串行）      │
│                  └─ PhiraActivity（内嵌内核对局）        │
│                      └─ libphira.so（prpr 引擎）        │
└────────────────────────────────────────────────────────┘
```

## 关键机制

### 开局链路与防连点（V35–V39）

两条开局路径共享同一把原生在飞锁 `pezLaunchInFlight`：

1. **AI 写谱**：`launchPhiraPez(reqJson)` → 内容 hash 去重缓存目录 → 流式下载音频 → 打包 → `startActivityForResult(REQUEST_PHIRA)`
2. **在线/缓谱曲库**：`launch(pezUrl,...)`（URL 哈希缓存 + 半成品目录重建）与 `launchChart(key,...)`（本地直开）

- JS 层 `tryLaunchLock()` 20s 软锁：即时 toast 反馈
- 原生层在飞锁：重复调用拒绝（`__nbPhiraEnded({error:"上一局还在准备…"})`）
- `launchEpoch`：抢锁与对局结束都 +1，点击时排队的延迟回调纪元不符即作废
- `#ov-loading` 全屏加载遮罩：点击即弹、挡输入；对局窗口拉起时由原生回调 `__nbGameStarted` 收起；失败/退局由 `__nbPhiraEnded` 收起

### 对局生命周期

- 对局结束：`MainActivity.onActivityResult(REQUEST_PHIRA)` → `onPhiraResult()` 释放在飞锁 → 内核成绩 JSON 回传 `__nbPhiraEnded({result})` → 结算界面（Z/S/A/B/C 评级）
- 看门狗（PhiraActivity）：内核日志停更 45s 且 `/proc/self/stat` CPU 冻结才判死，防止异步落盘日志线程死亡误杀正常对局

### 触摸

`QuadSurface.onTouch`：系统 `ACTION_CANCEL`（掌缘误判/手势冲突）不立即上报，
进 400ms 宽限期；期间 MOVE 视为手指仍在，宽限满才补发抬起。

### AI 写谱管线（前端 Web Worker）

本地音频 → `analysis-core.js`：HPSS 中值滤波做鼓/人声分离 → 分段 BPM 检测与
拍格修正 → 人声 2 轨 + 伴奏 2 轨按角色出音符（一音节一块；伴奏仅重音出块，
延音出长条）→ `pez-build.js` 打包 info.yml + chart.json → 调拍面板（BPM 微调/试听/对拍率）。

### 音源抽象

前端所有音源调用收敛在 `window.QQApi`（历史命名）：
`search / songUrl / lyric / isLoggedIn / getProfile / setHttp / setCookie / setUin / clearCookie`。
开源版 `mobile-www/js/music-source.js` 提供占位实现；原生侧登录桥（`qqLogin/qqLogout`）
返回明确的"未内置音源"错误。接入方法见 README「音源接入」。
