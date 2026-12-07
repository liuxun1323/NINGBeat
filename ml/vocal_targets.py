"""VocalNet 训练目标：用 demucs 分出人声干声，在干声上提取音节起音与人声活跃掩码。

背景：ChartNet 在完整真实谱面上训练，而真实谱面本身含鼓点音，其 onset 对人声起音的
准确率只有约 30%；混合音频上的谱通量也无法区分人声与周期性鼓点/合成器（约 40%）。
只有拿到人声干声才能定义"这个音是不是跟着一个字落的"。

每首歌输出 ml/vocal_targets/<id>.npz：
  vonset (T,)  float32  人声干声谱通量峰值帧 = 1（音节起音）
  vact   (T,)  float32  人声活跃掩码（干声能量自适应阈值 + 形态学清理）
T 与 ml/cache_v2/<id>.npz 的 feat 帧数一致。

用法（在 .venv，需 torch + demucs）：
  python ml/vocal_targets.py --limit 700
"""
import argparse, json, math, os, sys, time
import numpy as np
import torch
import soundfile as sf
from scipy.signal import resample_poly

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from features import mel_spectrogram, onset_flux, SR, HOP

ROOT = os.path.join(HERE, "..", "dataset")
CACHE = os.path.join(HERE, "cache_v2")
OUT = os.path.join(HERE, "vocal_targets")
FT = HOP / SR

ONSET_THR = 1.20     # 干声谱通量峰值阈值（z 分数）
ONSET_GAP = 8        # 两个音节最短间隔（帧）≈ 93ms
VOCAL_SMOOTH_S, VOCAL_ACT_THR = 0.50, 0.35
GAP_CLOSE_S, SPIKE_OPEN_S = 0.90, 0.50

AUDIO_EXT = {".mp3", ".ogg", ".wav", ".m4a", ".opus", ".flac"}


def _resolve_audio(ext, meta_audio):
    p = os.path.join(ext, meta_audio) if meta_audio else ""
    if p and os.path.isfile(p):
        return p
    for f in sorted(os.listdir(ext)):
        if not f.startswith("._") and os.path.splitext(f)[1].lower() in AUDIO_EXT:
            return os.path.join(ext, f)
    raise FileNotFoundError("no audio")


def _fill_short_gaps(mask, max_gap):
    n = len(mask); out = mask.copy(); i = 0
    while i < n:
        if not out[i]:
            j = i
            while j < n and not out[j]:
                j += 1
            if 0 < i < n and j < n and (j - i) <= max_gap:
                out[i:j] = True
            i = j
        else:
            i += 1
    return out


def _remove_short_runs(mask, max_run):
    n = len(mask); out = mask.copy(); i = 0
    while i < n:
        if out[i]:
            j = i
            while j < n and out[j]:
                j += 1
            if (j - i) <= max_run:
                out[i:j] = False
            i = j
        else:
            i += 1
    return out


def vocal_targets(vocals_22050):
    """vocals_22050: 单声道 22050Hz 人声干声 -> (vonset, vact)"""
    mel = mel_spectrogram(vocals_22050)            # (80, T)
    T = mel.shape[1]
    flux = onset_flux(mel)
    vonset = np.zeros(T, np.float32)
    last = -10 ** 9
    for f in range(2, T - 2):
        if flux[f] >= ONSET_THR and flux[f] == flux[f - 2:f + 3].max() and f - last >= ONSET_GAP:
            vonset[f] = 1.0
            last = f
    env = mel[8:78].mean(axis=0)
    k = max(1, int(VOCAL_SMOOTH_S / FT))
    env = np.convolve(env, np.ones(k) / k, mode="same")
    lo, hi = np.quantile(env, 0.20), np.quantile(env, 0.80)
    act = env > (lo + VOCAL_ACT_THR * (hi - lo))
    act = _fill_short_gaps(act, max(1, int(GAP_CLOSE_S / FT)))
    act = _remove_short_runs(act, max(1, int(SPIKE_OPEN_S / FT)))
    return vonset, act.astype(np.float32)


def separate_vocals(model, device, path):
    audio, sr = sf.read(path, always_2d=True)       # (N, C)
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    audio = audio.T.astype(np.float32)              # (C, N)
    if sr != model.samplerate:
        g = math.gcd(sr, model.samplerate)
        audio = resample_poly(audio, model.samplerate // g, sr // g).astype(np.float32)
    ref = torch.from_numpy(audio).mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    x = (torch.from_numpy(audio) - mean) / std
    with torch.no_grad():
        src = apply_model(model, x[None], device=device, shifts=0, split=True, overlap=0.1, progress=False)[0]
    vocals = src[model.sources.index("vocals")] * std + mean
    mono = vocals.mean(0).numpy().astype(np.float32)
    g = math.gcd(model.samplerate, SR)
    if model.samplerate != SR:
        mono = resample_poly(mono, SR // g, model.samplerate // g).astype(np.float32)
    return mono


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=700)
    ap.add_argument("--start", type=int, default=0)
    args = ap.parse_args()
    from demucs.pretrained import get_model
    from demucs.apply import apply_model
    global apply_model
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = get_model("htdemucs").eval().to(device)
    os.makedirs(OUT, exist_ok=True)
    index = json.load(open(os.path.join(ROOT, "index.json"), encoding="utf-8"))
    recs = [r for r in index["kept"] if os.path.exists(os.path.join(CACHE, f"{r['id']}.npz"))]
    # 优先 2~4 分钟的典型歌曲：分离更快，时长分布也更接近玩家会选的歌
    def _dur(r):
        try:
            return float(np.load(os.path.join(CACHE, f"{r['id']}.npz"))["dur"])
        except Exception:
            return 999.0
    recs = sorted(recs, key=lambda r: (0 if 120 <= _dur(r) <= 260 else 1, _dur(r)))
    recs = recs[args.start:args.start + args.limit]
    todo = [r for r in recs if not os.path.exists(os.path.join(OUT, f"{r['id']}.npz"))]
    print(json.dumps({"device": device, "selected": len(recs), "todo": len(todo)}), flush=True)
    t0 = time.time(); done = fail = 0
    for i, rec in enumerate(todo):
        try:
            ext = os.path.join(ROOT, rec["dir"])
            mono = separate_vocals(model, device, _resolve_audio(ext, rec["audio"]))
            vonset, vact = vocal_targets(mono)
            T = np.load(os.path.join(CACHE, f"{rec['id']}.npz"))["feat"].shape[0]
            if len(vonset) < T:
                vonset = np.pad(vonset, (0, T - len(vonset))); vact = np.pad(vact, (0, T - len(vact)))
            np.savez_compressed(os.path.join(OUT, f"{rec['id']}.npz"),
                                vonset=vonset[:T].astype(np.float32), vact=vact[:T].astype(np.float32))
            done += 1
        except Exception as e:
            fail += 1
            print(f"[fail] {rec['id']}: {e}", flush=True)
        if (i + 1) % 20 == 0:
            el = time.time() - t0
            print(f"{i+1}/{len(todo)} done={done} fail={fail} {el:.0f}s eta {el/(i+1)*(len(todo)-i-1):.0f}s", flush=True)
    print(json.dumps({"done": done, "fail": fail, "sec": round(time.time() - t0)}), flush=True)


if __name__ == "__main__":
    main()
