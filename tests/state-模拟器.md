# 模拟器搭建交接状态（state-模拟器）

> 记录时间：2026-12-03 16:38（Asia/Shanghai）。本文只记事实，不含方案推演。
> 执行环境：Windows 10 Pro，PowerShell 7，管理员权限；SDK 根目录 `E:\NINGBeat\.android-sdk`。
> 已按要求暂停：未再下载/安装/新建任何东西，未 kill 现存 emulator 进程。

## 1. SDK 组件安装情况

安装命令经 sdkmanager（`--sdk_root=E:\NINGBeat\.android-sdk`）一次性安装，许可证用 `y` 管道喂入。
整批安装耗时 **67.4 秒**，退出码 **0**（日志：`emulator-sdk-install.log`）。

| 包 | 版本 | 状态 | 目录实测大小 |
|---|---|---|---|
| `emulator` | 37.3.10.0 (build 16970787) | 已装完整 | 1077.7 MB（`E:\NINGBeat\.android-sdk\emulator\`） |
| `system-images;android-35;google_apis;x86_64` | 系统镜像 r09（package 版本 9） | 已装完整，`system.img` 3,576,692,736 字节 | 3580.8 MB（`...\system-images\android-35\google_apis\x86_64\`） |
| `extras;google;Android_Emulator_Hypervisor_Driver` | 2.2.0 | 已装完整 | 0.4 MB（`...\extras\google\Android_Emulator_Hypervisor_Driver\`） |
| `platform-tools` | 37.0.3 | 安装前已存在，本次复核未重装 | 17.0 MB（`...\platform-tools\`，`adb.exe` 可用） |

补充：`ndk\android-ndk-r27c` 原本就在，未改动；`platforms;android-35`、`build-tools;34.0.0/35.0.0` 原本就在。
sdkmanager 全程有一条无害告警：`This version only understands SDK XML versions up to 3 but an SDK XML file of version 4 was encountered.`，不影响安装。

## 2. AEHD 驱动状态

- 安装脚本：`E:\NINGBeat\.android-sdk\extras\google\Android_Emulator_Hypervisor_Driver\silent_install.bat`，管理员运行，耗时 1 秒，退出码 0。
- 服务名：**`aehd`**（内核驱动）。

`silent_install.bat` 输出原文（`emulator-aehd-install.log`）：

```
START 2026-12-03T16:32:35.4914504+08:00

SERVICE_NAME: aehd
        TYPE               : 1  KERNEL_DRIVER
        STATE              : 4  RUNNING
                                (STOPPABLE, NOT_PAUSABLE, IGNORES_SHUTDOWN)
        WIN32_EXIT_CODE    : 0  (0x0)
        SERVICE_EXIT_CODE  : 0  (0x0)
        CHECKPOINT         : 0x0
        WAIT_HINT          : 0x0
        PID                : 0
        FLAGS              :
END 2026-12-03T16:32:36.4710198+08:00 ELAPSED_SEC=1 EXIT=0
```

复核 `sc query aehd` 原文（16:38 再次查询，仍在运行）：

```
SERVICE_NAME: aehd
        TYPE               : 1  KERNEL_DRIVER
        STATE              : 4  RUNNING
                                (STOPPABLE, NOT_PAUSABLE, IGNORES_SHUTDOWN)
        WIN32_EXIT_CODE    : 0  (0x0)
        SERVICE_EXIT_CODE  : 0  (0x0)
        CHECKPOINT         : 0x0
        WAIT_HINT          : 0x0
