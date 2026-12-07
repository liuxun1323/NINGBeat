/*
 * N.I.N.G. Beat 开源版 —— 音源占位实现
 * ---------------------------------------------------------------
 * 本仓库不内置任何音乐平台的接入代码。此文件沿用历史上
 * window.QQApi 的调用面（home.js 无需改动），但所有联网能力
 * 均返回"不可用"，保证应用可正常编译运行、其余功能不受影响。
 *
 * 如需接入音源：请自行实现合法授权的 search / songUrl / lyric，
 * 并在下方对应方法中返回数据。接口语义见 docs/ARCHITECTURE.md。
 */
(function (root) {
  'use strict';

  var NOT_AVAILABLE = '开源版未内置音源，请自行接入合法授权的音乐来源';

  var QQApi = {
    // —— 注入（保留以兼容历史调用，均为空操作）——
    setHttp: function () {},
    setCookie: function () {},
    setUin: function () {},

    // —— 状态 ——
    isLoggedIn: function () { return false; },
    getProfile: function () { return { uin: '', nickname: '' }; },
    clearCookie: function () {},

    // —— 业务 ——
    search: async function () { return []; },

    songUrl: async function () {
      return { url: '', quality: '', trial: false, vip: false, error: NOT_AVAILABLE };
    },

    lyric: async function () { return ''; }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = QQApi;
  if (root) root.QQApi = QQApi;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
