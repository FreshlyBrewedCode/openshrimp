//! The device's two handshakes as state machines over frames (ADR 0010, sections 1 and 3;
//! `docs/agents/link.md`, "For the firmware task"). No I/O: the caller sends what they return
//! and feeds them what arrives. The cryptography is `shrimp-link`'s; this file is the order of
//! the steps and the device's messages, the same as the simulator's `client.ts`.
//!
//! - [`Connect`] (`NK`, pinned hub): frame 1; frame 2 must verify against the pinned key and
//!   name the pinned hub id; then a `hello` signed over `h` (separator `device-sign-in`), sealed
//!   as the first transport message. Any failure is [`Ending::CantVerify`].
//! - [`Pair`] (`NX`): frame 1; frame 2 carries the hub's key and its `hub` message; the device
//!   draws a fresh code and shows it; `pake-start` gets the device's SPAKE2 reply and mac;
//!   `pake-confirm` is checked **before** the device says who it is (`pair`, signed over `h`
//!   with `device-pairing`); `paired` gives the pin. No frame 2: [`Ending::NoWindow`].

use alloc::boxed::Box;
use alloc::string::String;
use alloc::vec::Vec;

use shrimp_link::pake::{self, DevicePake, Secret, CODE_LEN};
use shrimp_link::{sign, DeviceHandshake, Kind, Link, Mode};

use super::plan::Ending;
use super::store::Pin;
use crate::protocol::{pair_json, pake_reply_json, HubIntro, PairHubMessage};
use crate::sign_in::{decode_exact, from_base64url, to_base64url};

/// A connection to the pinned hub, between frame 1 and frame 2.
pub struct Connect {
    hs: DeviceHandshake,
    hub_id: [u8; 16],
}

/// `NK` done: the link (its first message, the `hello`, already sealed) and the hub's name.
pub struct Connected {
    pub link: Link,
    /// Frame 3: the sealed `hello`, to send before anything else.
    pub hello: Vec<u8>,
    pub hub_name: String,
    /// The newest protocol version the hub said in its `hub` message, and whether it announced
    /// the lifeline (`crate::update::lifeline`).
    pub hub_v: u32,
    pub lifeline: bool,
}

impl Connect {
    /// Starts `NK` to the pinned hub: frame 1.
    pub fn start(pin: &Pin) -> Result<(Connect, Vec<u8>), shrimp_link::Error> {
        let (hs, frame1) = DeviceHandshake::connect(&pin.key)?;
        Ok((
            Connect {
                hs,
                hub_id: pin.hub_id,
            },
            frame1,
        ))
    }

    /// Frame 2 arrived: check it, sign `hello` over `h` and seal it. `hello` makes the JSON from
    /// the public key and the signature (unpadded base64url) for the hub's `hub` message (its
    /// version: [`crate::protocol::hello_version`]; its `lifeline`: `image` and `order` may go).
    /// The signature carries the link's version, whatever `hello.v` says.
    pub fn finish(
        self,
        frame2: &[u8],
        seed: &[u8; 32],
        hello: impl FnOnce(&str, &str, &HubIntro) -> String,
    ) -> Result<Connected, Ending> {
        let (payload, mut done) = self.hs.finish(frame2).map_err(|_| Ending::CantVerify)?;
        let intro = HubIntro::parse(&payload).ok_or(Ending::CantVerify)?;
        let hub_id: [u8; 16] = decode_exact(&intro.hub_id).ok_or(Ending::CantVerify)?;
        if hub_id != self.hub_id {
            return Err(Ending::CantVerify);
        }
        let (public, sig) = sign::sign(seed, Mode::Connect, &hub_id, &done.hash);
        let text = hello(&to_base64url(&public), &to_base64url(&sig), &intro);
        let mut frame = Vec::new();
        done.link
            .seal(Kind::Text, text.as_bytes(), &mut frame)
            .map_err(|_| Ending::CantVerify)?;
        Ok(Connected {
            link: done.link,
            hello: frame,
            hub_v: intro.v,
            lifeline: intro.lifeline.is_some(),
            hub_name: intro.name,
        })
    }
}

