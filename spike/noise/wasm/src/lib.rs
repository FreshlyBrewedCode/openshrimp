//! Spike #83: `snow` for JavaScript (Bun and the browser), via wasm-bindgen.

use link::snow::{HandshakeState, TransportState};
use noise_spike_link as link;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = performance, js_name = now)]
    fn perf_now() -> f64;
}

fn now_us() -> f64 {
    perf_now() * 1000.0
}

fn err(e: impl core::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

/// A peer: a handshake, then a transport (switches by itself once the handshake is done).
#[wasm_bindgen]
pub struct Peer {
    hs: Option<HandshakeState>,
    tr: Option<TransportState>,
    hash: Vec<u8>,
    remote: Vec<u8>,
}

#[wasm_bindgen]
impl Peer {
    /// The hub's side: `name` is the Noise protocol name, `private` the hub's static key.
    pub fn responder(name: &str, private: &[u8]) -> Peer {
        Peer::new(link::responder(name, private))
    }

    /// The device's side; `hub_public` for NK, empty for NX.
    pub fn initiator(name: &str, hub_public: &[u8]) -> Peer {
        Peer::new(link::initiator(
            name,
            (!hub_public.is_empty()).then_some(hub_public),
        ))
    }

    fn new(hs: HandshakeState) -> Peer {
        Peer {
            hs: Some(hs),
            tr: None,
            hash: vec![],
            remote: vec![],
        }
    }

    fn settle(&mut self) -> Result<(), JsError> {
        if self.hs.as_ref().is_some_and(|h| h.is_handshake_finished()) {
            let hs = self.hs.take().unwrap();
            self.hash = hs.get_handshake_hash().to_vec();
            self.remote = hs
                .get_remote_static()
                .map(|k| k.to_vec())
                .unwrap_or_default();
            self.tr = Some(hs.into_transport_mode().map_err(err)?);
        }
        Ok(())
    }

    pub fn write(&mut self, payload: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut out = vec![0u8; payload.len() + 128];
        let n = match (&mut self.hs, &mut self.tr) {
            (Some(h), _) => h.write_message(payload, &mut out).map_err(err)?,
            (None, Some(t)) => t.write_message(payload, &mut out).map_err(err)?,
            _ => unreachable!(),
        };
        out.truncate(n);
        self.settle()?;
        Ok(out)
    }

    pub fn read(&mut self, message: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut out = vec![0u8; message.len()];
        let n = match (&mut self.hs, &mut self.tr) {
            (Some(h), _) => h.read_message(message, &mut out).map_err(err)?,
            (None, Some(t)) => t.read_message(message, &mut out).map_err(err)?,
            _ => unreachable!(),
        };
        out.truncate(n);
        self.settle()?;
        Ok(out)
    }

    pub fn finished(&self) -> bool {
        self.tr.is_some()
    }

    pub fn hash(&self) -> Vec<u8> {
        self.hash.clone()
    }

    pub fn remote_static(&self) -> Vec<u8> {
        self.remote.clone()
    }
}

/// A static key pair: 32 bytes private ‖ 32 bytes public.
#[wasm_bindgen]
pub fn keypair(name: &str) -> Vec<u8> {
    let k = link::keypair(name);
    [k.private, k.public].concat()
}

#[wasm_bindgen]
pub fn code(h: &[u8], nd: &[u8], nh: &[u8]) -> u32 {
    link::code(h, nd, nh)
}

#[wasm_bindgen]
pub fn commit(h: &[u8], nh: &[u8]) -> Vec<u8> {
    link::commit(h, nh).to_vec()
}

/// The same benchmark as the board's `noise-bench`, as lines.
#[wasm_bindgen]
pub fn bench(n: usize) -> String {
    let now = now_us;
    let mut out = vec![];
    for name in [
        link::NX_SHA256,
        link::NK_SHA256,
        link::NX_BLAKE2S,
        link::NK_BLAKE2S,
    ] {
        out.push(link::bench_handshake(name, n, &now));
    }
    for len in [200, 4096] {
        out.push(link::bench_transport(link::NK_SHA256, len, n * 5, &now));
    }
    out.join("\n")
}

// ---- spike #110: the pairing exchange (ADR 0010 section 3) ----

use link::pair;

fn pake(name: &str) -> Result<pair::Pake, JsError> {
    match name {
        "spake2" => Ok(pair::Pake::Spake2),
        "cpace" => Ok(pair::Pake::CPace),
        _ => Err(JsError::new("pake: spake2 or cpace")),
    }
}

/// The hub's side (A): `start()` gives pake-start, `finish(reply)` pake-confirm (or throws `Mac`).
#[wasm_bindgen]
pub struct HubPair {
    st: Option<pair::Hub>,
    start: Vec<u8>,
}

#[wasm_bindgen]
impl HubPair {
    #[wasm_bindgen(constructor)]
    pub fn new(pake_name: &str, code: &str, h: &[u8]) -> Result<HubPair, JsError> {
        let (st, start) = pair::Hub::start(pake(pake_name)?, code, h);
        Ok(HubPair {
            st: Some(st),
            start,
        })
    }
    pub fn start(&self) -> Vec<u8> {
        self.start.clone()
    }
    pub fn finish(&mut self, reply: &[u8]) -> Result<Vec<u8>, JsError> {
        self.st
            .take()
            .ok_or_else(|| JsError::new("used"))?
            .finish(reply)
            .map_err(err)
    }
}

/// The device's side (B): the reply to pake-start, then `check(confirm)`.
#[wasm_bindgen]
pub struct DevicePair {
    st: pair::Device,
    reply: Vec<u8>,
}

#[wasm_bindgen]
impl DevicePair {
    #[wasm_bindgen(constructor)]
    pub fn new(pake_name: &str, code: &str, h: &[u8], start: &[u8]) -> Result<DevicePair, JsError> {
        let (st, reply) = pair::device_reply(pake(pake_name)?, code, h, start).map_err(err)?;
        Ok(DevicePair { st, reply })
    }
    pub fn reply(&self) -> Vec<u8> {
        self.reply.clone()
    }
    pub fn check(&self, confirm: &[u8]) -> Result<(), JsError> {
        self.st.check(confirm).map_err(err)
    }
}

/// The hub checks the device's `pair` message; returns the device's Ed25519 key.
#[wasm_bindgen]
pub fn verify_pair(m: &[u8], h: &[u8]) -> Result<Vec<u8>, JsError> {
    pair::verify_pair(m, h).map(|k| k.to_vec()).map_err(err)
}

/// A device's `pair` message from a 32-byte seed (the in-process test).
#[wasm_bindgen]
pub fn pair_message(seed: &[u8], h: &[u8]) -> Vec<u8> {
    let key = link::pair::SigningKey::from_bytes(seed.try_into().expect("32 bytes"));
    pair::pair_message(&key, h)
}

/// The same benchmark as the board's `pake-bench`, as lines.
#[wasm_bindgen]
pub fn pake_bench(n: usize) -> String {
    let now = now_us;
    [pair::Pake::Spake2, pair::Pake::CPace]
        .map(|p| pair::bench(p, n, &now))
        .join("\n")
}
