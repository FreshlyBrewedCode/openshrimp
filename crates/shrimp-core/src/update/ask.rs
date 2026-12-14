//! The question "Update?" (design round 10, moment 1, as the user decided it; ADR 0015,
//! sections 2 and 6): the device's own question about an image its own hub offers and the
//! owner has not approved yet (the policy's "ask on the panel", `origin` `auto`).
//!
//! **No message of its own** (the lifeline is frozen, ADR 0015 open point 4): the question is
//! the device's answer to an `update` with `origin` `auto`. Nothing goes to the hub while it
//! asks; **Update** starts the transfer (its first `pull`), **Later** is `refused` `approval`.
//! The hub waits for the answer (`openshrimp device update --ask`, and the system update later).
//!
//! - **It waits for its turn** ([`Question::may_open`]): the caller says when the shrimp is calm
//!   (the link to its hub up, no overlay, no listen, no control centre, no other question of the
//!   device's own, no ask in the hub's scene), and it opens once nothing was pressed or touched
//!   for [`QUIET_MS`] (and nothing stepped it back for as long). Its first showing may wake a
//!   dark screen, as an ask does (the user's decision against the round's recommendation).
//! - **On screen** it closes unanswered whenever something else takes the screen
//!   ([`Question::close`]: never a No) and comes back when the shrimp is calm again.
//! - **Answered** by a hold of left or right ([`crate::press::SIDE_MS`], the pill filling from
//!   [`crate::press::MARK_MS`]) or a tap on a pill ([`YES_BY_TAP`]: the ordinary "Update?"
//!   takes a tap, unlike the trust and downgrade questions). Only a press or a touch that began
//!   [`GUARD_MS`] after the card was seen on a lit screen counts ([`Question::accepts`]), as on
//!   the trust question. The chosen pill wears its check for [`GOT_IT_MS`].
//! - **Later** ([`Answered::Later`]): `refused` `approval` at once, and the same image is not
//!   asked about again before the next day ([`Question::offered`]: the next local day when the
//!   device knows its clock and zone, else [`LATER_MS`]). A restart forgets it: the hub's daily
//!   rhythm decides when it offers again; this is the device's floor under it.
//! - **Update:** after the check, the transfer starts once the power rule holds and the shrimp
//!   is idle ([`Question::due`]); below the power rule "Plug me in" shows for [`PLUG_MS`] after
//!   the Yes and at every wake ([`Question::plug`]), and on the cable it starts by itself.
//! - **A dropped link** keeps the question but hides it ([`Question::link_lost`]): the hub offers
//!   the same id again when the shrimp is back ([`Offered::Again`]), and it goes on where it was
//!   (an Update given stays given). Another offer replaces it; `update-cancel` drops it. A hub
//!   that does not offer it again within [`AGAIN_MS`] of the link being back
//!   ([`Question::link_back`]; it restarted, or gave the update up while the shrimp was away)
//!   has forgotten it: the question goes ([`Question::tick`]).
//! - **The Yes below the power rule is said** with a `pull` of no chunks (`credit` 0, offset 0;
//!   [`Question::waits_for_power`]): the frozen message, nothing new. The hub then knows the
//!   person said Update and the shrimp waits for the cable; a hub that has no such update
//!   answers it with `update-cancel`, and the question goes.
//! - **The Yes is kept for the transfer** ([`Question::started`]): the same offer again in this
//!   boot (the hub's retry after `memory` or `gap`; the same id and image) is held approved
//!   ([`Offered::Approved`]), never asks again, and starts as an Update given does: once the
//!   power rule holds, the shrimp is idle and no screen is open ([`Moment`]).
//! - **Only the own hub's offers** reach it: the policy also asks about a guest hub's offers
//!   (`Decision::Ask`), but the firmware takes offers from its pinned hub only (`HubRole::Own`);
//!   a guest's would need a question of its own.

use alloc::string::String;

use super::{Accepted, Decision, Manifest, Offer, Origin, Out, Reason};
use crate::press::Hold;
use crate::time::Ms;

