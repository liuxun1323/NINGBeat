$ErrorActionPreference = "Stop"
# 内核 so（libphira.so / libc++_shared.so）已随仓库提交在 jniLibs 中，
# 正常构建无需额外操作。若你在内核仓库重新编译了内核，可用环境变量
# NINGBEAT_KERNEL_LIBS 指向其输出目录（含上述两个 .so）来覆盖。
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$dst = Join-Path $root "app\src\main\jniLibs\arm64-v8a"
$src = $env:NINGBEAT_KERNEL_LIBS

if ($src) {
    if (-not (Test-Path -LiteralPath (Join-Path $src "libphira.so"))) {
        throw "NINGBEAT_KERNEL_LIBS 下未找到 libphira.so: $src"
    }
    New-Item -ItemType Directory -Force -Path $dst | Out-Null
    Copy-Item -Force (Join-Path $src "libphira.so") $dst
    if (Test-Path -LiteralPath (Join-Path $src "libc++_shared.so")) {
        Copy-Item -Force (Join-Path $src "libc++_shared.so") $dst
    }
    Write-Output "libs updated from $src"
} else {
    if (-not (Test-Path -LiteralPath (Join-Path $dst "libphira.so"))) {
        throw "jniLibs 缺少 libphira.so；请设置 NINGBEAT_KERNEL_LIBS 指向内核构建输出目录"
    }
    Write-Output "using committed jniLibs"
}
