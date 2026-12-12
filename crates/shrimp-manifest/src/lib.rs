//! The signed manifest of a ShrimpOS firmware image (ADR 0015, section 3). Apache-2.0, like the
//! protocol: other firmware and other hubs can make and check one. The byte layout is in this
//! crate's README; the test vectors (`tests/vectors.json`) are checked here and by the
//! TypeScript twin in `packages/protocol` (`manifest.ts`).
//!
//! **A detached manifest of 256 bytes** travels next to the ESP-IDF app image (a release hosts
//! the image and its manifest; the hub's `update` offer carries it). The device reads it and
//! checks its signature **before it writes a byte** of the image, and compares the image's
//! SHA-256, which the manifest binds, after the last byte and **before the slot can boot**.
//!
//! **The signature covers bytes 0 to 191:** every field, the key id included, and through the
//! SHA-256 every byte of the image. The context (`openshrimp/fw-v1`) makes the signed bytes unlike
//! anything else the project signs (the device's sign-in payload starts `openshrimp/device-`),
//! so a key can never be tricked across purposes; the keys are separate anyway (ADR 0015,
//! section 2). Verification is strict (`verify_strict`: no small-order keys, canonical
//! signatures only).
//!
//! There is no unsigned manifest: a manifest whose key id and signature are zeros parses (it is
//! a draft, the bytes a signer signs) but never verifies, and a device takes nothing that does
//! not verify (ADR 0015: "nothing unsigned, ever").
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
const ORDER_AT: usize = 80;
const MIN_ORDER_AT: usize = 84;
const FLOOR_AT: usize = 88;
const PROTOCOL_AT: usize = 92;
const CHIP_AT: usize = 94;
const BOARD_AT: usize = 96;
const LAYOUT_AT: usize = 112;
const SIZE_AT: usize = 128;
const SHA_AT: usize = 132;
const RESERVED_AT: usize = 164;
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

/// Why bytes are not a manifest.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// Not 256 bytes.
    Length,
    /// Another context: not a manifest, or a format this code does not know.
    Context,
    /// A text field that is not UTF-8, has no NUL (one ends every text field, so a field never
    /// fills its place), or has anything but NULs after its first NUL.
    Text,
    /// The reserved bytes are not zeros (a later format, or damage).
    Reserved,
    /// A field too long for its place (when making one).
    TooLong,
}

/// A manifest's fields (the text fields as `&str` into the bytes, or into the caller's strings).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Manifest<'a> {
    /// The firmware's name: [`NAME`] for ShrimpOS.
    pub name: &'a str,
    /// The release this image first shipped in (`0.3.0`): shown, never compared. An image that
    /// did not change keeps the manifest of the release it first shipped in (ADR 0015, 5.4).
    pub version: &'a str,
    /// The order number: newer, older and downgrades are decided by it, never by `version`.
    pub order: u32,
    /// The lowest order of a running image this one may replace (0: any).
    pub min_order: u32,
    /// The floor: once this image proved itself, the device refuses any image of a lower order.
    pub floor: u32,
    /// The protocol version this firmware speaks (`hello`'s `version`).
    pub protocol: u16,
    /// The chip (ESP-IDF's `esp_chip_id_t`): 13 the C6, 9 the S3.
    pub chip: u16,
    /// The board, `c6-amoled-2.16`.
    pub board: &'a str,
    /// The partition layout the image expects, `ota-7m-v1`.
    pub layout: &'a str,
    /// The image's size in bytes.
    pub size: u32,
    /// The SHA-256 of the whole image as written to the slot.
    pub sha256: [u8; 32],
    pub key_id: KeyId,
    pub signature: [u8; 64],
}

