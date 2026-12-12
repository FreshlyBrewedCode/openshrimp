//! The device link, protocol version 3 (ADR 0010; wire format in `packages/protocol/README.md`,
//! "Link" and "Pairing"). One implementation for the three places that speak it: the board
//! (natively), the hub and the browser's simulator (as WebAssembly, `crates/shrimp-link-wasm`).
//!
//! State machines over bytes, no I/O: the caller moves frames over its transport (a WebSocket's
//! binary frames now, GATT writes later) and keeps the keys.
//!
//! - [`frame`]: the clear bytes in front of handshake message 1, the prologue, the payload kinds.
//! - [`handshake`]: Noise `NK` to connect (the device knows the hub's key) and `NX` to pair
//!   (it learns it), through `snow`. Both end in a [`Link`] and the handshake hash `h`.
//! - [`transport`]: the [`Link`]: one Noise transport message per frame, a kind byte inside.
//! - [`sign`]: the 110-byte payload the device signs over `h`, and the signature.
//! - [`pake`]: the typed code's PAKE (SPAKE2 bound to `h`) and its key confirmation.
//! - [`address`]: the pairing address the shrimp's QR code carries (the key and the QR secret).
//! - [`rng`]: the system's randomness as `rand_core` wants it.
//!
//! **No cryptography of our own.** `snow` does Noise, `spake2` the PAKE, `hkdf` and `hmac` the
//! confirmation, `ed25519-dalek` the signature. This crate adds framing, the order of steps and
//! the byte layouts, each with test vectors (`tests/vectors.rs`).
//!
//! **Allocation.** A handshake allocates (once per connection); the transport does not, once its
//! buffers have grown to the largest message (the board encrypts in buffers it keeps, as the
//! spike measured: 0.11 ms per 200 B, 1.6 ms per 4 KB on the C6).
#![no_std]

extern crate alloc;
#[cfg(test)]
extern crate std;

pub mod address;
pub mod frame;
pub mod handshake;
pub mod pake;
pub mod rng;
pub mod sign;
pub mod transport;
#[cfg(feature = "test-vectors")]
pub mod vectors;

pub use frame::{Kind, Mode};
pub use handshake::{Accepted, DeviceHandshake, Established, HubKeyPair};
pub use transport::Link;

/// The protocol version this crate speaks: the first byte of every connection.
pub const VERSION: u8 = 3;
/// A Noise static or ephemeral public key (X25519), and a private one.
pub const KEY_LEN: usize = 32;
/// The handshake hash `h` (SHA-256).
pub const HASH_LEN: usize = 32;
/// The hub id (16 bytes, the hub's name in signatures; ADR 0009).
pub const HUB_ID_LEN: usize = 16;
/// A Noise message is at most this long (the framework's limit).
pub const MAX_NOISE_MESSAGE: usize = 65_535;
/// The AEAD tag on every encrypted message.
pub const TAG_LEN: usize = 16;
/// The longest body one transport frame carries: a Noise message less the tag and the kind byte.
pub const MAX_BODY: usize = MAX_NOISE_MESSAGE - TAG_LEN - 1;

/// What went wrong. Every error ends the connection: no state machine here recovers, and none
/// says more than this about why (a peer learns nothing from the answer it does not get).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// Frame 1 is shorter than its header, or a message is shorter than a tag.
    Truncated,
    /// Frame 1 names another protocol version.
    Version(u8),
    /// Frame 1 names a mode this crate does not know.
    Mode(u8),
    /// A Noise message did not verify (a wrong key, a changed byte, a replayed or reordered
    /// frame) or had the wrong length.
    Noise,
    /// A body is longer than [`MAX_BODY`], or an output buffer is too small.
    TooLarge,
    /// The link failed earlier and is closed.
    Closed,
    /// A PAKE message had the wrong length or was not a valid group element.
    Pake,
    /// A confirmation mac did not match: the other side did not know the code.
    Confirm,
    /// The pairing secret is not six ASCII digits (or a 16-byte QR secret).
    Secret,
    /// A key is not a valid key (a private key of the wrong length, an Ed25519 seed).
    Key,
    /// The system gave no randomness.
    Random,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Error::Truncated => f.write_str("truncated frame"),
            Error::Version(v) => write!(f, "protocol version {v}, not {VERSION}"),
            Error::Mode(m) => write!(f, "unknown mode {m}"),
            Error::Noise => f.write_str("noise message did not verify"),
            Error::TooLarge => f.write_str("message too large"),
            Error::Closed => f.write_str("link closed"),
            Error::Pake => f.write_str("bad pake message"),
            Error::Confirm => f.write_str("confirmation did not match"),
            Error::Secret => f.write_str("not a pairing secret"),
            Error::Key => f.write_str("not a valid key"),
            Error::Random => f.write_str("no randomness"),
        }
    }
}

pub type Result<T> = core::result::Result<T, Error>;
