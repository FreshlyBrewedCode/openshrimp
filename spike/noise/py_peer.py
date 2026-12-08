#!/usr/bin/env python3
"""Spike #83: interop with an independent Noise implementation (the `noiseprotocol` package, on
`cryptography`) as the hub: NX pairing with the code, then NK, against the board's snow.

    py_peer.py <board address> <port>
"""
import hashlib, os, socket, struct, sys
from noise.connection import NoiseConnection, Keypair
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from cryptography.hazmat.primitives import serialization

host, port = sys.argv[1], int(sys.argv[2])
priv = X25519PrivateKey.generate().private_bytes(
    serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())

def conn(mode):
    s = socket.create_connection((host, port)); s.sendall(mode)
    def recv():
        n = struct.unpack(">H", s.recv(2, socket.MSG_WAITALL))[0]
        return s.recv(n, socket.MSG_WAITALL) if n else b""
    return s, recv, lambda p: s.sendall(struct.pack(">H", len(p)) + p)

def responder(name):
    n = NoiseConnection.from_name(name)
    n.set_as_responder(); n.set_keypair_from_private_bytes(Keypair.STATIC, priv)
    n.set_prologue(b"openshrimp-spike-83"); n.start_handshake()
    return n

def echo(n, recv, send):
    for _ in range(2):
        send(n.encrypt(n.decrypt(recv())))

s, recv, send = conn(b"P")
n = responder(b"Noise_NX_25519_ChaChaPoly_SHA256")
n.read_message(recv()); send(n.write_message(b'{"hub":"py"}'))
h = n.get_handshake_hash()
n.decrypt(recv())
nh = os.urandom(16)
send(n.encrypt(hashlib.sha256(b"commit" + h + nh).digest()))
nd = n.decrypt(recv())
send(n.encrypt(nh))
mine = int.from_bytes(hashlib.sha256(b"code" + h + nd + nh).digest()[:8], "big") % 1_000_000
theirs = n.decrypt(recv()).decode()
print(f"NX with noiseprotocol: code hub={mine:06d} device={theirs} agree={f'{mine:06d}' == theirs}")
echo(n, recv, send); s.close()

s, recv, send = conn(b"C")
n = responder(b"Noise_NK_25519_ChaChaPoly_SHA256")
n.read_message(recv()); send(n.write_message(b""))
echo(n, recv, send); s.close()
print("NK with noiseprotocol: handshake and two echoes ok")
