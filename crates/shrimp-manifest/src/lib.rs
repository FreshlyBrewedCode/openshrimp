//! The signed manifest of a ShrimpOS firmware image (ADR 0015, "Signed images"; spike #155).
//! Apache-2.0, like the protocol: other firmware and other hubs can make and check one.
//!
//! **A detached manifest of 256 bytes** travels next to the ESP-IDF app image (a release hosts
//! `<image>.bin` and `<image>.manifest`; the hub's offer carries it). It is read and its
//! signature checked **before the first byte of the image is written**, and the image's SHA-256,
//! which it binds, is compared after the last byte and **before the slot is made bootable**.
//!
//! | Offset | Bytes | Field                                                                     |
//! | ------ | ----- | ------------------------------------------------------------------------- |
//! | 0      | 16    | the context, ASCII `openshrimp/fw-v1` (the format's version too)         |
//! | 16     | 32    | the firmware's name, UTF-8, NUL-padded: `shrimp-firmware`                |
//! | 48     | 32    | its version, `0.1.1+4792e6f`                                              |
//! | 80     | 32    | the oldest running version it may replace (empty: any)                    |
//! | 112    | 16    | the board, `c6-amoled-2.16`                                               |
//! | 128    | 16    | the partition layout it expects, `ota-7m-v1`                              |
//! | 144    | 2     | the chip (ESP-IDF's `esp_chip_id_t`), u16 little-endian: 13 C6, 9 S3      |
//! | 146    | 2     | the security epoch, u16 LE: a device refuses images below its floor       |
//! | 148    | 4     | the image's size in bytes, u32 LE                                         |
//! | 152    | 32    | the image's SHA-256 (the whole app image as written to the slot)          |
//! | 184    | 8     | the key id: the first 8 bytes of SHA-256(public key); zeros: unsigned     |
//! | 192    | 64    | Ed25519 over bytes 0 to 191 (zeros: unsigned)                             |
//!
//! **The signature covers bytes 0 to 191:** every field above it, the key id included, and
//! through the SHA-256 every byte of the image. The context makes a manifest's signed bytes
//! unlike anything else the project signs (the device's sign-in payload starts
//! `openshrimp/device-`), so a key can never be tricked across purposes; the keys are separate
//! anyway (ADR 0015). Verification is strict (`verify_strict`: no small-order keys, canonical
//! signatures only).
#![no_std]

use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use sha2::{Digest, Sha256};

/// The manifest's size.
pub const BYTES: usize = 256;
/// The bytes the signature covers.
pub const SIGNED_BYTES: usize = 192;
/// The context and format version.
pub const CONTEXT: &[u8; 16] = b"openshrimp/fw-v1";
/// The name ShrimpOS's images carry (also their app description's project name).
pub const NAME: &str = "shrimp-firmware";

const NAME_AT: usize = 16;
const VERSION_AT: usize = 48;
const REPLACES_AT: usize = 80;
const BOARD_AT: usize = 112;
const LAYOUT_AT: usize = 128;
const CHIP_AT: usize = 144;
const EPOCH_AT: usize = 146;
const SIZE_AT: usize = 148;
const SHA_AT: usize = 152;
const KEY_ID_AT: usize = 184;
const SIG_AT: usize = 192;

/// A key id: the first 8 bytes of the public key's SHA-256.
pub type KeyId = [u8; 8];

/// The key id of a public key.
pub fn key_id(public: &[u8; 32]) -> KeyId {
    let h = Sha256::digest(public);
    let mut id = [0u8; 8];
    id.copy_from_slice(&h[..8]);
    id
}

/// Why a manifest is not one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// Not 256 bytes.
    Length,
    /// Another context: not a manifest, or a format this code does not know.
    Context,
    /// A text field that is not UTF-8 or not NUL-padded.
    Text,
    /// A field too long for its place (when making one).
    TooLong,
}

/// A manifest's fields (the text fields as `&str` into the bytes, or into the caller's strings).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Manifest<'a> {
    pub name: &'a str,
    pub version: &'a str,
    pub replaces: &'a str,
    pub board: &'a str,
    pub layout: &'a str,
    pub chip: u16,
    pub epoch: u16,
    pub size: u32,
    pub sha256: [u8; 32],
    pub key_id: KeyId,
    pub signature: [u8; 64],
}

fn text(b: &[u8]) -> Result<&str, Error> {
    let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
    if b[end..].iter().any(|&c| c != 0) {
        return Err(Error::Text);
    }
    core::str::from_utf8(&b[..end]).map_err(|_| Error::Text)
}

fn put(out: &mut [u8], s: &str) -> Result<(), Error> {
    // At least one NUL at the end of every text field.
    if s.len() >= out.len() || s.as_bytes().contains(&0) {
        return Err(Error::TooLong);
    }
    out[..s.len()].copy_from_slice(s.as_bytes());
    Ok(())
}

