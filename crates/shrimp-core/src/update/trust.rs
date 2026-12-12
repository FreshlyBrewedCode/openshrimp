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
//!   Yes. The question is the control centre's page ([`crate::control::Page::Trust`]), answered
//!   by a hold or a tap like "Forget <hub>?"; leaving it any other way is a No.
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
}

impl Answer {
    pub fn name(self) -> &'static str {
        match self {
            Answer::Asking => "asking",
            Answer::Trusted => "trusted",
            Answer::Declined => "declined",
            Answer::Busy => "busy",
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

/// The device's side of trusting its hub's firmware key.
#[derive(Clone, Debug, Default)]
pub struct Trust {
    question: Option<Question>,
    outbox: Vec<Reply>,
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
            None
        }
    }

    /// The hub binding went ("Forget hub", `not-paired`, KEY at boot): an open question closes
    /// unanswered, and the answers for that hub are dropped.
    pub fn forget(&mut self) {
        self.question = None;
        self.outbox.clear();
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
        // Asked again later (the owner's command): the question opens again.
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
        // Yes: the new key is kept in the old one's place.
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
        // What a hub might send to answer it: none of it is a message the device acts on as an
        // answer. `firmware-trust` is the device's own message (a hub sending it is unknown),
        // `talk`'s approval answers the overlay (the hub's own question), and a `define` of the
        // OS's id is a hub widget whose answer goes to the hub.
        for m in [
            r#"{"t":"firmware-trust","key":"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc","state":"trusted"}"#,
            r#"{"t":"firmware-key-answer","yes":true}"#,
        ] {
            assert_eq!(HubMessage::parse(m).unwrap(), HubMessage::Unknown, "{m}");
        }
        // The question is the control centre's page: the hub's messages never change the page,
        // and a press only answers through `Control::answer` (a hold) or a tap's `answer`.
        let st = Status {
            percent: None,
            charging: false,
            bright: 1,
            speed: 1,
            link: control::Link::Hub,
            bars: 0,
            key: String::new(),
            version: String::new(),
            time: None,
            name: None,
            hub: Some("Den".into()),
        };
        let mut c = Control::default();
        c.ask_trust(false, 0);
        // Short presses (what a wake or a stray press is) answer nothing.
        for b in [
            crate::buttons::Button::Top,
            crate::buttons::Button::Middle,
            crate::buttons::Button::Bottom,
        ] {
            assert_eq!(c.press(b, 1, &st), Effect::None);
        }
        assert!(c.trusting());
        // It does not close by itself.
        assert!(!c.expired(10 * 60_000));
        // A hold: left No, right Yes.
        assert_eq!(c.answer(1, 2, &st), Effect::Trust(true));
        assert!(!c.open);
        c.ask_trust(true, 3);
        assert_eq!(c.page, Page::Trust { changed: true });
        assert_eq!(c.answer(0, 4, &st), Effect::Trust(false));
        // And with no press, the state machine keeps its question.
        let mut t = Trust::default();
        t.offer(Via::Pinned, bound(None), K1);
        assert!(t.question().is_some());
    }

    // Review of #194: a hold that began on another page ("This shrimp", where a right hold goes on
    // to "Forget <hub>?") and is still held when the trust question opens over it completes as a
    // Yes. The firmware keeps the hold's `Side::Shrimp` and calls `Control::answer` on the page
    // shown at release (main.rs `Act::Long`), and `ask_trust` replaces the page mid-hold. A hold
    // that completes less than a whole hold (`press::SIDE_MS`) after the question appeared began
    // before it, so it must not answer it.
    #[test]
    fn review_a_hold_begun_before_the_question_does_not_answer_it() {
        let st = Status {
            percent: None,
            charging: false,
            bright: 1,
            speed: 1,
            link: control::Link::Hub,
            bars: 0,
            key: String::new(),
            version: String::new(),
            time: None,
            name: None,
            hub: Some("Den".into()),
        };
        let mut c = Control::default();
        c.open(0);
        c.page = Page::Shrimp;
        // t=1000: right goes down on "This shrimp" (to forget the hub).
        // t=1500: the hub's `firmware-key` arrives; the question opens over the page.
        c.ask_trust(false, 1500);
        // t=1800: the hold reaches SIDE_MS and fires on the page shown now.
        assert_ne!(
            c.answer(1, 1000 + crate::press::SIDE_MS, &st),
            Effect::Trust(true),
            "a hold that began on This shrimp said Yes to the firmware key"
        );
    }

    // Review of #194: after a No the hub can offer again at once, and the question reopens over
    // whatever shows (the tiles, "This shrimp"): every way out of it is a No, so a hub (or anyone
    // with its link key) can keep the shrimp on the question until it gets a Yes, and the person
    // cannot reach "Forget <hub>" on the panel. A No should hold for a while (this boot, this
    // link, or a cool-down) on the device, not only by the hub's good manners.
    #[test]
    fn review_a_no_is_not_asked_again_at_once() {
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
    fn the_question_reads_and_names_the_hub() {
        use crate::font::FontMeasure;
        for (changed, want) in [
            (false, "Trust firmware from Den?"),
            (true, "Trust the new firmware key from Den?"),
        ] {
            let w = control::trust_widget("Den", changed);
            assert_eq!(w.id, control::TRUST);
            let l = crate::display::compose(
                &control::confirm_frame_of(&w),
                &|id| (id == w.id).then_some(&w),
                0,
                &FontMeasure,
            );
            let text: String = l
                .cmds
                .iter()
                .filter_map(|c| match c {
                    crate::display::Cmd::Text(t) => Some(t.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join(" ");
            // The headline may wrap: its words, in order.
            let words: Vec<&str> = text.split_whitespace().collect();
            let want: Vec<&str> = want.split_whitespace().collect();
            assert!(
                words.windows(want.len()).any(|w| w == want.as_slice()),
                "{text}"
            );
            assert!(words.contains(&"No") && words.contains(&"Yes"), "{text}");
        }
        // Odd characters in a hub's name stay out of the question; a long name is cut after a
        // word and says so.
        assert_eq!(control::trust_widget("{\"x\"}", false).id, control::TRUST);
        let long = alloc::format!(
            "{:?}",
            control::trust_widget("OpenShrimp hub on the desk", true)
        );
        assert!(
            long.contains("Trust the new firmware key from OpenShrimp hub on the…?"),
            "{long}"
        );
        let fits = alloc::format!(
            "{:?}",
            control::trust_widget("OpenShrimp hub on a desk", false)
        );
        assert!(
            fits.contains("Trust firmware from OpenShrimp hub on a desk?"),
            "{fits}"
        );
    }
}
