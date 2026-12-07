$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = "E:\NINGBeat\tests\android-app-build.log"
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null

$env:JAVA_HOME = "E:\java"
$env:ANDROID_HOME = "E:\NINGBeat\.android-sdk"
$env:ANDROID_SDK_ROOT = "E:\NINGBeat\.android-sdk"
$gradle = "E:\NINGBeat\.android-sdk\gradle\gradle-8.11\bin\gradle.bat"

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

$adb = "E:\NINGBeat\.android-sdk\platform-tools\adb.exe"
$deviceLine = & $adb devices | Select-String -Pattern "`tdevice$"
if ($deviceLine) {
    Write-Output "device detected, installing..."
    & $adb install -r $final
} else {
    Write-Output "no online device, skipping install"
}
