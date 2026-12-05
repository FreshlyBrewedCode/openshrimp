#!/usr/bin/env python3
"""Tables for the edge group (spike #22, follow-up 2) from the NUM|tear| lines of the OPENSHRIMP_TEARBENCH build:
   python3 analyze_edge.py results-22/tearing/edge-bench-summary.txt > results-22/tearing/edge-table.md
Pacing, frame-time split and the write span ("burst") are measurements. The last two columns are
CALCULATIONS (60 Hz, 16.7 ms per pass, uniform start phase), under the two geometry hypotheses:
  (a) the panel scans rows, top to bottom: the chance that the scan front is inside the rewritten zone while
      it is being written is (span + zone rows * 34.7 us) / 16.7 ms; for whole-screen writes the crossing
      model of analyze_tearing.py (95 % active scan) is used;
  (b) the panel scans columns, 34.7 us per column, right to left (what the video suggests): every write that lands
      in a pass leaves one old/new boundary across the edge (about 100 %); it is slanted over span / 34.7 us
      columns. Column pieces paced to the scan *in the scan's direction* leave a boundary only when the write
      catches the scan within one piece: (piece time + piece write) / 16.7 ms. A vertical edge (24 columns wide
      zone) only shows a boundary if the scan is inside the zone: (zone columns * 34.7 us + span) / 16.7 ms."""
import re, sys

COL_US = 16700 / 480
PASS_US = 16700

def torn(T, d, S=1000 / 60, active=0.95, rows=480, first=56):
    A = S * active
    for k in range(-1, int(T / S) + 3):
        st = []
        n = rows - first
        for r in range(first, rows, 4):
            tr = (k * S - d) + A * r / rows
            tw = T * (r - first) / n
            st.append(tw <= tr)
        if any(st) and not all(st):
            return True
    return False

def frac(T, n=300):
    S = 1000 / 60
    return sum(torn(T, S * i / n) for i in range(n)) / n

rows = []
for line in open(sys.argv[1], errors="replace"):
    m = re.search(r"NUM\|tear\|([\w-]+)\|(\w+)\|(.*)", line)
    if m:
        rows.append((m.group(1), m.group(2), dict(x.split("=", 1) for x in m.group(3).split("|"))))

def tri(s):
    return [float(x) / 1000 for x in s.split("/")]

print("| content | mode | frames | pacing p50 / p99 / max ms | late >5 ms | busy p50 / max ms | render p50 ms | write starts after, p50 ms | write span p50 / p99 / max ms | KB sent | (a) chance per frame, rows scan | (b) chance per frame, columns scan (R to L) |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|")
for c, tag, kv in rows:
    if c == "geo":
        continue
    iv, busy, rend, ws = (tri(kv[k]) for k in ("iv_us", "busy_us", "render_us", "wstart_us"))
    sp = tri(kv["span_us"])
    nrows = int(kv["rows_avg"])
    whole = tag in ("T0", "T5") or c == "morph"
    paced_cols = tag in ("E2", "E2r") and c != "morph"
    if c == "vedge" and not whole:
        pa = f"{100 * frac(sp[0]):.0f} %"
        zone_w = 24
        pb = f"{100 * (zone_w * COL_US / 1000 + sp[0]) / 16.7:.0f} %"
        if paced_cols:
            pb += " (either direction)"
    elif whole:
        pa = f"{100 * frac(sp[0]):.0f} %"
        pb = ">95 % (the whole picture is rewritten across the pass)"
    else:
        z = nrows // 15 if paced_cols else nrows
        pa = f"{min(100, 100 * (sp[0] * 1000 + z * COL_US) / PASS_US):.0f} %"
        if tag == "E2r":
            pb = f"{100 * (32 * COL_US + 60) / PASS_US:.0f} % (write runs with the scan)"
        elif tag == "E2":
            pb = "~100 % (write runs against the scan); 7 % if the scan were left to right"
        else:
            w = sp[0] * 1000 / COL_US
            pb = f"~100 %; the boundary is slanted over {w:.0f} columns"
    print(f"| {c} | {tag} | {kv['frames']} | {iv[0]:.1f} / {iv[1]:.1f} / {iv[2]:.1f} | {kv['late5_pct']} % | {busy[0]:.1f} / {busy[2]:.1f} | {rend[0]:.2f} | {ws[0]:.2f} | {sp[0]:.2f} / {sp[1]:.2f} / {sp[2]:.2f} | {kv['kb_avg']} | {pa} | {pb} |")
