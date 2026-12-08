//! The device's side of the sign-in (`packages/protocol/README.md`, "Sign-in"; ADR 0009): an
//! Ed25519 key from a 32-byte seed, the 110-byte payload a `hello` signs, unpadded base64url and
//! the key's fingerprint for people. No I/O and no randomness: the firmware brings the seed (from
//! the hardware RNG) and keeps it. `no_std`, pure Rust (`ed25519-dalek`).

use alloc::string::String;
use alloc::vec::Vec;

use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};

/// The domain separator at the start of every signed payload.
pub const DOMAIN: &[u8; 25] = b"openshrimp/device-sign-in";
/// Bytes of the signed payload: separator, a zero byte, version, hub id, nonce, public key.
pub const PAYLOAD_LEN: usize = 25 + 1 + 4 + 16 + 32 + 32;
pub const HUB_ID_LEN: usize = 16;
pub const NONCE_LEN: usize = 32;
pub const KEY_LEN: usize = 32;
pub const SIG_LEN: usize = 64;

pub type HubId = [u8; HUB_ID_LEN];

/// The 110 bytes a `hello` signs for this challenge.
pub fn payload(
    v: u32,
    hub_id: &[u8; HUB_ID_LEN],
    nonce: &[u8; NONCE_LEN],
    key: &[u8; KEY_LEN],
) -> [u8; PAYLOAD_LEN] {
    let mut p = [0u8; PAYLOAD_LEN];
    p[..25].copy_from_slice(DOMAIN);
    // p[25] stays 0x00
    p[26..30].copy_from_slice(&v.to_be_bytes());
    p[30..46].copy_from_slice(hub_id);
    p[46..78].copy_from_slice(nonce);
    p[78..110].copy_from_slice(key);
    p
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Unpadded base64url (RFC 4648 §5).
pub fn to_base64url(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..=chunk.len() {
            s.push(ALPHABET[(n >> (18 - 6 * i)) as usize & 63] as char);
        }
    }
    s
}

/// Unpadded base64url to bytes; None unless canonical (no padding, no `+`/`/`, no stray bits in
/// the last character): the same strings the hub accepts.
pub fn from_base64url(s: &str) -> Option<Vec<u8>> {
    let digits: Vec<u8> = s
        .bytes()
        .map(|c| ALPHABET.iter().position(|&a| a == c).map(|i| i as u8))
        .collect::<Option<_>>()?;
    if digits.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity(digits.len() * 3 / 4);
    for chunk in digits.chunks(4) {
        let mut n = 0u32;
        for (i, d) in chunk.iter().enumerate() {
            n |= u32::from(*d) << (18 - 6 * i);
        }
        let bytes = chunk.len() - 1;
        // Bits past the last whole byte must be zero (canonical).
        if n & ((1u32 << (24 - 8 * bytes)) - 1) != 0 {
            return None;
        }
        for i in 0..bytes {
            out.push((n >> (16 - 8 * i)) as u8);
        }
    }
    Some(out)
}

/// Decodes base64url into exactly `N` bytes.
pub fn decode_exact<const N: usize>(s: &str) -> Option<[u8; N]> {
    from_base64url(s)?.try_into().ok()
}

/// The fingerprint people compare (never used for the check): SHA-256 of the public key, the
/// first 6 bytes in lower-case hex, in three groups of four: `21fe-31df-a154`.
pub fn fingerprint(key: &[u8; KEY_LEN]) -> String {
    let digest = Sha256::digest(key);
    let mut s = String::with_capacity(14);
    for (i, b) in digest[..6].iter().enumerate() {
        if i > 0 && i % 2 == 0 {
            s.push('-');
        }
        for nibble in [b >> 4, b & 15] {
            s.push(char::from_digit(u32::from(nibble), 16).unwrap_or('0'));
        }
    }
    s
}

/// Why a seed is not used as a device key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Weak {
    /// All bytes the same (all zeros from an RNG that never ran, or an erased flash's 0xff).
    Constant,
    /// The public key is a small-order point: anyone can forge signatures for it (the hub
    /// refuses such keys).
    SmallOrder,
    /// A test signature did not verify.
    SelfTest,
}

/// The device's key pair, from its 32-byte seed. The seed never leaves this value except
/// through [`Identity::seed`] (for storage); nothing here formats it.
pub struct Identity {
    key: SigningKey,
}

impl Identity {
    /// The key pair for a seed, checked: a constant seed, a small-order public key or a failed
    /// test signature is refused (the firmware then draws a new seed).
    pub fn from_seed(seed: &[u8; 32]) -> Result<Identity, Weak> {
        if seed.iter().all(|&b| b == seed[0]) {
            return Err(Weak::Constant);
        }
        let key = SigningKey::from_bytes(seed);
        let public = key.verifying_key();
        if public.is_weak() {
            return Err(Weak::SmallOrder);
        }
        let probe = b"openshrimp/self-test";
        let sig = key.sign(probe);
        if public.verify_strict(probe, &sig).is_err() {
            return Err(Weak::SelfTest);
        }
        Ok(Identity { key })
    }

