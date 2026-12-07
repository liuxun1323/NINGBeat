. "E:\NINGBeat\tests\probe-out\probe-lib.ps1"

# 1) 官网根与候选 v1/v3 路径
Probe-Url -Url "https://phira.moe/" -Tag "phira-moe-root" -NoFollow
Probe-Url -Url "https://phira.moe/api/v1/charts?search=aespa&page=1" -Tag "phira-moe-v1-charts"
Probe-Url -Url "https://phira.moe/api/charts?search=aespa" -Tag "phira-moe-api-charts"
Probe-Url -Url "https://phira.moe/api/v3/chart?page=1" -Tag "phira-moe-v3-chart"

# 2) 源码里出现的真实后端 api.phira.cn
Probe-Url -Url "https://api.phira.cn/chart?pageNum=20&page=1&search=aespa" -Tag "phira-cn-search-aespa" -Headers @{ "Origin" = "https://example.com" }
Probe-Url -Url "https://api.phira.cn/chart?page=1&search=blackpink" -Tag "phira-cn-search-bp"
Probe-Url -Url "https://api.phira.cn/chart/popular?page=1" -Tag "phira-cn-popular"
Probe-Url -Url "https://api.phira.cn/chart?search=" -Tag "phira-cn-search-empty"

# 3) fork 源码里的备用后端
Probe-Url -Url "https://phira.5wyxi.com/chart?page=1&search=aespa" -Tag "phira-5wyxi-search"

Flush-Attempts "E:\NINGBeat\tests\probe-out\phira-attempts.json"
Write-Output "DONE phira batch1"
