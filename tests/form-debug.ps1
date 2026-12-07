Add-Type -AssemblyName System.Windows.Forms
$log = "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\tests\form-debug.log"
"start $(Get-Date)" | Out-File -FilePath $log -Encoding utf8
$form = New-Object System.Windows.Forms.Form
$form.Text = "NING Beat Shell (test)"
$form.ClientSize = New-Object System.Drawing.Size(1280, 720)
$form.BackColor = [System.Drawing.Color]::FromArgb(11, 14, 22)
$form.StartPosition = "CenterScreen"
"form created" | Out-File -FilePath $log -Append -Encoding utf8
$form.Show()
[System.Windows.Forms.Application]::DoEvents()
"form shown handle=$($form.Handle) visible=$($form.Visible)" | Out-File -FilePath $log -Append -Encoding utf8
Start-Sleep -Seconds 40
"done" | Out-File -FilePath $log -Append -Encoding utf8
