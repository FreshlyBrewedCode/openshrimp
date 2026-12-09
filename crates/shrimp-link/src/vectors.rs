//! The test vectors (feature `test-vectors`): one connect (`NK`) and one pairing (`NX` with the
//! code's PAKE) from fixed keys and fixed "randomness", every byte that crosses the link, as hex.
//! `tests/vectors.json` holds the expected values (and the README shows them);
//! `tests/vectors.rs` checks this crate against them natively, and the hub's tests check the
//! WebAssembly build against the same file. Nothing here is a real key.
//!
//! A fixed ephemeral key or scalar gives up every guarantee: these functions exist for the vectors
//! only, and no real connection may use them.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::handshake::{Accepted, DeviceHandshake, HubKeyPair};
use crate::pake::{DevicePake, HubPake, Secret};
use crate::rng::FixedRng;
use crate::{frame, sign, Kind, Mode, Result};

fn counting(from: u8) -> [u8; 32] {
    core::array::from_fn(|i| from.wrapping_add(i as u8))
}

fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

fn b64url(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut s = String::new();
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..=chunk.len() {
            s.push(A[(n >> (18 - 6 * i)) as usize & 63] as char);
        }
    }
    s
}

/// The fixed inputs.
pub const HUB_STATIC_PRIVATE: u8 = 0x00; // 00 01 … 1f
pub const DEVICE_EPHEMERAL: u8 = 0x20; // 20 21 … 3f
pub const HUB_EPHEMERAL: u8 = 0x40; // 40 41 … 5f
pub const HUB_ID: [u8; 16] = [
    0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf,
];
/// RFC 8032's test 1 seed, as in version 2's sign-in vector.
pub const DEVICE_SEED: [u8; 32] = [
    0x9d, 0x61, 0xb1, 0x9d, 0xef, 0xfd, 0x5a, 0x60, 0xba, 0x84, 0x4a, 0xf4, 0x92, 0xec, 0x2c, 0xc4,
    0x44, 0x49, 0xc5, 0x69, 0x7b, 0x32, 0x69, 0x19, 0x70, 0x3b, 0xac, 0x03, 0x1c, 0xae, 0x7f, 0x60,
];
pub const CODE: &[u8; 6] = b"481516";
/// The 64 bytes each side's SPAKE2 scalar is drawn from (reduced mod ℓ by the crate).
pub const HUB_SCALAR: u8 = 0x60; // 60 61 … 9f
pub const DEVICE_SCALAR: u8 = 0xa0; // a0 a1 … df

fn scalar_bytes(from: u8) -> [u8; 64] {
    core::array::from_fn(|i| from.wrapping_add(i as u8))
}

