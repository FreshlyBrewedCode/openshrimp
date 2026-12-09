//! The framing (README, "Link"):
//!
//! | Frame       | Direction    | Bytes                                                          |
//! | ----------- | ------------ | -------------------------------------------------------------- |
//! | 1           | device → hub | `0x03` · mode · Noise message 1                                |
//! | 2           | hub → device | Noise message 2; its payload is the JSON `hub` message         |
//! | 3 and after | both         | one Noise transport message: kind (1 byte) · body              |
//!
//! The two clear bytes of frame 1 are bound into the handshake through the [`prologue`], so a
//! changed byte fails the handshake. The kind byte travels encrypted.

use crate::{Error, Result, VERSION};

/// What the device asks for in frame 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Mode {
    /// `NK`: a paired device connects to the hub whose key it pinned.
    Connect = 0x01,
    /// `NX`: an unpaired device asks to pair; it learns the hub's key in message 2.
    Pair = 0x02,
}

impl Mode {
    pub fn from_byte(b: u8) -> Result<Mode> {
        match b {
            0x01 => Ok(Mode::Connect),
            0x02 => Ok(Mode::Pair),
            other => Err(Error::Mode(other)),
        }
    }

    /// The Noise protocol name of this mode's pattern.
    pub const fn noise_name(self) -> &'static str {
        match self {
            Mode::Connect => NK,
            Mode::Pair => NX,
        }
    }
}

pub const NK: &str = "Noise_NK_25519_ChaChaPoly_SHA256";
pub const NX: &str = "Noise_NX_25519_ChaChaPoly_SHA256";

/// The bytes in front of Noise message 1.
pub const HEADER_LEN: usize = 2;
/// `openshrimp/link` · `0x00` · version (4 bytes, big-endian) · mode.
pub const PROLOGUE_LEN: usize = 15 + 1 + 4 + 1;

/// What both sides mix into the handshake before message 1.
pub fn prologue(mode: Mode) -> [u8; PROLOGUE_LEN] {
    let mut p = [0u8; PROLOGUE_LEN];
    p[..15].copy_from_slice(b"openshrimp/link");
    // p[15] stays 0x00
    p[16..20].copy_from_slice(&u32::from(VERSION).to_be_bytes());
    p[20] = mode as u8;
    p
}

/// Frame 1's header: the version and the mode, then Noise message 1.
pub fn header(mode: Mode) -> [u8; HEADER_LEN] {
    [VERSION, mode as u8]
}

/// Split frame 1 into its mode and Noise message 1. Checks the version first, so a device of
/// another version gets [`Error::Version`] whatever its mode byte says.
pub fn split_frame1(frame: &[u8]) -> Result<(Mode, &[u8])> {
    if frame.len() < HEADER_LEN {
        return Err(Error::Truncated);
    }
    if frame[0] != VERSION {
        return Err(Error::Version(frame[0]));
    }
    Ok((Mode::from_byte(frame[1])?, &frame[HEADER_LEN..]))
}

/// What a transport frame carries: the first byte inside the encryption.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// One JSON message of the protocol (UTF-8): what a version 2 WebSocket text frame carried.
    Text,
    /// Bytes the protocol defines for binary frames (voice's audio, #119): what a version 2
    /// WebSocket binary frame carried. Their own layout starts with their own type byte.
    Binary,
    /// A kind this side does not know. A receiver ignores it (a newer peer's addition); the link
    /// stays up, since the frame did verify.
    Other(u8),
}

impl Kind {
    pub const TEXT: u8 = 0x01;
    pub const BINARY: u8 = 0x02;

    pub const fn byte(self) -> u8 {
        match self {
            Kind::Text => Self::TEXT,
            Kind::Binary => Self::BINARY,
            Kind::Other(b) => b,
        }
    }

    pub const fn from_byte(b: u8) -> Kind {
        match b {
            Self::TEXT => Kind::Text,
            Self::BINARY => Kind::Binary,
            other => Kind::Other(other),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prologue_is_21_bytes_with_version_and_mode() {
        let p = prologue(Mode::Pair);
        assert_eq!(p.len(), 21);
        assert_eq!(&p[..16], b"openshrimp/link\0");
        assert_eq!(&p[16..], &[0, 0, 0, 3, 2]);
    }

    #[test]
    fn frame1_header_is_checked_version_first() {
        assert_eq!(split_frame1(&[3]), Err(Error::Truncated));
        assert_eq!(split_frame1(&[2, 1, 0]), Err(Error::Version(2)));
        assert_eq!(split_frame1(&[2, 9]), Err(Error::Version(2)));
        assert_eq!(split_frame1(&[3, 9, 0]), Err(Error::Mode(9)));
        let (mode, rest) = split_frame1(&[3, 1, 7, 8]).unwrap();
        assert_eq!((mode, rest), (Mode::Connect, &[7u8, 8][..]));
        // A version 2 hello is text: its first byte is `{`.
        assert_eq!(
            split_frame1(b"{\"t\":\"hello\"}"),
            Err(Error::Version(b'{'))
        );
    }

    #[test]
    fn kinds_round_trip() {
        for b in 0..=255u8 {
            assert_eq!(Kind::from_byte(b).byte(), b);
        }
        assert_eq!(Kind::from_byte(1), Kind::Text);
        assert_eq!(Kind::from_byte(2), Kind::Binary);
    }
}
