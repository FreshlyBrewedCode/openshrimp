//! Spike #110: the pairing exchange of ADR 0010 section 3, inside a Noise `NX` channel whose
//! handshake hash is `h`. Sans-IO: each step takes the peer's message and returns the next one.
//!
//! ```text
//! hub (side A)                                   device (side B)
//!   pake-start  ['s' ‖ X]                 ──▶
//!                                         ◀──    pake-reply  ['r' ‖ Y ‖ mac_d]
//!   pake-confirm ['c' ‖ mac_h]            ──▶    (or ['x'] and close: the device's mac was wrong)
//!                                         ◀──    pair ['p' ‖ key ‖ sig over h]   (only after mac_h checked)
//!   paired ['d' ‖ name]                   ──▶
//! ```
//!
//! - Password: ASCII `code:` ‖ six ASCII digits.
//! - Identities: `openshrimp/pair/hub` ‖ h (A), `openshrimp/pair/device` ‖ h (B).
//! - SPAKE2: RustCrypto `spake2` 0.4.0 on Ed25519 (X, Y are 33 bytes: a side byte and a point).
//!   CPace: `pake-cpace` 0.1.7 on Ristretto255 (48 + 32 bytes), identities as above and `h` as
//!   its associated data; its two 32-byte keys are `K`.
//! - Confirmation: Kh ‖ Kd = HKDF-SHA256(salt h, ikm K, info `openshrimp/pair-confirm`, 64);
//!   mac_d = HMAC-SHA256(Kd, `device` ‖ h), mac_h = HMAC-SHA256(Kh, `hub` ‖ h).

pub use ed25519_dalek::SigningKey;
use ed25519_dalek::{Signature, Signer, Verifier, VerifyingKey};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use sha2::Sha256;
use subtle::ConstantTimeEq;

pub const ID_HUB: &[u8] = b"openshrimp/pair/hub";
pub const ID_DEVICE: &[u8] = b"openshrimp/pair/device";
pub const CONFIRM_INFO: &[u8] = b"openshrimp/pair-confirm";
/// The `pair` message's signature: this separator ‖ h (the stand-in for step 1's payload).
pub const SIGN_SEP: &[u8] = b"openshrimp/device-pairing";

pub const START: u8 = b's';
pub const REPLY: u8 = b'r';
pub const CONFIRM: u8 = b'c';
pub const FAIL: u8 = b'x';
pub const PAIR: u8 = b'p';
pub const PAIRED: u8 = b'd';

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pake {
    #[cfg(feature = "spake2")]
    Spake2,
    #[cfg(feature = "cpace")]
    CPace,
}

impl Pake {
    pub fn name(self) -> &'static str {
        match self {
            #[cfg(feature = "spake2")]
            Pake::Spake2 => "spake2",
            #[cfg(feature = "cpace")]
            Pake::CPace => "cpace",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// A message of the wrong kind or length.
    Message,
    /// The PAKE refused the peer's element (not a point, wrong side, identity).
    Pake,
    /// The peer's confirmation did not match: the codes differ (or someone is in the middle).
    Mac,
    /// The hub said the device's confirmation was wrong.
    Refused,
    /// The `pair` signature did not verify.
    Signature,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter) -> core::fmt::Result {
        write!(f, "{self:?}")
    }
}

impl std::error::Error for Error {}

pub fn password(code: &str) -> Vec<u8> {
    [b"code:".as_slice(), code.as_bytes()].concat()
}

pub fn identity(base: &[u8], h: &[u8]) -> Vec<u8> {
    [base, h].concat()
}

/// Kh ‖ Kd from the PAKE's key and the handshake hash.
pub fn confirm_keys(k: &[u8], h: &[u8]) -> ([u8; 32], [u8; 32]) {
    let mut okm = [0u8; 64];
    Hkdf::<Sha256>::new(Some(h), k)
        .expand(CONFIRM_INFO, &mut okm)
        .expect("64 bytes");
    let (mut kh, mut kd) = ([0u8; 32], [0u8; 32]);
    kh.copy_from_slice(&okm[..32]);
    kd.copy_from_slice(&okm[32..]);
    (kh, kd)
}

pub fn mac(key: &[u8; 32], label: &[u8], h: &[u8]) -> [u8; 32] {
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("any key length");
    m.update(label);
    m.update(h);
    m.finalize().into_bytes().into()
}

fn mac_eq(a: &[u8], b: &[u8; 32]) -> bool {
    a.len() == 32 && bool::from(a.ct_eq(b))
}

