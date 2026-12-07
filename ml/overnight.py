# -*- coding: utf-8 -*-
"""8 小时过夜总指挥：RoFormer 分离扩容 -> VocalNet v9 训练 -> ONNX 导出 -> 评估报告。

阶段：
  A 等 300 首试点跑完（现有工人）
  B 全量分离扩容（截止到 +4.7h，或全部完成）
  C 杀工人，训练 VocalNet v9（目标 = vocal_targets_roformer，产物 vocalnet-v9.pt/.onnx，不碰线上）
  D 导出 ONNX
  E 双盲评估（v8 baseline vs v9 干声门控谱面 F1 + QQ 音源谱面形态）出报告
报告：ml/reports/v9_overnight_report.md
日志：ml/logs/overnight.log
"""
import json, os, subprocess, sys, time, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, ".."))
PY = os.path.join(ROOT, ".venv", "Scripts", "python.exe")
LOG = os.path.join(HERE, "logs", "overnight.log")
REPORT_DIR = os.path.join(HERE, "reports")
DIST_MODELS = os.path.join(ROOT, "dist", "NINGBeat-1.5.6-win64", "resources", "models")
T0 = time.time()

def log(m):
    line = "[%s] %s" % (datetime.datetime.now().strftime("%H:%M:%S"), m)
    print(line, flush=True)
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")

def elapsed():
    return time.time() - T0

def kill_roformer_workers():
    ps = ("Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | "
          "Where-Object { $_.CommandLine -match 'roformer_targets' } | "
          "ForEach-Object { Stop-Process -Id $_.ProcessId -Force }")
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, timeout=60)

def roformer_alive():
    ps = ("(Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | "
          "Where-Object { $_.CommandLine -match 'roformer_targets' }).Count")
    r = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=60)
    try:
        return int(r.stdout.strip() or 0)
    except ValueError:
        return 0

def target_count():
    d = os.path.join(HERE, "vocal_targets_roformer")
    return len([f for f in os.listdir(d) if f.endswith(".npz")]) if os.path.isdir(d) else 0

def spawn_worker(shard, num_shards, limit):
    env = dict(os.environ, PYTORCH_CUDA_ALLOC_CONF="expandable_segments:True")
    return subprocess.Popen(
        [PY, os.path.join(HERE, "roformer_targets.py"),
         "--shard", str(shard), "--num-shards", str(num_shards), "--limit", str(limit)],
        cwd=ROOT, env=env,
        stdout=open(os.path.join(HERE, "logs", f"rof_w{shard}.log"), "a", encoding="utf-8"),
        stderr=open(os.path.join(HERE, "logs", f"rof_w{shard}.err"), "a", encoding="utf-8"))

def wait_workers(deadline_ts, limit, procs, total_expected):
    """监督工人：死亡自动补位（同 shard 最多 5 次），直到数量达标或超时。"""
    fails = [0] * len(procs)
    while time.time() < deadline_ts:
        done = target_count()
        if done >= total_expected - 2:
            log("phase: separation complete (%d)" % done)
            return done
        alive = sum(1 for p in procs if p.poll() is None)
        if alive < len(procs):
            for i, p in enumerate(procs):
                if p.poll() is not None:
                    if fails[i] >= 5:
                        log("worker w%d: give up after 5 restarts (done=%d)" % (i, done))
                        continue
                    fails[i] += 1
                    log("worker w%d dead (done=%d, restart %d) -> respawn" % (i, done, fails[i]))
                    procs[i] = spawn_worker(i, len(procs), limit)
                    time.sleep(30)
        time.sleep(60)
    return target_count()