```

WMI 补充：`State=Running`，`Status=OK`，`StartMode=System`，驱动文件 `C:\Windows\system32\DRIVERS\aehd.sys`；`aehd.Sys` 签名状态 **Valid**，签名者 `CN=Google LLC, O=Google LLC, L=Mountain View, S=California, C=US`（DigiCert 签发）。
未改动 Hyper-V / VirtualMachinePlatform / 注册表启动项（三者原本均为 Disabled，按要求未碰）。

## 3. AVD 情况

- **AVD 名字：`ningbeat`**
- 路径：`C:\Users\Administrator\.android\avd\ningbeat.avd\`（清单 `ningbeat.ini` 同目录）
- 目标：Google APIs，Android API 35，Tag/ABI `google_apis/x86_64`，设备 `-d pixel_5`。
- 创建命令：`avdmanager create avd -n ningbeat -k "system-images;android-35;google_apis;x86_64" -d pixel_5 --force`（日志 `emulator-avd-create.log`，末行 `Auto-selecting single ABI x86_64`，退出码 0）。

`config.ini` 已改项（实测值，文件 `C:\Users\Administrator\.android\avd\ningbeat.avd\config.ini`）：

| 键 | 值 |
|---|---|
| `abi.type` | `x86_64` |
| `hw.lcd.width` | `1280` |
| `hw.lcd.height` | `720` |
| `hw.lcd.density` | `320`（配套 720p 调整，原 440） |
| `hw.initialOrientation` | `landscape`（配套横屏调整，原 portrait） |
| `hw.keyboard` | `yes` |
| `hw.gpu.enabled` | `yes` |
| `hw.gpu.mode` | `host` |
| `hw.ramSize` | `4096`（原 1536M） |
| `disk.dataPartition.size` | `8G`（原 800M） |
| `disk.cachePartition.size` | `66MB`（未动） |
| `hw.cpu.ncore` | `4`（未动） |

## 4. 模拟器当前是否在跑

**在跑。** 截止记录时进程存活，`adb devices` 原文：

```
List of devices attached
emulator-5554	device
```

进程（16:38 实测）：

| PID | 进程名 | 启动时间 | 内存(WorkingSet) |
|---|---|---|---|
| 37188 | emulator | 2026/12/3 16:37:15 | ~12 MB（启动器壳） |
| 26068 | qemu-system-x86_64 | 2026/12/3 16:37:15 | ~2.92 GB |

启动命令（第二次实例）：

```
emulator -avd ningbeat -no-snapshot-load -no-boot-anim -gpu host -no-audio
```

启动/计时记录（`emulator-boot2-timing.txt`）：

- T0 `2026-12-03T16:37:15.2149382+08:00`，PID 37188
- `BOOT_COMPLETED=True`，T1 `2026-12-03T16:38:03.7486599+08:00`
- **冷启动耗时 48.5 秒**

### 实测诊断（从运行中实例 adb 采集）

| 项目 | 实测值 |
|---|---|
| `ro.product.cpu.abi` | `x86_64`（符合要求） |
| `ro.product.cpu.abilist` | `x86_64,arm64-v8a`（含 arm64 翻译层） |
| `ro.product.model` | `sdk_gphone64_x86_64` |
| `ro.build.version.release` | `15`（API 35） |
| `ro.opengles.version` | `196609`（OpenGL ES 3.1） |
| `wm size` | `Physical size: 1280x720` |
| `wm density` | `Physical density: 320` |
| GLES renderer（`dumpsys SurfaceFlinger` 的 RE GLES 段） | `GLES: Google (NVIDIA Corporation), Android Emulator OpenGL ES Translator (NVIDIA GeForce RTX 4060 Ti/PCIe/SSE2), OpenGL ES 3.1 (4.5.0 NVIDIA 621.01)` |

- **渲染结论：走宿主机独显硬件渲染，不是软件渲染。** 宿主机 GPU 识别为 `NVIDIA GeForce RTX 4060 Ti`，Vulkan 1.4.357 / 驱动 621.1；guest GL 经 Android Emulator OpenGL ES Translator 转发到该独显。
- `dumpsys meminfo` 头部：`Applications Memory Usage (in Kilobytes): Uptime: 59095 Realtime: 59095 / Total RSS by process:`（完整首 5 行未落盘到单独文件，需要可重采）。

### 启动日志中的告警/错误原文

**没有 WHPX / HAXM / virtualization / hypervisor 拒绝类错误。** 关键正面行：

```
INFO  |   Checking: hasCompatibleHypervisor
INFO  |      Ok: Hypervisor compatibility to run avd: `ningbeat` are met
INFO  |   Checking: hasSufficientHwGpu
INFO  |      Ok: Hardware GPU requirements to run avd: `ningbeat` are passed
AEHD is operational
```

其余仅为无害告警：

```
WARNING | Failed to process .ini file C:\Users\Administrator\.android\avd\..\avd\ningbeat.avd\quickbootChoice.ini for reading.
INFO    | Critical: Failed to load opengl32sw (找不到指定的模块。) (:0, )
INFO    | Warning: Software OpenGL failed. Falling back to system OpenGL. (:0, )
INFO    | Critical: UpdateLayeredWindowIndirect failed for ptDst=(270, 131), size=(300x21), dirty=(300x98 0, 0) (连到系统上的设备没有发挥作用。) (:0, )
```

说明：`opengl32sw`（软件 GL 库）加载失败后回退系统 OpenGL，属预期回退；`UpdateLayeredWindowIndirect` 是窗口合成(DWM)层告警，未导致退出。

### 第一次启动的遗留情况（供接手者判断）

- 第一次实例（启动器 PID 27132，qemu 子进程 36988）：冷启动日志报 `Boot completed in 70748 ms`，`sys.boot_completed=1` 后进程**自行消失**；崩溃转储目录无 dump、无 reports，双日志无 shutdown/signal/abort 记录。初步判断是短命令结束时子进程被回收，而非模拟器自身崩溃（未下结论）。
- 第二次实例改为后台常驻包装进程持有 emulator，目前已跨多次命令调用保持存活。**注意：若持有它的后台包装任务结束/被回收，emulator 可能再次退出。** 接手者若发现设备离线，先查 `Get-Process emulator*,qemu*` 与 `adb devices`，再决定是否重启 AVD。

## 5. 尚未完成的步骤（被暂停打断）

- 关动画 + 系统不卡死冒烟测试**未做**：即 `settings put global window_animation_scale 0`（含 transition/duration 两项）、`am start -a android.intent.action.VIEW -d https://example.com` 或 `input keyevent KEYCODE_HOME` 这一步还没执行。
- APK 安装与包内验证**未做**（等接手者往里装）。
- `dumpsys meminfo` 完整头部、首次启动期的详细内存曲线未单独落盘。

