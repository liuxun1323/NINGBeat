Set-Location "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat"
$o = & python tests\cuda-diag.py 2>&1
$o | Out-File tests\cuda-diag-raw.txt -Encoding utf8
$o | Select-String -Pattern "EP Error|Fail|failed|cublas|cudnn|PROVIDERS|EXC|missing|Error 126|error" | Select-Object -Last 8 | ForEach-Object { $_.Line } | Out-File tests\cuda-diag.txt -Encoding utf8
