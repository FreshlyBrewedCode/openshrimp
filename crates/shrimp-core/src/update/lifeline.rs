//! Versions and the lifeline, the device's side (ADR 0015, section 5; epic #174's task 5;
//! `packages/protocol/src/lifeline.ts`).
//!
//! - **The link** (`NK`, frame 1's version byte, the signed payload) is version 3 and frozen; the
//!   **messages** inside have their own version. The hub says its newest in its `hub` message
//!   (frame 2), before `hello`; this core speaks its own and the one before, and says the hub's
//!   in `hello` when that is its own N−1 ([`crate::protocol::hello_version`]).
//! - **A hub that announced `lifeline`** reads `hello`'s `image` and `order` (the running image's
//!   SHA-256 and order); an older hub's `hello` is strict, so it gets neither.
//! - **A hub that does not serve the device's version fully** answers `hello` with a non-fatal
//!   `version` error and a [`Lifeline`] message, never `welcome`: only the update messages travel.
//!   An image that runs there never proves itself ([`super::Proof`] needs a full `welcome`), and
//!   goes back by itself.
//! - **The screen** ([`Older`], drawn as the card `crate::splash::Card::Older`, design round 10's
//!   H1): "Older hub · Update your hub · hub 0.2.0 · shrimp 0.3.0", standing while the hub keeps
//!   the shrimp on the lifeline, with two ways out: update the hub (words only), or go back to
//!   the hub's firmware (the pill "Go back", then the question [`crate::control::go_back_widget`],
//!   an explicit Yes; offered only when the hub has an image for this board, at or above the
//!   floor, that is not the one running; below the floor "no way back to 0.2.0"). The Yes
//!   sends `update-request` ([`request_json`]); the hub then offers that image as the owner's
//!   command, and every check of an offer runs as ever ([`super::check_offer`]). When the hub
//!   turns it down (a non-fatal `error` `update`), the screen shows again with the hub's words
//!   ([`Older::refused`]), so a Yes never does nothing in silence.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use super::Running;

/// One image the hub can offer, as the `lifeline` message lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HubImage {
    pub board: String,
    /// The release it belongs to (shown, never compared).
    pub version: String,
    pub order: u32,
    pub image: [u8; 32],
}

/// The hub's `lifeline` message: its newest protocol version `v`, its oldest full one, its
/// release, and the firmware it can offer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Lifeline {
    pub v: u32,
    pub oldest: u32,
    pub hub: String,
    pub images: Vec<HubImage>,
}

/// Which side is behind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Behind {
    /// The hub speaks an older protocol than this shrimp: "Your hub is older".
    Hub,
    /// The shrimp speaks an older protocol than the hub serves: its hub updates it.
    Shrimp,
}

/// What the screen says, and whether going back is possible.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Older {
    pub behind: Behind,
    /// The hub's release, in plain characters.
    pub hub: String,
    /// This shrimp's release, in plain characters; None for an image flashed by cable (it has
    /// no release, and its hash would not fit the headline).
    pub shrimp: Option<String>,
    /// The hub's firmware for this board to go back to, when there is one at or above the
    /// floor that is not the image running.
    pub back: Option<HubImage>,
    /// The hub's firmware for this board that the floor forbids going back to (its version, in
    /// plain characters), when there is no way back: "no way back to 0.2.0" (design round 10,
    /// `R10Hub`, "Never below the floor").
    pub below: Option<String>,
    /// The hub's words when it turned the owner's Yes down (`error` `update`, [`Older::refused`]):
    /// the line under the headline says them instead of the way out.
    pub said: Option<String>,
}

/// At most this many characters of the hub's words on the screen: one line under the headline
/// (the hub's words are shorter, `packages/hub/src/update/updates.ts` `REFUSED`).
pub const WORDS_CHARS: usize = 24;