/// What the pairing screen shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PairShow {
    /// The code (six ASCII digits), the hub's name and the QR secret of this session (the
    /// pairing address next to the code carries it, `shrimp_link::address`; #147).
    Code {
        code: [u8; CODE_LEN],
        hub: String,
        secret: [u8; QR_SECRET_LEN],
    },
    /// The code was typed, the PAKE runs: "Checking…".
    Checking { hub: String },
}

/// What one frame did: something to send, a new screen, or the end of the attempt (with the
/// pin after `paired`).
#[derive(Debug, Default)]
pub struct PairStep {
    pub send: Option<Vec<u8>>,
    pub show: Option<PairShow>,
    pub end: Option<Ending>,
    pub pin: Option<Pin>,
    /// With the pin: the hub's firmware key from `paired` (ADR 0015), offered inside the pairing
    /// channel after both confirmations; the device asks before it keeps it
    /// (`crate::update::trust`). None from a hub that sends none, or one that is not 32 bytes.
    pub fw_key: Option<[u8; 32]>,
}

enum State {
    /// Frame 1 sent; waiting for frame 2 (boxed: a handshake state is large, and the session
    /// lives on the link thread's small stack).
    Hello(Box<DeviceHandshake>),
    /// Frame 2 read, the code shown; waiting for `pake-start`.
    Code(Session),
    /// `pake-reply` sent; waiting for `pake-confirm`.
    Checking(Session, DevicePake),
    /// `pair` sent; waiting for `paired`.
    Identity(Session),
    Done,
}

struct Session {
    link: Link,
    hash: [u8; 32],
    hub_id: [u8; 16],
    hub_key: [u8; 32],
    hub: String,
    code: [u8; CODE_LEN],
    secret: [u8; QR_SECRET_LEN],
}

/// The QR secret's length (`shrimp_link::address::SECRET_LEN`).
pub const QR_SECRET_LEN: usize = shrimp_link::address::SECRET_LEN;

/// One pairing attempt: one pair-mode link, one code.
pub struct Pair {
    state: State,
    device: String,
    firmware: String,
}

impl Pair {
    /// Asks to pair (`NX`): frame 1. `device` and `firmware` go into `pair`.
    pub fn start(device: &str, firmware: &str) -> Result<(Pair, Vec<u8>), shrimp_link::Error> {
        let (hs, frame1) = DeviceHandshake::pair()?;
        Ok((
            Pair {
                state: State::Hello(Box::new(hs)),
                device: device.into(),
                firmware: firmware.into(),
            },
            frame1,
        ))
    }

    /// The code on screen now, if any (for the owner at the cable: the serial command).
    pub fn code(&self) -> Option<[u8; CODE_LEN]> {
        match &self.state {
            State::Code(s) => Some(s.code),
            _ => None,
        }
    }

    /// The link closed (the hub closed it, or the socket dropped) before an outcome.
    pub fn closed(&mut self) -> Ending {
        let before = matches!(self.state, State::Hello(_));
        self.state = State::Done;
        if before {
            Ending::NoWindow
        } else {
            Ending::Dropped
        }
    }

