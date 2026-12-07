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
HOLD_MIN_CFG = {"normal": 0.45, "hard": 0.22}  # 曲库长条多为 0.25/0.5 拍短按，困难档放开短长条（v8 调校：0.30→24% 过低，0.22 保住 0.5 拍短按）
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

# ---- P0 音源仲裁（v6 实验：STRUM stem-arbiter 思路）----
GATE_SMOOTH_S = 0.15    # 人声 stem 能量包络平滑窗
GATE_THR_LO = 0.20      # 自适应阈值下分位（p20）
GATE_THR_K = 0.25       # 阈值 = p20 + 0.25*(p85-p20)
VACT_GATE_CAP = 0.5     # 门控绝对上限（v9.1）：vocalnet 校准后 vact 有动态范围，分位数阈值会
                        # 把"电音处理人声"段整段错杀（Drama hook 实测 98% 帧被删）；相对阈值
                        # 只用于让饱和型旧模型继续生效，绝不许超过 0.5 这个绝对语义线
# ---- P0 双押收紧（v6 实验）----
CHORD_BEAT_TOL = 0.040  # 双押只允许落在整拍位 ±40ms
CHORD_CFG = {           # (第二音概率阈值系数, 最小间隔拍数) —— 按难度取松紧
    "normal": (0.90, 1.0),
    "hard":   (0.75, 1.0),
}

# ---- P1 音节锚定（v7）：音符必须落在人声音节起音上 ----
SYLL_TH = {"normal": 0.35, "hard": 0.28}  # VocalNet 起音概率阈值（Drama 基准扫描选定）
SYLL_TOL_S = 0.15        # 音符与音节锚点的最大偏移
SYLL_MIN_GAP = 4         # 音节锚点最小帧距

# ---- P2 密度规划（v7）：人声覆盖率决定每段音量上限 ----
PLAN_BIN_S = 15.0
PLAN_TARGET = {"normal": 2.5, "hard": 3.5}  # 全曲平均目标 nps（hard 对标曲库 IN）

# ---- flick 收紧（v7）：曲库 flick 占比仅 7%，只给最高重音 ----
FLICK_P_Q = 0.95
FLICK_C_MIN = 0.65

# ---- 重音双押（v7）：整拍位强重音追加伴音，对标曲库 18% 双押率 ----
CHORD_ACCENT_Q = 0.80   # 音符概率 ≥ p80 即可追加伴音（对标曲库 18% 双押率）

# ---- v8.1 普适后处理：拖音补长条 / 副歌密度豁免 / 弱人声救援 ----
# 所有阈值均为相对量（比例/分位数/覆盖率），不针对任何单曲调参。
SUSTAIN_MIN_S = 1.60       # 相邻音符间隔超过该秒数且区间内人声活跃 → 就近整拍补长条
SUSTAIN_COV = 0.60         # 补长条区间的人声活跃覆盖率下限
SUSTAIN_MAX_BEATS = 4      # 补出长条的最大拍数
DENSE_COV = 0.75           # 密度桶人声覆盖率达到该值 → 视为副歌级，容量放宽
DENSE_CAP_K = 1.0           # 副歌级桶的容量放大系数（实测：>1 只会把 nps 顶破目标并稀释长条占比，F1 无增益 → 默认中性，机制保留供后续调参）
SYLL_RESCUE_RATIO = 0.60   # 弱人声救援阈值 = 基础阈值 × 该比例
SYLL_RESCUE_SPAN_S = 3.0   # 有声区连续该时长无音节锚点 → 触发救援扫描


def vocal_stem_env(vocal_path, n_frames):
    """人声 stem f32(22050 mono) -> 帧级能量包络，长度对齐特征帧。"""
    w = np.fromfile(vocal_path, dtype=np.float32)
    nf = len(w) // HOP
    w = w[:nf * HOP].reshape(nf, HOP)
    env = np.sqrt((w.astype(np.float64) ** 2).mean(axis=1)).astype(np.float32)
    k = max(1, int(GATE_SMOOTH_S / FT))
    env = np.convolve(env, np.ones(k, dtype=np.float32) / k, mode="same")
    out = np.zeros(n_frames, dtype=np.float32)
    m = min(n_frames, len(env))
    out[:m] = env[:m]
    return out


