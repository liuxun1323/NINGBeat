# 生成 N.I.N.G. Beat 安卓启动图标。
# 用法：pwsh -NoProfile -File $root\make-icons.ps1
# 输入：icon-src\ningbeat-icon-original.png（原始 384x384 图，左上角带“AI生成”角标）
# 输出：app\src\main\res\mipmap-*\ic_launcher*.png，以及 $repoRoot\tests\icon-preview.png
param(
    [string]$Source = (Join-Path $PSScriptRoot 'icon-src\ningbeat-icon-original.png')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$res    = Join-Path $PSScriptRoot 'app\src\main\res'
$tests = Join-Path (Split-Path -Parent $PSScriptRoot) 'tests'
$masterPath = Join-Path $PSScriptRoot 'icon-src\ningbeat-icon-master.png'

function New-Bitmap([int]$w, [int]$h) {
    [System.Drawing.Bitmap]::new($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
}
function New-Graphics($bmp) {
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode  = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g
}
function Get-Lum($c) { 0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B }
function Clamp01($v) { if ($v -lt 0) { 0.0 } elseif ($v -gt 1) { 1.0 } else { $v } }

# ---------- 1. 去水印 ----------
# 角标范围约 x 5-58 / y 6-28。用同一张图右上角 (124,0) 起的纯背景补丁覆盖，
# 右、下两条边各做 8px 羽化；其余像素原样保留。
$orig = [System.Drawing.Bitmap]::FromFile($Source)
if ($orig.Width -ne 384 -or $orig.Height -ne 384) { throw 'source must be 384x384' }
$master = New-Bitmap 384 384
$g = New-Graphics $master
$g.DrawImageUnscaled($orig, 0, 0)
$g.Dispose()
$PW = 72; $PH = 40; $DX = 124; $DY = 0; $F = 8
for ($y = 0; $y -lt $PH; $y++) {
    for ($x = 0; $x -lt $PW; $x++) {
        $a = 1.0
        if ($x -gt $PW - $F) { $a = ($PW - $x) / $F }
        if ($y -gt $PH - $F) { $a = [Math]::Min($a, ($PH - $y) / $F) }
        $d = $orig.GetPixel($x + $DX, $y + $DY); $o = $orig.GetPixel($x, $y)
        $master.SetPixel($x, $y, [System.Drawing.Color]::FromArgb(
            [int]($d.R * $a + $o.R * (1 - $a)), [int]($d.G * $a + $o.G * (1 - $a)), [int]($d.B * $a + $o.B * (1 - $a))))
    }
}
$orig.Dispose()
$master.Save($masterPath, [System.Drawing.Imaging.ImageFormat]::Png)
Write-Output "master: $masterPath"

# ---------- 2. 传统图标（方形原图 / 圆形裁切） ----------
$densities = [ordered]@{ 'mdpi' = 48; 'hdpi' = 72; 'xhdpi' = 96; 'xxhdpi' = 144; 'xxxhdpi' = 192 }
foreach ($d in $densities.Keys) {
    $s = $densities[$d]
    $dir = Join-Path $res "mipmap-$d"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null

    $sq = New-Bitmap $s $s
    $g = New-Graphics $sq; $g.Clear([System.Drawing.Color]::Black)
    $g.DrawImage($master, [System.Drawing.Rectangle]::new(0, 0, $s, $s))
    $g.Dispose()
    $sq.Save((Join-Path $dir 'ic_launcher.png'), [System.Drawing.Imaging.ImageFormat]::Png); $sq.Dispose()

    $rd = New-Bitmap $s $s
    $g = New-Graphics $rd; $g.Clear([System.Drawing.Color]::Transparent)
    $g.DrawImage($master, [System.Drawing.Rectangle]::new(0, 0, $s, $s))
    $g.Dispose()
    $c = ($s - 1) / 2.0; $R = $s / 2.0
    for ($y = 0; $y -lt $s; $y++) { for ($x = 0; $x -lt $s; $x++) {
        $dist = [Math]::Sqrt(($x - $c) * ($x - $c) + ($y - $c) * ($y - $c))
        $k = Clamp01 (($R - $dist) / 1.5)
        if ($k -lt 1) { $p = $rd.GetPixel($x, $y); $rd.SetPixel($x, $y, [System.Drawing.Color]::FromArgb([int]($p.A * $k), $p.R, $p.G, $p.B)) }
    } }
    $rd.Save((Join-Path $dir 'ic_launcher_round.png'), [System.Drawing.Imaging.ImageFormat]::Png); $rd.Dispose()
}

# ---------- 3. 自适应图标（Android 8.0+）：前景层 + 单色层 ----------
# 画布 108dp，安全区为居中 72dp。整张原图缩放到画布的 72% 摆在中间，
# 四边做羽化，这样在任何遮罩（圆形/圆角矩形）下 N 标和文字都不会被切掉。
$layerSizes = [ordered]@{ 'mdpi' = 108; 'hdpi' = 162; 'xhdpi' = 216; 'xxhdpi' = 324; 'xxxhdpi' = 432 }
foreach ($d in $layerSizes.Keys) {
    $S = $layerSizes[$d]
    $dir = Join-Path $res "mipmap-$d"

    # 前景层
    $cs = [int][Math]::Round($S * 0.72); $off = [int](($S - $cs) / 2)
    $fg = New-Bitmap $S $S
    $g = New-Graphics $fg; $g.Clear([System.Drawing.Color]::Transparent)
    $g.DrawImage($master, [System.Drawing.Rectangle]::new($off, $off, $cs, $cs))
    $g.Dispose()
    $fe = [Math]::Max(4, [int]($cs * 0.07))
    for ($y = 0; $y -lt $S; $y++) { for ($x = 0; $x -lt $S; $x++) {
        $ex = [Math]::Min($x - $off, $off + $cs - 1 - $x); $ey = [Math]::Min($y - $off, $off + $cs - 1 - $y)
        $e = [Math]::Min($ex, $ey)
        if ($e -lt 0) { $fg.SetPixel($x, $y, [System.Drawing.Color]::Transparent) }
        elseif ($e -lt $fe) { $p = $fg.GetPixel($x, $y); $k = ($e + 1) / $fe; $fg.SetPixel($x, $y, [System.Drawing.Color]::FromArgb([int]($p.A * $k), $p.R, $p.G, $p.B)) }
    } }
    $fg.Save((Join-Path $dir 'ic_launcher_foreground.png'), [System.Drawing.Imaging.ImageFormat]::Png); $fg.Dispose()

    # 单色层（系统主题图标）：亮度转 alpha，白色，按安全区 66dp 摆放，保证不被裁切
    $ms = [int][Math]::Round($S * 2 / 3); $moff = [int](($S - $ms) / 2)
    $tmp = New-Bitmap $ms $ms
    $g = New-Graphics $tmp; $g.Clear([System.Drawing.Color]::Black)
    $g.DrawImage($master, [System.Drawing.Rectangle]::new(0, 0, $ms, $ms))
    $g.Dispose()
    $mono = New-Bitmap $S $S
    for ($y = 0; $y -lt $ms; $y++) { for ($x = 0; $x -lt $ms; $x++) {
        $l = Get-Lum $tmp.GetPixel($x, $y)
        $k = Clamp01 (($l - 24) / 200)
        if ($k -gt 0) { $mono.SetPixel($x + $moff, $y + $moff, [System.Drawing.Color]::FromArgb([int](255 * $k), 255, 255, 255)) }
    } }
    $tmp.Dispose()
    $mono.Save((Join-Path $dir 'ic_launcher_monochrome.png'), [System.Drawing.Imaging.ImageFormat]::Png); $mono.Dispose()
}
Write-Output 'launcher icons written.'

# ---------- 4. 预览图 ----------
New-Item -ItemType Directory -Force -Path $tests | Out-Null
$sheet = New-Bitmap 1000 300
$g = New-Graphics $sheet; $g.Clear([System.Drawing.Color]::FromArgb(32, 33, 36))
$font = [System.Drawing.Font]::new('Microsoft YaHei UI', 12)
$brush = [System.Drawing.Brushes]::White
function Draw-Masked($canvas, $layer, [int]$x, [int]$y, [int]$s, [bool]$circle, $bg) {
    $t = New-Bitmap $s $s
    $tg = New-Graphics $t; $tg.Clear([System.Drawing.Color]::Transparent)
    if ($bg) { $tg.FillEllipse($bg, 0, 0, $s, $s) }
    $tg.DrawImage($layer, [System.Drawing.Rectangle]::new(0, 0, $s, $s)); $tg.Dispose()
    for ($yy = 0; $yy -lt $s; $yy++) { for ($xx = 0; $xx -lt $s; $xx++) {
        if ($circle) { $dist = [Math]::Sqrt(($xx - ($s - 1) / 2.0) * ($xx - ($s - 1) / 2.0) + ($yy - ($s - 1) / 2.0) * ($yy - ($s - 1) / 2.0)); $k = Clamp01 (($s / 2.0 - $dist) / 1.5) }
        else { $r = $s * 0.27; $px = [Math]::Min($xx, $s - 1 - $xx); $py = [Math]::Min($yy, $s - 1 - $yy)
               if ($px -ge $r -or $py -ge $r) { $k = 1.0 } else { $dd = [Math]::Sqrt(($r - $px) * ($r - $px) + ($r - $py) * ($r - $py)); $k = Clamp01 (($r - $dd) / 1.5) } }
        if ($k -lt 1) { $p = $t.GetPixel($xx, $yy); $t.SetPixel($xx, $yy, [System.Drawing.Color]::FromArgb([int]($p.A * $k), $p.R, $p.G, $p.B)) }
    } }
    $canvas.DrawImageUnscaled($t, $x, $y); $t.Dispose()
}
$x6 = Join-Path $res 'mipmap-xxxhdpi'
$fgL = [System.Drawing.Bitmap]::FromFile((Join-Path $x6 'ic_launcher_foreground.png'))
$moL = [System.Drawing.Bitmap]::FromFile((Join-Path $x6 'ic_launcher_monochrome.png'))
$bgBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(8, 8, 11))
$bg2 = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(60, 64, 72))
$labels = @('方形图标', '圆形图标', '自适应 · 圆形遮罩', '自适应 · 圆角遮罩', '系统主题图标')
for ($i = 0; $i -lt 5; $i++) { $g.DrawString($labels[$i], $font, $brush, 20 + $i * 196, 246) }
Draw-Masked $g ([System.Drawing.Bitmap]::FromFile((Join-Path $x6 'ic_launcher.png'))) 20 24 192 $false $null
Draw-Masked $g ([System.Drawing.Bitmap]::FromFile((Join-Path $x6 'ic_launcher_round.png'))) 216 24 192 $true $null
Draw-Masked $g $fgL 412 24 192 $true $bgBrush
Draw-Masked $g $fgL 608 24 192 $false $bgBrush
Draw-Masked $g $moL 804 24 192 $true $bg2
$g.Dispose()
$sheet.Save((Join-Path $tests 'icon-preview.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$sheet.Dispose(); $fgL.Dispose(); $moL.Dispose(); $bgBrush.Dispose(); $bg2.Dispose()
Write-Output "preview: $(Join-Path $tests 'icon-preview.png')"
