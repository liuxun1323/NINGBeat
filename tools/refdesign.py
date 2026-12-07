# -*- coding: utf-8 -*-
"""参考谱设计规则挖掘：长条/拖划/双押/16分连拍的节拍位置与间隔特征。"""
import json, collections
import numpy as np

BPM = 131.05
BEAT = 60.0 / BPM  # 0.4578s

def rat(v):
    return v[0] + v[1] / v[2] if isinstance(v, list) else v

j = json.load(open(r"E:\NINGBeat\ml\reference\drama-ref-chart.json", encoding="utf-8"))
notes = []
for line in j["judgeLineList"]:
    for n in line.get("notes") or []:
        if n.get("isFake"):
            continue
        b0 = rat(n["startTime"])
        b1 = rat(n.get("endTime", n["startTime"]))
        notes.append({
            "b": b0,
            "t": b0 / BPM * 60.0,
            "type": {1: "click", 2: "hold", 3: "flick", 4: "drag"}[n["type"]],
            "holdb": b1 - b0,
            "x": n.get("positionX", 0.0),
        })
notes.sort(key=lambda n: n["t"])
print(f"音符 {len(notes)} 个, 时长 {notes[-1]['t']:.0f}s, BPM {BPM}")

def beat_pos(b):
    """拍的小数部分 → 判断落在几分网格"""
    frac = b - np.floor(b)
    return frac

# 1. 间隔结构（拍为单位）
print("\n== 间隔结构（相邻音符时间差，拍） ==")
gaps = collections.Counter()
for a, b in zip(notes, notes[1:]):
    gaps[round((b["b"] - a["b"]) * 4) / 4] += 1
print("  ", dict(sorted(gaps.items(), key=lambda x: -x[1])[:12]))

# 2. 16分连打段（连续间隔 0.25 拍 >= 3 次）
runs, cur = [], []
for a, b in zip(notes, notes[1:]):
    if abs((b["b"] - a["b"]) - 0.25) < 0.05:
        cur.append(a["t"] if not cur else cur[-1])
        cur.append(b["t"])
    else:
        if len(cur) >= 3:
            runs.append((cur[0], cur[-1], len(cur)))
        cur = []
if len(cur) >= 3:
    runs.append((cur[0], cur[-1], len(cur)))
print(f"\n== 16分连打段（>=3音）{len(runs)} 段 ==")
for s, e, n in runs[:15]:
    print(f"  {s:7.2f}s - {e:7.2f}s  {n} 音")

# 3. 长条统计
holds = [n for n in notes if n["type"] == "hold"]
drags = [n for n in notes if n["type"] == "drag"]
print(f"\n== 长条 {len(holds)} 个 ==")
hb = collections.Counter(round(n["holdb"] * 4) / 4 for n in holds)
print("  时长分布(拍):", dict(sorted(hb.items())))
print("  长条起始的拍内位置(小数):", collections.Counter(round(beat_pos(n['b']) * 4) / 4 for n in holds).most_common(5))
print(f"\n== 拖划 {len(drags)} 个 ==")
db = collections.Counter(round(n["holdb"] * 4) / 4 for n in drags)
print("  时长分布(拍):", dict(sorted(db.items())))
print("  拖划时间:", [round(n['t'], 1) for n in drags])

# 4. 双押/多押的节拍位置
groups, cur = [], [notes[0]]
for a, b in zip(notes, notes[1:]):
    if b["t"] - a["t"] <= 0.03:
        cur.append(b)
    else:
        groups.append(cur); cur = [b]
groups.append(cur)
multi = [g for g in groups if len(g) >= 2]
print(f"\n== 押组 {len(multi)} 个（共 {sum(len(g) for g in multi)} 音）==")
print("  组大小分布:", collections.Counter(len(g) for g in multi))
print("  双押落点拍位:", collections.Counter(round(beat_pos(g[0]['b']) * 4) / 4 for g in multi).most_common(6))
print("  双押组内间隔:", collections.Counter(round((g[1]['b']-g[0]['b'])*8)/8 for g in multi if len(g) >= 2).most_common(4))

# 5. 全谱落点的拍内位置（量化检查）
print("\n== 落点拍内位置分布（应集中 0/.25/.5/.75） ==")
print("  ", collections.Counter(round(beat_pos(n['b']) * 4) / 4 for n in notes).most_common(8))

# 6. 每拍段密度轮廓（相对结构）：按 4 拍窗
starts = [n["b"] for n in notes]
hist = np.zeros(int(max(starts)) + 8)
for b in starts:
    hist[int(b)] += 1
print("\n== 每8拍音符数（前40段，相对结构） ==")
prof = [int(hist[i:i+8].sum()) for i in range(0, len(hist), 8)]
print("  ", prof[:40])