/// Nothing pressed or touched (and nothing stepped the card back) for this long before the
/// question shows (`R10Build` part 4: "idle before the question shows").
pub const QUIET_MS: Ms = 60_000;
/// The chosen pill wears its check this long; then the card goes (Later) or the update starts.
pub const GOT_IT_MS: Ms = 1_000;
/// "Plug me in" shows this long after the Yes, and again at every wake.
pub const PLUG_MS: Ms = 5_000;
/// Later, without the device's clock: the same image is not asked about again for this long.
pub const LATER_MS: Ms = 24 * 60 * 60_000;
/// The link is back: a hub that does not offer the question again within this long has
/// forgotten it (its own `connected` offers again at once).
pub const AGAIN_MS: Ms = 30_000;
/// A day in ms (the local day from the clock and the zone).
pub const DAY_MS: i64 = 86_400_000;
/// The guard: a press or a touch counts only when it began this long after the card was seen
/// (the trust question's, `crate::control::QUESTION_GUARD_MS`).
pub const GUARD_MS: Ms = crate::control::QUESTION_GUARD_MS;
/// The ordinary "Update?" takes a tap, Yes too (round 10: "a hold of 0.8 s or a tap"). Not so
/// the trust and the downgrade questions (`crate::control::QUESTION_YES_BY_TAP`).
pub const YES_BY_TAP: bool = true;

/// What is around the shrimp this round, for "Update?" (the firmware's round, the lab's tick):
/// the one rule for when it may stay and when it may open, the shelf's inputs included
/// (ADR 0017).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Around {
    /// The link to its hub is up (and welcomed), and the hub's scene or the question itself is
    /// what the screen shows, with nothing of the device's own over it (the tiles, the overlay,
    /// a listen, a preview, the hand-over, the power-off, safe mode, an update under way).
    pub scene: bool,
    /// An ask waits in the hub's scene: it comes first.
    pub ask: bool,
    /// The shelf is open (`crate::shelf::shown`): someone is choosing on it, and the hub closes
    /// it on its own calm time. The shrimp is not calm while it is.
    pub shelf: bool,
    /// A button is down: a hold under way (left's mark, the ladder towards the shelf, the shelf
    /// at 0.8 s where nothing is looked at; middle's tiles).
    pub held: bool,
    /// A finger is on the glass (a flick under way, the edge swipe too).
    pub touched: bool,
}

impl Around {
    /// Calm: the question may stay on screen; false closes it unanswered (never a No).
    pub fn calm(self) -> bool {
        self.scene && !self.ask && !self.shelf
    }

    /// Calm and untouched right now: only so may the question open ([`Question::may_open`],
    /// which also wants the quiet minute since the last input, a press of the shelf's or its
    /// edge swipe as any other).
    pub fn quiet(self) -> bool {
        self.calm() && !self.held && !self.touched
    }
}

/// What a hold of left does while an update runs ("Updating", "Checking", "Restarting", the
/// tiles closed): nothing ([`Hold::No`]: no mark, no put-away, no ladder, no shelf), so its
/// release is a short press, which only says "Buttons pause for now" like every other input.
/// Otherwise the hold the scene gives (`crate::shelf::left_hold`).
pub fn left_hold(updating: bool, hold: Hold) -> Hold {
    if updating {
        Hold::No
    } else {
        hold
    }
}

/// Whether an Update given ([`Question::due`]) starts now: the moment as the caller sees it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Moment {
    /// The power rule holds ([`crate::update::power_holds`]).
    pub power: bool,
    /// The link to its hub is up.
    pub live: bool,
    /// Idle: no overlay, no listen (ADR 0015: never mid-listen or mid-talk).
    pub idle: bool,
    /// A screen the person has open: the tiles, a preview, the power-off. The update's own
    /// screen would take its place under the hand: it waits until that closes.
    pub open: bool,
}

/// What an Update given does at a [`Moment`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Start {
    /// Start the transfer (the caller reserves its memory first).
    Now,
    /// Below the power rule: "Plug me in" ([`Question::waits_for_power`]).
    Power,
    /// Wait: not idle, no link, or a screen open.
    Later,
}

impl Moment {
    /// The power rule first ("Plug me in" says so, whatever else is going on), then the rest.
    pub fn start(self) -> Start {
        if !self.power {
            Start::Power
        } else if self.live && self.idle && !self.open {
            Start::Now
        } else {
            Start::Later
        }
    }
}

/// The question's two pills: left and right.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    Later,
    Update,
}

impl Choice {
    /// The pill under a button's option (0: left, Later; 1: right, Update).
    pub fn of_option(option: u8) -> Choice {
        if option == 0 {
            Choice::Later
        } else {
            Choice::Update
        }
    }

