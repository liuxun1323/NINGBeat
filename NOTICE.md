# N.I.N.G. Beat — 第三方组件与素材说明（NOTICE）

本仓库以 GPL-3.0 发布。除 N.I.N.G. Beat 原创代码外，包含以下第三方内容：

| 组件 | 来源 | 许可 |
|---|---|---|
| prpr 引擎 / Phira 内核（`libphira.so` 对应源码） | [TeamFlos/phira](https://github.com/TeamFlos/phira) | GPL-3.0 |
| inputbox-android（`app/libs/inputbox-0.1.4.aar`） | Phira 项目组件 | GPL-3.0 |
| AndroidX（webkit / core / startup / stdlib） | Google | Apache-2.0 |
| 内置测试谱、默认字体与音效（经内核仓库 assets 分发） | Phira 项目 | GPL-3.0 |

## 说明

- 打歌内核源码在配套仓库 `ningbeat-prpr`，与 `jniLibs/libphira.so` 构建产物对应，同样以 GPL-3.0 提供。
- 本仓库不包含任何第三方音乐平台的接入代码（搜索/直链/登录均已移除，见 `mobile-www/js/music-source.js`）。
- 应用图标与名称 N.I.N.G. Beat 为本项目原创。
