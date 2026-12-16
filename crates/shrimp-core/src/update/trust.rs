//! Trusting the pinned hub's firmware key (ADR 0015, section 2; epic #174's task 4): the device's
//! side, as a plain state machine the firmware feeds and the host tests.
//!
//! A shrimp trusts two kinds of signer: the release keys compiled in, and **its own hub's
//! firmware key**, which it keeps with the hub binding (`h0_fwkey`, `crate::link::store`) only
//! after a Yes on its panel. The hub offers the key in two places, both authenticated as the
//! pinned hub:
//!
//! - **at pairing** ([`Via::Pairing`]): inside the pairing channel, in `paired` (`fwkey`), after
//!   both PAKE confirmations; the device pins the hub and asks;
//! - **over the pinned link** ([`Via::Pinned`]): the hub's `firmware-key` on an `NK` link to the
//!   pinned hub, started by the owner (`openshrimp device trust-firmware <name>`). This is how a
//!   shrimp paired before the key existed is asked (ADR 0015, open point 1), and how a hub with a
//!   new key asks again (open point 2).
//!
//! The rules, each in one place:
//!
//! - **Only the pinned hub is heard** ([`Trust::offer`]): an offer on any other link
//!   ([`Via::Other`]: clear text, a pairing that did not finish, another hub) or with no hub
//!   pinned does nothing at all.
//! - **Only a press on the device answers** ([`Trust::answer`]): nothing the hub sends can say
//!   Yes. The question is the control centre's page ([`crate::control::Page::Trust`]): the
//!   right button's whole hold says Yes (a tap never does, `crate::control::QUESTION_YES_BY_TAP`);
//!   the left hold, a tap on No or leaving it on purpose (the middle hold, a flick up:
//!   `crate::control::Control::leave`) says No. Closed any other way (the screen going off) it
//!   is not answered and shows again.
//! - **Never replaced silently** (open point 2, [`Trust::offer`]): a key that differs from the one
//!   kept asks again, worded so the change shows ("Trust the new firmware key from <hub>?"). Until that
//!   Yes the old key stays; a No keeps it (nothing changes on a No).
//! - **Kept for the hub that asked** ([`Trust::answer`]): a Yes keeps the key only while the hub
//!   that offered it is still the pinned one (same hub id); a hub forgotten meanwhile gets nothing.
//! - **Goes with the binding** (open point 3): "Forget hub" and `not-paired` drop the key
//!   (`crate::link::store::forget`) and close a question that is open ([`Trust::forget`]).
//! - **A key already kept is not asked again**: the device answers `trusted` and writes nothing,
//!   so an offer repeated (by the owner, or replayed by anyone who could) changes nothing.
//! - **One question at a time:** while one is open, another key is answered `busy`; the same key
//!   again is answered `asking`.
//! - **A No holds for this boot** ([`Trust::offer`]): after a No (or leaving the question, which
//!   is a No), the hub that asked is not asked again, whatever key it offers, until the shrimp
//!   restarts or pairs again; its offers are answered `declined-earlier` and show nothing. A hub
//!   restart or a new link does not reset it (it lives in the main loop, not the link). Someone
//!   who said No by mistake restarts the shrimp (Power off, then on), and the owner asks again.
//! - **Only an input begun on the question answers it** (`crate::control::Control::accepts`):
//!   the firmware opens it only while no button is down and no finger is on the glass, and a
//!   press or a touch that began before it appeared (plus a short guard) neither says Yes nor
//!   leaves it.
//!
//! The answers ([`Reply`], `firmware-trust` on the wire) wait in an outbox until the device is on
//! the encrypted link to its pinned hub ([`Trust::take_replies`]).
//!
//! ADR 0015's open points 1 to 3 are not decided yet: these rules follow its recommendations, read
//! the conservative way where they leave room (ask more, trust less).

use alloc::string::{String, ToString};
use alloc::vec::Vec;
use serde_json::{Map, Value};

/// Where an offer of a firmware key came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Via {
    /// Inside the pairing channel (`paired`'s `fwkey`), after both PAKE confirmations.
    Pairing,
    /// `firmware-key` on the `NK` link to the pinned hub.
    Pinned,
    /// Anywhere else: the clear-text version 2 link, a pair-mode link before `paired`, a link
    /// that is not to the pinned hub. Never heard.
    Other,
}

/// The device's answer to an offer (`firmware-trust`'s `state`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer {
    /// The question is on screen; the answer follows.
    Asking,
    /// The key is kept: firmware it signs installs (as the policy says).
    Trusted,
    /// The person said No (or left the question): nothing changed.
    Declined,
    /// Another question about another key is open: this offer was not asked.
    Busy,
    /// The person said No to this hub earlier this boot: not asked again until the shrimp
    /// restarts or pairs again. Nothing showed.
    DeclinedEarlier,
}

impl Answer {
    pub fn name(self) -> &'static str {
        match self {
            Answer::Asking => "asking",
            Answer::Trusted => "trusted",
            Answer::Declined => "declined",
            Answer::Busy => "busy",
            Answer::DeclinedEarlier => "declined-earlier",
        }
    }
}

/// The hub the device is bound to now: its id, its name, and the firmware key kept for it.
#[derive(Clone, Copy, Debug)]
pub struct Bound<'a> {
    pub hub_id: &'a [u8; 16],
    pub hub: &'a str,
    pub kept: Option<&'a [u8; 32]>,
}

/// The question on screen: which hub offered which key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Question {
    pub hub_id: [u8; 16],
    pub hub: String,
    pub key: [u8; 32],
    /// A key is kept for this hub already, and this one differs: "Trust the new firmware key from <hub>?".
    pub changed: bool,
}

impl Question {
    /// The key's id, which the question shows as its [`fingerprint`].
    pub fn key_id(&self) -> super::KeyId {
        super::manifest::key_id(&self.key)
    }
}

/// An answer for the hub: `firmware-trust` with the key it is about.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reply {
    pub key: [u8; 32],
    pub answer: Answer,
}

impl Reply {
    /// `{"t":"firmware-trust","key":…,"state":…}` (the key unpadded base64url).
    pub fn to_json(&self) -> String {
        let mut o = Map::new();
        o.insert("t".into(), "firmware-trust".into());
        o.insert("key".into(), crate::sign_in::to_base64url(&self.key).into());
        o.insert("state".into(), self.answer.name().into());
        Value::Object(o).to_string()
    }
}