    /// The pill a tap at (`x`, `y`) answers: each from its half of the top band
    /// ([`TAP_BAND`] high; `R10Build`: "each pill answers from its half of the top band,
    /// 120 × 46").
    pub fn at(x: f32, y: f32) -> Option<Choice> {
        (y < TAP_BAND).then_some(if x < 120.0 {
            Choice::Later
        } else {
            Choice::Update
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            Choice::Later => "later",
            Choice::Update => "update",
        }
    }
}

/// The top band a tap on a pill counts in (units).
pub const TAP_BAND: f32 = 46.0;

/// Where the question stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// Waiting for its turn: not on screen.
    Waiting,
    /// On screen; `seen`: since when on a lit screen (its fade up over).
    Shown { seen: Option<Ms> },
    /// Answered at `at`: the chosen pill wears its check until [`GOT_IT_MS`] later.
    Chosen { choice: Choice, at: Ms },
    /// Update was chosen: the transfer starts when the power rule holds and the shrimp is idle.
    Approved,
}

/// What an offer comes to for the question ([`Question::offered`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Offered {
    /// Not the question's: the caller takes it the usual way (`crate::update::on_offer`).
    NotMine,
    /// Held: the question asks; nothing goes to the hub until it is answered.
    Asking,
    /// The same offer again (back after a dropped link): it goes on where it was.
    Again,
    /// Said at once: this image was put off with Later earlier today (`refused` `approval`).
    Answer(Out),
    /// The same offer the person said Update to in this boot (the hub's retry after `memory`
    /// or `gap`): held at [`Stage::Approved`], it starts as an Update given does
    /// ([`Question::due`], [`Moment`]), "Plug me in" below the power rule.
    Approved,
}

/// An answer the person gave ([`Question::answer`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Answered {
    /// Send this (`refused` `approval`).
    Later(Out),
    /// The transfer starts after the check ([`Question::due`]).
    Update,
}

#[derive(Clone, Debug)]
struct Held {
    offer: Offer,
    sha256: [u8; 32],
    /// The version the card names (the manifest's, or the image's short hash).
    version: String,
    stage: Stage,
    /// The hub is there for it: offered on this link (false from a dropped link until the hub
    /// offers it again).
    here: bool,
    /// Shown once already (its first showing wakes the screen; later ones wait for a wake).
    told: bool,
    /// "Plug me in" from here.
    plug_at: Option<Ms>,
    /// The hub heard the Yes waits for the cable (the `pull` of no chunks went out).
    power_told: bool,
    /// Hidden by a dropped link, and the link back since: the hub offers it again by
    /// [`AGAIN_MS`] after, or it goes.
    back_at: Option<Ms>,
}

#[derive(Clone, Copy, Debug)]
struct Later {
    sha256: [u8; 32],
    at: Ms,
    day: Option<i64>,
}

/// The question, one at a time.
#[derive(Clone, Debug, Default)]
pub struct Question {
    held: Option<Held>,
    later: Option<Later>,
    /// When it last closed unanswered: the quiet before it shows again counts from here too.
    stepped_back: Option<Ms>,
    /// The Yes of a transfer that started: (offer id, image), kept until the hub withdraws it
    /// or another offer is asked about.
    yes: Option<(u32, [u8; 32])>,
}

/// The local day of a clock (UTC ms) in a zone (minutes east of UTC), for "the next day".
pub fn local_day(utc_ms: i64, offset_min: i32) -> i64 {
    (utc_ms + offset_min as i64 * 60_000).div_euclid(DAY_MS)
}

/// A version as the cards may show it: up to a `+`, only letters, digits, dots and dashes, at
/// most [`VERSION_CHARS`] (a pre-release such as `0.4.0-pre.12` whole); None when nothing is
/// left.
pub fn plain(v: &str) -> Option<String> {
    let s: String = v
        .split('+')
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
        .take(VERSION_CHARS)
        .collect();
    (!s.is_empty()).then_some(s)
}

/// The most characters of a version on the update's cards.
pub const VERSION_CHARS: usize = 16;

/// What the cards name an image by: its manifest's version ([`plain`]), or its SHA-256's first
/// seven hex digits when it has none.
pub fn version_of(m: &Manifest) -> String {
    plain(m.version).unwrap_or_else(|| short(&m.sha256))
}

