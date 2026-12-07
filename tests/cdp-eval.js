/* 极简 CDP 求值助手：通过 adb forward 后的 WebView devtools 套接字执行 JS。
 * 用法: node tests/cdp-eval.js "<js 表达式>" [--port 9334]
 * 输出: JSON.stringify(Runtime.evaluate 的 result.value)
 */
const http = require('http');

const expr = process.argv[2];
if (!expr) { console.error('missing expression'); process.exit(1); }
const port = Number((process.argv[3] || '').replace('--port=', '') || 9334);

function getPages() {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: '/json', timeout: 5000 }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => { try { resolve(JSON.parse(buf)); } catch (e) { reject(e); } });
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('http timeout')); });
  });
}

const TIMEOUT = 6000;

(async () => {
  const pages = await getPages();
  const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
  if (!page) throw new Error('no debuggable page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const connected = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('ws error'));
  });
  const timer = setTimeout(() => { try { ws.close(); } catch (_) {} process.exit(3); }, TIMEOUT);
  await connected;
  const send = (method, params) => new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  clearTimeout(timer);
  ws.close();
  if (r.result && r.result.exceptionDetails) {
    console.error(JSON.stringify(r.result.exceptionDetails));
    process.exit(2);
  }
  console.log(JSON.stringify(r.result ? r.result.result.value : null));
})().catch((e) => { console.error(e.message); process.exit(1); });
