// 原型：HT-Demucs ONNX 分轨（onnxruntime-node, CPU）
// 用法：node separate.js <input.mp3|wav> <outDir> [--model path] [--overlap 0.5] [--threads 8] [--save all|drums,vocals] [--ep cpu|dml]
const fs = require('fs');
const path = require('path');
const ort = require('onnxruntime-node');
const { MPEGDecoder } = require('mpg123-decoder');

const args = process.argv.slice(2);
const input = args[0];
const outDir = args[1] || 'out';
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const MODEL = opt('model', path.join(__dirname, '..', 'models', 'htdemucs_fp16weights.onnx'));
const OVERLAP = Number(opt('overlap', 0.5));
const THREADS = Number(opt('threads', 8));
const SAVE = opt('save', 'drums,vocals');

const SR = 44100;

async function readAudio(file) {
  const buf = fs.readFileSync(file);
  if (path.extname(file).toLowerCase() === '.wav') return readWav(buf);
  const dec = new MPEGDecoder();
  await dec.ready;
  const { channelData, samplesDecoded, sampleRate } = dec.decode(new Uint8Array(buf));
  dec.free();
  let L = channelData[0], R = channelData[1] || channelData[0];
  if (sampleRate !== SR) { L = resample(L, sampleRate, SR); R = resample(R, sampleRate, SR); }
  return { L, R };
}
function readWav(buf) {
  // 支持 16bit PCM / float32
  let off = 12, fmt = null, data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4), sz = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(off + 8), ch: buf.readUInt16LE(off + 10), sr: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    if (id === 'data') { data = buf.subarray(off + 8, off + 8 + sz); break; }
    off += 8 + sz + (sz & 1);
  }
  const ch = fmt.ch, n = Math.floor(data.length / (ch * fmt.bits / 8));
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < Math.min(2, ch); c++) {
      let v;
      if (fmt.format === 3 && fmt.bits === 32) v = data.readFloatLE((i * ch + c) * 4);
      else v = data.readInt16LE((i * ch + c) * 2) / 32768;
      if (c === 0) L[i] = v; else R[i] = v;
    }
  }
  if (ch === 1) R.set(L);
  return { L, R };
}
function resample(src, from, to) {
  if (from === to) return src;
  const ratio = from / to, n = Math.floor(src.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i * ratio, i0 = x | 0, f = x - i0; const a = src[i0] || 0, b = src[i0 + 1] || a; out[i] = a + (b - a) * f; }
  return out;
}
function writeWav(file, L, R, sr) {
  const n = L.length, ch = R ? 2 : 1, bytes = 44 + n * ch * 2;
  const b = Buffer.alloc(bytes);
  b.write('RIFF', 0); b.writeUInt32LE(bytes - 8, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(ch, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * ch * 2, 28); b.writeUInt16LE(ch * 2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * ch * 2, 40);
  let o = 44;
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, L[i])); b.writeInt16LE((l * 32767) | 0, o); o += 2;
    if (R) { const r = Math.max(-1, Math.min(1, R[i])); b.writeInt16LE((r * 32767) | 0, o); o += 2; }
  }
  fs.writeFileSync(file, b);
}

