//! The two handshakes, through `snow`:
//!
//! - **`Noise_NK_25519_ChaChaPoly_SHA256`** ([`Mode::Connect`]): the device knows the hub's
//!   static key (pinned at pairing) and has no static Noise key of its own. One round trip; only
//!   the holder of the hub's private key can complete it.
//! - **`Noise_NX_25519_ChaChaPoly_SHA256`** ([`Mode::Pair`]): the device does not know the hub
//!   yet; the hub sends its static key, encrypted, in message 2. Nobody is authenticated until
//!   the code's PAKE ([`crate::pake`]) has run over the channel.
//!
//! The device speaks first (frame 1: version, mode, message 1). The hub answers with message 2,
//! whose payload is the JSON `hub` message. Both sides then hold a [`Link`] and the same
//! handshake hash `h`, which the device's signature ([`crate::sign`]) and the PAKE bind to.

use alloc::vec;
use alloc::vec::Vec;

use snow::{params::NoiseParams, Builder, HandshakeState};

use crate::frame::{self, Mode};
use crate::transport::Link;
use crate::{Error, Result, HASH_LEN, KEY_LEN, MAX_NOISE_MESSAGE};

/// The hub's long-term link key: an X25519 key pair (ADR 0010, "The hub's long-term key").
pub struct HubKeyPair {
    pub private: [u8; KEY_LEN],
    pub public: [u8; KEY_LEN],
}

impl HubKeyPair {
    /// A new key pair from the system's randomness.
    pub fn generate() -> Result<HubKeyPair> {
        let k = Builder::new(params(Mode::Connect))
            .generate_keypair()
            .map_err(|_| Error::Random)?;
        Ok(HubKeyPair {
            private: k.private.as_slice().try_into().map_err(|_| Error::Key)?,
            public: k.public.as_slice().try_into().map_err(|_| Error::Key)?,
        })
    }

    /// The key pair of a private key (the hub keeps only the private half on disk).
    pub fn from_private(private: &[u8]) -> Result<HubKeyPair> {
        let private: [u8; KEY_LEN] = private.try_into().map_err(|_| Error::Key)?;
        let resolver = snow::resolvers::DefaultResolver;
        let mut dh = snow::resolvers::CryptoResolver::resolve_dh(
            &resolver,
            &snow::params::DHChoice::Curve25519,
        )
        .ok_or(Error::Key)?;
        dh.set(&private);
        let public = dh.pubkey().try_into().map_err(|_| Error::Key)?;
        Ok(HubKeyPair { private, public })
    }
}

fn params(mode: Mode) -> NoiseParams {
    // Both names are constants this crate parses; they cannot fail.
    mode.noise_name().parse().expect("noise params")
}

fn noise<T>(r: core::result::Result<T, snow::Error>) -> Result<T> {
    r.map_err(|_| Error::Noise)
}

/// The end of a handshake: the transport and what both sides agreed on.
pub struct Established {
    pub link: Link,
    /// The handshake hash after message 2: unique to this connection, the same on both sides.
    pub hash: [u8; HASH_LEN],
    /// The hub's static key: the one the device pinned (NK) or the one it just learned (NX).
    pub hub_key: [u8; KEY_LEN],
}

fn establish(hs: HandshakeState) -> Result<Established> {
    let hash: [u8; HASH_LEN] = hs
        .get_handshake_hash()
        .try_into()
        .map_err(|_| Error::Noise)?;
    let hub_key: Option<[u8; KEY_LEN]> = hs.get_remote_static().and_then(|k| k.try_into().ok());
    let initiator = hs.is_initiator();
    let transport = noise(hs.into_transport_mode())?;
    Ok(Established {
        link: Link::new(transport),
        hash,
        // On the hub's side the "hub key" is its own; the caller knows it. On the device's side
        // the remote static key is always there once message 2 was read.
        hub_key: if initiator {
            hub_key.ok_or(Error::Noise)?
        } else {
            [0; KEY_LEN]
        },
    })
}

// ---------- the device's side ----------

/// The device's handshake, between frame 1 and frame 2.
pub struct DeviceHandshake {
    hs: HandshakeState,
    mode: Mode,
}

impl DeviceHandshake {
    /// Connect (`NK`) to the hub whose link key the device pinned. Returns frame 1.
    pub fn connect(hub_key: &[u8; KEY_LEN]) -> Result<(DeviceHandshake, Vec<u8>)> {
        Self::start(Mode::Connect, Some(hub_key), None)
    }

    /// Ask to pair (`NX`). Returns frame 1.
    pub fn pair() -> Result<(DeviceHandshake, Vec<u8>)> {
        Self::start(Mode::Pair, None, None)
    }