/// The first seven hex digits of a SHA-256 ("firmware 5c25cc2", ADR 0015, 5.5).
pub fn short(sha: &[u8; 32]) -> String {
    let mut s = String::with_capacity(8);
    for b in &sha[..4] {
        s.push(char::from_digit((b >> 4) as u32, 16).unwrap_or('0'));
        s.push(char::from_digit((b & 15) as u32, 16).unwrap_or('0'));
    }
    s.truncate(7);
    s
}

/// From what to what an update goes, as its cards say it (`0.2.0` → `0.3.0`): the release that
/// runs (None: a cable image) and the offered manifest's. Where they would read the same, or a
/// side has no release, the short hashes say it.
pub fn versions(release: Option<&str>, running: &[u8; 32], to: &Manifest) -> (String, String) {
    let from = release.and_then(plain);
    let next = plain(to.version);
    match (from, next) {
        (Some(a), Some(b)) if a == b => (short(running), short(&to.sha256)),
        (a, b) => (
            a.unwrap_or_else(|| short(running)),
            b.unwrap_or_else(|| short(&to.sha256)),
        ),
    }
}

impl Question {
    /// The hub's `update`, with what [`crate::update::assess`] made of it. Only an offer the
    /// policy asks about ([`Decision::Ask`]) is the question's; another offer while one is held
    /// replaces it (the hub never keeps two). `now`: uptime ms; `day`: the local day
    /// ([`local_day`]) when the device knows its clock and zone.
    pub fn offered(
        &mut self,
        offer: &Offer,
        assessed: &Result<(Accepted, Decision), Reason>,
        now: Ms,
        day: Option<i64>,
    ) -> Offered {
        if let Some(h) = self.held.as_mut() {
            if h.offer.id == offer.id && h.offer.manifest == offer.manifest {
                h.here = true;
                h.back_at = None;
                return Offered::Again;
            }
        }
        let Ok((a, Decision::Ask)) = assessed else {
            // Not a question: whatever was held is replaced by what the hub offers now.
            self.held = None;
            return Offered::NotMine;
        };
        self.held = None;
        let version = Manifest::parse(&a.manifest)
            .map(|m| version_of(&m))
            .unwrap_or_else(|_| short(&a.sha256));
        let held = |stage| Held {
            offer: offer.clone(),
            sha256: a.sha256,
            version,
            stage,
            here: true,
            told: stage == Stage::Approved,
            plug_at: None,
            power_told: false,
            back_at: None,
        };
        // The same id and the same image: the Yes holds. Another image under the same id is
        // another update, and asks.
        if self.yes == Some((offer.id, a.sha256)) {
            self.held = Some(held(Stage::Approved));
            return Offered::Approved;
        }
        self.yes = None;
        if self.later_holds(&a.sha256, now, day) {
            return Offered::Answer(Out::Refused {
                id: offer.id,
                reason: Reason::Approval,
            });
        }
        self.held = Some(held(Stage::Waiting));
        Offered::Asking
    }

    /// Whether "Later" said about `sha256` still holds: the same local day, or (without the
    /// clock) less than [`LATER_MS`] since.
    fn later_holds(&self, sha256: &[u8; 32], now: Ms, day: Option<i64>) -> bool {
        self.later.is_some_and(|l| {
            l.sha256 == *sha256
                && match (l.day, day) {
                    (Some(a), Some(b)) => b <= a,
                    _ => now - l.at < LATER_MS,
                }
        })
    }

    /// The question held, if any (its stage).
    pub fn stage(&self) -> Option<Stage> {
        self.held.as_ref().map(|h| h.stage)
    }

    /// The offer's id while one is held.
    pub fn id(&self) -> Option<u32> {
        self.held.as_ref().map(|h| h.offer.id)
    }

    /// The version the card names.
    pub fn version(&self) -> Option<&str> {
        self.held.as_ref().map(|h| h.version.as_str())
    }

    /// Whether the question may open now: one waits, its hub is there, the caller says the
    /// shrimp is `calm`, and nothing was pressed or touched since `quiet_since` (the last
    /// input) for [`QUIET_MS`], nor did it step back for as long.
    pub fn may_open(&self, now: Ms, calm: bool, quiet_since: Ms) -> bool {
        let since = quiet_since.max(self.stepped_back.unwrap_or(Ms::MIN));
        self.held
            .as_ref()
            .is_some_and(|h| h.here && h.stage == Stage::Waiting)
            && calm
            && now - since >= QUIET_MS
    }

