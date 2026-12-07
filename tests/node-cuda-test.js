const ort = require('onnxruntime-node');
(async () => {
  const model = process.argv[2] || 'models/htdemucs_fp16weights.onnx';
  const n = parseInt(process.argv[3] || '343980', 10);
  let sess;
  try {
    sess = await ort.InferenceSession.create(model, { executionProviders: ['cuda', 'cpu'], graphOptimizationLevel: 'all' });
  } catch (e) {
    console.log(JSON.stringify({ ok: false, stage: 'create', err: String(e && e.message || e).slice(0, 400) }));
    return;
  }
  console.log(JSON.stringify({ ok: true, stage: 'create' }));
  const inName = sess.inputNames[0];
  const x = new ort.Tensor('float32', new Float32Array(2 * n).fill(0.0), [1, 2, n]);
  const t0 = Date.now();
  const out = await sess.run({ [inName]: x });
  const ms = Date.now() - t0;
  const y = out[sess.outputNames[0]];
  console.log(JSON.stringify({ ok: true, stage: 'run', ms, dims: y.dims, sum: Array.from(y.data.slice(0, 4)) }));
})();
