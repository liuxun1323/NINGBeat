Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class NBChild {
  delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr param);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder sb, int max);
  public static string[] List(IntPtr parent) {
    var list = new List<string>();
    EnumChildWindows(parent, (h, l) => {
      var c = new System.Text.StringBuilder(256);
      var t = new System.Text.StringBuilder(256);
      GetClassName(h, c, 256); GetWindowText(h, t, 256);
      list.Add(c.ToString() + "|" + t.ToString());
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }
}
"@
$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*N.I.N.G*' } | Select-Object -First 1
if (-not $p) { Write-Output 'NO_WINDOW'; exit 1 }
$list = [NBChild]::List($p.MainWindowHandle)
if ($list.Count -eq 0) { Write-Output 'NO_CHILD' } else { $list | ForEach-Object { Write-Output $_ } }
