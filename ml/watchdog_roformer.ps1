# 看门狗：监督 RoFormer 批量分离工人，工人死亡且任务未完时自动重启
$total = 300
$deadline = (Get-Date).AddHours(3)
$log = "E:\NINGBeat\ml\logs\watchdog.log"
function Log($m) { Add-Content -Path $log -Value "$(Get-Date -Format 'HH:mm:ss') $m" }
"watchdog start" | Out-File $log -Encoding utf8
while ((Get-Date) -lt $deadline) {
    $done = (Get-ChildItem "E:\NINGBeat\ml\vocal_targets_roformer" -File -Filter "*.npz" -ErrorAction SilentlyContinue).Count
    if ($done -ge $total - 2) { Log "ALL DONE ($done)"; break }
    $running = Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match "roformer_targets" }
    $shards = @($running | ForEach-Object { if ($_.CommandLine -match "--shard (\d)") { [int]$Matches[1] } })
    if ($shards.Count -lt 3) {
        for ($i = 0; $i -lt 3; $i++) {
            if ($shards -notcontains $i) {
                Log "worker w$i dead (running=$($shards.Count), done=$done) -> restart"
                $env:PYTORCH_CUDA_ALLOC_CONF = "expandable_segments:True"
                Start-Process -FilePath "E:\NINGBeat\.venv\Scripts\python.exe" `
                    -ArgumentList "ml\roformer_targets.py","--shard","$i","--num-shards","3","--limit","$total" `
                    -WorkingDirectory "E:\NINGBeat" `
                    -RedirectStandardOutput "E:\NINGBeat\ml\logs\rof_w$i.log" `
                    -RedirectStandardError "E:\NINGBeat\ml\logs\rof_w$i.err" `
                    -WindowStyle Hidden
                Start-Sleep 15
            }
        }
    }
    Start-Sleep 120
}
"watchdog exit" | Add-Content $log
