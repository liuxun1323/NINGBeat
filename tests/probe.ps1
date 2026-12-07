param([string]$Url = 'http://127.0.0.1:3999/api/login/status')
$ErrorActionPreference = 'Continue'
$out = @()
try { $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 25; $out += "HTTP $($r.StatusCode)"; $out += $r.Content } catch { $out += "ERR $($_.Exception.Message)" }
$out | Out-File -FilePath (Join-Path $PSScriptRoot 'probe-out.txt') -Encoding utf8
