. "E:\NINGBeat\tests\probe-out\probe-lib.ps1"

# 详情
Probe-Url -Url "https://api.phira.cn/chart/39468" -Tag "phira-detail-39468" -Headers @{ "Origin" = "https://example.com" }

# 曲绘：不带 Referer（模拟 App 直接 <img>）
Probe-Url -Url "https://phira.5wyxi.com/files/02af94ee-7f05-4775-985f-f1c8120a4847" -Tag "phira-cover-noref" -Headers @{ "Origin" = "https://example.com" }
# 曲绘：带 phira.moe Referer
Probe-Url -Url "https://phira.5wyxi.com/files/02af94ee-7f05-4775-985f-f1c8120a4847" -Tag "phira-cover-ref" -Headers @{ "Referer" = "https://phira.moe/" }
# 缩略图变体（源码 .thumbnail）
Probe-Url -Url "https://phira.5wyxi.com/files/02af94ee-7f05-4775-985f-f1c8120a4847.thumbnail" -Tag "phira-cover-thumb"

# 谱面整包：Range 取前 1KB，不整包下载
Probe-Url -Url "https://phira.5wyxi.com/files/e515d0da-9921-4f04-b964-865e20610b88" -Tag "phira-file-range" -Headers @{ "Range" = "bytes=0-1023"; "Origin" = "https://example.com" }

# 备用文件主机 api.phira.cn/files
Probe-Url -Url "https://api.phira.cn/files/02af94ee-7f05-4775-985f-f1c8120a4847" -Tag "phira-files-cn" -NoFollow

Flush-Attempts "E:\NINGBeat\tests\probe-out\phira-attempts2.json"
Write-Output "DONE phira batch2"
