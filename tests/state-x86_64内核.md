# x86_64 Android 交叉编译 — 交接状态（截至 2026-12-03 16:3x）

## 结论先行
- **x86_64 的 `libphira.so` 未产出。** 编译命令**尚未开始执行**，源码也**没有复制**到构建目录。
- 卡在两道硬阻塞：
  1. `prpr-avc` 的 ffmpeg 预编译包上游 release **没有** `x86_64-linux-android` 这个 target（直接 404）。
  2. 给 nightly 工具链补 `x86_64-linux-android` 的 rust-std 时，清华镜像 **404**，已自动回滚，target 未装上。
- 未改动只读源码树 `E:\NINGBeat\.phira-ref\phira-main` 内任何文件。

## 1. 工具链：找到现成的（未重装 rustup）
路径：`C:\Users\Administrator\.cargo`、`C:\Users\Administrator\.rustup`（机器昨天编过 arm64，产物还在）。

`rustup --version` 原文：
```
rustup 1.29.3 (edbc831ce 2026-11-02)
info: the currently active `rustc` version is `rustc 1.100.1 (20ddd0171 2026-11-25)`
```

`rustup toolchain list` 原文：
```
stable-x86_64-pc-windows-gnu (active, default)
nightly-2026-01-01-x86_64-pc-windows-gnu
```

各工具链版本（`rustup run <tc> cargo/rustc --version`）：
| 工具链 | cargo | rustc |
|---|---|---|
| stable-x86_64-pc-windows-gnu | cargo 1.100.1 (3acc79c0c 2026-11-05) | rustc 1.100.1 (20ddd0171 2026-11-25) |
| nightly-2026-01-01-x86_64-pc-windows-gnu | cargo 1.94.0-nightly (b54051b15 2025-12-30) | rustc 1.94.0-nightly (8d670b93d 2025-12-31)，LLVM 21.1.8 |

已安装 target（`rustup target list --installed`）：
- stable：`x86_64-pc-windows-gnu`
- nightly：`aarch64-linux-android`、`x86_64-pc-windows-gnu`
- **两个工具链都没有 `x86_64-linux-android`。**

仓库 `rust-toolchain.toml` 固定：
```toml
[toolchain]
channel = "nightly-2026-01-01"
components = ["clippy", "rustfmt", "rust-analyzer"]
profile = "minimal"
```
即真正编译时走 nightly，不走 stable。

`cargo-ndk`：二进制已存在，未新装。
- `C:\Users\Administrator\.cargo\bin\cargo-ndk.exe`，4,739,821 B，时间 2026/12/2 14:47:03；同目录另有 `cargo-ndk-env.exe` / `cargo-ndk-runner.exe` / `cargo-ndk-test.exe`。
- 版本号**未查询**（该二进制直接执行只会提示 "This binary may only be called via `cargo ndk`"）。接手后用 `cargo ndk --version` 确认。

## 2. 我这轮装了 / 改了什么
### 2.1 新建文件 `C:\Users\Administrator\.cargo\config.toml`（cargo 全局配置）
内容（crates 走清华 sparse 镜像）：
```toml
[source.crates-io]
replace-with = 'tuna'

[source.tuna]
registry = "sparse+https://mirrors.tuna.tsinghua.edu.cn/crates.io-index/"

[net]
git-fetch-with-cli = false
```
> 备注：本机 `~/.cargo/git/checkouts` 已缓存 5 个 git 依赖（phira-mp、prpr-macroquad、prpr-miniquad、sasa、ohos-native-bindings），registry src/index/cache 也有昨天 arm64 构建的缓存。

### 2.2 新建日志 `E:\NINGBeat\tests\probe-rust-target-add.txt`
### 2.3 未创建 `E:\NINGBeat\build-x86_64\`（已确认不存在）；未 robocopy 源码；未跑 `cargo build`。

### 2.4 失败的安装动作：给 nightly 补 x86_64-linux-android 标准库
命令（PowerShell，已设 `RUSTUP_DIST_SERVER` / `RUSTUP_UPDATE_ROOT` 指向清华 rustup 镜像）：
```
rustup target add x86_64-linux-android --toolchain nightly-2026-01-01-x86_64-pc-windows-gnu
```
报错原文（逐字，未转述）：
```
info: downloading component rust-std
info: rolling back changes
error: component download failed for rust-std-x86_64-linux-android: could not download file from 'https://mirrors.tuna.tsinghua.edu.cn/rustup/dist/2026-01-01/rust-std-nightly-x86_64-linux-android.tar.xz' to 'C:\Users\Administrator\.rustup\downloads\7d71d93681c18bd5695a870a458d5bbfcd197541d54db50cf14b0381d110e4c0.partial': http request returned an unsuccessful status code: 404
```
- 镜像上没有 nightly 2026-01-01 日期的 `rust-std-x86_64-linux-android.tar.xz`；rustup 已回滚，`downloads` 目录无残留 partial。
- 未再去官方 `static.rust-lang.org` 探这个包是否存在（按停手要求未发起新下载/新安装）。

## 3. 阻塞点 A（硬阻塞）：prpr-avc 缺 x86_64 Android 的 ffmpeg 静态库
### 3.1 依赖链
- `phira` 默认 feature：`default = ["video"]`，`video = ["prpr/video"]`。
- `prpr/Cargo.toml`：`video = ["dep:prpr-avc"]`；`prpr-avc` 是 optional 依赖。
- 即默认编译会拉进 `prpr-avc`。

