[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$out = New-Object System.Collections.Generic.List[object]

function Probe2 {
  param([string]$Url, [string]$Tag, [switch]$Follow)
  $entry = [ordered]@{ url=$Url; tag=$Tag; status=$null; location=$null; final=$null; contentType=$null; cors=$null; server=$null; snippet=$null; error=$null }
  try {
    $p = @{ Uri=$Url; UseBasicParsing=$true; TimeoutSec=15; ErrorAction="Stop"; Headers=@{ "User-Agent"="Mozilla/5.0 (Linux; Android 14) Mobile Safari/537.36"; "Origin"="https://example.com" } }
    if (-not $Follow) { $p.MaximumRedirection = 0 }
    $resp = Invoke-WebRequest @p
    $entry.status=[int]$resp.StatusCode
    $entry.location=$resp.Headers["Location"] -join ","
    $entry.final=$resp.BaseResponse.RequestMessage.RequestUri.AbsoluteUri
    $entry.contentType=$resp.Headers["Content-Type"] -join ","
    $entry.cors=$resp.Headers["Access-Control-Allow-Origin"] -join ","
    $entry.server=$resp.Headers["Server"] -join ","
    $b=[string]$resp.Content
    $entry.snippet=$b.Substring(0,[Math]::Min(500,$b.Length))
  } catch {
    $r=$_.Exception.Response
    if($r){
      $entry.status=[int]$r.StatusCode
      $entry.location=$r.Headers["Location"] -join ","
      $entry.contentType=$r.ContentType
      try { $entry.server=$r.Headers["Server"] -join "," } catch {}
    } else { $entry.error=$_.Exception.Message }
  }
  $out.Add([pscustomobject]$entry)
  Start-Sleep -Milliseconds 400
}

Probe2 "https://mineradioplay.cn/go/android" "go-android"
Probe2 "https://mineradioplay.cn/go/windows" "go-windows"
Probe2 "https://mineradioplay.cn/go/macos" "go-macos"
Probe2 "https://mineradioplay.cn/api" "api-root"
Probe2 "https://mineradioplay.cn/api/v1/search?keywords=a" "api-v1-search"
Probe2 "https://mineradioplay.cn/api/search?keywords=a&limit=3" "api-search"
Probe2 "https://mineradioplay.cn/api/song/url?id=1" "api-song-url"
Probe2 "https://mineradioplay.cn/api/lyric?id=1" "api-lyric"
Probe2 "https://mineradioplay.cn/search?keywords=a" "search-plain"
Probe2 "https://mineradioplay.cn/api/playlist" "api-playlist"

$out | ConvertTo-Json -Depth 6 | Out-File -Encoding utf8 "E:\NINGBeat\tests\probe-out\mineradio-attempts2.json"
$out | Format-Table url,status,location,final,contentType,cors,server -AutoSize | Out-String
