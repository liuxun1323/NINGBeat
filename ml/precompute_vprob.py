# -*- coding: utf-8 -*-
"""为 cache_v2 全量谱预计算 VocalNet 起音/活跃概率 -> ml/vprob/<id>.npz。

每个 worker 复用 ONNX session；输出 float16 省盘。
用法： .venv/Scripts/python.exe ml/precompute_vprob.py [--workers 8] [--limit 0]
"""
import argparse, os, sys, time
import numpy as np

ML = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(ML, "cache_v2")
OUT = os.path.join(ML, "vprob")
VN = os.path.join(ML, "checkpoints", "vocalnet.onnx")

_worker_sess = None


def _sess():
    global _worker_sess
    if _worker_sess is None:
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.intra_op_num_threads = 2
        _worker_sess = ort.InferenceSession(VN, sess_options=so,
                                            providers=["CPUExecutionProvider"])
    return _worker_sess


def process(fid):
    out_path = os.path.join(OUT, f"{fid}.npz")
    if os.path.exists(out_path):
        return "skip"
    z = np.load(os.path.join(CACHE, f"{fid}.npz"))
    feat = z["feat"].astype(np.float32)
    vprob, vact = _sess().run(None, {"feat": feat[None]})
    np.savez_compressed(out_path,
                        vprob=np.asarray(vprob[0], dtype=np.float16),
                        vact=np.asarray(vact[0], dtype=np.float16))
    return "ok"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    fids = [f[:-4] for f in os.listdir(CACHE) if f.endswith(".npz") and not f.endswith("_vp.npz")]
    if args.limit:
        fids = fids[:args.limit]
    print("songs:", len(fids))
    from multiprocessing import Pool
    t0 = time.time()
    done = 0
    with Pool(args.workers) as pool:
        for i, r in enumerate(pool.imap_unordered(process, fids, chunksize=8)):
            done += 1
            if done % 250 == 0 or done == len(fids):
                print("%d/%d %.0fs" % (done, len(fids), time.time() - t0), flush=True)
    print("all done %.0fs" % (time.time() - t0))


if __name__ == "__main__":
    main()
