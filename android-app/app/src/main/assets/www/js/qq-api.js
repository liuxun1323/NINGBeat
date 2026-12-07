/*!
 * N.I.N.G. Beat — QQ 音乐页面侧接入模块（纯浏览器 JS，UMD）
 *
 * 移植自桌面端 server.js（只读参考，未改动）。协议参数 / header / 签名算法 /
 * 字段映射与桌面端保持一致；唯一外部依赖是宿主注入的 setHttp 适配器。
 *
 * 公开接口（契约 v1 第 1 节）：
 *   setHttp(fn) / setCookie(cookieStr) / setUin(uin) /
 *   isLoggedIn() / getProfile() / clearCookie() /
 *   search(keywords, page, limit) / songUrl(track) / lyric(track)
 *
 * 本文件禁止出现：require / process / fs / Node crypto。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.QQApi = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ------------------------------------------------------------------
  // 常量（与 server.js 逐字对齐）
  // ------------------------------------------------------------------
  var QQ_MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
  var QQ_SMARTBOX_URL = 'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg';
  var QQ_LEGACY_LYRIC_URL = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg';
  var QQ_MUSICS_URL = 'https://u.y.qq.com/cgi-bin/musics.fcg';
  var QQ_REFERER = 'https://y.qq.com/';
  var QQ_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  var QQ_SEARCH_UA = 'QQMusic 14090508(android 12)';

  var QQ_QUALITY_CANDIDATE_TEMPLATES = [
    { prefix: 'RS01', ext: '.flac', level: 'hires', label: 'Hi-Res FLAC' },
    { prefix: 'F000', ext: '.flac', level: 'lossless', label: '无损 FLAC' },
    { prefix: 'M800', ext: '.mp3', level: 'exhigh', label: '320k MP3' },
    { prefix: 'M500', ext: '.mp3', level: 'standard', label: '128k MP3' },
    { prefix: 'C400', ext: '.m4a', level: 'aac', label: 'AAC/M4A' }
  ];

  // ------------------------------------------------------------------
  // 内部状态
  // ------------------------------------------------------------------
  var httpFn = null;
  var cookieStr = '';
  var uinOverride = '';

  // ------------------------------------------------------------------
  // 纯 JS 哈希：UTF-8 字符串 -> hex
  // ------------------------------------------------------------------
  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(String(str || '')));
    }
    var enc = encodeURIComponent(String(str || ''));
    var bytes = [];
    for (var i = 0; i < enc.length; i++) {
      var ch = enc[i];
      if (ch === '%') {
        bytes.push(parseInt(enc.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(ch.charCodeAt(0));
      }
    }
    return bytes;
  }

  function rotl32(x, n) {
    return ((x << n) | (x >>> (32 - n))) >>> 0;
  }

  function sha1Hex(input) {
    var bytes = utf8Bytes(input);
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var hi = Math.floor(bitLen / 0x100000000);
    var lo = bitLen >>> 0;
    bytes.push((hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff);
    bytes.push((lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);

    var H = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    var w = new Array(80);

    for (var block = 0; block < bytes.length; block += 64) {
      for (var i = 0; i < 16; i++) {
        var j = block + i * 4;
        w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (var k = 16; k < 80; k++) {
        w[k] = rotl32(w[k - 3] ^ w[k - 8] ^ w[k - 14] ^ w[k - 16], 1);
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4];
      for (var t = 0; t < 80; t++) {
        var f, kk;
        if (t < 20) { f = (b & c) | (~b & d); kk = 0x5a827999; }
        else if (t < 40) { f = b ^ c ^ d; kk = 0x6ed9eba1; }
        else if (t < 60) { f = (b & c) | (b & d) | (c & d); kk = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; kk = 0xca62c1d6; }
        var tmp = (rotl32(a, 5) + f + e + kk + w[t]) >>> 0;
        e = d; d = c; c = rotl32(b, 30); b = a; a = tmp;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0;
      H[3] = (H[3] + d) >>> 0; H[4] = (H[4] + e) >>> 0;
    }

    function toHex(n) {
      var s = n.toString(16);
      while (s.length < 8) s = '0' + s;
      return s;
    }
    return H.map(toHex).join('');
  }

  var MD5_K = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee,
    0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
    0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa,
    0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
    0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
    0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05,
    0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039,
    0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
    0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
  ];
  var MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];

  function md5Hex(input) {
    var bytes = utf8Bytes(input);
    var origLen = bytes.length;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var bitLen = origLen * 8;
    bytes.push(bitLen & 0xff, (bitLen >>> 8) & 0xff, (bitLen >>> 16) & 0xff, (bitLen >>> 24) & 0xff, 0, 0, 0, 0);

    var A = 0x67452301, B = 0xefcdab89, C = 0x98badcfe, D = 0x10325476;
    var M = new Array(16);

    for (var block = 0; block < bytes.length; block += 64) {
      for (var i = 0; i < 16; i++) {
        var j = block + i * 4;
        M[i] = (bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16) | (bytes[j + 3] << 24)) >>> 0;
      }
      var a = A, b = B, c = C, d = D;
      for (var t = 0; t < 64; t++) {
        var f, g;
        if (t < 16) { f = (b & c) | (~b & d); g = t; }
        else if (t < 32) { f = (d & b) | (~d & c); g = (5 * t + 1) % 16; }
        else if (t < 48) { f = b ^ c ^ d; g = (3 * t + 5) % 16; }
        else { f = c ^ (b | ~d); g = (7 * t) % 16; }
        f = (f + a + MD5_K[t] + M[g]) >>> 0;
        a = d; d = c; c = b;
        b = (b + rotl32(f, MD5_S[t])) >>> 0;
      }
      A = (A + a) >>> 0; B = (B + b) >>> 0; C = (C + c) >>> 0; D = (D + d) >>> 0;
    }

    function leHex(n) {
      var out = '';
      for (var i = 0; i < 4; i++) {
        var v = (n >>> (i * 8)) & 0xff;
        out += (v < 16 ? '0' : '') + v.toString(16);
      }
      return out;
    }
    return leHex(A) + leHex(B) + leHex(C) + leHex(D);
  }

  // ------------------------------------------------------------------
  // Cookie 解析（移植自 server.js 1105–1238，去掉 Node Buffer 依赖）
  // ------------------------------------------------------------------
  function parseCookieString(cookieText) {
    var out = {};
    String(cookieText || '').split(';').forEach(function (part) {
      var raw = String(part || '').trim();
      if (!raw) return;
      var idx = raw.indexOf('=');
      if (idx <= 0) return;
      var key = raw.slice(0, idx).trim();
      var value = raw.slice(idx + 1).trim();
      if (key) out[key] = value;
    });
    return out;
  }

  function serializeCookieObject(obj) {
    return Object.keys(obj || {})
      .filter(function (k) { return obj[k] != null && String(obj[k]) !== ''; })
      .map(function (k) { return k + '=' + String(obj[k]); })
      .join('; ');
  }

  function normalizeQQUin(raw) {
    var digits = String(raw || '').replace(/\D/g, '');
    return digits.replace(/^0+/, '') || digits;
  }

  function qqCookieObject() {
    return parseCookieString(cookieStr);
  }

  function qqCookieUin(obj) {
    obj = obj || qqCookieObject();
    var isWechat = !!obj.wxopenid || Number(obj.login_type) === 2;
    var raw = isWechat ? (obj.wxuin || obj.uin || obj.p_uin) : (obj.uin || obj.qqmusic_uin || obj.wxuin || obj.p_uin);
    var uin = normalizeQQUin(raw);
    if (!uin) uin = normalizeQQUin(uinOverride);
    return uin;
  }

  function qqCookieMusicKey(obj) {
    obj = obj || qqCookieObject();
    return obj.qm_keyst || obj.qqmusic_key || obj.music_key || obj.p_skey || obj.skey ||
      obj.psrf_qqaccess_token || obj.psrf_qqrefresh_token || obj.wxrefresh_token || obj.wxskey || '';
  }

  function qqCookiePlaybackKey(obj) {
    obj = obj || qqCookieObject();
    return obj.qm_keyst || obj.qqmusic_key || obj.music_key || obj.wxskey || '';
  }

  function decodeBytesUtf8(bytes) {
    try {
      if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
    } catch (e) {}
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(s));
  }

  function decodeQQCookieValue(value) {
    var raw = String(value || '').trim();
    if (!raw) return '';
    var candidates = [raw];
    if (/^(?:[0-9a-fA-F]{2}){2,}$/.test(raw)) {
      try {
        var hexBytes = [];
        for (var h = 0; h < raw.length; h += 2) hexBytes.push(parseInt(raw.slice(h, h + 2), 16));
        var decodedHex = decodeBytesUtf8(hexBytes).trim();
        if (decodedHex && /[^\x20-\x7e]/.test(decodedHex)) candidates.push(decodedHex);
      } catch (e) {}
    }
    var plusSafe = raw.replace(/\+/g, '%20');
    try { candidates.push(decodeURIComponent(plusSafe).trim()); } catch (e) {}

    var percentBytes = [];
    var hasPercentBytes = false;
    for (var i = 0; i < plusSafe.length; i += 1) {
      var ch = plusSafe[i];
      var hex = plusSafe.slice(i + 1, i + 3);
      if (ch === '%' && /^[0-9a-fA-F]{2}$/.test(hex)) {
        percentBytes.push(parseInt(hex, 16));
        hasPercentBytes = true;
        i += 2;
      } else {
        var text = ch === '+' ? ' ' : ch;
        for (var b = 0; b < text.length; b++) percentBytes.push(text.charCodeAt(b));
      }
    }
    if (hasPercentBytes && percentBytes.length) {
      try { candidates.push(decodeBytesUtf8(percentBytes).trim()); } catch (e) {}
    }
    for (var c = candidates.slice(), ci = 0; ci < c.length; ci++) {
      var item = c[ci];
      if (!item) continue;
      if (/\\u[0-9a-fA-F]{4}/.test(item)) {
        try {
          candidates.push(JSON.parse('"' + item.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\\\\u/g, '\\u') + '"').trim());
        } catch (e) {}
      }
    }
    function score(text) {
      text = String(text || '').trim();
      if (!text) return 1e9;
      var s = 0;
      s += (text.match(/\uFFFD/g) || []).length * 80;
      s += (text.match(/%[0-9a-fA-F]{2}/g) || []).length * 10;
      s += (text.match(/\\u[0-9a-fA-F]{4}/g) || []).length * 8;
      s += (text.match(/[ÃÂ]/g) || []).length * 34;
      s += (text.match(/[\u0080-\u009f]/g) || []).length * 42;
      s += (text.match(/[\x00-\x08\x0e-\x1f\x7f]/g) || []).length * 50;
      s -= (text.match(/[\u4e00-\u9fff]/g) || []).length * 2;
      return s + Math.min(text.length, 80) * 0.02;
    }
    return candidates.filter(Boolean).sort(function (a, b) { return score(a) - score(b); })[0].trim();
  }

  function qqCookieNickname(obj, uin) {
    obj = obj || qqCookieObject();
    uin = normalizeQQUin(uin || qqCookieUin(obj));
    var padded = uin ? '0' + uin : '';
    var keys = [
      uin && ('ptnick_' + uin),
      padded && ('ptnick_' + padded),
      'ptnick', 'nick', 'nickname', 'qq_nickname'
    ].filter(Boolean);
    for (var i = 0; i < keys.length; i++) {
      if (obj[keys[i]]) {
        var nick = decodeQQCookieValue(obj[keys[i]]);
        if (nick) return nick;
      }
    }
    var ptnickKey = Object.keys(obj).find(function (key) { return /^ptnick_/i.test(key) && obj[key]; });
    return ptnickKey ? decodeQQCookieValue(obj[ptnickKey]) : '';
  }

  // ------------------------------------------------------------------
  // HTTP 适配层：一切请求走注入的 httpFn
  // ------------------------------------------------------------------
  function defaultHeaders(extra) {
    var h = { Referer: QQ_REFERER, 'User-Agent': QQ_UA };
    if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }

  async function requestText(url, opts, body) {
    opts = opts || {};
    if (typeof httpFn !== 'function') throw new Error('QQApi http adapter not injected');
    var headers = defaultHeaders(opts.headers);
    if (opts.cookie !== false && cookieStr) headers.Cookie = cookieStr;
    var resp = await httpFn({ url: url, method: opts.method || 'GET', headers: headers, body: body || null });
    if (!resp) throw new Error('QQApi empty response');
    var status = Number(resp.status) || 0;
    if (status >= 400) {
      var err = new Error('HTTP ' + status);
      err.statusCode = status;
      err.body = String(resp.text || '');
      throw err;
    }
    return String(resp.text == null ? '' : resp.text);
  }

  function parseJSONText(text) {
    var raw = String(text || '').trim();
    var json = raw.replace(/^callback\(([\s\S]*)\);?$/, '$1');
    return JSON.parse(json);
  }

  async function qqMusicRequest(payload, opts) {
    opts = opts || {};
    var body = JSON.stringify(payload);
    var headers = defaultHeaders({
      'Content-Type': 'application/json;charset=UTF-8'
    });
    if (opts.cookie && cookieStr) headers.Cookie = cookieStr;
    var text = await requestText(QQ_MUSICU_URL, { method: 'POST', headers: headers, cookie: opts.cookie !== false }, body);
    return parseJSONText(text);
  }

  async function qqGetJSON(targetUrl, params, opts) {
    opts = opts || {};
    var u = new URL(targetUrl);
    Object.keys(params || {}).forEach(function (k) {
      if (params[k] != null) u.searchParams.set(k, String(params[k]));
    });
    var headers = defaultHeaders(opts.headers);
    if (opts.cookie !== false && cookieStr) headers.Cookie = cookieStr;
    var text = await requestText(u.toString(), { headers: headers });
    return parseJSONText(text);
  }

  // ------------------------------------------------------------------
  // 映射器（移植自 server.js 3325–3397）
  // ------------------------------------------------------------------
  function qqAlbumCover(albumMid, size) {
    if (!albumMid) return '';
    var px = size || 300;
    return 'https://y.qq.com/music/photo_new/T002R' + px + 'x' + px + 'M000' + albumMid + '.jpg?max_age=2592000';
  }

  function mapQQArtists(raw) {
    return (raw || [])
      .map(function (a) {
        return { id: a && a.id, mid: a && a.mid, name: (a && (a.name || a.title)) || '' };
      })
      .filter(function (a) { return a.name; });
  }

  function mapQQTrack(track, fallback) {
    track = track || {};
    fallback = fallback || {};
    var album = track.album || {};
    var artists = mapQQArtists(track.singer || []);
    var mid = track.mid || fallback.mid || fallback.songmid || '';
    var albumMid = album.mid || album.pmid || '';
    var fee = track.pay && Number(track.pay.pay_play) ? 1 : 0;
    var intervalSec = Number(track.interval) || 0;
    var qqIdRaw = track.id || fallback.qqId || fallback.id || '';
    var qqId = /^\d+$/.test(String(qqIdRaw)) ? Number(qqIdRaw) : qqIdRaw;
    return {
      id: mid,
      mid: mid,
      mediaMid: (track.file && track.file.media_mid) || fallback.mediaMid || mid,
      qqId: qqId,
      name: track.name || track.title || fallback.name || '',
      artist: artists.map(function (a) { return a.name; }).join(' / ') || fallback.artist || '',
      artists: artists.length ? artists : (fallback.artists || []),
      album: album.name || album.title || fallback.album || '',
      albumMid: albumMid,
      cover: qqAlbumCover(albumMid, 300) || fallback.cover || '',
      duration: intervalSec, // 契约 Track 以秒为单位
      fee: fee,
      vip: fee > 0,
      playable: !!(mid || track.id)
    };
  }

  function mapQQSmartSong(item) {
    item = item || {};
    var mid = item.mid || item.songmid || item.id || '';
    return {
      id: mid,
      mid: mid,
      mediaMid: mid,
      qqId: item.id || item.docid || '',
      name: item.name || item.title || '',
      artist: item.singer || '',
      album: '',
      cover: '',
      duration: 0,
      fee: 0,
      vip: false,
      playable: !!mid
    };
  }

  // ------------------------------------------------------------------
  // 搜索：签名 / full search / smartbox 兜底 / 详情补全
  // ------------------------------------------------------------------
  function bytesToBase64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function qqSearchSign(text) {
    var hash = sha1Hex(text);
    var part1 = [23, 14, 6, 36, 16, 40, 7, 19].map(function (index) { return hash[index]; }).join('');
    var part2 = [16, 1, 32, 12, 19, 27, 8, 5].map(function (index) { return hash[index]; }).join('');
    var scramble = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];
    var bytes = scramble.map(function (value, index) { return value ^ parseInt(hash.slice(index * 2, index * 2 + 2), 16); });
    var middle = bytesToBase64(bytes).replace(/[\\/+=]/g, '');
    return ('zzc' + part1 + middle + part2).toLowerCase();
  }

  async function qqFullSongSearch(keywords, limit, offset) {
    limit = Math.max(1, Math.min(30, Number(limit) || 12));
    offset = Math.max(0, Number(offset) || 0);
    var pageNumber = Math.floor(offset / limit) + 1;
    var payload = {
      comm: {
        ct: '11', cv: '14090508', v: '14090508', tmeAppID: 'qqmusic',
        phonetype: 'EBG-AN10', os_ver: '12', OpenUDID: '0', QIMEI36: '0',
        udid: '0', chid: '0', aid: '0', oaid: '0', taid: '0', tid: '0',
        wid: '0', uid: '0', sid: '0', modeSwitch: '6', teenMode: '0',
        ui_mode: '2', nettype: '1020'
      },
      req: {
        module: 'music.search.SearchCgiService',
        method: 'DoSearchForQQMusicMobile',
        param: {
          search_type: 0,
          searchid: String(Date.now()) + String(Math.random()).slice(2, 8),
          query: keywords,
          page_num: pageNumber,
          num_per_page: limit,
          highlight: 0,
          nqc_flag: 0,
          multi_zhida: 0,
          cat: 2,
          grp: 1,
          sin: offset,
          sem: 0
        }
      }
    };
    var bodyText = JSON.stringify(payload);
    var json = await requestText(QQ_MUSICS_URL + '?sign=' + qqSearchSign(bodyText), {
      method: 'POST',
      headers: {
        'User-Agent': QQ_SEARCH_UA,
        'Content-Type': 'application/json'
      }
    }, bodyText).then(parseJSONText);
    var data = json && json.req && json.req.data;
    var body = data && (data.body || data);
    var items = body && (body.item_song || (body.song && body.song.list) || body.list);
    return (Array.isArray(items) ? items : [])
      .map(function (item) {
        return mapQQTrack(item && (item.track_info || item.songInfo || item.songinfo || item.song) || item, {});
      })
      .filter(function (song) { return song && song.name && (song.mid || song.id); });
  }

  async function qqSmartboxSearch(keywords, limit) {
    var u = new URL(QQ_SMARTBOX_URL);
    u.searchParams.set('format', 'json');
    u.searchParams.set('key', keywords);
    u.searchParams.set('g_tk', '5381');
    u.searchParams.set('loginUin', '0');
    u.searchParams.set('hostUin', '0');
    u.searchParams.set('inCharset', 'utf8');
    u.searchParams.set('outCharset', 'utf-8');
    u.searchParams.set('notice', '0');
    u.searchParams.set('platform', 'yqq.json');
    u.searchParams.set('needNewCode', '0');
    var text = await requestText(u.toString(), { headers: defaultHeaders() });
    var json = parseJSONText(text);
    var items = json && json.data && json.data.song && json.data.song.itemlist;
    return (Array.isArray(items) ? items : [])
      .slice(0, Math.max(1, Math.min(limit || 6, 10)))
      .map(mapQQSmartSong);
  }

  async function qqSongDetail(mid, fallback) {
    if (!mid) return fallback;
    var json = await qqMusicRequest({
      comm: { ct: 24, cv: 0 },
      songinfo: {
        module: 'music.pf_song_detail_svr',
        method: 'get_song_detail_yqq',
        param: { song_mid: mid }
      }
    });
    var data = json && json.songinfo && json.songinfo.data;
    return mapQQTrack(data && data.track_info, fallback);
  }

  // ------------------------------------------------------------------
  // 取流：vkey（移植自 server.js 3705–3811；字节级探针留给宿主/原生代理）
  // ------------------------------------------------------------------
  function truthyQQPlaybackHint(value) {
    var text = String(value == null ? '' : value).trim().toLowerCase();
    return value === true || text === '1' || text === 'true' || text === 'yes' || text === 'vip';
  }

  function qqPlaybackMemberHints(hints) {
    hints = hints || {};
    var fee = Number(hints.fee || hints.Fee || 0) || 0;
    var privilege = Number(hints.privilege || hints.Privilege || hints.mediaPrivilege || hints.media_privilege || 0) || 0;
    return !!(
      truthyQQPlaybackHint(hints.vipRequired) ||
      truthyQQPlaybackHint(hints.needVip) ||
      truthyQQPlaybackHint(hints.onlyVipPlayable) ||
      truthyQQPlaybackHint(hints.only_vip_playable) ||
      fee > 0 ||
      privilege >= 9
    );
  }

  function normalizeQualityPreference(value) {
    var raw = String(value || '').toLowerCase().trim();
    if (['jymaster', 'master', 'studio', 'svip'].includes(raw)) return 'jymaster';
    if (['hires', 'hi-res', 'highres', 'zhenyin', 'spatial'].includes(raw)) return 'hires';
    if (['lossless', 'flac', 'sq'].includes(raw)) return 'lossless';
    if (['exhigh', 'high', '320', '320k', 'hq'].includes(raw)) return 'exhigh';
    if (['standard', 'normal', '128', '128k', 'std'].includes(raw)) return 'standard';
    return 'hires';
  }

  function qualityCandidatesFrom(target, candidates) {
    target = normalizeQualityPreference(target);
    var start = candidates.findIndex(function (item) { return item.level === target; });
    if (start < 0) start = 0;
    return candidates.slice(start);
  }

  function classifyQQPlaybackRestriction(info, session) {
    var hasSession = typeof session === 'object' ? !!session.hasSession : !!session;
    var hasPlaybackKey = typeof session === 'object' ? !!session.hasPlaybackKey : hasSession;
    var rawMsg = String((info && (info.msg || info.tips || info.errmsg || info.message)) || '').trim();
    var code = Number((info && (info.result || info.code || info.errtype)) || 0);
    var lower = rawMsg.toLowerCase();
    if (!hasSession) {
      return { category: 'login_required', message: '需要登录 QQ 音乐后才能获取播放地址', code: code, rawMessage: rawMsg };
    }
    if (!hasPlaybackKey && code === 104003) {
      return { category: 'login_required', message: '缺少播放授权，请重新完成 QQ 音乐授权登录', code: code, rawMessage: rawMsg };
    }
    if (code === 104003) {
      return { category: 'copyright_unavailable', message: 'QQ 音乐没有返回播放地址，通常是版权或会员限制', code: code, rawMessage: rawMsg };
    }
    if (/vip|会员|付费|购买|数字专辑|专辑|pay/.test(lower + rawMsg)) {
      return { category: 'paid_required', message: '需要 QQ 音乐会员、购买或数字专辑权限', code: code, rawMessage: rawMsg };
    }
    if (code && code !== 0) {
      return { category: 'copyright_unavailable', message: rawMsg || '版权暂不可播或仅官方客户端可播', code: code, rawMessage: rawMsg };
    }
    return { category: 'url_unavailable', message: 'QQ 音乐没有返回播放地址，可能受版权、会员或官方客户端限制', code: code, rawMessage: rawMsg };
  }

  async function handleQQSongUrl(mid, mediaMid, qualityPreference, playbackHints) {
    var songmid = String(mid || '').trim();
    if (!songmid) return { url: '', quality: '', trial: false, vip: false, error: 'MISSING_MID', message: 'Missing QQ song mid' };
    var guid = String(10000000 + Math.floor(Math.random() * 90000000));
    var cookieObj = qqCookieObject();
    var uin = qqCookieUin(cookieObj) || '0';
    var playbackKey = qqCookiePlaybackKey(cookieObj);
    var musicKey = playbackKey;
    var fileMediaMid = String(mediaMid || '').trim();
    var requestedQuality = normalizeQualityPreference(qualityPreference);
    var memberTrackHint = qqPlaybackMemberHints(playbackHints);
    var hasQQPlaybackSession = !!(uin && uin !== '0' && musicKey);

    var mediaIds = [];
    if (fileMediaMid) mediaIds.push(fileMediaMid);
    if (songmid && mediaIds.indexOf(songmid) < 0) mediaIds.push(songmid);
    var fileCandidates = mediaIds.flatMap(function (mediaId) {
      return qualityCandidatesFrom(requestedQuality, QQ_QUALITY_CANDIDATE_TEMPLATES)
        .map(function (item) { return Object.assign({}, item, { mediaId: mediaId, filename: item.prefix + mediaId + item.ext }); });
    });
    var filenames = fileCandidates.map(function (item) { return item.filename; });
    var param = {
      guid: guid,
      songmid: filenames.length ? filenames.map(function () { return songmid; }) : [songmid],
      songtype: filenames.length ? filenames.map(function () { return 0; }) : [0],
      uin: uin,
      loginflag: 1,
      platform: '20'
    };
    if (filenames.length) param.filename = filenames;
    var comm = { uin: uin, format: 'json', ct: musicKey ? 19 : 24, cv: 0 };
    if (musicKey) comm.authst = musicKey;

    var json = await qqMusicRequest({
      comm: comm,
      req_0: {
        module: 'vkey.GetVkeyServer',
        method: 'CgiGetVkey',
        param: param
      }
    }, { cookie: true });

    var data = json && json.req_0 && json.req_0.data;
    var infos = (data && Array.isArray(data.midurlinfo)) ? data.midurlinfo : [];
    var purlInfos = infos.filter(function (item) { return item && item.purl; });
    var sips = (data && Array.isArray(data.sip) && data.sip.length ? data.sip : ['https://ws.stream.qqmusic.qq.com/']).filter(Boolean);

    if (purlInfos.length) {
      var info = purlInfos[0];
      var candidateUrl = String(sips[0] || '') + String(info.purl || '');
      var fileMeta = fileCandidates.find(function (item) { return item.filename === info.filename; }) || {};
      return {
        url: candidateUrl,
        quality: fileMeta.label || info.filename || '',
        trial: false,
        playable: true,
        loggedIn: hasQQPlaybackSession,
        playbackKeyReady: !!(uin && playbackKey),
        vip: memberTrackHint,
        level: fileMeta.level || info.filename || '',
        filename: info.filename || ''
      };
    }

    var restriction = classifyQQPlaybackRestriction(infos[0], {
      hasSession: !!(uin && musicKey),
      hasPlaybackKey: !!(uin && playbackKey)
    });
    var vipBlocked = memberTrackHint || restriction.category === 'paid_required' || restriction.category === 'login_required';
    return {
      url: '',
      quality: '',
      trial: false,
      playable: false,
      vip: vipBlocked,
      loggedIn: hasQQPlaybackSession,
      playbackKeyReady: !!(uin && playbackKey),
      error: restriction.message,
      reason: restriction.category,
      message: restriction.message,
      qqCode: infos[0] && (infos[0].result || infos[0].code || infos[0].errtype),
      rawMessage: infos[0] && (infos[0].msg || infos[0].tips || infos[0].errmsg || ''),
      tried: fileCandidates.map(function (item) { return item.label + ' · ' + item.filename; }),
      requestedQuality: requestedQuality
    };
  }

  // ------------------------------------------------------------------
  // 歌词（移植自 server.js 3884–3976）
  // ------------------------------------------------------------------
  function decodeHtmlEntities(text) {
    return String(text || '')
      .replace(/&#x([0-9a-f]+);/gi, function (_, hex) { return String.fromCharCode(parseInt(hex, 16)); })
      .replace(/&#(\d+);/g, function (_, dec) { return String.fromCharCode(parseInt(dec, 10)); })
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/&nbsp;/g, ' ');
  }

  function decodeQQLyricText(text) {
    var raw = decodeHtmlEntities(String(text || '').trim());
    if (!raw) return '';
    var compact = raw.replace(/\s+/g, '');
    var looksBase64 = compact.length >= 8 && compact.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(compact);
    if (looksBase64 && !/^\s*\[/.test(raw)) {
      try {
        var decoded = decodeBase64Utf8(compact).replace(/^\uFEFF/, '');
        if (decoded && (decoded.includes('[') || /[\u4e00-\u9fa5]/.test(decoded))) raw = decoded;
      } catch (e) {}
    }
    return decodeHtmlEntities(raw).replace(/\r\n/g, '\n').trim();
  }

  function decodeBase64Utf8(b64) {
    if (typeof atob !== 'undefined') {
      var bin = atob(b64);
      var bytes = [];
      for (var i = 0; i < bin.length; i++) bytes.push(bin.charCodeAt(i));
      return decodeBytesUtf8(bytes);
    }
    return '';
  }

  function normalizeQQSongId(id, mid) {
    var s = String(id || '').trim();
    if (!s || !/^\d+$/.test(s)) return 0;
    if (mid && s === String(mid).trim()) return 0;
    return Number(s);
  }

  async function handleQQLyric(mid, id) {
    var songMID = String(mid || '').trim();
    var songID = normalizeQQSongId(id, songMID);
    if (!songMID && !songID) return '';

    var lyricText = '';
    try {
      var param = {};
      if (songMID) param.songMID = songMID;
      if (songID) param.songID = songID;
      var json = await qqMusicRequest({
        comm: { ct: 24, cv: 0 },
        lyric: {
          module: 'music.musichallSong.PlayLyricInfo',
          method: 'GetPlayLyricInfo',
          param: param
        }
      }, { cookie: true });
      var data = json && json.lyric && json.lyric.data;
      lyricText = decodeQQLyricText(data && data.lyric);
    } catch (e) {
      lyricText = '';
    }

    if (!lyricText && songMID) {
      try {
        var body = await qqGetJSON(QQ_LEGACY_LYRIC_URL, {
          songmid: songMID,
          songtype: '0',
          format: 'json',
          nobase64: '1',
          g_tk: '5381',
          loginUin: qqCookieUin() || '0',
          hostUin: '0',
          inCharset: 'utf8',
          outCharset: 'utf-8',
          notice: '0',
          platform: 'yqq.json',
          needNewCode: '0'
        }, { headers: { Referer: 'https://y.qq.com/portal/player.html' } });
        lyricText = decodeQQLyricText(body && body.lyric);
      } catch (e) {
        lyricText = '';
      }
    }
    return lyricText;
  }

  // ------------------------------------------------------------------
  // 公开接口（契约第 1 节）
  // ------------------------------------------------------------------
  var QQApi = {
    // —— 注入 ——
    setHttp: function (fn) { httpFn = typeof fn === 'function' ? fn : null; },
    setCookie: function (cookieText) { cookieStr = String(cookieText || ''); },
    setUin: function (uin) { uinOverride = String(uin || ''); },

    // —— 状态 ——
    isLoggedIn: function () {
      var obj = qqCookieObject();
      var uin = qqCookieUin(obj);
      var key = qqCookieMusicKey(obj);
      return !!(uin && key);
    },
    getProfile: function () {
      var obj = qqCookieObject();
      var uin = qqCookieUin(obj);
      var nickname = qqCookieNickname(obj, uin);
      return { uin: uin, nickname: nickname };
    },
    clearCookie: function () {
      cookieStr = '';
      uinOverride = '';
    },

    // —— 业务 ——
    search: async function (keywords, page, limit) {
      var kw = String(keywords || '').trim();
      if (!kw) return [];
      limit = Math.max(1, Math.min(30, Number(limit) || 20));
      page = Math.max(1, Number(page) || 1);
      var offset = (page - 1) * limit;

      var base = [];
      try {
        base = await qqFullSongSearch(kw, limit, offset);
      } catch (err) {
        base = [];
      }
      if (!base.length && offset === 0) {
        try { base = await qqSmartboxSearch(kw, limit); } catch (e) { base = []; }
      }
      if (!base.length) return [];

      // 详情补全：为控制请求数量，仅补全前 8 条；失败逐条降级回搜索结果
      var enrichCount = Math.min(base.length, 8);
      var detailed = await Promise.all(base.map(async function (item, idx) {
        if (idx >= enrichCount) return item;
        try { return await qqSongDetail(item.mid, item); } catch (e) { return item; }
      }));

      var seen = {};
      return detailed.filter(function (song) {
        var key = song && (song.mid || song.id || (song.name + '|' + song.artist));
        if (!key || seen[key]) return false;
        seen[key] = true;
        return !!song.name;
      });
    },

    songUrl: async function (track) {
      track = track || {};
      try {
        var hints = {
          fee: track.fee,
          vipRequired: track.vip,
          privilege: track.privilege
        };
        return await handleQQSongUrl(track.mid || track.id, track.mediaMid, track.quality || '', hints);
      } catch (err) {
        return { url: '', quality: '', trial: false, vip: !!track.vip, error: (err && err.message) || 'QQ_URL_UNAVAILABLE' };
      }
    },

    lyric: async function (track) {
      track = track || {};
      try {
        return await handleQQLyric(track.mid || track.id, track.qqId);
      } catch (e) {
        return '';
      }
    }
  };

  // 内部哈希导出，仅供自测与调试（非契约公开面）
  QQApi._sha1 = sha1Hex;
  QQApi._md5 = md5Hex;

  return QQApi;
});
