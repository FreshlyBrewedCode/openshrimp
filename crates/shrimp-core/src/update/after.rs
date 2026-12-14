//! After the restart, and when an update stops (design round 10, moments 3 and 4; #266): what
//! the shrimp says about an update once it is over. **No message of its own:** the device knows
//! it all from what it keeps over the restart ([`super::device::Kept`]: the tried manifest, the
//! offer's id, why it went back) and from its own transfer.
//!
//! - **The splash of a boot that follows an update** ([`splash_version`]): "Connected · 0.3.0"
//!   on the first boot of a new image, and "Connected · 0.2.0" on the boot back on the old one
//!   after a rollback (`R10After`: "back on the old one"). Any other boot says "Connected".
//! - **The first minute** shows nothing: the image proves itself behind the glass.
//! - **"Updated to 0.3.0"** ([`Moments::proven`], `R10After` U1): once the image proved itself, a
//!   strip at the bottom edge, where "Reconnecting" sits, for [`STRIP_MS`] from when it is
//!   first seen on a lit panel; a dark screen shows it once at the next wake. It takes no input.
//!   **"Back on 0.2.0"** in its place when the image that proved itself is older (a lower order)
//!   than the one it replaced: the way back from "Your hub is older" (`R10Hub`).
//! - **"Went back"** ([`Moments::went_back`]): the image tried did not prove itself and the
//!   shrimp is back on the one before. A black title card with the orange shrimp and the warning
//!   badge, three lines: the word, the reason ([`line`]), "Still on 0.2.0".
//! - **"Stopped"** ([`Moments::stopped`]): an update the person saw (its progress showed, or they
//!   said Update on "Update?") ended before the restart. The same card.
//! - **Both cards** stay until a press or a tap that began [`GUARD_MS`] after the card was seen
//!   on a lit panel ([`Moments::press`]; a press that wakes a dark panel never counts), and
//!   are then never shown again. The press does nothing else.
//! - **The reasons** are the round's table (section 4): the protocol's reasons grouped into
//!   eight lines. What the hub sorts out by itself never reaches the screen ([`line`] is None):
//!   `busy`, `pending`, `same`, `battery`, `cancelled`, `slot`, `replaces`, `downgrade`,
//!   `sideways`, and `memory` (the hub offers again from 0).
//! - **The hub tries again by itself after `gap`**: that card waits [`RETRY_MS`] before it may
//!   show, and any offer of the same update ([`Moments::offered`]) or a transfer that starts
//!   ([`Moments::started`]) drops a "Stopped" card that is no longer true.
//!
//! **Who holds the screen** (`crate::screen::Layer::After`): under an overlay approval, the trust
//! question, "Your hub is older" and the rest of the overlay (a listen, a talk); over "Update?"
//! (it waits until the card is gone) and the hub's scene. The caller opens the card only on a lit
//! panel, while the hub's scene shows with nothing of the device's own over it (not over the
//! tiles, a preview, the hand-over, the power-off), the shelf closed, no button down and no
//! finger on the glass ([`Moments::may_open`]). Once up it stays until it is answered by a press;
//! something higher up hides it, and it shows again after.

use alloc::format;
use alloc::string::String;

use super::ask::{plain, short};
use super::{Reason, Report};
use crate::time::Ms;

/// The "Updated" strip stays this long after it was first seen on a lit panel (`R10Build` part
/// 4: "rises as a peek; 6,000; sinks").
pub const STRIP_MS: Ms = 6_000;
/// A press or a tap dismisses a card only when it began this long after the card was seen on a
/// lit panel (the trust question's guard, `crate::control::QUESTION_GUARD_MS`).
pub const GUARD_MS: Ms = crate::control::QUESTION_GUARD_MS;
/// After `gap` the hub offers the same update again at once (from byte 0): the card waits this
/// long for that offer before it may show.
pub const RETRY_MS: Ms = 5_000;

