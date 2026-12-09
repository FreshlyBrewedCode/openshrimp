//! Spike #83: what the board and the hub (as WebAssembly) share. `snow` does every bit of the
//! cryptography; this adds only the ADR 0010 short code, a commitment and a benchmark.
//! Spike #110 adds `pair`: the typed code through SPAKE2 (or CPace) inside NX.

#[cfg(any(feature = "spake2", feature = "cpace"))]
pub mod pair;

use sha2::{Digest, Sha256};
pub use snow;
use snow::{params::NoiseParams, Builder, HandshakeState, TransportState};

pub const NX_SHA256: &str = "Noise_NX_25519_ChaChaPoly_SHA256";
pub const NK_SHA256: &str = "Noise_NK_25519_ChaChaPoly_SHA256";
pub const NX_BLAKE2S: &str = "Noise_NX_25519_ChaChaPoly_BLAKE2s";
pub const NK_BLAKE2S: &str = "Noise_NK_25519_ChaChaPoly_BLAKE2s";

/// Prologue binding the handshake to this protocol (ADR 0010: version byte, mode byte).
pub const PROLOGUE: &[u8] = b"openshrimp-spike-83";

pub fn params(name: &str) -> NoiseParams {
    name.parse().expect("noise params")
}

/// The hub's commitment to its nonce: SHA-256(h ‖ Nh).
pub fn commit(h: &[u8], nh: &[u8]) -> [u8; 32] {
    let mut d = Sha256::new();
    d.update(b"commit");
    d.update(h);
    d.update(nh);
    d.finalize().into()
}

/// The six-digit code: the first 8 bytes of SHA-256(h ‖ Nd ‖ Nh) as a big-endian u64, mod 10⁶.
pub fn code(h: &[u8], nd: &[u8], nh: &[u8]) -> u32 {
    let mut d = Sha256::new();
    d.update(b"code");
    d.update(h);
    d.update(nd);
    d.update(nh);
    let out: [u8; 32] = d.finalize().into();
    (u64::from_be_bytes(out[..8].try_into().unwrap()) % 1_000_000) as u32
}

pub fn keypair(name: &str) -> snow::Keypair {
    Builder::new(params(name))
        .generate_keypair()
        .expect("keypair")
}

pub fn initiator(name: &str, hub_public: Option<&[u8]>) -> HandshakeState {
    let b = Builder::new(params(name)).prologue(PROLOGUE).unwrap();
    match hub_public {
        Some(k) => b.remote_public_key(k).unwrap().build_initiator(),
        None => b.build_initiator(),
    }
    .expect("initiator")
}

pub fn responder(name: &str, hub_private: &[u8]) -> HandshakeState {
    Builder::new(params(name))
        .prologue(PROLOGUE)
        .unwrap()
        .local_private_key(hub_private)
        .unwrap()
        .build_responder()
        .expect("responder")
}

/// Times in µs for one in-memory handshake, split by role (each role's own work only).
#[derive(Clone, Copy, Default, Debug)]
pub struct Shake {
    pub init_build: f64,
    pub init_work: f64,
    pub resp_build: f64,
    pub resp_work: f64,
}

/// One handshake of `name` between an initiator (the device) and a responder (the hub) in
/// memory; returns the times and both transport states. `now` is a µs clock.
pub fn handshake(
    name: &str,
    hub: &snow::Keypair,
    now: &dyn Fn() -> f64,
) -> (Shake, TransportState, TransportState, Vec<u8>) {
    let mut s = Shake::default();
    let mut m1 = [0u8; 128];
    let mut m2 = [0u8; 256];
    let mut p = [0u8; 256];
    let nk = name.contains("_NK_");
    let t = now();
    let mut i = initiator(name, nk.then_some(&hub.public[..]));
    s.init_build += now() - t;
    let t = now();
    let mut r = responder(name, &hub.private);
    s.resp_build += now() - t;
    let t = now();
    let n1 = i.write_message(&[], &mut m1).unwrap();
    s.init_work += now() - t;
    let t = now();
    r.read_message(&m1[..n1], &mut p).unwrap();
    let n2 = r.write_message(b"{\"hub\":\"spike\"}", &mut m2).unwrap();
    s.resp_work += now() - t;
    let t = now();
    i.read_message(&m2[..n2], &mut p).unwrap();
    let h = i.get_handshake_hash().to_vec();
    let it = i.into_transport_mode().unwrap();
    s.init_work += now() - t;
    assert_eq!(h, r.get_handshake_hash());
    let rt = r.into_transport_mode().unwrap();
    (s, it, rt, h)
}

