"""对照分析：谱面音符 vs 音频里的谐波起音（人声/乐音）与打击起音（鼓）。
用法: python analyze-chart.py <song.wav> <chart.json>
"""
import sys, json, wave, importlib.util
import numpy as np

ROOT = r"E:\NINGBeat\desktop-game"
spec = importlib.util.spec_from_file_location("ci", ROOT + r"\chartnet-infer.py")
ci = importlib.util.module_from_spec(spec); spec.loader.exec_module(ci)

wav_path, chart_path = sys.argv[1], sys.argv[2]
with wave.open(wav_path, "rb") as w:
    sr, n, ch, sw = w.getframerate(), w.getnframes(), w.getnchannels(), w.getsampwidth()
    raw = w.readframes(n)
dtype = {2: np.int16, 4: np.int32}[sw]
x = np.frombuffer(raw, dtype=dtype).astype(np.float32)
x = x.reshape(-1, ch).mean(axis=1)
x /= max(1.0, np.max(np.abs(x)))
if sr != ci.SR:
    n_out = int(len(x) * ci.SR / sr)
    x = np.interp(np.linspace(0, len(x) - 1, n_out), np.arange(len(x)), x).astype(np.float32)
feat, dur = ci.extract(x)
FT = ci.FT
hflux, pflux = feat[:, 161], feat[:, 162]
act = ci.vocal_activity(feat)
print("dur=%.1fs sr=%d vocal-active=%.0f%%" % (dur, sr, act.mean() * 100))

chart = json.load(open(chart_path, encoding="utf-8"))
notes = chart["notes"]
print("chart v%s notes=%d stats=%s" % (chart.get("version"), len(notes), json.dumps(chart["stats"])))

def locmax(arr, f, r=3):
    a, b = max(0, f - r), min(len(arr), f + r + 1)
    return float(arr[a:b].max())

cls = {"harmonic": 0, "drum": 0, "both": 0, "weak": 0}
rows = []
for nt in notes:
    f = int(round(nt["t"] / FT))
    h, p = locmax(hflux, f), locmax(pflux, f)
    if h >= 1.0 and p >= 1.0: c = "both"
    elif h >= 1.0: c = "harmonic"
    elif p >= 1.0: c = "drum"
    else: c = "weak"
    cls[c] += 1
    rows.append((nt["t"], nt["type"], nt.get("a", 0), nt.get("chord", 0), h, p, c, bool(act[min(f, len(act) - 1)])))
print("note origin:", cls)

# 谐波起音候选（近似"音节"）：hflux 局部峰值，最小间隔 100ms，仅人声活跃区
cand = []
hf = hflux.copy()
last = -999
for f in range(2, len(hf) - 2):
    if hf[f] >= 1.2 and hf[f] == hf[f - 2:f + 3].max() and (f - last) * FT >= 0.10:
        cand.append(f); last = f
cand_t = np.array(cand) * FT
print("harmonic onset candidates (>=1.2z, >=100ms apart): %d  (%.2f/s)" % (len(cand), len(cand) / dur))

# 每 8 秒窗口：音符数 / 双押数 / 纯鼓音占比 / 谐波候选数
print("\n  win    notes  chord  drum%  harm-cand  notes/cand")
dense = []
for s in np.arange(0, dur - 8, 8.0):
    sel = [r for r in rows if s <= r[0] < s + 8]
    nc = sum(1 for r in sel if r[3])
    nd = sum(1 for r in sel if r[6] == "drum")
    hc = int(((cand_t >= s) & (cand_t < s + 8)).sum())
    ratio = (len(sel) / hc) if hc else 0
    dense.append((ratio, s, len(sel)))
    print("%5.0f-%3.0f  %4d   %4d   %4.0f%%    %4d       %5.2f" % (s, s + 8, len(sel), nc, 100 * nd / max(1, len(sel)), hc, ratio))
dense.sort(reverse=True)
print("\nmost over-charted windows (notes per harmonic onset):")
for r in dense[:6]:
    print("  %.0fs ratio=%.2f notes=%d" % (r[1], r[0], r[2]))