def main():
    log("=== overnight orchestrator start (budget 8h) ===")
    log("gpu check: " + subprocess.run([PY, "-c", "import torch;print(torch.cuda.is_available())"],
        capture_output=True, text=True).stdout.strip())

    # ---- 阶段 A：等现有 300 首试点（最多 75 分钟）----
    deadline = time.time() + 75 * 60
    while time.time() < deadline and target_count() < 297:
        if roformer_alive() == 0:
            log("phase A: no workers alive, skip to full separation")
            break
        time.sleep(60)
    log("phase A done: targets=%d elapsed=%.0fmin" % (target_count(), elapsed() / 60))
    kill_roformer_workers()
    time.sleep(5)

    # ---- 阶段 B：全量分离扩容（截止 +5.2h）----
    deadline = T0 + 5.2 * 3600
    total_recs = len(json.load(open(os.path.join(ROOT, "dataset", "index.json"), encoding="utf-8"))["kept"])
    procs = [spawn_worker(0, 2, 9999)]
    time.sleep(60)
    procs.append(spawn_worker(1, 2, 9999))
    log("phase B start: workers=2 (8GB VRAM only fits 2 reliably) limit=9999 total_recs=%d done=%d" % (total_recs, target_count()))
    n = wait_workers(deadline, 9999, procs, total_recs)
    kill_roformer_workers()
    time.sleep(5)
    log("phase B done: targets=%d elapsed=%.0fmin" % (n, elapsed() / 60))

    # ---- 阶段 C：训练 VocalNet v9 ----
    n_targets = target_count()
    if n_targets < 200:
        log("ABORT training: only %d targets" % n_targets)
        return
    epochs = 10
    remain_h = (7.0 * 3600 - elapsed()) / 3600
    if remain_h < 1.0:
        epochs = 4
    env = dict(os.environ, NB_VOCAL_TARGETS=os.path.join(HERE, "vocal_targets_roformer"), NB_VOCAL_TAG="v9")
    log("phase C: train VocalNet v9 epochs=%d on %d songs" % (epochs, n_targets))
    r = subprocess.run([PY, os.path.join(HERE, "train_vocal.py"), "--epochs", str(epochs)],
                       cwd=ROOT, env=env, capture_output=True, text=True, timeout=3 * 3600)
    train_out = (r.stdout or "") + (r.stderr or "")
    with open(os.path.join(HERE, "logs", "train_v9.log"), "w", encoding="utf-8") as f:
        f.write(train_out)
    log("phase C done rc=%d elapsed=%.0fmin" % (r.returncode, elapsed() / 60))

    # ---- 阶段 D：导出 ONNX ----
    if not os.path.exists(os.path.join(HERE, "checkpoints", "vocalnet-v9.pt")):
        log("ABORT export: vocalnet-v9.pt missing")
        return
    r = subprocess.run([PY, os.path.join(HERE, "train_vocal.py"), "--export"], cwd=ROOT, env=env,
                       capture_output=True, text=True, timeout=1800)
    log("phase D export rc=%d: %s" % (r.returncode, (r.stdout or "").strip()[-200:]))

    # ---- 阶段 E：评估 ----
    eval_dir = os.path.join(HERE, "eval_v9")
    os.makedirs(os.path.join(eval_dir, "v8", "models"), exist_ok=True)
    os.makedirs(os.path.join(eval_dir, "v9", "models"), exist_ok=True)
    import shutil
    for f in ("chartnet.onnx", "vocalnet.onnx"):
        shutil.copy(os.path.join(DIST_MODELS, f), os.path.join(eval_dir, "v8", "models", f))
    shutil.copy(os.path.join(HERE, "checkpoints", "vocalnet-v9.onnx"), os.path.join(eval_dir, "v9", "models", "vocalnet.onnx"))
    shutil.copy(os.path.join(DIST_MODELS, "chartnet.onnx"), os.path.join(eval_dir, "v9", "models", "chartnet.onnx"))
    gen = os.path.join(HERE, "generated")
    results = {}
    for tag, mdl in (("v8", os.path.join(eval_dir, "v8", "models", "chartnet.onnx")),
                     ("v9", os.path.join(eval_dir, "v9", "models", "chartnet.onnx"))):
        for pcm, diff, out in (
                ("drama-refaudio.f32", "hard", f"drama-refaudio-{tag}-v9eval-hard.json"),
                ("drama.f32", "hard", f"drama-qq-{tag}-v9eval-hard.json"),
                ("drama.f32", "normal", f"drama-qq-{tag}-v9eval-normal.json")):
            subprocess.run([PY, os.path.join(HERE, "..", "desktop-game", "chartnet-infer.py"),
                            "--pcm", os.path.join(gen, pcm), "--diff", diff, "--model", mdl,
                            "--out", os.path.join(gen, out)],
                           cwd=ROOT, capture_output=True, text=True, timeout=600)
        ce = subprocess.run([PY, os.path.join(HERE, "..", "tools", "charteval.py"),
                             os.path.join(gen, f"drama-refaudio-{tag}-v9eval-hard.json"),
                             os.path.join(HERE, "reference", "drama-ref-chart.json")],
                            cwd=ROOT, capture_output=True, text=True, timeout=300)
        results[tag] = ce.stdout
    log("phase E done")

    # ---- 报告 ----
    os.makedirs(REPORT_DIR, exist_ok=True)
    import collections
    def chart_stat(p):
        c = json.load(open(p, encoding="utf-8")); n = c["notes"]
        cnt = collections.Counter(x["type"] for x in n)
        return "%d音 nps=%.2f hold=%.1f%% flick=%.1f%%" % (
            len(n), len(n) / c.get("duration", 1), 100 * cnt["hold"] / len(n), 100 * cnt["flick"] / len(n))
    rep = []
    rep.append("# VocalNet v9 过夜流水线报告\n")
    rep.append("- 生成时间: %s\n" % datetime.datetime.now().strftime("%Y-%m-%d %H:%M"))
    rep.append("- RoFormer 分离完成: **%d 首**（目标库 ml/vocal_targets_roformer）\n" % n_targets)
    rep.append("- 训练日志: ml/logs/train_v9.log\n")
    tr = open(os.path.join(HERE, "logs", "train_v9.log"), encoding="utf-8").read()
    rep.append("\n## 训练过程（每 epoch 验证集指标）\n```\n" + tr[-3000:] + "\n```\n")
    rep.append("\n## 曲库官方音源 Drama hard：谱面 F1 对比\n")
    for tag in ("v8", "v9"):
        rep.append("\n**%s（baseline）**:\n```\n%s\n```\n" % (tag, results.get(tag, "")))
    rep.append("\n## QQ 音源 Drama 谱面形态\n")
    for tag in ("v8", "v9"):
        for diff in ("hard", "normal"):
            p = os.path.join(gen, f"drama-qq-{tag}-v9eval-{diff}.json")
            if os.path.exists(p):
                rep.append("- %s %s: %s\n" % (tag, diff, chart_stat(p)))
    rep.append("\n## 结论判定（自动）\n")
    try:
        def get_f1(txt):
            import re
            m = re.search(r"F1@100ms[^\n]*F1=([0-9.]+)", txt or "")
            return float(m.group(1)) if m else 0.0
        f8, f9 = get_f1(results.get("v8")), get_f1(results.get("v9"))
        rep.append("- 曲库 F1: v8=%.4f, v9=%.4f (Δ=%+.4f)\n" % (f8, f9, f9 - f8))
        if f9 > f8 + 0.005:
            rep.append("- **v9 更优，建议进入手动验收流程**（把 vocalnet-v9.onnx 改名部署前先跑 Drama 实听）\n")
        elif f9 >= f8 - 0.005:
            rep.append("- v9 与 v8 基本持平，可选择性上线（收益主要看主歌弱人声覆盖）\n")
        else:
            rep.append("- v9 未跑赢 v8，建议保留 v8 线上模型，v9 归档待查\n")
    except Exception as e:
        rep.append("- 判定异常: %s\n" % e)
    rpt_path = os.path.join(REPORT_DIR, "v9_overnight_report.md")
    with open(rpt_path, "w", encoding="utf-8-sig") as f:
        f.write("".join(rep))
    log("=== report written: %s ; total elapsed %.1fh ===" % (rpt_path, elapsed() / 3600))

if __name__ == "__main__":
    main()
