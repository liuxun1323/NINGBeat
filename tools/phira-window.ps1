param(
  [Parameter(Mandatory=$true)][ValidateSet('hide','show')][string]$Action,
  [int]$TimeoutSec = 20
)
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class NBVis {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);

  public static IntPtr FindHost() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, p) => {
      var c = new StringBuilder(256); GetClassName(h, c, 256);
      if (c.ToString() != "Chrome_WidgetWin_1") return true;
      var t = new StringBuilder(256); GetWindowText(h, t, 256);
      if (t.ToString().Contains("N.I.N.G")) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr[] Children(IntPtr parent, string cls) {
    var list = new List<IntPtr>();
    EnumChildWindows(parent, (h, p) => {
      var sb = new StringBuilder(256); GetClassName(h, sb, 256);
      if (sb.ToString() == cls) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }
}
"@
$host_ = [NBVis]::FindHost()
if ($host_ -eq [IntPtr]::Zero) { Write-Output 'NO_HOST'; exit 1 }

if ($Action -eq 'hide') {
  # 等 Phira 子窗口真正挂上来
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $game = @()
  while ((Get-Date) -lt $deadline) {
    $game = [NBVis]::Children($host_, 'MINIQUADAPP')
    if ($game.Count -gt 0) { break }
    Start-Sleep -Milliseconds 200
  }
  if ($game.Count -eq 0) { Write-Output 'NO_GAME_CHILD'; exit 2 }
  # 不再隐藏 Chromium 表面（隐藏会被重绘 ShowWindow 抬回 → 交替屏闪），
  # 改为压到 z 序最底，游戏窗口置顶。
  foreach ($cls in @('Chrome_RenderWidgetHostHWND', 'Intermediate D3D Window')) {
    foreach ($c in [NBVis]::Children($host_, $cls)) { [NBVis]::SetWindowPos($c, [IntPtr]1, 0, 0, 0, 0, 0x0013) | Out-Null }
  }
  foreach ($g in $game) { [NBVis]::SetWindowPos($g, [IntPtr]0, 0, 0, 0, 0, 0x0013) | Out-Null }
  Write-Output "PINNED game=$($game.Count)"
} else {
  foreach ($cls in @('Chrome_RenderWidgetHostHWND', 'Intermediate D3D Window')) {
    foreach ($c in [NBVis]::Children($host_, $cls)) { [NBVis]::ShowWindow($c, 5) | Out-Null }
  }
  Write-Output 'SHOWN'
}
