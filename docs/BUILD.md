# 构建说明

## 依赖

| 组件 | 版本 | 说明 |
|---|---|---|
| JDK | 21 | `JAVA_HOME` 指向其根目录 |
| Android SDK | platform 35 | `ANDROID_HOME` 指向 SDK 根目录；需要 platform-tools |
| Gradle | 8.11+ | `GRADLE_BIN` 可指定 `gradle.bat` 全路径，默认取 PATH |
| PowerShell | 7+ | 构建脚本为 pwsh |
| 内核仓库 | ningbeat-prpr | 提供内核 assets 与（可选）重新编译的 .so |

## 目录约定

```
parent/
├── ningbeat/          # 本仓库
└── ningbeat-prpr/     # 内核仓库（同级放置；或用 NINGBEAT_KERNEL_DIR 指定）
```

## 步骤

```powershell
$env:JAVA_HOME = "C:\Program Files\Java\jdk-21"
$env:ANDROID_HOME = "C:\Android\Sdk"
# 可选：指定内核仓库位置（默认取本仓库同级 ningbeat-prpr）
# $env:NINGBEAT_KERNEL_DIR = "D:\code\ningbeat-prpr"
pwsh -NoProfile -File android-app\build.ps1
```

产物：`android-app/app/build/outputs/apk/debug/NINGBeat-android-debug.apk`（连机时自动安装）。

构建流程：`copy-libs.ps1`（校验/更新 jniLibs 中的 `libphira.so`）→
`copy-assets.ps1`（内核 assets + assets-overlay 快照 + `mobile-www/` 合成 app assets）→
`gradle assembleDebug`。

## 重新编译内核（可选）

`jniLibs` 中已附带 arm64-v8a 预编译 `libphira.so`（27MB）。若修改了内核：

```powershell
# 在 ningbeat-prpr 仓库内，使用 cargo-ndk 交叉编译（ nightly 工具链，rust-toolchain.toml 已固定）
cargo ndk -t arm64-v8a -o <输出目录> build --release -p phira
# 然后构建壳时：
$env:NINGBEAT_KERNEL_LIBS = "<输出目录>"
```

内核 assets 如有变更，`copy-assets.ps1` 会自动从内核仓库同步。

## 常见问题

- **`kernel assets not found`**：未 clone 内核仓库或位置不对，设置 `NINGBEAT_KERNEL_DIR`。
- **`libs 缺少 libphira.so`**：`jniLibs` 不完整，重新 clone 或设置 `NINGBEAT_KERNEL_LIBS`。
- **Gradle 找不到 SDK**：确认 `ANDROID_HOME`，或在 `android-app/local.properties` 写 `sdk.dir=`（该文件不入库）。
