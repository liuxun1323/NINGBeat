param([string]$Out = "E:\NINGBeat\phira-skin")

Add-Type -AssemblyName System.Drawing

$mint = [System.Drawing.Color]::FromArgb(255, 0, 245, 212)
New-Item -ItemType Directory -Force -Path $Out | Out-Null

function New-Canvas([int]$w, [int]$h) {
  $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $script:lastBmp = $bmp
  $script:lastG = $g
}

function Rounded([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function SavePng([string]$name) {
  $script:lastG.Dispose()
  $script:lastBmp.Save((Join-Path $Out $name), [System.Drawing.Imaging.ImageFormat]::Png)
  $script:lastBmp.Dispose()
}

function GlassBar([string]$name, [int]$w, [int]$h, [int]$pad, [int]$aTop, [int]$aMid, [int]$aBot, [int]$rimW, [int]$rimA) {
  New-Canvas $w $h
  $g = $script:lastG
  $x = $pad
  $y = $pad * 0.6
  $bw = $w - $pad * 2
  $bh = $h - $pad * 1.2
  $r = [Math]::Min($bh / 2, 46)

  $i = 3
  while ($i -ge 1) {
    $p0 = Rounded ($x - $i * 2) ($y - $i * 2) ($bw + $i * 4) ($bh + $i * 4) ($r + $i * 2)
    $pen0 = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(16, 0, 245, 212), ($rimW + $i * 2))
    $g.DrawPath($pen0, $p0)
    $pen0.Dispose()
    $p0.Dispose()
    $i--
  }

  $p = Rounded $x $y $bw $bh $r
  $rect = New-Object System.Drawing.RectangleF($x, $y, $bw, $bh)
  $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.Color]::FromArgb($aMid, 255, 255, 255), [System.Drawing.Color]::FromArgb($aBot, 255, 255, 255), 90.0)
  $blend = New-Object System.Drawing.Drawing2D.ColorBlend 3
  $blend.Colors = @([System.Drawing.Color]::FromArgb($aTop, 255, 255, 255), [System.Drawing.Color]::FromArgb($aMid, 255, 255, 255), [System.Drawing.Color]::FromArgb($aBot, 255, 255, 255))
  $blend.Positions = @(0.0, 0.42, 1.0)
  $grad.InterpolationColors = $blend
  $g.FillPath($grad, $p)
  $grad.Dispose()

  $hiH = [Math]::Max(2, $bh * 0.34)
  $hi = Rounded ($x + 6) ($y + 3) ($bw - 12) $hiH ($r * 0.7)
  $hiRect = New-Object System.Drawing.RectangleF(($x + 6), ($y + 3), ($bw - 12), $hiH)
  $hiBr = New-Object System.Drawing.Drawing2D.LinearGradientBrush($hiRect, [System.Drawing.Color]::FromArgb(70, 255, 255, 255), [System.Drawing.Color]::FromArgb(0, 255, 255, 255), 90.0)
  $g.FillPath($hiBr, $hi)
  $hiBr.Dispose()
  $hi.Dispose()

  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb($rimA, 0, 245, 212), $rimW)
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $g.DrawPath($pen, $p)
  $pen.Dispose()
  $p.Dispose()

  SavePng $name
}

GlassBar 'click.png' 998 100 6 70 138 96 3 255
GlassBar 'drag.png' 948 50 5 60 130 84 2 220

# flick
New-Canvas 998 172
$g = $script:lastG
$p = Rounded 30 46 938 80 40
$rect = New-Object System.Drawing.RectangleF(30, 46, 938, 80)
$br = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.Color]::FromArgb(60, 255, 255, 255), [System.Drawing.Color]::FromArgb(96, 255, 255, 255), 90.0)
$g.FillPath($br, $p)
$br.Dispose()
$pen = New-Object System.Drawing.Pen($mint, 3)
$g.DrawPath($pen, $p)
$pen.Dispose()
$p.Dispose()
$pts = @((New-Object System.Drawing.PointF(455, 60)), (New-Object System.Drawing.PointF(560, 86)), (New-Object System.Drawing.PointF(455, 112)))
$tri = New-Object System.Drawing.Drawing2D.GraphicsPath
$tri.AddPolygon($pts)
$tb = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(235, 255, 255, 255))
$g.FillPath($tb, $tri)
$tb.Dispose()
$tp = New-Object System.Drawing.Pen($mint, 2.5)
$g.DrawPath($tp, $tri)
$tp.Dispose()
$tri.Dispose()
$p2 = Rounded 618 62 350 48 24
$sb2 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(30, 255, 255, 255))
$g.FillPath($sb2, $p2)
$sb2.Dispose()
$p2.Dispose()
SavePng 'flick.png'

# hold
New-Canvas 1000 1100
$g = $script:lastG
$bodyRect = New-Object System.Drawing.RectangleF(360, 40, 280, 1020)
$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush($bodyRect, [System.Drawing.Color]::FromArgb(140, 255, 255, 255), [System.Drawing.Color]::FromArgb(64, 255, 255, 255), 0.0)
$g.FillRectangle($bg, $bodyRect)
$bg.Dispose()
$lp = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(210, 0, 245, 212), 4)
$g.DrawLine($lp, 360, 40, 360, 1060)
$g.DrawLine($lp, 640, 40, 640, 1060)
$lp.Dispose()
$head = Rounded 356 10 288 76 26
$hb = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(140, 255, 255, 255))
$g.FillPath($hb, $head)
$hb.Dispose()
$hp = New-Object System.Drawing.Pen($mint, 4)
$g.DrawPath($hp, $head)
$hp.Dispose()
$head.Dispose()
$tail = Rounded 356 1014 288 76 26
$tb2 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(110, 255, 255, 255))
$g.FillPath($tb2, $tail)
$tb2.Dispose()
$tp2 = New-Object System.Drawing.Pen($mint, 4)
$g.DrawPath($tp2, $tail)
$tp2.Dispose()
$tail.Dispose()
SavePng 'hold.png'

function Rescale([string]$src, [string]$dst, [int]$w, [int]$h) {
  $img = [System.Drawing.Image]::FromFile((Join-Path $Out $src))
  $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.DrawImage($img, 0, 0, $w, $h)
  $g.Dispose()
  $img.Dispose()
  $bmp.Save((Join-Path $Out $dst), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}
Rescale 'click.png' 'click_mh.png' 1148 250
Rescale 'drag.png' 'drag_mh.png' 1098 200
Rescale 'flick.png' 'flick_mh.png' 1148 322
Rescale 'hold.png' 'hold_mh.png' 1150 1250

$yml = @"
name: "NING Glass"
author: NING Beat
description: dark glass and mint hairline, same language as the NING Beat shell
hitFx: [8, 7]
holdAtlas: [50, 50]
holdAtlasMH: [130, 130]
hitFxScale: 0.9
hitFxTinted: true
colorPerfect: 0xFF00F5D4
colorGood: 0xFFFF7AA2
"@
[System.IO.File]::WriteAllText((Join-Path $Out 'info.yml'), $yml, (New-Object System.Text.UTF8Encoding($false)))

Get-ChildItem $Out | Select-Object Name, Length | Format-Table -AutoSize
