# ningbeat-prpr

N.I.N.G. Beat 的打歌内核仓库 —— 基于 [Phira](https://github.com/TeamFlos/phira)（prpr 引擎）的修改版，
以 GPL-3.0 开源。壳应用仓库见 `ningbeat`（本仓库为其通过 `jniLibs/libphira.so` 引用的内核源码对应物）。

## 相对上游的主要修改

- 谱面/音频资源路径适配自研壳（`PhiraActivity` 直开本地谱面目录、`EXTRA_AUTOPLAY` 自动演示）
- 对局结束写出成绩 JSON（accuracy / counts / completed / autoplay）供壳回传结算
- 日志轮转与看门狗兼容（按 mtime 取最新日志文件）
- 在线曲库镜像源适配
- 触摸/渲染相关的稳定性修复

## 目录

- `prpr*/` —— prpr 引擎及其扩展（判定、资源、音视频、本地化）
- `phira/` —— Phira 主程序
- `phira-monitor/` —— 调试监视器
- `assets/` —— 内置资源（默认皮肤、字体、测试谱）
- `assets-overlay/` —— 构建产物资源快照（壳构建时叠加在 assets 之上）

## 构建

见上游 README（`README.md` / `README-zh_CN.md`）。安卓目标使用
`cargo ndk -t arm64-v8a build --release -p phira`（工具链由 `rust-toolchain.toml` 固定），
产物 `libphira.so` 放入壳仓库 `android-app/app/src/main/jniLibs/arm64-v8a/`
（或构建壳时设 `NINGBEAT_KERNEL_LIBS` 指向输出目录）。

壳构建所需的 `assets/` 与 `assets-overlay/` 会由壳的 `copy-assets.ps1` 自动同步。

## 许可证

GPL-3.0（见 LICENSE）。基于 TeamFlos/phira 修改，感谢原作者 Mivik 及所有贡献者。
