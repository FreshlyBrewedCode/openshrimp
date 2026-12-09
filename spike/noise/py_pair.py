#!/usr/bin/env python3
"""Spike #110: interop with independent implementations as the hub: python-spake2 (Magic
Wormhole's) for SPAKE2, `noiseprotocol` for NX, `cryptography` for HKDF and HMAC.

    py_pair.py vectors <vectors.json>                 check the Rust vector byte for byte
    py_pair.py hub <device address> <port> <code> [n]  pair with the device n times (SPAKE2)

The device listens (the TCP direction is reversed, as in spike #83); the first byte `S` asks
for a SPAKE2 pairing.
"""
import hashlib, hmac, json, os, socket, struct, sys, time
from spake2 import SPAKE2_A, SPAKE2_B
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

ID_HUB, ID_DEVICE = b"openshrimp/pair/hub", b"openshrimp/pair/device"


def confirm_keys(k, h):
    okm = HKDF(algorithm=hashes.SHA256(), length=64, salt=h, info=b"openshrimp/pair-confirm").derive(k)
    return okm[:32], okm[32:]


def mac(key, label, h):
    return hmac.new(key, label + h, hashlib.sha256).digest()


def vectors(path):
    v = {k: (bytes.fromhex(x) if k not in ("about", "code", "wrong_code") else x) for k, x in json.load(open(path)).items()}
    h, pw = v["h"], v["password"]
    assert pw == b"code:" + v["code"].encode()
    assert v["id_a"] == ID_HUB + h and v["id_b"] == ID_DEVICE + h
    a = SPAKE2_A(pw, idA=v["id_a"], idB=v["id_b"], entropy_f=lambda n: v["x_seed"][:n])
    x = a.start()
    assert b"s" + x == v["pake_start"], "pake-start differs"
    b = SPAKE2_B(pw, idA=v["id_a"], idB=v["id_b"], entropy_f=lambda n: v["y_seed"][:n])
    y = b.start()
    kb = b.finish(x)
    kh, kd = confirm_keys(kb, h)
    assert b"r" + y + mac(kd, b"device", h) == v["pake_reply"], "pake-reply differs"
    ka = a.finish(y)
    assert ka == kb
    kh, kd = confirm_keys(ka, h)
    assert b"c" + mac(kh, b"hub", h) == v["pake_confirm"], "pake-confirm differs"
    # The wrong code: the hub's X differs, the device's reply too, and the device's mac fails.
    wa = SPAKE2_A(b"code:" + v["wrong_code"].encode(), idA=v["id_a"], idB=v["id_b"], entropy_f=lambda n: v["x_seed"][:n])
    wx = wa.start()
    assert b"s" + wx == v["wrong_pake_start"]
    wb = SPAKE2_B(pw, idA=v["id_a"], idB=v["id_b"], entropy_f=lambda n: v["y_seed"][:n])
    wy = wb.start()
    wkb = wb.finish(wx)
    _, wkd = confirm_keys(wkb, h)
    assert b"r" + wy + mac(wkd, b"device", h) == v["wrong_pake_reply"]
    _, wkd_hub = confirm_keys(wa.finish(wy), h)
    assert mac(wkd_hub, b"device", h) != v["wrong_pake_reply"][-32:]
    print("vectors: python-spake2 reproduces pake-start, pake-reply, pake-confirm and the wrong-code case byte for byte")


def hub(host, port, code, n):
    from noise.connection import NoiseConnection, Keypair
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    priv = X25519PrivateKey.generate().private_bytes(
        serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())
    for i in range(n):
        s = socket.create_connection((host, port))
        s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        s.sendall(b"S")

        def recv():
            hdr = s.recv(2, socket.MSG_WAITALL)
            if len(hdr) < 2:
                return None
            k = struct.unpack(">H", hdr)[0]
            return s.recv(k, socket.MSG_WAITALL)

        def send(p):
            s.sendall(struct.pack(">H", len(p)) + p)

        nc = NoiseConnection.from_name(b"Noise_NX_25519_ChaChaPoly_SHA256")
        nc.set_as_responder(); nc.set_keypair_from_private_bytes(Keypair.STATIC, priv)
        nc.set_prologue(b"openshrimp-spike-83"); nc.start_handshake()
        nc.read_message(recv()); send(nc.write_message(b'{"hub":"py"}'))
        h = nc.get_handshake_hash()
        t = time.perf_counter()
        a = SPAKE2_A(b"code:" + code.encode(), idA=ID_HUB + h, idB=ID_DEVICE + h)
        send(nc.encrypt(b"s" + a.start()))
        work = time.perf_counter() - t
        reply = nc.decrypt(recv())
        t = time.perf_counter()
        assert reply[0:1] == b"r" and len(reply) == 1 + 33 + 32
        k = a.finish(reply[1:34])
        kh, kd = confirm_keys(k, h)
        ok = hmac.compare_digest(mac(kd, b"device", h), reply[34:])
        work += time.perf_counter() - t
        if not ok:
            send(nc.encrypt(b"x"))
            rest = recv()
            s.close()
            print(f"py hub {i}: code {code}: device mac WRONG -> sent fail; device then sent "
                  f"{'nothing (closed)' if rest is None else repr(rest[:1])}; hub work {work*1000:.2f} ms")
            continue
        send(nc.encrypt(b"c" + mac(kh, b"hub", h)))
        pm = nc.decrypt(recv())
        assert pm[0:1] == b"p" and len(pm) == 97
        Ed25519PublicKey.from_public_bytes(pm[1:33]).verify(pm[33:], b"openshrimp/device-pairing" + h)
        send(nc.encrypt(b"dpy-desk"))
        s.close()
        print(f"py hub {i}: code {code}: macs match, device key {pm[1:5].hex()}… signature over h verified; hub work {work*1000:.2f} ms")
        time.sleep(0.1)


if __name__ == "__main__":
    if sys.argv[1] == "vectors":
        vectors(sys.argv[2])
    else:
        hub(sys.argv[2], int(sys.argv[3]), sys.argv[4], int(sys.argv[5]) if len(sys.argv) > 5 else 1)
