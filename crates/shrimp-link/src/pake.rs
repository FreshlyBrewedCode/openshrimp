//! The pairing code's PAKE and its key confirmation (ADR 0010, section 3; README, "Pairing").
//!
//! **The seam.** Everything about which PAKE runs is in this module: the rest of the crate and
//! every caller see only "the hub starts with the secret and `h`, the device replies with a
//! message and its mac, the hub checks and answers with its mac, the device checks". Messages
//! are byte strings of the PAKE's own length. Today it is **SPAKE2** (RustCrypto `spake2`
//! `=0.4.0`, the Ed25519 group), as ADR 0010 proposes. **Waiting for spike #110's verdict** (its
//! numbers on the C6): if SPAKE2 misses the thresholds and CPace meets them, CPace
//! (`pake-cpace`) takes its place here, with the same confirmation and new vectors.
//!
//! The construction, byte for byte:
//!
//! - **Password:** ASCII `code:` · six ASCII digits, ASCII `qr:` · the QR code's 16 bytes, or
//!   ASCII `join:` · the 16-byte enrolment secret the hub drew for a phone (ADR 0014; the roles
//!   turn around: the hub drew it, the phone brings it, which SPAKE2 does not mind).
//! - **Identities:** ASCII `openshrimp/pair/hub` · `h` for side A (the hub), ASCII
//!   `openshrimp/pair/device` · `h` for side B (the device). The crate hashes both into its
//!   transcript, so the key `K` belongs to this Noise session and no other.
//! - Each side sends one 33-byte message and gets `K` (32 bytes).
//! - **Confirmation:** `Kh ‖ Kd` = HKDF-SHA256(salt `h`, IKM `K`, info ASCII
//!   `openshrimp/pair-confirm`, 64 bytes). The device's mac is HMAC-SHA256(`Kd`, ASCII `device` ·
//!   `h`), the hub's HMAC-SHA256(`Kh`, ASCII `hub` · `h`). Each is checked in constant time; a
//!   wrong one ends the attempt ([`Error::Confirm`]).
//!
//! The order matters for what a wrong guess reveals: the hub checks the device's mac before it
//! sends its own, and the device sends its identity only after it checked the hub's.

use alloc::vec::Vec;

use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand_core::{CryptoRng, RngCore};
use sha2::Sha256;
use spake2::{Ed25519Group, Identity, Password, Spake2};

use crate::rng::SystemRng;
use crate::{Error, Result, HASH_LEN};

/// A PAKE message (SPAKE2 on Ed25519: a side byte and a point).
pub const MESSAGE_LEN: usize = 33;
/// A confirmation mac (HMAC-SHA256).
pub const MAC_LEN: usize = 32;
/// The QR code's one-time secret.
pub const QR_SECRET_LEN: usize = 16;
/// The digits of a code.
pub const CODE_LEN: usize = 6;
/// A phone's enrolment secret (ADR 0014): 128 bits the hub drew, used once.
pub const JOIN_SECRET_LEN: usize = 16;

const ID_HUB: &[u8] = b"openshrimp/pair/hub";
const ID_DEVICE: &[u8] = b"openshrimp/pair/device";
const CONFIRM_INFO: &[u8] = b"openshrimp/pair-confirm";

