#!/usr/bin/env python3
"""Spike #83: the TLS server side for the board's esp-tls client (TCP direction reversed, as
peer.ts). Self-signed P-256 certificate, pinned on the board. Echoes 200 B and 4 KB.

    tls_peer.py <board address> <port> <count> <cert.pem> <key.pem>
"""
import socket, ssl, sys, time

host, port, count, cert, key = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], sys.argv[5]
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
for i in range(count):
    s = socket.create_connection((host, port))
    s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    s.sendall(b"T")
    t = time.monotonic()
    tls = ctx.wrap_socket(s, server_side=True)
    hs = (time.monotonic() - t) * 1000
    for n in (200, 4096):
        buf = b""
        while len(buf) < n:
            buf += tls.recv(n - len(buf))
        tls.sendall(buf)
    print(f"tls {i}: {tls.version()} {tls.cipher()[0]} server-side wall {hs:.1f} ms", flush=True)
    try:
        tls.unwrap()
    except Exception:
        pass
    tls.close()
    time.sleep(0.1)