pub fn median(v: &mut [f64]) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let n = v.len();
    if n == 0 {
        return 0.0;
    }
    if n % 2 == 1 {
        v[n / 2]
    } else {
        (v[n / 2 - 1] + v[n / 2]) / 2.0
    }
}

/// min / median / max of a sample, in ms, as `a/b/c`.
pub fn mmm(v: &mut [f64]) -> String {
    let m = median(v);
    format!(
        "{:.3}/{:.3}/{:.3}",
        v[0] / 1000.0,
        m / 1000.0,
        v[v.len() - 1] / 1000.0
    )
}

/// `n` handshakes of `name`: the medians per role, as one line.
pub fn bench_handshake(name: &str, n: usize, now: &dyn Fn() -> f64) -> String {
    let hub = keypair(name);
    let (mut ib, mut iw, mut rb, mut rw, mut it) = (vec![], vec![], vec![], vec![], vec![]);
    for _ in 0..n {
        let (s, _, _, _) = handshake(name, &hub, now);
        ib.push(s.init_build);
        iw.push(s.init_work);
        rb.push(s.resp_build);
        rw.push(s.resp_work);
        it.push(s.init_build + s.init_work);
    }
    format!(
        "{name}|n={n}|device_total_ms={}|device_work_ms={}|device_build_ms={}|hub_work_ms={}|hub_build_ms={}",
        mmm(&mut it),
        mmm(&mut iw),
        mmm(&mut ib),
        mmm(&mut rw),
        mmm(&mut rb)
    )
}

/// Encrypt and decrypt of `len` bytes over a transport pair, `n` times: µs medians.
pub fn bench_transport(name: &str, len: usize, n: usize, now: &dyn Fn() -> f64) -> String {
    let hub = keypair(name);
    let (_, mut a, mut b, _) = handshake(name, &hub, now);
    let msg = vec![0x5au8; len];
    let mut ct = vec![0u8; len + 16];
    let mut pt = vec![0u8; len];
    let (mut e, mut d) = (vec![], vec![]);
    for _ in 0..n {
        let t = now();
        let c = a.write_message(&msg, &mut ct).unwrap();
        e.push(now() - t);
        let t = now();
        let p = b.read_message(&ct[..c], &mut pt).unwrap();
        d.push(now() - t);
        assert_eq!(p, len);
    }
    format!(
        "{name}|bytes={len}|n={n}|encrypt_ms={}|decrypt_ms={}",
        mmm(&mut e),
        mmm(&mut d)
    )
}

/// Length-prefixed frames (u16 big-endian) for the spike's TCP link.
pub fn frame(payload: &[u8]) -> Vec<u8> {
    let mut v = Vec::with_capacity(payload.len() + 2);
    v.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    v.extend_from_slice(payload);
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_sides_agree() {
        let clock = std::time::Instant::now();
        let now = || clock.elapsed().as_secs_f64() * 1e6;
        for name in [NX_SHA256, NK_SHA256, NX_BLAKE2S, NK_BLAKE2S] {
            let hub = keypair(name);
            let (_, mut a, mut b, h) = handshake(name, &hub, &now);
            let mut ct = [0u8; 64];
            let mut pt = [0u8; 64];
            let n = a.write_message(b"hello", &mut ct).unwrap();
            let m = b.read_message(&ct[..n], &mut pt).unwrap();
            assert_eq!(&pt[..m], b"hello");
            assert!(code(&h, &[1; 16], &[2; 16]) < 1_000_000);
        }
        println!("{}", bench_handshake(NK_SHA256, 20, &now));
        println!("{}", bench_transport(NK_SHA256, 4096, 20, &now));
    }
}
