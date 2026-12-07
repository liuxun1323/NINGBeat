import re, collections
p = r'E:\NINGBeat\tests\round3-game-log.txt'
tags = collections.Counter()
for l in open(p, encoding='utf-8', errors='replace'):
    m = re.search(r'/\s*([A-Za-z0-9_.\-+]+)\s*\(', l)
    if m:
        tags[m.group(1)] += 1
for t, c in tags.most_common():
    print(c, t)
