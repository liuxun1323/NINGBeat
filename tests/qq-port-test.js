'use strict';
/**
 * QQ 音乐移植模块 Node 自测（契约 2.2）
 * 运行：node E:\NINGBeat\tests\qq-port-test.js
 * 不引入任何 npm 依赖；HTTP 用 node:https，哈希由模块自实现。
 */
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const QQApi = require('../mobile-www/js/qq-api.js');

const RESULT_FILE = path.join(__dirname, 'qq-port-result.txt');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36';

// ---------- 结果收集 ----------
const results = [];
const probeLog = [];

function record(name, pass, detail) {
  const snippet = String(detail == null ? '' : detail).slice(0, 300);
  results.push({ name: name, pass: !!pass, detail: snippet });
  console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + ' | ' + snippet);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function randomSleep() { return sleep(400 + Math.floor(Math.random() * 400)); }

// ---------- HTTP 适配器（串行 + 间隔，避免触发风控） ----------
let queue = Promise.resolve();

function httpAdapter(req) {
  const run = queue.then(async () => {
    await randomSleep();
    return doRequest(req);
  });
  queue = run.catch(() => {});
  return run;
}

function doRequest(req) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(req.url); } catch (e) { return reject(e); }
    const lib = u.protocol === 'http:' ? http : https;
    const headers = Object.assign({ 'User-Agent': UA, Referer: 'https://y.qq.com/' }, req.headers || {});
    const body = req.body || null;
    if (body) headers['Content-Length'] = Buffer.byteLength(body);
    const r = lib.request(u, { method: req.method || 'GET', headers: headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        probeLog.push({ url: u.toString().slice(0, 200), status: res.statusCode, snippet: text.slice(0, 300) });
        resolve({ status: res.statusCode, headers: res.headers, text: text });
      });
    });
    r.setTimeout(10000, () => r.destroy(new Error('Request timeout')));
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

// 对音频直链发 Range 探针
function probeAudioRange(audioUrl) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(audioUrl); } catch (e) { return resolve({ ok: false, reason: 'bad url' }); }
    const lib = u.protocol === 'http:' ? http : https;
    const r = lib.request(u, {
      method: 'GET',
      headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Range: 'bytes=0-1023' }
    }, res => {
      const chunks = [];
      res.on('data', c => { chunks.push(c); if (chunks.length > 1) res.destroy(); });
      res.on('end', () => {
        const ct = String(res.headers['content-type'] || '').toLowerCase();
        resolve({ status: res.statusCode, contentType: ct, bytes: Buffer.concat(chunks).length });
      });
    });
    r.setTimeout(8000, () => r.destroy(new Error('probe timeout')));
    r.on('error', e => resolve({ ok: false, reason: e.message }));
    r.end();
  });
}

function trackBrief(t) {
  if (!t) return 'null';
  return JSON.stringify({
    id: t.id, mid: t.mid, mediaMid: t.mediaMid, qqId: t.qqId, name: t.name,
    artist: t.artist, album: t.album, cover: t.cover, duration: t.duration,
    vip: t.vip, playable: t.playable, fee: t.fee
  });
}

