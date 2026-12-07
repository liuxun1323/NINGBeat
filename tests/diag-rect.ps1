Add-Type -Namespace W -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumWindowsProc cb, IntPtr l);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
public struct RECT { public int L, T, R, B; }
'@

$script:host = [IntPtr]::Zero
$cb = [W.U+EnumWindowsProc]{
  param($h, $l)
  $sb = New-Object System.Text.StringBuilder 256
  [void][W.U]::GetClassNameW($h, $sb, 256)
  if ($sb.ToString() -eq 'Chrome_WidgetWin_1') {
    $t = New-Object System.Text.StringBuilder 256
    [void][W.U]::GetWindowTextW($h, $t, 256)
    if ($t.ToString() -match 'Beat') { $script:host = $h; return $false }
  }
  return $true
}
[void][W.U]::EnumWindows($cb, [IntPtr]::Zero)
if ($script:host -eq [IntPtr]::Zero) { 'NO_HOST'; exit 2 }

$cr = New-Object W.U+RECT; [void][W.U]::GetClientRect($script:host, [ref]$cr)
$wr = New-Object W.U+RECT; [void][W.U]::GetWindowRect($script:host, [ref]$wr)
"host client=$($cr.R)x$($cr.B) window=($($wr.L),$($wr.T))-$($wr.R)x$($wr.B) dpi=$([W.U]::GetDpiForWindow($script:host))"

$ccb = [W.U+EnumWindowsProc]{
  param($h, $l)
  $sb = New-Object System.Text.StringBuilder 256
  [void][W.U]::GetClassNameW($h, $sb, 256)
  $r = New-Object W.U+RECT; [void][W.U]::GetWindowRect($h, [ref]$r)
  $rc = New-Object W.U+RECT; [void][W.U]::GetClientRect($h, [ref]$rc)
  $vis = [W.U]::IsWindowVisible($h)
  "  child $($sb.ToString()) pos=($($r.L),$($r.T)) size=$($r.R-$r.L)x$($r.B-$r.T) client=$($rc.R)x$($rc.B) vis=$vis dpi=$([W.U]::GetDpiForWindow($h))"
  return $true
}
[void][W.U]::EnumChildWindows($script:host, $ccb, [IntPtr]::Zero)
