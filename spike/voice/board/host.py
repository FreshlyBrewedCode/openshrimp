#!/usr/bin/env python3
"""Spike #88, board half: the host side of the firmware's `mic` command (Python stdlib only).

    host.py daemon PORT DIR          one reader on the serial port: the log to DIR/log.txt, `AUD|`
                                     frames to DIR/aud.txt (with the host's receive time), commands
                                     from the FIFO DIR/cmd (one per line) to the board. Stop it by PID.
    host.py serial DIR RUN OUT.wav   one serial run (frames after the RUN-th `mic` command) as a wav,
                                     and its numbers (frames lost or broken, latency)
    host.py tcp HOST SECS OUT.wav    connect to the board's listener (7971), sync clocks, receive
                                     a run, write the wav and its numbers

The raw log holds the board's address and the network name: it stays out of the repo.
"""

import base64
import json
import os
import select
import socket
import struct
import sys
import termios
import time
import wave

STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
         73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408,
         449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
         2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630,
         9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
         32767]
INDEX = [-1, -1, -1, -1, 2, 4, 6, 8]


def us():
    return time.monotonic_ns() // 1000


def adpcm_decode(block):
    pred, idx = struct.unpack_from("<hB", block, 0)
    out = []
    for byte in block[4:]:
        for code in (byte & 15, byte >> 4):
            step = STEPS[idx]
            d = step >> 3
            if code & 4: d += step
            if code & 2: d += step >> 1
            if code & 1: d += step >> 2
            pred = max(-32768, min(32767, pred - d if code & 8 else pred + d))
            idx = max(0, min(88, idx + INDEX[code & 7]))
            out.append(pred)
    return struct.pack(f"<{len(out)}h", *out)


def pcm(kind, data):
    return adpcm_decode(data) if kind == "a" else data


