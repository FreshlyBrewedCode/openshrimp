//! The pairing address (ADR 0010, section 4 "The QR code"; fixed in #147): what the shrimp's QR
//! code carries next to the six digits, for the phone app's flow (ADR 0014) to scan.
//!
//! ```text
//! openshrimp:pair?v=1&k=<device public key>&s=<QR secret>
//! ```
//!
//! - `v`: the address's version, `1`.
//! - `k`: the device's Ed25519 public key (32 bytes, its identity: the key `pair` names and the
//!   hub stores), unpadded base64url, 43 characters.
//! - `s`: the QR secret, 16 bytes from the system's randomness, new for every pairing session
//!   like the code, unpadded base64url, 22 characters. It is the PAKE's password of the QR path
//!   (`qr:` and the 16 bytes, [`crate::pake::Secret::Qr`]).
//!
//! Exactly this order and nothing else: 90 ASCII characters, which a QR code of version 6 at
//! level M carries in byte mode (106 bytes). The same bytes on the board, in the simulator (this
//! crate as WebAssembly) and, later, the phone; [`parse`] is the reader's side.

use alloc::string::String;

use crate::rng::SystemRng;
use rand_core::RngCore;

/// The device's public key (Ed25519).
pub const KEY_LEN: usize = 32;
/// The QR secret.
pub const SECRET_LEN: usize = 16;
/// The address's length: `openshrimp:pair?v=1&k=` (22) + 43 + `&s=` (3) + 22.
pub const LEN: usize = 90;

const PREFIX: &str = "openshrimp:pair?v=1&k=";
const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn b64url(out: &mut String, bytes: &[u8]) {
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | (*b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
}

fn unb64url<const N: usize>(s: &str) -> Option<[u8; N]> {
    if s.len() != (N * 4).div_ceil(3) {
        return None;
    }
    let mut out = [0u8; N];
    let mut acc = 0u32;
    let mut bits = 0;
    let mut i = 0;
    for c in s.bytes() {
        let v = B64.iter().position(|&a| a == c)? as u32;
        acc = acc << 6 | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            if i == N {
                return None;
            }
            out[i] = (acc >> bits) as u8;
            i += 1;
        }
    }
    // Unused low bits must be zero (one spelling per value).
    (i == N && acc & ((1 << bits) - 1) == 0).then_some(out)
}

/// The address for a device key and a QR secret.
pub fn address(key: &[u8; KEY_LEN], secret: &[u8; SECRET_LEN]) -> String {
    let mut s = String::with_capacity(LEN);
    s.push_str(PREFIX);
    b64url(&mut s, key);
    s.push_str("&s=");
    b64url(&mut s, secret);
    s
}

/// The key and the secret of an address, if it is one of version 1 spelled exactly as
/// [`address`] spells it.
pub fn parse(a: &str) -> Option<([u8; KEY_LEN], [u8; SECRET_LEN])> {
    let rest = a.strip_prefix(PREFIX)?;
    let (k, s) = rest.split_once("&s=")?;
    Some((unb64url(k)?, unb64url(s)?))
}

/// A QR secret from `rng`.
pub fn draw_secret(mut rng: impl RngCore) -> [u8; SECRET_LEN] {
    let mut s = [0u8; SECRET_LEN];
    rng.fill_bytes(&mut s);
    s
}

/// A QR secret from the system's randomness.
pub fn draw_secret_system() -> [u8; SECRET_LEN] {
    draw_secret(SystemRng)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The vector (also in `packages/protocol/README.md`, "The pairing address", and checked
    /// against the WebAssembly build in `packages/link`): the vectors' device key, a counting
    /// secret.
    pub const KEY_HEX: &str = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
    pub const ADDRESS: &str = "openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw";

    fn key() -> [u8; 32] {
        let mut k = [0u8; 32];
        for (i, b) in k.iter_mut().enumerate() {
            *b = u8::from_str_radix(&KEY_HEX[2 * i..2 * i + 2], 16).unwrap();
        }
        k
    }

    fn counting() -> [u8; 16] {
        core::array::from_fn(|i| i as u8)
    }

    #[test]
    fn the_vector() {
        let a = address(&key(), &counting());
        assert_eq!(a, ADDRESS);
        assert_eq!(a.len(), LEN);
        assert_eq!(parse(&a), Some((key(), counting())));
    }

    #[test]
    fn every_key_and_secret_round_trips_at_the_same_length() {
        for seed in 0..64u8 {
            let k: [u8; 32] =
                core::array::from_fn(|i| (i as u8).wrapping_mul(37).wrapping_add(seed));
            let s: [u8; 16] = core::array::from_fn(|i| (i as u8).wrapping_mul(53) ^ seed);
            let a = address(&k, &s);
            assert_eq!(a.len(), LEN);
            assert!(a.is_ascii());
            assert_eq!(parse(&a), Some((k, s)));
        }
    }

    #[test]
    fn other_spellings_are_refused() {
        let a = address(&key(), &counting());
        for bad in [
            a.replace("v=1", "v=2"),
            a.replace("&s=", "&x="),
            a.replace("openshrimp:", "OPENSHRIMP:"),
            alloc::format!("{a}&z=1"),
            alloc::format!("{a}A"),
            a[..a.len() - 1].into(),
            // The last character's unused bits set: another spelling of the same bytes.
            alloc::format!("{}x", &a[..a.len() - 1]),
        ] {
            assert_eq!(parse(&bad), None, "{bad}");
        }
    }

    #[test]
    fn a_secret_is_drawn_fresh() {
        let a = draw_secret(crate::rng::FixedRng::new(&[1; 16]));
        let b = draw_secret(crate::rng::FixedRng::new(&[2; 16]));
        assert_ne!(a, b);
    }
}
