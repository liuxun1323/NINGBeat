# -*- coding: utf-8 -*-
"""对齐 QQ 音源(187s) 与 参考音源(215s)：谱通量互相关找时间偏移。"""
import numpy as np, soundfile as sf
from scipy import signal

SR = 22050

def flux(path, is_f32=False):
    if is_f32:
        wav = np.fromfile(path, dtype=np.float32)
        sr = SR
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
    return d, len(wav) / SR

ref_d, ref_dur = flux(r"E:\NINGBeat\ml\reference\drama-ref-mono.wav")
qq_d, qq_dur = flux(r"E:\NINGBeat\ml\generated\drama.f32", is_f32=True)
print(f"ref 时长 {ref_dur:.1f}s  qq 时长 {qq_dur:.1f}s  帧长 {SR/512:.1f}ms")

frame_s = 256 / SR
best = []
max_lag = int(45 / frame_s)
for lag in range(-max_lag, max_lag + 1):
    # qq[t] 对应 ref[t + lag*frame]
    if lag >= 0:
        a, b = qq_d[:len(qq_d) - lag], ref_d[lag:]
    else:
        a, b = qq_d[-lag:], ref_d[:len(ref_d) + lag]
    n = min(len(a), len(b))
    c = float(np.dot(a[:n], b[:n]) / n)
    best.append((c, lag * frame_s))
best.sort(reverse=True)
for c, s in best[:5]:
    print(f"  偏移 {s:+7.2f}s  相关 {c:.3f}")
