"""端到端自动写谱：模型推理 -> 节拍网格 -> 轨位/hold -> v3.3 chart JSON。

产物交给 tools/phira-export.js 打包成 Phira .pez：
  python ml/export_chart.py --audio song.mp3 --out chart.json
  node tools/phira-export.js --chart chart.json --audio song.mp3 --cover cover.png --out out.pez

设计分工：
- 模型负责「什么时候有音 + 是什么类型」（音频里真实存在的信息）
- 节拍网格负责吸附（人耳听谱是跟拍走的，散拍谱手感差）
- x 轨位用音高质心定位（低音偏左、高音偏右），和弦按密度散开
"""
import argparse, json, os, sys
import numpy as np
import torch

sys.path.insert(0, os.path.dirname(__file__))
from features import extract, SR, HOP
from model import ChartNet

CKPT = os.path.join(os.path.dirname(__file__), "checkpoints", "chartnet.pt")
X_MAX = 675.0 * 0.78      # 与 laneToX 的铺轨宽度一致
TYPE_NAMES = ["click", "hold", "flick", "drag"]
FT = HOP / SR             # 帧长秒

# ---- 人声感知留白（与 desktop-game/chartnet-infer.py v3.7 同构）----
VOCAL_SMOOTH_S = 0.50
VOCAL_ACT_THR = 0.35
GAP_CLOSE_S = 0.90
SPIKE_OPEN_S = 0.50
BREATH_GAP_S = 2.20
DRUM_PF, DRUM_HF, DRUM_DIFF = 0.40, 0.30, 0.60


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


def vocal_activity(feat):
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


def load_all(audio_path):
    pack = torch.load(CKPT, map_location="cpu")
    net = ChartNet()
    net.load_state_dict(pack["state"])
    net.eval()
    feat, dur = extract(audio_path)
    x = torch.from_numpy(feat).float().unsqueeze(0)
    with torch.no_grad():
        out = net(x)
    return {
        "feat": feat, "dur": dur,
        "onset": out["onset"][0].numpy(),
        "lane": out["lane"][0].numpy(),
        "type": out["type"][0].numpy(),
        "epoch": pack.get("epoch"),
    }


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
    """包络自相关估 BPM，折到 80~175。"""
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
    """在 [0, period) 内找网格相位，使格点能量最大；返回 phase 秒。"""
    n = len(env)
    kmax = int(period / FT)
    best = (-1.0, 0)
    for k in range(kmax):
        idx = np.arange(k, n, kmax)
        s = float(env[idx].sum())
        if s > best[0]:
            best = (s, k)
    return best[1] * FT


def downbeat_offset(env, phase, period):
    """4/4 拍：0..3 中哪个 beat 序号是强拍。"""
    n = len(env)
    kmax = int(period / FT)
    scores = []
    for o in range(4):
        idx = np.arange(int((phase + o * period) / FT), n, kmax * 4)
        scores.append(float(env[idx].sum()) if len(idx) else -1.0)
    return int(np.argmax(scores))


def snap(t, phase, period, subdiv):
    """吸附到 1/subdiv 拍。"""
    step = period / subdiv
    k = round((t - phase) / step)
    return max(0.0, phase + k * step)


def pitch_centroid(feat, frame):
    """mel 频带质心（0..1），供 x 定位。"""
    T = feat.shape[0]
    f = min(max(frame, 0), T - 1)
    band = feat[max(0, f - 2):f + 3, :80].mean(axis=0)
    band = band[5:75]
    w = np.clip(band - band.mean(), 0, None) + 1e-6
    return float((w * np.arange(len(w))).sum() / w.sum() / len(w))


