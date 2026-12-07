$ErrorActionPreference = "Stop"
# N.I.N.G. Beat 安卓壳构建脚本。
# 前置条件（见仓库根 docs/BUILD.md）：
#   - JDK 21（JAVA_HOME）
#   - Android SDK（ANDROID_HOME / ANDROID_SDK_ROOT），内含 platform 35、build-tools
#   - gradle 8.11+（GRADLE_BIN 可指定 gradle.bat 全路径，默认取 PATH 中的 gradle）
#   - 内核仓库 ningbeat-prpr（默认放在本仓库同级目录，或 NINGBEAT_KERNEL_DIR 指定）
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $root "build.log"
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $log) | Out-Null

if (-not $env:JAVA_HOME) { throw "请设置 JAVA_HOME（JDK 21）" }
if (-not $env:ANDROID_HOME) { throw "请设置 ANDROID_HOME（Android SDK）" }
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$gradle = $env:GRADLE_BIN
if (-not $gradle) { $gradle = "gradle" }

& (Join-Path $root "copy-libs.ps1") *>> $log
& (Join-Path $root "copy-assets.ps1") *>> $log

# Run Gradle through cmd so stderr is redirected to the log instead of being
# surfaced as PowerShell error records.
$cmd = "`"$gradle`" -p `"$root`" assembleDebug --no-daemon --console=plain >> `"$log`" 2>&1"
cmd /c $cmd
if ($LASTEXITCODE -ne 0) { throw "gradle assembleDebug failed, see $log" }

$apk = Join-Path $root "app\build\outputs\apk\debug\app-debug.apk"
$final = Join-Path $root "app\build\outputs\apk\debug\NINGBeat-android-debug.apk"
Copy-Item -Force $apk $final
Write-Output "APK: $final"

$adb = Join-Path $env:ANDROID_HOME "platform-tools\adb.exe"
if (Test-Path -LiteralPath $adb) {
    $deviceLine = & $adb devices | Select-String -Pattern "`tdevice$"
    if ($deviceLine) {
        Write-Output "device detected, installing..."
        & $adb install -r $final
    } else {
        Write-Output "no online device, skipping install"
    }
}
