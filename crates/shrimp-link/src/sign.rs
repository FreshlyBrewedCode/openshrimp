//! The device's identity inside the channel (README, "The signed payload, version 3"): the
//! device signs 110 bytes with its Ed25519 key, the same layout as version 2's sign-in with the
//! handshake hash `h` in place of the hub's nonce. Binding the signature to `h` ties it to this
//! one Noise session: a signature made in a connection to the wrong peer is worth nothing at the
//! right hub.
//!
//! | Offset | Bytes | Content                                                                  |
//! | ------ | ----- | ------------------------------------------------------------------------ |
//! | 0      | 25    | `openshrimp/device-sign-in` (connect) or `openshrimp/device-pairing`     |
//! | 25     | 1     | `0x00`                                                                   |
//! | 26     | 4     | `3`, unsigned big-endian                                                 |
//! | 30     | 16    | the hub id, from the `hub` message (connect: the one the device pinned)  |
//! | 46     | 32    | `h`                                                                      |
//! | 78     | 32    | the device's public key                                                  |

use ed25519_dalek::{Signer, SigningKey};

use crate::{Error, Mode, Result, HASH_LEN, HUB_ID_LEN, VERSION};

pub const SEED_LEN: usize = 32;
pub const PUBLIC_LEN: usize = 32;
pub const SIG_LEN: usize = 64;
pub const PAYLOAD_LEN: usize = 25 + 1 + 4 + HUB_ID_LEN + HASH_LEN + PUBLIC_LEN;

/// The domain separator of each mode (both 25 bytes).
pub const fn separator(mode: Mode) -> &'static [u8; 25] {
    match mode {
        Mode::Connect => b"openshrimp/device-sign-in",
        Mode::Pair => b"openshrimp/device-pairing",
    }
}

/// The 110 bytes the device signs: `hello` (connect) or `pair` (pair mode).
pub fn payload(
    mode: Mode,
    hub_id: &[u8; HUB_ID_LEN],
    hash: &[u8; HASH_LEN],
    public: &[u8; PUBLIC_LEN],
) -> [u8; PAYLOAD_LEN] {
    let mut p = [0u8; PAYLOAD_LEN];
    p[..25].copy_from_slice(separator(mode));
    // p[25] stays 0x00
    p[26..30].copy_from_slice(&u32::from(VERSION).to_be_bytes());
    p[30..46].copy_from_slice(hub_id);
    p[46..78].copy_from_slice(hash);
    p[78..110].copy_from_slice(public);
    p
}

/// The device's public key for its 32-byte seed.
pub fn public_key(seed: &[u8; SEED_LEN]) -> [u8; PUBLIC_LEN] {
    SigningKey::from_bytes(seed).verifying_key().to_bytes()
}

/// The device's public key and its signature over this connection's payload.
pub fn sign(
    seed: &[u8; SEED_LEN],
    mode: Mode,
    hub_id: &[u8; HUB_ID_LEN],
    hash: &[u8; HASH_LEN],
) -> ([u8; PUBLIC_LEN], [u8; SIG_LEN]) {
    let key = SigningKey::from_bytes(seed);
    let public = key.verifying_key().to_bytes();
    let sig = key.sign(&payload(mode, hub_id, hash, &public)).to_bytes();
    (public, sig)
}

/// A new seed from the system's randomness (the simulator's; the board keeps its own in NVS).
pub fn generate_seed() -> Result<[u8; SEED_LEN]> {
    let mut seed = [0u8; SEED_LEN];
    getrandom::fill(&mut seed).map_err(|_| Error::Random)?;
    Ok(seed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};

    #[test]
    fn the_layout_is_version_2s_with_h_for_the_nonce() {
        let p = payload(Mode::Connect, &[0xa0; 16], &[0x11; 32], &[0x22; 32]);
        assert_eq!(p.len(), 110);
        assert_eq!(&p[..26], b"openshrimp/device-sign-in\0");
        assert_eq!(&p[26..30], &[0, 0, 0, 3]);
        assert_eq!(&p[30..46], &[0xa0; 16]);
        assert_eq!(&p[46..78], &[0x11; 32]);
        assert_eq!(&p[78..], &[0x22; 32]);
        let q = payload(Mode::Pair, &[0xa0; 16], &[0x11; 32], &[0x22; 32]);
        assert_eq!(&q[..26], b"openshrimp/device-pairing\0");
        assert_eq!(&q[26..], &p[26..]);
    }

    #[test]
    fn a_signature_verifies_for_its_own_payload_only() {
        let seed = [7u8; 32];
        let (public, sig) = sign(&seed, Mode::Connect, &[1; 16], &[2; 32]);
        assert_eq!(public, public_key(&seed));
        let vk = VerifyingKey::from_bytes(&public).unwrap();
        let sig = Signature::from_bytes(&sig);
        let good = payload(Mode::Connect, &[1; 16], &[2; 32], &public);
        assert!(vk.verify(&good, &sig).is_ok());
        // Another h (another session), another hub, another mode: worthless.
        for bad in [
            payload(Mode::Connect, &[1; 16], &[3; 32], &public),
            payload(Mode::Connect, &[9; 16], &[2; 32], &public),
            payload(Mode::Pair, &[1; 16], &[2; 32], &public),
        ] {
            assert!(vk.verify(&bad, &sig).is_err());
        }
    }
}
