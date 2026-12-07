param([string]$Mid = '0005Zb7r2jTzEe', [string]$Id = '0005Zb7r2jTzEe')
$out = @()
function Lyr($mid, $id) {
  $u = "http://127.0.0.1:3999/api/qq/lyric?mid=$mid&id=$id"
  try {
    $r = Invoke-WebRequest -Uri $u -UseBasicParsing -TimeoutSec 25
    $j = $r.Content | ConvertFrom-Json
    $lines = ($j.lyric -split "`n") | Where-Object { $_ -match '\S' } | Select-Object -First 10
    return "source=$($j.source) id=$($j.id) mid=$($j.mid) lines=$(([regex]::Matches($j.lyric, "`n")).Count)`n" + ($lines -join "`n")
  } catch { return "ERR $($_.Exception.Message)" }
}
$out += "=== mid + bogus id(mid string) ==="
$out += (Lyr $Mid $Id)
$out += "=== mid only ==="
$out += (Lyr $Mid '')
$out += "=== mid + numeric id 526191277 ==="
$out += (Lyr $Mid '526191277')
$out | Out-File -FilePath (Join-Path $PSScriptRoot 'probe-lyric.txt') -Encoding utf8
