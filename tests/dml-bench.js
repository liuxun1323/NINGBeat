const ort = require('onnxruntime-node');
(async () => {
  const model = process.argv[2] || 'models/htdemucs_folded.onnx';
  const seg = parseInt(process.argv[3] || '0', 10);
  const sess = await ort.InferenceSession.create(model, { executionProviders: [{ name: 'dml', deviceId: 0 }], graphOptimizationLevel: 'all' });
  const input = sess.inputNames[0];
  const meta = sess.inputMetadata ? sess.inputMetadata[input] : null;
  const shape = meta && meta.dims ? meta.dims : null;
  let n = seg || (shape && shape[shape.length - 1] > 1 ? shape[shape.length - 1] : 343980);
  const x = new ort.Tensor('float32', new Float32Array(2 * n).map(() => Math.random() * 0.1 - 0.05), [1, 2, n]);
  const t0 = Date.now();
  const out = await sess.run({ [input]: x });
  const t1 = Date.now() - t0;
  const y = out[sess.outputNames[0]];
  console.log(JSON.stringify({ input, shape, n, ms: t1, outDims: y.dims, first: Array.from(y.data.slice(0, 4)) }));
})();
