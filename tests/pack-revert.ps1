$ErrorActionPreference = "Stop"
Set-Location "E:\NINGBeat"
$ver = "1.5.1"
"=== build start $(Get-Date -Format HH:mm:ss) ==="
if (Test-Path "dist\win-unpacked") { Remove-Item "dist\win-unpacked" -Recurse -Force }
& node_modules\.bin\electron-builder.cmd --win dir 2>&1 | ForEach-Object { "$_"; Write-Host "$_" }
"=== build exit $LASTEXITCODE $(Get-Date -Format HH:mm:ss) ==="
$dst = "dist\NINGBeat-$ver-win64"
if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
Copy-Item "dist\win-unpacked" $dst -Recurse -Force
"=== copied to $dst $(Get-Date -Format HH:mm:ss) ==="
$zip = "dist\NINGBeat-$ver-win64.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path "$dst\*" -DestinationPath $zip -CompressionLevel Optimal
"=== zip done $(Get-Date -Format HH:mm:ss) size=$([math]::Round((Get-Item $zip).Length/1MB))MB ==="

