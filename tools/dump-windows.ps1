param([string]$Tag = "snap")
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class NBWin2 {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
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
  public static List<IntPtr> Children(IntPtr parent) {
    var list = new List<IntPtr>();
    EnumChildWindows(parent, (h, p) => { list.Add(h); return true; }, IntPtr.Zero);
    return list;
  }
}
"@
$host_ = [NBWin2]::FindHost()
if ($host_ -eq [IntPtr]::Zero) { Write-Output "[$Tag] NO_HOST"; exit 1 }
Write-Output "[$Tag] HOST=$host_"
function Walk($parent, $depth, $z) {
  $children = [NBWin2]::Children($parent)
  $i = 0
  foreach ($c in $children) {
    $cls = New-Object System.Text.StringBuilder 256; [void][NBWin2]::GetClassName($c, $cls, 256)
    $vis = [NBWin2]::IsWindowVisible($c)
    $r = New-Object NBWin2+RECT; [void][NBWin2]::GetWindowRect($c, [ref]$r)
    $pad = "  " * $depth
    Write-Output ("{0}z={1,2} vis={2,-5} {3,-32} ({4},{5})-({6},{7})" -f $pad, $i, $vis, $cls.ToString(), $r.L, $r.T, $r.R, $r.B)
    Walk $c ($depth+1) $i
    $i++
  }
}
Walk $host_ 0 0