    /// It opens: on screen from now. True on its first showing (the caller wakes the screen,
    /// as an ask does); after that it shows on the panel's own timers.
    pub fn open(&mut self) -> bool {
        let Some(h) = self.held.as_mut() else {
            return false;
        };
        if h.stage != Stage::Waiting {
            return false;
        }
        h.stage = Stage::Shown { seen: None };
        !core::mem::replace(&mut h.told, true)
    }

    /// The card is on a lit screen from `at` (after the fade up of a dark one): the guard counts
    /// from here. Only the first call counts until it opens again.
    pub fn seen(&mut self, at: Ms) {
        if let Some(Held {
            stage: Stage::Shown { seen: s @ None },
            ..
        }) = self.held.as_mut()
        {
            *s = Some(at);
        }
    }

    /// The panel went dark under it: seen again once it is back on a lit panel (a press that
    /// woke it never answers).
    pub fn unseen(&mut self) {
        if let Some(Held {
            stage: Stage::Shown { seen },
            ..
        }) = self.held.as_mut()
        {
            *seen = None;
        }
    }

    /// Not shown yet: its first showing may wake a dark screen; later ones wait for a lit one.
    pub fn fresh(&self) -> bool {
        self.held.as_ref().is_some_and(|h| !h.told)
    }

    /// Whether it is on screen (to be answered).
    pub fn shown(&self) -> bool {
        matches!(self.stage(), Some(Stage::Shown { .. }))
    }

    /// Whether a press or a touch that began at `began` may answer it: one that began
    /// [`GUARD_MS`] after it was seen.
    pub fn accepts(&self, began: Ms) -> bool {
        matches!(self.stage(), Some(Stage::Shown { seen: Some(s) }) if began >= s + GUARD_MS)
    }

    /// Something else takes the screen (or it went dark under a press): it closes unanswered,
    /// never a No, and shows again once the shrimp is calm and quiet. `now`: when.
    pub fn close(&mut self, now: Ms) {
        if let Some(h) = self.held.as_mut() {
            if matches!(h.stage, Stage::Shown { .. }) {
                h.stage = Stage::Waiting;
                self.stepped_back = Some(now);
            }
        }
    }

    /// The person answers with a hold (`tap` false) or a tap that began at `began`. Nothing
    /// unless it is on screen and [`Question::accepts`] the press; a tap says Update only with
    /// [`YES_BY_TAP`]. `day`: as for [`Question::offered`].
    pub fn answer(
        &mut self,
        choice: Choice,
        began: Ms,
        tap: bool,
        now: Ms,
        day: Option<i64>,
    ) -> Option<Answered> {
        if !self.accepts(began) || (tap && choice == Choice::Update && !YES_BY_TAP) {
            return None;
        }
        let h = self.held.as_mut()?;
        h.stage = Stage::Chosen { choice, at: now };
        Some(match choice {
            Choice::Later => {
                self.later = Some(Later {
                    sha256: h.sha256,
                    at: now,
                    day,
                });
                Answered::Later(Out::Refused {
                    id: h.offer.id,
                    reason: Reason::Approval,
                })
            }
            Choice::Update => Answered::Update,
        })
    }

    /// The chosen pill, while it wears its check.
    pub fn chosen(&self, now: Ms) -> Option<Choice> {
        match self.stage() {
            Some(Stage::Chosen { choice, at }) if now < at + GOT_IT_MS => Some(choice),
            _ => None,
        }
    }

    /// Every loop: after its check, Later's card goes and Update's waits to start. True when
    /// something changed (redraw).
    ///
    /// A question the hub did not offer again within [`AGAIN_MS`] of the link being back goes
    /// too (true; [`Question::stage`] is None then).
    pub fn tick(&mut self, now: Ms) -> bool {
        let Some(h) = self.held.as_mut() else {
            return false;
        };
        if h.back_at.is_some_and(|t| now - t >= AGAIN_MS) {
            self.held = None;
            return true;
        }
        match h.stage {
            Stage::Chosen { choice, at } if now >= at + GOT_IT_MS => {
                match choice {
                    Choice::Later => self.held = None,
                    Choice::Update => h.stage = Stage::Approved,
                }
                true
            }
            _ => false,
        }
    }

