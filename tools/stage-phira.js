'use strict';
/* 把编译好的 Phira 内核（exe + assets）铺到 phira-dist，供 electron-builder 打进 resources/phira */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, '.phira-ref', 'phira-main', 'target', 'release');
const DST = path.join(ROOT, 'phira-dist');

function hashFile(p) {
  const h = crypto.createHash('sha1');
  const stat = fs.statSync(p);
  h.update(String(stat.size));
  h.update(stat.mtime.toISOString());
  return h.digest('hex').slice(0, 16);
}

function main() {
  const exe = path.join(SRC, 'phira-main.exe');
  const assets = path.join(SRC, 'assets');
  if (!fs.existsSync(exe)) throw new Error('缺少编译产物：' + exe);
  if (!fs.existsSync(assets)) throw new Error('缺少 assets：' + assets);

  fs.rmSync(DST, { recursive: true, force: true });
  fs.mkdirSync(DST, { recursive: true });
  fs.copyFileSync(exe, path.join(DST, 'phira-main.exe'));
  fs.cpSync(assets, path.join(DST, 'assets'), { recursive: true });
  // 音块皮肤：默认「霞」（星鹿ELEC，用户 2026-12-02 提供）；NINGBEAT_SKIN_RES=1 时改用 NING 玻璃皮肤（phira-skin/）。
  // 皮肤目录里的 *.ogg 是打击音效，Phira 从 assets 根目录加载，需一并覆盖。
  const skinDir = process.env.NINGBEAT_SKIN_RES === '1' ? path.join(ROOT, 'phira-skin') : path.join(ROOT, 'phira-skin-xia');
  const skinFiles = [];
  if (fs.existsSync(skinDir)) {
    for (const f of fs.readdirSync(skinDir)) {
      const from = path.join(skinDir, f);
      if (!fs.statSync(from).isFile()) continue;
      if (/\.ogg$/i.test(f)) {
        fs.copyFileSync(from, path.join(DST, 'assets', f));
        skinFiles.push(path.join(DST, 'assets', f));
      } else {
        fs.copyFileSync(from, path.join(DST, 'assets', 'respack', f));
        skinFiles.push(path.join(DST, 'assets', 'respack', f));
      }
    }
  }
  // 种子戳 = exe 哈希 + 皮肤/资源目录全部文件（皮肤改了也要重新 seed 到用户目录）
  let seed = hashFile(exe);
  for (const f of skinFiles.sort()) seed += '|' + hashFile(f);
  const skinDst = path.join(DST, 'assets', 'respack');
  if (fs.existsSync(skinDst)) {
    for (const f of fs.readdirSync(skinDst).sort()) {
      const p = path.join(skinDst, f);
      if (skinFiles.includes(p)) continue;
      seed += '|' + hashFile(p);
    }
  }
  fs.writeFileSync(path.join(DST, '.seed'), seed + '\n', 'utf8');

  const size = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, d) => {
    const p = path.join(dir, d.name);
    return sum + (d.isDirectory() ? size(p) : fs.statSync(p).size);
  }, 0);
  console.log('phira-dist ready:', DST, (size(DST) / 1048576).toFixed(1) + ' MB');
}

main();
