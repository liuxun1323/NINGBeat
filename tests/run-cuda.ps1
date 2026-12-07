Set-Location "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat"
$model = "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\models\htdemucs_fp16weights.onnx"
$secs = [int]$args[0]
if (-not $secs) { $secs = 32 }
$job = @{ pcm = "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\tests\synthetic.pcm"; samples = $secs*44100; sr = 44100; model = $model; out = "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\tests\cuda-out.bin"; overlap = 0.35; cuda = $true; gpuMemMB = 8188 } | ConvertTo-Json
$job | Out-File tests\cuda-job.json -Encoding utf8
$t0 = Get-Date
& python desktop-game\demucs-cuda.py tests\cuda-job.json *> tests\cuda-run.txt
$el = ((Get-Date) - $t0).TotalSeconds
"elapsed_total=$el s" | Out-File tests\cuda-run.txt -Append -Encoding utf8
