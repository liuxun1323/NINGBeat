const ort = require('onnxruntime-node');
(async () => {
  const t0 = Date.now();
  const model = process.argv[2] || 'models/htdemucs_folded.onnx';
  const opts = { executionProviders: [{ name: 'dml', deviceId: 0 }], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false };
  try {
    const sess = await ort.InferenceSession.create(model, opts);
    console.log(JSON.stringify({ ok: true, ms: Date.now() - t0, providers: sess.executionProviders || 'n/a' }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, ms: Date.now() - t0, err: String(e && e.message || e).slice(0, 300) }));
  }
})();
