/* 谱面分析 Worker：避免阻塞 UI 线程
 * 消息：{ type:'analyze', mono, sampleRate, diff, lyrics, stems? }
 *   stems = { sr, drums: Float32Array, vocals: Float32Array }（AI 分轨，可选） */
importScripts('analysis-core.js');

self.onmessage = function (ev) {
  const d = ev.data || {};
  if (d.type !== 'analyze') return;
  try {
    const mono = d.mono;
    const sr = d.sampleRate;
    const opts = { lyrics: Array.isArray(d.lyrics) ? d.lyrics : null };
    if (d.stems && d.stems.drums && d.stems.vocals) opts.stems = d.stems;
    const chart = PulseAnalysis.analyze(mono, sr, d.diff, (value, label) => {
      self.postMessage({ type: 'progress', value, label });
    }, opts);
    self.postMessage({ type: 'done', chart });
  } catch (e) {
    self.postMessage({ type: 'error', message: (e && e.message) || String(e) });
  }
};
