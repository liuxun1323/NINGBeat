/* 后端音源接口封装（走 Mineradio 的本地 server.js） */
(function () {
  const BASE = '';
  const json = async (url) => {
    const r = await fetch(BASE + url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  const qs = (o) => Object.keys(o).filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== '')
    .map((k) => k + '=' + encodeURIComponent(o[k])).join('&');

  const SRC_LABEL = { netease: '网易云音乐', qq: 'QQ 音乐', qishui: '汽水音乐', kugou: '酷狗音乐', local: '本地文件' };

  function norm(t, source) {
    const kind = t.provider || source;
    const artists = Array.isArray(t.artists) && t.artists.length
      ? t.artists.map((a) => (typeof a === 'string' ? a : a.name)).filter(Boolean).join(' / ')
      : (t.artist || '未知歌手');
    const rawCover = t.cover || t.pic || '';
    const cover = rawCover && /^https?:/i.test(rawCover)
      ? '/api/cover?' + 'url=' + encodeURIComponent(rawCover)
      : rawCover;
    return {
      key: kind + ':' + (t.id || t.mid || Math.random()),
      kind,
      id: t.id,
      mid: t.mid || t.songmid,
      qqId: t.qqId, // QQ 数字歌曲 id（搜索结果的 id 字段其实是 mid 串）
      mediaMid: t.mediaMid,
      name: t.name || '未知曲目',
      artist: artists,
      album: t.album || '',
      cover,
      coverRaw: rawCover,
      duration: Math.round((t.duration || 0) / 1000),
      fee: t.fee === undefined ? 0 : t.fee,
      playable: t.playable !== false,
      sourceLabel: SRC_LABEL[kind] || kind,
    };
  }

  const API = {
    SRC_LABEL,
    norm,

    async search(source, keywords, limit = 24) {
      let data;
      if (source === 'qq') data = await json('/api/qq/search?' + qs({ keywords, limit, type: 1 }));
      else if (source === 'qishui') data = await json('/api/qishui/search?' + qs({ keywords, limit }));
      else if (source === 'kugou') data = await json('/api/kugou/search?' + qs({ keywords, limit, type: 1 }));
      else data = await json('/api/search?' + qs({ keywords, limit, type: 1 }));
      const list = (data.songs || data.result || []).map((t) => norm(t, source));
      return list.filter((t) => t.name);
    },

    async songUrl(track) {
      let d;
      if (track.kind === 'qq') d = await json('/api/qq/song/url?' + qs({ mid: track.mid, mediaMid: track.mediaMid, id: track.id }));
      else if (track.kind === 'kugou') d = await json('/api/kugou/song/url?' + qs({ hash: track.hash || track.id, id: track.id, mid: track.mid }));
      else if (track.kind === 'qishui') d = await json('/api/qishui/song/url?' + qs({ id: track.id }));
      else d = await json('/api/song/url?' + qs({ id: track.id, level: 'exhigh' }));
      return d || {};
    },

    async lyric(track) {
      try {
        let d;
        if (track.kind === 'qq') d = await json('/api/qq/lyric?' + qs({ mid: track.mid, id: track.qqId || track.id }));
        else if (track.kind === 'kugou') d = await json('/api/kugou/lyric?' + qs({ hash: track.hash || track.id, id: track.id }));
        else if (track.kind === 'qishui') d = await json('/api/qishui/lyric?' + qs({ id: track.id }));
        else d = await json('/api/lyric?' + qs({ id: track.id }));
        return (d && (d.lyric || d.lrc || '')) || '';
      } catch (e) { return ''; }
    },

    async loginStatus() { try { return await json('/api/login/status'); } catch (e) { return { loggedIn: false }; } },

    // ---- 我的歌单（当前登录账号） ----
    async myPlaylists(provider) {
      const p = provider === 'qq' ? '/api/qq/user/playlists'
        : provider === 'qishui' ? '/api/qishui/user/playlists'
          : provider === 'kugou' ? '/api/kugou/user/playlists'
            : '/api/user/playlists';
      const d = await json(p).catch(() => null);
      if (!d) return { loggedIn: false, playlists: [] };
      const list = (d.playlists || []).filter((pl) => pl && pl.id && pl.name);
      return { loggedIn: !!d.loggedIn, provider, profile: { nickname: d.nickname, avatar: d.avatar }, playlists: list };
    },
    async playlistTracks(provider, id) {
      const p = provider === 'qq' ? '/api/qq/playlist/tracks'
        : provider === 'qishui' ? '/api/qishui/playlist/tracks'
          : provider === 'kugou' ? '/api/kugou/playlist/tracks'
            : '/api/playlist/tracks';
      const d = await json(p + '?' + qs({ id, limit: 200, offset: 0 })).catch(() => null);
      const raw = (d && d.tracks) || [];
      return { playlist: (d && d.playlist) || null, tracks: raw.map((t) => norm(t, provider)).filter((t) => t.name) };
    },
    async discover() { try { return await json('/api/discover/home'); } catch (e) { return {}; } },
    audioUrl(url) { return '/api/audio?' + qs({ url }); },
    async qrKey() { return await json('/api/login/qr/key'); },
    async qrCreate(key) { return await json('/api/login/qr/create?' + qs({ key, qrimg: true })); },
    async qrCheck(key) { return await json('/api/login/qr/check?' + qs({ key })); },
    async logout() { try { return await json('/api/logout'); } catch (e) { return {}; } },

    // ---- 汽水音乐 ----
    async qishuiQr() { return await json('/api/qishui/login/qrcode?t=' + Date.now()); },
    async qishuiQrCheck(token) { return await json('/api/qishui/login/check?token=' + encodeURIComponent(token)); },
    async qishuiStatus() { try { return await json('/api/qishui/login/status'); } catch (e) { return { loggedIn: false }; } },
    async qishuiLogout() { try { return await json('/api/qishui/logout'); } catch (e) { return {}; } },
    // ---- QQ 音乐（扫码走主进程登录窗口；Cookie 为备用） ----
    async qqStatus() { try { return await json('/api/qq/login/status'); } catch (e) { return { loggedIn: false }; } },
    async qqCookieLogin(cookie) {
      const r = await fetch('/api/qq/login/cookie', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cookie }) });
      return r.json();
    },
    async qqLogout() { try { return await json('/api/qq/logout'); } catch (e) { return {}; } },

    /** 下载音频字节（走本地代理，避免 CORS / 防盗链） */
    async fetchAudio(url, onProgress) {
      const res = await fetch('/api/audio?' + qs({ url }));
      if (!res.ok) throw new Error('音频读取失败 ' + res.status);
      const total = Number(res.headers.get('content-length') || 0);
      if (!res.body || !onProgress) {
        const buf = await res.arrayBuffer();
        return buf;
      }
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        onProgress(total ? received / total : 0, received);
      }
      const out = new Uint8Array(received);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      return out.buffer;
    },
  };

  window.API = API;
})();