/// How an update ended, as the device reports it (the round's "Reported" column).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    /// `rolled-back`: after the restart, the image tried did not prove itself.
    RolledBack,
    /// `refused`: not taken, nothing written.
    Refused,
    /// `failed`: the transfer or the check failed; what runs keeps running.
    Failed,
}

impl Ended {
    pub fn name(self) -> &'static str {
        match self {
            Ended::RolledBack => "rolled-back",
            Ended::Refused => "refused",
            Ended::Failed => "failed",
        }
    }
}

/// The card's word.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Word {
    /// "Went back": the shrimp restarted into the image and came back.
    WentBack,
    /// "Stopped": the update ended before the restart; the shrimp never left its firmware.
    Stopped,
}

impl Word {
    pub fn text(self) -> &'static str {
        match self {
            Word::WentBack => "Went back",
            Word::Stopped => "Stopped",
        }
    }
}

/// What a "Went back" or "Stopped" card says (`crate::splash::Card::Told`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Told {
    pub word: Word,
    /// The reason, one line ("0.3.0 lost the hub").
    pub line: String,
    /// The same without the version, where the line does not fit ("It lost the hub").
    pub short: String,
    /// The firmware that runs: "Still on <still>".
    pub still: String,
}

/// The round's table (section 4): the word and the line for how an update ended and why, `tried`
/// naming the image tried (its version, or its short hash). None: the hub sorts it out by itself,
/// and the screen says nothing. A rollback for any reason but `timeout` (`reset`, or the mark
/// that failed, `write`) did not start as far as the person can tell.
pub fn line(ended: Ended, reason: Reason, tried: &str) -> Option<(Word, String, String)> {
    use Reason as R;
    let went = |what: &str| {
        (
            Word::WentBack,
            format!("{tried} {what}"),
            format!("It {what}"),
        )
    };
    let stopped = |s: &str| (Word::Stopped, String::from(s), String::from(s));
    Some(match (ended, reason) {
        (Ended::RolledBack, R::Timeout) => went("lost the hub"),
        (Ended::RolledBack, _) => went("did not start"),
        (_, R::Signature | R::Approval) => stopped("No signature I trust"),
        (_, R::Board | R::Chip | R::Layout) => stopped("Not for this shrimp"),
        (_, R::Floor) => stopped("Too old to install"),
        (_, R::Header | R::Manifest | R::Hash | R::Image) => stopped("Damaged on the way"),
        (_, R::Size | R::Write) => stopped("Could not write it"),
        (_, R::Gap | R::Idle) => stopped("The hub went away"),
        _ => return None,
    })
}

/// What the cards name a firmware by: its release ([`plain`]), else its short hash.
pub fn name(release: Option<&str>, sha256: &[u8; 32]) -> String {
    release.and_then(plain).unwrap_or_else(|| short(sha256))
}

/// The card for how an update ended (None: nothing is said). `tried`: the image tried, `still`:
/// the one that runs, as [`name`] gives them.
pub fn told(ended: Ended, reason: Reason, tried: &str, still: &str) -> Option<Told> {
    let (word, line, short) = line(ended, reason, tried)?;
    Some(Told {
        word,
        line,
        short,
        still: String::from(still),
    })
}

/// The splash's version on this boot (`R10After`: "Connected · 0.3.0"): Some(`running`, the name
/// of what runs) when the boot follows an update, proven or not ([`report`]: the device still
/// owes the hub the outcome), else None ("Connected" alone).
///
/// [`report`]: super::device::Kept::report
pub fn splash_version(report: Option<&Report>, running: &str) -> Option<String> {
    report.map(|_| String::from(running))
}

/// The strip's words: "Updated to 0.3.0", or "Back on 0.2.0" for an image older (a lower order)
/// than the one it replaced.
pub fn strip_text(back: bool, version: &str) -> String {
    if back {
        format!("Back on {version}")
    } else {
        format!("Updated to {version}")
    }
}