/// A uniform six-digit code from a source of random u32s (rejection sampling: no bias).
pub fn draw_code(mut next_u32: impl FnMut() -> u32) -> u32 {
    const LIMIT: u32 = u32::MAX - (u32::MAX % 1_000_000) - 1; // 4,293,999,999: 4,294 whole cycles
    loop {
        let r = next_u32();
        if r <= LIMIT {
            return r % 1_000_000;
        }
    }
}

/// The length of each side's PAKE element on the wire.
pub fn start_len(p: Pake) -> usize {
    match p {
        #[cfg(feature = "spake2")]
        Pake::Spake2 => 33,
        #[cfg(feature = "cpace")]
        Pake::CPace => pake_cpace::STEP1_PACKET_BYTES,
    }
}
pub fn reply_len(p: Pake) -> usize {
    match p {
        #[cfg(feature = "spake2")]
        Pake::Spake2 => 33,
        #[cfg(feature = "cpace")]
        Pake::CPace => pake_cpace::STEP2_PACKET_BYTES,
    }
}

// ---- the hub's side (A) ----

enum HubState {
    #[cfg(feature = "spake2")]
    Spake2(spake2::Spake2<spake2::Ed25519Group>),
    #[cfg(feature = "cpace")]
    CPace(pake_cpace::Step1Out),
}

pub struct Hub {
    pake: Pake,
    st: HubState,
    h: Vec<u8>,
}

impl Hub {
    /// pake-start: the hub has the typed code.
    pub fn start(pake: Pake, code: &str, h: &[u8]) -> (Hub, Vec<u8>) {
        match pake {
            #[cfg(feature = "spake2")]
            Pake::Spake2 => {
                let (st, x) = spake2::Spake2::<spake2::Ed25519Group>::start_a(
                    &spake2::Password::new(password(code)),
                    &spake2::Identity::new(&identity(ID_HUB, h)),
                    &spake2::Identity::new(&identity(ID_DEVICE, h)),
                );
                Hub::with(pake, HubState::Spake2(st), h, &x)
            }
            #[cfg(feature = "cpace")]
            Pake::CPace => {
                let st = pake_cpace::CPace::step1(
                    core::str::from_utf8(&password(code)).unwrap(),
                    core::str::from_utf8(ID_HUB).unwrap(),
                    core::str::from_utf8(ID_DEVICE).unwrap(),
                    Some(h),
                )
                .expect("cpace step1");
                let x = st.packet().to_vec();
                Hub::with(pake, HubState::CPace(st), h, &x)
            }
        }
    }

    /// SPAKE2 with a fixed scalar source (test vectors only).
    #[cfg(feature = "spake2")]
    pub fn start_spake2_with(
        code: &str,
        h: &[u8],
        rng: impl rand_core::RngCore + rand_core::CryptoRng,
    ) -> (Hub, Vec<u8>) {
        let (st, x) = spake2::Spake2::<spake2::Ed25519Group>::start_a_with_rng(
            &spake2::Password::new(password(code)),
            &spake2::Identity::new(&identity(ID_HUB, h)),
            &spake2::Identity::new(&identity(ID_DEVICE, h)),
            rng,
        );
        Hub::with(Pake::Spake2, HubState::Spake2(st), h, &x)
    }

    fn with(pake: Pake, st: HubState, h: &[u8], x: &[u8]) -> (Hub, Vec<u8>) {
        let mut m = vec![START];
        m.extend_from_slice(x);
        (
            Hub {
                pake,
                st,
                h: h.to_vec(),
            },
            m,
        )
    }

    /// Takes pake-reply; on a matching mac returns pake-confirm, else `Err(Mac)` (the hub then
    /// sends [`FAIL`] and closes; the device never sees mac_h).
    pub fn finish(self, reply: &[u8]) -> Result<Vec<u8>, Error> {
        let n = reply_len(self.pake);
        if reply.len() != 1 + n + 32 || reply[0] != REPLY {
            return Err(Error::Message);
        }
        let (y, mac_d) = (&reply[1..1 + n], &reply[1 + n..]);
        let k: Vec<u8> = match self.st {
            #[cfg(feature = "spake2")]
            HubState::Spake2(st) => st.finish(y).map_err(|_| Error::Pake)?,
            #[cfg(feature = "cpace")]
            HubState::CPace(st) => {
                let k = st
                    .step3(y.try_into().map_err(|_| Error::Message)?)
                    .map_err(|_| Error::Pake)?;
                [k.k1, k.k2].concat()
            }
        };
        let (kh, kd) = confirm_keys(&k, &self.h);
        if !mac_eq(mac_d, &mac(&kd, b"device", &self.h)) {
            return Err(Error::Mac);
        }
        let mut m = vec![CONFIRM];
        m.extend_from_slice(&mac(&kh, b"hub", &self.h));
        Ok(m)
    }
}

