"""VocalNet 训练：ml/cache_v2/<id>.npz 的 feat + ml/vocal_targets/<id>.npz 的 vonset/vact。

用法（.venv）：python ml/train_vocal.py --epochs 20
导出 ONNX：    python ml/train_vocal.py --export
"""
import argparse, hashlib, json, os, sys, time
import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import Dataset, DataLoader
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from vocal_model import VocalNet

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "dataset")
CACHE = os.path.join(HERE, "cache_v2")
TARGETS = os.environ.get("NB_VOCAL_TARGETS", os.path.join(HERE, "vocal_targets"))  # v9: 指向 vocal_targets_roformer
TAG = os.environ.get("NB_VOCAL_TAG", "")  # v9: "v9" -> 产物命名 vocalnet-v9.pt/.onnx，隔离线上文件
CKPT = os.path.join(HERE, "checkpoints")


def _name(base):
    return base.replace("vocalnet", f"vocalnet{TAG}") if TAG else base

WIN = 1024
CROPS_PER_SONG = 8
TOL = 3
THS = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8]


def _split(rec, val_ratio=0.1):
    h = int(hashlib.md5(str(rec["id"]).encode()).hexdigest(), 16)
    return "val" if h % 100 < val_ratio * 100 else "train"


class VocalDataset(Dataset):
    def __init__(self, split, win=WIN):
        index = json.load(open(os.path.join(ROOT, "index.json"), encoding="utf-8"))
        self.recs = [r for r in index["kept"] if _split(r) == split
                     and os.path.exists(os.path.join(CACHE, f"{r['id']}.npz"))
                     and os.path.exists(os.path.join(TARGETS, f"{r['id']}.npz"))]
        self.win = win
        self._cache = {}

    def _load(self, rec):
        if rec["id"] not in self._cache:
            z = np.load(os.path.join(CACHE, f"{rec['id']}.npz"))
            t = np.load(os.path.join(TARGETS, f"{rec['id']}.npz"))
            T = z["feat"].shape[0]
            self._cache[rec["id"]] = (z["feat"], t["vonset"][:T], t["vact"][:T])
        return self._cache[rec["id"]]

    def __len__(self):
        return len(self.recs) * CROPS_PER_SONG

    def __getitem__(self, i):
        rec = self.recs[i // CROPS_PER_SONG]
        feat, von, va = self._load(rec)
        T = feat.shape[0]
        s = np.random.randint(0, max(1, T - self.win)) if T > self.win else 0
        sl = slice(s, s + self.win)
        f = feat[sl]; o = von[sl]; a = va[sl]
        if f.shape[0] < self.win:
            pad = self.win - f.shape[0]
            f = np.pad(f, ((0, pad), (0, 0))); o = np.pad(o, (0, pad)); a = np.pad(a, (0, pad))
        # 起音软标签：峰值 ±2 帧给衰减权重（与推理时 ±3 帧容差一致），训练更稳
        soft = o.copy()
        for k, w in ((1, 0.5), (2, 0.2)):
            soft[k:] = np.maximum(soft[k:], o[:-k] * w)
            soft[:-k] = np.maximum(soft[:-k], o[k:] * w)
        return torch.from_numpy(f).float(), torch.from_numpy(soft).float(), torch.from_numpy(a).float()


def metrics(out, von, va, acc):
    with torch.no_grad():
        von = (von >= 0.99).float()          # 软标签 -> 硬标签再算指标
        prob = out["onset"]
        lab_dil = nn.functional.max_pool1d(von.unsqueeze(1), 2 * TOL + 1, 1, TOL).squeeze(1)
        for th in THS:
            op = (prob >= th).float()
            op_dil = nn.functional.max_pool1d(op.unsqueeze(1), 2 * TOL + 1, 1, TOL).squeeze(1)
            a = acc.setdefault(th, {"tp_p": 0., "tp_r": 0., "np": 0., "nl": 0.})
            a["tp_p"] += (op * lab_dil).sum().item(); a["tp_r"] += (von * op_dil).sum().item()
            a["np"] += op.sum().item(); a["nl"] += von.sum().item()
        acc["act_hit"] = acc.get("act_hit", 0.) + ((out["act"] >= 0.5).float() == va).float().sum().item()
        acc["act_n"] = acc.get("act_n", 0.) + va.numel()
    return acc


def summarize(acc):
    best = {"f1": 0., "prec": 0., "rec": 0., "th": 0.5}
    for th in THS:
        a = acc[th]
        p = a["tp_p"] / (a["np"] + 1e-6); r = a["tp_r"] / (a["nl"] + 1e-6)
        f1 = 2 * p * r / (p + r + 1e-6)
        if f1 > best["f1"]:
            best = {"f1": f1, "prec": p, "rec": r, "th": th}
    best["act_acc"] = acc["act_hit"] / (acc["act_n"] + 1e-6)
    return best


def export():
    import onnxruntime as ort
    pack = torch.load(os.path.join(CKPT, _name("vocalnet.pt")), map_location="cpu")
    net = VocalNet(); net.load_state_dict(pack["state"]); net.eval()
    out_path = os.path.join(CKPT, _name("vocalnet.onnx"))
    dummy = torch.randn(1, 1024, 163)
    with torch.no_grad():
        torch.onnx.export(net, dummy, out_path, input_names=["feat"], output_names=["onset", "act"],
                          dynamic_axes={"feat": {1: "T"}, "onset": {1: "T"}, "act": {1: "T"}},
                          opset_version=17, dynamo=False)
    sess = ort.InferenceSession(out_path, providers=["CPUExecutionProvider"])
    x = torch.randn(1, 3000, 163)
    with torch.no_grad():
        ref = net(x)
    outs = sess.run(None, {"feat": x.numpy()})
    for name, a, b in zip(["onset", "act"], outs, [ref["onset"], ref["act"]]):
        print(name, a.shape, "max diff %.2e" % float(abs(torch.from_numpy(a) - b).max()))
    print("saved", out_path, "%.2fMB" % (os.path.getsize(out_path) / 1e6), "metrics", pack.get("metrics"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=20)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--export", action="store_true")
    args = ap.parse_args()
    if args.export:
        export(); return
    device = "cuda" if torch.cuda.is_available() else "cpu"
    tr, va = VocalDataset("train"), VocalDataset("val")
    print("device=", device, "train songs=", len(tr.recs), "val songs=", len(va.recs), flush=True)
    tl = DataLoader(tr, batch_size=args.batch, shuffle=True, num_workers=0)
    vl = DataLoader(va, batch_size=args.batch, shuffle=False, num_workers=0)
    net = VocalNet().to(device)
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-4)
    bce = nn.BCELoss(reduction="none")
    os.makedirs(CKPT, exist_ok=True)
    best = -1.0
    for ep in range(1, args.epochs + 1):
        net.train(); t0 = time.time(); losses = []
        for feat, von, vact in tl:
            feat, von, vact = feat.to(device), von.to(device), vact.to(device)
            out = net(feat)
            pos = von.sum().item() + 1
            pw = (von.numel() - pos) / pos
            loss = (bce(out["onset"], von) * (1 + (pw - 1) * von)).mean() + 3.0 * bce(out["act"], vact).mean()
            opt.zero_grad(); loss.backward(); opt.step()
            losses.append(loss.item())
        net.eval(); acc = {}
        with torch.no_grad():
            for feat, von, vact in vl:
                acc = metrics(net(feat.to(device)), von.to(device), vact.to(device), acc)
        m = summarize(acc)
        # 训练集指标（同一批随机裁剪，eval 模式）：判断是欠拟合还是过拟合
        tr_acc = {}
        if ep % 10 == 0 or ep == args.epochs:
            with torch.no_grad():
                for feat, von, vact in tl:
                    tr_acc = metrics(net(feat.to(device)), von.to(device), vact.to(device), tr_acc)
        mt = summarize(tr_acc) if tr_acc else {"f1": 0, "prec": 0, "rec": 0}
        rec = {"epoch": ep, "loss": round(float(np.mean(losses)), 4), "sec": round(time.time() - t0, 1),
               **{k: round(v, 3) for k, v in m.items()},
               "train_f1": round(mt["f1"], 3), "train_prec": round(mt["prec"], 3), "train_rec": round(mt["rec"], 3)}
        print(json.dumps(rec), flush=True)
        state = {"state": net.state_dict(), "metrics": m, "epoch": ep}
        torch.save(state, os.path.join(CKPT, _name("vocalnet-last.pt")))
        if m["f1"] > best:
            best = m["f1"]; torch.save(state, os.path.join(CKPT, _name("vocalnet.pt")))
    print("best f1=", round(best, 3))


if __name__ == "__main__":
    main()
