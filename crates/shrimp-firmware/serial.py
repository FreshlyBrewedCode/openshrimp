#!/usr/bin/env python3
"""Reads the board's serial log and, optionally, sends it one command (Python stdlib only).

    serial.py PORT SECONDS [COMMAND]

Prints what the board writes for SECONDS. With COMMAND (`forget-hub`, `key`, `status`, `press bottom`,
`wifi-drop 20`, …; docs/agents/firmware.md lists them), sends it as a line once the board has printed its key line (`KEY|`), or after 1 s if the board is already up
and silent. Opening the port does not reset the board (unlike `espflash monitor`). `flash.sh
--send` wraps this with the redaction; use that.
"""

import os
import select
import sys
import termios
import time

port, secs = sys.argv[1], float(sys.argv[2])
command = sys.argv[3] if len(sys.argv) > 3 else None

fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
attrs = termios.tcgetattr(fd)
attrs[0] = 0  # iflag: raw
attrs[1] = 0  # oflag
attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL  # cflag; no HUPCL: no reset on close
attrs[3] = 0  # lflag
attrs[4] = attrs[5] = termios.B115200
termios.tcsetattr(fd, termios.TCSANOW, attrs)

start = time.monotonic()
last_rx = start
sent = command is None
seen = b""
out = sys.stdout.buffer
while time.monotonic() - start < secs:
    r, _, _ = select.select([fd], [], [], 0.1)
    if r:
        try:
            data = os.read(fd, 4096)
        except BlockingIOError:
            data = b""
        if data:
            out.write(data)
            out.flush()
            last_rx = time.monotonic()
            seen = (seen + data)[-4096:]
    now = time.monotonic()
    if not sent and (b"KEY|" in seen or (now - start > 1 and now - last_rx > 0.5)):
        time.sleep(0.2)
        os.write(fd, command.encode() + b"\n")
        out.write(f"\n[serial.py: sent {command!r}]\n".encode())
        sent = True
os.close(fd)
