#!/usr/bin/env python3
"""Checks the board's audio frames from its capture bench (Python stdlib only; #123).

    capture.py BOARD_ADDRESS [SECONDS]

Start `mic <seconds> tcp` on the board first (`flash.sh --send "mic 60 tcp" $PORT 3`): it listens
on port 7971 for 60 s. This connects, reads the frames (each with a 2-byte little-endian length in
front, then exactly the bytes the board sends the hub: kind 0x01, the u32 sequence number, 640 bytes
of 16-bit PCM) and prints, per 10 s and at the end: frames, bytes, gaps in the sequence numbers,
frames of the wrong kind or size, the time between frames (p50 / p99 / max) and the level (RMS
dBFS). Nothing is written to disk: the audio is only measured, never kept.
"""

import math
import socket
import struct
import sys
import time

addr = sys.argv[1]
secs = float(sys.argv[2]) if len(sys.argv) > 2 else 600.0
PORT = 7971


def pct(v, p):
    if not v:
        return -1.0
    v = sorted(v)
    return v[min(len(v) - 1, int(len(v) * p / 100))]


def read_exact(s, n):
    b = b""
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c:
            raise EOFError
        b += c
    return b


s = socket.create_connection((addr, PORT), timeout=10)
s.settimeout(5)
t0 = time.monotonic()
frames = nbytes = gaps = bad = 0
expect = 0
first = None
ivs = []
last = None
sq = 0.0
n = 0
window = t0
try:
    while time.monotonic() - t0 < secs:
        (length,) = struct.unpack("<H", read_exact(s, 2))
        f = read_exact(s, length)
        now = time.monotonic()
        if last is not None:
            ivs.append((now - last) * 1000)
        last = now
        frames += 1
        nbytes += len(f)
        if first is None:
            first = f[:13].hex()
        if len(f) != 645 or f[0] != 0x01:
            bad += 1
            continue
        (seq,) = struct.unpack("<I", f[1:5])
        if seq != expect:
            gaps += 1
        expect = seq + 1
        for (x,) in struct.iter_unpack("<h", f[5:]):
            sq += x * x
            n += 1
        if now - window >= 10:
            window = now
            rms = math.sqrt(sq / max(n, 1))
            print(
                f"t={now - t0:.0f}s frames={frames} gaps={gaps} bad={bad} "
                f"iv_p50={pct(ivs, 50):.1f} iv_p99={pct(ivs, 99):.1f} iv_max={max(ivs):.1f} ms "
                f"rms_dbfs={20 * math.log10(max(rms, 1e-9) / 32768):.1f}",
                flush=True,
            )
            sq = n = 0
except (EOFError, socket.timeout):
    pass
s.close()
print(
    f"END frames={frames} bytes={nbytes} seq_last={expect - 1} gaps={gaps} bad={bad} "
    f"first={first} iv_p50={pct(ivs, 50):.1f} iv_p99={pct(ivs, 99):.1f} "
    f"iv_max={max(ivs) if ivs else -1:.1f} ms wall={time.monotonic() - t0:.1f}s"
)
