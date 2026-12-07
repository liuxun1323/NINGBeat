# -*- coding: utf-8 -*-
"""Mel-Band RoFormer 批量人声分离 -> VocalNet 训练目标（v9 数据管线）。

对 dataset 里每首歌：RoFormer 分离干声 -> vocal_targets(vonset/vact) -> vocal_targets_roformer/<id>.npz
设计要点：
  - 模型常驻显存（每工人只 load 一次），按歌领任务，可任意数量工人并行（文件锁抢占）
  - 干声不落盘，直接在内存里转 22050 mono 提取目标，省磁盘
  - 断点续跑：已存在的 <id>.npz 自动跳过
用法（.venv，需 torch）：
  python ml/roformer_targets.py --shard 0 --limit 300
"""
import argparse, json, math, os, sys, time
import numpy as np
import torch
import soundfile as sf
from scipy.signal import resample_poly

HERE = os.path.dirname(os.path.abspath(__file__))
MSST = os.path.join(HERE, "..", ".roformer", "Music-Source-Separation-Training")
sys.path.insert(0, MSST)
sys.path.insert(0, HERE)

from utils.settings import get_model_from_config
from utils.model_utils import demix
from vocal_targets import vocal_targets, _resolve_audio

ROOT = os.path.join(HERE, "..", "dataset")
CACHE = os.path.join(HERE, "cache_v2")
OUT = os.path.join(HERE, "vocal_targets_roformer")
CLAIMS = os.path.join(OUT, ".claims")
CKPT = os.path.join(HERE, "..", ".roformer", "mel_band_roformer_vocals_becruily.ckpt")
CONFIG = os.path.join(HERE, "..", ".roformer", "config_vocals_becruily.yaml")
MODEL_TYPE = "mel_band_roformer"
SR = 22050

AUDIO_EXT = {".mp3", ".ogg", ".wav", ".m4a", ".opus", ".flac"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shard", type=int, default=0)
    ap.add_argument("--limit", type=int, default=300)
    ap.add_argument("--num-shards", type=int, default=3)
    args = ap.parse_args()

    os.makedirs(OUT, exist_ok=True)
    os.makedirs(CLAIMS, exist_ok=True)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    model, config = get_model_from_config(MODEL_TYPE, CONFIG)
    sd = torch.load(CKPT, map_location="cpu", weights_only=False)
    model.load_state_dict(sd)
    model.eval().to(device)
    print(json.dumps({"worker": args.shard, "device": device, "model": MODEL_TYPE, "loaded": True}), flush=True)

    index = json.load(open(os.path.join(ROOT, "index.json"), encoding="utf-8"))
    recs = [r for r in index["kept"] if os.path.exists(os.path.join(CACHE, f"{r['id']}.npz"))]
    def _dur(r):
        try:
            return float(np.load(os.path.join(CACHE, f"{r['id']}.npz"))["dur"])
        except Exception:
            return 999.0
    recs = sorted(recs, key=lambda r: (0 if 120 <= _dur(r) <= 260 else 1, _dur(r)))
    recs = recs[: args.limit]
    # 分片轮转分配（同时有文件锁兜底，多/少工人都安全）
    mine = [r for i, r in enumerate(recs) if i % args.num_shards == args.shard]
    todo = [r for r in mine if not os.path.exists(os.path.join(OUT, f"{r['id']}.npz"))]
    print(json.dumps({"worker": args.shard, "assigned": len(mine), "todo": len(todo)}), flush=True)

    t0 = time.time(); done = fail = 0
    for i, rec in enumerate(todo):
        rid = rec["id"]
        lock_path = os.path.join(CLAIMS, f"{rid}.lock")
        try:
            lock = open(lock_path, "x")          # 原子抢占：拿到锁的工人才处理
        except FileExistsError:
            continue
        try:
            st = time.time()
            ext = os.path.join(ROOT, rec["dir"])
            path = _resolve_audio(ext, rec["audio"])
            audio, sr = sf.read(path, always_2d=True, dtype="float32")
            if audio.shape[1] == 1:
                audio = np.repeat(audio, 2, axis=1)
            audio = audio.T                      # (C, N)
            if sr != 44100:
                g = math.gcd(sr, 44100)
                audio = resample_poly(audio, 44100 // g, sr // g).astype(np.float32)

            with torch.no_grad():
                res = demix(config, model, audio, device, MODEL_TYPE, pbar=False)
            voc = res["vocals"] if isinstance(res, dict) else res[0]
            mono = voc.mean(axis=0).astype(np.float32)
            g = math.gcd(44100, SR)
            mono = resample_poly(mono, SR // g, 44100 // g).astype(np.float32)

            vonset, vact = vocal_targets(mono)
            T = np.load(os.path.join(CACHE, f"{rid}.npz"))["feat"].shape[0]
            if len(vonset) < T:
                vonset = np.pad(vonset, (0, T - len(vonset)))
                vact = np.pad(vact, (0, T - len(vact)))
            np.savez_compressed(os.path.join(OUT, f"{rid}.npz"),
                                vonset=vonset[:T].astype(np.float32), vact=vact[:T].astype(np.float32))
            done += 1
            el = time.time() - t0
            print(f"[w{args.shard}] {i+1}/{len(todo)} {rid} {time.time()-st:.0f}s | done={done} fail={fail} | eta {el/max(1,done)*(len(todo)-i-1):.0f}s", flush=True)
        except Exception as e:
            fail += 1
            print(f"[w{args.shard}] [fail] {rid}: {e}", flush=True)
        finally:
            lock.close()
            os.remove(lock_path)
    print(json.dumps({"worker": args.shard, "done": done, "fail": fail, "sec": round(time.time() - t0)}), flush=True)


if __name__ == "__main__":
    main()