/// The hub's words for the screen: plain characters only (letters, digits, spaces and
/// `.,:'-`), at most [`WORDS_CHARS`], "?" when nothing is left.
pub fn plain_words(w: &str) -> String {
    let s: String = w
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | ',' | ':' | '\'' | '-'))
        .take(WORDS_CHARS)
        .collect();
    let s = s.trim();
    if s.is_empty() {
        "?".into()
    } else {
        s.into()
    }
}

/// At most this many characters of a version on the screen.
pub const VERSION_CHARS: usize = 10;

/// A version for the screen: the release without its build part (after `+`), in plain
/// characters (letters, digits, `.`, `-`), at most
/// [`VERSION_CHARS`], "?" when nothing is left.
pub fn plain_version(v: &str) -> String {
    let s: String = v
        .split('+')
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
        .take(VERSION_CHARS)
        .collect();
    if s.is_empty() {
        "?".into()
    } else {
        s
    }
}

/// The screen for a `lifeline` from the device's own hub. `spoken`: the protocol version this
/// core said in `hello`; `release`: the running image's release (its kept manifest's; None for a
/// cable image); `floor`: the floor it never goes below.
pub fn older(
    l: &Lifeline,
    spoken: u32,
    board: &str,
    running: &Running,
    release: Option<&str>,
    floor: u32,
) -> Older {
    let behind = if l.v < spoken {
        Behind::Hub
    } else {
        Behind::Shrimp
    };
    let back = match behind {
        Behind::Hub => l
            .images
            .iter()
            .find(|i| i.board == board && i.order >= floor && i.image != running.sha256)
            .cloned(),
        Behind::Shrimp => None,
    };
    let below = match (behind, &back) {
        (Behind::Hub, None) => l
            .images
            .iter()
            .find(|i| i.board == board && i.order < floor && i.image != running.sha256)
            .map(|i| plain_version(&i.version)),
        _ => None,
    };
    Older {
        behind,
        hub: plain_version(&l.hub),
        shrimp: release.filter(|r| !r.is_empty()).map(plain_version),
        back,
        below,
        said: None,
    }
}

impl Older {
    /// The headline.
    pub fn headline(&self) -> String {
        let shrimp = self
            .shrimp
            .as_deref()
            .map_or(String::new(), |v| format!(" ({v})"));
        match self.behind {
            Behind::Hub => format!("Your hub is older ({}) than this shrimp{shrimp}", self.hub),
            Behind::Shrimp => format!("This shrimp{shrimp} is older than your hub ({})", self.hub),
        }
    }

    /// The line under it: the way out in words (going back to the hub's firmware is the
    /// question after it, [`crate::control::go_back_widget`]), or the hub's words when it turned
    /// the Yes down.
    pub fn detail(&self) -> String {
        if let Some(w) = &self.said {
            return w.clone();
        }
        match self.behind {
            Behind::Hub => "Update your hub".into(),
            Behind::Shrimp => "Your hub updates it".into(),
        }
    }

    /// The card's word (design round 10, H1, `R10Hub`): "Older hub", or "Older shrimp" for a
    /// shrimp older than its hub.
    pub fn word(&self) -> &'static str {
        match self.behind {
            Behind::Hub => "Older hub",
            Behind::Shrimp => "Older shrimp",
        }
    }

    /// The card's dim line: "hub 0.2.0 · shrimp 0.3.0" ("hub 0.2.0" for a shrimp with no
    /// release), or "no way back to 0.2.0" below the floor.
    pub fn versions(&self) -> String {
        if let Some(v) = &self.below {
            return format!("no way back to {v}");
        }
        match &self.shrimp {
            Some(s) => format!("hub {} · shrimp {s}", self.hub),
            None => format!("hub {}", self.hub),
        }
    }

    /// The question after it ([`crate::control::go_back_widget`]): "Downgrade to 0.2.0?" (design
    /// round 10, the user's words); None without a way back.
    pub fn question(&self) -> Option<String> {
        let b = self.back.as_ref()?;
        Some(format!("Downgrade to {}?", plain_version(&b.version)))
    }

    /// The same screen after the hub turned the owner's Yes to going back down (a non-fatal
    /// `error` `update` after `update-request`): it says why in the hub's words, and asks no
    /// more (no way back is offered; a new `lifeline` brings it again).
    pub fn refused(&self, words: &str) -> Older {
        Older {
            back: None,
            below: None,
            said: Some(plain_words(words)),
            ..self.clone()
        }
    }
}

