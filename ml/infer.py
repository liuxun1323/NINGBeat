"""推理：音频 -> 谱面事件（起音峰值挑选 + 轨位/类型）。

用法:
  python ml/infer.py --audio <path> [--chart <ext_dir>]   # 对拍评估
  python ml/infer.py --audio <path> --out out.json        # 只出谱
峰值挑选：局部极大（±3 帧窗口内最大）+ 最小间隔 + 阈值。
"""
import argparse, json, os, sys
import numpy as np
import torch
import torch.nn.functional as F

sys.path.insert(0, os.path.dirname(__file__))
from features import extract, SR, HOP
from model import ChartNet
from chart_parse import load_chart

CKPT = os.path.join(os.path.dirname(__file__), "checkpoints", "chartnet.pt")
TOL = 3          # 峰值局部窗口 ±3 帧
MIN_GAP = 4      # 相邻音符最小间隔帧 ≈ 46ms


def load_net():
    pack = torch.load(CKPT, map_location="cpu")
    net = ChartNet()
    net.load_state_dict(pack["state"])
    net.eval()
    return net, pack


def peak_pick(prob: np.ndarray, th: float, min_gap: int = MIN_GAP):
    """局部极大 + 阈值 + 最小间隔的贪心挑选，返回帧号列表。"""
    cand = []
    for t in range(TOL, len(prob) - TOL):
        if prob[t] >= th and prob[t] == prob[t - TOL:t + TOL + 1].max():
            cand.append((float(prob[t]), t))
    cand.sort(reverse=True)
    taken = []
    for _, t in cand:
        if all(abs(t - u) >= min_gap for u in taken):
            taken.append(t)
    taken.sort()
    return taken


def predict(audio_path: str, th: float = 0.5):
    net, pack = load_net()
    feat, dur = extract(audio_path)
    x = torch.from_numpy(feat).float().unsqueeze(0)
    with torch.no_grad():
        out = net(x)
    prob = out["onset"][0].numpy()
    lane = out["lane"][0].numpy()   # (T,4)
    typ = out["type"][0].numpy()    # (T,4)
    frames = peak_pick(prob, th)
    events = []
    for t in frames:
        events.append({
            "t": round(t * HOP / SR, 3),
            "lane": int(lane[t].argmax()),
            "type": int(typ[t].argmax()),
            "conf": round(float(prob[t]), 3),
        })
    return events, dur, pack


def match_eval(pred, gt, tol_ms=35.0):
    """贪心容差匹配，返回 note 级 prec/rec/f1 与 lane/type 条件准确率。"""
    tol = tol_ms / 1000.0
    used = [False] * len(gt)
    tp = lane_hit = type_hit = 0
    for e in pred:
        best, bi = tol + 1, -1
        for i, g in enumerate(gt):
            if not used[i] and abs(e["t"] - g["t"]) < best:
                best, bi = abs(e["t"] - g["t"]), i
        if bi >= 0:
            used[bi] = True
            tp += 1
            if e["lane"] == gt[bi]["lane"]:
                lane_hit += 1
            # GT type 为 RPE 原始码 1~4，模型输出 0~3
            if e["type"] == gt[bi]["type"] - 1:
                type_hit += 1
    p = tp / len(pred) if pred else 0.0
    r = tp / len(gt) if gt else 0.0
    f1 = 2 * p * r / (p + r + 1e-9)
    return {"pred": len(pred), "gt": len(gt), "matched": tp,
            "prec": round(p, 3), "rec": round(r, 3), "f1": round(f1, 3),
            "lane_acc": round(lane_hit / tp, 3) if tp else 0,
            "type_acc": round(type_hit / tp, 3) if tp else 0}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--chart", default="", help="谱面目录（含 chart.json/chart.pec），用于对拍")
    ap.add_argument("--out", default="")
    ap.add_argument("--th", type=float, default=0.5)
    args = ap.parse_args()

    events, dur, pack = predict(args.audio, args.th)
    print(f"audio {dur:.1f}s -> {len(events)} notes "
          f"(ckpt epoch={pack.get('epoch')}, th={args.th})")
    if args.chart:
        gt = load_chart(args.chart)["events"]
        print("eval:", json.dumps(match_eval(events, gt), ensure_ascii=False))
    if args.out:
        json.dump({"events": events}, open(args.out, "w", encoding="utf-8"),
                  ensure_ascii=False, indent=1)
        print("saved", args.out)


if __name__ == "__main__":
    main()
