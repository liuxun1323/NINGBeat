"""谱面解析：RPE chart.json / PEC .pec -> 秒级音符事件。

口径与 public/game/js/chart-import.js 保持一致：
- RPE: BPMList 分段换算，META.offset 毫秒；positionX/450 归一化到 [-1,1]
- PEC: 首行数字为偏移毫秒，bp 给 BPM；x 以 1024 为中心归一化
- 音符 type: 1=tap 2=hold 3=flick 4=drag；isFake / fake=1 跳过
"""
import json
import math
import os
from typing import List, Dict, Any


def num(v, d=0.0) -> float:
    try:
        x = float(v)
        return x if math.isfinite(x) else float(d)
    except (TypeError, ValueError):
        return float(d)


def beat_of(t) -> float:
    if isinstance(t, list):
        den = num(t[2], 1)
        return num(t[0]) + (num(t[1]) / den if den else 0.0)
    return num(t)


def make_time_at(bpm_list, offset_sec: float):
    segs = []
    for b in bpm_list:
        seg = {"beat": beat_of(b.get("startTime", [0, 0, 1])), "bpm": num(b.get("bpm", 120), 120)}
        if seg["bpm"] > 0:
            segs.append(seg)
    segs.sort(key=lambda s: s["beat"])
    if not segs:
        segs = [{"beat": 0.0, "bpm": 120.0}]
    if segs[0]["beat"] > 0:
        segs.insert(0, {"beat": 0.0, "bpm": segs[0]["bpm"]})

    def time_at(beat: float) -> float:
        t = 0.0
        for i, s in enumerate(segs):
            start = s["beat"]
            end = segs[i + 1]["beat"] if i + 1 < len(segs) else math.inf
            if beat <= start:
                break
            e = min(beat, end)
            t += (e - start) * 60.0 / s["bpm"]
            if beat <= end:
                return t + offset_sec
        last = segs[-1]
        return t + max(0.0, beat - last["beat"]) * 60.0 / last["bpm"] + offset_sec

    return time_at


def lane_from_x(nx: float, lanes: int, bias: int) -> int:
    if abs(nx) < 0.03 and lanes >= 2:
        if lanes == 4:
            return 1 if bias % 2 else 2
        return bias % 2
    return max(0, min(lanes - 1, int(math.floor((nx + 1) * 0.5 * lanes))))


def _iter_notes(jl: Dict[str, Any]):
    for n in jl.get("notes", []) or []:
        yield n
    for ev in jl.get("eventLayers", []) or []:
        if ev and ev.get("notes"):
            for n in ev["notes"]:
                yield n


def parse_rpe(obj: Dict[str, Any], lanes: int = 4) -> Dict[str, Any]:
    meta = obj.get("META", {}) or {}
    bpm_list = obj.get("BPMList") or ([{"bpm": obj["bpm"], "startTime": [0, 0, 1]}] if obj.get("bpm") else [])
    offset_sec = (num(obj.get("offset", meta.get("offset", 0))) + num(meta.get("offset", 0))) / 1000.0
    time_at = make_time_at(bpm_list, offset_sec)
    events: List[Dict[str, Any]] = []
    seq = 0
    for jl in obj.get("judgeLineList", []) or []:
        for nt in _iter_notes(jl):
            if not nt or nt.get("isFake"):
                continue
            start_beat = beat_of(nt.get("startTime"))
            t = time_at(start_beat)
            if not (t >= 0):
                continue
            nx = max(-1.0, min(1.0, num(nt.get("positionX", 0)) / 450.0))
            lane = lane_from_x(nx, lanes, seq)
            ntype = int(nt.get("type", 1))
            dur = 0.0
            if ntype == 2:
                end_beat = beat_of(nt.get("endTime"))
                dur = max(0.12, min(6.0, time_at(end_beat) - t))
            events.append({"t": round(t, 4), "lane": lane, "type": ntype, "dur": round(dur, 4)})
            seq += 1
    events.sort(key=lambda e: (e["t"], e["lane"]))
    # 同轨 30ms 去重（与 JS finish 一致）
    clean: List[Dict[str, Any]] = []
    for n in events:
        p = clean[-1] if clean else None
        if p and p["lane"] == n["lane"] and abs(p["t"] - n["t"]) < 0.03:
            if n["type"] == 2 and p["type"] != 2:
                clean[-1] = n
            continue
        clean.append(n)
    return {"events": clean, "bpm": num((bpm_list[0] or {}).get("bpm", 120), 120),
            "duration": num(meta.get("duration", 0)), "lanes": lanes}


def parse_pec(text: str, lanes: int = 4) -> Dict[str, Any]:
    lines = text.splitlines()
    offset_ms = 0.0
    saw_offset = False
    bpm_list: List[Dict[str, Any]] = []
    raw_notes = []
    for raw in lines:
        s = raw.strip()
        if not s or s.startswith("#"):
            continue
        if not saw_offset and __import__("re").fullmatch(r"[-+]?\d+(\.\d+)?", s):
            offset_ms = num(s)
            saw_offset = True
            continue
        if s.lower().startswith("bp"):
            bp = s.split()
            if len(bp) >= 3:
                bpm_list.append({"bpm": num(bp[2], 120), "startTime": [num(bp[1]), 0, 1]})
            continue
        m = __import__("re").match(r"^n([1-4])\s+(\d+)\s+(.*)$", s, __import__("re").I)
        if not m:
            continue
        ntype = int(m.group(1))
        f = [num(x) for x in m.group(3).split()]
        if ntype == 2:
            beat, end_beat, x = f[0], f[1], f[2]
            fake = f[4] if len(f) > 4 else 0
        else:
            beat, end_beat, x = f[0], f[0], f[1]
            fake = f[3] if len(f) > 3 else 0
        if not math.isfinite(beat) or not math.isfinite(x):
            continue
        if fake == 1:
            continue
        raw_notes.append((ntype, beat, end_beat, x))
    time_at = make_time_at(bpm_list, offset_ms / 1000.0)
    events: List[Dict[str, Any]] = []
    seq = 0
    for ntype, beat, end_beat, x in raw_notes:
        t = time_at(beat)
        if not (t >= 0):
            continue
        nx = max(-1.0, min(1.0, (x - 1024) / 1024.0))
        lane = lane_from_x(nx, lanes, seq)
        dur = 0.0
        if ntype == 2:
            dur = max(0.12, min(6.0, time_at(end_beat) - t))
        events.append({"t": round(t, 4), "lane": lane, "type": ntype, "dur": round(dur, 4)})
        seq += 1
    events.sort(key=lambda e: (e["t"], e["lane"]))
    return {"events": events, "bpm": num((bpm_list[0] or {}).get("bpm", 120), 120),
            "duration": 0.0, "lanes": lanes}


def load_chart(ext_dir: str) -> Dict[str, Any]:
    jp = os.path.join(ext_dir, "chart.json")
    pp = os.path.join(ext_dir, "chart.pec")
    if os.path.exists(jp):
        with open(jp, "r", encoding="utf-8") as f:
            text = f.read()
        try:
            return parse_rpe(json.loads(text))
        except json.JSONDecodeError:
            return parse_pec(text)
    if os.path.exists(pp):
        with open(pp, "r", encoding="utf-8") as f:
            return parse_pec(f.read())
    raise FileNotFoundError(f"no chart in {ext_dir}")