// ---- the device's side (B) ----

/// The device after its reply: waits for the hub's confirmation.
pub struct Device {
    kh: [u8; 32],
    h: Vec<u8>,
}

/// Takes pake-start; returns pake-reply (Y and the device's mac). All of the device's PAKE work.
pub fn device_reply(
    pake: Pake,
    code: &str,
    h: &[u8],
    start: &[u8],
) -> Result<(Device, Vec<u8>), Error> {
    device_reply_inner(pake, code, h, start, None::<NoRng>)
}

/// SPAKE2 with a fixed scalar source (test vectors only).
#[cfg(feature = "spake2")]
pub fn device_reply_spake2_with(
    code: &str,
    h: &[u8],
    start: &[u8],
    rng: impl rand_core::RngCore + rand_core::CryptoRng,
) -> Result<(Device, Vec<u8>), Error> {
    device_reply_inner(Pake::Spake2, code, h, start, Some(rng))
}

#[allow(unused_variables, unused_mut)]
fn device_reply_inner<R: rand_core::RngCore + rand_core::CryptoRng>(
    pake: Pake,
    code: &str,
    h: &[u8],
    start: &[u8],
    rng: Option<R>,
) -> Result<(Device, Vec<u8>), Error> {
    if start.len() != 1 + start_len(pake) || start[0] != START {
        return Err(Error::Message);
    }
    let x = &start[1..];
    let (y, k): (Vec<u8>, Vec<u8>) = match pake {
        #[cfg(feature = "spake2")]
        Pake::Spake2 => {
            let pw = spake2::Password::new(password(code));
            let (ia, ib) = (
                spake2::Identity::new(&identity(ID_HUB, h)),
                spake2::Identity::new(&identity(ID_DEVICE, h)),
            );
            let (st, y) = match rng {
                Some(r) => {
                    spake2::Spake2::<spake2::Ed25519Group>::start_b_with_rng(&pw, &ia, &ib, r)
                }
                None => spake2::Spake2::<spake2::Ed25519Group>::start_b(&pw, &ia, &ib),
            };
            let k = st.finish(x).map_err(|_| Error::Pake)?;
            (y, k)
        }
        #[cfg(feature = "cpace")]
        Pake::CPace => {
            let out = pake_cpace::CPace::step2(
                x.try_into().map_err(|_| Error::Message)?,
                core::str::from_utf8(&password(code)).unwrap(),
                core::str::from_utf8(ID_HUB).unwrap(),
                core::str::from_utf8(ID_DEVICE).unwrap(),
                Some(h),
            )
            .map_err(|_| Error::Pake)?;
            let k = out.shared_keys();
            (out.packet().to_vec(), [k.k1, k.k2].concat())
        }
    };
    let (kh, kd) = confirm_keys(&k, h);
    let mut m = vec![REPLY];
    m.extend_from_slice(&y);
    m.extend_from_slice(&mac(&kd, b"device", h));
    Ok((Device { kh, h: h.to_vec() }, m))
}

impl Device {
    /// Takes pake-confirm (or the hub's [`FAIL`]). Only after `Ok` may the device send `pair`.
    pub fn check(&self, confirm: &[u8]) -> Result<(), Error> {
        match confirm.first() {
            Some(&FAIL) => Err(Error::Refused),
            Some(&CONFIRM) if confirm.len() == 33 => {
                if mac_eq(&confirm[1..], &mac(&self.kh, b"hub", &self.h)) {
                    Ok(())
                } else {
                    Err(Error::Mac)
                }
            }
            _ => Err(Error::Message),
        }
    }
}

/// The device's `pair` message: its Ed25519 key and a signature over SIGN_SEP ‖ h.
pub fn pair_message(key: &SigningKey, h: &[u8]) -> Vec<u8> {
    let sig = key.sign(&[SIGN_SEP, h].concat());
    let mut m = vec![PAIR];
    m.extend_from_slice(key.verifying_key().as_bytes());
    m.extend_from_slice(&sig.to_bytes());
    m
}

