#!/usr/bin/env python3
"""Tearing tables from a serial log of the OPENSHRIMP_TEARBENCH build:
   python3 analyze_tearing.py results-22/tearing/bench-raw.log
Also the geometric "can the scan cross the write" figure for each mode's measured write time
(model: 60 Hz panel, beam reads 480 rows top to bottom in 95 % of a refresh; the write front moves
at a constant speed over the measured span; start phase uniform over one refresh; see README)."""
import re, sys

def torn(T, d, S=1000 / 60, active=0.95, up=False, rows=480, first=56):
    A = S * active
    for k in range(-1, int(T / S) + 3):
        st = []
        n = rows - first   # the write covers rows first..479 (the caption rows are not rewritten)
        for r in range(first, rows, 4):
            tr = (k * S - d) + A * r / rows
            tw = T * ((rows - 1 - r) if up else (r - first)) / n
            st.append(tw <= tr)
        if any(st) and not all(st):
            return True
    return False

def frac(T, up=False, n=300):
    S = 1000 / 60
    return sum(torn(T, S * i / n, up=up) for i in range(n)) / n

rows = []
for line in open(sys.argv[1], errors="replace"):
    m = re.search(r"NUM\|tear\|([\w-]+)\|(\w+)\|(.*)", line)
    if not m:
        continue
    kv = dict(x.split("=", 1) for x in m.group(3).split("|"))
    rows.append((m.group(1), m.group(2), kv))

def tri(s):  # "p50/p99/max" in us -> ms strings
    return [float(x) / 1000 for x in s.split("/")]

print("| content | mode | frames | pacing p50 / p99 / max ms | late >5 ms | busy p50 / max ms | render p50 ms | hash p50 ms | write starts after (p50 ms) | write ends after (p50 / max ms) | write span p50 ms | rows sent | KB sent | scan crosses the write, % of start phases (model) |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
for c, mode, kv in rows:
    iv, busy, rend, hs, ws, we = (tri(kv[k]) for k in ("iv_us", "busy_us", "render_us", "hash_us", "wstart_us", "wend_us"))
    span = float(kv["span_us_p50"]) / 1000
    pc = frac(span, up=(mode == "T0r"))
    small = int(kv["rows_avg"]) < 100
    print(f"| {c} | {mode} | {kv['frames']} | {iv[0]:.1f} / {iv[1]:.1f} / {iv[2]:.1f} | {kv['late5_pct']} % | {busy[0]:.1f} / {busy[2]:.1f} | {rend[0]:.1f} | {hs[0]:.1f} | {ws[0]:.1f} | {we[0]:.1f} / {we[2]:.1f} | {span:.1f} | {kv['rows_avg']} | {kv['kb_avg']} | {"see text" if small else str(round(100*pc)) + " %"} |")
