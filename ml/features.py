"""音频特征解码 v2：单声道重采样 -> log-mel + 谱通量 + HPSS 人声/鼓分离特征。

v2 关键改动：在 mel 域做中值滤波 HPSS——
  谐波分量（时间轴中值，~430ms 窗）= 人声 / 持续音；打击分量（残差）= 鼓点瞬态。
  模型借此学会「有人声时跟人声、纯鼓点才跟鼓」。

通道布局（共 163 维，帧长 HOP/SR ≈ 11.6ms）：
  [0:80]   全混音 log-mel 80
  [80]     全混音谱通量（z 分数）
  [81:161] 谐波分量 log-mel 80
  [161]    谐波通量（z 分数）
  [162]    打击通量（z 分数）
"""
import math
import os
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly
from scipy.ndimage import median_filter

SR = 22050
N_FFT = 1024
HOP = 256
N_MEL = 80
FMIN = 20.0
FMAX = SR / 2.0
HPSS_TIME_KERNEL = 37  # ~430ms：短于此的瞬态归入打击分量
N_FEAT = N_MEL + 1 + N_MEL + 2  # 163


def _mel_filterbank(sr, n_fft, n_mels, fmin, fmax):
    hz = np.linspace(0, sr / 2, n_fft // 2 + 1)
    mmin = 2595.0 * math.log10(1 + fmin / 700.0)
    mmax = 2595.0 * math.log10(1 + fmax / 700.0)
    mels = np.linspace(mmin, mmax, n_mels + 2)
    hz_mels = 700.0 * (10 ** (mels / 2595.0) - 1)
    fbank = np.zeros((n_mels, n_fft // 2 + 1))
    for i in range(n_mels):
        l, c, r = hz_mels[i], hz_mels[i + 1], hz_mels[i + 2]
        for j, f in enumerate(hz):
            if l <= f <= c:
                fbank[i, j] = (f - l) / (c - l) if c > l else 0
            elif c < f <= r:
                fbank[i, j] = (r - f) / (r - c) if r - c != 0 else 0
    return fbank


_FBANK = _mel_filterbank(SR, N_FFT, N_MEL, FMIN, FMAX)


def load_mono(path: str) -> np.ndarray:
    data, sr = sf.read(path, always_2d=True)
    mono = data.mean(axis=1).astype(np.float32)
    if sr != SR:
        g = math.gcd(sr, SR)
        mono = resample_poly(mono, SR // g, sr // g).astype(np.float32)
    if np.max(np.abs(mono)) > 1.0:
        mono = mono / np.max(np.abs(mono))
    return mono


def mel_spectrogram(wav: np.ndarray):
    win = np.hanning(N_FFT)
    n_frames = 1 + (len(wav) - N_FFT) // HOP
    if n_frames <= 0:
        return np.zeros((N_MEL, 0), np.float32)
    frames = np.lib.stride_tricks.sliding_window_view(wav, N_FFT)[::HOP][:n_frames]
    spec = np.fft.rfft(frames * win, n=N_FFT)
    mag = np.abs(spec)
    mel = _FBANK @ mag.T  # n_mels x frames
    mel = np.log(mel + 1e-6)
    return mel.astype(np.float32)


def onset_flux(mel: np.ndarray) -> np.ndarray:
    # 正半波谱通量，按帧归一化（z 分数）
    if mel.shape[1] <= 1:
        return np.zeros(mel.shape[1], np.float32)
    diff = np.diff(mel, axis=1)
    flux = np.clip(diff, 0, None).mean(axis=0)
    flux = np.concatenate([[0.0], flux])
    mu, sd = flux.mean(), flux.std() + 1e-6
    return ((flux - mu) / sd).astype(np.float32)


def extract(path: str):
    wav = load_mono(path)
    mel = mel_spectrogram(wav)
    # mel 域 HPSS：时间轴中值 = 持续谐波成分（人声/乐音），残差 = 瞬态打击成分（鼓）
    hmel = median_filter(mel, size=(1, HPSS_TIME_KERNEL), mode="nearest")
    pmel = mel - hmel
    flux = onset_flux(mel)
    hflux = onset_flux(hmel)
    pflux = onset_flux(pmel)
    # 通道维：mel 80 + flux 1 + hmel 80 + hflux 1 + pflux 1 -> (frames, 163)
    feat = np.concatenate([mel.T, flux[:, None], hmel.T, hflux[:, None], pflux[:, None]],
                          axis=1).astype(np.float32)
    return feat, len(wav) / SR


def frame_time(frame: int) -> float:
    return frame * HOP / SR
