$r = @()
try { $r += "where python: " + ((& where.exe python 2>&1) -join ' | ') } catch { $r += "where python: err $_" }
try { $r += "where python3: " + ((& where.exe python3 2>&1) -join ' | ') } catch {}
try { $r += "where py: " + ((& where.exe py 2>&1) -join ' | ') } catch {}
try { $r += "py -0p: " + ((& py -0p 2>&1) -join ' | ') } catch { $r += "py -0p err" }
try { $r += "LOCALAPPDATA Python: " + ((Get-ChildItem "$env:LOCALAPPDATA\Programs\Python" -Directory -ErrorAction SilentlyContinue | ForEach-Object FullName) -join ' | ') } catch {}
try { $r += "C:\Python*: " + ((Get-ChildItem 'C:\Python*' -Directory -ErrorAction SilentlyContinue | ForEach-Object FullName) -join ' | ') } catch {}
try { $r += "conda: " + ((& where.exe conda 2>&1) -join ' | ') } catch {}
try { $r += "uv: " + ((& where.exe uv 2>&1) -join ' | ') } catch {}
try { $r += "python --version: " + ((& python --version 2>&1) -join ' ') } catch {}
try { $r += "python path: " + ((& python -c "import sys; print(sys.executable); print(sys.version)" 2>&1) -join ' | ') } catch {}
$r | Out-File "C:\Users\Administrator\Doubao\chats\2026-12-01\new-chat-1\MRBeat\tests\py.txt" -Encoding utf8
