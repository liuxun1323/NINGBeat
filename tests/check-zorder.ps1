Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class NBZ {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetFocus();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

  public static IntPtr FindClass(IntPtr parent, string cls) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(parent, (h, p) => {
      var sb = new StringBuilder(256); GetClassName(h, sb, 256);
      if (sb.ToString() == cls) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr FindTop(string titleLike) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, p) => {
      var t = new StringBuilder(256); GetWindowText(h, t, 256);
      if (t.ToString().Contains(titleLike)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Describe(IntPtr h) {
    var c = new StringBuilder(256); var t = new StringBuilder(256);
    GetClassName(h, c, 256); GetWindowText(h, t, 256);
    RECT r; GetWindowRect(h, out r);
    uint pid; GetWindowThreadProcessId(h, out pid);
    return string.Format("{0}|{1}|pid={2}|vis={3}|rect=({4},{5})-({6},{7})", c, t, pid, IsWindowVisible(h), r.Left, r.Top, r.Right, r.Bottom);
  }
}
"@
$host_ = [NBZ]::FindTop('N.I.N.G')
if ($host_ -eq [IntPtr]::Zero) { Write-Output 'NO_HOST'; exit 0 }
Write-Output ("host=" + [NBZ]::Describe($host_))
$messages = New-Object System.Collections.ArrayList
[NBZ]::EnumChildWindows($host_, { param($h, $p) [void]$messages.Add($h); return $true }, [IntPtr]::Zero) | Out-Null
Write-Output "--- children in z-order (top first) ---"
foreach ($h in $messages) { Write-Output ("  " + [NBZ]::Describe($h)) }
$game = [NBZ]::FindClass($host_, 'MINIQUADAPP')
if ($game -eq [IntPtr]::Zero) { Write-Output 'NO_GAME_CHILD' } else {
  Write-Output ("game=" + [NBZ]::Describe($game))
  Write-Output ("focus=" + [NBZ]::Describe([NBZ]::GetFocus()))
  $first = [NBZ]::GetWindow($host_, 5) # GW_CHILD
  Write-Output ("first_child=" + [NBZ]::Describe($first))
}