/// What the device keeps about "Your hub is older" between the hub's `lifeline` messages and
/// the panel (#197's re-check), so a screen on display never answers for information that
/// changed under it:
///
/// - **The newest screen** the hub said ([`OlderState::heard`]): a different one closes an open
///   screen unanswered and shows again from the statement (the question's guard starts again).
/// - **The step it reached** (the question after the statement), for the same screen only.
/// - **An answer is about the screen it was given on** (`shown`, what the control centre showed):
///   the Yes requests exactly the image that question named, and a Cancel on a screen that is no
///   longer the newest leaves the newer one as it is.
/// - **The screen a Yes was said on**, until the hub offers ([`OlderState::offered`]) or turns it
///   down in words ([`OlderState::refused`], the statement again with them).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct OlderState {
    /// The screen to show (the hub's newest), until it is dismissed or answered.
    pub newest: Option<Older>,
    /// The newest screen reached its question: it shows again there.
    pub at_question: bool,
    /// The screen the owner said Yes on, while the hub's answer is due.
    pub asked: Option<Older>,
}

impl OlderState {
    /// A `lifeline` from the device's own hub says `o`. True when that changes what shows: the
    /// caller closes an open screen unanswered and shows the new one from its statement.
    pub fn heard(&mut self, o: Older) -> bool {
        if self.newest.as_ref() == Some(&o) {
            return false;
        }
        self.newest = Some(o);
        self.at_question = false;
        true
    }

    /// The screen `shown` reached its question.
    pub fn reached_question(&mut self, shown: Option<&Older>) {
        if shown.is_some() && shown == self.newest.as_ref() {
            self.at_question = true;
        }
    }

    fn done_with(&mut self, shown: Option<&Older>) {
        if shown == self.newest.as_ref() {
            self.newest = None;
            self.at_question = false;
        }
    }

    /// Yes on the question of `shown`: the image it named, to request (none without one).
    pub fn yes(&mut self, shown: Option<&Older>) -> Option<HubImage> {
        let image = shown.and_then(|o| o.back.clone())?;
        self.done_with(shown);
        self.asked = shown.cloned();
        Some(image)
    }

    /// Cancel on the question of `shown`: the card stands again (it shows again from the card).
    pub fn cancelled(&mut self, shown: Option<&Older>) {
        if shown.is_some() && shown == self.newest.as_ref() {
            self.at_question = false;
        }
    }

    /// The hub turned the Yes down in `words`: true when the statement shows again with them.
    pub fn refused(&mut self, words: &str) -> bool {
        let Some(o) = self.asked.take() else {
            return false;
        };
        self.newest = Some(o.refused(words));
        self.at_question = false;
        true
    }

