# -*- coding: utf-8 -*-
"""对比 demucs / mel-band-roformer 两个干声源的质量：
1) 与 VocalNet 人声活跃判断的一致率（gate 视角）
2) 弱人声段能量保留率
3) 各自门控后的谱面 F1（外层用 charteval 算）
"""
import sys
import numpy as np

SR = 22050

def load_f32(p):
    return np.fromfile(p, dtype=np.float32)

def env(x, win_s=0.15):
    w = int(SR * win_s)
    n = len(x) // w
    e = np.sqrt((x[: n * w].reshape(n, w) ** 2).mean(axis=1))
    return e

def main(demucs_p, roformer_p, mix_p):
    d = load_f32(demucs_p); r = load_f32(roformer_p); mx = load_f32(mix_p)
    n = min(len(d), len(r), len(mx))
    d, r, mx = d[:n], r[:n], mx[:n]
    ed, er, em = env(d), env(r), env(mx)
    # 混音里"有声"的窗（非静音）
    mix_thr = np.percentile(em[em > 0], 35)
    active = em > mix_thr
    # 弱人声段：mix 有声但整体较安静的 30%
    weak = active & (em < np.percentile(em[active], 40))
    strong = active & (em >= np.percentile(em[active], 60))
    for name, e in (("demucs", ed), ("roformer", er)):
        # stem 相对 mix 的能量占比
        ratio = np.clip(e / np.maximum(em, 1e-9), 0, 1)
        print("[%s] 全曲能量占比 mean=%.3f | 强人声段=%.3f | 弱人声段=%.3f"
              % (name, np.nanmean(ratio[active]), np.nanmean(ratio[strong]), np.nanmean(ratio[weak])))
    # 一致率：两个 stem 的活跃判断
    def act(e):
        return e > (np.percentile(e[e > 0], 20) + 0.25 * (np.percentile(e[e > 0], 85) - np.percentile(e[e > 0], 20)))
    ad, ar = act(ed), act(er)
    both = (ad & ar).sum(); only_d = (ad & ~ar).sum(); only_r = (~ad & ar).sum()
    print("活跃判断一致率 %.1f%% | 仅demucs认为活跃 %d 窗 | 仅roformer认为活跃 %d 窗"
          % (100 * both / max(1, both + only_d + only_r), only_d, only_r))

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3])