/// What a Yes asks the firmware to keep: `key` as the firmware key of the hub `hub_id` (which is
/// the pinned hub: [`Trust::answer`] checked it).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Keep {
    pub hub_id: [u8; 16],
    pub key: [u8; 32],
}

/// Answers waiting for the link are kept up to this many (the oldest go first).
pub const OUTBOX_MAX: usize = 4;

/// A key's short fingerprint as the question shows it and the CLI prints it: the first 4 bytes
/// of its key id (`shrimp_manifest::key_id`, the start of its SHA-256) in hex, in two groups
/// ("5bb8 534e"). Short enough for the question on a small screen; it lets the owner see that the
/// key asked about is the one their hub's CLI names (the link already proves which hub asks).
pub fn fingerprint(id: &super::KeyId) -> String {
    let hex: String = id[..4].iter().map(|b| alloc::format!("{b:02x}")).collect();
    hex.as_bytes()
        .chunks(4)
        .map(|c| core::str::from_utf8(c).unwrap_or(""))
        .collect::<Vec<_>>()
        .join(" ")
}

/// What the firmware knows about the link a `firmware-key` came on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Link {
    /// The serial console's stand-in for the hub (not a network link).
    pub local: bool,
    /// The link is encrypted (version 3).
    pub encrypted: bool,
    /// It is the `NK` connect to the pinned hub's key (not a pair-mode `NX` link, not version 2).
    pub to_pin: bool,
    /// A hub is pinned.
    pub pinned: bool,
}

/// Where a `firmware-key` came from: [`Via::Pinned`] only over the encrypted `NK` link to the
/// pinned hub; everything else is [`Via::Other`], which [`Trust::offer`] never hears.
pub fn via(link: Link) -> Via {
    if !link.local && link.encrypted && link.to_pin && link.pinned {
        Via::Pinned
    } else {
        Via::Other
    }
}

/// The device's side of trusting its hub's firmware key.
#[derive(Clone, Debug, Default)]
pub struct Trust {
    question: Option<Question>,
    outbox: Vec<Reply>,
    /// The hub the person said No to this boot: not asked again until a restart or a pairing.
    declined: Option<[u8; 16]>,
}

impl Trust {
    /// The question to show, if one is open.
    pub fn question(&self) -> Option<&Question> {
        self.question.as_ref()
    }

    /// The hub offers `key` as its firmware key. `bound`: the hub pinned now (None: none). True
    /// when a question opened now (the firmware shows it).
    pub fn offer(&mut self, via: Via, bound: Option<Bound>, key: [u8; 32]) -> bool {
        // Only the pinned hub, on a link that proves it is that hub.
        let Some(b) = bound else { return false };
        if via == Via::Other {
            return false;
        }
        if b.kept == Some(&key) {
            // Kept already: nothing to ask, nothing to write.
            self.reply(key, Answer::Trusted);
            return false;
        }
        // A pairing is the person's own act on the device (they typed the code): it asks again.
        // Over the link, a No holds for this boot, whatever key the hub offers next.
        if via == Via::Pairing {
            self.declined = None;
        } else if self.declined == Some(*b.hub_id) && self.question.is_none() {
            self.reply(key, Answer::DeclinedEarlier);
            return false;
        }
        match &self.question {
            Some(q) if q.key == key && q.hub_id == *b.hub_id => {
                self.reply(key, Answer::Asking);
                false
            }
            Some(_) => {
                self.reply(key, Answer::Busy);
                false
            }
            None => {
                self.question = Some(Question {
                    hub_id: *b.hub_id,
                    hub: b.hub.into(),
                    key,
                    changed: b.kept.is_some(),
                });
                self.reply(key, Answer::Asking);
                true
            }
        }
    }

    /// The person answered on the device: Yes (`yes`) or No. Only a press or a tap calls this;
    /// nothing from the hub does. `bound`: the hub pinned now. A Yes gives what to keep, if the
    /// hub that asked is still the pinned one; otherwise the question just closes.
    pub fn answer(&mut self, yes: bool, bound: Option<Bound>) -> Option<Keep> {
        let q = self.question.take()?;
        let same = bound.is_some_and(|b| *b.hub_id == q.hub_id);
        if !same {
            // The hub was forgotten (or another pinned) meanwhile: nothing is kept, and there is
            // no hub left to tell.
            return None;
        }
        if yes {
            self.reply(q.key, Answer::Trusted);
            Some(Keep {
                hub_id: q.hub_id,
                key: q.key,
            })
        } else {
            self.reply(q.key, Answer::Declined);
            self.declined = Some(q.hub_id);
            None
        }
    }

    /// The hub binding went ("Forget hub", `not-paired`, KEY at boot): an open question closes
    /// unanswered, and the answers for that hub are dropped.
    pub fn forget(&mut self) {
        self.question = None;
        self.outbox.clear();
        self.declined = None;
    }

    /// The answers to send, once the device is on the encrypted link to its pinned hub.
    pub fn take_replies(&mut self) -> Vec<Reply> {
        core::mem::take(&mut self.outbox)
    }

