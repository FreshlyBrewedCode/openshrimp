"""The test vectors (vectors.json) against independent implementations: Python `noiseprotocol`
(Noise NK and NX, the frames and h) and `python-spake2` (the PAKE's messages and K, the
implementation the `spake2` crate is compatible with), plus the confirmation from the standard
library. Not part of the gate (the dev shell has no Python); run it by hand after a change to the
wire format:

    nix shell --impure --expr 'with import (builtins.getFlake "nixpkgs") {}; \
      python3.withPackages (ps: [ ps.noiseprotocol ps.spake2 ])' \
      -c python3 -I crates/shrimp-link/tests/interop.py

Checked with noiseprotocol 0.3.1 and spake2 0.9 on 2026-12-09: every value matched.
"""

import hashlib
import hmac
import json
import pathlib
import sys

from noise.connection import Keypair, NoiseConnection
from spake2 import SPAKE2_A, SPAKE2_B

v = json.loads((pathlib.Path(__file__).parent / "vectors.json").read_text())
h = bytes.fromhex
ok = True


def check(name, got):
    global ok
    want = v[name]
    good = (bytes(got).hex() if isinstance(got, (bytes, bytearray)) else got) == want
    ok &= good
    print(("ok  " if good else "BAD ") + name)


def handshake(name, mode, prologue_key, hub_payload):
    dev = NoiseConnection.from_name(name)
    dev.set_as_initiator()
    if mode == 1:
        dev.set_keypair_from_public_bytes(Keypair.REMOTE_STATIC, h(v["hub static public"]))
    dev.set_keypair_from_private_bytes(Keypair.EPHEMERAL, h(v["device ephemeral private"]))
    dev.set_prologue(h(v[prologue_key]))
    dev.start_handshake()
    hub = NoiseConnection.from_name(name)
    hub.set_as_responder()
    hub.set_keypair_from_private_bytes(Keypair.STATIC, h(v["hub static private"]))
    hub.set_keypair_from_private_bytes(Keypair.EPHEMERAL, h(v["hub ephemeral private"]))
    hub.set_prologue(h(v[prologue_key]))
    hub.start_handshake()
    m1 = dev.write_message(b"")
    hub.read_message(m1)
    m2 = hub.write_message(hub_payload)
    assert dev.read_message(m2) == hub_payload
    assert dev.get_handshake_hash() == hub.get_handshake_hash()
    return dev, hub, bytes([3, mode]) + m1, m2


payload = v["hub payload"].encode()
prologue = b"openshrimp/link\x00" + (3).to_bytes(4, "big")
check("nk prologue", prologue + b"\x01")
check("nx prologue", prologue + b"\x02")

dev, hub, f1, f2 = handshake(b"Noise_NK_25519_ChaChaPoly_SHA256", 1, "nk prologue", payload)
check("nk frame 1", f1)
check("nk frame 2", f2)
check("nk h", dev.get_handshake_hash())
check("nk frame 3 (hello)", dev.encrypt(b"\x01" + v["nk hello"].encode()))
check("nk frame 4 (binary 010203)", hub.encrypt(b"\x02\x01\x02\x03"))

dev, hub, f1, f2 = handshake(b"Noise_NX_25519_ChaChaPoly_SHA256", 2, "nx prologue", payload)
check("nx frame 1", f1)
check("nx frame 2", f2)
nx_h = dev.get_handshake_hash()
check("nx h", nx_h)

# SPAKE2: the crate draws its scalar as 64 little-endian bytes mod ℓ, python-spake2 as 64
# big-endian ones; the same bytes reversed give the same scalar.
def fixed(start):
    data = bytes((start + i) & 0xFF for i in range(64))[::-1]
    return lambda n: data[:n]


pw = b"code:" + v["pake code"].encode()
a = SPAKE2_A(pw, idA=b"openshrimp/pair/hub" + nx_h, idB=b"openshrimp/pair/device" + nx_h,
             entropy_f=fixed(0x60))
b = SPAKE2_B(pw, idA=b"openshrimp/pair/hub" + nx_h, idB=b"openshrimp/pair/device" + nx_h,
             entropy_f=fixed(0xA0))
ma, mb = a.start(), b.start()
check("pake-start m (hub, side A)", ma)
check("pake-reply m (device, side B)", mb)
ka, kb = a.finish(mb), b.finish(ma)
assert ka == kb
check("pake K", ka)

# The confirmation: HKDF-SHA256 (RFC 5869) and HMAC-SHA256 from the standard library.
prk = hmac.new(nx_h, ka, hashlib.sha256).digest()
okm, t = b"", b""
for i in range(1, 3):
    t = hmac.new(prk, t + b"openshrimp/pair-confirm" + bytes([i]), hashlib.sha256).digest()
    okm += t
kh, kd = okm[:32], okm[32:]
check("confirm Kh", kh)
check("confirm Kd", kd)
check("pake-reply mac (device)", hmac.new(kd, b"device" + nx_h, hashlib.sha256).digest())
check("pake-confirm mac (hub)", hmac.new(kh, b"hub" + nx_h, hashlib.sha256).digest())

sys.exit(0 if ok else 1)
