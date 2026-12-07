# 生成安卓移植工程交接包（源码 + 文档 + 日志 + APK）
# 用法: pwsh -File E:\NINGBeat\scripts\make-handoff-package.ps1
$ErrorActionPreference = 'Stop'
$src = 'E:\NINGBeat'
$stage = 'E:\_handoff\NINGBeat'
$stamp = Get-Date -Format 'yyyyMMdd'
$zip = "E:\NINGBeat-handoff-$stamp.zip"

if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null

function Copy-Tree {
    param($From, $To, $Xd, $Xf)
    $a = @($From, $To, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/R:1', '/W:1')
    if ($Xd) { $a += '/XD'; $a += $Xd }
    if ($Xf) { $a += '/XF'; $a += $Xf }
    & robocopy @a | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE): $From" }
}

# 1. 安卓壳工程（去掉构建产物）
Copy-Tree "$src\android-app" "$stage\android-app" @('build', '.gradle', '.idea') @('*.iml')

# 2. A 线与工具链脚本、签名、官方基包（去掉解包目录 ext）
Copy-Tree "$src\android" "$stage\android" @('ext')

# 3. Phira 内核源码（去掉 target/.git）
Copy-Tree "$src\.phira-ref\phira-main" "$stage\.phira-ref\phira-main" @('target', '.git', 'node_modules')

# 4. 桌面端源码（手机版复用粒子与写谱核心）
foreach ($d in @('public', 'desktop-game', 'desktop', 'mobile-www', 'docs', 'scripts', 'tools', 'phira-skin', 'phira-skin-xia')) {
    if (Test-Path -LiteralPath "$src\$d") { Copy-Tree "$src\$d" "$stage\$d" }
}

# 5. 测试记录：保留日志/截图/报告，剔除编译产物与大媒体
Copy-Tree "$src\tests" "$stage\tests" @('so-dbg') @('*.dll', '*.wav', '*.so', '*.dylib', '*.bin', '*.apk', '*.exe', '*.zip', '*.onnx', '*.mp4', '*.pt')

# 6. 根目录文档与配置
Get-ChildItem -LiteralPath $src -File | Where-Object { $_.Extension -in '.md', '.json', '.js', '.ps1', '.txt', '.bat', '.cmd', '.yml' } |
    ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination "$stage\$($_.Name)" -Force }

# 7. 工具链只带脚本，不带几百 MB 的二进制
if (Test-Path -LiteralPath "$src\.toolchain") {
    Get-ChildItem -LiteralPath "$src\.toolchain" -Recurse -File -Include '*.ps1', '*.md', '*.txt', '*.bat', '*.cmd' -ErrorAction SilentlyContinue |
        ForEach-Object {
            $rel = $_.FullName.Substring("$src\.toolchain".Length).TrimStart('\')
            $dst = Join-Path "$stage\.toolchain" $rel
            New-Item -ItemType Directory -Path (Split-Path $dst) -Force | Out-Null
            Copy-Item -LiteralPath $_.FullName -Destination $dst -Force
        }
}

# 8. 可直接安装的两个 APK 单独放 dist（避免被 build 排除规则带走）
New-Item -ItemType Directory -Path "$stage\dist" -Force | Out-Null
$apks = @(
    "$src\android-app\app\build\outputs\apk\debug\NINGBeat-android-debug.apk",
    "$src\android\NINGBeat-Phira-android-arm64-debug.apk"
)
foreach ($p in $apks) { if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination "$stage\dist\" -Force } }

# 9. 体积统计
$sum = (Get-ChildItem -LiteralPath $stage -Recurse -File -Force | Measure-Object -Property Length -Sum)
"staged: {0:N1} MB / {1} files" -f ($sum.Sum / 1MB), $sum.Count | Out-File -LiteralPath 'E:\_handoff\_stage-size.txt' -Encoding utf8

# 10. 打包（tar 走 bsdtar，写入 zip）
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
& tar -a -c -f $zip -C 'E:\_handoff' 'NINGBeat'
if ($LASTEXITCODE -ne 0) { throw "tar failed ($LASTEXITCODE)" }

$z = Get-Item -LiteralPath $zip
"zip: {0} {1:N1} MB" -f $z.FullName, ($z.Length / 1MB) | Out-File -LiteralPath 'E:\_handoff\_zip-size.txt' -Encoding utf8
