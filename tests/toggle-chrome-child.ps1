param([switch]$Hide)
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class NBH {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  public static IntPtr FindTop(string titleLike) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, p) => { var t = new StringBuilder(256); GetWindowText(h, t, 256); if (t.ToString().Contains(titleLike)) { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  public static IntPtr[] Children(IntPtr parent, string cls) {
    var list = new List<IntPtr>();
    EnumChildWindows(parent, (h, p) => { var sb = new StringBuilder(256); GetClassName(h, sb, 256); if (sb.ToString() == cls) list.Add(h); return true; }, IntPtr.Zero);
    return list.ToArray();
  }
}
"@
$h = [NBH]::FindTop('N.I.N.G')
if ($h -eq [IntPtr]::Zero) { Write-Output 'NO_HOST'; exit 0 }
foreach ($cls in @('Chrome_RenderWidgetHostHWND','Intermediate D3D Window')) {
  foreach ($c in [NBH]::Children($h, $cls)) {
    if ($Hide) { [NBH]::ShowWindow($c, 0) | Out-Null; Write-Output "hidden $cls $c" }
    else { [NBH]::ShowWindow($c, 5) | Out-Null; Write-Output "shown $cls $c" }
  }
}