async function main() {
  console.log('=== QQApi port self-test ===');

  // 1. 哈希自验
  const sha1Abc = QQApi._sha1('abc');
  const md5Abc = QQApi._md5('abc');
  record('sha1("abc") 测试向量', sha1Abc === 'a9993e364706816aba3e25717850c26c9cd0d89d', 'got=' + sha1Abc);
  record('md5("abc") 测试向量', md5Abc === '900150983cd24fb0d6963f7d28e17f72', 'got=' + md5Abc);

  // 注入适配器（匿名态，cookie 为空）
  QQApi.setHttp(httpAdapter);
  QQApi.setCookie('');
  QQApi.setUin('');

  // 2. 匿名搜索中文
  let cnTracks = [];
  try {
    cnTracks = await QQApi.search('周杰伦', 1, 10);
  } catch (e) {
    record('匿名搜索 周杰伦 未抛异常', false, '异常: ' + e.message);
  }
  const cnOk = Array.isArray(cnTracks) && cnTracks.length > 0;
  record('匿名搜索 周杰伦 length>0', cnOk, 'count=' + (Array.isArray(cnTracks) ? cnTracks.length : 'N/A'));
  if (cnOk) {
    const first = cnTracks[0];
    record('首条含 mid/name/artist/cover', !!(first.mid && first.name && first.artist && first.cover), trackBrief(first));
    const dur = Number(first.duration);
    record('duration 为合理秒数(60~900)', dur >= 60 && dur <= 900, 'duration=' + dur);
  } else {
    record('首条含 mid/name/artist/cover', false, '无结果，最近响应: ' + JSON.stringify(probeLog.slice(-2)));
    record('duration 为合理秒数(60~900)', false, '无结果');
  }

  // 3. 匿名搜索英文
  let enTracks = [];
  try {
    enTracks = await QQApi.search('whiplash', 1, 10);
  } catch (e) {
    record('匿名搜索 whiplash 未抛异常', false, '异常: ' + e.message);
  }
  record('匿名搜索 whiplash length>0', Array.isArray(enTracks) && enTracks.length > 0,
    'count=' + (Array.isArray(enTracks) ? enTracks.length : 'N/A') + (enTracks[0] ? ' first=' + trackBrief(enTracks[0]) : ''));

  // 4. 离线假 cookie 登录态解析（不需要真登录）
  QQApi.setCookie('uin=o123456; qqmusic_key=ABC; skey=@xyz');
  const loggedIn = QQApi.isLoggedIn();
  const profile = QQApi.getProfile();
  record('假 cookie isLoggedIn()===true', loggedIn === true, 'isLoggedIn=' + loggedIn);
  record('getProfile().uin==="123456"', profile.uin === '123456', 'profile=' + JSON.stringify(profile));
  // 恢复匿名态，继续下面的匿名取流/歌词
  QQApi.clearCookie();

  // 5. 取流（匿名）
  const target = cnTracks[0] || enTracks[0];
  let urlResult = null;
  if (target) {
    try {
      urlResult = await QQApi.songUrl(target);
    } catch (e) {
      record('songUrl 未抛异常', false, '异常: ' + e.message);
    }
    record('songUrl 返回对象含 url 字段', !!urlResult && Object.prototype.hasOwnProperty.call(urlResult, 'url'),
      JSON.stringify(urlResult || {}));
    if (urlResult && !urlResult.url) {
      record('匿名受限状态可读(vip/error 有值)', !!(urlResult.vip || urlResult.error || urlResult.reason),
        'url="" vip=' + urlResult.vip + ' error=' + urlResult.error + ' reason=' + urlResult.reason + ' qqCode=' + urlResult.qqCode);
    } else if (urlResult && urlResult.url) {
      record('匿名取流拿到直链', true, 'url=' + String(urlResult.url).slice(0, 200) + ' quality=' + urlResult.quality);
      const probe = await probeAudioRange(urlResult.url);
      const probeOk = (probe.status === 200 || probe.status === 206) && /^audio\//.test(probe.contentType || '');
      record('Range 探针 200/206 且 Content-Type audio/*', probeOk,
        JSON.stringify(probe));
    }
  } else {
    record('songUrl 目标曲目可用', false, '搜索无结果，跳过取流');
  }

  // 6. 歌词（匿名）
  if (target) {
    let lyric = '';
    try {
      lyric = await QQApi.lyric(target);
    } catch (e) {
      record('lyric 未抛异常', false, '异常: ' + e.message);
    }
    const head = String(lyric || '').slice(0, 120);
    record('lyric 返回 LRC 文本', typeof lyric === 'string', '前120字=' + JSON.stringify(head));
  } else {
    record('lyric 目标曲目可用', false, '搜索无结果，跳过歌词');
  }

  // 7. 写结果文件
  const passCount = results.filter(r => r.pass).length;
  const failCount = results.length - passCount;
  const lines = [];
  lines.push('QQ 音乐移植模块自测结果  ' + new Date().toISOString());
  lines.push('汇总: PASS=' + passCount + ' FAIL=' + failCount + ' 断言数=' + results.length);
  lines.push('');
  results.forEach(r => {
    lines.push((r.pass ? 'PASS' : 'FAIL') + ' | ' + r.name);
    lines.push('    实测: ' + r.detail);
  });
  lines.push('');
  lines.push('--- 适配器原始响应片段（最近 12 条，截断 300 字符） ---');
  probeLog.slice(-12).forEach(p => {
    lines.push('[' + p.status + '] ' + p.url);
    lines.push('    ' + p.snippet);
  });
  fs.writeFileSync(RESULT_FILE, lines.join('\n'), 'utf8');

  console.log('=== 汇总 PASS=' + passCount + ' FAIL=' + failCount + ' ===');
  console.log('结果已写入: ' + RESULT_FILE);
  process.exitCode = failCount > 0 ? 1 : 0;
}

main().catch(e => {
  console.error('测试主流程异常:', e);
  fs.writeFileSync(RESULT_FILE, '测试主流程异常: ' + (e && e.stack || e), 'utf8');
  process.exitCode = 2;
});
