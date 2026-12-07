import json, os, random, sys
sys.path.insert(0, os.path.dirname(__file__))
from chart_parse import load_chart

ROOT = os.path.join(os.path.dirname(__file__), "..", "dataset")
index = json.load(open(os.path.join(ROOT, "index.json"), encoding="utf-8"))
kept = index["kept"]
random.seed(7)
sample = random.sample(kept, min(40, len(kept)))
mism = 0
for c in sample:
    d = os.path.join(ROOT, c["dir"])
    try:
        ch = load_chart(d)
        n = len(ch["events"])
        meta_n = c["notes"]
        flag = "" if n == meta_n else "  <-- DIFF"
        if n != meta_n:
            mism += 1
        print(f'{c["id"]:>6} py={n:5} meta={meta_n:5} {c["format"]:3} bpm={ch["bpm"]:.0f}{flag}')
    except Exception as e:
        print(c["id"], "ERR", e)
        mism += 1
print("mismatch:", mism, "/", len(sample))