## 6. 本轮写过/改过的目录与文件

**允许范围内新增/修改：**

- `E:\NINGBeat\.android-sdk\emulator\`（新，emulator 37.3.10）
- `E:\NINGBeat\.android-sdk\system-images\android-35\google_apis\x86_64\`（新，API 35 x86_64 镜像）
- `E:\NINGBeat\.android-sdk\extras\google\Android_Emulator_Hypervisor_Driver\`（新，AEHD 2.2.0）
- `C:\Users\Administrator\.android\avd\ningbeat.avd\` 与 `C:\Users\Administrator\.android\avd\ningbeat.ini`（新；`config.ini` 按第 3 节改）
- `E:\NINGBeat\tests\` 下本轮产物：
  - `emulator-sdk-install.log`、`emulator-sdk-installed-before.txt`
  - `emulator-aehd-install.log`
  - `emulator-avd-create.log`
  - `emulator-boot-timing.txt`、`emulator-boot-stdout.log`、`emulator-boot-stderr.log`（第一次实例）
  - `emulator-boot2-timing.txt`、`emulator-boot2-stdout.txt`、`emulator-boot2-stderr.txt`（第二次实例，当前在跑）
  - `emulator-diagnostics.txt`（第一次离线时的空壳记录，有效诊断数据以本文件第 4 节为准）
  - `state-模拟器.md`（本文件）

**明确未触碰（别人在改/边界外）：**

- `E:\NINGBeat\android-app`、`mobile-www`、`public\game`、`server.js`、`.phira-ref` 均未改动。
- 未卸载/停用任何已有软件；未改 Hyper-V、组策略、注册表启动项；未动 NDK、platforms、build-tools。