def run_vocal_onnx(model_path, feat):
    """VocalNet（models/vocalnet.onnx，发布包自带）：输出人声起音概率 (T,) 与人声活跃概率 (T,)。"""
    import onnxruntime as ort
    # 强制 CPU：游戏进程会注入 NVIDIA DLL 让 CUDA EP 被加载，但游戏占用显存时
    # cuDNN 初始化会 INTERNAL_ERROR 崩溃（2026-12-05 线上事故），写谱推理 CPU 足够快。
    provs = ["CPUExecutionProvider"]
    so = ort.SessionOptions()
    so.intra_op_num_threads = min(8, os.cpu_count() or 4)
    sess = ort.InferenceSession(model_path, sess_options=so, providers=provs)
    outs = sess.run(None, {"feat": feat[None].astype(np.float32)})
    return outs[0][0], outs[1][0]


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


def run_onnx(model_path, feat, vocal_probs=None):
    import onnxruntime as ort
    # 强制 CPU（同 run_vocal_onnx：避免游戏占显存时 cuDNN 崩溃）
    provs = ["CPUExecutionProvider"]
    so = ort.SessionOptions()
    so.intra_op_num_threads = min(8, os.cpu_count() or 4)
    sess = ort.InferenceSession(model_path, sess_options=so, providers=provs)
    try:
        in_ch = int(sess.get_inputs()[0].shape[-1])
    except Exception:
        in_ch = feat.shape[1]
    x = feat
    if in_ch > feat.shape[1]:                    # v8 融合模型：追加 VocalNet 两路概率
        if vocal_probs is None:
            print("[ml] WARN: model expects %d ch but vocalnet missing, zero-fill" % in_ch, file=sys.stderr)
            x = np.concatenate([feat, np.zeros((feat.shape[0], in_ch - feat.shape[1]), dtype=np.float32)], axis=1)
        else:
            vprob, vact = vocal_probs
            n = feat.shape[0]
            vp = np.zeros((n, in_ch - feat.shape[1]), dtype=np.float32)
            m = min(n, len(vprob)); vp[:m, 0] = np.asarray(vprob[:m], dtype=np.float32)
            m2 = min(n, len(vact)); vp[:m2, 1] = np.asarray(vact[:m2], dtype=np.float32)
            x = np.concatenate([feat, vp], axis=1)
    outs = sess.run(None, {"feat": x[None].astype(np.float32)})
    print("[ml] providers=%s frames=%d ch=%d" % (sess.get_providers(), feat.shape[0], x.shape[1]), file=sys.stderr)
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


