$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = "E:\NINGBeat\android\libs\arm64-v8a"
$dst = Join-Path $root "app\src\main\jniLibs\arm64-v8a"

New-Item -ItemType Directory -Force -Path $dst | Out-Null
Copy-Item -Force (Join-Path $src "libphira.so") $dst
Copy-Item -Force (Join-Path $src "libc++_shared.so") $dst
Write-Output "libs copied to $dst"