    /// The seed, for storage.
    pub fn seed(&self) -> &[u8; 32] {
        self.key.as_bytes()
    }

    /// The public key: the device's identity.
    pub fn public(&self) -> [u8; KEY_LEN] {
        self.key.verifying_key().to_bytes()
    }

    /// The public key as `hello.key` and `device add` take it (43 characters).
    pub fn public_base64url(&self) -> String {
        to_base64url(&self.public())
    }

    pub fn fingerprint(&self) -> String {
        fingerprint(&self.public())
    }

    /// The signature of this challenge's payload: `hello.sig` before encoding.
    pub fn sign(&self, v: u32, hub_id: &HubId, nonce: &[u8; NONCE_LEN]) -> [u8; SIG_LEN] {
        self.key
            .sign(&payload(v, hub_id, nonce, &self.public()))
            .to_bytes()
    }
}

/// A `challenge` decoded: the hub id and the nonce; None if either is not canonical base64url
/// of the right length.
pub fn decode_challenge(hub_id: &str, nonce: &str) -> Option<(HubId, [u8; NONCE_LEN])> {
    Some((decode_exact(hub_id)?, decode_exact(nonce)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(s: &str) -> Vec<u8> {
        let s: String = s.split_whitespace().collect();
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    /// The README's test vector, byte for byte (RFC 8032 test 1 seed, counting hub id and nonce).
    #[test]
    fn readme_test_vector() {
        let seed: [u8; 32] =
            hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
                .try_into()
                .unwrap();
        let id = Identity::from_seed(&seed).unwrap();
        assert_eq!(
            id.public().to_vec(),
            hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        );
        assert_eq!(
            id.public_base64url(),
            "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"
        );
        let (hub_id, nonce) = decode_challenge(
            "oKGio6SlpqeoqaqrrK2urw",
            "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        )
        .unwrap();
        assert_eq!(hub_id.to_vec(), hex("a0a1a2a3a4a5a6a7a8a9aaabacadaeaf"));
        assert_eq!(
            nonce.to_vec(),
            hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f")
        );
        let p = payload(2, &hub_id, &nonce, &id.public());
        assert_eq!(
            p.to_vec(),
            hex("6f70656e736872696d702f6465766963652d7369676e2d696e00
                 00000002
                 a0a1a2a3a4a5a6a7a8a9aaabacadaeaf
                 000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f
                 d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        );
        let sig = id.sign(2, &hub_id, &nonce);
        assert_eq!(
            sig.to_vec(),
            hex(
                "086be9a3cd5db12e24098d9ee3605eb96ec51753d791e67472c7bb08236f5e7e
                 8f28780fbd9e073d583a9015b921d8af5422601b28863a4e29b83a5ecd6d4a0d"
            )
        );
        assert_eq!(
            to_base64url(&sig),
            "CGvpo81dsS4kCY2e42BeuW7FF1PXkeZ0cse7CCNvXn6PKHgPvZ4HPVg6kBW5IdivVCJgGyiGOk4puDpezW1KDQ"
        );
        assert_eq!(id.fingerprint(), "21fe-31df-a154");
    }

    #[test]
    fn base64url_is_canonical() {
        for n in 0..40u8 {
            let bytes: Vec<u8> = (0..n).map(|i| i.wrapping_mul(37).wrapping_add(n)).collect();
            let s = to_base64url(&bytes);
            assert!(!s.contains('='));
            assert_eq!(from_base64url(&s).unwrap(), bytes, "round trip {n}");
        }
        assert_eq!(from_base64url("AA"), Some(alloc::vec![0]));
        assert_eq!(from_base64url("AB"), None, "stray bits");
        assert_eq!(from_base64url("AAE"), Some(alloc::vec![0, 1]));
        assert_eq!(from_base64url("AAF"), None, "stray bits");
        assert_eq!(from_base64url("AA=="), None, "padding");
        assert_eq!(from_base64url("A+B/"), None, "not url-safe");
        assert_eq!(from_base64url("A"), None, "one char");
        assert_eq!(
            decode_exact::<16>("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
            None
        );
    }

    #[test]
    fn refuses_degenerate_seeds() {
        assert_eq!(Identity::from_seed(&[0; 32]).err(), Some(Weak::Constant));
        assert_eq!(Identity::from_seed(&[0xff; 32]).err(), Some(Weak::Constant));
        // A seed whose public key is small-order would need a preimage of the clamped scalar,
        // which no seed gives; the check stays as the hub's rule says. A random-looking seed:
        let seed: [u8; 32] = core::array::from_fn(|i| (i as u8).wrapping_mul(97) ^ 0x5a);
        let id = Identity::from_seed(&seed).unwrap();
        assert_eq!(id.seed(), &seed);
        assert_eq!(id.public_base64url().len(), 43);
        assert_eq!(to_base64url(&id.sign(2, &[1; 16], &[2; 32])).len(), 86);
    }
}