/// A card waiting to be seen, or on screen.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Held {
    told: Told,
    /// The update's offer id ("Stopped"; None for "Went back").
    id: Option<u32>,
    /// It may show from then on.
    from: Ms,
    /// On screen (the caller opened it).
    shown: bool,
    /// Seen on a lit panel from then on (its guard counts from there).
    seen: Option<Ms>,
}

/// The strip, from when it was first seen.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Strip {
    back: bool,
    version: String,
    seen: Option<Ms>,
}

/// What the shrimp still has to say about its updates this boot: at most one card and one strip.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Moments {
    card: Option<Held>,
    strip: Option<Strip>,
}

impl Moments {
    /// At boot: the update this boot follows went back (the report the device owes the hub is
    /// `rolled-back`). `tried` and `still` as [`name`] gives them. True if it has a card.
    pub fn went_back(&mut self, reason: Reason, tried: &str, still: &str) -> bool {
        self.set(told(Ended::RolledBack, reason, tried, still), None, 0)
    }

    /// An update the person saw (its progress showed, or they said Update on "Update?") ended
    /// before the restart (`refused` or `failed`) at `now`. True if it has a card; after `gap`
    /// it may show only from [`RETRY_MS`] on (the hub's retry drops it first: [`Moments::offered`]).
    pub fn stopped(
        &mut self,
        id: u32,
        ended: Ended,
        reason: Reason,
        tried: &str,
        still: &str,
        now: Ms,
    ) -> bool {
        let from = if reason == Reason::Gap {
            now + RETRY_MS
        } else {
            now
        };
        self.set(told(ended, reason, tried, still), Some(id), from)
    }

    fn set(&mut self, told: Option<Told>, id: Option<u32>, from: Ms) -> bool {
        let Some(told) = told else {
            return false;
        };
        self.card = Some(Held {
            told,
            id,
            from,
            shown: false,
            seen: None,
        });
        true
    }

    /// The hub offers update `id`: a "Stopped" card about it is no longer the end of the story
    /// (the hub's retry), and goes unseen.
    pub fn offered(&mut self, id: u32) {
        if self.card.as_ref().is_some_and(|c| c.id == Some(id)) {
            self.card = None;
        }
    }

    /// A transfer starts (its first chunk is written): a "Stopped" card from before goes.
    pub fn started(&mut self) {
        if self.card.as_ref().is_some_and(|c| c.id.is_some()) {
            self.card = None;
        }
    }

    /// The card it has to show (on screen or waiting), from `now` on.
    pub fn card(&self, now: Ms) -> Option<&Told> {
        self.card
            .as_ref()
            .filter(|c| c.shown || now >= c.from)
            .map(|c| &c.told)
    }

    /// On screen.
    pub fn shown(&self) -> bool {
        self.card.as_ref().is_some_and(|c| c.shown)
    }

    /// It may open now: it has a card due, not on screen, and the caller says the moment is
    /// right (`calm`: a lit panel, the hub's scene with nothing of the device's own over it, the
    /// shelf closed; no button down, no finger on the glass).
    pub fn may_open(&self, now: Ms, calm: bool) -> bool {
        calm && !self.shown() && self.card(now).is_some()
    }

    /// The caller put it on screen.
    pub fn open(&mut self) {
        if let Some(c) = self.card.as_mut() {
            c.shown = true;
            c.seen = None;
        }
    }

    /// Something higher up took the screen: it goes, unanswered, and shows again after.
    pub fn close(&mut self) {
        if let Some(c) = self.card.as_mut() {
            c.shown = false;
            c.seen = None;
        }
    }

    /// The card is on a lit panel from `at` on (its guard counts from there): the first call
    /// counts until it is unseen again.
    pub fn seen(&mut self, at: Ms) {
        if let Some(c) = self.card.as_mut().filter(|c| c.shown && c.seen.is_none()) {
            c.seen = Some(at);
        }
    }

