# -*- coding: utf-8 -*-
"""v7 音节参数扫描：SYLL_TH × SYLL_TOL，困难档跑评估选最优。"""
import io, contextlib, importlib.util, json, sys, collections

BPM = 131.05


def rat(v):
    return v[0] + v[1] / v[2] if isinstance(v, list) else v


def load_ref():
    j = json.load(open(r"E:\NINGBeat\ml\reference\drama-ref-chart.json", encoding="utf-8"))
    return [rat(n["startTime"]) / BPM * 60.0
            for line in j["judgeLineList"] for n in line.get("notes") or [] if not n.get("isFake")]


def f1_at(ours_t, ref_t, tol, offset):
    m_ref = [False] * len(ref_t)
    hit = 0
    for t in ours_t:
        best, bi = tol + 1e9, -1
        for i, r in enumerate(ref_t):
            d = abs(t + offset - r)
            if d < best:
                best, bi = d, i
        if bi >= 0 and best <= tol and not m_ref[bi]:
            m_ref[bi] = True
            hit += 1
    p = hit / len(ours_t) if ours_t else 0.0
    r = hit / len(ref_t) if ref_t else 0.0
    f = 2 * p * r / (p + r) if p + r > 0 else 0.0
    return p, r, f


spec = importlib.util.spec_from_file_location("v7", r"E:\NINGBeat\desktop-game\chartnet-infer-v7.py")
v7 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v7)

ref_t = sorted(load_ref())
out = json.load(open(r"E:\NINGBeat\ml\generated\drama-refaudio-ml7-hard.json", encoding="utf-8")) if False else None

for th in (0.28, 0.35, 0.42):
    for tol in (0.15, 0.18):
        v7.SYLL_TH["hard"] = th
        v7.SYLL_TOL_S = tol
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            c = v7.build_chart(r"E:\NINGBeat\ml\generated\drama-refaudio.f32", "hard",
                               r"E:\NINGBeat\models\chartnet.onnx", 22050)
        ot = sorted(n["t"] for n in c["notes"])
        best = (-1, 0)
        for off10 in range(-200, 201, 10):
            _, _, f = f1_at(ot, ref_t, 0.10, off10 / 1000.0)
            if f > best[0]:
                best = (f, off10 / 1000.0)
        p, r, f = f1_at(ot, ref_t, 0.10, best[1])
        s = c["stats"]
        print("TH=%.2f TOL=%.2f -> n=%d F1@100=%.3f (P=%.3f R=%.3f off=%+.2f) 押率=%.1f%% hold=%.1f%%"
              % (th, tol, s["total"], f, p, r, best[1],
                 100.0 * s["chord"] / max(1, s["total"]), 100.0 * s["hold"] / max(1, s["total"])))
