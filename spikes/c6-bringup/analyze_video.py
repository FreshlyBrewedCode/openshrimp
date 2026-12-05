#!/usr/bin/env python3
"""Reads a phone video of the "white edge up-down" parts (spike #22 follow-up 2) and measures the
old/new cuts on the moving horizontal edge. The video itself is private and stays out of the repo; this
script only takes its path:
   nix shell nixpkgs#ffmpeg -c ffmpeg -v error -i VIDEO -vf format=gray -f rawvideo - | \
       python3 analyze_video.py WIDTH HEIGHT          (needs numpy)
Per frame: the pane (bright block under the caption) is found, the height of its bottom edge is measured on
100 columns, and where the edge height jumps between neighbouring columns by more than 3 panel rows a
"cut" is recorded. For every cut the boundary is followed through the rows of the step: dx/dy (columns per
row) of the transitions that move with the row (the diagonal) is fitted. Prints the median step in panel
rows, the share of frames with a cut, and the slope (rows per column = 1 / (dx/dy)) as median and quartiles,
and how often the diagonal's bright side lies to the left or right of the dark side."""
import sys
import warnings
warnings.simplefilter("ignore")
import numpy as np

W, H = int(sys.argv[1]), int(sys.argv[2])
steps, slopes, signs, ncut, nfr = [], [], [], 0, 0
while True:
    b = sys.stdin.buffer.read(W * H)
    if len(b) < W * H:
        break
    im = np.frombuffer(b, dtype=np.uint8).reshape(H, W).astype(np.float32)
    nfr += 1
    c = (im[150:H * 3 // 5, W // 4: 3 * W // 4] > 150).mean(axis=1)
    if c.max() < 0.9:
        continue
    yt = 150 + int(np.argmax(c > 0.9))
    r = im[yt + 12:yt + 16, :].mean(axis=0)
    w = np.where(r > 150)[0]
    if len(w) < 100:
        continue
    xl, xr = int(w[0]), int(w[-1])
    sc = (xr - xl) / 480.0                      # video px per panel px
    xs = np.linspace(xl + 12, xr - 12, 100).astype(int)
    ys = []
    for x in xs:
        col = im[yt + 8:H - 20, x - 3:x + 4].mean(axis=1)
        i = int(np.argmax(col < 110))
        ys.append(np.nan if i == 0 else yt + 8 + i - 1)
    ys = np.array(ys, dtype=float)
    if np.isnan(ys).any():
        continue
    d = np.diff(ys) / sc
    big = np.where(np.abs(d) > 3.0)[0]
    if len(big) == 0:
        continue
    ncut += 1
    steps.append(float(np.abs(d[big]).max()))
    lo, hi = int(ys.min()) + 3, int(ys.max()) - 3
    tracks = {}
    for row in range(lo, hi, 3):
        bw = (im[row - 1:row + 2, xl + 6:xr - 6].mean(axis=0) > 110).astype(int)
        for x in np.where(np.diff(bw) != 0)[0]:
            tracks.setdefault(int(np.sign(bw[x + 1] - bw[x])), []).append((row, int(x) + xl + 6))
    for kind, pts in tracks.items():
        pts = sorted(pts)
        # keep transitions that move with the row (a diagonal): fit x = a + k * row over runs of >= 5 rows
        run = [pts[0]]
        for p in pts[1:]:
            if p[0] - run[-1][0] <= 3 and abs(p[1] - run[-1][1]) <= 12:
                run.append(p)
            else:
                run = [p]
            if len(run) >= 5:
                k = np.polyfit([q[0] for q in run], [q[1] for q in run], 1)[0]
                if abs(k) > 0.8:
                    slopes.append(abs(1.0 / k))
                    signs.append(kind * np.sign(k))
                    run = [p]
print(f"frames {nfr}, with a cut {ncut}, median step {np.median(steps):.1f} panel rows")
if slopes:
    q = np.percentile(slopes, [25, 50, 75])
    print(f"diagonals {len(slopes)}: rows per column p25 {q[0]:.2f} / median {q[1]:.2f} / p75 {q[2]:.2f}")
    print(f"sign (kind * dx/dy): +1 {int((np.array(signs) > 0).sum())}, -1 {int((np.array(signs) < 0).sum())}")
