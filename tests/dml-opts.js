// DirectML EP 选项扫描：在本机 RTX 4060 Ti 上找出能让 HT-Demucs 跑起来的 session 配置
// 用法：node tests/dml-opts.js
const path = require('path');
const ort = require('onnxruntime-node');
const MODEL = path.join(__dirname, '..', 'models', 'htdemucs_fp16weights.onnx');
const SEG = 343980;
const variants = [
  ['dml baseline', { executionProviders: ['dml'], graphOptimizationLevel: 'all' }],
  ['dml opt=extended', { executionProviders: ['dml'], graphOptimizationLevel: 'extended' }],
  ['dml opt=basic', { executionProviders: ['dml'], graphOptimizationLevel: 'basic' }],
  ['dml opt=disabled', { executionProviders: ['dml'], graphOptimizationLevel: 'disabled' }],
  ['dml mempattern off', { executionProviders: ['dml'], graphOptimizationLevel: 'all', enableMemPattern: false }],
  ['dml deviceid 0', { executionProviders: [{ name: 'dml', deviceid: 0 }], graphOptimizationLevel: 'all' }],
  ['dml + cpu (fallback list)', { executionProviders: ['dml', 'cpu'], graphOptimizationLevel: 'all' }],
  ['dml sequential + no arena', { executionProviders: ['dml'], graphOptimizationLevel: 'all', enableCpuMemArena: false, executionMode: 'sequential' }],
];
(async () => {
  const inp = new Float32Array(2 * SEG);
  for (let i = 0; i < inp.length; i++) inp[i] = (Math.random() * 2 - 1) * 0.1;
  for (const [name, opts] of variants) {
    let sess = null;
    try {
      const t0 = Date.now();
      sess = await ort.InferenceSession.create(MODEL, opts);
      const tSess = Date.now() - t0;
      const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', inp, [1, 2, SEG]) });
      const y = out[sess.outputNames[0]];
      console.log(`OK   ${name} | session ${tSess}ms | run ${Date.now() - t0 - tSess}ms | dims ${JSON.stringify(y.dims)}`);
      // 第二次运行看稳态耗时
      const t1 = Date.now();
      await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', inp, [1, 2, SEG]) });
      console.log(`     steady-state run ${Date.now() - t1}ms`);
    } catch (e) {
      console.log(`FAIL ${name} | ${String(e && e.message).split('\n')[0].slice(0, 140)}`);
    } finally {
      if (sess) { try { await sess.release(); } catch (e) {} }
    }
  }
})();