    /// The hub offered an update: the Yes was heard.
    pub fn offered(&mut self) {
        self.asked = None;
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// `update-request`: the owner said Yes on the panel to going back to the hub's firmware.
pub fn request_json(image: &[u8; 32]) -> String {
    format!(r#"{{"t":"update-request","image":"{}"}}"#, hex(image))
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn lifeline(v: u32, images: Vec<HubImage>) -> Lifeline {
        Lifeline {
            v,
            oldest: v - 1,
            hub: "0.2.0".into(),
            images,
        }
    }

    fn image(order: u32, b: u8) -> HubImage {
        HubImage {
            board: "c6-amoled-2.16".into(),
            version: "0.2.0".into(),
            order,
            image: [b; 32],
        }
    }

    const RUNNING: Running = Running {
        order: 9,
        sha256: [0x5c; 32],
    };

    #[test]
    fn a_hub_older_than_the_shrimp_offers_its_firmware_at_or_above_the_floor() {
        let l = lifeline(3, vec![image(4, 1)]);
        let o = older(&l, 5, "c6-amoled-2.16", &RUNNING, Some("0.3.0"), 0);
        assert_eq!(o.behind, Behind::Hub);
        assert_eq!(
            o.headline(),
            "Your hub is older (0.2.0) than this shrimp (0.3.0)"
        );
        assert_eq!(o.detail(), "Update your hub");
        assert_eq!(
            (o.word(), o.versions().as_str()),
            ("Older hub", "hub 0.2.0 · shrimp 0.3.0")
        );
        assert_eq!(o.back, Some(image(4, 1)));
        assert_eq!(o.below, None);
        // Never below the floor: the way back is not offered at all, and the card says so.
        let o = older(&l, 5, "c6-amoled-2.16", &RUNNING, Some("0.3.0"), 5);
        assert_eq!(o.back, None);
        assert_eq!(o.below.as_deref(), Some("0.2.0"));
        assert_eq!(o.versions(), "no way back to 0.2.0");
        // Not for another board, not the image that runs, not when the hub has none.
        assert_eq!(older(&l, 5, "s3", &RUNNING, None, 0).back, None);
        let same = lifeline(3, vec![image(4, 0x5c)]);
        assert_eq!(
            older(&same, 5, "c6-amoled-2.16", &RUNNING, None, 0).back,
            None
        );
        assert_eq!(
            older(&lifeline(3, vec![]), 5, "c6-amoled-2.16", &RUNNING, None, 0).back,
            None
        );
    }

    #[test]
    fn a_cable_image_names_no_release_and_a_shrimp_behind_its_hub_waits() {
        let l = lifeline(9, vec![image(4, 1)]);
        let o = older(&l, 3, "c6-amoled-2.16", &RUNNING, None, 0);
        assert_eq!(o.behind, Behind::Shrimp);
        assert_eq!(o.headline(), "This shrimp is older than your hub (0.2.0)");
        assert_eq!(o.detail(), "Your hub updates it");
        assert_eq!(
            (o.word(), o.versions().as_str()),
            ("Older shrimp", "hub 0.2.0")
        );
        assert_eq!(o.back, None);
        assert_eq!(o.below, None);
        let o = older(
            &lifeline(3, vec![]),
            5,
            "c6-amoled-2.16",
            &RUNNING,
            Some(""),
            0,
        );
        assert_eq!(o.headline(), "Your hub is older (0.2.0) than this shrimp");
    }

    #[test]
    fn versions_are_kept_plain_and_short() {
        assert_eq!(plain_version("0.3.0-rc.1+build.77"), "0.3.0-rc.1");
        assert_eq!(plain_version("0.3.0-nightly.2026"), "0.3.0-nigh");
        assert_eq!(plain_version("<b>\"x\"</b>"), "bxb");
        assert_eq!(plain_version("  "), "?");
    }

    #[test]
    fn a_new_lifeline_replaces_the_screen_and_an_answer_is_about_what_showed() {
        let none = older(&lifeline(3, vec![]), 5, "c6-amoled-2.16", &RUNNING, None, 0);
        let one = older(
            &lifeline(3, vec![image(4, 1)]),
            5,
            "c6-amoled-2.16",
            &RUNNING,
            None,
            0,
        );
        let two = older(
            &lifeline(3, vec![image(6, 2)]),
            5,
            "c6-amoled-2.16",
            &RUNNING,
            None,
            0,
        );
        let mut s = OlderState::default();
        assert!(s.heard(one.clone()));
        // The same again changes nothing, the step it reached included.
        s.reached_question(Some(&one));
        assert!(!s.heard(one.clone()));
        assert!(s.at_question);
        // Another: from the statement again.
        assert!(s.heard(two.clone()));
        assert!(!s.at_question);
        // A Yes given on the question that showed `one` asks for `one`'s image, and keeps `two`.
        assert_eq!(s.yes(Some(&one)), Some(image(4, 1)));
        assert_eq!(s.newest, Some(two.clone()));
        assert_eq!(s.asked, Some(one.clone()));
        // Cancel on a stale question: the newer screen (with its way back) stays as it is.
        assert!(s.heard(none.clone()));
        assert!(s.heard(two.clone()));
        s.reached_question(Some(&two));
        s.cancelled(Some(&none));
        assert!(s.at_question);
        // Cancel on the newest: the card again.
        s.cancelled(Some(&two));
        assert!(!s.at_question);
        assert_eq!(s.newest, Some(two.clone()));
        // The newest answered: done with it. A step reached on a stale screen does not count.
        s.reached_question(Some(&one));
        assert!(!s.at_question);
        assert_eq!(s.yes(Some(&two)), Some(image(6, 2)));
        assert_eq!(s.newest, None);
        // The hub turns it down: the statement again, in its words; an offer clears the ask.
        assert!(s.refused("Hub's key not trusted"));
        assert_eq!(
            s.newest.as_ref().map(|o| o.detail()),
            Some("Hub's key not trusted".into())
        );
        assert!(!s.refused("again"));
        assert_eq!(s.yes(Some(&none)), None);
        s.offered();
        assert_eq!(s.asked, None);
    }

    #[test]
    fn a_refused_yes_says_the_hubs_words_and_asks_no_more() {
        let l = lifeline(3, vec![image(4, 1)]);
        let o = older(&l, 5, "c6-amoled-2.16", &RUNNING, Some("0.3.0"), 0);
        let r = o.refused("Hub's key not trusted");
        assert_eq!(r.headline(), o.headline());
        assert_eq!(r.detail(), "Hub's key not trusted");
        assert_eq!(r.back, None);
        // Words for a screen and a JSON string: plain, short, never empty.
        assert_eq!(plain_words("\"a\\b\" <x>\u{1b}[31m"), "ab x31m");
        assert_eq!(plain_words(&"w".repeat(99)).len(), WORDS_CHARS);
        assert_eq!(plain_words("  \n"), "?");
    }

    #[test]
    fn the_request_names_the_image() {
        assert_eq!(
            request_json(&[0xab; 32]),
            format!(r#"{{"t":"update-request","image":"{}"}}"#, "ab".repeat(32))
        );
    }

    /// The vectors the lab checks its mirror against (`lifeline-vectors.json`): the version said
    /// in `hello`, versions and the hub's words for the screen, the order of the full screens,
    /// and the screen for each `lifeline` (which image is the way back, by board, floor and what
    /// runs). After a deliberate change:
    /// `SHRIMP_LIFELINE_WRITE=1 cargo test -p shrimp-core lifeline`.
    #[test]
    fn the_lifeline_vectors_are_the_cores() {
        use crate::protocol::{hello_version, HubMessage, MESSAGES_VERSION};
        use crate::screen::{first, Layer};
        use serde_json::{json, Value};
        extern crate std;
        let n = MESSAGES_VERSION;
        let hello: Vec<Value> = [0, 1, n - 1, n, n + 1, n + 2, u32::MAX]
            .iter()
            .map(|&h| json!([h, hello_version(h)]))
            .collect();
        let versions: Vec<Value> = [
            "0.3.0",
            "0.3.0-rc.1+build.77",
            "0.3.0-nightly.2026",
            "<b>\"x\"</b>",
            "Café 1.0",
            "  ",
            "",
        ]
        .iter()
        .map(|v| json!([v, plain_version(v)]))
        .collect();
        let words: Vec<Value> = [
            "Hub's key not trusted",
            "It does not trust the hub's firmware key",
            "\"quoted\" \\ <b>bold</b>\u{1b}[31m",
            "Ünïcödé, then plain",
            &"long ".repeat(20),
            " \n\t ",
        ]
        .iter()
        .map(|w| json!([w, plain_words(w)]))
        .collect();
        let mut screens_wanted = Vec::new();
        for bits in 0..(1u16 << Layer::ORDER.len()) {
            let wanted: Vec<Layer> = Layer::ORDER
                .iter()
                .enumerate()
                .filter(|(i, _)| bits & (1 << i) != 0)
                .map(|(_, f)| *f)
                .collect();
            screens_wanted.push(json!([
                wanted.iter().map(|f| f.name()).collect::<Vec<_>>(),
                first(&wanted).map(|f| f.name())
            ]));
        }
        let img = |board: &str, version: &str, order: u32, b: u8| json!({ "board": board, "version": version, "order": order, "image": hex(&[b; 32]) });
        let c6 = "c6-amoled-2.16";
        let cases = [
            // hub's v, spoken, images, running image byte, release, floor
            (1, n, vec![img(c6, "0.2.0", 4, 1)], 0x5c, Some("0.3.0"), 0),
            // Another board's image first: the way back is this board's.
            (
                1,
                n,
                vec![img("s3-box", "0.2.0", 9, 2), img(c6, "0.2.0+b.7", 4, 1)],
                0x5c,
                Some("0.3.0"),
                0,
            ),
            // Below the floor: none; the image that runs: the next one.
            (1, n, vec![img(c6, "0.2.0", 4, 1)], 0x5c, None, 5),
            (
                1,
                n,
                vec![img(c6, "0.2.0", 4, 0x5c), img(c6, "0.1.9", 3, 3)],
                0x5c,
                Some(""),
                0,
            ),
            // This shrimp is the older one: its hub updates it, no way back.
            (
                n + 2,
                n,
                vec![img(c6, "0.2.0", 4, 1)],
                0x5c,
                Some("0.3.0"),
                0,
            ),
        ];
        let screens: Vec<Value> = cases
            .iter()
            .map(|(v, spoken, images, running, release, floor)| {
                let message = json!({
                    "t": "lifeline", "v": v, "oldest": v.saturating_sub(1), "hub": "0.2.0<x>+77",
                    "firmware": images,
                });
                let l = match HubMessage::parse(&serde_json::to_string(&message).unwrap()) {
                    Ok(HubMessage::Lifeline(l)) => l,
                    other => panic!("{other:?}"),
                };
                let r = Running {
                    order: 9,
                    sha256: [*running; 32],
                };
                let o = older(&l, *spoken, c6, &r, *release, *floor);
                json!({
                    "lifeline": message,
                    "spoken": spoken,
                    "running": { "board": c6, "image": hex(&r.sha256), "release": release, "floor": floor },
                    "headline": o.headline(),
                    "detail": o.detail(),
                    "word": o.word(),
                    "versions": o.versions(),
                    "question": o.question(),
                    "back": o.back.as_ref().map(|b| hex(&b.image)),
                })
            })
            .collect();
        use crate::update::outgoing::{gate, LinkState, Outgoing, Peer};
        let mut outgoing = Vec::new();
        for link in LinkState::ALL {
            for (encrypted, pinned) in [(true, true), (true, false), (false, true)] {
                for m in Outgoing::ALL {
                    let g = gate(link, Peer { encrypted, pinned }, m);
                    outgoing.push(json!([link.name(), encrypted, pinned, m.name(), g.name()]));
                }
            }
        }
        let now = json!({
            "outgoing": outgoing,
            "_": "The device core's lifeline rules (crates/shrimp-core/src/update/lifeline.rs, screen::first, update::outgoing::gate as [link, encrypted, pinned, message, send|hold|drop]): checked by the core and the lab (packages/lab/src/device/lifeline.test.ts).",
            "messagesVersion": n,
            "wordsChars": WORDS_CHARS,
            "helloVersion": hello,
            "plainVersion": versions,
            "plainWords": words,
            "order": Layer::ORDER.iter().map(|f| f.name()).collect::<Vec<_>>(),
            "fullScreen": screens_wanted,
            "screens": screens,
        });
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/update/lifeline-vectors.json"
        );
        if std::env::var("SHRIMP_LIFELINE_WRITE").is_ok() {
            std::fs::write(path, serde_json::to_string_pretty(&now).unwrap() + "\n").unwrap();
        }
        let recorded: Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(recorded, now);
    }
}
