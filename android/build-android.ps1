# NING Beat · Phira 内核安卓构建脚本（arm64-v8a）
# 流程：cargo ndk 编译 libphira.so → 替换进官方 v0.8.3 APK 外壳 → zipalign → debug 签名 → (可选) adb 安装
# 用法：pwsh -File E:\NINGBeat\android\build-android.ps1 [-Install]
param([switch]$Install)

$ErrorActionPreference = 'Stop'
$root      = 'E:\NINGBeat'
$sdk       = "$root\.android-sdk"
$ndk       = "$sdk\ndk\android-ndk-r27c"
$buildTools= "$sdk\build-tools\35.0.0"
$repo      = "$root\.phira-ref\phira-main"
$work      = "$root\android"
$ext       = "$work\apk-base\ext"
$log       = "$root\tests\android-build.log"
$keystore  = "$work\ningbeat-debug.keystore"
$aligned   = "$work\Phira-ningbeat-arm64-aligned.apk"
$final     = "$work\NINGBeat-Phira-android-arm64-debug.apk"

$env:JAVA_HOME = 'E:\java'
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:ANDROID_NDK_HOME = $ndk
$env:ANDROID_NDK_ROOT = $ndk
# host 侧 (x86_64-pc-windows-gnu) 编译 proc-macro / build-script 时需要 MinGW 的 gcc/dlltool（raw-dylib 导入库生成）
$mingw     = "$root\.toolchain\mingw64\bin"
$env:PATH = "$mingw;$env:USERPROFILE\.cargo\bin;$sdk\platform-tools;$buildTools;E:\java\bin;$env:PATH"
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = "$mingw\gcc.exe"

Start-Transcript -Path $log -Force | Out-Null
try {
    Set-Location $repo
    Write-Output "== toolchains"; rustup target list --installed --toolchain nightly-2026-01-01
    Write-Output "== cargo ndk build"
    cargo ndk -t arm64-v8a --platform 35 build -p phira --release 2>&1 | Tee-Object -FilePath "$root\tests\android-cargo.txt"

    $so = "$repo\target\aarch64-linux-android\release\libphira.so"
    if (-not (Test-Path $so)) { throw "libphira.so not produced" }
    Write-Output "== libphira.so $((Get-Item $so).Length) bytes"

    Write-Output "== exported JNI symbols"
    $nm = "$ndk\toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-nm.exe"
    & $nm -D --defined-only $so | Where-Object { $_ -match 'Java_|quad_main' } | ForEach-Object { Write-Output $_ }

    Copy-Item -Force $so "$ext\lib\arm64-v8a\libphira.so"

    # 直接从官方原包逐条复制（条目名与压缩方式原样保留），只替换 libphira.so 并剔除 v1 签名文件。
    # 不走解包目录：解包工具会改写 res/ 下的资源文件名，导致 resources.arsc 引用的 res/hq.xml 等找不到而崩溃。
    $origApk = "$work\apk-base\Phira-android-arm64-v8a-v0.8.3.apk"
    if (-not (Test-Path $origApk)) { throw "original apk missing: $origApk" }
    Write-Output "== zip (from original apk, replace libphira.so)"
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $unsigned = "$work\Phira-ningbeat-arm64-unsigned.apk"
    if (Test-Path $unsigned) { Remove-Item -Force $unsigned }
    $zipO = [System.IO.Compression.ZipFile]::OpenRead($origApk)
    $zip  = [System.IO.Compression.ZipFile]::Open($unsigned, 'Create')
    $copied = 0; $skipped = @()
    foreach ($e in $zipO.Entries) {
        $name = $e.FullName
        if ($name -eq 'lib/arm64-v8a/libphira.so') { $skipped += $name; continue }
        if ($name -match '^META-INF/(MANIFEST\.MF|[^/]+\.(SF|RSA|DSA|EC))$') { $skipped += $name; continue }
        $level = if ($e.Length -eq $e.CompressedLength) { 'NoCompression' } else { 'Optimal' }
        $ne = $zip.CreateEntry($name, $level)
        $ne.LastWriteTime = $e.LastWriteTime
        if ($name.EndsWith('/')) { $copied++; continue }
        $src = $e.Open(); $dst = $ne.Open()
        $src.CopyTo($dst); $dst.Dispose(); $src.Dispose()
        $copied++
    }
    $zipO.Dispose()
    $ne = $zip.CreateEntry('lib/arm64-v8a/libphira.so', 'NoCompression')
    $dst = $ne.Open(); $src = [System.IO.File]::OpenRead($so)
    $src.CopyTo($dst); $dst.Dispose(); $src.Dispose()
    $zip.Dispose()
    Write-Output "== copied $copied entries from original, skipped: $($skipped -join ', ')"

    Write-Output "== zipalign"
    & "$buildTools\zipalign.exe" -f -p 4 $unsigned $aligned
    if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

    if (-not (Test-Path $keystore)) {
        Write-Output "== debug keystore"
        & 'E:\java\bin\keytool.exe' -genkeypair -v -keystore $keystore -storepass android -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=NING Beat Debug,O=NING Beat,C=CN'
    }
    Write-Output "== apksigner"
    & "$buildTools\apksigner.bat" sign --ks $keystore --ks-pass pass:android --ks-key-alias androiddebugkey --key-pass pass:android --out $final $aligned
    if ($LASTEXITCODE -ne 0) { throw "apksigner failed" }
    & "$buildTools\apksigner.bat" verify --print-certs $final
    Write-Output "== final $final $((Get-Item $final).Length) bytes"

    if ($Install) {
        Write-Output "== adb devices"
        & "$sdk\platform-tools\adb.exe" devices
        & "$sdk\platform-tools\adb.exe" install -r $final
    }
    Write-Output "== BUILD_OK"
} finally {
    Stop-Transcript | Out-Null
}
