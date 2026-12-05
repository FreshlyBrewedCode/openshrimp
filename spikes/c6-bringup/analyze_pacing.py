#!/usr/bin/env python3
"""Frame pacing of the morph parts from a serial log: python3 analyze_pacing.py monitor-link.log"""
import re, sys, collections
iv = collections.defaultdict(list)
busy = collections.defaultdict(list)
for line in open(sys.argv[1], errors="replace"):
    m = re.search(r"NUM\|morph_(iv|busy)_us\|(\w+)\|([\d,]+)", line)
    if m:
        (iv if m.group(1) == "iv" else busy)[m.group(2)] += [int(x) for x in m.group(3).split(",")]
def pct(v, p):
    s = sorted(v)
    return s[(len(s) - 1) * p // 100]
def row(name, v, b):
    late = sum(1 for x in v if x > 33333 + 5000)
    print(f"| {name} | {len(v)} | {pct(v,50)/1000:.1f} | {pct(v,95)/1000:.1f} | {pct(v,99)/1000:.1f} | {max(v)/1000:.1f} | {100*late/len(v):.1f} % | {sum(b)/len(b)/1000:.1f} / {max(b)/1000:.1f} |")
print("| part | frames | p50 ms | p95 | p99 | max | late (>38.3 ms) | busy avg / max ms |")
print("|---|---|---|---|---|---|---|---|")
for k in sorted(iv):
    row(k, iv[k], busy[k])
alli = [x for k in iv for x in iv[k]]; allb = [x for k in busy for x in busy[k]]
row("all", alli, allb)
