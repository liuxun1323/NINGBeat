[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Net.Http
$hand = New-Object System.Net.Http.HttpClientHandler
$hand.AllowAutoRedirect = $false
$h = New-Object System.Net.Http.HttpClient($hand)
$h.DefaultRequestHeaders.Add("User-Agent", "Mozilla/5.0")
$urls = @(
  "https://mineradioplay.cn/tools/",
  "https://mineradioplay.cn/tools",
  "https://mineradioplay.cn/tools/index.html",
  "https://mineradioplay.cn/index.html"
)
foreach ($u in $urls) {
  try {
    $r = $h.GetAsync($u, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).Result
    $loc = $r.Headers.Location
    $body = ""
    if (([int]$r.StatusCode) -lt 400) {
      $t = $r.Content.ReadAsStringAsync().Result
      $body = $t.Substring(0, [Math]::Min(400, $t.Length))
    }
    Write-Output ("$u -> " + [int]$r.StatusCode + " loc=" + $loc + " ct=" + $r.Content.Headers.ContentType + " body=" + ($body -replace "`n"," "))
  } catch {
    Write-Output ("$u ERR " + $_.Exception.Message)
  }
}
