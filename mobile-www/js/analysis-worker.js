/* 谱面分析 Worker：避免阻塞 UI 线程
 * 消息：
 *   { type:'analyze', mono, sampleRate, diff, lyrics, stems? }  → 频谱分析 + 生成谱面（done）
 *   { type:'rebuild', tempo:{ bpm?, phaseMs?, half? } }          → 复用频谱结果，按手动调拍重新生成谱面（rebuilt）
 * stems = { sr, drums: Float32Array, vocals: Float32Array }（AI 分轨，可选） */
importScripts('analysis-core.js');

let prep = null;      // 频谱分析结果（保留给 rebuild 用）
let diff = 'hard';
let lyrics = null;

self.onmessage = function (ev) {
  const d = ev.data || {};
  const progress = (value, label) => self.postMessage({ type: 'progress', value, label });
  try {
    if (d.type === 'analyze') {
      diff = d.diff || 'hard';
      lyrics = Array.isArray(d.lyrics) ? d.lyrics : null;
      const opts = { lyrics };
      if (d.stems && d.stems.drums && d.stems.vocals) opts.stems = d.stems;
      prep = PulseAnalysis.prepare(d.mono, d.sampleRate, opts.stems, progress);
      const chart = PulseAnalysis.build(prep, diff, progress, opts);
      self.postMessage({ type: 'done', chart });
    } else if (d.type === 'rebuild') {
      if (!prep) throw new Error('没有可复用的分析结果');
      if (d.diff) diff = d.diff;
      const chart = PulseAnalysis.build(prep, diff, null, { lyrics, tempo: d.tempo || null });
      self.postMessage({ type: 'rebuilt', chart });
    }
  } catch (e) {
    self.postMessage({ type: 'error', message: (e && e.message) || String(e) });
  }
};
