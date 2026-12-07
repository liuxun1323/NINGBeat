$ErrorActionPreference = "Stop"
# 把前端 (mobile-www) 与内核资源合成 app assets。
# 内核仓库位置：默认取仓库根同级目录 ningbeat-prpr，可用环境变量 NINGBEAT_KERNEL_DIR 覆盖。
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $root
$kernel = $env:NINGBEAT_KERNEL_DIR
if (-not $kernel) { $kernel = Join-Path $repoRoot "ningbeat-prpr" }
$base = Join-Path $kernel "assets"
$overlay = Join-Path $kernel "assets-overlay"
$dst = Join-Path $root "app\src\main\assets"
$wwwDst = Join-Path $dst "www"
$gameSrc = Join-Path $repoRoot "mobile-www"

if (-not (Test-Path -LiteralPath $base)) {
    throw "kernel assets not found: $base（请先 clone 内核仓库 ningbeat-prpr，或用 NINGBEAT_KERNEL_DIR 指定其位置）"
}

New-Item -ItemType Directory -Force -Path $dst | Out-Null

# 1. 清理 dst 下旧 Phira 资源，但绝不删除 www 子目录。
Get-ChildItem $dst -Force | Where-Object { $_.Name -ne "www" } | Remove-Item -Recurse -Force

# 2. 同步 Phira 资源（内核仓库 assets + 构建产物快照 assets-overlay）。
Copy-Item -Path (Join-Path $base "*") -Destination $dst -Recurse -Force
if (Test-Path -LiteralPath $overlay) {
    Copy-Item -Path (Join-Path $overlay "*") -Destination $dst -Recurse -Force
}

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
