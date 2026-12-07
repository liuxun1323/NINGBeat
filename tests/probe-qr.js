const B = 'http://127.0.0.1:3999';
const j = async (u) => { const r = await fetch(B + u); const t = await r.text(); try { return JSON.parse(t); } catch { return { raw: t.slice(0, 200) }; } };
(async () => {
  const st = await j('/api/login/status');
  console.log('status:', JSON.stringify(st).slice(0, 300));
  const key = await j('/api/login/qr/key');
  console.log('key:', JSON.stringify(key).slice(0, 200));
  const k = key.key || (key.data && (key.data.unikey || key.data.key)) || key.unikey;
  if (k) {
    const cr = await j('/api/login/qr/create?key=' + encodeURIComponent(k) + '&qrimg=true');
    console.log('create keys:', cr.data ? Object.keys(cr.data) : Object.keys(cr));
    const img = cr.data && (cr.data.qrimg || cr.data.qrurl);
    console.log('qrimg:', img ? img.slice(0, 80) : '(none)');
    const ck = await j('/api/login/qr/check?key=' + encodeURIComponent(k));
    console.log('check:', JSON.stringify(ck).slice(0, 200));
  }
})();