def build_chart(pcm_path, diff_key, model_path, sr_expected, vocal_path=None):
    t0 = time.time()
    wav = np.fromfile(pcm_path, dtype=np.float32)
    if sr_expected and sr_expected != SR:
        # 线性重采样兜底（正常情况下渲染端已重采样到 22050）
        n_out = int(len(wav) * SR / sr_expected)
        idx = np.linspace(0, len(wav) - 1, n_out)
        wav = np.interp(idx, np.arange(len(wav)), wav).astype(np.float32)
    feat, dur = extract(wav)
    print("[ml] feature %.1fs dur=%.1fs" % (time.time() - t0, dur), file=sys.stderr)

    # ---- VocalNet 先行（v8 融合模型需要它的两路概率作为额外输入通道）----
    vn_path = os.path.join(os.path.dirname(os.path.abspath(model_path)), "vocalnet.onnx")
    vprob = vact = None
    amask = None
    if os.path.exists(vn_path):
        vprob_r, vact_r = run_vocal_onnx(vn_path, feat)
        vprob = np.asarray(vprob_r, dtype=np.float32)[:feat.shape[0]]
        vact = np.asarray(vact_r, dtype=np.float32)[:feat.shape[0]]
        # 人声活跃掩码（v8.1 提前计算，P1 救援 / P2 密度 / 拖音长条共用）
        a = np.zeros(feat.shape[0], dtype=np.float32)
        m = min(feat.shape[0], len(vact))
        a[:m] = vact[:m]
        a_lo = float(np.quantile(a, 0.20))
        a_hi = float(np.quantile(a, 0.85))
        amask = a >= min(a_lo + 0.25 * (a_hi - a_lo), VACT_GATE_CAP)
    onset, lane, typ = run_onnx(model_path, feat,
                                vocal_probs=(vprob, vact) if vprob is not None else None)
    print("[ml] infer %.1fs" % (time.time() - t0), file=sys.stderr)

    th, subdiv, min_gap, max_per_sec = DIFF_CFG.get(diff_key, DIFF_CFG["normal"])
    period = 60.0 / estimate_tempo(onset)
    bpm = 60.0 / period
    phase = beat_grid(onset, period)
    down = downbeat_offset(onset, phase, period)

    frames = peak_pick(onset, th, min_gap=min_gap)

    # ---- VocalNet 概率已在推理前计算（v8 融合输入）；此处仅复用 ----
    gate_src = None

    # ---- P0 音源仲裁：人声能量门控，无源能量的音符直接抑制 ----
    if vocal_path:
        gate_src = vocal_stem_env(vocal_path, feat.shape[0])
        gate_tag = "stem"
    elif vact is not None:
        gate_src = vact
        gate_tag = "vocalnet"
    else:
        gate_src = None
    if gate_src is not None:
        g = np.zeros(feat.shape[0], dtype=np.float32)
        m = min(feat.shape[0], len(gate_src))
        g[:m] = gate_src[:m]
        g_lo = float(np.quantile(g, GATE_THR_LO))
        g_hi = float(np.quantile(g, 0.85))
        gthr = min(g_lo + GATE_THR_K * (g_hi - g_lo), VACT_GATE_CAP)
        n0 = len(frames)
        frames = [t for t in frames if t < len(g) and g[t] >= gthr]
        print("[ml] stem gate(%s): %d -> %d frames (-%d), thr=%.4f"
              % (gate_tag, n0, len(frames), n0 - len(frames), gthr), file=sys.stderr)

    # ---- P1 音节锚定：音符必须落在人声音节起音 ±SYLL_TOL 上，同一音节只留最强 ----
    if vprob is not None:
        syll_frames = peak_pick(vprob, SYLL_TH.get(diff_key, 0.50), min_gap=SYLL_MIN_GAP)
        # ---- v8.1 弱人声救援：有声区连续 3s 无音节锚点 → 降阈值补扫 ----
        # 轻声/气声/重效果器人声的起音概率偏低，统一阈值会整段漏掉；
        # 救援规则只看"有人声且长时间没锚点"，任何歌通用。
        if syll_frames and amask is not None:
            resc_th = SYLL_TH.get(diff_key, 0.50) * SYLL_RESCUE_RATIO
            n_f = feat.shape[0]
            near = np.zeros(n_f, dtype=bool)
            span = int(SYLL_RESCUE_SPAN_S / FT)
            for f in syll_frames:
                near[max(0, f - span):min(n_f, f + span)] = True
            add = []
            i = 0
            while i < n_f:
                if amask[i] and not near[i]:
                    j = i
                    while j < n_f and amask[j] and not near[j]:
                        j += 1
                    if (j - i) * FT >= SYLL_RESCUE_SPAN_S and vprob is not None:
                        pk = peak_pick(vprob[i:j], resc_th, min_gap=SYLL_MIN_GAP)
                        add.extend(f + i for f in pk)
                    i = j
                else:
                    i += 1
            if add:
                syll_frames = sorted(set(syll_frames) | set(add))
                print("[ml] syllable rescue: +%d anchors (th x %.2f)"
                      % (len(add), SYLL_RESCUE_RATIO), file=sys.stderr)
        if syll_frames:
            import bisect
            syll_t = [f * FT for f in syll_frames]
            anchored = {}
            n0 = len(frames)
            for t in frames:
                tt = t * FT
                i = bisect.bisect_left(syll_t, tt)
                bj = -1
                for j in (i - 1, i):
                    if 0 <= j < len(syll_t) and abs(syll_t[j] - tt) <= SYLL_TOL_S:
                        if bj < 0 or abs(syll_t[j] - tt) < abs(syll_t[bj] - tt):
                            bj = j
                if bj >= 0:
                    key = syll_frames[bj]
                    if key not in anchored or onset[t] > onset[anchored[key]]:
                        anchored[key] = t
            frames = sorted(anchored.values())
            print("[ml] syllable anchor: %d -> %d frames (-%d)"
                  % (n0, len(frames), n0 - len(frames)), file=sys.stderr)

    # ---- P2 密度规划：每段音量上限 = 目标 nps × 人声活跃覆盖率 ----
    if vact is not None and amask is not None:
        target = PLAN_TARGET.get(diff_key, 2.5)
        nb = max(1, int(dur / PLAN_BIN_S) + 1)
        bin_frames = int(PLAN_BIN_S / FT)
        bybin = {}
        for t in frames:
            bybin.setdefault(int((t * FT) / PLAN_BIN_S), []).append(t)
        kept_frames = []
        n_trim = 0
        n_dense = 0
        for b in range(nb):
            lst = bybin.get(b, [])
            if not lst:
                continue
            s0 = b * bin_frames
            cov = float(amask[s0:s0 + bin_frames].mean()) if s0 < len(amask) else 0.0
            cap = max(3, int(round(target * PLAN_BIN_S * (0.45 + 0.9 * cov))))
            if cov >= DENSE_COV:
                # v8.1 副歌级人声覆盖：放宽容量，避免副歌被一刀切删薄
                cap = max(6, int(round(cap * DENSE_CAP_K)))
                n_dense += 1
            if len(lst) > cap:
                lst = sorted(lst, key=lambda x: onset[x], reverse=True)[:cap]
                n_trim += 1
            kept_frames.extend(lst)
        frames = sorted(kept_frames)
        print("[ml] density plan: %d/%d bins trimmed, %d dense-relaxed (target %.1f nps)"
              % (n_trim, nb, n_dense, target), file=sys.stderr)

    probs = onset[frames] if len(frames) else np.array([0.0])
    p85 = float(np.quantile(probs, 0.85))
    p95 = float(np.quantile(probs, FLICK_P_Q))
    cents = [pitch_centroid(feat, t) for t in frames]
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
    last_chord_t = -1e9
    chord_acc_p = float(np.quantile([x[0][0] for _, x in kept], CHORD_ACCENT_Q)) if kept else 0.0
    hold_keep_p = float(np.quantile([x[0][0] for _, x in kept], 0.70)) if kept else 0.0  # 短长条保留门槛（对标曲库 38% hold）

    # ---- v8.1 拖音补长条：人声活跃区内连续无音符的拖音段 → 整拍补一个长条 ----
    # 对应真人谱师的惯用表达：一个音节的尾音拖多久，长条就按多久。任何歌通用。
    sustain_snaps = {}
    if amask is not None and len(kept) >= 2:
        for j in range(len(kept) - 1):
            ga, gb = kept[j][0], kept[j + 1][0]
            if gb - ga < SUSTAIN_MIN_S:
                continue
            f0, f1 = int(ga / FT), int(gb / FT)
            seg = amask[f0:f1]
            if seg.size == 0 or float(seg.mean()) < SUSTAIN_COV:
                continue
            ins_t = round(snap(ga + period, phase, period, 1), 4)  # 区间内第一个整拍位
            if ins_t <= ga + 0.30 or ins_t >= gb - 0.30:
                continue
            beats = min(SUSTAIN_MAX_BEATS, (gb - ins_t) / period)
            if beats < 1.0:
                continue
            # 取区间内人声最活跃帧的音高定轨；概率压低，不参与重音/双押判定
            fv = f0
            if vact is not None:
                fv = f0 + int(np.argmax(vact[f0:f1]))
            fv = min(fv, feat.shape[0] - 1)
            pv = float(onset[fv]) * 0.4
            cv = pitch_centroid(feat, fv)
            sustain_snaps[ins_t] = beats
            kept.append((ins_t, [(pv, fv, cv)]))
        kept.sort(key=lambda x: x[0])
    if sustain_snaps:
        print("[ml] sustain holds: +%d long notes" % len(sustain_snaps), file=sys.stderr)

    lane_hist = []            # (t, lane) 轨道使用史（P9 均衡用）
    lane_last_t = [-10.0, -10.0, -10.0, -10.0]
    for j, (snapt, lst) in enumerate(kept):
        p, t, c = lst[0]
        sustain = snapt in sustain_snaps
        if sustain:                       # 拖音补出的长条：固定为 hold
            name = "hold"
        else:
            name = TYPE_NAMES[int(typ[t].argmax())]
            if name == "flick" and p < p95:   # 模型 flick 超发：非最高重音一律降级
                name = "click"
        accent = 1 if p >= p85 else 0
        if name == "click" and accent:
            if j + 1 < len(kept) and kept[j + 1][0] - snapt >= 0.5 * period:
                name = "hold"
            elif c >= FLICK_C_MIN and p >= p95:
                name = "flick"
        pitch_lane = max(0, min(3, int(round(c * 3.999))))  # 音高质心 -> 0..3（软引导）
        # ---- P9 轨道均衡（v9.1）：避免同一轨道密集分布 ----
        # 音高质心仍是主引导；对"最近 4 秒内已用过的轨道"按占用次数加惩罚，
        # 同轨 0.25s 内重复出现直接重罚——四轨尽量均匀，音高贴回仅在平手时生效
        lane_pen = []
        for L in range(4):
            pen = 1.2 * abs(L - pitch_lane) + 0.8 * sum(1 for ht, hl in lane_hist if hl == L and snapt - ht < 4.0)
            if snapt - lane_last_t[L] < 0.25:
                pen += 2.0
            if L == pitch_lane:
                pen -= 0.05  # 平手时回到音高偏好
            lane_pen.append(pen)
        lane = lane_pen.index(min(lane_pen))
        lane_hist.append((snapt, lane))
        lane_last_t[lane] = snapt
        hold_min = HOLD_MIN_CFG.get(diff_key, 0.45)
        note = {"t": snapt, "lane": lane, "x": LANES_X[lane], "type": name, "a": accent}
        if name == "hold":
            if sustain:
                hold_beats = sustain_snaps[snapt]  # 拖音长条：跨到下一个音符为止
            else:
                hold_beats = 1
                if j + 1 < len(kept):
                    hold_beats = max(0.5, min(hold_beats, (kept[j + 1][0] - snapt) / period))
            note["dur"] = round(hold_beats * period, 4)
            if note["dur"] < hold_min or (note["dur"] < 0.45 and p < hold_keep_p):
                # 短长条没有按住的意义 → 点击；短按长条按概率门槛保留（v8：对标曲库 hold 占比）
                note["type"] = "click"
                note.pop("dur", None)
            elif note["dur"] > HOLD_DRAG:   # 超长长条 → 拖划，增加趣味性
                note["type"] = "drag"
                note.pop("dur", None)
        counts[note["type"]] += 1
        notes.append(note)
        # ---- P0/P7 双押：整拍位重音双押（第二音概率达标或本音强重音）----
        ck, cmb = CHORD_CFG.get(diff_key, (0.90, 1.0))
        beat_pos = (snapt - phase) / period
        on_beat = abs(beat_pos - round(beat_pos)) * period <= CHORD_BEAT_TOL
        far_enough = snapt - last_chord_t >= cmb * period
        has_second = len(lst) >= 2 and lst[1][0] >= p85 * ck
        is_accent = on_beat and p >= chord_acc_p
        lane2 = (lane + (1 if lane < 2 else -1)) % 4
        if (has_second or is_accent) and on_beat and far_enough and lane2 != lane:
                notes.append({"t": snapt, "lane": lane2, "x": LANES_X[lane2],
                              "type": "click", "a": 1, "chord": 2})
                counts["click"] += 1
                lane_hist.append((snapt, lane2))  # 双押也计入轨道占用
                lane_last_t[lane2] = snapt
                last_chord_t = snapt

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
    ap.add_argument("--vocal", default="", help="人声 stem f32(22050 mono)，可选；传入即启用音源仲裁门控")
    a = ap.parse_args()
    chart = build_chart(a.pcm, a.diff, a.model, a.sr, vocal_path=(a.vocal or None))
    line = json.dumps(chart, ensure_ascii=False, separators=(",", ":"))
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(line)
        print(json.dumps({"ok": True, "out": a.out, "notes": len(chart["notes"])}))
    else:
        print(line)


if __name__ == "__main__":
    main()