/// The hub checks `pair`; returns the device's key.
pub fn verify_pair(m: &[u8], h: &[u8]) -> Result<[u8; 32], Error> {
    if m.len() != 1 + 32 + 64 || m[0] != PAIR {
        return Err(Error::Message);
    }
    let key: [u8; 32] = m[1..33].try_into().unwrap();
    let vk = VerifyingKey::from_bytes(&key).map_err(|_| Error::Signature)?;
    let sig = Signature::from_bytes(m[33..].try_into().unwrap());
    vk.verify(&[SIGN_SEP, h].concat(), &sig)
        .map_err(|_| Error::Signature)?;
    Ok(key)
}

/// An RNG that is never used (the `None` arm's type).
struct NoRng;
impl rand_core::RngCore for NoRng {
    fn next_u32(&mut self) -> u32 {
        unreachable!()
    }
    fn next_u64(&mut self) -> u64 {
        unreachable!()
    }
    fn fill_bytes(&mut self, _: &mut [u8]) {
        unreachable!()
    }
    fn try_fill_bytes(&mut self, _: &mut [u8]) -> Result<(), rand_core::Error> {
        unreachable!()
    }
}
impl rand_core::CryptoRng for NoRng {}

/// Fixed bytes as an RNG, for test vectors only (repeats `seed`).
pub struct Fixed(pub [u8; 64]);
impl rand_core::RngCore for Fixed {
    fn next_u32(&mut self) -> u32 {
        u32::from_le_bytes(self.0[..4].try_into().unwrap())
    }
    fn next_u64(&mut self) -> u64 {
        u64::from_le_bytes(self.0[..8].try_into().unwrap())
    }
    fn fill_bytes(&mut self, out: &mut [u8]) {
        for (i, b) in out.iter_mut().enumerate() {
            *b = self.0[i % 64];
        }
    }
    fn try_fill_bytes(&mut self, out: &mut [u8]) -> Result<(), rand_core::Error> {
        self.fill_bytes(out);
        Ok(())
    }
}
impl rand_core::CryptoRng for Fixed {}

// ---- an in-memory exchange and its benchmark ----

/// Times in µs of one in-memory exchange, by side; `ok` = both macs matched.
#[derive(Clone, Copy, Default, Debug)]
pub struct Times {
    pub hub_start: f64,
    pub device_reply: f64,
    pub hub_finish: f64,
    pub device_check: f64,
    pub ok: bool,
}

/// One exchange with `hub_code` typed on the hub and `device_code` shown on the device.
pub fn exchange(
    pake: Pake,
    h: &[u8],
    hub_code: &str,
    device_code: &str,
    now: &dyn Fn() -> f64,
) -> Result<Times, Error> {
    let mut t = Times::default();
    let s = now();
    let (hub, start) = Hub::start(pake, hub_code, h);
    t.hub_start = now() - s;
    let s = now();
    let (dev, reply) = device_reply(pake, device_code, h, &start)?;
    t.device_reply = now() - s;
    let s = now();
    let confirm = match hub.finish(&reply) {
        Ok(c) => c,
        Err(Error::Mac) => vec![FAIL],
        Err(e) => return Err(e),
    };
    t.hub_finish = now() - s;
    let s = now();
    let r = dev.check(&confirm);
    t.device_check = now() - s;
    t.ok = r.is_ok();
    Ok(t)
}

/// `n` exchanges: medians per side, as one line.
pub fn bench(pake: Pake, n: usize, now: &dyn Fn() -> f64) -> String {
    let h = [0x5au8; 32];
    let (mut dev, mut hub) = (vec![], vec![]);
    for _ in 0..n {
        let t = exchange(pake, &h, "481516", "481516", now).expect("exchange");
        assert!(t.ok);
        dev.push(t.device_reply + t.device_check);
        hub.push(t.hub_start + t.hub_finish);
    }
    format!(
        "{}|n={n}|device_ms={}|hub_ms={}",
        pake.name(),
        crate::mmm(&mut dev),
        crate::mmm(&mut hub)
    )
}

// ---- the device's whole session over a byte stream (the board and the host stand-in) ----

/// What one pairing session did on the device, with its own times in µs.
#[derive(Debug, Default, Clone)]
pub struct Report {
    pub pake: &'static str,
    pub result: String,
    pub identity_sent: bool,
    pub wall: f64,
    pub noise: f64,
    pub pake_reply: f64,
    pub pake_check: f64,
    pub sign: f64,
    pub hub_key: Vec<u8>,
    pub name: String,
}

