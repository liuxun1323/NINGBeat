@'
NING Beat v1.5.5 补丁包 3：写谱逻辑 v4（曲库谱面风格对齐）
======================================================================

在补丁包 2（人声优先）基础上，把写谱逻辑对齐了曲库热门谱面的设计风格
（以 aespa - Drama 曲库 IN 谱 750 音为参照校准，综合风格相似度 93%）：

  · 长条占比提到约 38%，多为短按长条——"轻点带按"的曲库手感
  · 主体铺在八分音符网格，人声快速经过处插入十六分填花
  · 新增瞬间拖划：填花波浪 + 长休止后的高音尾音（约占 9%）
  · 双押只给整拍重音，比例与曲库谱一致
  · 谱面密度与曲库 IN 谱相当：普通约 2.7 个/秒，困难约 3.5 个/秒

更新后旧谱面缓存自动失效，下次进歌重新生成（第一次会多花几秒）。

包含补丁包 2 的全部内容：内核显示修复 + VocalNet 人声检测模型。

操作步骤
--------
1. 完全退出 NING Beat（托盘图标也要退出）。
2. 打开补丁包里的 resources 文件夹，把内容按同样目录结构复制到游戏安装
   目录的 resources 文件夹里，选择"替换目标中的文件"。
   涉及文件：
      resources\phira\phira-main.exe              内核
      resources\phira\.seed                       内核版本标记（必须一起替换）
      resources\models\vocalnet.onnx              人声检测模型
      resources\app\desktop-game\chartnet-infer.py 写谱脚本
      resources\app\public\game\js\app.js         前端
3. 启动游戏，进歌重新生成谱面试玩。

说明：看不到 .seed 请在"查看"菜单勾选"隐藏的项目"；本补丁不影响游玩记录。
'@ | Set-Content -LiteralPath "E:\NINGBeat\dist\补丁包3-更新说明.txt" -Encoding utf8BOM; $stg = Join-Path $env:TEMP "ningbeat-patch3"; $stgFull = [System.IO.Path]::GetFullPath($stg); if ((Split-Path $stgFull -Leaf) -ne "ningbeat-patch3") { throw "staging path invalid" }; if (Test-Path -LiteralPath $stgFull) { Remove-Item -LiteralPath $stgFull -Recurse -Force }; $res = "E:\NINGBeat\dist\NINGBeat-1.5.5-win64\resources"; foreach($rel in @("phira\phira-main.exe","phira\.seed","models\vocalnet.onnx","app\desktop-game\chartnet-infer.py","app\public\game\js\app.js")){ $dst = Join-Path "$stgFull\resources" $rel; New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null; Copy-Item -LiteralPath (Join-Path $res $rel) -Destination $dst -Force }; Copy-Item -LiteralPath "E:\NINGBeat\dist\补丁包3-更新说明.txt" -Destination "$stgFull\更新说明.txt" -Force; $zip = "E:\NINGBeat\dist\NINGBeat-1.5.5-patch3.zip"; if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }; Compress-Archive -Path "$stgFull\*" -DestinationPath $zip -CompressionLevel Optimal; "patch3: {0:N1} MB" -f ((Get-Item -LiteralPath $zip).Length/1MB); Remove-Item -LiteralPath $stgFull -Recurse -Force