"""训练数据可视化：把模型看到的特征与标签画出来。

图 1：某首歌 20 秒窗口的三层视图（log-mel 频谱 / 起音标签 / 轨位+类型标签）
图 2：全曲起音密度总览
用法：python ml/visualize_data.py <cache_id> [<cache_id> ...]
输出：ml/generated/viz/<id>_zoom.png、<id>_overview.png
"""
import os, sys
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei"]
plt.rcParams["axes.unicode_minus"] = False

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "cache")
OUT = os.path.join(HERE, "generated", "viz")
os.makedirs(OUT, exist_ok=True)

SR, HOP = 22050, 256
FPS = SR / HOP  # ~86.13 帧/秒
TYPE_NAMES = ["click", "hold", "flick", "drag"]
TYPE_COLORS = ["#4C72B0", "#DD8452", "#55A868", "#C44E52"]
LANE_COLORS = ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728"]


def t2sec(f):
    return f / FPS


def viz_one(cid):
    z = np.load(os.path.join(CACHE, f"{cid}.npz"))
    feat, onset, lane, type_tgt = z["feat"], z["onset"], z["lane"], z["type"]
    T = feat.shape[0]
    dur = t2sec(T)

    # ---- 全曲总览：起音密度 ----
    win = int(FPS)  # 1 秒窗
    dens = np.convolve(onset, np.ones(win), mode="same")  # 窗内起音个数 = 个/秒
    fig, ax = plt.subplots(figsize=(14, 3.2))
    ax.fill_between(np.arange(T) / FPS, dens, color="#4C72B0", alpha=0.7)
    ax.set_xlim(0, dur)
    ax.set_ylim(0, max(1.0, dens.max() * 1.1))
    ax.set_xlabel("时间（秒）")
    ax.set_ylabel("起音密度（个/秒）")
    ax.set_title(f"#{cid} 全曲起音标签密度  |  总音符 {int(onset.sum())}  时长 {dur:.0f}s")
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, f"{cid}_overview.png"), dpi=130)
    plt.close(fig)

    # ---- 20 秒细节窗口：挑密度最高的段落 ----
    seg = 20 * int(FPS)
    best = int(np.argmax(np.convolve(onset, np.ones(seg), mode="same")))
    s, e = max(0, best - seg // 2), min(T, best + seg // 2)
    t0, t1 = t2sec(s), t2sec(e)

    fig, axes = plt.subplots(3, 1, figsize=(15, 8.5), sharex=True,
                             gridspec_kw={"height_ratios": [3, 1.1, 1.4]})
    ax1, ax2, ax3 = axes

    # 面板1：log-mel（按分位数裁剪对比度）
    mel = feat[s:e, :80].T
    lo, hi = np.percentile(feat[s:e, :80], [2, 98])
    ax1.imshow(mel, origin="lower", aspect="auto", cmap="magma",
               extent=[t0, t1, 0, 80], vmin=lo, vmax=hi)
    ax1.set_ylabel("mel 通道")
    ax1.set_title(f"#{cid} 模型输入：log-mel 频谱（{t0:.1f}–{t1:.1f}s，共 20s / 81 维特征）")

    # 面板2：谱通量 + 起音标签
    flux = feat[s:e, 80]
    ax2.plot(np.arange(s, e) / FPS, flux, lw=0.7, color="#888", label="谱通量（第 81 维）")
    of = np.where(onset[s:e] > 0.5)[0] + s
    ax2.scatter(of / FPS, flux[of - s] + 0.12, marker="v", s=26, color="red", zorder=3, label="起音标签 onset=1")
    ax2.set_ylabel("通量（z 分数）")
    ax2.set_ylim(flux.min() - 0.3, flux.max() + 0.6)
    ax2.legend(loc="upper right", fontsize=8, ncol=2)
    ax2.set_title("训练目标 ①：哪一帧有起音（每帧 11.6ms）")

    # 面板3：轨位（圆点） + 类型（× 分行）
    for l in range(4):
        lf = np.where(lane[s:e, l] > 0.5)[0] + s
        if len(lf):
            ax3.scatter(lf / FPS, np.full(len(lf), l), marker="o", s=22,
                        color=LANE_COLORS[l], alpha=0.45, label=f"轨 {l}")
    for ti in range(4):
        tf = np.where(type_tgt[s:e] == ti)[0] + s
        if len(tf):
            ax3.scatter(tf / FPS, np.full(len(tf), 3.45 + ti * 0.42), marker="x", s=26,
                        color=TYPE_COLORS[ti], linewidths=1.3)
    ax3.set_yticks([0, 1, 2, 3, 3.45, 3.87, 4.29, 4.71])
    ax3.set_yticklabels(["轨0 左", "轨1", "轨2", "轨3 右", "click", "hold", "flick", "drag"], fontsize=8)
    ax3.set_ylim(-0.6, 5.1)
    ax3.set_xlabel("时间（秒）")
    ax3.set_title("训练目标 ②③：落在哪条轨（圆点）× 音符类型（× 行）")

    fig.tight_layout()
    p = os.path.join(OUT, f"{cid}_zoom.png")
    fig.savefig(p, dpi=130)
    plt.close(fig)
    print("saved", p)


if __name__ == "__main__":
    ids = sys.argv[1:]
    if not ids:
        print(__doc__)
        sys.exit(1)
    for cid in ids:
        viz_one(cid)