fn read_frame(s: &mut impl std::io::Read) -> std::io::Result<Vec<u8>> {
    let mut len = [0u8; 2];
    s.read_exact(&mut len)?;
    let mut v = vec![0u8; u16::from_be_bytes(len) as usize];
    s.read_exact(&mut v)?;
    Ok(v)
}

fn seal(tr: &mut snow::TransportState, p: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; p.len() + 16];
    let n = tr.write_message(p, &mut out).expect("seal");
    out.truncate(n);
    crate::frame(&out)
}

fn open(tr: &mut snow::TransportState, m: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut out = vec![0u8; m.len()];
    let n = tr
        .read_message(m, &mut out)
        .map_err(|e| std::io::Error::other(e.to_string()))?;
    out.truncate(n);
    Ok(out)
}

/// The device's side of ADR 0010's pairing over `s` (u16-framed): NX as initiator, then the
/// PAKE with `code` (the code it shows), the hub's mac, and only then `pair`. A wrong code ends
/// with `result = "Refused"` (or "Mac") and `identity_sent = false`.
pub fn device_session(
    s: &mut (impl std::io::Read + std::io::Write),
    pake: Pake,
    code: &str,
    key: &SigningKey,
    now: &dyn Fn() -> f64,
) -> std::io::Result<Report> {
    let mut r = Report {
        pake: pake.name(),
        ..Default::default()
    };
    let t0 = now();
    let mut buf = [0u8; 256];
    let t = now();
    let mut hs = crate::initiator(crate::NX_SHA256, None);
    let n = hs.write_message(&[], &mut buf).expect("nx 1");
    r.noise += now() - t;
    s.write_all(&crate::frame(&buf[..n]))?;
    let m2 = read_frame(s)?;
    let t = now();
    hs.read_message(&m2, &mut buf)
        .map_err(|e| std::io::Error::other(e.to_string()))?;
    let h = hs.get_handshake_hash().to_vec();
    r.hub_key = hs
        .get_remote_static()
        .map(|k| k.to_vec())
        .unwrap_or_default();
    let mut tr = hs.into_transport_mode().expect("transport");
    r.noise += now() - t;

    let start = read_frame(s)?;
    let start = open(&mut tr, &start)?;
    let t = now();
    let (dev, reply) = match device_reply(pake, code, &h, &start) {
        Ok(x) => x,
        Err(e) => {
            r.result = e.to_string();
            r.wall = now() - t0;
            return Ok(r);
        }
    };
    r.pake_reply = now() - t;
    s.write_all(&seal(&mut tr, &reply))?;
    let confirm = read_frame(s)?;
    let confirm = open(&mut tr, &confirm)?;
    let t = now();
    let checked = dev.check(&confirm);
    r.pake_check = now() - t;
    if let Err(e) = checked {
        r.result = e.to_string();
        r.wall = now() - t0;
        return Ok(r);
    }
    let t = now();
    let pm = pair_message(key, &h);
    r.sign = now() - t;
    s.write_all(&seal(&mut tr, &pm))?;
    r.identity_sent = true;
    let paired = read_frame(s)?;
    let paired = open(&mut tr, &paired)?;
    if paired.first() == Some(&PAIRED) {
        r.name = String::from_utf8_lossy(&paired[1..]).into_owned();
        r.result = "Paired".into();
    } else {
        r.result = "NotPaired".into();
    }
    r.wall = now() - t0;
    Ok(r)
}

impl Report {
    /// One `|`-separated line (times in ms).
    pub fn line(&self) -> String {
        let fp: String = self
            .hub_key
            .iter()
            .take(4)
            .map(|b| format!("{b:02x}"))
            .collect();
        format!(
            "{}|result={}|identity_sent={}|wall_ms={:.2}|noise_ms={:.2}|pake_ms={:.2}|pake_reply_ms={:.2}|pake_check_ms={:.3}|sign_ms={:.2}|hub_key={fp}|name={}",
            self.pake,
            self.result,
            self.identity_sent,
            self.wall / 1000.0,
            self.noise / 1000.0,
            (self.pake_reply + self.pake_check) / 1000.0,
            self.pake_reply / 1000.0,
            self.pake_check / 1000.0,
            self.sign / 1000.0,
            self.name
        )
    }
}

pub fn pake_from_mode(m: u8) -> Option<Pake> {
    match m {
        #[cfg(feature = "spake2")]
        b'S' => Some(Pake::Spake2),
        #[cfg(feature = "cpace")]
        b'K' => Some(Pake::CPace),
        _ => None,
    }
}
