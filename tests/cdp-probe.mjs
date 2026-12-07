// CDP 探针：node tests/cdp-probe.mjs [port] [expression]
const port = process.argv[2] || 9333;
const expr = process.argv[3] || '1+1';
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page' && /\/game\/index\.html/.test(t.url));
if (!page) { console.log('NO PAGE', list.map((t) => t.url)); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
const timer = setTimeout(() => { console.log('TIMEOUT'); process.exit(3); }, 20000);
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id !== 1) return;
  clearTimeout(timer);
  if (m.result && m.result.exceptionDetails) console.log('EXC', JSON.stringify(m.result.exceptionDetails).slice(0, 500));
  else console.log(JSON.stringify(m.result && m.result.result && m.result.result.value, null, 0));
  ws.close(); process.exit(0);
};
ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
