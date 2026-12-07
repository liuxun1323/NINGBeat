# -*- coding: utf-8 -*-
"""谱面评估：我们的谱 vs 曲库 Drama 正版谱（同一官方音源）。

用法：
  .venv/Scripts/python.exe tools/charteval.py ml/generated/drama-refaudio-ml7-normal.json [hard]

指标：
  - 音符 F1（±50 / ±100ms，全局 offset 搜索 -200..200ms，STRUM 评估法）
  - 分段密度（15s 桶）平均绝对差 / RMSE
  - 双押率、音符类型分布
"""
import json, sys, collections

BPM = 131.05


def rat(v):
    return v[0] + v[1] / v[2] if isinstance(v, list) else v


def load_ref():
    j = json.load(open(r"E:\NINGBeat\ml\reference\drama-ref-chart.json", encoding="utf-8"))
    notes = []
    for line in j["judgeLineList"]:
        for n in line.get("notes") or []:
            if n.get("isFake"):
                continue
            notes.append({"t": rat(n["startTime"]) / BPM * 60.0,
                          "type": {1: "click", 2: "hold", 3: "flick", 4: "drag"}[n["type"]]})
    notes.sort(key=lambda x: x["t"])
    return notes


def load_ours(path):
    j = json.load(open(path, encoding="utf-8"))
    notes = [{"t": n["t"], "type": n["type"], "chord": bool(n.get("chord"))} for n in j["notes"]]
    notes.sort(key=lambda x: x["t"])
    return notes, j.get("duration", notes[-1]["t"] if notes else 0)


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


def best_offset(ours_t, ref_t, tol):
    best = (-1, 0)
    for off10 in range(-200, 201, 10):
        _, _, f = f1_at(ours_t, ref_t, tol, off10 / 1000.0)
        if f > best[0]:
            best = (f, off10 / 1000.0)
    return best[1]


def density_curve(ts, dur, bin_s=15.0):
    nb = max(1, int(dur / bin_s) + 1)
    c = collections.Counter(int(t / bin_s) for t in ts)
    return [c.get(k, 0) / bin_s for k in range(nb)]


def main():
    ours_path = sys.argv[1]
    ref = load_ref()
    ours, dur = load_ours(ours_path)
    ot = [n["t"] for n in ours]
    rt = [n["t"] for n in ref]

    off50 = best_offset(ot, rt, 0.05)
    off100 = best_offset(ot, rt, 0.10)
    p5, r5, f5 = f1_at(ot, rt, 0.05, off50)
    p10, r10, f10 = f1_at(ot, rt, 0.10, off100)

    dc_o = density_curve(ot, dur)
    dc_r = density_curve(rt, 215.0)
    n = min(len(dc_o), len(dc_r))
    mad = sum(abs(dc_o[k] - dc_r[k]) for k in range(n)) / n
    rmse = (sum((dc_o[k] - dc_r[k]) ** 2 for k in range(n)) / n) ** 0.5

    ref_t0 = collections.Counter(round(t, 3) for t in rt)
    ref_chord_notes = sum(v for v in ref_t0.values() if v >= 2)
    our_chord_notes = sum(1 for x in ours if x["chord"])

    def tdist(notes):
        c = collections.Counter(x["type"] for x in notes)
        tot = len(notes) or 1
        return {k: round(c.get(k, 0) / tot, 3) for k in ("click", "hold", "flick", "drag")}

    print("ref: %d notes (%.1f s) | ours: %d notes" % (len(ref), 215.0, len(ours)))
    print("F1@50ms  offset=%+.2fs  P=%.3f R=%.3f F1=%.3f" % (off50, p5, r5, f5))
    print("F1@100ms offset=%+.2fs  P=%.3f R=%.3f F1=%.3f" % (off100, p10, r10, f10))
    print("密度(15s桶) MAD=%.2f nps  RMSE=%.2f nps" % (mad, rmse))
    print("双押率: ref=%.1f%% ours=%.1f%%" % (100.0 * ref_chord_notes / len(ref), 100.0 * our_chord_notes / len(ours)))
    print("类型分布 ref=%s ours=%s" % (tdist(ref), tdist(ours)))


if __name__ == "__main__":
    main()
