"""NING Beat ML 写谱 sidecar：PCM(f32 mono 22050) -> v3.6 谱面 JSON。

由 Electron 主进程调用：
  python chartnet-infer.py --pcm <file.f32> --diff normal --model <chartnet.onnx> [--out <file.json>]

依赖：numpy + onnxruntime（随包 gpu-runtime 已带；无则找系统 python）。
输出：stdout 打一行 JSON（谱面对象），日志走 stderr。
"""
import argparse, json, math, os, sys, time
import numpy as np
from scipy.ndimage import median_filter

SR = 22050
N_FFT = 1024
HOP = 256
N_MEL = 80
FMIN = 20.0
FMAX = SR / 2.0
FT = HOP / SR
TYPE_NAMES = ["click", "hold", "flick", "drag"]

DIFF_CFG = {
    #         th    subdiv  min_gap  max_per_sec
    "normal": (0.46, 2,      4,       6.0),
    "hard":   (0.36, 4,      2,       9.0),
}
HOLD_MIN = 0.45   # 长条短于该秒数 → 转点击
HOLD_DRAG = 1.60  # 长条长于该秒数 → 转拖划

# ---- 人声感知留白（v3.7）----
VOCAL_SMOOTH_S = 0.50   # 人声能量包络平滑窗
VOCAL_ACT_THR = 0.35    # 活跃阈值：p20 + 0.35*(p80-p20)
GAP_CLOSE_S = 0.90      # 句内短间隙闭合（<0.9s 的不活跃视为句内换气，仍算人声段）
SPIKE_OPEN_S = 0.50     # 短活跃尖刺剔除（<0.5s）
BREATH_GAP_S = 2.20     # 人声段内不活跃 < 2.2s = 气口 → 整段留白；≥ 2.2s = 间奏 → 恢复鼓点
DRUM_PF = 0.40          # 鼓点主导判据：pflux 高于
DRUM_HF = 0.30          # 且 hflux 低于
DRUM_DIFF = 0.60        # 且 pflux-hflux 差值大于（z 分数）


def _fill_short_gaps(mask, max_gap):
    """把短于 max_gap 的 False 段填成 True（句内换气仍算人声活跃）。"""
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
    """把短于 max_run 的 True 段置 False（剔除误检尖刺）。"""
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


def vocal_activity(feat):
    """人声/乐音活跃掩码：谐波 mel 能量（跳过低频轰鸣段）自适应阈值 + 形态学清理。"""
    hmel = feat[:, 81:161].astype(np.float32)
    env = hmel[:, 8:78].mean(axis=1)
    k = max(1, int(VOCAL_SMOOTH_S / FT))
    env = np.convolve(env, np.ones(k, dtype=np.float32) / k, mode="same")
    lo, hi = np.quantile(env, 0.20), np.quantile(env, 0.80)
    act = env > (lo + VOCAL_ACT_THR * (hi - lo))
    act = _fill_short_gaps(act, max(1, int(GAP_CLOSE_S / FT)))
    act = _remove_short_runs(act, max(1, int(SPIKE_OPEN_S / FT)))
    return act


def breath_mask(act):
    """True = 气口（应留白）：人声段内短不活跃间隙；长间隙（间奏）返回 False。"""
    n = len(act); sil = np.zeros(n, dtype=bool); i = 0
    while i < n:
        if not act[i]:
            j = i
            while j < n and not act[j]:
                j += 1
            if (j - i) * FT < BREATH_GAP_S:
                sil[i:j] = True
            i = j
        else:
            i += 1
    return sil


