// 用 onnxruntime-node 的 CPU 会话导出"优化后"（常量折叠）的 ONNX 图，给 WebGPU EP 用
// 用法：node tests/export-optimized.js [outPath]
const path = require('path');
const ort = require('onnxruntime-node');
const SRC = path.join(__dirname, '..', 'models', 'htdemucs_fp16weights.onnx');
const OUT = process.argv[2] || path.join(__dirname, '..', 'models', 'htdemucs_folded.onnx');
(async () => {
  const t0 = Date.now();
  const sess = await ort.InferenceSession.create(SRC, {
    executionProviders: ['cpu'], graphOptimizationLevel: 'extended',
    optimizedModelFilePath: OUT, intraOpNumThreads: 8,
  });
  console.log('session ready', Date.now() - t0, 'ms; optimized written to', OUT);
  const fs = require('fs');
  console.log('size', (fs.statSync(OUT).size / 1048576).toFixed(1), 'MB');
  await sess.release();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