/// Every value of both vectors, in order, as (name, hex or text).
pub fn compute() -> Result<Vec<(&'static str, String)>> {
    let mut out: Vec<(&'static str, String)> = Vec::new();
    let hub = HubKeyPair::from_private(&counting(HUB_STATIC_PRIVATE))?;
    let d_e = counting(DEVICE_EPHEMERAL);
    let h_e = counting(HUB_EPHEMERAL);
    let hub_payload = format!(
        r#"{{"t":"hub","v":3,"hubId":"{}","name":"OpenShrimp hub"}}"#,
        b64url(&HUB_ID)
    );
    let device_public = sign::public_key(&DEVICE_SEED);
    out.push(("hub static private", hex(&hub.private)));
    out.push(("hub static public", hex(&hub.public)));
    out.push(("device ephemeral private", hex(&d_e)));
    out.push(("hub ephemeral private", hex(&h_e)));
    out.push(("hub id", hex(&HUB_ID)));
    out.push(("device seed", hex(&DEVICE_SEED)));
    out.push(("device public key", hex(&device_public)));
    out.push(("hub payload", hub_payload.clone()));

    // ---------- connect: NK ----------
    out.push(("nk prologue", hex(&frame::prologue(Mode::Connect))));
    let (dev, f1) =
        DeviceHandshake::start_for_test_vectors(Mode::Connect, Some(&hub.public), &d_e)?;
    out.push(("nk frame 1", hex(&f1)));
    let acc = Accepted::read_for_test_vectors(&hub.private, &f1, &h_e)?;
    let (f2, mut hub_side) = acc.respond(hub_payload.as_bytes())?;
    out.push(("nk frame 2", hex(&f2)));
    let (payload, mut dev_side) = dev.finish(&f2)?;
    debug_assert_eq!(payload, hub_payload.as_bytes());
    debug_assert_eq!(dev_side.hash, hub_side.hash);
    out.push(("nk h", hex(&dev_side.hash)));
    let p = sign::payload(Mode::Connect, &HUB_ID, &dev_side.hash, &device_public);
    let (_, sig) = sign::sign(&DEVICE_SEED, Mode::Connect, &HUB_ID, &dev_side.hash);
    out.push(("nk signed payload", hex(&p)));
    out.push(("nk signature", hex(&sig)));
    let hello = format!(
        r#"{{"t":"hello","v":3,"device":"vector","profile":"square-240","catalog":2,"touch":false,"audio":false,"buttons":3,"firmware":"vector","key":"{}","sig":"{}"}}"#,
        b64url(&device_public),
        b64url(&sig)
    );
    out.push(("nk hello", hello.clone()));
    let mut f3 = Vec::new();
    dev_side.link.seal(Kind::Text, hello.as_bytes(), &mut f3)?;
    out.push(("nk frame 3 (hello)", hex(&f3)));
    let mut body = Vec::new();
    hub_side.link.open(&f3, &mut body)?;
    debug_assert_eq!(body, hello.as_bytes());
    let mut f4 = Vec::new();
    hub_side
        .link
        .seal(Kind::Binary, &[0x01, 0x02, 0x03], &mut f4)?;
    out.push(("nk frame 4 (binary 010203)", hex(&f4)));

    // ---------- pair: NX, then the PAKE ----------
    out.push(("nx prologue", hex(&frame::prologue(Mode::Pair))));
    let (dev, f1) = DeviceHandshake::start_for_test_vectors(Mode::Pair, None, &d_e)?;
    out.push(("nx frame 1", hex(&f1)));
    let acc = Accepted::read_for_test_vectors(&hub.private, &f1, &h_e)?;
    let (f2, _hub_side) = acc.respond(hub_payload.as_bytes())?;
    out.push(("nx frame 2", hex(&f2)));
    let (_, dev_side) = dev.finish(&f2)?;
    debug_assert_eq!(dev_side.hub_key, hub.public);
    let h = dev_side.hash;
    out.push(("nx h", hex(&h)));

    out.push(("pake code", String::from_utf8_lossy(CODE).into()));
    let hub_rng = scalar_bytes(HUB_SCALAR);
    let dev_rng = scalar_bytes(DEVICE_SCALAR);
    let (hp, start) = HubPake::start_with_rng(Secret::Code(CODE), &h, FixedRng::new(&hub_rng))?;
    out.push(("pake-start m (hub, side A)", hex(&start)));
    let (dp, reply) =
        DevicePake::reply_with_rng(Secret::Code(CODE), &h, &start, FixedRng::new(&dev_rng))?;
    out.push(("pake-reply m (device, side B)", hex(&reply.message)));
    let key = crate::pake::vector_key(CODE, &h, &hub_rng, &reply.message)?;
    out.push(("pake K", hex(&key)));
    let (kh, kd) = crate::pake::vector_confirm_keys(&key, &h);
    out.push(("confirm Kh", hex(&kh)));
    out.push(("confirm Kd", hex(&kd)));
    out.push(("pake-reply mac (device)", hex(&reply.mac)));
    let hub_mac = hp.finish(&reply.message, &reply.mac)?;
    out.push(("pake-confirm mac (hub)", hex(&hub_mac)));
    dp.confirm(&hub_mac)?;
    let p = sign::payload(Mode::Pair, &HUB_ID, &h, &device_public);
    let (_, sig) = sign::sign(&DEVICE_SEED, Mode::Pair, &HUB_ID, &h);
    out.push(("pair signed payload", hex(&p)));
    out.push(("pair signature", hex(&sig)));
    Ok(out)
}

/// The vectors as one JSON object (name → value), in order: what `tests/vectors.json` holds.
pub fn json() -> Result<String> {
    let mut s = String::from("{\n");
    let all = compute()?;
    for (i, (k, v)) in all.iter().enumerate() {
        let v = v.replace('\\', "\\\\").replace('"', "\\\"");
        s.push_str(&format!("  \"{k}\": \"{v}\""));
        s.push_str(if i + 1 < all.len() { ",\n" } else { "\n" });
    }
    s.push_str("}\n");
    Ok(s)
}
