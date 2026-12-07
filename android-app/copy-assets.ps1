$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$base = "E:\NINGBeat\.phira-ref\phira-main\assets"
$overlay = "E:\NINGBeat\.phira-ref\phira-main\target\release\assets"
$dst = Join-Path $root "app\src\main\assets"
$wwwDst = Join-Path $dst "www"
$gameSrc = "E:\NINGBeat\mobile-www"

New-Item -ItemType Directory -Force -Path $dst | Out-Null

# 1. 清理 dst 下旧 Phira 资源，但绝不删除 www 子目录。
Get-ChildItem $dst -Force | Where-Object { $_.Name -ne "www" } | Remove-Item -Recurse -Force

# 2. 同步 Phira 资源（base + overlay）。
Copy-Item -Path (Join-Path $base "*") -Destination $dst -Recurse -Force
Copy-Item -Path (Join-Path $overlay "*") -Destination $dst -Recurse -Force

# 3. 仅对 Phira 资源（非 www）剔除 VCS 元数据与文档。
Get-ChildItem $dst -Recurse -Force -Directory -Filter ".git" |
    Where-Object { $_.FullName -notlike "*\www\*" } | Remove-Item -Recurse -Force
Get-ChildItem $dst -Recurse -Force -File -Include "*.md", ".gitignore" |
    Where-Object { $_.FullName -notlike "*\www\*" } | Remove-Item -Force

# 4. 镜像手机版网页到 assets/www。mobile-www 尚未就绪时告警跳过，不中断构建。
$wwwCount = 0
$wwwBytes = 0
if (Test-Path -LiteralPath $gameSrc) {
    if (Test-Path -LiteralPath $wwwDst) {
        Remove-Item -LiteralPath $wwwDst -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $wwwDst | Out-Null
    Copy-Item -Path (Join-Path $gameSrc "*") -Destination $wwwDst -Recurse -Force
    $wwwFiles = Get-ChildItem $wwwDst -Recurse -File -Force
    $wwwCount = $wwwFiles.Count
    $wwwBytes = ($wwwFiles | Measure-Object -Property Length -Sum).Sum
    if ($null -eq $wwwBytes) { $wwwBytes = 0 }
} else {
    # 源尚未就绪：清掉可能残留的旧方案页面，避免把旧前端打进 APK；告警但不中断构建。
    if (Test-Path -LiteralPath $wwwDst) {
        Remove-Item -LiteralPath $wwwDst -Recurse -Force
    }
    Write-Output "WARNING: mobile-www source not found at $gameSrc; skipping www mirror"
}

# 5. 镜像内置测试谱（诊断页「测试对局」用）到 assets/test-chart。
$chartSrc = Join-Path $root "test-chart-src"
$chartDst = Join-Path $dst "test-chart"
if (Test-Path -LiteralPath $chartSrc) {
    if (Test-Path -LiteralPath $chartDst) {
        Remove-Item -LiteralPath $chartDst -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $chartDst | Out-Null
    Copy-Item -Path (Join-Path $chartSrc "*") -Destination $chartDst -Recurse -Force
    Write-Output "test-chart mirrored to $chartDst"
} else {
    Write-Output "WARNING: test-chart-src not found; diag test-game will not work"
}

Write-Output "assets copied to $dst"
Write-Output ("www files: {0}, total bytes: {1}" -f $wwwCount, $wwwBytes)