(async () => {
  if (!fs.existsSync(MODEL)) { console.log('model missing:', MODEL); process.exit(1); }
  console.log('model:', MODEL, (fs.statSync(MODEL).size / 1048576).toFixed(1) + 'MB', 'threads', THREADS);
  const t0 = Date.now();
  const EP = opt('ep', 'cpu');
  let sess;
  try {
    sess = await ort.InferenceSession.create(MODEL, EP === 'dml'
      ? { executionProviders: ['dml'], graphOptimizationLevel: 'all' }
      : {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'all',
        intraOpNumThreads: THREADS, interOpNumThreads: 1,
        enableCpuMemArena: true,
      });
  } catch (e) {
    console.log('EP', EP, 'failed:', e.message, '→ fallback cpu');
    sess = await ort.InferenceSession.create(MODEL, { executionProviders: ['cpu'], intraOpNumThreads: THREADS, interOpNumThreads: 1 });
  }
  console.log('EP:', EP);
  console.log('session ready in', Date.now() - t0, 'ms');
  console.log('inputs', JSON.stringify(sess.inputNames), 'outputs', JSON.stringify(sess.outputNames));

  const { L, R } = await readAudio(input);
  const N = L.length;
  console.log('audio', N, 'samples', (N / SR).toFixed(1) + 's');
  const SEG = 343980; // 7.8s @ 44.1k
  const hop = Math.round(SEG * (1 - OVERLAP));
  // 左右各补半个 segment（reflect），保证开头/结尾也有完整上下文
  const pad = Math.floor(SEG / 2);
  const ext = N + pad * 2;
  const xL = new Float32Array(ext), xR = new Float32Array(ext);
  xL.set(L, pad); xR.set(R, pad);
  for (let i = 0; i < pad; i++) { xL[i] = L[Math.min(N - 1, pad - i)]; xR[i] = R[Math.min(N - 1, pad - i)]; }
  for (let i = 0; i < pad; i++) { xL[pad + N + i] = L[Math.max(0, N - 1 - i)]; xR[pad + N + i] = R[Math.max(0, N - 1 - i)]; }

  const starts = [];
  for (let s = 0; s + SEG <= ext; s += hop) starts.push(s);
  if (starts[starts.length - 1] + SEG < ext) starts.push(ext - SEG);
  console.log('segments:', starts.length, 'hop', hop);

  const win = new Float32Array(SEG);
  for (let i = 0; i < SEG; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SEG); // hann periodic

  // 4 stems × 2ch 累加器
  const acc = [0, 1, 2, 3].map(() => [new Float64Array(ext), new Float64Array(ext)]);
  const wsum = new Float64Array(ext);
  const inBuf = new Float32Array(2 * SEG);
  let runMs = 0;
  const t1 = Date.now();
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k];
    for (let i = 0; i < SEG; i++) { inBuf[i] = xL[s + i]; inBuf[SEG + i] = xR[s + i]; }
    const ts = Date.now();
    const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', inBuf, [1, 2, SEG]) });
    runMs += Date.now() - ts;
    const y = out[sess.outputNames[0]];
    // 期望形状 [1, 4, 2, SEG]（drums, bass, other, vocals）
    const dims = y.dims;
    if (k === 0) console.log('output dims', JSON.stringify(dims), 'type', y.type, 'len', y.data.length);
    const nStem = dims[1], nCh = dims[2];
    const d = y.data;
    for (let st = 0; st < 4; st++) {
      for (let c = 0; c < 2; c++) {
        const base = ((0 * dims[1] + st) * dims[2] + Math.min(c, nCh - 1)) * SEG;
        const A = acc[st][c];
        for (let i = 0; i < SEG; i++) A[s + i] += d[base + i] * win[i];
      }
    }
    for (let i = 0; i < SEG; i++) wsum[s + i] += win[i];
    if (k % 5 === 0 || k === starts.length - 1) {
      const done = (k + 1) / starts.length;
      const eta = runMs / (k + 1) * (starts.length - k - 1) / 1000;
      console.log(`seg ${k + 1}/${starts.length} ${(Date.now() - ts)}ms  progress=${(done * 100).toFixed(0)}%  eta=${eta.toFixed(0)}s`);
    }
  }
  const total = Date.now() - t1;
  const audioSec = N / SR;
  console.log(`DONE run=${(runMs / 1000).toFixed(1)}s total=${(total / 1000).toFixed(1)}s audio=${audioSec.toFixed(1)}s RTF=${(total / 1000 / audioSec).toFixed(3)}`);

  // 归一化 overlap 权重，并裁掉 padding
  const names = ['drums', 'bass', 'other', 'vocals'];
  const saveSet = new Set(SAVE === 'all' ? names : SAVE.split(','));
  fs.mkdirSync(outDir, { recursive: true });
  for (let st = 0; st < 4; st++) {
    if (!saveSet.has(names[st])) continue;
    const oL = new Float32Array(N), oR = new Float32Array(N);
    let peak = 0;
    for (let i = 0; i < N; i++) {
      const w = wsum[pad + i] || 1;
      oL[i] = acc[st][0][pad + i] / w; oR[i] = acc[st][1][pad + i] / w;
      peak = Math.max(peak, Math.abs(oL[i]));
    }
    const f = path.join(outDir, names[st] + '.wav');
    writeWav(f, oL, oR, SR);
    console.log('wrote', f, 'peak', peak.toFixed(3));
  }
})().catch((e) => { console.error('ERR', e); process.exit(1); });
