# 构建说明

## 依赖

| 组件 | 版本 | 说明 |
|---|---|---|
| JDK | 21 | `JAVA_HOME` 指向其根目录 |
| Android SDK | platform 35 | `ANDROID_HOME` 指向 SDK 根目录；需要 platform-tools |
| Gradle | 8.11+ | `GRADLE_BIN` 可指定 `gradle.bat` 全路径，默认取 PATH |
| PowerShell | 7+ | 构建脚本为 pwsh |

内核源码已包含在本仓库 `kernel/` 目录，`jniLibs` 已附带预编译 `libphira.so`，无需额外 clone。

## 步骤

```powershell
$env:JAVA_HOME = "C:\Program Files\Java\jdk-21"
$env:ANDROID_HOME = "C:\Android\Sdk"
pwsh -NoProfile -File android-app\build.ps1
```

产物：`android-app/app/build/outputs/apk/debug/NINGBeat-android-debug.apk`（连机时自动安装）。

构建流程：`copy-libs.ps1`（校验/更新 jniLibs 中的 `libphira.so`）→
`copy-assets.ps1`（`kernel/assets` + `kernel/assets-overlay` + `mobile-www/` 合成 app assets）→
`gradle assembleDebug`。

## 重新编译内核（可选）

`jniLibs` 中已附带 arm64-v8a 预编译 `libphira.so`（27MB）。若修改了 `kernel/`：

```powershell
# 在 kernel/ 内使用 cargo-ndk 交叉编译（工具链由 rust-toolchain.toml 固定）
cargo ndk -t arm64-v8a -o <输出目录> build --release -p phira
# 然后构建壳时：
$env:NINGBEAT_KERNEL_LIBS = "<输出目录>"
```

内核 assets 如有变更，`copy-assets.ps1` 会自动从 `kernel/assets` 与 `kernel/assets-overlay` 同步。

## 常见问题

- **`kernel assets not found`**：`kernel/` 目录缺失（不完整 clone）。
- **`libs 缺少 libphira.so`**：`jniLibs` 不完整，重新 clone 或设置 `NINGBEAT_KERNEL_LIBS`。
- **Gradle 找不到 SDK**：确认 `ANDROID_HOME`，或在 `android-app/local.properties` 写
  `sdk.dir=E\:\\path\\to\\sdk`（注意 Properties 格式需用 `\\` 转义；该文件不入库）。