fn text(b: &[u8]) -> Result<&str, Error> {
    // A field that fills its place has no NUL: refused here, as `put` refuses to make one, so
    // what parses is exactly what encodes (and a hub that checks the raw bytes agrees).
    let end = b.iter().position(|&c| c == 0).ok_or(Error::Text)?;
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

fn u16_at(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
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
        if b[RESERVED_AT..KEY_ID_AT].iter().any(|&c| c != 0) {
            return Err(Error::Reserved);
        }
        let mut sha256 = [0u8; 32];
        sha256.copy_from_slice(&b[SHA_AT..SHA_AT + 32]);
        let mut key_id = [0u8; 8];
        key_id.copy_from_slice(&b[KEY_ID_AT..KEY_ID_AT + 8]);
        let mut signature = [0u8; 64];
        signature.copy_from_slice(&b[SIG_AT..SIG_AT + 64]);
        Ok(Manifest {
            name: text(&b[NAME_AT..VERSION_AT])?,
            version: text(&b[VERSION_AT..ORDER_AT])?,
            order: u32_at(b, ORDER_AT),
            min_order: u32_at(b, MIN_ORDER_AT),
            floor: u32_at(b, FLOOR_AT),
            protocol: u16_at(b, PROTOCOL_AT),
            chip: u16_at(b, CHIP_AT),
            board: text(&b[BOARD_AT..LAYOUT_AT])?,
            layout: text(&b[LAYOUT_AT..SIZE_AT])?,
            size: u32_at(b, SIZE_AT),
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
        put(&mut b[VERSION_AT..ORDER_AT], self.version)?;
        b[ORDER_AT..ORDER_AT + 4].copy_from_slice(&self.order.to_le_bytes());
        b[MIN_ORDER_AT..MIN_ORDER_AT + 4].copy_from_slice(&self.min_order.to_le_bytes());
        b[FLOOR_AT..FLOOR_AT + 4].copy_from_slice(&self.floor.to_le_bytes());
        b[PROTOCOL_AT..PROTOCOL_AT + 2].copy_from_slice(&self.protocol.to_le_bytes());
        b[CHIP_AT..CHIP_AT + 2].copy_from_slice(&self.chip.to_le_bytes());
        put(&mut b[BOARD_AT..LAYOUT_AT], self.board)?;
        put(&mut b[LAYOUT_AT..SIZE_AT], self.layout)?;
        b[SIZE_AT..SIZE_AT + 4].copy_from_slice(&self.size.to_le_bytes());
        b[SHA_AT..SHA_AT + 32].copy_from_slice(&self.sha256);
        b[KEY_ID_AT..KEY_ID_AT + 8].copy_from_slice(&self.key_id);
        b[SIG_AT..SIG_AT + 64].copy_from_slice(&self.signature);
        Ok(b)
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
    /// re-encoded from the fields, so what is checked is exactly what was parsed. A draft (zeros
    /// for the key id and signature) never verifies.
    pub fn verify(&self, public: &[u8; 32]) -> bool {
        if key_id(public) != self.key_id {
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
            version: "0.3.0",
            order: 30,
            min_order: 0,
            floor: 20,
            protocol: 3,
            chip: 13,
            board: "c6-amoled-2.16",
            layout: "ota-7m-v1",
            size: 5_406_464,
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
    fn another_key_or_a_draft_does_not_verify() {
        let k = SigningKey::from_bytes(&[7; 32]);
        let other = SigningKey::from_bytes(&[8; 32]);
        let b = sample().sign(&k).unwrap();
        let m = Manifest::parse(&b).unwrap();
        assert!(!m.verify(other.verifying_key().as_bytes()));
        // Another key's signature under this key's id: the key id matches, the signature not.
        let mut forged = m.clone();
        forged.signature = {
            let mut o = sample();
            o.sign(&other).unwrap();
            o.signature
        };
        assert!(!forged.verify(k.verifying_key().as_bytes()));
        // A draft: zeros for the key id and the signature.
        let d = sample().encode().unwrap();
        let d = Manifest::parse(&d).unwrap();
        assert!(!d.verify(k.verifying_key().as_bytes()));
        assert!(!d.verify(&[0; 32]));
    }

    #[test]
    fn malformed() {
        assert_eq!(Manifest::parse(&[0; 255]), Err(Error::Length));
        assert_eq!(Manifest::parse(&[0; 256]), Err(Error::Context));
        let mut b = sample().encode().unwrap();
        b[NAME_AT + 20] = b'x'; // text after the NUL
        assert_eq!(Manifest::parse(&b), Err(Error::Text));
        let mut b = sample().encode().unwrap();
        b[RESERVED_AT + 3] = 1;
        assert_eq!(Manifest::parse(&b), Err(Error::Reserved));
        let mut b = sample().encode().unwrap();
        b[BOARD_AT..LAYOUT_AT].copy_from_slice(b"c6-amoled-2.16xx"); // fills its place: no NUL
        assert_eq!(Manifest::parse(&b), Err(Error::Text));
        let mut b = sample().encode().unwrap();
        b[BOARD_AT] = 0xff; // not UTF-8
        assert_eq!(Manifest::parse(&b), Err(Error::Text));
        let mut long = sample();
        long.board = "a-board-name-of-16";
        assert_eq!(long.encode(), Err(Error::TooLong));
        let mut nul = sample();
        nul.version = "0.3\0";
        assert_eq!(nul.encode(), Err(Error::TooLong));
    }

    #[test]
    fn the_layout_has_no_gaps_and_no_overlaps() {
        let fields = [
            (0, 16),
            (NAME_AT, 32),
            (VERSION_AT, 32),
            (ORDER_AT, 4),
            (MIN_ORDER_AT, 4),
            (FLOOR_AT, 4),
            (PROTOCOL_AT, 2),
            (CHIP_AT, 2),
            (BOARD_AT, 16),
            (LAYOUT_AT, 16),
            (SIZE_AT, 4),
            (SHA_AT, 32),
            (RESERVED_AT, 20),
            (KEY_ID_AT, 8),
            (SIG_AT, 64),
        ];
        let mut at = 0;
        for (start, len) in fields {
            assert_eq!(start, at);
            at += len;
        }
        assert_eq!(at, BYTES);
        assert_eq!(SIG_AT, SIGNED_BYTES);
    }
}