    /// As [`connect`](Self::connect) or [`pair`](Self::pair) with a fixed ephemeral key: for the
    /// test vectors only. A fixed ephemeral key gives up forward secrecy and more.
    #[cfg(feature = "test-vectors")]
    pub fn start_for_test_vectors(
        mode: Mode,
        hub_key: Option<&[u8; KEY_LEN]>,
        ephemeral: &[u8; KEY_LEN],
    ) -> Result<(DeviceHandshake, Vec<u8>)> {
        Self::start(mode, hub_key, Some(ephemeral))
    }

    fn start(
        mode: Mode,
        hub_key: Option<&[u8; KEY_LEN]>,
        ephemeral: Option<&[u8; KEY_LEN]>,
    ) -> Result<(DeviceHandshake, Vec<u8>)> {
        let prologue = frame::prologue(mode);
        let mut b = noise(Builder::new(params(mode)).prologue(&prologue))?;
        if let Some(k) = hub_key {
            b = noise(b.remote_public_key(k))?;
        }
        if let Some(e) = ephemeral {
            b = b.fixed_ephemeral_key_for_testing_only(e);
        }
        let mut hs = noise(b.build_initiator())?;
        // NK: e (32) + the empty payload's tag (16). NX: e (32), the payload in clear (empty).
        let mut out = vec![0u8; frame::HEADER_LEN + 64];
        out[..frame::HEADER_LEN].copy_from_slice(&frame::header(mode));
        let n = noise(hs.write_message(&[], &mut out[frame::HEADER_LEN..]))?;
        out.truncate(frame::HEADER_LEN + n);
        Ok((DeviceHandshake { hs, mode }, out))
    }

    pub fn mode(&self) -> Mode {
        self.mode
    }

    /// Read frame 2: the hub's payload (the JSON `hub` message) and the established link.
    pub fn finish(mut self, frame2: &[u8]) -> Result<(Vec<u8>, Established)> {
        if frame2.len() > MAX_NOISE_MESSAGE {
            return Err(Error::TooLarge);
        }
        let mut payload = vec![0u8; frame2.len()];
        let n = noise(self.hs.read_message(frame2, &mut payload))?;
        payload.truncate(n);
        if !self.hs.is_handshake_finished() {
            return Err(Error::Noise);
        }
        Ok((payload, establish(self.hs)?))
    }
}

// ---------- the hub's side ----------

/// The hub's handshake after it read frame 1.
pub struct Accepted {
    hs: HandshakeState,
    mode: Mode,
}

impl Accepted {
    /// Read frame 1 with the hub's private link key. Fails on another version, an unknown mode,
    /// or a message 1 that does not verify (NK: made for another hub key, or changed).
    pub fn read(hub_private: &[u8; KEY_LEN], frame1: &[u8]) -> Result<Accepted> {
        Self::read_with(hub_private, frame1, None)
    }

    /// As [`read`](Self::read) with a fixed ephemeral key for message 2: test vectors only.
    #[cfg(feature = "test-vectors")]
    pub fn read_for_test_vectors(
        hub_private: &[u8; KEY_LEN],
        frame1: &[u8],
        ephemeral: &[u8; KEY_LEN],
    ) -> Result<Accepted> {
        Self::read_with(hub_private, frame1, Some(ephemeral))
    }

    fn read_with(
        hub_private: &[u8; KEY_LEN],
        frame1: &[u8],
        ephemeral: Option<&[u8; KEY_LEN]>,
    ) -> Result<Accepted> {
        let (mode, message) = frame::split_frame1(frame1)?;
        let prologue = frame::prologue(mode);
        let mut b = noise(
            noise(Builder::new(params(mode)).prologue(&prologue))?.local_private_key(hub_private),
        )?;
        if let Some(e) = ephemeral {
            b = b.fixed_ephemeral_key_for_testing_only(e);
        }
        let mut hs = noise(b.build_responder())?;
        // Message 1 carries an empty payload in both patterns; anything else is not ours.
        let mut payload = [0u8; 0];
        noise(hs.read_message(message, &mut payload))?;
        Ok(Accepted { hs, mode })
    }

    /// What the device asked for: connect or pair.
    pub fn mode(&self) -> Mode {
        self.mode
    }

