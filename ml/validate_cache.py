import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
from prepare_cache import build_one

ROOT = os.path.join(os.path.dirname(__file__), "..", "dataset")
index = json.load(open(os.path.join(ROOT, "index.json"), encoding="utf-8"))
for rec in index["kept"][:3]:
    feat, onset, lane, type_tgt, dur, n = build_one(rec)
    print(f'{rec["id"]} {rec["name"][:24]}')
    print(f'  feat={feat.shape} dur={dur:.1f}s events={n} onsetFrames={int(onset.sum())}')
    print(f'  laneSum={lane.sum(axis=0).astype(int).tolist()} typeDist={np.bincount(type_tgt[type_tgt>=0]).tolist()}')
    # 和弦帧比例
    multi = int((lane.sum(axis=1) > 1).sum())
    print(f'  chordFrames={multi}')
