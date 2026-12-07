Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class NBKey {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  public static IntPtr FindHost() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, p) => {
      var c = new StringBuilder(256); GetClassName(h, c, 256);
      if (c.ToString() != "Chrome_WidgetWin_1") return true;
      var t = new StringBuilder(256); GetWindowText(h, t, 256);
      if (!t.ToString().Contains("N.I.N.G")) return true;
      found = h; return false;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr FindGame(IntPtr parent) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(parent, (h, p) => {
      var c = new StringBuilder(256); GetClassName(h, c, 256);
      if (c.ToString() == "MINIQUADAPP") { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$host_ = [NBKey]::FindHost()
if ($host_ -eq [IntPtr]::Zero) { Write-Output 'NO_HOST'; exit 1 }
$h = [NBKey]::FindGame($host_)
if ($h -eq [IntPtr]::Zero) { Write-Output 'NO_GAME_CHILD'; exit 1 }
[NBKey]::PostMessage($h, 0x0100, [IntPtr]0x1B, [IntPtr]0x00010001) | Out-Null
Start-Sleep -Milliseconds 120
[NBKey]::PostMessage($h, 0x0101, [IntPtr]0x1B, [IntPtr]0xC0010001) | Out-Null
Write-Output "ESC sent to $h"
