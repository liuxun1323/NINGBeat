import json, os, sys, time, argparse
import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader
sys.path.insert(0, os.path.dirname(__file__))
from dataset import ChartDataset
from model import ChartNet

CKPT = os.path.join(os.path.dirname(__file__), "checkpoints")
os.makedirs(CKPT, exist_ok=True)


TOL = 3  # 起音容差 ±3 帧 ≈ 35ms
THS = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]


def compute_metrics(out, onset, lane, type_tgt, acc=None):
    """容差匹配 + 多阈值扫描；acc 为跨批累计 dict，返回累计结果。"""
    with torch.no_grad():
        prob = out["onset"]
        lab_dil = torch.nn.functional.max_pool1d(
            onset.unsqueeze(1), 2 * TOL + 1, stride=1, padding=TOL).squeeze(1)
        if acc is None:
            acc = {th: {"tp_p": 0.0, "tp_r": 0.0, "np": 0.0, "nl": 0.0} for th in THS}
        for th in THS:
            op = (prob >= th).float()
            op_dil = torch.nn.functional.max_pool1d(
                op.unsqueeze(1), 2 * TOL + 1, stride=1, padding=TOL).squeeze(1)
            a = acc[th]
            a["tp_p"] += (op * lab_dil).sum().item()
            a["tp_r"] += (onset * op_dil).sum().item()
            a["np"] += op.sum().item()
            a["nl"] += onset.sum().item()
        # 轨位/类型在阈值 0.5 的标签起音帧上统计
        mask = onset > 0.5
        lp = (out["lane"][mask] >= 0.5).float()
        acc["lane_hit"] = acc.get("lane_hit", 0.0) + (lp == lane[mask]).float().sum().item()
        acc["lane_cnt"] = acc.get("lane_cnt", 0.0) + lane[mask].numel()
        tmask = mask & (type_tgt >= 0)
        acc["type_hit"] = acc.get("type_hit", 0.0) + (out["type"][tmask].argmax(-1) == type_tgt[tmask]).float().sum().item()
        acc["type_cnt"] = acc.get("type_cnt", 0.0) + tmask.sum().item()
    return acc


def summarize(acc):
    best = {"onset_f1": 0.0, "prec": 0.0, "rec": 0.0, "th": 0.5}
    for th in THS:
        a = acc[th]
        prec = a["tp_p"] / (a["np"] + 1e-6)
        rec = a["tp_r"] / (a["nl"] + 1e-6)
        f1 = 2 * prec * rec / (prec + rec + 1e-6)
        if f1 > best["onset_f1"]:
            best = {"onset_f1": f1, "prec": prec, "rec": rec, "th": th}
    out = {"onset_f1": best["onset_f1"], "prec": best["prec"], "rec": best["rec"],
           "th": best["th"],
           "lane_acc": acc["lane_hit"] / (acc["lane_cnt"] + 1e-6),
           "type_acc": acc["type_hit"] / (acc["type_cnt"] + 1e-6)}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=12)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--inch", type=int, default=163, help="输入通道数；165 = 融合 VocalNet 两路概率")
    ap.add_argument("--init", default="", help="从已有 checkpoint 膨胀初始化（stem 首层扩通道）")
    ap.add_argument("--tag", default="", help="checkpoint 文件名后缀，如 v8")
    args = ap.parse_args()

    device = "cuda" if torch.cuda.is_available() else "cpu"
    print("device=", device)

    train_ds = ChartDataset("train", limit=args.limit)
    val_ds = ChartDataset("val", limit=args.limit)
    print(f"train={len(train_ds)} val={len(val_ds)}")
    train_loader = DataLoader(train_ds, batch_size=args.batch, shuffle=True, num_workers=0)
    val_loader = DataLoader(val_ds, batch_size=args.batch, shuffle=False, num_workers=0)

    net = ChartNet(in_ch=args.inch).to(device)
    if args.init:
        sd = torch.load(args.init, map_location="cpu")["state"]
        w = sd["stem.0.weight"]                      # (32, in_ch_old, 3)
        if w.shape[1] < args.inch:
            new_w = torch.zeros(w.shape[0], args.inch, w.shape[2])
            new_w[:, :w.shape[1]] = w
            sd["stem.0.weight"] = new_w
        missing, unexpected = net.load_state_dict(sd, strict=False)
        print("init from", args.init, "missing:", len(missing), "unexpected:", len(unexpected))
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-4)
    bce = nn.BCELoss(reduction="none")
    # 类型类别权重（数据集统计 type0/1/2/3 ≈ 541k/126k/75k/228k，按反频率归一）
    cls_w = torch.tensor([1.0, 4.3, 7.2, 2.4], device=device)
    ce = nn.CrossEntropyLoss(ignore_index=-1, weight=cls_w)

    log = []
    best_f1 = -1.0
    for ep in range(1, args.epochs + 1):
        net.train()
        t0 = time.time()
        losses = []
        for feat, onset, lane, type_tgt in train_loader:
            feat, onset, lane, type_tgt = feat.to(device), onset.to(device), lane.to(device), type_tgt.to(device)
            out = net(feat)
            # 起音逐元素正样本加权（批次内负/正比），只放大正样本项
            pos = onset.sum().item() + 1
            neg = onset.numel() - pos
            pw = neg / pos
            w = 1.0 + (pw - 1.0) * onset
            loss_onset = (bce(out["onset"], onset) * w).mean()
            loss_lane = bce(out["lane"], lane).mean()
            mask = onset > 0.5
            loss_type = ce(out["type"][mask], type_tgt[mask]) if mask.any() else torch.tensor(0.0, device=device)
            loss = loss_onset + loss_lane + loss_type
            opt.zero_grad(); loss.backward(); opt.step()
            losses.append(loss.item())

        net.eval()
        acc = None
        with torch.no_grad():
            for feat, onset, lane, type_tgt in val_loader:
                feat, onset, lane, type_tgt = feat.to(device), onset.to(device), lane.to(device), type_tgt.to(device)
                out = net(feat)
                acc = compute_metrics(out, onset, lane, type_tgt, acc)
        avg = summarize(acc) if acc else {}
        rec = {"epoch": ep, "train_loss": float(np.mean(losses)), "sec": round(time.time() - t0, 1), **avg}
        log.append(rec)
        print(json.dumps(rec, ensure_ascii=False))
        torch.save({"state": net.state_dict(), "metrics": avg, "epoch": ep},
                   os.path.join(CKPT, "chartnet-%s-last.pt" % (args.tag or "main")))
        if avg.get("onset_f1", 0) > best_f1:
            best_f1 = avg["onset_f1"]
            torch.save({"state": net.state_dict(), "metrics": avg, "epoch": ep},
                       os.path.join(CKPT, "chartnet-%s.pt" % (args.tag or "main")))

    json.dump(log, open(os.path.join(CKPT, "train-log.json"), "w", encoding="utf-8"), indent=1)
    print("best onset_f1=", best_f1)


if __name__ == "__main__":
    main()
