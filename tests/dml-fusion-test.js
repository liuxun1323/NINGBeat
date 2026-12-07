const ort = require('onnxruntime-node');
(async () => {
  const model = process.argv[2] || 'models/htdemucs_folded.onnx';
  const n = parseInt(process.argv[3] || '343980', 10);
  const mode = process.argv[4] || 'nofusion';
  const epOpts = { name: 'dml', deviceId: 0 };
  if (mode === 'nofusion') epOpts.enable_dynamic_graph_fusion = false;
  if (mode === 'metacmd') epOpts.disable_metacommands = true;
  const so = { executionProviders: [epOpts], graphOptimizationLevel: 'all', enableMemPattern: false, enableCpuMemArena: false };
  const sess = await ort.InferenceSession.create(model, so);
  const x = new ort.Tensor('float32', new Float32Array(2 * n).fill(0.01), [1, 2, n]);
  const t0 = Date.now();
  try {
    const out = await sess.run({ [sess.inputNames[0]]: x });
    console.log(JSON.stringify({ ok: true, mode, ms: Date.now() - t0, dims: out[sess.outputNames[0]].dims }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, mode, ms: Date.now() - t0, err: String(e.message || e).slice(0, 200) }));
  }
  await sess.release();
})();