/// What the user brought from the shrimp.
#[derive(Clone, Copy)]
pub enum Secret<'a> {
    /// The six digits it shows (ASCII, leading zeros kept; no space).
    Code(&'a [u8]),
    /// The 16-byte secret of its QR code.
    Qr(&'a [u8]),
    /// A phone's enrolment secret (16 bytes, drawn by the hub; `openshrimp phone`).
    Join(&'a [u8]),
}

impl Secret<'_> {
    /// The PAKE password: the prefix keeps the two kinds apart.
    fn password(&self) -> Result<Password> {
        let mut p = Vec::with_capacity(5 + CODE_LEN.max(QR_SECRET_LEN));
        match self {
            Secret::Code(d) => {
                if d.len() != CODE_LEN || !d.iter().all(u8::is_ascii_digit) {
                    return Err(Error::Secret);
                }
                p.extend_from_slice(b"code:");
                p.extend_from_slice(d);
            }
            Secret::Qr(s) => {
                if s.len() != QR_SECRET_LEN {
                    return Err(Error::Secret);
                }
                p.extend_from_slice(b"qr:");
                p.extend_from_slice(s);
            }
            Secret::Join(s) => {
                if s.len() != JOIN_SECRET_LEN {
                    return Err(Error::Secret);
                }
                p.extend_from_slice(b"join:");
                p.extend_from_slice(s);
            }
        }
        Ok(Password::new(p))
    }
}

fn identities(hash: &[u8; HASH_LEN]) -> (Identity, Identity) {
    let with_h = |label: &[u8]| {
        let mut v = Vec::with_capacity(label.len() + HASH_LEN);
        v.extend_from_slice(label);
        v.extend_from_slice(hash);
        Identity::new(&v)
    };
    (with_h(ID_HUB), with_h(ID_DEVICE))
}

/// `Kh` and `Kd` from the PAKE's key, bound to `h`.
fn confirm_keys(key: &[u8], hash: &[u8; HASH_LEN]) -> ([u8; 32], [u8; 32]) {
    let mut okm = [0u8; 64];
    Hkdf::<Sha256>::new(Some(hash), key)
        .expand(CONFIRM_INFO, &mut okm)
        .expect("64 bytes is a valid HKDF-SHA256 length");
    let (mut kh, mut kd) = ([0u8; 32], [0u8; 32]);
    kh.copy_from_slice(&okm[..32]);
    kd.copy_from_slice(&okm[32..]);
    (kh, kd)
}

fn hmac(key: &[u8; 32], label: &[u8], hash: &[u8; HASH_LEN]) -> Hmac<Sha256> {
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC takes any key length");
    m.update(label);
    m.update(hash);
    m
}

fn mac(key: &[u8; 32], label: &[u8], hash: &[u8; HASH_LEN]) -> [u8; MAC_LEN] {
    hmac(key, label, hash).finalize().into_bytes().into()
}

/// Constant-time check of a mac the peer sent.
fn check(key: &[u8; 32], label: &[u8], hash: &[u8; HASH_LEN], given: &[u8]) -> Result<()> {
    hmac(key, label, hash)
        .verify_slice(given)
        .map_err(|_| Error::Confirm)
}

// ---------- the hub: side A ----------

/// The hub's side, between `pake-start` and `pake-reply`.
pub struct HubPake {
    spake: Spake2<Ed25519Group>,
    hash: [u8; HASH_LEN],
}

impl HubPake {
    /// Start with the secret the user typed (or scanned) for this session. Returns the
    /// `pake-start` message.
    pub fn start(secret: Secret<'_>, hash: &[u8; HASH_LEN]) -> Result<(HubPake, Vec<u8>)> {
        Self::start_with_rng(secret, hash, SystemRng)
    }

    /// As [`start`](Self::start) with the given randomness (the test vectors' fixed scalar).
    pub fn start_with_rng(
        secret: Secret<'_>,
        hash: &[u8; HASH_LEN],
        rng: impl RngCore + CryptoRng,
    ) -> Result<(HubPake, Vec<u8>)> {
        let (a, b) = identities(hash);
        let (spake, message) =
            Spake2::<Ed25519Group>::start_a_with_rng(&secret.password()?, &a, &b, rng);
        Ok((HubPake { spake, hash: *hash }, message))
    }

    /// Read `pake-reply`: the device's message and mac. On a match, returns the hub's mac for
    /// `pake-confirm`; [`Error::Confirm`] means the device did not know the code.
    pub fn finish(self, device_message: &[u8], device_mac: &[u8]) -> Result<[u8; MAC_LEN]> {
        let key = self.spake.finish(device_message).map_err(|_| Error::Pake)?;
        let (kh, kd) = confirm_keys(&key, &self.hash);
        check(&kd, b"device", &self.hash, device_mac)?;
        Ok(mac(&kh, b"hub", &self.hash))
    }
}

// ---------- the device: side B ----------

/// The device's side after it sent `pake-reply`, waiting for `pake-confirm`.
pub struct DevicePake {
    kh: [u8; 32],
    hash: [u8; HASH_LEN],
}

/// What the device sends in `pake-reply`.
pub struct Reply {
    pub message: Vec<u8>,
    pub mac: [u8; MAC_LEN],
}

impl DevicePake {
    /// Answer `pake-start` with the code this device drew (and shows). Returns the state that
    /// checks the hub's mac, and the `pake-reply` content.
    pub fn reply(
        secret: Secret<'_>,
        hash: &[u8; HASH_LEN],
        hub_message: &[u8],
    ) -> Result<(DevicePake, Reply)> {
        Self::reply_with_rng(secret, hash, hub_message, SystemRng)
    }

    /// As [`reply`](Self::reply) with the given randomness (the test vectors' fixed scalar).
    pub fn reply_with_rng(
        secret: Secret<'_>,
        hash: &[u8; HASH_LEN],
        hub_message: &[u8],
        rng: impl RngCore + CryptoRng,
    ) -> Result<(DevicePake, Reply)> {
        let (a, b) = identities(hash);
        let (spake, message) =
            Spake2::<Ed25519Group>::start_b_with_rng(&secret.password()?, &a, &b, rng);
        let key = spake.finish(hub_message).map_err(|_| Error::Pake)?;
        let (kh, kd) = confirm_keys(&key, hash);
        let mac = mac(&kd, b"device", hash);
        Ok((DevicePake { kh, hash: *hash }, Reply { message, mac }))
    }

    /// Check `pake-confirm`. Only after this may the device send its identity (`pair`).
    pub fn confirm(self, hub_mac: &[u8]) -> Result<()> {
        check(&self.kh, b"hub", &self.hash, hub_mac)
    }
}

/// The PAKE's key `K` for the test vectors (the hub's side, from its fixed scalar).
#[cfg(feature = "test-vectors")]
pub(crate) fn vector_key(
    code: &[u8],
    hash: &[u8; HASH_LEN],
    hub_scalar: &[u8],
    device_message: &[u8],
) -> Result<Vec<u8>> {
    let (a, b) = identities(hash);
    let (spake, _) = Spake2::<Ed25519Group>::start_a_with_rng(
        &Secret::Code(code).password()?,
        &a,
        &b,
        crate::rng::FixedRng::new(hub_scalar),
    );
    spake.finish(device_message).map_err(|_| Error::Pake)
}

/// `Kh` and `Kd` for the test vectors.
#[cfg(feature = "test-vectors")]
pub(crate) fn vector_confirm_keys(key: &[u8], hash: &[u8; HASH_LEN]) -> ([u8; 32], [u8; 32]) {
    confirm_keys(key, hash)
}

// ---------- the code ----------

/// Draw a code, uniform over 000000 to 999999 (rejection sampling on 32-bit draws), as six ASCII
/// digits. The device draws a new one for every pair-mode connection and never stores it.
pub fn draw_code(mut rng: impl RngCore) -> [u8; CODE_LEN] {
    // The largest multiple of 10⁶ that fits in 2³²: 4294 × 10⁶. Draws above it are retried.
    const LIMIT: u32 = 4_294_000_000;
    let n = loop {
        let x = rng.next_u32();
        if x < LIMIT {
            break x % 1_000_000;
        }
    };
    let mut d = [b'0'; CODE_LEN];
    let mut rest = n;
    for i in (0..CODE_LEN).rev() {
        d[i] = b'0' + (rest % 10) as u8;
        rest /= 10;
    }
    d
}

/// A code from the system's randomness.
pub fn draw_code_system() -> [u8; CODE_LEN] {
    draw_code(SystemRng)
}

/// The code as shown: `ddd ddd`.
pub fn display_code(code: &[u8; CODE_LEN]) -> [u8; CODE_LEN + 1] {
    let mut s = [b' '; CODE_LEN + 1];
    s[..3].copy_from_slice(&code[..3]);
    s[4..].copy_from_slice(&code[3..]);
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::FixedRng;

    const H: [u8; 32] = [0x42; 32];

    fn run(hub: Secret<'_>, device: Secret<'_>, h_hub: &[u8; 32], h_dev: &[u8; 32]) -> Result<()> {
        let (hp, start) = HubPake::start(hub, h_hub)?;
        assert_eq!(start.len(), MESSAGE_LEN);
        let (dp, reply) = DevicePake::reply(device, h_dev, &start)?;
        assert_eq!(reply.message.len(), MESSAGE_LEN);
        let hub_mac = hp.finish(&reply.message, &reply.mac)?;
        dp.confirm(&hub_mac)
    }

    #[test]
    fn the_right_code_confirms_both_ways() {
        run(Secret::Code(b"481516"), Secret::Code(b"481516"), &H, &H).unwrap();
        run(Secret::Code(b"000000"), Secret::Code(b"000000"), &H, &H).unwrap();
        run(Secret::Qr(&[9; 16]), Secret::Qr(&[9; 16]), &H, &H).unwrap();
        run(Secret::Join(&[7; 16]), Secret::Join(&[7; 16]), &H, &H).unwrap();
    }

    #[test]
    fn a_wrong_code_fails_at_the_hub_before_it_sends_its_mac() {
        let (hp, start) = HubPake::start(Secret::Code(b"481516"), &H).unwrap();
        let (_, reply) = DevicePake::reply(Secret::Code(b"481517"), &H, &start).unwrap();
        assert_eq!(
            hp.finish(&reply.message, &reply.mac).err(),
            Some(Error::Confirm)
        );
    }

    #[test]
    fn a_fake_hub_with_a_wrong_code_fails_at_the_device() {
        // The fake hub guesses the code; it cannot make a mac the device accepts.
        let (_, start) = HubPake::start(Secret::Code(b"111111"), &H).unwrap();
        let (dp, _) = DevicePake::reply(Secret::Code(b"481516"), &H, &start).unwrap();
        // Whatever it sends as its mac (here: one it computed with its own guess's keys).
        let (hp2, start2) = HubPake::start(Secret::Code(b"111111"), &H).unwrap();
        let (_, r2) = DevicePake::reply(Secret::Code(b"111111"), &H, &start2).unwrap();
        let its_mac = hp2.finish(&r2.message, &r2.mac).unwrap();
        assert_eq!(dp.confirm(&its_mac).err(), Some(Error::Confirm));
    }

    #[test]
    fn the_same_code_in_another_session_fails() {
        // A man in the middle runs two Noise sessions with two different h.
        assert_eq!(
            run(
                Secret::Code(b"481516"),
                Secret::Code(b"481516"),
                &H,
                &[0x43; 32]
            )
            .err(),
            Some(Error::Confirm)
        );
    }

    #[test]
    fn code_and_qr_never_match() {
        assert_eq!(
            run(
                Secret::Code(b"123456"),
                Secret::Qr(b"123456\0\0\0\0\0\0\0\0\0\0"),
                &H,
                &H
            )
            .err(),
            Some(Error::Confirm)
        );
    }

    #[test]
    fn join_never_matches_qr_with_the_same_bytes() {
        // A shrimp's QR secret and a phone's enrolment secret are apart by their prefix.
        assert_eq!(
            run(Secret::Qr(&[7; 16]), Secret::Join(&[7; 16]), &H, &H).err(),
            Some(Error::Confirm)
        );
        assert_eq!(
            run(Secret::Join(&[7; 16]), Secret::Join(&[8; 16]), &H, &H).err(),
            Some(Error::Confirm)
        );
        assert_eq!(
            HubPake::start(Secret::Join(&[0; 15]), &H).err(),
            Some(Error::Secret)
        );
    }

    #[test]
    fn bad_secrets_and_messages_are_refused() {
        for bad in [&b"12345"[..], b"1234567", b"12345a", b"123 456"] {
            assert_eq!(
                HubPake::start(Secret::Code(bad), &H).err(),
                Some(Error::Secret)
            );
        }
        assert_eq!(
            HubPake::start(Secret::Qr(&[0; 15]), &H).err(),
            Some(Error::Secret)
        );
        let (hp, start) = HubPake::start(Secret::Code(b"123456"), &H).unwrap();
        assert_eq!(hp.finish(&start[..32], &[0; 32]).err(), Some(Error::Pake));
        // The hub's own message reflected back is the wrong side.
        let (hp, start) = HubPake::start(Secret::Code(b"123456"), &H).unwrap();
        assert_eq!(hp.finish(&start, &[0; 32]).err(), Some(Error::Pake));
        assert_eq!(
            DevicePake::reply(Secret::Code(b"123456"), &H, &[0x41; 10]).err(),
            Some(Error::Pake)
        );
    }

    #[test]
    fn a_truncated_mac_is_refused() {
        let (hp, start) = HubPake::start(Secret::Code(b"481516"), &H).unwrap();
        let (_, reply) = DevicePake::reply(Secret::Code(b"481516"), &H, &start).unwrap();
        assert_eq!(
            hp.finish(&reply.message, &reply.mac[..31]).err(),
            Some(Error::Confirm)
        );
    }

    #[test]
    fn codes_are_six_digits_and_rejection_sampled() {
        // 0xFFFFFFFF is above the limit and is skipped; then 4_293_999_999 % 10⁶ = 999_999.
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&u32::MAX.to_le_bytes());
        bytes.extend_from_slice(&4_293_999_999u32.to_le_bytes());
        assert_eq!(&draw_code(FixedRng::new(&bytes)), b"999999");
        assert_eq!(&draw_code(FixedRng::new(&7u32.to_le_bytes())), b"000007");
        assert_eq!(&display_code(b"481516"), b"481 516");
        let c = draw_code_system();
        assert!(c.iter().all(u8::is_ascii_digit));
    }
}
