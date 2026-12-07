import sys, re
pid = sys.argv[1]
p = r'E:\NINGBeat\tests\round3-game-log.txt'
ls = open(p, encoding='utf-8', errors='replace').read().splitlines()
hit = [l for l in ls if '(' + pid + ')' in l]
print('pid', pid, 'lines', len(hit))
kw = ['global error', 'Couldn', 'NotFound', 'EGL', 'panic', 'assertion', 'phira', 'prpr',
      'QuadNative', 'NINGBEAT', 'chart', 'font', 'ttf', 'assets', 'surface', 'SAPP', 'error',
      'Error', 'warn', 'Warn', 'native', 'JNI', 'thread', 'scene', 'log manager']
for l in hit:
    if any(k in l for k in kw):
        print(l)
