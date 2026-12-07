import re, sys
p = r'E:\NINGBeat\tests\ref-dexdump.txt'
ls = open(p, encoding='utf-8', errors='replace').read().splitlines()
for i, l in enumerate(ls):
    if 'Class descriptor' in l and re.search(r"'Le/k;'", l):
        print(i+1, l)
        for j in range(i, min(i+20, len(ls))):
            print('   ', ls[j])
        print('---')
