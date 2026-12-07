"""预计算训练缓存：dataset/extracted/<id> -> ml/cache/<id>.npz。

目标对齐（帧长 HOP/SR ≈ 11.6ms）：
- onset: 帧内有音符起音 = 1
- lane:  4 维 multi-hot，同帧多轨和弦
- type:  该帧主导类型 0=tap 1=hold 2=flick 3=drag（无起音帧忽略）
"""
import json, os, sys, time
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
from chart_parse import load_chart
from features import extract, HOP, SR

ROOT = os.path.join(os.path.dirname(__file__), "..", "dataset")
CACHE = os.environ.get("NB_ML_CACHE", os.path.join(os.path.dirname(__file__), "cache_v2"))
TYPE_MAP = {1: 0, 2: 1, 3: 2, 4: 3}


AUDIO_EXT = {".mp3", ".ogg", ".wav", ".m4a", ".opus", ".flac"}


def _resolve_audio(ext: str, meta_audio: str) -> str:
    p = os.path.join(ext, meta_audio) if meta_audio else ""
    if p and os.path.isfile(p):
        return p
    for f in sorted(os.listdir(ext)):
        if not f.startswith("._") and os.path.splitext(f)[1].lower() in AUDIO_EXT:
            return os.path.join(ext, f)
    raise FileNotFoundError("no audio")


def build_one(rec):
    ext = os.path.join(ROOT, rec["dir"])
    audio_path = _resolve_audio(ext, rec["audio"])
    feat, dur = extract(audio_path)
    T = feat.shape[0]
    onset = np.zeros(T, np.float32)
    lane = np.zeros((T, 4), np.float32)
    type_votes = [[{} for _ in range(4)] for _ in range(T)]
    events = load_chart(ext)["events"]
    for ev in events:
        f = int(round(ev["t"] * SR / HOP))
        if f < 0:
            f = 0
        if f >= T:
            f = T - 1
        onset[f] = 1.0
        lane[f, ev["lane"]] = 1.0
        ti = TYPE_MAP.get(ev["type"], 0)
        d = type_votes[f][ev["lane"]]
        d[ti] = d.get(ti, 0) + 1
    # 每帧主导类型（取票数最高的类型）
    type_tgt = np.full(T, -1, np.int64)
    for f in range(T):
        if onset[f] < 0.5:
            continue
        vote = {}
        for l in range(4):
            for ti, c in type_votes[f][l].items():
                vote[ti] = vote.get(ti, 0) + c
        if vote:
            type_tgt[f] = max(vote, key=vote.get)
    return feat, onset, lane, type_tgt, dur, len(events)


def main():
    import argparse
    from concurrent.futures import ProcessPoolExecutor, as_completed
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    index = json.load(open(os.path.join(ROOT, "index.json"), encoding="utf-8"))
    kept = index["kept"]
    if args.limit:
        kept = kept[:args.limit]
    os.makedirs(CACHE, exist_ok=True)
    jobs = [rec for rec in kept if not os.path.exists(os.path.join(CACHE, f"{rec['id']}.npz"))]
    print(json.dumps({"total": len(kept), "todo": len(jobs), "workers": args.workers}))
    if not jobs:
        return
    done = fail = 0
    tot_notes = 0
    with ProcessPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(build_one, rec): rec for rec in jobs}
        for fut in as_completed(futs):
            rec = futs[fut]
            try:
                feat, onset, lane, type_tgt, dur, n = fut.result()
                np.savez_compressed(os.path.join(CACHE, f"{rec['id']}.npz"),
                                    feat=feat, onset=onset, lane=lane, type=type_tgt,
                                    dur=dur, notes=n)
                done += 1; tot_notes += n
            except Exception as e:
                fail += 1
                print(f"[fail] {rec['id']} {rec.get('name','')}: {e}", flush=True)
            if (done + fail) % 100 == 0:
                print(f"  processed {done + fail}/{len(jobs)} done={done} fail={fail}", flush=True)
    print(json.dumps({"done": done, "fail": fail, "notes": tot_notes}, indent=1))


if __name__ == "__main__":
    main()