def write_wav(path, frames, channels=1):
    with wave.open(path, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(b"".join(frames))


def pct(v, p):
    if not v:
        return None
    v = sorted(v)
    return v[(len(v) - 1) * p // 100]


def daemon(port, d):
    fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    a = termios.tcgetattr(fd)
    a[0] = a[1] = a[3] = 0
    a[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
    a[4] = a[5] = termios.B115200
    termios.tcsetattr(fd, termios.TCSANOW, a)
    fifo = os.path.join(d, "cmd")
    if not os.path.exists(fifo):
        os.mkfifo(fifo)
    cfd = os.open(fifo, os.O_RDWR | os.O_NONBLOCK)
    log = open(os.path.join(d, "log.txt"), "a", buffering=1)
    aud = open(os.path.join(d, "aud.txt"), "a")
    buf = b""
    cbuf = b""
    while True:
        r, _, _ = select.select([fd, cfd], [], [], 0.5)
        if cfd in r:
            cbuf += os.read(cfd, 4096)
            while b"\n" in cbuf:
                c, cbuf = cbuf.split(b"\n", 1)
                c = c.strip()
                if c:
                    t = us()
                    os.write(fd, c + b"\n")
                    log.write(f"[host {t}] CMD {c.decode()}\n")
                    aud.write(f"{t} CMD {c.decode()}\n")
        if fd in r:
            try:
                data = os.read(fd, 65536)
            except BlockingIOError:
                data = b""
            t = us()
            buf += data
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                s = line.decode(errors="replace").rstrip("\r")
                if "AUD|" in s or "PONG|" in s:
                    aud.write(f"{t} {s}\n")
                else:
                    log.write(s + "\n")
            aud.flush()


def serial_run(d, run, out):
    """The frames after the RUN-th `mic … serial…` command in DIR/aud.txt."""
    lines = open(os.path.join(d, "aud.txt"), errors="replace").read().splitlines()
    n = -1
    frames, bad, seqs, lat, offsets = {}, 0, [], [], []
    ping_sent = None
    for ln in lines:
        t, _, s = ln.partition(" ")
        t = int(t)
        if s.startswith("CMD spike-ping"):
            ping_sent = t
            continue
        if s.startswith("CMD mic"):
            n += 1
            continue
        if "PONG|" in s and ping_sent is not None:
            b = int(s.split("PONG|")[1].split("|")[0])
            offsets.append((t - ping_sent, (ping_sent + t) // 2 - b))
            ping_sent = None
            continue
        if n != run or "AUD|" not in s:
            continue
        f = s[s.index("AUD|"):].split("|")
        try:
            seq, ts, kind, ln_, csum, b64 = int(f[1]), int(f[2]), f[3], int(f[4]), int(f[5]), f[6]
            data = base64.b64decode(b64, validate=True)
            if len(data) != ln_ or (sum(data) & 0xFFFF) != csum:
                raise ValueError
        except (ValueError, IndexError):
            bad += 1
            continue
        frames[seq] = (kind, data)
        seqs.append((seq, ts, t))
    if not seqs:
        print(json.dumps({"error": "no frames"}))
        return
    off = min(offsets)[1] if offsets else None
    rtt = min(offsets)[0] if offsets else None
    top = max(frames)
    missing = [i for i in range(top + 1) if i not in frames]
    k0, d0 = frames[seqs[0][0]]
    width = len(pcm(k0, d0))
    pcmf = [pcm(*frames[i]) if i in frames else b"\0" * width for i in range(top + 1)]
    write_wav(out, pcmf, 2 if width == 1280 else 1)
    if off is not None:
        lat = [(t - (ts + off)) / 1000 for _, ts, t in seqs]
    res = {"frames": top + 1, "missing": len(missing), "broken_lines": bad, "kind": seqs[0] and frames[seqs[0][0]][0],
           "bytes_per_frame": len(frames[seqs[0][0]][1]),
           "ping_rtt_ms": rtt and rtt / 1000,
           "latency_ms_p50": pct(lat, 50), "p95": pct(lat, 95), "p99": pct(lat, 99), "max": pct(lat, 100),
           "late_over_100ms": sum(1 for x in lat if x > 100)}
    print(json.dumps(res))


def tcp_run(host, secs, out):
    t0 = time.time()
    while True:
        try:
            s = socket.create_connection((host, 7971), timeout=2)
            break
        except OSError:
            if time.time() - t0 > 30:
                raise
            time.sleep(0.2)
    s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    best = None
    for _ in range(30):
        a = us()
        s.sendall(b"S" + b"\0" * 7)
        b = b""
        while len(b) < 8:
            b += s.recv(8 - len(b))
        c = us()
        board = struct.unpack("<q", b)[0]
        if best is None or c - a < best[0]:
            best = (c - a, (a + c) // 2 - board)
    rtt, off = best
    s.sendall(b"G" + b"\0" * 7)
    s.settimeout(secs + 30)
    rx = b""
    frames, lat, seqs = {}, [], []
    done = False
    while not done:
        chunk = s.recv(65536)
        t = us()
        if not chunk:
            break
        rx += chunk
        while len(rx) >= 2:
            ln = struct.unpack_from("<H", rx)[0]
            if ln == 0:
                done = True
                break
            if len(rx) < 2 + ln:
                break
            kind = chr(rx[2])
            seq, ts = struct.unpack_from("<Hq", rx, 3)
            data = rx[13:2 + ln]
            frames[seq] = (kind, data)
            lat.append((t - (ts + off)) / 1000)
            seqs.append(seq)
            rx = rx[2 + ln:]
    s.close()
    top = max(frames)
    missing = [i for i in range(top + 1) if i not in frames]
    write_wav(out, [pcm(*frames[i]) if i in frames else b"\0" * 640 for i in range(top + 1)])
    print(json.dumps({"frames": top + 1, "missing": len(missing), "kind": frames[0][0] if 0 in frames else None,
                      "bytes_per_frame": len(frames[seqs[0]][1]), "sync_rtt_ms": rtt / 1000,
                      "latency_ms_p50": pct(lat, 50), "p95": pct(lat, 95), "p99": pct(lat, 99), "max": pct(lat, 100),
                      "late_over_100ms": sum(1 for x in lat if x > 100)}))


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "daemon":
        daemon(sys.argv[2], sys.argv[3])
    elif cmd == "serial":
        serial_run(sys.argv[2], int(sys.argv[3]), sys.argv[4])
    elif cmd == "tcp":
        tcp_run(sys.argv[2], float(sys.argv[3]), sys.argv[4])