    fn reply(&mut self, key: [u8; 32], answer: Answer) {
        // The latest answer about a key replaces an earlier one still waiting.
        self.outbox.retain(|r| r.key != key);
        if self.outbox.len() >= OUTBOX_MAX {
            self.outbox.remove(0);
        }
        self.outbox.push(Reply { key, answer });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::{self, Control, Effect, Page, Status};
    use crate::protocol::HubMessage;
    use alloc::vec;

    const HUB: [u8; 16] = [3; 16];
    const OTHER: [u8; 16] = [4; 16];
    const K1: [u8; 32] = [7; 32];
    const K2: [u8; 32] = [8; 32];

    fn bound<'a>(kept: Option<&'a [u8; 32]>) -> Option<Bound<'a>> {
        Some(Bound {
            hub_id: &HUB,
            hub: "Den",
            kept,
        })
    }

    fn st() -> Status {
        Status {
            percent: None,
            charging: false,
            bright: 1,
            shown: 0,
            clearable: 0,
            link: control::Link::Hub,
            bars: 0,
            key: String::new(),
            version: String::new(),
            time: None,
            name: None,
            hub: Some("Den".into()),
        }
    }

    /// The trust question's page for `K1`, as the firmware opens it, seen on a lit screen at
    /// once.
    fn ask(c: &mut Control, changed: bool, now: crate::time::Ms) {
        c.ask_trust(changed, crate::update::manifest::key_id(&K1), now);
        c.question_seen(now);
    }

    fn states(t: &mut Trust) -> Vec<(u8, &'static str)> {
        t.take_replies()
            .into_iter()
            .map(|r| (r.key[0], r.answer.name()))
            .collect()
    }

    #[test]
    fn yes_at_pairing_keeps_the_key_for_the_hub_that_asked() {
        let mut t = Trust::default();
        assert!(t.offer(Via::Pairing, bound(None), K1));
        let q = t.question().unwrap().clone();
        assert_eq!((q.hub_id, q.key, q.changed), (HUB, K1, false));
        assert_eq!(
            t.answer(true, bound(None)),
            Some(Keep {
                hub_id: HUB,
                key: K1
            })
        );
        assert!(t.question().is_none());
        assert_eq!(states(&mut t), [(7, "trusted")]);
    }

    #[test]
    fn no_keeps_nothing_and_says_declined() {
        let mut t = Trust::default();
        assert!(t.offer(Via::Pinned, bound(None), K1));
        assert_eq!(t.answer(false, bound(None)), None);
        assert!(t.question().is_none());
        assert_eq!(states(&mut t), [(7, "declined")]);
        // Said No by mistake: after a restart of the shrimp (a new machine), the owner's command
        // asks again.
        let mut t = Trust::default();
        assert!(t.offer(Via::Pinned, bound(None), K1));
    }

    #[test]
    fn a_changed_key_asks_again_and_never_replaces_the_old_one_silently() {
        let mut t = Trust::default();
        // The same key as kept: no question, no write, `trusted`.
        assert!(!t.offer(Via::Pinned, bound(Some(&K1)), K1));
        assert!(t.question().is_none());
        assert_eq!(states(&mut t), [(7, "trusted")]);
        // Another key: the question, worded as a change.
        assert!(t.offer(Via::Pinned, bound(Some(&K1)), K2));
        assert!(t.question().unwrap().changed);
        // No: nothing is kept (the old key stays where it is: the firmware writes nothing).
        assert_eq!(t.answer(false, bound(Some(&K1))), None);
        // (The latest answer about a key replaces one that has not gone out yet.)
        assert_eq!(states(&mut t), [(8, "declined")]);
        // The old key still counts: its offer is still `trusted`.
        assert!(!t.offer(Via::Pinned, bound(Some(&K1)), K1));
        assert_eq!(states(&mut t), [(7, "trusted")]);
        // Yes (another boot): the new key is kept in the old one's place.
        let mut t = Trust::default();
        t.offer(Via::Pinned, bound(Some(&K1)), K2);
        assert_eq!(
            t.answer(true, bound(Some(&K1))),
            Some(Keep {
                hub_id: HUB,
                key: K2
            })
        );
    }

    #[test]
    fn a_key_offered_by_anyone_but_the_pinned_hub_is_ignored() {
        let mut t = Trust::default();
        // The clear-text link, a pair-mode link before `paired`, another hub: nothing at all.
        assert!(!t.offer(Via::Other, bound(None), K1));
        // No hub pinned: nothing either.
        assert!(!t.offer(Via::Pinned, None, K1));
        assert!(!t.offer(Via::Pairing, None, K1));
        assert!(t.question().is_none());
        assert!(t.take_replies().is_empty());
        // A hub message never reaches the machine: `firmware-key` is the only one the firmware
        // feeds to `offer`, and only from the pinned link (the firmware's `Via`).
    }

    #[test]
    fn a_replayed_or_unsolicited_trust_message_does_nothing() {
        let mut t = Trust::default();
        // The offer of a key already kept, again and again: no question, nothing written.
        for _ in 0..3 {
            assert!(!t.offer(Via::Pinned, bound(Some(&K1)), K1));
        }
        assert!(t.question().is_none());
        // The same offer while its question is open: still one question.
        assert!(t.offer(Via::Pinned, bound(None), K2));
        assert!(!t.offer(Via::Pinned, bound(None), K2));
        // Another key while one question is open: `busy`, the open question stays.
        assert!(!t.offer(Via::Pinned, bound(None), K1));
        assert_eq!(t.question().unwrap().key, K2);
        assert_eq!(states(&mut t), [(8, "asking"), (7, "busy")]);
        // A press with no question open answers nothing.
        t.answer(false, bound(None));
        assert_eq!(t.answer(true, bound(None)), None);
        assert_eq!(states(&mut t), [(8, "declined")]);
    }

    #[test]
    fn the_question_cannot_be_answered_by_a_hub_message() {
        // `talk`'s approval answers the overlay (the hub's own question), and a `define` of the
        // OS's id is a hub widget whose answer goes to the hub.
        for m in [
            r#"{"t":"firmware-trust","key":"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc","state":"trusted"}"#,
            r#"{"t":"firmware-key-answer","yes":true}"#,
        ] {
            assert_eq!(HubMessage::parse(m).unwrap(), HubMessage::Unknown, "{m}");
        }
        // The question is the control centre's page: the hub's messages never change the page,
        // and a press only answers through `Control::answer` (a hold) or a tap's `answer_from`.
        let st = st();
        let mut c = Control::default();
        ask(&mut c, false, 1000);
        // Short presses (what a wake or a stray press is) answer nothing.
        for b in [
            crate::buttons::Button::Top,
            crate::buttons::Button::Middle,
            crate::buttons::Button::Bottom,
        ] {
            assert_eq!(c.press(b, 5000, &st), Effect::None);
        }
        assert!(c.trusting());
        // It does not close by itself.
        assert!(!c.expired(10 * 60_000));
        // A hold that fires right after it opened began before it: nothing.
        assert_eq!(c.answer(1, 1002, &st), Effect::None);
        assert!(c.trusting());
        // A whole hold begun on the question (after the guard): left No, right Yes.
        let fires = 1000 + control::QUESTION_GUARD_MS + crate::press::SIDE_MS;
        assert_eq!(
            c.answer(1, fires - 1, &st),
            Effect::None,
            "began inside the guard"
        );
        assert_eq!(c.answer(1, fires, &st), Effect::Trust(true));
        assert!(!c.open);
        ask(&mut c, true, 10_000);
        assert!(matches!(c.page, Page::Trust { changed: true, .. }));
        assert_eq!(
            c.answer(
                0,
                10_000 + control::QUESTION_GUARD_MS + crate::press::SIDE_MS,
                &st
            ),
            Effect::Trust(false)
        );
        // And with no press, the state machine keeps its question.
        let mut t = Trust::default();
        t.offer(Via::Pinned, bound(None), K1);
        assert!(t.question().is_some());
    }

    // Review of #194: a hold that began on another page ("This shrimp", where a right hold goes on
    // to "Forget <hub>?") and is still held when the trust question opens over it completed as a
    // Yes: the firmware keeps the hold's side and calls `Control::answer` on the page shown at
    // release, and `ask_trust` replaces the page mid-hold. Now the question takes only a press or
    // a touch that began `QUESTION_GUARD_MS` after it appeared (and the firmware does not open it
    // while a button is down or a finger is on the glass).
    #[test]
    fn a_hold_begun_before_the_question_does_not_answer_it() {
        use crate::touch::Gesture;
        let st = st();
        let mut c = Control::default();
        c.open(0);
        c.page = Page::Shrimp;
        // t=1000: right goes down on "This shrimp" (to forget the hub).
        // t=1500: the hub's `firmware-key` arrives; the question opens over the page.
        ask(&mut c, false, 1500);
        // t=1800: the hold reaches SIDE_MS and fires on the page shown now.
        assert_ne!(
            c.answer(1, 1000 + crate::press::SIDE_MS, &st),
            Effect::Trust(true),
            "a hold that began on This shrimp said Yes to the firmware key"
        );
        // The same with the hold's real start (the firmware passes the button-down time).
        assert_eq!(c.answer_from(1, 1000, 1800, &st), Effect::None);
        // Nor does it leave the question (a No): it is still open.
        assert!(c.trusting());
        // A tap on Yes, or a flick up, whose finger went down before the question: nothing.
        let yes = Gesture::Tap { x: 183.0, y: 200.0 };
        let up = Gesture::Flick {
            dir: crate::touch::Dir::Up,
            x: 120.0,
            y: 200.0,
            edge: false,
        };
        let m = &crate::font::FontMeasure;
        for g in [yes, up] {
            assert_eq!(
                crate::touch::rules::control(&mut c, &g, 1400, 1700, &st, m),
                Effect::None
            );
            assert_eq!(
                crate::touch::rules::control(&mut c, &g, 1600, 2400, &st, m),
                Effect::None,
                "inside the guard"
            );
        }
        assert!(c.trusting());
        // A hold begun on the question answers it.
        assert_eq!(
            c.answer_from(1, 1500 + control::QUESTION_GUARD_MS, 3000, &st),
            Effect::Trust(true)
        );
        // "Power off?" and "Forget <hub>?" open only from the person's own finished press: the
        // rule does not touch them.
        let mut c = Control::default();
        c.open(0);
        c.page = Page::Forget;
        assert_eq!(c.answer_from(1, 0, 1, &st), Effect::Forget);
    }

    // Review of #194: after a No the hub could offer again at once, and the question reopened over
    // whatever showed: every way out of it is a No, so a hub (or anyone with its link key) could
    // keep the shrimp on the question until it got a Yes, and the person could not reach "Forget
    // <hub>". Now a No holds on the device for this boot, whatever key the hub offers.
    #[test]
    fn a_no_is_not_asked_again_at_once() {
        let mut t = Trust::default();
        assert!(t.offer(Via::Pinned, bound(None), K1));
        assert_eq!(t.answer(false, bound(None)), None);
        assert!(
            !t.offer(Via::Pinned, bound(None), K1),
            "the question reopened right after a No"
        );
        // Flipping to another key is the same pressure.
        assert!(
            !t.offer(Via::Pinned, bound(None), K2),
            "another key reopened the question right after a No"
        );
        assert!(t.question().is_none());
        // The hub hears why, and nothing showed.
        assert_eq!(
            states(&mut t),
            [(7, "declined-earlier"), (8, "declined-earlier")]
        );
        // A key the device keeps is still answered `trusted` (nothing to ask).
        assert!(!t.offer(Via::Pinned, bound(Some(&K2)), K2));
        assert_eq!(states(&mut t), [(8, "trusted")]);
        // Pairing again is the person's own act on the device: it asks again.
        assert!(t.offer(Via::Pairing, bound(None), K1));
        assert_eq!(t.answer(false, bound(None)), None);
        // Forgetting the hub ends the binding, and with it the No.
        t.forget();
        assert!(t.offer(Via::Pinned, bound(None), K1));
        // A No to another hub's question does not hold for this one.
        let mut t = Trust::default();
        let other = Some(Bound {
            hub_id: &OTHER,
            hub: "Studio",
            kept: None,
        });
        assert!(t.offer(Via::Pinned, other, K1));
        assert_eq!(t.answer(false, other), None);
        assert!(t.offer(Via::Pinned, bound(None), K1));
    }

    #[test]
    fn the_link_a_key_came_on_decides_whether_it_is_heard() {
        let pinned = Link {
            local: false,
            encrypted: true,
            to_pin: true,
            pinned: true,
        };
        assert_eq!(via(pinned), Via::Pinned);
        for (what, l) in [
            (
                "the serial console",
                Link {
                    local: true,
                    ..pinned
                },
            ),
            (
                "the clear-text version 2 link",
                Link {
                    encrypted: false,
                    ..pinned
                },
            ),
            (
                "a pair-mode link (NX)",
                Link {
                    to_pin: false,
                    ..pinned
                },
            ),
            (
                "no hub pinned",
                Link {
                    pinned: false,
                    ..pinned
                },
            ),
        ] {
            assert_eq!(via(l), Via::Other, "{what}");
        }
    }

    #[test]
    fn the_fingerprint_is_the_key_id_in_groups_of_four() {
        assert_eq!(
            fingerprint(&[0x5b, 0xb8, 0x53, 0x4e, 0x5e, 0xee, 0xe8, 0x65]),
            "5bb8 534e"
        );
        let q = Question {
            hub_id: HUB,
            hub: "Den".into(),
            key: K1,
            changed: false,
        };
        assert_eq!(q.key_id(), crate::update::manifest::key_id(&K1));
    }

    #[test]
    fn forgetting_the_hub_closes_the_question_and_a_late_yes_keeps_nothing() {
        let mut t = Trust::default();
        t.offer(Via::Pairing, bound(None), K1);
        t.forget();
        assert!(t.question().is_none());
        assert!(t.take_replies().is_empty());
        assert_eq!(t.answer(true, bound(None)), None);
        // Asked by one hub, answered after another was pinned: nothing kept, nothing said.
        t.offer(Via::Pinned, bound(None), K1);
        let other = Some(Bound {
            hub_id: &OTHER,
            hub: "Studio",
            kept: None,
        });
        t.take_replies();
        assert_eq!(t.answer(true, other), None);
        assert!(t.take_replies().is_empty());
    }

    #[test]
    fn the_reply_is_the_wire_message_and_the_outbox_is_bounded() {
        let r = Reply {
            key: K1,
            answer: Answer::Trusted,
        };
        let v: Value = serde_json::from_str(&r.to_json()).unwrap();
        assert_eq!(v["t"], "firmware-trust");
        assert_eq!(v["state"], "trusted");
        assert_eq!(
            crate::sign_in::from_base64url(v["key"].as_str().unwrap()).unwrap(),
            K1.to_vec()
        );
        let mut t = Trust::default();
        for i in 0..10u8 {
            t.offer(Via::Pinned, bound(Some(&[i; 32])), [i; 32]);
        }
        assert_eq!(t.take_replies().len(), OUTBOX_MAX);
    }

    #[test]
    fn the_question_reads_names_the_hub_and_shows_the_key() {
        use crate::font::FontMeasure;
        let id = crate::update::manifest::key_id(&K1);
        let fp = fingerprint(&id);
        let shown = |hub: &str, changed: bool| -> String {
            let w = control::trust_widget(hub, changed, &id);
            assert_eq!(w.id, control::TRUST);
            let l = crate::display::compose(
                &control::confirm_frame_of(&w),
                &|i| (i == w.id).then_some(&w),
                0,
                &FontMeasure,
            );
            l.cmds
                .iter()
                .filter_map(|c| match c {
                    crate::display::Cmd::Text(t) => Some(t.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join(" ")
        };
        // The headline may wrap: its words, in order.
        let has = |text: &str, want: &str| {
            let words: Vec<&str> = text.split_whitespace().collect();
            let want: Vec<&str> = want.split_whitespace().collect();
            words.windows(want.len()).any(|w| w == want.as_slice())
        };
        for (hub, changed, want) in [
            ("Den", false, "Trust firmware key"),
            ("Den", true, "Trust the new firmware key"),
            ("Den", false, "from Den?"),
            ("Den", true, "from Den?"),
            // Cut after a word, and marked.
            (
                "Den hub on the desk by the window",
                true,
                "from Den hub on…?",
            ),
            // A name that reads like the project's releases shows as "your hub".
            ("OpenShrimp", false, "from your hub?"),
            ("Open-Shrimp Releases", false, "from your hub?"),
            ("shrimpOS official", true, "from your hub?"),
            // A character outside plain letters, digits, space and dash: "your hub".
            ("{\"x\"}", false, "from your hub?"),
        ] {
            let text = shown(hub, changed);
            assert!(has(&text, want), "{hub}: {text}");
            // The key's fingerprint, as the CLI prints it.
            assert!(
                has(&text, &alloc::format!("key {fp} from")),
                "{hub}: {text}"
            );
            assert!(has(&text, "No") && has(&text, "Yes"), "{text}");
        }
    }

    // Second review of #194: the refused-word rule matches the name's letters as typed, so a
    // release-like name in look-alike letters (a zero for the O, Cyrillic О or е) passes and is
    // shown on the trust question as the hub's name.
    #[test]
    fn review2_a_release_like_name_in_look_alike_letters_shows_as_your_hub() {
        for hub in [
            "0penShrimp",
            "\u{41e}penShrimp",
            "R\u{435}lease",
            "Shr1mpOS",
        ] {
            assert_eq!(control::trust_hub_name(hub), "your hub", "{hub:?}");
        }
    }

    // Second review of #194: the screen going off closed the question and the firmware took any
    // close as a No, for the whole boot. Now only `Control::leave` (the person's middle hold or
    // flick up) and the left hold or a tap on No answer it; a close by itself is no answer, the
    // state machine keeps its question, and when it shows again its guard counts again from
    // when it is seen, so the press that woke the screen does not answer it either.
    #[test]
    fn review2_the_screen_going_off_is_not_a_no() {
        let st = st();
        let mut t = Trust::default();
        assert!(t.offer(Via::Pinned, bound(None), K1));
        let mut c = Control::default();
        ask(&mut c, false, 1000);
        // `off_after` later: the sleep path closes the control centre.
        c.close();
        assert!(!c.trusting());
        // Nothing answered: the question is still the state machine's, nothing to send but the
        // `asking` of the offer.
        assert!(t.question().is_some());
        assert_eq!(states(&mut t), vec![(7, "asking")]);
        // The firmware opens it again while the screen is dark; the wake press (right, held)
        // began before it was seen: no answer, no No.
        ask_unseen(&mut c, 60_000);
        assert_eq!(c.answer_from(1, 60_100, 60_900, &st), Effect::None);
        assert_eq!(c.answer_from(0, 60_100, 60_900, &st), Effect::None);
        // Drawn, and the fade up over, at 60 400: the guard counts from there.
        c.question_seen(60_400);
        c.question_seen(61_000);
        assert_eq!(c.seen, Some(60_400), "only the first sight counts");
        assert_eq!(c.answer_from(1, 60_899, 61_700, &st), Effect::None);
        assert!(c.trusting());
        assert_eq!(c.answer_from(1, 60_900, 61_700, &st), Effect::Trust(true));
    }

    /// [`ask`] without the sight: the question as the firmware opens it on a dark screen.
    fn ask_unseen(c: &mut Control, now: crate::time::Ms) {
        c.ask_trust(false, crate::update::manifest::key_id(&K1), now);
    }

    // Second review of #194, finding 7: the guard starts when the question is seen, not when the
    // firmware decides to open it.
    #[test]
    fn review2_the_guard_counts_from_when_the_question_is_seen() {
        let st = st();
        let mut c = Control::default();
        ask_unseen(&mut c, 1000);
        // Not seen yet: nothing answers, however late the press began.
        assert_eq!(c.answer_from(1, 9_000, 9_800, &st), Effect::None);
        assert_eq!(c.leave(9_000, 9_800), Effect::None);
        assert!(c.trusting());
        c.question_seen(1300);
        assert_eq!(c.answer_from(0, 1700, 2500, &st), Effect::None);
        assert_eq!(c.answer_from(0, 1800, 2600, &st), Effect::Trust(false));
        // Seen is per opening: open again and it is unseen again.
        ask_unseen(&mut c, 3000);
        assert_eq!(c.seen, None);
        // Other pages are not guarded and not touched.
        let mut c = Control::default();
        c.open(0);
        c.question_seen(5);
        assert_eq!(c.seen, None);
        assert!(c.accepts(0));
    }

    // The trust question meets round 8's overlay: the firmware opens it only once the overlay is
    // closed and no button or finger is down, and it counts from when it is seen; a press or a
    // touch begun while an approval was on screen (meant for it) never answers it, whichever
    // way it ends. The other way round, an approval under the question: see the overlay's
    // `a_question_covered_by_another_screen_takes_no_input_begun_while_covered`.
    #[test]
    fn an_input_begun_on_an_overlay_approval_never_answers_the_trust_question() {
        use crate::overlay::{Overlay, QuestionGuard};
        use crate::protocol::{Talk, TalkState};
        use crate::touch::Gesture;
        let m = &crate::font::FontMeasure;
        let st = st();
        // An approval up at 0; right goes down on it at 1000 and is still down when the
        // approval goes (the hub answered it elsewhere) at 1200.
        let mut o = Overlay::default();
        let approval = Talk {
            approval: Some("q1".into()),
            no: Some("No".into()),
            yes: Some("Yes".into()),
            ..Talk::of(TalkState::Approval)
        };
        o.hub(approval, 0, m);
        assert!(o.open());
        let began = 1000;
        // The question opens at 1300 and is seen at 1350.
        let mut c = Control::default();
        ask_unseen(&mut c, 1300);
        c.question_seen(1350);
        // The hold begun on the approval: neither Yes, nor No, nor leaving.
        assert_eq!(
            c.answer_from(1, began, began + crate::press::SIDE_MS, &st),
            Effect::None
        );
        assert_eq!(
            c.answer_from(0, began, began + crate::press::SIDE_MS, &st),
            Effect::None
        );
        assert_eq!(c.leave(began, 2400), Effect::None);
        // A finger that landed on the approval's pill and lifted on the question's No: nothing.
        let w = control::trust_widget("Den", false, &crate::update::manifest::key_id(&K1));
        let f = control::confirm_frame_of(&w);
        let (_, [no, _]) = crate::touch::target::options(&f.panes[0], &w, 0, m).unwrap();
        let no = Gesture::Tap {
            x: no.x + 10.0,
            y: no.y + 10.0,
        };
        assert_eq!(
            crate::touch::rules::control(&mut c, &no, began, 1500, &st, m),
            Effect::None
        );
        // Even an input begun after the approval's own guard, but before the question's: nothing.
        assert!(began + QuestionGuard::MS < 1350 + control::QUESTION_GUARD_MS);
        assert_eq!(
            c.answer_from(1, 1700, 1700 + crate::press::SIDE_MS, &st),
            Effect::None
        );
        assert!(c.trusting());
        // Begun on the question, the guard after it was seen: it answers.
        assert_eq!(
            c.answer_from(1, 1850, 1850 + crate::press::SIDE_MS, &st),
            Effect::Trust(true)
        );
    }

    // The order (`screen::Layer`): an approval outranks the trust question, which never expires.
    // The question gives way (`Control::give_way`): it closes unanswered, never a No, and comes
    // back once the overlay has closed, its guard counting again from when it is seen. Neither
    // takes an input begun on the other.
    #[test]
    fn an_approval_takes_the_screen_from_the_trust_question_and_no_press_crosses() {
        use crate::buttons::Button;
        use crate::overlay::{Overlay, QuestionGuard, RISE_MS};
        use crate::protocol::{Talk, TalkState};
        use crate::screen::{self, Cover, Layer, Panel};
        let m = &crate::font::FontMeasure;
        let st = st();
        let panel = |c: &Control| Panel {
            control: c.open,
            lit: true,
            ..Panel::default()
        };
        // Who wants the screen: the overlay, and the trust question while it waits for an answer.
        let first = |o: &Overlay| {
            screen::first(&[o.layer(), Some(Layer::Trust)].map(|l| l.unwrap_or(Layer::Widgets)))
        };
        let mut c = Control::default();
        let mut o = Overlay::default();
        ask(&mut c, false, 1000);
        assert_eq!(first(&o), Some(Layer::Trust));
        assert!(!c.give_way(first(&o)));
        // At 3000 an approval arrives while a right hold begun on the question (2900) is under way.
        let approval = Talk {
            approval: Some("q1".into()),
            no: Some("No".into()),
            yes: Some("Yes".into()),
            ..Talk::of(TalkState::Approval)
        };
        o.hub(approval, 3000, m);
        assert_eq!(o.cover(screen::cover(&panel(&c)), 3000), None);
        assert_eq!(first(&o), Some(Layer::Approval));
        assert!(c.give_way(first(&o)));
        // Closed unanswered: no effect was given, so no No; nothing of the control centre shows.
        assert!(!c.open && !c.trusting());
        assert_eq!(c.layer(), None);
        assert_eq!(screen::cover(&panel(&c)), Cover::Seen);
        assert_eq!(o.cover(Cover::Seen, 3000), None);
        // The hold begun on the trust question never answers the approval, nor one begun inside
        // the approval's own guard (counted from when it is seen, after its rise).
        let shown = 3000 + RISE_MS;
        for began in [2900, 3000, shown + QuestionGuard::MS - 1] {
            assert_eq!(
                o.press_from(Button::Bottom, Some(began), shown + 1000),
                None,
                "{began}"
            );
            assert_eq!(
                o.press_from(Button::Top, Some(began), shown + 1000),
                None,
                "{began}"
            );
        }
        // Begun on the approval, the guard after: it answers.
        let yes = o.press_from(
            Button::Bottom,
            Some(shown + QuestionGuard::MS),
            shown + 1000,
        );
        assert!(
            matches!(yes, Some(crate::protocol::Event::Talk { .. })),
            "{yes:?}"
        );
        // The rest of the overlay (thinking now) ranks under the question, but the question does
        // not cut into a conversation: it opens again only once the overlay has closed (the
        // firmware's `!talk.open()`); the hub closes it at 6000.
        assert_eq!(o.layer(), Some(Layer::Talk));
        assert_eq!(first(&o), Some(Layer::Trust));
        o.hub(Talk::of(TalkState::Idle), 6000, m);
        assert_eq!(first(&o), Some(Layer::Trust));
        // The question comes back (6100), seen at 6150: a left hold begun on the approval (5900)
        // or inside the question's guard says nothing; one begun on the question answers.
        ask_unseen(&mut c, 6100);
        assert_eq!(
            c.answer_from(0, 5900, 5900 + crate::press::SIDE_MS, &st),
            Effect::None
        );
        c.question_seen(6150);
        assert_eq!(
            c.answer_from(0, 6150, 6150 + crate::press::SIDE_MS, &st),
            Effect::None
        );
        assert_eq!(c.leave(6200, 6900), Effect::None);
        assert!(c.trusting());
        let began = 6150 + control::QUESTION_GUARD_MS;
        assert_eq!(
            c.answer_from(1, began, began + crate::press::SIDE_MS, &st),
            Effect::Trust(true)
        );
    }

    // Second review of #194: what counts as leaving (a No) is decided here, not in the firmware.
    #[test]
    fn review2_only_leaving_on_purpose_is_a_no() {
        use crate::touch::{Dir, Gesture};
        let m = &crate::font::FontMeasure;
        let st = st();
        let mut c = Control::default();
        // The middle hold (the firmware's `Act::Tiles`), begun on the question.
        ask(&mut c, false, 1000);
        assert_eq!(c.leave(1600, 2400), Effect::Trust(false));
        assert!(!c.open);
        // Begun before it was seen (or inside the guard): nothing, it stays.
        ask(&mut c, false, 1000);
        assert_eq!(c.leave(1400, 2200), Effect::None);
        assert!(c.trusting());
        // A flick up begun on the question.
        let up = Gesture::Flick {
            dir: Dir::Up,
            x: 120.0,
            y: 200.0,
            edge: false,
        };
        assert_eq!(
            crate::touch::rules::control(&mut c, &up, 1600, 1800, &st, m),
            Effect::Trust(false)
        );
        // Elsewhere leaving is a plain close, carried out by the firmware.
        c.open(0);
        assert_eq!(c.leave(0, 900), Effect::Close);
        c.open(0);
        assert_eq!(
            crate::touch::rules::control(&mut c, &up, 0, 100, &st, m),
            Effect::Close
        );
        // A close by itself (the screen off, the firmware putting something else up) is no
        // answer: there is no effect to give.
        ask(&mut c, false, 1000);
        c.close();
        assert!(!c.open);
    }

    // Second review of #194, finding 2: on every button-down the firmware set the hold's start
    // before `Presses::down` decided whether the press was ignored, so a second button moved the
    // start of a hold the guard had refused. `Control::button_down` keeps that bookkeeping: the
    // press that is ignored changes nothing, and on the trust question it cancels the hold.
    #[test]
    fn review2_a_second_button_does_not_get_around_the_guard() {
        use crate::buttons::Button;
        use crate::press::{Act, Presses, SIDE_MS};
        let st = st();
        let poll = |p: &mut Presses, from: crate::time::Ms, to: crate::time::Ms| {
            let mut out = Vec::new();
            for t in (from..=to).step_by(5) {
                while let Some(a) = p.poll(t) {
                    out.push((t, a));
                }
            }
            out
        };
        let mut c = Control::default();
        ask(&mut c, false, 0);
        let mut p = Presses::new(6000, 800);
        // Right goes down at +100 ms: inside the guard. The firmware records its start.
        let mut side_at = 0;
        if c.button_down(&mut p, Button::Bottom, 100, true, false) {
            side_at = 100;
        }
        // Left at +600 ms (the guard is over): ignored, and the start stays where it was.
        if c.button_down(&mut p, Button::Top, 600, true, false) {
            side_at = 600;
        }
        assert_eq!(side_at, 100);
        // The right hold is cancelled: it never fires, its fill does not show, its release does
        // nothing; even had it fired, its start answers nothing.
        assert_eq!(poll(&mut p, 600, 3000), vec![]);
        assert_eq!(p.view(1000).and_then(|v| v.fill), None);
        assert_eq!(c.answer_from(1, side_at, 900, &st), Effect::None);
        assert_eq!(p.up(Button::Top, 1200), None);
        assert_eq!(p.up(Button::Bottom, 3000), None);
        assert!(!p.busy());
        assert!(c.trusting());
        // A whole hold begun on the question after that says Yes.
        assert!(c.button_down(&mut p, Button::Bottom, 4000, true, false));
        assert_eq!(
            poll(&mut p, 4000, 5000),
            vec![(4000 + SIDE_MS, Act::Long(Button::Bottom))]
        );
        assert_eq!(
            c.answer_from(1, 4000, 4000 + SIDE_MS, &st),
            Effect::Trust(true)
        );
        // Not on the trust question a second button cancels the first hold too, while nothing
        // has acted (main's round 8 review, `Presses::down`: two buttons at once are no
        // answer). Before main had that rule, this part said the first hold goes on; the merge
        // keeps the stricter rule (see the merge commit).
        let mut c = Control::default();
        c.open(0);
        c.page = Page::Confirm;
        let mut p = Presses::new(6000, 800);
        assert!(c.button_down(&mut p, Button::Bottom, 100, true, false));
        assert!(!c.button_down(&mut p, Button::Top, 600, true, false));
        assert_eq!(poll(&mut p, 600, 1500), vec![]);
        assert_eq!(p.up(Button::Top, 1600), None);
        assert_eq!(p.up(Button::Bottom, 1700), None);
        assert!(!p.busy());
    }

    // Second review of #194, finding 11 (the driver's decision, `control::QUESTION_YES_BY_TAP`): a
    // tap may say No on the trust question but never Yes; Yes is the right button's whole hold.
    #[test]
    fn review2_a_tap_says_no_but_never_yes() {
        use crate::touch::Gesture;
        let m = &crate::font::FontMeasure;
        let st = st();
        let mut c = Control::default();
        ask(&mut c, false, 0);
        let w = control::trust_widget("Den", false, &crate::update::manifest::key_id(&K1));
        let f = control::confirm_frame_of(&w);
        let (_, [no, yes]) = crate::touch::target::options(&f.panes[0], &w, 0, m).unwrap();
        let yes = Gesture::Tap {
            x: yes.x + 10.0,
            y: yes.y + 10.0,
        };
        let no = Gesture::Tap {
            x: no.x + 10.0,
            y: no.y + 10.0,
        };
        assert_eq!(
            crate::touch::rules::control(&mut c, &yes, 1000, 1100, &st, m),
            Effect::None
        );
        assert_eq!(c.tap(1, 1000, 1100, &st), Effect::None);
        assert!(c.trusting());
        assert_eq!(
            crate::touch::rules::control(&mut c, &no, 1000, 1100, &st, m),
            Effect::Trust(false)
        );
        ask(&mut c, false, 0);
        assert_eq!(c.answer_from(1, 1000, 1800, &st), Effect::Trust(true));
        // The other questions keep their taps.
        c.open(0);
        c.page = Page::Forget;
        assert_eq!(c.tap(1, 0, 100, &st), Effect::Forget);
    }

    /// The vectors the lab checks too (`packages/lab/src/device/trust.test.ts`) and the hub
    /// (`keyFingerprint`): what a hub's name shows as on the trust question, and a key's
    /// fingerprint.
    #[derive(serde::Deserialize)]
    struct Vectors {
        names: Vec<(String, String)>,
        fingerprints: Vec<Fp>,
    }

    #[derive(serde::Deserialize)]
    struct Fp {
        key: String,
        fingerprint: String,
    }

    // Second review of #194, findings 6 and 10: Rust and the lab agree exactly on a hub's name
    // on the trust question and on a key's fingerprint, from one shared file.
    #[test]
    fn review2_the_shared_trust_vectors_hold() {
        let v: Vectors = serde_json::from_str(include_str!("trust-vectors.json")).unwrap();
        assert!(v.names.len() >= 10 && !v.fingerprints.is_empty());
        for (name, shown) in &v.names {
            assert_eq!(&control::trust_hub_name(name), shown, "{name:?}");
        }
        for f in &v.fingerprints {
            let key: Vec<u8> = (0..f.key.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&f.key[i..i + 2], 16).unwrap())
                .collect();
            let key: [u8; 32] = key.try_into().unwrap();
            assert_eq!(
                fingerprint(&crate::update::manifest::key_id(&key)),
                f.fingerprint,
                "{}",
                f.key
            );
        }
    }

    /// One scripted exchange (`trust-exchange.json`), recorded from this machine and the binding
    /// as the firmware keeps it (`h0_fwkey` dropped when a pin is written, kept after a Yes): the
    /// hub's offers (over the pinned link, at pairing, or anywhere else), the panel's presses,
    /// "Forget hub" and a restart, and what the device says, asks and keeps after each. The hub's
    /// test double (`packages/hub/src/update/fake-receiver.ts`) plays the same script and must
    /// end each step the same, so the hub's end-to-end trust tests run against what the board
    /// does. After a deliberate change:
    /// `SHRIMP_TRUST_WRITE_EXCHANGE=1 cargo test -p shrimp-core trust_exchange`.
    #[test]
    fn the_scripted_trust_exchange_is_what_the_device_says() {
        use serde_json::json;
        extern crate std;
        let b64 = |k: &[u8; 32]| crate::sign_in::to_base64url(k);
        let offer = |via: &str, k: &[u8; 32]| json!({ "do": "offer", "via": via, "key": b64(k) });
        let press = |yes: bool| json!({ "do": "press", "yes": yes });
        let mut steps = alloc::vec![
            offer("pinned", &K1), // asks
            offer("pinned", &K1), // the same again: still asking
            offer("pinned", &K2), // another key meanwhile: busy
            press(false),         // No
            offer("pinned", &K1), // not again this boot
            offer("pinned", &K2), // nor another key
            offer("other", &K1),  // not the pinned link: nothing
            json!({ "do": "restart" }),
            offer("pinned", &K1), // asks again after a restart
            press(true),          // Yes: kept
            offer("pinned", &K1), // kept: trusted at once
            offer("pinned", &K2), // a new key: asks, worded as new
            press(false),         // No: the old key stays
            offer("pinned", &K2), // not again this boot
            offer("pinned", &K1), // the old one still counts
            json!({ "do": "forget" }),
            offer("pinned", &K1),  // no hub pinned: nothing
            offer("pairing", &K2), // paired again: asks
            press(true),
            offer("pinned", &K2),
        ];
        fn bound(pinned: bool, kept: &Option<[u8; 32]>) -> Option<Bound<'_>> {
            pinned.then_some(Bound {
                hub_id: &HUB,
                hub: "Den",
                kept: kept.as_ref(),
            })
        }
        let mut t = Trust::default();
        let mut kept: Option<[u8; 32]> = None;
        let mut pinned = true;
        for step in steps.iter_mut() {
            let key = |s: &Value| {
                let v = crate::sign_in::from_base64url(s["key"].as_str().unwrap()).unwrap();
                <[u8; 32]>::try_from(v.as_slice()).unwrap()
            };
            match step["do"].as_str().unwrap() {
                "offer" => {
                    let via = match step["via"].as_str().unwrap() {
                        "pinned" => Via::Pinned,
                        "pairing" => {
                            // A pairing writes the pin, which drops a key kept before.
                            pinned = true;
                            kept = None;
                            Via::Pairing
                        }
                        _ => Via::Other,
                    };
                    let k = key(step);
                    t.offer(via, bound(pinned, &kept), k);
                }
                "press" => {
                    let yes = step["yes"].as_bool().unwrap();
                    if let Some(k) = t.answer(yes, bound(pinned, &kept)) {
                        kept = Some(k.key);
                    }
                }
                "forget" => {
                    t.forget();
                    pinned = false;
                    kept = None;
                }
                "restart" => t = Trust::default(),
                other => panic!("{other}"),
            }
            let says: Vec<Value> = t
                .take_replies()
                .iter()
                .map(|r| serde_json::from_str(&r.to_json()).unwrap())
                .collect();
            step["says"] = Value::from(says);
            step["question"] = t.question().map_or(
                Value::Null,
                |q| json!({ "key": b64(&q.key), "changed": q.changed }),
            );
            step["kept"] = kept.as_ref().map_or(Value::Null, |k| Value::from(b64(k)));
        }
        let now = json!({ "steps": steps });
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/update/trust-exchange.json"
        );
        if std::env::var("SHRIMP_TRUST_WRITE_EXCHANGE").is_ok() {
            std::fs::write(path, serde_json::to_string_pretty(&now).unwrap() + "\n").unwrap();
        }
        let recorded: Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(recorded, now);
    }
}