def build(audio_path, th, subdiv, min_gap, max_per_sec=6.0):
    d = load_all(audio_path)
    env = d["onset"]
    prob = d["onset"]
    dur = d["dur"]

    bpm = estimate_tempo(env)
    period = 60.0 / bpm
    phase = beat_grid(env, period)
    down = downbeat_offset(env, phase, period)

    frames = peak_pick(prob, th, min_gap=min_gap)
    n_beats = int(dur / period) + 4
    beats = [phase + k * period for k in range(n_beats)]

    # 人声感知过滤（气口留白 + 鼓点屏蔽）：默认关闭，--vocal-filter 启用
    if "--vocal-filter" in sys.argv:
        act = vocal_activity(d["feat"])
        sil = breath_mask(act)
        hflux, pflux = d["feat"][:, 161], d["feat"][:, 162]
        drum_only = (pflux > DRUM_PF) & (hflux < DRUM_HF) & ((pflux - hflux) > DRUM_DIFF)
        n0 = len(frames)
        frames = [t for t in frames if not sil[t] and not (act[t] and drum_only[t])]
        print("[ml] vocal filter: %d -> %d frames (-%d), breath %.1fs, act %.0f%%"
              % (n0, len(frames), n0 - len(frames), sil.sum() * FT, act.mean() * 100), file=sys.stderr)

    # 类型规则兜底：类别不平衡下模型几乎全出 tap，用置信度/音高分位补 hold/flick/drag
    probs = prob[frames]
    p90 = float(np.quantile(probs, 0.90)) if len(probs) else 1.0
    cents = [pitch_centroid(d["feat"], t) for t in frames]
    c90 = float(np.quantile(cents, 0.90)) if len(cents) else 1.0

    # 吸附并按格去重：同一 1/subdiv 格保留最强起音；格内多起音转和弦（≤2 音）
    cells = {}
    order = []
    for t, c in zip(frames, cents):
        snapt = round(snap(t * FT, phase, period, subdiv), 4)
        if snapt > dur - 0.05:
            continue
        if snapt not in cells:
            cells[snapt] = []
            order.append(snapt)
        cells[snapt].append((float(prob[t]), t, c))
    # 密度上限：格距不足（超过 max_per_sec）时跳过弱格
    kept = []
    last_t = -1.0
    min_dt = 1.0 / max_per_sec
    for snapt in order:
        lst = sorted(cells[snapt], reverse=True)
        strong = lst[0]
        if snapt - last_t < min_dt and strong[0] < p90:
            continue
        kept.append((snapt, lst))
        last_t = snapt

    notes = []
    for j, (snapt, lst) in enumerate(kept):
        p, t, c = lst[0]
        name = TYPE_NAMES[int(d["type"][t].argmax())]
        # 规则增强：最强 10% 起音转 hold（有持续感），高音区强起音转 flick
        if name == "click":
            if p >= p90 and j + 1 < len(kept) and kept[j + 1][0] - snapt >= period:
                name = "hold"
            elif p >= p90 and c >= c90:
                name = "flick"
        note = {"t": snapt, "x": round((c - 0.5) * 2 * X_MAX, 1), "type": name}
        if name == "hold":
            hold_beats = 1
            if j + 1 < len(kept):
                hold_beats = max(0.5, min(hold_beats, (kept[j + 1][0] - snapt) / period))
            note["dur"] = round(hold_beats * period, 4)
            if note["dur"] < 0.45:      # 短长条没有按住的意义 → 点击
                note["type"] = "click"
                note.pop("dur", None)
            elif note["dur"] > 1.6:     # 超长长条 → 拖划，增加趣味性
                note["type"] = "drag"
                note.pop("dur", None)
        notes.append(note)
        # 和弦：格内有 ≥2 个起音时加一根散开的音符（同 t 不同 x）
        if len(lst) >= 2 and lst[1][0] >= p90 * 0.8:
            x2 = float(np.clip((lst[1][2] - 0.5) * 2 * X_MAX, -X_MAX, X_MAX))
            if abs(x2 - note["x"]) < 120:
                x2 = float(np.clip(note["x"] + (150 if note["x"] <= 0 else -150), -X_MAX, X_MAX))
            notes.append({"t": snapt, "x": round(x2, 1), "type": "click"})

    return {
        "bpm": round(bpm, 2),
        "duration": round(dur, 2),
        "difficulty": "normal",
        "beats": [round(b, 4) for b in beats],
        "down": down,
        "notes": notes,
        "_meta": {"model_epoch": d["epoch"], "th": th, "subdiv": subdiv,
                  "min_gap_frames": min_gap, "raw_notes": len(frames),
                  "bpm_est": round(bpm, 2), "phase": round(phase, 3)},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--th", type=float, default=0.52)
    ap.add_argument("--subdiv", type=int, default=1, help="每拍细分（2=八分音符）")
    ap.add_argument("--min-gap", type=int, default=6, help="最小间隔帧")
    ap.add_argument("--vocal-filter", action="store_true", help="启用气口留白/鼓点屏蔽（默认关闭）")
    args = ap.parse_args()
    chart = build(args.audio, args.th, args.subdiv, args.min_gap)
    meta = chart.pop("_meta")
    json.dump(chart, open(args.out, "w", encoding="utf-8"), ensure_ascii=False)
    kinds = {}
    for n in chart["notes"]:
        kinds[n["type"]] = kinds.get(n["type"], 0) + 1
    print(json.dumps({"out": args.out, "bpm": chart["bpm"], "down": chart["down"],
                      "notes": len(chart["notes"]), "kinds": kinds, **meta},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