def mel_filterbank():
    hz = np.linspace(0, SR / 2, N_FFT // 2 + 1)
    mmin = 2595.0 * math.log10(1 + FMIN / 700.0)
    mmax = 2595.0 * math.log10(1 + FMAX / 700.0)
    mels = np.linspace(mmin, mmax, N_MEL + 2)
    hz_mels = 700.0 * (10 ** (mels / 2595.0) - 1)
    fbank = np.zeros((N_MEL, N_FFT // 2 + 1), dtype=np.float32)
    for i in range(N_MEL):
        l, c, r = hz_mels[i], hz_mels[i + 1], hz_mels[i + 2]
        for j, f in enumerate(hz):
            if l <= f <= c:
                fbank[i, j] = (f - l) / (c - l) if c > l else 0
            elif c < f <= r:
                fbank[i, j] = (r - f) / (r - c) if r > c else 0
    return fbank


_FBANK = mel_filterbank()


def extract(wav):
    if np.max(np.abs(wav)) > 1.0:
        wav = wav / np.max(np.abs(wav))
    win = np.hanning(N_FFT).astype(np.float32)
    n_frames = 1 + (len(wav) - N_FFT) // HOP
    if n_frames <= 0:
        raise ValueError("audio too short")
    frames = np.lib.stride_tricks.sliding_window_view(wav, N_FFT)[::HOP][:n_frames]
    mag = np.abs(np.fft.rfft(frames * win, n=N_FFT))
    mel = (_FBANK @ mag.T).T
    mel = np.log(mel + 1e-6).astype(np.float32)
    # mel 域 HPSS（与训练特征 v2 同构）：时间轴中值 = 谐波（人声/乐音），残差 = 打击（鼓）
    hmel = median_filter(mel, size=(1, 37), mode="nearest").astype(np.float32)
    pmel = mel - hmel
    def _flux(m):
        d = np.diff(m, axis=0)
        f = np.clip(d, 0, None).mean(axis=1)
        f = np.concatenate([[0.0], f])
        mu, sd = f.mean(), f.std() + 1e-6
        return (f - mu) / sd
    flux = _flux(mel)
    hflux = _flux(hmel)
    pflux = _flux(pmel)
    feat = np.concatenate([mel, flux[:, None], hmel, hflux[:, None], pflux[:, None]], axis=1)
    return feat.astype(np.float32), len(wav) / SR


def run_onnx(model_path, feat):
    import onnxruntime as ort
    provs = ort.get_available_providers()
    if "CUDAExecutionProvider" in provs:
        provs = ["CUDAExecutionProvider", "CPUExecutionProvider"]
    else:
        provs = ["CPUExecutionProvider"]
    so = ort.SessionOptions()
    so.intra_op_num_threads = min(8, os.cpu_count() or 4)
    sess = ort.InferenceSession(model_path, sess_options=so, providers=provs)
    outs = sess.run(None, {"feat": feat[None].astype(np.float32)})
    print("[ml] providers=%s frames=%d" % (sess.get_providers(), feat.shape[0]), file=sys.stderr)
    return outs[0][0], outs[1][0], outs[2][0]  # onset (T,), lane (T,4), type (T,4)


def peak_pick(prob, th, min_gap=4, local=3):
    cand = []
    for t in range(local, len(prob) - local):
        if prob[t] >= th and prob[t] == prob[t - local:t + local + 1].max():
            cand.append((float(prob[t]), t))
    cand.sort(reverse=True)
    taken = []
    for _, t in cand:
        if all(abs(t - u) >= min_gap for u in taken):
            taken.append(t)
    taken.sort()
    return taken


def estimate_tempo(env):
    best = (0.0, None)
    lo, hi = int(0.35 / FT), int(0.8 / FT)
    e = env - env.mean()
    n = len(e)
    for lag in range(lo, hi + 1):
        s = float(np.dot(e[:n - lag], e[lag:])) / (n - lag)
        if s > best[0]:
            best = (s, lag)
    lag = best[1] if best[1] else int(0.5 / FT)
    bpm = 60.0 / (lag * FT)
    while bpm < 80:
        bpm *= 2
    while bpm > 175:
        bpm /= 2
    return bpm


def beat_grid(env, period):
    n = len(env)
    kmax = max(1, int(period / FT))
    best = (-1.0, 0)
    for k in range(kmax):
        idx = np.arange(k, n, kmax)
        s = float(env[idx].sum())
        if s > best[0]:
            best = (s, k)
    return best[1] * FT


def downbeat_offset(env, phase, period):
    n = len(env)
    kmax = max(1, int(period / FT))
    scores = []
    for o in range(4):
        idx = np.arange(int((phase + o * period) / FT), n, kmax * 4)
        scores.append(float(env[idx].sum()) if len(idx) else -1.0)
    return int(np.argmax(scores))


def snap(t, phase, period, subdiv):
    step = period / subdiv
    k = round((t - phase) / step)
    return max(0.0, phase + k * step)


def pitch_centroid(mel, frame):
    f = min(max(frame, 0), mel.shape[0] - 1)
    band = mel[max(0, f - 2):f + 3, :80].mean(axis=0)
    band = band[5:75]
    w = np.clip(band - band.mean(), 0, None) + 1e-6
    c = float((w * np.arange(len(w))).sum() / w.sum() / len(w))  # 0..1
    return c


def build_chart(pcm_path, diff_key, model_path, sr_expected):
    t0 = time.time()
    wav = np.fromfile(pcm_path, dtype=np.float32)
    if sr_expected and sr_expected != SR:
        # 线性重采样兜底（正常情况下渲染端已重采样到 22050）
        n_out = int(len(wav) * SR / sr_expected)
        idx = np.linspace(0, len(wav) - 1, n_out)
        wav = np.interp(idx, np.arange(len(wav)), wav).astype(np.float32)
    feat, dur = extract(wav)
    print("[ml] feature %.1fs dur=%.1fs" % (time.time() - t0, dur), file=sys.stderr)
    onset, lane, typ = run_onnx(model_path, feat)
    print("[ml] infer %.1fs" % (time.time() - t0), file=sys.stderr)

    th, subdiv, min_gap, max_per_sec = DIFF_CFG.get(diff_key, DIFF_CFG["normal"])
    period = 60.0 / estimate_tempo(onset)
    bpm = 60.0 / period
    phase = beat_grid(onset, period)
    down = downbeat_offset(onset, phase, period)

    frames = peak_pick(onset, th, min_gap=min_gap)
    probs = onset[frames] if len(frames) else np.array([0.0])
    p85 = float(np.quantile(probs, 0.85))
    cents = [pitch_centroid(feat, t) for t in frames]

    # ---- 人声感知过滤（气口留白 + 人声段屏蔽鼓点）：默认关闭，设 NB_VOCAL_FILTER=1 启用 ----
    if os.environ.get("NB_VOCAL_FILTER", "0") == "1":
        act = vocal_activity(feat)
        sil = breath_mask(act)
        hflux, pflux = feat[:, 161], feat[:, 162]
        drum_only = (pflux > DRUM_PF) & (hflux < DRUM_HF) & ((pflux - hflux) > DRUM_DIFF)
        n0 = len(frames)
        frames = [t for t in frames
                  if not sil[t] and not (act[t] and drum_only[t])]
        n_drop = n0 - len(frames)
        breath_sec = float(sil.sum() * FT)
        print("[ml] vocal filter: %d -> %d frames (-%d), breath %.1fs, act %.0f%%"
              % (n0, len(frames), n_drop, breath_sec, act.mean() * 100), file=sys.stderr)
    LANES_X = [-405, -135, 135, 405]

    cells = {}
    order = []
    for t, c in zip(frames, cents):
        snapt = round(snap(t * FT, phase, period, subdiv), 4)
        if snapt > dur - 0.05:
            continue
        if snapt not in cells:
            cells[snapt] = []
            order.append(snapt)
        cells[snapt].append((float(onset[t]), t, c))
    kept = []
    last_t = -1.0
    min_dt = 1.0 / max_per_sec
    for snapt in order:
        lst = sorted(cells[snapt], reverse=True)
        if snapt - last_t < min_dt and lst[0][0] < p85:
            continue
        kept.append((snapt, lst))
        last_t = snapt

    notes = []
    counts = {"click": 0, "hold": 0, "flick": 0, "drag": 0}
    for j, (snapt, lst) in enumerate(kept):
        p, t, c = lst[0]
        name = TYPE_NAMES[int(typ[t].argmax())]
        accent = 1 if p >= p85 else 0
        if name == "click" and accent:
            if j + 1 < len(kept) and kept[j + 1][0] - snapt >= period:
                name = "hold"
            elif c >= 0.6:
                name = "flick"
        lane = max(0, min(3, int(round(c * 3.999))))  # 音高质心 -> 0..3
        note = {"t": snapt, "lane": lane, "x": LANES_X[lane], "type": name, "a": accent}
        if name == "hold":
            hold_beats = 1
            if j + 1 < len(kept):
                hold_beats = max(0.5, min(hold_beats, (kept[j + 1][0] - snapt) / period))
            note["dur"] = round(hold_beats * period, 4)
            if note["dur"] < HOLD_MIN:      # 短长条没有按住的意义 → 点击
                note["type"] = "click"
                note.pop("dur", None)
            elif note["dur"] > HOLD_DRAG:   # 超长长条 → 拖划，增加趣味性
                note["type"] = "drag"
                note.pop("dur", None)
        counts[note["type"]] += 1
        notes.append(note)
        if len(lst) >= 2 and lst[1][0] >= p85 * 0.8:
            lane2 = (lane + (1 if lane < 2 else -1)) % 4
            if lane2 != lane:
                notes.append({"t": snapt, "lane": lane2, "x": LANES_X[lane2],
                              "type": "click", "a": 1, "chord": 2})
                counts["click"] += 1

    notes.sort(key=lambda n: n["t"])
    # 波形概览（选曲界面展示）
    bins = 160
    step = max(1, len(wav) // bins)
    wave = []
    for i in range(bins):
        seg = wav[i * step:(i + 1) * step]
        wave.append(round(float(np.max(np.abs(seg))) if len(seg) else 0.0, 3))

    total = len(notes)
    chart = {
        "version": 3.6,
        "lanes": 4,
        "bpm": round(bpm, 2),
        "firstBeat": round(phase, 3),
        "beats": [round(phase + k * period, 4) for k in range(int(dur / period) + 4)],
        "down": down,
        "duration": round(dur, 2),
        "difficulty": diff_key,
        "notes": notes,
        "stats": {"total": total, "real": total, "click": counts["click"], "hold": counts["hold"],
                  "flick": counts["flick"], "drag": counts["drag"], "accent": sum(1 for n in notes if n.get("a")),
                  "chord": sum(1 for n in notes if n.get("chord")),
                  "nps": round(total / max(1, dur), 2)},
        "ml": {"th": th, "subdiv": subdiv, "bpmEst": round(bpm, 2), "phase": round(phase, 3)},
        "refined": True,
        "wave": wave,
    }
    print("[ml] chart %d notes in %.1fs total" % (total, time.time() - t0), file=sys.stderr)
    return chart


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pcm", required=True)
    ap.add_argument("--diff", default="normal")
    ap.add_argument("--model", required=True)
    ap.add_argument("--sr", type=int, default=SR)
    ap.add_argument("--out", default="")
    a = ap.parse_args()
    chart = build_chart(a.pcm, a.diff, a.model, a.sr)
    line = json.dumps(chart, ensure_ascii=False, separators=(",", ":"))
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(line)
        print(json.dumps({"ok": True, "out": a.out, "notes": len(chart["notes"])}))
    else:
        print(line)


if __name__ == "__main__":
    main()