    /// Write frame 2 with `payload` (the JSON `hub` message) and establish the link.
    pub fn respond(mut self, payload: &[u8]) -> Result<(Vec<u8>, Established)> {
        // e (32) + NX's encrypted s (48) + the payload and its tag.
        let len = 32 + 48 + payload.len() + crate::TAG_LEN;
        if len > MAX_NOISE_MESSAGE {
            return Err(Error::TooLarge);
        }
        let mut out = vec![0u8; len];
        let n = noise(self.hs.write_message(payload, &mut out))?;
        out.truncate(n);
        Ok((out, establish(self.hs)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Kind;

    fn shake(mode: Mode) -> (Established, Established, HubKeyPair) {
        let hub = HubKeyPair::generate().unwrap();
        let (dev, f1) = match mode {
            Mode::Connect => DeviceHandshake::connect(&hub.public).unwrap(),
            Mode::Pair => DeviceHandshake::pair().unwrap(),
        };
        let acc = Accepted::read(&hub.private, &f1).unwrap();
        assert_eq!(acc.mode(), mode);
        let (f2, hub_side) = acc.respond(br#"{"t":"hub"}"#).unwrap();
        let (payload, dev_side) = dev.finish(&f2).unwrap();
        assert_eq!(payload, br#"{"t":"hub"}"#);
        (dev_side, hub_side, hub)
    }

    #[test]
    fn both_patterns_agree_on_h_and_the_hub_key() {
        for mode in [Mode::Connect, Mode::Pair] {
            let (mut d, mut h, hub) = shake(mode);
            assert_eq!(d.hash, h.hash);
            assert_eq!(d.hub_key, hub.public);
            let mut ct = Vec::new();
            d.link.seal(Kind::Text, b"hello", &mut ct).unwrap();
            let mut pt = Vec::new();
            assert_eq!(h.link.open(&ct, &mut pt).unwrap(), Kind::Text);
            assert_eq!(pt, b"hello");
        }
    }

    #[test]
    fn frame1_sizes_match_the_readme() {
        let hub = HubKeyPair::generate().unwrap();
        assert_eq!(
            DeviceHandshake::connect(&hub.public).unwrap().1.len(),
            2 + 48
        );
        assert_eq!(DeviceHandshake::pair().unwrap().1.len(), 2 + 32);
    }

    #[test]
    fn the_public_half_comes_back_from_the_private() {
        let k = HubKeyPair::generate().unwrap();
        assert_eq!(
            HubKeyPair::from_private(&k.private).unwrap().public,
            k.public
        );
        assert_eq!(HubKeyPair::from_private(&[1; 31]).err(), Some(Error::Key));
    }

    #[test]
    fn nk_to_the_wrong_hub_key_fails_at_the_hub() {
        let hub = HubKeyPair::generate().unwrap();
        let other = HubKeyPair::generate().unwrap();
        let (_, f1) = DeviceHandshake::connect(&other.public).unwrap();
        assert_eq!(Accepted::read(&hub.private, &f1).err(), Some(Error::Noise));
    }

    #[test]
    fn a_hub_without_the_pinned_key_cannot_finish_nk() {
        // A fake hub answers with its own key: the device cannot read message 2.
        let hub = HubKeyPair::generate().unwrap();
        let fake = HubKeyPair::generate().unwrap();
        let (dev, f1) = DeviceHandshake::connect(&hub.public).unwrap();
        // The fake cannot even read message 1 (es needs the hub's private key) ...
        assert!(Accepted::read(&fake.private, &f1).is_err());
        // ... and a message 2 it makes for its own NK session does not verify on the device.
        let (_, f1b) = DeviceHandshake::connect(&fake.public).unwrap();
        let (f2, _) = Accepted::read(&fake.private, &f1b)
            .unwrap()
            .respond(b"{}")
            .unwrap();
        assert_eq!(dev.finish(&f2).err(), Some(Error::Noise));
    }

    #[test]
    fn changed_header_bytes_fail_the_handshake() {
        let hub = HubKeyPair::generate().unwrap();
        // A pair request relabelled as connect (or the other way round) does not verify: the
        // mode is in the prologue.
        let (_, mut f1) = DeviceHandshake::connect(&hub.public).unwrap();
        f1[1] = Mode::Pair as u8;
        assert!(Accepted::read(&hub.private, &f1).is_err());
        let (dev, f1) = DeviceHandshake::pair().unwrap();
        let mut relabelled = f1.clone();
        relabelled[1] = Mode::Connect as u8;
        // NX's message 1 is `e` in clear: the hub reads it as NK and fails (no es payload tag).
        assert!(Accepted::read(&hub.private, &relabelled).is_err());
        drop(dev);
    }

    #[test]
    fn truncated_and_changed_messages_fail() {
        let hub = HubKeyPair::generate().unwrap();
        let (dev, f1) = DeviceHandshake::connect(&hub.public).unwrap();
        assert!(Accepted::read(&hub.private, &f1[..f1.len() - 1]).is_err());
        assert!(Accepted::read(&hub.private, &f1[..1]).is_err());
        let (f2, _) = Accepted::read(&hub.private, &f1)
            .unwrap()
            .respond(b"{}")
            .unwrap();
        let mut bad = f2.clone();
        *bad.last_mut().unwrap() ^= 1;
        assert_eq!(dev.finish(&bad).err(), Some(Error::Noise));
    }
}
