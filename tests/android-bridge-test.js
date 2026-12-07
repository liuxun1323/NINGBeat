'use strict';

/*
 * android-bridge.js 单测：mock window.NbNative + mock fetch，在 vm 沙箱里加载桥脚本。
 * 覆盖：
 *  - 桌面环境（无 NbNative）不定义 pulse / 远程钩子；
 *  - 手机环境定义 pulse，settings 读写走 NbNative prefs；
 *  - refine.info() 返回 { exists: false }；
 *  - __nbRemoteChart 在 mock job done 时返回本地同构 chart，并挂上 lyrics / pezId；
 *  - __nbPhiraEnded 转发给 pulse.phira.onEnded 登记的回调；
 *  - phira.launch：已有 pezId 直接拉起原生内核；无 pezId 先远程导出；
 *  - chart 缓存往返；job error 时 reject；非法 prefs JSON 回退默认值。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const bridgePath = path.join(__dirname, '..', 'public', 'game', 'js', 'android-bridge.js');
const bridgeSrc = fs.readFileSync(bridgePath, 'utf8');

function makeFetchMock(jobs) {
  const calls = [];
  const queue = (jobs || []).slice();
  async function fetchMock(url, options) {
    calls.push({ url, options: options || {} });
    if (options && options.method === 'POST') {
      return { ok: true, json: async () => ({ jobId: 'j1' }) };
    }
    const job = queue.shift();
    if (!job) return { ok: false, json: async () => ({ error: 'no job' }) };
    return { ok: true, json: async () => job };
  }
  fetchMock.calls = calls;
  return fetchMock;
}

function makeContext(opts) {
  opts = opts || {};
  const calls = { prefs: [], launches: [], external: [] };
  const prefsStore = { value: opts.prefs || '{}' };
  const NbNative = {
    getPrefs: () => prefsStore.value,
    setPrefs: (json) => { prefsStore.value = json; calls.prefs.push(json); },
    launch: (url, autoplay, lyricsJson, title) => calls.launches.push({ url, autoplay, lyricsJson, title }),
    openExternal: (url) => calls.external.push(url),
    getInfo: () => JSON.stringify({ version: 'test', sdk: 'test' }),
  };
  const sandbox = {
    window: {},
    console: console,
    fetch: opts.fetchMock || makeFetchMock([]),
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    JSON: JSON, Object: Object, Array: Array, Date: Date,
    String: String, Number: Number, Promise: Promise, Error: Error,
    encodeURIComponent: encodeURIComponent, Math: Math,
  };
  if (opts.withNative !== false) sandbox.window.NbNative = NbNative;
  vm.createContext(sandbox);
  vm.runInContext(bridgeSrc, sandbox);
  return { sandbox: sandbox, NbNative: NbNative, calls: calls, prefsStore: prefsStore };
}

test('桌面环境（无 NbNative）：不定义 pulse 与任何远程钩子，无全局副作用', () => {
  const sandbox = {
    window: {},
    console: console,
    setTimeout: setTimeout,
    JSON: JSON, Object: Object, Array: Array, Date: Date, Promise: Promise, Error: Error,
  };
  vm.createContext(sandbox);
  vm.runInContext(bridgeSrc, sandbox);
  assert.equal(sandbox.window.pulse, undefined);
  assert.equal(sandbox.window.__nbRemoteChart, undefined);
  assert.equal(sandbox.window.__nbPhiraEnded, undefined);
  assert.equal(sandbox.NbNative, undefined);
});

test('手机环境：定义 pulse；settings.set/get 走 NbNative prefs 持久化', async () => {
  const h = makeContext({});
  const pulse = h.sandbox.window.pulse;
  assert.ok(pulse, 'pulse 已定义');

  await pulse.settings.set({ offset: 5, speed: 1.2 });
  let r = await pulse.settings.get();
  assert.equal(r.ok, true);
  assert.equal(r.data.offset, 5);
  assert.equal(r.data.speed, 1.2);

  const stored = JSON.parse(h.prefsStore.value);
  assert.equal(stored.settings.offset, 5);
  assert.equal(stored.library.tracks.length, 0);

  await pulse.settings.update({ speed: 1.5, bgMode: 'particles' });
  r = await pulse.settings.get();
  assert.equal(r.data.offset, 5, 'update 合并不覆盖既有键');
  assert.equal(r.data.speed, 1.5);
  assert.equal(r.data.bgMode, 'particles');
});

test('手机环境：library 往返；chart 缓存按 key 存 JSON 字符串', async () => {
  const h = makeContext({});
  const pulse = h.sandbox.window.pulse;

  await pulse.library.set({ tracks: [{ path: 'a.mp3', title: '甲' }] });
  const lib = await pulse.library.get();
  assert.equal(lib.ok, true);
  assert.equal(lib.data.tracks.length, 1);

  await pulse.chart.set('k1', { bpm: 120, notes: [{ t: 0.1 }] });
  const cached = await pulse.chart.get('k1');
  assert.equal(cached.ok, true);
  assert.equal(cached.data.bpm, 120);
  assert.equal(cached.data.notes.length, 1);

  const missing = await pulse.chart.get('nope');
  assert.equal(missing.data, null);

  await pulse.chart.clear();
  const afterClear = await pulse.chart.get('k1');
  assert.equal(afterClear.data, null);
});

test('refine.info() 返回 { exists: false }；其它 refine 方法为安全空实现', async () => {
  const h = makeContext({});
  const pulse = h.sandbox.window.pulse;

  const info = await pulse.refine.info();
  assert.equal(info.ok, true);
  assert.equal(info.data.exists, false);

  const start = await pulse.refine.start({ job: 'x' });
  assert.equal(start.ok, false);
  const cancel = await pulse.refine.cancel('x');
  assert.equal(cancel.ok, true);
  const cuda = await pulse.refine.cudaInstall();
  assert.equal(cuda.ok, false);

  let eventMsg = null;
  const off = pulse.refine.onEvent((m) => { eventMsg = m; });
  assert.equal(typeof off, 'function');
  off();

  const stems = await pulse.stems.get('s1');
  assert.equal(stems.data, null);
  await pulse.stems.set('s1', { sr: 22050, drums: [], vocals: [] });

  const localExists = await pulse.local.exists('/x');
  assert.equal(localExists.ok, true);
  assert.equal(localExists.data, false);
});

test('__nbRemoteChart：job done 时返回本地同构 chart，挂上 __nbPezId 与 __nbRemoteLyrics', async () => {
  const jobs = [
    { status: 'running', progress: 40, step: '分析节拍…' },
    {
      status: 'done',
      result: {
        chart: JSON.stringify({ version: 3.4, bpm: 128, duration: 21.5, beats: [0.5, 1.0], down: 0, notes: [{ t: 0.1 }, { t: 0.3 }] }),
        lyrics: [{ t: 0, end: 2, text: '你好' }],
        bpm: 128,
        notes: 2,
        pezId: 'pez-abc',
      },
    },
  ];
  const h = makeContext({ fetchMock: makeFetchMock(jobs) });
  const stages = [];
  const chart = await h.sandbox.window.__nbRemoteChart({ key: 'qq:1', name: '测试歌' }, 'hard', (t) => stages.push(t));

  assert.equal(chart.bpm, 128);
  assert.equal(chart.duration, 21.5);
  assert.equal(chart.notes.length, 2);
  assert.equal(chart.__nbPezId, 'pez-abc');
  assert.deepEqual(h.sandbox.window.__nbRemoteLyrics, [{ t: 0, end: 2, text: '你好' }]);
  assert.ok(stages.includes('分析节拍…'), 'onStage 收到了进度文案');

  const post = h.sandbox.fetch.calls.find((c) => c.options.method === 'POST');
  assert.ok(post, '提交了远程写谱任务');
  const body = JSON.parse(post.options.body);
  assert.equal(body.diff, 'hard');
  assert.equal(body.refine, false);
  assert.equal(body.export, true);
});

test('__nbRemoteChart：result.chart 为对象（非字符串）时同样兼容；顶层 notes/bpm 回退', async () => {
  const jobs = [
    {
      status: 'done',
      result: { chart: { notes: [{ t: 0.2 }] }, bpm: 96, notes: 1, pezId: 'pez-obj' },
    },
  ];
  const h = makeContext({ fetchMock: makeFetchMock(jobs) });
  const chart = await h.sandbox.window.__nbRemoteChart({ key: 'k:2' }, 'normal');
  assert.equal(chart.bpm, 96);
  assert.equal(chart.notes.length, 1);
  assert.equal(chart.__nbPezId, 'pez-obj');
  assert.equal(JSON.stringify(h.sandbox.window.__nbRemoteLyrics), '[]');
});

test('__nbRemoteChart：job error 状态 → reject 并带 error', async () => {
  const jobs = [{ status: 'error', error: '音频下载失败' }];
  const h = makeContext({ fetchMock: makeFetchMock(jobs) });
  await assert.rejects(
    () => h.sandbox.window.__nbRemoteChart({ key: 'k:3' }, 'normal'),
    /音频下载失败/
  );
});

test('__nbPhiraEnded：转发给 pulse.phira.onEnded 登记的回调；支持 JSON 字符串入参；退订后不再触发', async () => {
  const h = makeContext({});
  const pulse = h.sandbox.window.pulse;
  const received = [];
  const off = pulse.phira.onEnded((m) => received.push(m));

  h.sandbox.window.__nbPhiraEnded({ code: 0, result: { score: 900000, accuracy: 98.5 } });
  h.sandbox.window.__nbPhiraEnded(JSON.stringify({ code: 1, result: { score: 1 } }));
  assert.equal(received.length, 2);
  assert.equal(received[0].result.score, 900000);
  assert.equal(received[1].result.score, 1);

  off();
  h.sandbox.window.__nbPhiraEnded({ code: 0, result: { score: 2 } });
  assert.equal(received.length, 2, '退订后回调不再触发');
});

test('phira.launch：chart 已有 __nbPezId → 直接 NbNative.launch，返回 { ok:true, notes }', async () => {
  const h = makeContext({});
  const pulse = h.sandbox.window.pulse;
  const r = await pulse.phira.launch({
    chart: { __nbPezId: 'pez-x', notes: [{ t: 0.1 }, { t: 0.2 }] },
    diff: 'hard',
    name: '本地缓存歌',
    lyrics: [{ t: 0, text: 'a' }],
    autoplay: true,
  });
  assert.equal(r.ok, true);
  assert.equal(r.notes, 2);
  assert.equal(h.calls.launches.length, 1);
  const l = h.calls.launches[0];
  assert.equal(l.url, '/api/remote/pez/pez-x');
  assert.equal(l.autoplay, true);
  assert.equal(l.title, '本地缓存歌');
  assert.deepEqual(JSON.parse(l.lyricsJson), [{ t: 0, text: 'a' }]);
});

test('phira.launch：无 pezId → 先 POST /api/remote/chart 导出，再拉起原生内核', async () => {
  const jobs = [
    {
      status: 'done',
      result: { chart: { notes: [] }, notes: 5, pezId: 'pez-y' },
    },
  ];
  const h = makeContext({ fetchMock: makeFetchMock(jobs) });
  const pulse = h.sandbox.window.pulse;
  const r = await pulse.phira.launch({
    track: { name: '远程歌' },
    diff: 'normal',
    lyrics: [],
    autoplay: false,
  });
  assert.equal(r.ok, true);
  assert.equal(r.notes, 5);
  assert.equal(h.calls.launches.length, 1);
  const l = h.calls.launches[0];
  assert.equal(l.url, '/api/remote/pez/pez-y');
  assert.equal(l.autoplay, false);
  assert.equal(l.title, '远程歌');
});

test('openExternal 转发到 NbNative；getPrefs 非法 JSON 时回退默认值', async () => {
  const h = makeContext({ prefs: 'not-json{{{' });
  const pulse = h.sandbox.window.pulse;
  await pulse.openExternal('https://example.com');
  assert.deepEqual(h.calls.external, ['https://example.com']);

  const s = await pulse.settings.get();
  assert.equal(JSON.stringify(s.data), '{}');
  const lib = await pulse.library.get();
  assert.equal(JSON.stringify(lib.data), '{"tracks":[]}');
});

test('remote.onJob / lan.* / phira.exportPez：签名齐全，行为为安全空实现', async () => {
  const h = makeContext({});
  const pulse = h.sandbox.window.pulse;

  // remote.onJob 登记回调并返回退订函数（手机端不会收到远程任务）
  let jobMsg = null;
  const offJob = pulse.remote.onJob((msg) => { jobMsg = msg; });
  assert.equal(typeof offJob, 'function');
  assert.equal(typeof pulse.remote.progress, 'function');
  assert.equal(typeof pulse.remote.done, 'function');
  offJob();

  // lan.info 返回默认空联机状态
  const info = await pulse.lan.info();
  assert.equal(info.ok, true);
  assert.equal(JSON.stringify(info.data), JSON.stringify({
    enabled: false, port: 0, pairCode: '', ips: [], devices: [],
  }));

  const apply = await pulse.lan.apply({ enabled: true, port: 23333 });
  assert.equal(apply.ok, false);
  assert.match(apply.error, /电脑端/);
  const regen = await pulse.lan.regenerate();
  assert.equal(regen.ok, false);

  const offPaired = pulse.lan.onPaired(() => {});
  assert.equal(typeof offPaired, 'function');
  offPaired();

  const exp = await pulse.phira.exportPez({ chart: {}, jobId: 'j1' });
  assert.equal(exp.ok, false);
  assert.match(exp.error, /pez/);
});

test('app.js 中出现的所有 pulse.<group>.<name> 在桥里均存在且为函数', () => {
  const h = makeContext({});
  const pulse = h.sandbox.window.pulse;
  const appSrc = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'game', 'js', 'app.js'), 'utf8');
  const re = /pulse\.([a-zA-Z]+)\.([a-zA-Z]+)/g;
  const members = new Set();
  let m;
  while ((m = re.exec(appSrc))) members.add(m[1] + '.' + m[2]);
  assert.ok(members.size > 0, '从 app.js 提取到了 pulse 成员');

  const missing = [];
  members.forEach((key) => {
    const parts = key.split('.');
    const group = parts[0], name = parts[1];
    if (!pulse[group] || typeof pulse[group][name] !== 'function') missing.push(key);
  });
  assert.deepEqual(missing, []);
  // 单层成员
  assert.equal(typeof pulse.openExternal, 'function');
});
