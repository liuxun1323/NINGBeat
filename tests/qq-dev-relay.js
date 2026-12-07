/* =====================================================================
   qq-dev-relay.js — 桌面截图/自测用本地代理（不打包进 APK）。
   起法：node E:\NINGBeat\tests\qq-dev-relay.js 8899
   - 静态根：E:\NINGBeat\mobile-www
   - /__qq?u=<url>&h=<b64 JSON headers>  代理到目标 https，带 QQ Referer/UA，
     回包加 Access-Control-Allow-Origin: *，正文原样流式返回。
   仅用于 Edge headless 截图；手机端走 NbNative.httpFetch，不经此脚本。
   ===================================================================== */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = parseInt(process.argv[2] || '8899', 10);
const STATIC_ROOT = path.join(__dirname, '..', 'mobile-www');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2'
};

function sendCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
}

function serveStatic(req, res) {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.normalize(path.join(STATIC_ROOT, urlPath));
  if (!filePath.startsWith(STATIC_ROOT)) { res.writeHead(403); res.end(); return; }
  fs.readFile(filePath, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(buf);
  });
}

function proxyQq(req, res) {
  const parsed = new URL(req.url, 'http://127.0.0.1');
  const target = parsed.searchParams.get('u');
  const hB64 = parsed.searchParams.get('h') || '';

  let targetUrl;
  try { targetUrl = new URL(target); } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    sendCors(res);
    res.end(JSON.stringify({ error: 'invalid url' }));
    return;
  }
  if (!/^https?:$/.test(targetUrl.protocol)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    sendCors(res);
    res.end(JSON.stringify({ error: 'only http/https allowed' }));
    return;
  }

  let headers = {};
  try {
    if (hB64) headers = JSON.parse(Buffer.from(hB64, 'base64').toString('utf-8')) || {};
  } catch (e) { headers = {}; }

  headers['Referer'] = headers['Referer'] || 'https://y.qq.com/';
  headers['User-Agent'] = headers['User-Agent'] ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  delete headers['Host'];

  const lib = targetUrl.protocol === 'https:' ? https : http;
  const upstream = lib.request(targetUrl, {
    method: req.method || 'GET',
    headers: headers
  }, (up) => {
    sendCors(res);
    res.writeHead(up.statusCode || 502, {
      'Content-Type': up.headers['content-type'] || 'text/plain; charset=utf-8'
    });
    up.pipe(res);
  });
  upstream.on('error', (e) => {
    sendCors(res);
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: e.message }));
  });
  upstream.setTimeout(15000, () => { upstream.destroy(); });

  // 收集请求体并转发（musics.fcg 搜索为 POST JSON）
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (chunks.length) upstream.write(Buffer.concat(chunks));
    upstream.end();
  });
}

const server = http.createServer((req, res) => {
  sendCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  if (req.url.startsWith('/__qq')) { proxyQq(req, res); return; }
  serveStatic(req, res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('[qq-dev-relay] http://127.0.0.1:' + PORT + '/index.html');
});
