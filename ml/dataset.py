"""训练数据集：读取 ml/cache/<id>.npz，随机裁剪定长窗口。

按谱 9:1 划分 train/val（按 id 哈希，保证不串谱）。
"""
import json, os, sys, hashlib
import numpy as np
import torch
from torch.utils.data import Dataset

ROOT = os.path.join(os.path.dirname(__file__), "..", "dataset")
CACHE = os.environ.get("NB_ML_CACHE", os.path.join(os.path.dirname(__file__), "cache_v2"))
VPROB = os.environ.get("NB_ML_VPROB", os.path.join(os.path.dirname(__file__), "vprob"))
USE_VPROB = os.environ.get("NB_ML_FUSE_VOCAL", "0") == "1"
WIN = 1024  # 帧，约 11.9s


def _split(rec, val_ratio=0.1):
    h = int(hashlib.md5(str(rec["id"]).encode()).hexdigest(), 16)
    return "val" if h % 100 < val_ratio * 100 else "train"


class ChartDataset(Dataset):
    def __init__(self, split: str, win: int = WIN, limit: int = 0):
        index = json.load(open(os.path.join(ROOT, "index.json"), encoding="utf-8"))
        all_recs = [r for r in index["kept"] if _split(r) == split]
        self.recs = [r for r in all_recs if os.path.exists(os.path.join(CACHE, f"{r['id']}.npz"))]
        if limit:
            self.recs = self.recs[:limit]
        self.win = win
        self._cache = {}

    def _load(self, rec):
        if rec["id"] in self._cache:
            return self._cache[rec["id"]]
        z = np.load(os.path.join(CACHE, f"{rec['id']}.npz"))
        feat = z["feat"]
        if USE_VPROB:
            vp = np.load(os.path.join(VPROB, f"{rec['id']}.npz"))
            extra = np.stack([vp["vprob"], vp["vact"]], axis=1).astype(np.float32)
            if extra.shape[0] < feat.shape[0]:            # 帧数对齐（vprob 可能略短）
                pad = np.zeros((feat.shape[0] - extra.shape[0], 2), dtype=np.float32)
                extra = np.concatenate([extra, pad], axis=0)
            feat = np.concatenate([feat, extra[:feat.shape[0]]], axis=1)
        pack = (feat, z["onset"], z["lane"], z["type"])
        if len(self._cache) < 256:
            self._cache[rec["id"]] = pack
        return pack

    def __len__(self):
        return len(self.recs)

    def __getitem__(self, i):
        rec = self.recs[i]
        feat, onset, lane, type_tgt = self._load(rec)
        T = feat.shape[0]
        win = self.win
        if T > win:
            start = np.random.randint(0, T - win)
            sl = slice(start, start + win)
        else:
            sl = slice(0, T)
        def pad(x, fill):
            if T >= win:
                return x[sl]
            out = np.full((win,) + x.shape[1:], fill, x.dtype)
            out[:T] = x
            return out
        feat_w = pad(feat, 0.0)
        onset_w = pad(onset, 0.0)
        lane_w = pad(lane, 0.0)
        type_w = pad(type_tgt, -1)
        return (torch.from_numpy(feat_w).float(),
                torch.from_numpy(onset_w).float(),
                torch.from_numpy(lane_w).float(),
                torch.from_numpy(type_w).long())
