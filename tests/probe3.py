p = r'E:\NINGBeat\tests\round3-game-log.txt'
ls = open(p, encoding='utf-8', errors='replace').read().splitlines()
for l in ls:
    if '31606' in l and ('18:30:0' in l):
        print(l)
