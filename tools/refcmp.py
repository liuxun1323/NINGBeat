# -*- coding: utf-8 -*-
"""曲库参考谱 vs 生成谱 对比分析。
用法: python tools/refcmp.py
输出: 双方统计 + 时间窗匹配 F1 + 密度曲线相关 + 参考谱与人声起音对齐率 + 关键段落细节。
"""
import json, math, sys
import numpy as np

REF_PEZ_JSON = r"E:\NINGBeat\ml\reference\drama-ref-chart.json"  # 先解包
OURS = {
    "normal": r"E:\NINGBeat\ml\generated\drama-v38-normal.json",
    "hard":   r"E:\NINGBeat\ml\generated\drama-v38-hard.json",
}
VOCAL_ONSETS = r"E:\NINGBeat\ml\vocals\drama-vocal-onsets.npy"

TYPE_MAP = {1: "click", 2: "hold", 3: "flick", 4: "drag"}

def rat(v):
    """RPE 时间可能是有理数 [整数,分子,分母] 或 float，统一转成拍。"""
    if isinstance(v, (list, tuple)):
        if len(v) == 3:
            return v[0] + (v[1] / v[2] if v[2] else 0.0)
        return float(v[0])
    return float(v)

def load_ref():
    with open(REF_PEZ_JSON, "r", encoding="utf-8") as f:
        j = json.load(f)
    # BPMList: [{bpm, startTime:[b,n,d]}] 时间单位为拍
    raw = j.get("BPMList") or []
    bpms = sorted([(rat(b["startTime"]), float(b["bpm"])) for b in raw])
    def beat2sec(beat):
        t, prev, prev_bpm = 0.0, 0.0, bpms[0][1]
        for sb, bpm in bpms:
            if beat <= sb:
                break
            t += (sb - prev) / prev_bpm * 60.0
            prev, prev_bpm = sb, bpm
        return t + (beat - prev) / prev_bpm * 60.0
    notes = []
    for line in j.get("judgeLineList", []):
        for n in line.get("notes") or []:
            if n.get("isFake"):
                continue  # 假音符不参与统计
            t0, t1 = rat(n["startTime"]), rat(n.get("endTime", n["startTime"]))
            notes.append({
                "t": beat2sec(t0),
                "type": TYPE_MAP.get(n.get("type"), "click"),
                "hold": t1 - t0,
                "above": n.get("above"),
                "x": n.get("positionX", 0.0),
            })
    notes.sort(key=lambda x: x["t"])
    dur = float((j.get("META") or {}).get("duration") or notes[-1]["t"])
    return notes, dur, bpms

def load_ours(path):
    with open(path, "r", encoding="utf-8") as f:
        j = json.load(f)
    notes = j["notes"]
    return notes, j["duration"], j["bpm"]

def stats(notes, dur):
    cnt = {"click": 0, "hold": 0, "flick": 0, "drag": 0}
    for n in notes:
        cnt[n["type"]] = cnt.get(n["type"], 0) + 1
    # 双押/多押：±25ms 内音符数
    ts = [n["t"] for n in notes]
    groups, cur = [], [ts[0]]
    for a, b in zip(ts, ts[1:]):
        if b - a <= 0.025: cur.append(b)
        else: groups.append(cur); cur = [b]
    groups.append(cur)
    chord_hist = {}
    for g in groups: chord_hist[len(g)] = chord_hist.get(len(g), 0) + 1
    # 量化网格：与最近 16 分音符网格的偏差
    return {
        "total": len(notes), "nps": len(notes) / max(1e-9, dur),
        "types": cnt,
        "chord_hist": chord_hist,
        "chord_rate": sum(v for k, v in chord_hist.items() if k >= 2) / max(1, len(groups)),
        "dur": dur,
    }

def match(ref_ts, our_ts, tol=0.08):
    """贪心最近邻匹配，返回 (recall, precision, f1, matched)"""
    ref = sorted(ref_ts); ours = sorted(our_ts)
    used = [False] * len(ours)
    hit = 0
    for r in ref:
        best, bi = tol + 1, -1
        for i, o in enumerate(ours):
            if used[i]: continue
            d = abs(o - r)
            if d < best: best, bi = d, i
        if bi >= 0 and best <= tol:
            used[bi] = True; hit += 1
    rec = hit / max(1, len(ref)); pre = hit / max(1, len(ours))
    f1 = 2 * rec * pre / max(1e-9, rec + pre)
    return rec, pre, f1, hit

def density(notes, dur, w=4.0):
    n = int(math.ceil(dur / w))
    v = np.zeros(n)
    for x in notes: v[min(n - 1, int(x["t"] / w))] += 1
    return v / w

def near_vocal(notes, voc, tol=0.10):
    hit = 0
    for n in notes:
        if np.min(np.abs(voc - n["t"])) <= tol: hit += 1
    return hit / max(1, len(notes))

def seg_detail(notes, a, b, label):
    ss = [n["t"] for n in notes if a <= n["t"] < b]
    if not ss:
        print(f"    {label} [{a}-{b}s]: 0 音")
        return
    chords = {}
    cur = 1
    for p, q in zip(ss, ss[1:]):
        if q - p <= 0.025: cur += 1
        else: chords[cur] = chords.get(cur, 0) + 1; cur = 1
    chords[cur] = chords.get(cur, 0) + 1
    print(f"    {label} [{a}-{b}s]: {len(ss)} 音, 押分布 {chords}")

def main():
    ref, ref_dur, bpms = load_ref()
    print(f"== 参考谱 (曲库 Drama IN) ==")
    print(f"  BPM 段数 {len(bpms)}, BPM {bpms[0][1] if bpms else '?'}")
    s = stats(ref, ref_dur)
    print(f"  total={s['total']} nps={s['nps']:.2f} 类型={s['types']} 押率={s['chord_rate']:.2f} 押分布={s['chord_hist']}")

    voc = np.load(VOCAL_ONSETS)
    print(f"  参考谱落点±100ms内有人声起音比例: {near_vocal(ref, voc):.2%}")

    for tag, path in OURS.items():
        notes, dur, bpm = load_ours(path)
        st = stats(notes, dur)
        rec, pre, f1, hit = match([n["t"] for n in ref], [n["t"] for n in notes])
        d_ref, d_our = density(ref, max(ref_dur, dur)), density(notes, max(ref_dur, dur))
        corr = float(np.corrcoef(d_ref, d_our)[0, 1])
        print(f"\n== 我们 {tag} ==")
        print(f"  total={st['total']} nps={st['nps']:.2f} 类型={st['types']} 押率={st['chord_rate']:.2f}")
        print(f"  时间匹配(tol80ms): recall={rec:.2%} precision={pre:.2%} F1={f1:.2%} 命中{hit}")
        print(f"  密度曲线相关(4s窗): {corr:.3f}   人声对齐率: {near_vocal(notes, voc):.2%}")

    print("\n== 段落细节 (参考 vs 我们normal vs 我们hard) ==")
    for a, b, lb in [(0, 16, "开场"), (28, 44, "主歌A"), (88, 92, "间奏1"), (120, 124, "疑似vocal chop"), (176, 180, "疑似vocal chop2"), (200, 212, "副歌后段")]:
        seg_detail(ref, a, b, "参考")
        for tag, path in OURS.items():
            notes, _, _ = load_ours(path)
            seg_detail(notes, a, b, f"我们{tag}")

if __name__ == "__main__":
    main()