    /// The panel went dark under it: seen again once lit.
    pub fn unseen(&mut self) {
        if let Some(c) = self.card.as_mut() {
            c.seen = None;
        }
    }

    /// Whether a press or a touch begun at `began` dismisses the card: on screen, seen, and
    /// begun [`GUARD_MS`] after that.
    pub fn accepts(&self, began: Ms) -> bool {
        self.card
            .as_ref()
            .is_some_and(|c| c.shown && c.seen.is_some_and(|s| began >= s + GUARD_MS))
    }

    /// A press or a tap begun at `began` on the card: dismissed when it [`accepts`] it (then
    /// never shown again). True if it went. Either way the press does nothing else while the
    /// card shows.
    ///
    /// [`accepts`]: Moments::accepts
    pub fn press(&mut self, began: Ms) -> bool {
        let gone = self.accepts(began);
        if gone {
            self.card = None;
        }
        gone
    }

    /// The image proved itself: the strip says so (`back`: it was older than the one it
    /// replaced).
    pub fn proven(&mut self, back: bool, version: &str) {
        self.strip = Some(Strip {
            back,
            version: String::from(version),
            seen: None,
        });
    }

    /// The strip while it is to be shown at `now` (not seen yet, or seen less than
    /// [`STRIP_MS`] ago): whether it says "Back on", and the version ([`strip_words`]).
    pub fn strip(&self, now: Ms) -> Option<(bool, &str)> {
        self.strip
            .as_ref()
            .filter(|s| s.seen.is_none_or(|t| now < t + STRIP_MS))
            .map(|s| (s.back, s.version.as_str()))
    }

    /// The strip is on a lit panel from `at` on: its time runs from there (once).
    pub fn strip_seen(&mut self, at: Ms) {
        if let Some(s) = self.strip.as_mut().filter(|s| s.seen.is_none()) {
            s.seen = Some(at);
        }
    }

    /// Every round: a strip whose time is over goes. True when it went (the caller redraws).
    pub fn tick(&mut self, now: Ms) -> bool {
        let over = self
            .strip
            .as_ref()
            .is_some_and(|s| s.seen.is_some_and(|t| now >= t + STRIP_MS));
        if over {
            self.strip = None;
        }
        over
    }
}

/// The strip's widget id (the device's own ids start with `~`, which a hub's never do).
pub const STRIP: &str = "~updated";

/// The room the strip's name has (units, its byline's name at 15 / 600 from 61 to 210).
pub const STRIP_ROOM: f32 = 149.0;

/// The strip's words as they fit its room: "Updated to <version>" ([`strip_text`]), else "Now
/// on <version>", else the version alone (the check says the rest); "Back on <version>", else
/// the version alone.
pub fn strip_words(back: bool, version: &str, m: &dyn crate::font::Measure) -> String {
    let now_on = format!("Now on {version}");
    let tries = [strip_text(back, version), now_on];
    let n = if back { 1 } else { 2 };
    tries[..n]
        .iter()
        .find(|t| crate::splash::width(m, t, 15.0, 600) <= STRIP_ROOM)
        .cloned()
        .unwrap_or_else(|| String::from(version))
}

/// The strip as a widget of the device's own (`R10After`, U1: the device's icon with a check, and
/// its words, [`strip_words`]), raised over the bottom edge of the hub's scene as "Reconnecting"
/// is ([`crate::splash::with_strip`]).
pub fn strip_widget(words: &str) -> crate::widget::Widget {
    let text: String = words
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '-'))
        .collect();
    let define = format!(
        r#"{{"t":"define","id":"{STRIP}","rev":1,"status":"calm","kind":"device","mark":"check","elements":[{{"key":"name","type":"Label","props":{{"text":"{text}"}}}}]}}"#
    );
    match crate::protocol::HubMessage::parse(&define) {
        Ok(crate::protocol::HubMessage::Define(w)) => w,
        _ => panic!("after: the strip does not parse"),
    }
}

#[cfg(test)]
mod tests;
