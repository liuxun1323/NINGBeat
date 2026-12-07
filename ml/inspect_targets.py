import numpy as np, glob, os
rows = []
for p in sorted(glob.glob(r"E:\NINGBeat\ml\vocal_targets\*.npz"))[:400]:
    z = np.load(p); v = z["vonset"]; a = z["vact"]; T = len(v)
    rows.append((os.path.basename(p)[:-4], T / 86.13, a.mean(), v.sum() / (T / 86.13)))
r = np.array([[x[1], x[2], x[3]] for x in rows])
print("songs", len(r))
print("dur s: min %.0f med %.0f max %.0f" % (r[:,0].min(), np.median(r[:,0]), r[:,0].max()))
print("active share: p10 %.2f med %.2f p90 %.2f  zero-active songs: %d" % (*np.quantile(r[:,1],[.1,.5,.9]), (r[:,1] < 0.02).sum()))
print("onsets per second: p10 %.2f med %.2f p90 %.2f  zero-onset songs: %d" % (*np.quantile(r[:,2],[.1,.5,.9]), (r[:,2] < 0.1).sum()))
# 最极端的几首
idx = np.argsort(r[:,2])
print("lowest onset rates:", [(rows[i][0], round(r[i,2],2), round(r[i,1],2)) for i in idx[:5]])
print("highest onset rates:", [(rows[i][0], round(r[i,2],2), round(r[i,1],2)) for i in idx[-5:]])
