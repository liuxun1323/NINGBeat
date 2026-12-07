# -*- coding: utf-8 -*-
"""审计：人声能量高的时间段里，谱面有没有给音符？找出'明明是人声却没音块'的区间。"""
import json, sys, wave, os
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))

def load_f32(p):
    return np.fromfile(p, dtype=np.float32)

def main(chart_json, vocal_f32, sr=22050):
    chart = json.load(open(chart_json, encoding="utf-8"))
    notes = chart["notes"]
    dur = chart.get("duration") or (max(n["beat"] for n in notes) / chart.get("bpm", 120) * 60)
    voc = load_f32(vocal_f32)
    bpm = chart.get("bpm", 120)
    times = np.array([n.get("t", n.get("beat", 0) / bpm * 60) for n in notes])
    # 人声 RMS，0.5s 窗
    win = int(sr * 0.5)
    nwin = len(voc) // win
    rms = np.sqrt((voc[: nwin * win].reshape(nwin, win) ** 2).mean(axis=1))
    # 人声存在阈值：全曲 RMS 的 30 分位（低于它基本是间奏/静音）
    thr = np.percentile(rms[rms > 0], 30)
    voiced = rms > thr
    # 每个有声音的窗口里有没有音符
    cover = np.zeros(nwin, dtype=bool)
    idx = np.clip((times / 0.5).astype(int), 0, nwin - 1)
    cover[idx] = True
    miss = voiced & ~cover
    print("总窗口 %d  有声窗口 %d (%.0f%%)" % (nwin, voiced.sum(), 100 * voiced.mean()))
    print("人声活跃窗口中无音符的: %d (%.1f%% 的人声窗口)" % (miss.sum(), 100 * miss.sum() / max(1, voiced.sum())))
    # 连续无音符的人声段（>=3s）
    runs = []
    i = 0
    while i < nwin:
        if miss[i]:
            j = i
            while j < nwin and miss[j]:
                j += 1
            if (j - i) * 0.5 >= 3.0:
                runs.append((i * 0.5, j * 0.5))
            i = j
        else:
            i += 1
    print("连续3秒以上'有人声但零音符'的区间: %d 个" % len(runs))
    for a, b in runs[:15]:
        seg = rms[int(a / 0.5):int(b / 0.5)]
        print("  %6.1fs - %6.1fs  (%4.1fs)  人声强度 %.0f%%" % (a, b, b - a, 100 * seg.mean() / rms.max()))
    # 曲式分段参考：打印每 15s 的音符数与人声覆盖率
    print("\n每15秒: 音符数 | 人声窗口占比")
    for t in range(0, int(dur), 15):
        w0, w1 = int(t / 0.5), min(int((t + 15) / 0.5), nwin)
        nn = ((times >= t) & (times < t + 15)).sum()
        vv = voiced[w0:w1].mean() if w1 > w0 else 0
        flag = "  <-- 疑似漏" if (vv > 0.5 and nn < 5) else ""
        print("  %4ds-%4ds: %3d 音 | 人声 %.0f%%%s" % (t, t + 15, nn, 100 * vv, flag))

if __name__ == "__main__":
    chart = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "ml", "generated", "drama-v8-hard.json")
    voc = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "..", "ml", "vocals", "drama-vocal-22050.f32")
    main(chart, voc)
