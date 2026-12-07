# -*- coding: utf-8 -*-
"""双参数(scale+offset)对齐：ref_t ≈ qq_t * scale + offset。"""
import numpy as np, soundfile as sf
from scipy import signal

SR = 22050

def flux(path, is_f32=False):
    if is_f32:
        wav = np.fromfile(path, dtype=np.float32)
    else:
        wav, sr = sf.read(path, always_2d=True)
        wav = wav.mean(axis=1)
        if sr != SR:
            g = np.gcd(int(sr), SR)
            wav = signal.resample_poly(wav, SR // g, int(sr) // g)
    hop = 256
    f, t, Z = signal.stft(wav, SR, nperseg=1024, noverlap=1024 - hop, padded=False, boundary=None)
    mag = np.abs(Z)
    d = np.maximum(mag[:, 1:] - mag[:, :-1], 0).sum(axis=0)
    d = (d - d.mean()) / (d.std() + 1e-9)
    return d

ref_d = flux(r"E:\NINGBeat\ml\reference\drama-ref-mono.wav")
qq_d = flux(r"E:\NINGBeat\ml\generated\drama.f32", is_f32=True)
frame = 256 / SR

def sample(d, t_sec):
    i = int(t_sec / frame)
    return d[i] if 0 <= i < len(d) else 0.0

# 粗搜：scale 1.00~1.06，offset -8~+8，时间取样间隔 0.5s
best = None
for scale in np.arange(0.99, 1.06, 0.002):
    for off in np.arange(-8, 8, 0.5):
        a, b = [], []
        for t in np.arange(5, 180, 0.5):
            a.append(sample(qq_d, t))
            b.append(sample(ref_d, t * scale + off))
        c = float(np.corrcoef(a, b)[0, 1])
        if best is None or c > best[0]:
            best = (c, scale, off)
c, scale, off = best
print(f"粗搜: 相关 {c:.3f} scale={scale:.3f} offset={off:+.1f}")
# 细搜
for scale2 in np.arange(scale - 0.004, scale + 0.004, 0.0005):
    for off2 in np.arange(off - 1.0, off + 1.0, 0.05):
        a, b = [], []
        for t in np.arange(5, 180, 0.25):
            a.append(sample(qq_d, t))
            b.append(sample(ref_d, t * scale2 + off2))
        c2 = float(np.corrcoef(a, b)[0, 1])
        if c2 > best[0]:
            best = (c2, scale2, off2)
print(f"细搜: 相关 {best[0]:.3f} scale={best[1]:.4f} offset={best[2]:+.2f}")
print(f"含义: QQ音频 t 秒处的内容出现在参考音频 {best[2]:+.2f} + t*{best[1]:.4f} 秒处")
