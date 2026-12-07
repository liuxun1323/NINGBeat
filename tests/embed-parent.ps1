Add-Type -AssemblyName System.Windows.Forms
$log = "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\tests\embed-parent.log"
"start $(Get-Date)" | Out-File -FilePath $log -Encoding utf8

$form = New-Object System.Windows.Forms.Form
$form.Text = "NING Beat Shell (test)"
$form.ClientSize = New-Object System.Drawing.Size(1280, 720)
$form.BackColor = [System.Drawing.Color]::FromArgb(11, 14, 22)
$form.StartPosition = "CenterScreen"

$title = New-Object System.Windows.Forms.Label
$title.Text = "NING BEAT  ·  SHELL"
$title.ForeColor = [System.Drawing.Color]::FromArgb(94, 200, 255)
$title.Font = New-Object System.Drawing.Font("Segoe UI", 10)
$title.Location = New-Object System.Drawing.Point(14, 8)
$title.AutoSize = $true
$form.Controls.Add($title)

$hint = New-Object System.Windows.Forms.Label
$hint.Text = "Phira judge core embedded below"
$hint.ForeColor = [System.Drawing.Color]::FromArgb(111, 125, 149)
$hint.Font = New-Object System.Drawing.Font("Segoe UI", 8)
$hint.Location = New-Object System.Drawing.Point(14, 692)
$hint.AutoSize = $true
$form.Controls.Add($hint)

$form.Show()
[System.Windows.Forms.Application]::DoEvents()
"form shown handle=$($form.Handle)" | Out-File -FilePath $log -Append -Encoding utf8

$env:NINGBEAT_PARENT_HWND = [string]$form.Handle
$env:NINGBEAT_EMBED_RECT = "0,0,1280,720"
$env:NINGBEAT_SKIN = "1"
$env:NINGBEAT_CHART = "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\.phira-ref\phira-main\target\release\data\charts\custom\whiplash"
$env:NINGBEAT_WINDOW_TITLE = "NING Beat Game"

Start-Process -FilePath "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\.phira-ref\phira-main\target\release\phira-main.exe" -WorkingDirectory "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\.phira-ref\phira-main\target\release"
"child started" | Out-File -FilePath $log -Append -Encoding utf8

$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline -and $form.Visible) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 30
}
Get-Process phira-main -ErrorAction SilentlyContinue | Stop-Process -Force
"done" | Out-File -FilePath $log -Append -Encoding utf8