    /// One frame from the hub. `seed`: the device's key, for `pair`.
    pub fn frame(&mut self, frame: &[u8], seed: &[u8; 32]) -> PairStep {
        match core::mem::replace(&mut self.state, State::Done) {
            State::Hello(hs) => self.frame2(*hs, frame),
            State::Done => PairStep::default(),
            State::Code(mut s) => match open(&mut s, frame) {
                // The typed code, or (ADR 0010, the phone app's flow) the scanned QR code's secret:
                // the same PAKE with the other password.
                Some(PairHubMessage::PakeStart { via, m }) if via == "code" || via == "qr" => {
                    let Some(m) = from_base64url(&m) else {
                        return failed();
                    };
                    let secret = if via == "qr" {
                        Secret::Qr(&s.secret)
                    } else {
                        Secret::Code(&s.code)
                    };
                    let Ok((pake, reply)) = DevicePake::reply(secret, &s.hash, &m) else {
                        return failed();
                    };
                    let json =
                        pake_reply_json(&to_base64url(&reply.message), &to_base64url(&reply.mac));
                    let Some(send) = seal(&mut s, &json) else {
                        return failed();
                    };
                    let hub = s.hub.clone();
                    self.state = State::Checking(s, pake);
                    PairStep {
                        send: Some(send),
                        show: Some(PairShow::Checking { hub }),
                        ..PairStep::default()
                    }
                }
                Some(PairHubMessage::PakeFail) | Some(_) | None => failed(),
            },
            State::Checking(mut s, pake) => match open(&mut s, frame) {
                Some(PairHubMessage::PakeConfirm { mac }) => {
                    // A fake hub's mac ends here: the identity is never sent.
                    let ok = from_base64url(&mac).is_some_and(|mac| pake.confirm(&mac).is_ok());
                    if !ok {
                        return failed();
                    }
                    let (public, sig) = sign::sign(seed, Mode::Pair, &s.hub_id, &s.hash);
                    let json = pair_json(
                        &self.device,
                        &self.firmware,
                        &to_base64url(&public),
                        &to_base64url(&sig),
                    );
                    let Some(send) = seal(&mut s, &json) else {
                        return failed();
                    };
                    self.state = State::Identity(s);
                    PairStep {
                        send: Some(send),
                        ..PairStep::default()
                    }
                }
                _ => failed(),
            },
            State::Identity(mut s) => match open(&mut s, frame) {
                Some(PairHubMessage::Paired { fwkey, .. }) => PairStep {
                    end: Some(Ending::Paired),
                    fw_key: fwkey.as_deref().and_then(decode_exact::<32>),
                    pin: Some(Pin {
                        hub_id: s.hub_id,
                        key: s.hub_key,
                        name: s.hub,
                    }),
                    ..PairStep::default()
                },
                _ => failed(),
            },
        }
    }

    fn frame2(&mut self, hs: DeviceHandshake, frame: &[u8]) -> PairStep {
        // Frame 2 that does not verify, or carries no `hub` message: not a hub to pair with.
        let no = || PairStep {
            end: Some(Ending::NoWindow),
            ..PairStep::default()
        };
        let Ok((payload, done)) = hs.finish(frame) else {
            return no();
        };
        let Some(intro) = HubIntro::parse(&payload) else {
            return no();
        };
        let Some(hub_id) = decode_exact::<16>(&intro.hub_id) else {
            return no();
        };
        // A fresh code and QR secret for this link; they die with it.
        let code = pake::draw_code_system();
        let secret = shrimp_link::address::draw_secret_system();
        let hub = intro.name;
        self.state = State::Code(Session {
            link: done.link,
            hash: done.hash,
            hub_id,
            hub_key: done.hub_key,
            hub: hub.clone(),
            code,
            secret,
        });
        PairStep {
            show: Some(PairShow::Code { code, hub, secret }),
            ..PairStep::default()
        }
    }
}

fn failed() -> PairStep {
    PairStep {
        end: Some(Ending::Failed),
        ..PairStep::default()
    }
}

/// Opens a transport frame into a pairing message; None if it does not verify or is not one.
fn open(s: &mut Session, frame: &[u8]) -> Option<PairHubMessage> {
    let mut body = Vec::new();
    match s.link.open(frame, &mut body).ok()? {
        Kind::Text => PairHubMessage::parse(core::str::from_utf8(&body).ok()?).ok(),
        _ => None,
    }
}

