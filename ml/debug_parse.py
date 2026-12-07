import json, os, sys, collections
sys.path.insert(0, os.path.dirname(__file__))
from chart_parse import beat_of, make_time_at, parse_rpe

cid = sys.argv[1]
obj = json.load(open(f'dataset/extracted/{cid}/chart.json', encoding='utf-8'))
bl = obj.get('BPMList', [])
meta = obj.get('META', {})
off = (float(obj.get('offset', meta.get('offset', 0)) or 0) + float(meta.get('offset', 0) or 0)) / 1000.0
ta = make_time_at(bl, off)
shapes = collections.Counter()
bad = []
rows = []
for jl in obj.get('judgeLineList', []):
    for n in jl.get('notes', []) or []:
        if n.get('isFake'): continue
        st = n.get('startTime')
        shapes[type(st).__name__ + (f'/{len(st)}' if isinstance(st, list) else '')] += 1
        b = beat_of(st)
        t = ta(b)
        rows.append((t, n.get('positionX', 0), n.get('type'), st))
        if t < 0 or not isinstance(t, float) or t != t:
            bad.append((st, t))
print('shapes', dict(shapes), 'bad', len(bad))
rows.sort()
# 同轨 30ms 重复（用原始 x 粗分轨）
def lane(x):
    nx = max(-1, min(1, float(x or 0)/450))
    return 0 if nx < -0.5 else 1 if nx < -0.03 else 2 if nx < 0.03 else 3
clean = []
dups = 0
for t, x, ty, st in rows:
    l = lane(x)
    p = clean[-1] if clean else None
    if p and p[1] == l and abs(p[0]-t) < 0.03:
        dups += 1; continue
    clean.append((t, l, ty))
print('raw', len(rows), 'clean', len(clean), 'dups removed', dups)
print('sample bad:', bad[:5])
ch = parse_rpe(obj)
print('parser events', len(ch['events']))
