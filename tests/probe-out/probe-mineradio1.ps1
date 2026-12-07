. "E:\NINGBeat\tests\probe-out\probe-lib.ps1"

$urls = @(
  "https://mineradioplay.cn/",
  "http://mineradioplay.cn/",
  "https://mineradioplay.cn/app",
  "https://mineradioplay.cn/play",
  "https://mineradioplay.cn/m",
  "https://play.mineradioplay.cn/",
  "https://mineradioplay.cn/api/search?keywords=BLACKPINK",
  "https://mineradioplay.cn/api/song/url?id=1"
)
foreach ($u in $urls) {
  Probe-Url -Url $u -Tag ("mr-" + ([guid]::NewGuid().ToString("N").Substring(0,8))) -Headers @{ "Origin" = "https://example.com" }
}
Flush-Attempts "E:\NINGBeat\tests\probe-out\mineradio-attempts1.json"
Write-Output "DONE mineradio batch1"