### 3.2 build.rs 行为（`prpr-avc/build.rs`，只读未改）
- 读 `prpr-avc/ffmpeg-version`，当前内容：`20260730_v0`。
- 先查本地 `static-lib/<target>/`：`.version` 与 5 个 `.a`（`libavcodec.a`、`libavformat.a`、`libavutil.a`、`libswresample.a`、`libswscale.a`）齐全则直接用。
- 不齐全则下载：`https://github.com/TeamFlos/prpr-avc-ffmpeg/releases/download/<version>/<target>.tar.gz`，解包校验 5 个 `.a`，写 `.version`；任一步失败 `panic!("[prpr-avc] {err}")`。
- 可用环境变量 `PRPR_AVC_LIBS` 覆盖本地库目录（build.rs 已支持，不算改代码）。

### 3.3 本地现状
`prpr-avc/static-lib/` 下只有：
```
aarch64-linux-android/  (.version, libavcodec.a, libavformat.a, libavutil.a, libswresample.a, libswscale.a)
```
**没有** `x86_64-linux-android/`，也没有 `armv7-linux-androideabi/` 目录。

### 3.4 上游 release 实际资产（api.github.com 取 `releases/tags/20260730_v0`，2026-12-03 探）
```
aarch64-apple-darwin.tar.gz
aarch64-apple-ios-sim.tar.gz
aarch64-apple-ios.tar.gz
aarch64-linux-android.tar.gz
aarch64-pc-windows-gnullvm.tar.gz
aarch64-pc-windows-msvc.tar.gz
aarch64-unknown-linux-ohos.tar.gz
armv7-linux-androideabi.tar.gz
x86_64-pc-windows-gnu.tar.gz
x86_64-pc-windows-msvc.tar.gz
x86_64-unknown-linux-gnu.tar.gz
x86_64-unknown-linux-musl.tar.gz
```
Android 仅 `aarch64-linux-android` 与 `armv7-linux-androideabi`，**无 `x86_64-linux-android.tar.gz`**。

直接探测缺失资产（HEAD）：
```
https://github.com/TeamFlos/prpr-avc-ffmpeg/releases/download/20260730_v0/x86_64-linux-android.tar.gz
→ HTTP 404 NotFound
```
> 网络备注：任务书说 github.com 不通，但本轮探测 `github.com` 与 `api.github.com` 均 200 可达；该 404 是资产不存在，不是网络被墙。若后续真跑到 build.rs，报错会是 ureq 下载失败 → `[prpr-avc] failed to download https://github.com/.../x86_64-linux-android.tar.gz: ...`，再 panic。

## 4. 现有 arm64 产物（未动，仅供对照）
- `E:\NINGBeat\.phira-ref\phira-main\target\aarch64-linux-android\release\libphira.so`
- 大小：28,432,760 B；时间 2026/12/2 15:50:23；同目录另有 `libphira.rlib`（40,349,910 B）、`libphira.d`。
- 该 `.so` 是 aarch64，x86_64 模拟器加载不了；本轮**没有**对它做 readelf/hash。

## 5. 环境事实
- NDK：`E:\NINGBeat\.android-sdk\ndk\android-ndk-r27c`，`source.properties` = `Pkg.Revision = 27.2.12479018`（r27c）。
- llvm-readelf：`E:\NINGBeat\.android-sdk\ndk\android-ndk-r27c\toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-readelf.exe`（已确认存在，未运行）。
- 宿主无 MSVC（无 `link.exe` / Visual Studio），宿主工具链只能是 `x86_64-pc-windows-gnu`，现状已是 gnu。
- 计划编译命令（尚未执行）：
  ```powershell
  $env:ANDROID_NDK_HOME='E:\NINGBeat\.android-sdk\ndk\android-ndk-r27c'
  $env:ANDROID_NDK_ROOT=$env:ANDROID_NDK_HOME
  $env:ANDROID_HOME='E:\NINGBeat\.android-sdk'
  Set-Location E:\NINGBeat\build-x86_64\phira-main
  cargo ndk -t x86_64 -p 35 build -p phira --release
  ```

## 6. 备选方向（供接手人决策，均未实施）
1. **放弃 x86_64 镜像，用 arm64 系统镜像跑 TCG 翻译**：现有 arm64 `.so` 直接装到 arm64 AVD/镜像里，靠 qemu 翻译运行；省去交叉编译，但性能打折。
2. **自行编译 ffmpeg x86_64-linux-android 静态库**：产出 5 个 `.a` + 匹配的 `.version`，放到 `prpr-avc/static-lib/x86_64-linux-android/`（或用 `PRPR_AVC_LIBS` 指向外置目录）；同时需先解决第 2.4 节的 rust-std target 来源问题。这是唯一能在 x86_64 模拟器上保留视频功能的路子。
3. **关掉 video feature 绕过 prpr-avc**：用 `cargo build -p phira --no-default-features`（或按需补 `chat` 等），不链接 ffmpeg；代价是视频/背景谱面相关功能缺失，且 Android 下能否完整链接未验证。注意这属于改编译 feature，不是改 build.rs。
4. （兜底）不折腾模拟器，直接在 arm64 真机上测。

## 7. 未完成 / 待办
- [ ] 确认 `x86_64-linux-android` 的 nightly rust-std 是否能从官方源拿到，或换一个该 target 仍在分发的 Rust 版本。
- [ ] 确认已装 `cargo-ndk` 版本与 NDK r27 兼容性（`cargo ndk --version`）。
- [ ] 若走方案 2/3，再按任务书把源码 robocopy 到 `E:\NINGBeat\build-x86_64\phira-main`（排除 `target`）后编译；产物需给绝对路径、字节数、SHA256，并用 llvm-readelf 确认 Machine = x86_64。
