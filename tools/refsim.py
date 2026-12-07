# -*- coding: utf-8 -*-
"""曲库谱风格相似度评分：类型分布 / 间隔分布 / 密度 / 押率 / 拍位分布 五项加权。"""
import json, collections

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
            notes.append({
                "b": rat(n["startTime"]),
                "t": rat(n["startTime"]) / BPM * 60.0,
                "type": {1: "click", 2: "hold", 3: "flick", 4: "drag"}[n["type"]],
            })
    notes.sort(key=lambda x: x["t"])
    return notes

def load_ours(tag):
    j = json.load(open(r"E:\NINGBeat\ml\generated\drama-v39-%s.json" % tag, encoding="utf-8"))
    # 拍位以我们谱自己的 BPM 网格算（拍位分布是相对量，与参考谱 BPM 无关）
    beat = (60.0 / j["bpm"])
    notes = [{"t": n["t"], "b": (n["t"] - j["firstBeat"]) / beat, "type": n["type"]}
             for n in j["notes"]]
    notes.sort(key=lambda x: x["t"])
    return notes, j["duration"]

def dist(vals, keys):
    c = collections.Counter(vals)
    tot = sum(c.values()) or 1
    return {k: c.get(k, 0) / tot for k in keys}

def sim_hist(p, q):
    return 1 - 0.5 * sum(abs(p.get(k, 0) - q.get(k, 0)) for k in set(p) | set(q))

ref = load_ref()
ours, our_dur = load_ours("hard")

TYPE_KEYS = ["click", "hold", "flick", "drag"]
GAP_KEYS = [0.0, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0]
POS_KEYS = [0.0, 0.25, 0.5, 0.75]

def gaps_beats(notes):
    return [round((b["b"] - a["b"]) * 4) / 4 for a, b in zip(notes, notes[1:])]

def pos_beats(notes):
    out = []
    for n in notes:
        b = n["b"]
        frac = b - (int(b) if b >= 0 else int(b) - 1)
        if frac > 0.875:
            frac -= 1.0  # 拍首附近的负偏差归到整拍
        out.append(round(frac * 4) / 4)
    return out

def chord_rate(notes):
    groups, cur = 0, 1
    for a, b in zip(notes, notes[1:]):
        if b["t"] - a["t"] <= 0.025:
            cur += 1
        else:
            groups += cur > 1; cur = 1
    groups += cur > 1
    return groups / max(1, len(notes))

dt_ref, dt_our = dist([n["type"] for n in ref], TYPE_KEYS), dist([n["type"] for n in ours], TYPE_KEYS)
dg_ref, dg_our = dist(gaps_beats(ref), GAP_KEYS), dist(gaps_beats(ours), GAP_KEYS)
dp_ref, dp_our = dist(pos_beats(ref), POS_KEYS), dist(pos_beats(ours), POS_KEYS)

nps_ref, nps_our = len(ref) / 212.0, len(ours) / our_dur
cr_ref, cr_our = chord_rate(ref), chord_rate(ours)

sims = {
    "类型分布": sim_hist(dt_ref, dt_our),
    "间隔结构": sim_hist(dg_ref, dg_our),
    "拍位分布": sim_hist(dp_ref, dp_our),
    "整体密度": 1 - abs(nps_our - nps_ref) / nps_ref,
    "押组比例": 1 - abs(cr_our - cr_ref) / max(cr_ref, 1e-9),
}
W = {"类型分布": 0.3, "间隔结构": 0.3, "拍位分布": 0.2, "整体密度": 0.1, "押组比例": 0.1}
total = sum(sims[k] * W[k] for k in W)

print("参考谱(IN): 750音 nps=%.2f 类型=%s 押率=%.3f" % (nps_ref, dt_ref, cr_ref))
print("我们hard  : %d音 nps=%.2f 类型=%s 押率=%.3f" % (len(ours), nps_our, dt_our, cr_our))
print("间隔分布 参考:", {k: round(v, 2) for k, v in dg_ref.items()})
print("间隔分布 我们:", {k: round(v, 2) for k, v in dg_our.items()})
print("拍位分布 参考:", {k: round(v, 2) for k, v in dp_ref.items()})
print("拍位分布 我们:", {k: round(v, 2) for k, v in dp_our.items()})
print()
for k, v in sims.items():
    print("  %-6s 相似度 %.1f%% (权重 %.0f%%)" % (k, v * 100, W[k] * 100))
print("综合风格相似度: %.1f%%" % (total * 100))