impl<'a> Manifest<'a> {
    /// Reads 256 bytes. The signature is not checked here ([`Manifest::verify`]).
    pub fn parse(b: &'a [u8]) -> Result<Manifest<'a>, Error> {
        if b.len() != BYTES {
            return Err(Error::Length);
        }
        if &b[..16] != CONTEXT {
            return Err(Error::Context);
        }
        let u16_at = |at: usize| u16::from_le_bytes([b[at], b[at + 1]]);
        let mut sha256 = [0u8; 32];
        sha256.copy_from_slice(&b[SHA_AT..SHA_AT + 32]);
        let mut key_id = [0u8; 8];
        key_id.copy_from_slice(&b[KEY_ID_AT..KEY_ID_AT + 8]);
        let mut signature = [0u8; 64];
        signature.copy_from_slice(&b[SIG_AT..SIG_AT + 64]);
        Ok(Manifest {
            name: text(&b[NAME_AT..VERSION_AT])?,
            version: text(&b[VERSION_AT..REPLACES_AT])?,
            replaces: text(&b[REPLACES_AT..BOARD_AT])?,
            board: text(&b[BOARD_AT..LAYOUT_AT])?,
            layout: text(&b[LAYOUT_AT..CHIP_AT])?,
            chip: u16_at(CHIP_AT),
            epoch: u16_at(EPOCH_AT),
            size: u32::from_le_bytes([b[SIZE_AT], b[SIZE_AT + 1], b[SIZE_AT + 2], b[SIZE_AT + 3]]),
            sha256,
            key_id,
            signature,
        })
    }

    /// The 256 bytes, with the key id and signature as they are in `self`.
    pub fn encode(&self) -> Result<[u8; BYTES], Error> {
        let mut b = [0u8; BYTES];
        b[..16].copy_from_slice(CONTEXT);
        put(&mut b[NAME_AT..VERSION_AT], self.name)?;
        put(&mut b[VERSION_AT..REPLACES_AT], self.version)?;
        put(&mut b[REPLACES_AT..BOARD_AT], self.replaces)?;
        put(&mut b[BOARD_AT..LAYOUT_AT], self.board)?;
        put(&mut b[LAYOUT_AT..CHIP_AT], self.layout)?;
        b[CHIP_AT..CHIP_AT + 2].copy_from_slice(&self.chip.to_le_bytes());
        b[EPOCH_AT..EPOCH_AT + 2].copy_from_slice(&self.epoch.to_le_bytes());
        b[SIZE_AT..SIZE_AT + 4].copy_from_slice(&self.size.to_le_bytes());
        b[SHA_AT..SHA_AT + 32].copy_from_slice(&self.sha256);
        b[KEY_ID_AT..KEY_ID_AT + 8].copy_from_slice(&self.key_id);
        b[SIG_AT..SIG_AT + 64].copy_from_slice(&self.signature);
        Ok(b)
    }

    /// Unsigned: no key id, no signature (taken only in developer mode).
    pub fn unsigned(&self) -> bool {
        self.key_id == [0; 8] && self.signature == [0; 64]
    }

    /// Signs: sets the key id and the signature over the first 192 bytes.
    pub fn sign(&mut self, key: &SigningKey) -> Result<[u8; BYTES], Error> {
        self.key_id = key_id(key.verifying_key().as_bytes());
        self.signature = [0; 64];
        let b = self.encode()?;
        self.signature = key.sign(&b[..SIGNED_BYTES]).to_bytes();
        self.encode()
    }

    /// Checks the signature with `public` (whose key id must be the manifest's). The bytes are
    /// re-encoded from the fields, so what is checked is exactly what was parsed.
    pub fn verify(&self, public: &[u8; 32]) -> bool {
        if self.unsigned() || key_id(public) != self.key_id {
            return false;
        }
        let Ok(key) = VerifyingKey::from_bytes(public) else {
            return false;
        };
        let Ok(b) = self.encode() else {
            return false;
        };
        let sig = Signature::from_bytes(&self.signature);
        key.verify_strict(&b[..SIGNED_BYTES], &sig).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample<'a>() -> Manifest<'a> {
        Manifest {
            name: NAME,
            version: "0.1.1+4792e6f",
            replaces: "",
            board: "c6-amoled-2.16",
            layout: "ota-7m-v1",
            chip: 13,
            epoch: 1,
            size: 5_238_000,
            sha256: [0x5a; 32],
            key_id: [0; 8],
            signature: [0; 64],
        }
    }

    #[test]
    fn signs_verifies_and_round_trips() {
        let k = SigningKey::from_bytes(&[7; 32]);
        let mut m = sample();
        let b = m.sign(&k).unwrap();
        let p = Manifest::parse(&b).unwrap();
        assert_eq!(p, m);
        assert!(p.verify(k.verifying_key().as_bytes()));
        assert!(!p.unsigned());
    }

    #[test]
    fn any_changed_byte_breaks_it() {
        let k = SigningKey::from_bytes(&[7; 32]);
        let b = sample().sign(&k).unwrap();
        for i in 0..BYTES {
            let mut c = b;
            c[i] ^= 1;
            let ok = Manifest::parse(&c).is_ok_and(|m| m.verify(k.verifying_key().as_bytes()));
            assert!(!ok, "byte {i}");
        }
    }

    #[test]
    fn another_key_or_unsigned_does_not_verify() {
        let k = SigningKey::from_bytes(&[7; 32]);
        let other = SigningKey::from_bytes(&[8; 32]);
        let b = sample().sign(&k).unwrap();
        let m = Manifest::parse(&b).unwrap();
        assert!(!m.verify(other.verifying_key().as_bytes()));
        let u = sample().encode().unwrap();
        let u = Manifest::parse(&u).unwrap();
        assert!(u.unsigned() && !u.verify(k.verifying_key().as_bytes()));
    }

    #[test]
    fn malformed() {
        assert_eq!(Manifest::parse(&[0; 255]), Err(Error::Length));
        assert_eq!(Manifest::parse(&[0; 256]), Err(Error::Context));
        let mut b = sample().encode().unwrap();
        b[NAME_AT + 20] = b'x'; // text after the NUL
        assert_eq!(Manifest::parse(&b), Err(Error::Text));
        let mut long = sample();
        long.board = "a-board-name-of-16";
        assert_eq!(long.encode(), Err(Error::TooLong));
    }
}
