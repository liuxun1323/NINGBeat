# -*- coding: utf-8 -*-
"""v7 双押判据插桩调试：生成带 dbg 计数的临时脚本并运行。"""
import io, sys

SRC = r"E:\NINGBeat\desktop-game\chartnet-infer-v7.py"
DST = r"E:\NINGBeat\tools\_v7dbg.py"

src = open(SRC, encoding="utf-8").read()

old_loop_head = "    notes = []\n    counts = {\"click\": 0, \"hold\": 0, \"flick\": 0, \"drag\": 0}\n    last_chord_t = -1e9\n"
assert old_loop_head in src, "loop head not found"
src = src.replace(old_loop_head, old_loop_head + "    dbg = [0, 0, 0, 0]\n")

old_cond = "        if (has_second or is_accent) and on_beat and far_enough and lane2 != lane:"
assert old_cond in src, "cond not found"
src = src.replace(old_cond,
    "        dbg[0] += 1 if is_accent else 0\n"
    "        dbg[1] += 1 if on_beat else 0\n"
    "        dbg[2] += 1 if has_second else 0\n"
    + old_cond)

old_print = '    print("[ml] chart %d notes in %.1fs total" % (total, time.time() - t0), file=sys.stderr)'
assert old_print in src, "print not found"
src = src.replace(old_print,
    '    print("[ml] dbg accent_n=%d onbeat_n=%d has_second_n=%d" % tuple(dbg[:3]), file=sys.stderr)\n' + old_print)

open(DST, "w", encoding="utf-8").write(src)
print("instrumented ->", DST)
