# 公开接口只读探测公共库：记录状态码、关键响应头、原始响照片段
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$script:Attempts = New-Object System.Collections.Generic.List[object]
$script:RawDir = "E:\NINGBeat\tests\probe-out"

function Save-Raw([string]$tag, [string]$text) {
  $file = Join-Path $script:RawDir ("raw-" + $tag + ".txt")
  if ($text) { $text | Out-File -Encoding utf8 $file }
  return $file
}

function Probe-Url {
  param(
    [string]$Url,
    [string]$Method = "GET",
    [hashtable]$Headers = @{},
    [string]$Tag = "probe",
    [int]$MaxChars = 1200,
    [int]$TimeoutSec = 15,
    [switch]$NoFollow
  )
  $entry = [ordered]@{
    url = $Url; method = $Method; tag = $Tag
    status = $null; statusText = $null; contentType = $null
    corsAllowOrigin = $null; redirect = $null; server = $null
    length = $null; snippet = $null; rawFile = $null; error = $null
  }
  $defaultHeaders = @{
    "User-Agent" = "Mozilla/5.0 (Linux; Android 14; V2309A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
    "Accept" = "*/*"
  }
  foreach ($k in $Headers.Keys) { $defaultHeaders[$k] = $Headers[$k] }

  try {
    $pwshParams = @{
      Uri = $Url; Method = $Method; Headers = $defaultHeaders
      TimeoutSec = $TimeoutSec; UseBasicParsing = $true
      MaximumRedirection = $(if ($NoFollow) { 0 } else { 5 })
      ErrorAction = "Stop"
    }
    $resp = Invoke-WebRequest @pwshParams
    $entry.status = [int]$resp.StatusCode
    $entry.statusText = $resp.StatusCode
    $entry.contentType = $resp.Headers["Content-Type"] -join ","
    $entry.server = $resp.Headers["Server"] -join ","
    $entry.corsAllowOrigin = $resp.Headers["Access-Control-Allow-Origin"] -join ","
    $entry.redirect = $resp.BaseResponse.RequestMessage.RequestUri.AbsoluteUri
    $body = $resp.Content
    if ($null -eq $body) { $body = "" }
    $body = [string]$body
    $entry.length = $body.Length
    $entry.snippet = $body.Substring(0, [Math]::Min($MaxChars, $body.Length))
    $entry.rawFile = Save-Raw $Tag $body
  }
  catch {
    $resp = $_.Exception.Response
    if ($resp) {
      $entry.status = [int]$resp.StatusCode
      $entry.statusText = $resp.StatusCode
      $entry.contentType = $resp.ContentType
      try {
        $stream = $resp.GetResponseStream()
        $reader = New-Object System.IO.StreamReader($stream)
        $body = $reader.ReadToEnd()
        $entry.length = $body.Length
        $entry.snippet = $body.Substring(0, [Math]::Min($MaxChars, $body.Length))
        $entry.rawFile = Save-Raw $Tag $body
      } catch { $entry.error = $_.Exception.Message }
    } else {
      $entry.status = -1
      $entry.error = $_.Exception.Message
    }
  }
  $script:Attempts.Add([pscustomobject]$entry)
  Start-Sleep -Milliseconds 500
  return [pscustomobject]$entry
}

function Flush-Attempts([string]$outFile) {
  $script:Attempts | ConvertTo-Json -Depth 6 | Out-File -Encoding utf8 $outFile
}