fn seal(s: &mut Session, json: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    s.link.seal(Kind::Text, json.as_bytes(), &mut out).ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    //! The device's sessions against a hub made of the crate's hub side, step for step as the
    //! hub's pairing core (`packages/hub/src/pairing.ts`) runs them. The same sessions against
    //! the real pairing core (TypeScript) run in `tests/pair_with_hub.rs`.
    use super::*;
    use alloc::format;
    use shrimp_link::pake::HubPake;
    use shrimp_link::{Accepted, HubKeyPair};

    const SEED: [u8; 32] = [7; 32];
    const HUB_ID: [u8; 16] = [3; 16];

    struct Hub {
        keys: HubKeyPair,
    }

    impl Hub {
        fn new() -> Hub {
            Hub {
                keys: HubKeyPair::generate().unwrap(),
            }
        }
        fn intro(&self) -> Vec<u8> {
            format!(
                r#"{{"t":"hub","v":3,"hubId":"{}","name":"Den"}}"#,
                to_base64url(&HUB_ID)
            )
            .into_bytes()
        }
        fn accept(&self, frame1: &[u8]) -> (Vec<u8>, shrimp_link::Established) {
            Accepted::read(&self.keys.private, frame1)
                .unwrap()
                .respond(&self.intro())
                .unwrap()
        }
        fn pin(&self) -> Pin {
            Pin {
                hub_id: HUB_ID,
                key: self.keys.public,
                name: "Den".into(),
            }
        }
    }

    fn seal_text(link: &mut Link, s: &str) -> Vec<u8> {
        let mut out = Vec::new();
        link.seal(Kind::Text, s.as_bytes(), &mut out).unwrap();
        out
    }

    fn open_text(link: &mut Link, f: &[u8]) -> String {
        let mut out = Vec::new();
        assert_eq!(link.open(f, &mut out).unwrap(), Kind::Text);
        String::from_utf8(out).unwrap()
    }

    fn json(s: &str) -> serde_json::Value {
        serde_json::from_str(s).unwrap()
    }

    /// Runs a pairing to `pake-start` with `typed`; returns the device, the hub's link and `h`.
    fn to_reply(
        hub: &Hub,
        typed: Option<&[u8]>,
    ) -> (Pair, shrimp_link::Established, PairStep, [u8; 6]) {
        let (mut dev, f1) = Pair::start("shrimp-c6", "0.1.0+test").unwrap();
        let (f2, mut est) = hub.accept(&f1);
        let step = dev.frame(&f2, &SEED);
        let Some(PairShow::Code {
            code, hub: name, ..
        }) = step.show
        else {
            panic!("no code shown")
        };
        assert_eq!(name, "Den");
        assert_eq!(dev.code(), Some(code));
        let (pake, m) = HubPake::start(Secret::Code(typed.unwrap_or(&code)), &est.hash).unwrap();
        let start = seal_text(
            &mut est.link,
            &format!(
                r#"{{"t":"pake-start","via":"code","m":"{}"}}"#,
                to_base64url(&m)
            ),
        );
        let step = dev.frame(&start, &SEED);
        assert_eq!(step.show, Some(PairShow::Checking { hub: "Den".into() }));
        assert_eq!(dev.code(), None, "the code is not printed once it was used");
        let reply = json(&open_text(&mut est.link, &step.send.unwrap()));
        assert_eq!(reply["t"], "pake-reply");
        let mac = from_base64url(reply["mac"].as_str().unwrap()).unwrap();
        let dm = from_base64url(reply["m"].as_str().unwrap()).unwrap();
        let result = pake.finish(&dm, &mac);
        let mut s = PairStep::default();
        match result {
            Ok(hub_mac) => {
                let confirm = seal_text(
                    &mut est.link,
                    &format!(
                        r#"{{"t":"pake-confirm","mac":"{}"}}"#,
                        to_base64url(&hub_mac)
                    ),
                );
                s = dev.frame(&confirm, &SEED);
            }
            Err(_) => s.end = Some(Ending::Failed),
        }
        (dev, est, s, code)
    }

    #[test]
    fn pairs_then_connects_with_the_pin() {
        let hub = Hub::new();
        let (mut dev, mut est, step, _) = to_reply(&hub, None);
        // The identity, only now, signed over h with the pairing separator.
        let pair = json(&open_text(&mut est.link, &step.send.unwrap()));
        assert_eq!(
            (pair["t"].as_str(), pair["v"].as_u64()),
            (Some("pair"), Some(3))
        );
        let key: [u8; 32] = decode_exact(pair["key"].as_str().unwrap()).unwrap();
        let sig: [u8; 64] = decode_exact(pair["sig"].as_str().unwrap()).unwrap();
        let vk = ed25519_dalek::VerifyingKey::from_bytes(&key).unwrap();
        let payload = sign::payload(Mode::Pair, &HUB_ID, &est.hash, &key);
        vk.verify_strict(&payload, &ed25519_dalek::Signature::from_bytes(&sig))
            .unwrap();
        // `paired` brings the hub's firmware key (ADR 0015): the device asks before it keeps it.
        let fwkey = to_base64url(&[5; 32]);
        let paired = seal_text(
            &mut est.link,
            &format!(r#"{{"t":"paired","name":"desk","fwkey":"{fwkey}"}}"#),
        );
        let step = dev.frame(&paired, &SEED);
        assert_eq!(step.end, Some(Ending::Paired));
        assert_eq!(step.fw_key, Some([5; 32]));
        let pin = step.pin.unwrap();
        assert_eq!(pin, hub.pin());

        // Connect with the pin: NK verifies, hello is signed over the new h.
        let (c, f1) = Connect::start(&pin).unwrap();
        let (f2, mut est) = hub.accept(&f1);
        let done = c
            .finish(&f2, &SEED, |k, s, _| {
                format!(r#"{{"t":"hello","v":3,"key":"{k}","sig":"{s}"}}"#)
            })
            .unwrap();
        assert_eq!(done.hub_name, "Den");
        let hello = json(&open_text(&mut est.link, &done.hello));
        let sig: [u8; 64] = decode_exact(hello["sig"].as_str().unwrap()).unwrap();
        let payload = sign::payload(Mode::Connect, &HUB_ID, &est.hash, &key);
        vk.verify_strict(&payload, &ed25519_dalek::Signature::from_bytes(&sig))
            .unwrap();
        // The link carries on both ways.
        let mut link = done.link;
        let up = seal_text(&mut est.link, r#"{"t":"ack","n":1}"#);
        assert_eq!(open_text(&mut link, &up), r#"{"t":"ack","n":1}"#);
    }

    #[test]
    fn a_scanned_qr_code_pairs_with_its_secret_and_only_with_it() {
        // ADR 0010's QR path (the phone app, ADR 0014): `pake-start` `via: "qr"` with the
        // secret the pairing address carried; the typed code does not work as a QR secret.
        let hub = Hub::new();
        for right in [true, false] {
            let (mut dev, f1) = Pair::start("shrimp-c6", "x").unwrap();
            let (f2, mut est) = hub.accept(&f1);
            let Some(PairShow::Code { secret, .. }) = dev.frame(&f2, &SEED).show else {
                panic!("no code shown")
            };
            let other = [secret[0] ^ 1; 16];
            let (pake, m) =
                HubPake::start(Secret::Qr(if right { &secret } else { &other }), &est.hash)
                    .unwrap();
            let start = seal_text(
                &mut est.link,
                &format!(
                    r#"{{"t":"pake-start","via":"qr","m":"{}"}}"#,
                    to_base64url(&m)
                ),
            );
            let step = dev.frame(&start, &SEED);
            let reply = json(&open_text(&mut est.link, &step.send.unwrap()));
            let mac = from_base64url(reply["mac"].as_str().unwrap()).unwrap();
            let dm = from_base64url(reply["m"].as_str().unwrap()).unwrap();
            assert_eq!(pake.finish(&dm, &mac).is_ok(), right);
        }
        // Two sessions, two secrets.
        let (mut a, f1) = Pair::start("shrimp-c6", "x").unwrap();
        let (f2, _) = hub.accept(&f1);
        let (mut b, g1) = Pair::start("shrimp-c6", "x").unwrap();
        let (g2, _) = hub.accept(&g1);
        let sa = match a.frame(&f2, &SEED).show {
            Some(PairShow::Code { secret, .. }) => secret,
            _ => panic!(),
        };
        let sb = match b.frame(&g2, &SEED).show {
            Some(PairShow::Code { secret, .. }) => secret,
            _ => panic!(),
        };
        assert_ne!(sa, sb);
    }

    #[test]
    fn a_wrong_code_fails_and_sends_no_identity() {
        let hub = Hub::new();
        let (_, _, step, code) = to_reply(&hub, Some(b"000000"));
        if &code == b"000000" {
            return; // one in a million: the typed code was right
        }
        assert_eq!(step.end, Some(Ending::Failed));
        assert!(step.send.is_none());
    }

    #[test]
    fn pake_fail_and_a_fake_hubs_mac_fail() {
        let hub = Hub::new();
        // pake-fail after the reply.
        let (mut dev, f1) = Pair::start("shrimp-c6", "x").unwrap();
        let (f2, mut est) = hub.accept(&f1);
        dev.frame(&f2, &SEED);
        let (_, m) = HubPake::start(Secret::Code(b"123456"), &est.hash).unwrap();
        let start = seal_text(
            &mut est.link,
            &format!(
                r#"{{"t":"pake-start","via":"code","m":"{}"}}"#,
                to_base64url(&m)
            ),
        );
        assert!(dev.frame(&start, &SEED).send.is_some());
        let fail = seal_text(&mut est.link, r#"{"t":"pake-fail"}"#);
        assert_eq!(dev.frame(&fail, &SEED).end, Some(Ending::Failed));
        // A made-up confirmation: Failed, no identity.
        let (mut dev, f1) = Pair::start("shrimp-c6", "x").unwrap();
        let (f2, mut est) = hub.accept(&f1);
        dev.frame(&f2, &SEED);
        let (_, m) = HubPake::start(Secret::Code(b"123456"), &est.hash).unwrap();
        let start = seal_text(
            &mut est.link,
            &format!(
                r#"{{"t":"pake-start","via":"code","m":"{}"}}"#,
                to_base64url(&m)
            ),
        );
        dev.frame(&start, &SEED);
        let fake = seal_text(
            &mut est.link,
            &format!(
                r#"{{"t":"pake-confirm","mac":"{}"}}"#,
                to_base64url(&[1u8; 32])
            ),
        );
        let step = dev.frame(&fake, &SEED);
        assert_eq!(step.end, Some(Ending::Failed));
        assert!(step.send.is_none());
    }

    #[test]
    fn out_of_order_or_unverified_frames_fail_after_frame_2() {
        let hub = Hub::new();
        let (mut dev, f1) = Pair::start("shrimp-c6", "x").unwrap();
        let (f2, mut est) = hub.accept(&f1);
        dev.frame(&f2, &SEED);
        let early = seal_text(&mut est.link, r#"{"t":"paired","name":"x"}"#);
        assert_eq!(dev.frame(&early, &SEED).end, Some(Ending::Failed));
        let (mut dev, f1) = Pair::start("shrimp-c6", "x").unwrap();
        let (f2, _) = hub.accept(&f1);
        dev.frame(&f2, &SEED);
        assert_eq!(dev.frame(&[0u8; 40], &SEED).end, Some(Ending::Failed));
    }

    #[test]
    fn closing_before_frame_2_is_no_window_after_it_dropped() {
        let hub = Hub::new();
        let (mut dev, _) = Pair::start("shrimp-c6", "x").unwrap();
        assert_eq!(dev.closed(), Ending::NoWindow);
        let (mut dev, f1) = Pair::start("shrimp-c6", "x").unwrap();
        let (f2, _) = hub.accept(&f1);
        dev.frame(&f2, &SEED);
        assert_eq!(dev.closed(), Ending::Dropped);
        // Garbage as frame 2: not a hub to pair with.
        let (mut dev, _) = Pair::start("shrimp-c6", "x").unwrap();
        assert_eq!(dev.frame(&[1, 2, 3], &SEED).end, Some(Ending::NoWindow));
    }

    #[test]
    fn connect_cannot_verify_another_key_or_hub_id() {
        let hub = Hub::new();
        let other = Hub::new();
        // Frame 1 made for the pinned key reaches a hub with another key: no frame 2 at all.
        let (_, f1) = Connect::start(&hub.pin()).unwrap();
        assert!(Accepted::read(&other.keys.private, &f1).is_err());
        // A frame 2 that does not verify.
        let (c, _) = Connect::start(&hub.pin()).unwrap();
        assert!(matches!(
            c.finish(&[0u8; 64], &SEED, |_, _, _| String::new()),
            Err(Ending::CantVerify)
        ));
        // The right key but another hub id in the `hub` message.
        let mut pin = hub.pin();
        pin.hub_id = [4; 16];
        let (c, f1) = Connect::start(&pin).unwrap();
        let (f2, _) = hub.accept(&f1);
        assert!(matches!(
            c.finish(&f2, &SEED, |_, _, _| String::new()),
            Err(Ending::CantVerify)
        ));
    }
}