    /// Update was chosen and its hub is there: the offer to start, as the owner's Yes makes it
    /// (`origin` `approved`: the policy installs it). The caller checks the power rule and idle
    /// first ([`Question::waits_for_power`]), reserves the transfer's memory, and starts it
    /// (`crate::update::Receiver::start`); then [`Question::started`].
    pub fn due(&self) -> Option<Offer> {
        let h = self.held.as_ref()?;
        (h.here && h.stage == Stage::Approved).then(|| Offer {
            origin: Origin::Approved,
            ..h.offer.clone()
        })
    }

    /// Update was chosen and the power rule does not hold: "Plug me in" shows now for
    /// [`PLUG_MS`] (once after the Yes; [`Question::woke`] again at every wake). Until the hub
    /// heard it ([`Question::power_told`]), it returns a `pull` of no chunks (`credit` 0) to
    /// send, the Yes waiting for the cable: at every call, so a send the link did not allow
    /// goes out at the next chance.
    pub fn waits_for_power(&mut self, now: Ms) -> Out {
        let Some(h) = self.held.as_mut().filter(|h| h.stage == Stage::Approved) else {
            return Out::None;
        };
        h.plug_at.get_or_insert(now);
        if h.power_told || !h.here {
            return Out::None;
        }
        Out::Pull {
            id: h.offer.id,
            offset: 0,
            credit: 0,
        }
    }

    /// The `pull` of no chunks went out: the hub heard the Yes waits for the cable (once).
    pub fn power_told(&mut self) {
        if let Some(h) = self.held.as_mut() {
            h.power_told = true;
        }
    }

    /// A press or a tap on "Plug me in": the card goes (the Yes stays given; it shows again at
    /// the next wake). True if it showed.
    pub fn dismiss_plug(&mut self, now: Ms) -> bool {
        if !self.plug(now) {
            return false;
        }
        if let Some(h) = self.held.as_mut() {
            h.plug_at = Some(now - PLUG_MS);
        }
        true
    }

    /// The screen woke: "Plug me in" shows again while the update waits for the cable.
    pub fn woke(&mut self, now: Ms) {
        if let Some(h) = self.held.as_mut() {
            if h.stage == Stage::Approved && h.plug_at.is_some() {
                h.plug_at = Some(now);
            }
        }
    }

    /// "Plug me in" shows now.
    pub fn plug(&self, now: Ms) -> bool {
        self.held.as_ref().is_some_and(|h| {
            h.here
                && h.stage == Stage::Approved
                && h.plug_at.is_some_and(|t| now >= t && now < t + PLUG_MS)
        })
    }

    /// The transfer started (or the start was answered with a refusal): the question is done.
    /// Its Yes is kept: the same offer again goes on as approved ([`Offered::Approved`]).
    pub fn started(&mut self) {
        if let Some(h) = self.held.take() {
            if h.stage == Stage::Approved {
                self.yes = Some((h.offer.id, h.sha256));
            }
        }
    }

    /// The link to the hub dropped: the question waits, hidden, for the same offer again.
    pub fn link_lost(&mut self, now: Ms) {
        self.close(now);
        if let Some(h) = self.held.as_mut() {
            h.here = false;
            h.back_at = None;
        }
    }

    /// A `welcome` at `now`, `encrypted` (over `NK`) from the `pinned` hub: the link to its own
    /// hub is back ([`Question::link_back`]). From any other hub (a guest, a hub on the clear
    /// link) it is not: the own hub's question keeps waiting for its own hub.
    pub fn welcomed(&mut self, now: Ms, encrypted: bool, pinned: bool) {
        if encrypted && pinned {
            self.link_back(now);
        }
    }

    /// The link to the hub is back (`welcome`) at `now`: a hidden question waits [`AGAIN_MS`]
    /// for its offer again, then goes ([`Question::tick`]).
    pub fn link_back(&mut self, now: Ms) {
        if let Some(h) = self.held.as_mut().filter(|h| !h.here) {
            h.back_at.get_or_insert(now);
        }
    }

    /// The hub withdrew the offer (`update-cancel`): the question goes, unanswered, and a Yes
    /// kept for it with it.
    pub fn cancel(&mut self, id: u32) -> bool {
        if self.yes.is_some_and(|(y, _)| y == id) {
            self.yes = None;
        }
        if self.id() == Some(id) {
            self.held = None;
            return true;
        }
        false
    }

    /// The card wants the screen now: on screen, wearing its check, or "Plug me in".
    pub fn on_screen(&self, now: Ms) -> bool {
        self.shown() || self.chosen(now).is_some() || self.plug(now)
    }
}

#[cfg(test)]
mod tests;
