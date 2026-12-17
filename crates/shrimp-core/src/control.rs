//! The control centre (#69, the design's `control-centre.md`): six tiles the device draws
//! itself, with no hub and while not paired. A ring marks one tile and the line under the grid
//! names it; left and right move the ring (round the ends), middle presses the ringed tile.
//!
//! | Tile       | On the tile                         | The line                    | Middle                      |
//! | ---------- | ----------------------------------- | --------------------------- | --------------------------- |
//! | Sleep      | moon                                | Sleep · screen off          | screen off, tiles closed    |
//! | Battery    | battery, its level or bolt, percent | Battery · 83% / charging    | the detail                  |
//! | Brightness | sun, four pips                      | Brightness · 75%            | one step on, round          |
//! | Clear      | a cross, the widgets on screen      | Clear · 5 of 6              | clears, the tiles close     |
//! | Hub        | Wi-Fi bars, a cross without the hub | Hub · connected / No hub …  | "This shrimp" (Back, Forget) |
//! | Power off  | power                               | Power off · asks first      | the confirm                 |
//!
//! **Clear** (design round 9, point 3; #255) took the place of Speed (still `tune speed` over
//! USB, the phone's later): it asks the hub to put everything away ([`Effect::Clear`], the event
//! `clear`): what is finished is dismissed, what is alive hidden, an open question spared. Its
//! counts are the scene's ([`Status::shown`], [`Status::clearable`]); with nothing to clear (or a
//! hub that does not say, or none) the tile is muted and a press does nothing. No "are you sure":
//! nothing it does ends a job.
//!
//! "This shrimp" (design round 7, #147) names the device (the name the hub gave it), its hub, key
//! and version, with two buttons answered like an ask's: Back and **Forget** (on a shrimp that
//! is not paired: **Pair**). Forget asks first, the OS's own question "Forget <hub>?" on orange,
//! and then forgets the pinned hub (the serial `forget-hub`'s work); the hub's side stays as it
//! is (`device remove` there).
//!
//! **"Trust firmware from <hub>?"** (ADR 0015, section 2; epic #174's task 4) is the OS's own
//! question too, on orange like "Forget <hub>?", No and Yes. It is not reached through the tiles:
//! the firmware opens it ([`Control::ask_trust`]) when its hub offers its firmware key
//! (`crate::update::trust`), and only the person on the device answers it: the right button's
//! whole hold says Yes ([`QUESTION_YES_BY_TAP`]: a tap never does); the left button's hold, a tap on
//! No, or leaving it on purpose ([`Control::leave`]: the middle hold, a flick up) says No. It
//! does not close by itself. Closed any other way (the screen going off, the firmware putting
//! something else up) it is not answered: it shows again, and its guard counts again from when
//! it is seen ([`Control::question_seen`]).
//!
//! **"Older hub"** (ADR 0015, section 5; design round 10's H1, `R10Hub`;
//! [`crate::update::lifeline`]) is the OS's own full screen too, opened by the firmware
//! ([`Control::ask_older`]) while its hub keeps it on the lifeline: a card that stands ("Older hub ·
//! Update your hub · hub 0.2.0 · shrimp 0.3.0", `crate::splash::Card::Older`), never dismissed by
//! a press; a middle hold opens the tiles over it. When the hub has firmware to go back to, the
//! card has one pill, "Go back", under the right button: a short right press or a tap on it opens
//! the question in place, "Downgrade to 0.2.0?", Cancel and Go back. That question matters as the
//! trust question does ([`Page::matters`]): the same guard, counted from when the question itself
//! is seen, Yes only by the whole hold of right (never a tap), a second button cancels a hold.
//! Cancel (the left hold, a tap on Cancel, a short middle, leaving it) and [`GO_BACK_MS`] without
//! a press bring the card back ([`Control::lapse`]); closed any other way it is not answered and
//! the firmware shows the card again ([`Control::ask_older`]), never the question. The shrimp
//! itself never asks: only the person's press on the card's pill opens the question.
//! A shrimp older than its hub gets "Older shrimp · Your hub updates it", and no pill.
//!
//! It opens with the ring on Sleep and closes on the middle hold, after [`CLOSE_AFTER_MS`]
//! without a press and with Sleep. Besides the tiles it draws the OS's full screens of the hold
//! ("Keep holding to power off", "Off"), the hold mark under a held button and the fill of an
//! option while left or right is held on an ask ([`push_mark`], [`push_option_fill`]).
//!
//! Everything is opaque fills, strokes, glyphs and text at sizes the type scale bakes already.

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::buttons::Button;
use crate::display::{
    open_pane, pane_layout, pseudo_angle, rest_content, turn_sin_cos, Cmd, DisplayList,
    LayoutCache, PxRect, SCALE,
};
use crate::font::{Measure, TextStyle};
use crate::frame::{frame_of, Frame};
use crate::layout::{Draw, Key, Part, TextLine, BYLINE};
use crate::num::to_fx;
use crate::protocol::{HubMessage, Scene};
use crate::time::Ms;
use crate::tokens::{Color, ColorRole, GlyphId, Surface};
use crate::widget::Widget;

/// The tiles close after this long without a press.
pub const CLOSE_AFTER_MS: Ms = 20_000;
/// Brightness steps (percent) and the panel level of each.
pub const BRIGHT_PERCENT: [u8; 4] = [25, 50, 75, 100];
pub const BRIGHT_LEVEL: [u8; 4] = [64, 128, 191, 255];
/// The id of the OS's own question "Power off?".
pub const CONFIRM: &str = "~power-off";
/// The id of the OS's own question "Forget <hub>?".
pub const FORGET: &str = "~forget";
/// The id of the OS's own question "Trust firmware from <hub>?" (`crate::update::trust`).
pub const TRUST: &str = "~trust-firmware";
/// The id of the OS's own screen "Your hub is older …" (`crate::update::lifeline`).
pub const OLDER: &str = "~older";
/// The id of the OS's own question "Downgrade to <version>?".
pub const GO_BACK: &str = "~go-back";
/// "Downgrade to <version>?" goes back to the "Older hub" card after this long without a press
/// (design round 10, `R10Build`).
pub const GO_BACK_MS: Ms = 20_000;
/// A question that matters ([`Page::matters`]: the trust question, "Downgrade to <version>?")
/// takes an answer only from a press or a touch that began this long after it was
/// first seen on a lit screen ([`Control::question_seen`], [`Control::accepts`]): one that began
/// before (on another page, as it opened under the finger, the tap that dismissed the screen
/// before it, or the press that woke the screen) never answers it, neither Yes nor No.
pub const QUESTION_GUARD_MS: Ms = 500;

/// The driver's decision on #194 and #197 (reversible: the user decides in the design round,
/// ADR 0015's open points): on a question that matters ([`Page::matters`]) a tap may say No but
/// never Yes. Yes needs the whole hold of the right button ([`crate::press::SIDE_MS`]); the touch
/// rules have no hold of their own to offer instead. A single tap is the gesture of every agent
/// approval, and these questions hand over the firmware (a key to trust, a downgrade). This one
/// constant is the place to change it.
pub const QUESTION_YES_BY_TAP: bool = false;

const W: Color = Color(0xF4EFE8);
const K: Color = Color(0x000000);
const TILE: Color = Color(0x2A2826);
const DIM: Color = Color(0x8A8580);
const PIP_OFF: Color = Color(0x6E6964);
const QUIET: Color = Color(0x5A5652);
const ORANGE: Color = Color(0xFF6A3D);

/// Where the three buttons sit along the top edge (units): left, middle, right.
pub const BUTTON_X: [f32; 3] = [60.0, 120.0, 180.0];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tile {
    Sleep,
    Battery,
    Bright,
    Clear,
    Hub,
    Power,
}

pub const TILES: [Tile; 6] = [
    Tile::Sleep,
    Tile::Battery,
    Tile::Bright,
    Tile::Clear,
    Tile::Hub,
    Tile::Power,
];

/// What the control centre shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Tiles,
    /// The battery's detail.
    Battery,
    /// "This shrimp", behind the hub tile.
    Shrimp,
    /// "Power off?", the OS's own question.
    Confirm,
    /// "Forget <hub>?", the OS's own question behind "This shrimp".
    Forget,
    /// "Trust firmware from <hub>?" (`changed`: "Trust the new firmware key from <hub>?"), the
    /// OS's own question when the pinned hub offers its firmware key (`crate::update::trust`).
    /// `key`: the key's id, shown as its fingerprint so the owner can compare it with the CLI's.
    Trust {
        changed: bool,
        key: crate::update::KeyId,
    },
    /// "Your hub is older (x) than this shrimp (y)" (or the other way round), the OS's own
    /// full screen while the hub keeps the shrimp on the lifeline ([`Control::older`] says it).
    Older,
    /// "Downgrade to <version>?", the OS's own question after [`Page::Older`] when the
    /// hub has firmware to go back to.
    GoBack,
}

impl Page {
    /// A question that matters: its Yes changes the firmware (the trust question hands the hub
    /// a key; "Downgrade to <version>?" asks for a downgrade). Only these take the
    /// guard ([`QUESTION_GUARD_MS`]), never a Yes by a tap ([`QUESTION_YES_BY_TAP`]), no short
    /// press, and a second button cancels a hold ([`Control::button_down`]). The firmware opens
    /// them, and "Your hub is older" before the second, only while no button is down and no
    /// finger is on the glass. "Power off?" and "Forget <hub>?" need none of it: they open only
    /// from the person's own press or tap, which is over by then.
    pub fn matters(self) -> bool {
        matches!(self, Page::Trust { .. } | Page::GoBack)
    }

    /// An OS question with two answers (a Choice answered like every ask: hold left, hold
    /// right): the confirm, Forget, Trust, and "Downgrade to <version>?".
    pub fn asks(self) -> bool {
        matches!(
            self,
            Page::Confirm | Page::Forget | Page::Trust { .. } | Page::GoBack
        )
    }
}

/// How the hub link stands, for the hub tile and "This shrimp".
#[derive(Clone, Debug, PartialEq)]
pub enum Link {
    /// Signed in, the hub's scene on screen.
    Hub,
    /// No Wi-Fi.
    NoWifi,
    /// Wi-Fi, no hub.
    Looking,
    /// The hub does not know the key.
    NotPaired,
    /// Another refusal (sign-in failed, other hub, an error): its words.
    Refused(String),
}

/// What the tiles show: the device's state, read by the firmware.
#[derive(Clone, Debug, PartialEq)]
pub struct Status {
    /// The battery's percent (None: unknown) and whether it charges.
    pub percent: Option<u8>,
    pub charging: bool,
    /// Step 1…4.
    pub bright: u8,
    /// The widgets on screen and what Clear takes of them, from the hub's last scene
    /// ([`Status::of_scene`]); both 0 without one.
    pub shown: u32,
    pub clearable: u32,
    pub link: Link,
    /// The Wi-Fi signal, 0…4 bars.
    pub bars: u8,
    /// The key's fingerprint.
    pub key: String,
    /// The firmware that runs, as `hello` says it ([`crate::update::device::firmware_text`]'s
    /// form): `0.3.0+5c25cc2`, the release and the short hash; a cable image only its hash. "This
    /// shrimp" shows it as two rows, OpenShrimp `0.3.0` and Firmware `5c25cc2`
    /// ([`release_and_hash`]; the hub's `device list` says "OpenShrimp 0.3.0 · firmware 5c25cc2").
    pub version: String,
    /// The local time, `HH:MM` (None while the device does not know its zone: an older hub).
    pub time: Option<String>,
    /// The device's name as its hub knows it (`welcome`; None from an older hub or before one).
    pub name: Option<String>,
    /// The hub this device is paired with (its name), None while not paired.
    pub hub: Option<String>,
}

impl Status {
    /// The tile Clear's counts from the hub's scene (None: no hub, or none yet): the widgets on
    /// screen ([`Scene::on_screen`]) and what Clear takes (`clearable`, 0 from an older hub).
    pub fn of_scene(scene: Option<&Scene>) -> (u32, u32) {
        scene.map_or((0, 0), |s| {
            let shown = s.on_screen();
            (shown, s.clearable.unwrap_or(0).min(shown))
        })
    }

    /// Something to clear: the tile is lit and a press sends `clear`.
    pub fn can_clear(&self) -> bool {
        self.clearable > 0
    }
}

/// What pressing the ringed tile asks the firmware to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    None,
    /// Screen off at once; the tiles close.
    Sleep,
    /// Set the brightness step (1…4); saved.
    Bright(u8),
    /// Clear (#255): send the hub `clear`; the tiles close.
    Clear,
    /// "Power off?" answered "Turn off".
    PowerOff,
    /// "Forget <hub>?" answered "Forget": forget the pinned hub (#147).
    Forget,
    /// "Pair" on a shrimp that is not paired: look for a pairing window again.
    Pair,
    /// "Trust firmware from <hub>?" answered: Yes (true) or No. Only a press or a tap on the
    /// device gives it (`crate::update::trust::Trust::answer`).
    Trust(bool),
    /// "Downgrade to <version>?" answered: Yes (the right button's whole hold) asks
    /// the hub for its firmware (`update-request`, [`crate::update::lifeline::request_json`]);
    /// Cancel (the left hold, a tap on Cancel, a short middle, leaving it on purpose) changes
    /// nothing and the "Older hub" card stands again. Closed any other way it is not answered:
    /// the firmware shows the card again ([`Control::ask_older`]), never the question.
    GoBack(bool),
    /// Left the control centre.
    Close,
}

/// The control centre's state.
#[derive(Clone, Debug, PartialEq)]
pub struct Control {
    pub open: bool,
    pub page: Page,
    /// The ringed tile (index in [`TILES`]).
    pub ring: usize,
    /// The last press (or the opening).
    pub since: Ms,
    /// A widget that asked while the tiles were open: its peek shows over the tiles.
    pub peek: Option<String>,
    /// What "Your hub is older" says ([`Page::Older`]).
    pub older: Option<crate::update::lifeline::Older>,
    /// When the trust question was first seen: drawn on a lit screen, and the screen's fade up
    /// over ([`Control::question_seen`]); `None` while it is not yet (or no longer) on screen.
    pub seen: Option<Ms>,
}

impl Default for Control {
    fn default() -> Self {
        Control {
            open: false,
            page: Page::Tiles,
            ring: 0,
            since: 0,
            peek: None,
            older: None,
            seen: None,
        }
    }
}

/// The brightness step (1…4) nearest a panel level.
pub fn bright_step(level: u8) -> u8 {
    nearest(&BRIGHT_LEVEL.map(|l| l as f32), level as f32)
}

fn nearest(steps: &[f32], v: f32) -> u8 {
    let mut best = 0;
    for (i, s) in steps.iter().enumerate() {
        if (s - v).abs() < (steps[best] - v).abs() {
            best = i;
        }
    }
    best as u8 + 1
}

impl Control {
    /// Opens on the tiles, the ring on Sleep.
    pub fn open(&mut self, now: Ms) {
        *self = Control {
            open: true,
            since: now,
            ..Control::default()
        };
    }

    pub fn close(&mut self) {
        self.open = false;
        self.page = Page::Tiles;
    }

    /// Closed by itself: 20 s without a press. The trust question never closes by itself: it
    /// waits for its answer.
    pub fn expired(&self, now: Ms) -> bool {
        self.open && !self.trusting() && !self.older_open() && now - self.since >= CLOSE_AFTER_MS
    }

    /// Opens the "Older hub" card over whatever shows. It stands while the hub keeps the shrimp
    /// on the lifeline (only the tiles, opened over it by a middle hold, or a screen above it in
    /// the order close it for a while). The caller opens it only while no button is down and no
    /// finger is on the glass, and not while the tiles are open.
    pub fn ask_older(&mut self, o: crate::update::lifeline::Older, now: Ms) {
        *self = Control {
            open: true,
            page: Page::Older,
            since: now,
            older: Some(o),
            ..Control::default()
        };
    }

    /// Tests: straight to "Downgrade to <version>?" (the firmware never opens it by itself, it
    /// shows the card and only the person's press on its pill opens the question); its guard
    /// counts from when it is seen. Nothing when there is no way back.
    #[cfg(test)]
    pub(crate) fn ask_go_back(&mut self, o: crate::update::lifeline::Older, now: Ms) {
        if o.back.is_none() {
            return;
        }
        *self = Control {
            open: true,
            page: Page::GoBack,
            since: now,
            older: Some(o),
            ..Control::default()
        };
    }

    /// "Your hub is older", or the question that follows it, is on screen.
    pub fn older_open(&self) -> bool {
        self.open && matches!(self.page, Page::Older | Page::GoBack)
    }

    /// The pill "Go back" on the "Older hub" card: the question in place when there is a way back
    /// (not yet seen: its guard counts from when it is); nothing without one.
    fn open_question(&mut self, now: Ms) -> Effect {
        if self.page == Page::Older && self.older.as_ref().is_some_and(|o| o.back.is_some()) {
            self.page = Page::GoBack;
            self.seen = None;
            self.since = now;
        }
        Effect::None
    }

    /// Cancel on "Downgrade to <version>?": the card stands again.
    fn back_to_card(&mut self) -> Effect {
        self.page = Page::Older;
        self.seen = None;
        Effect::GoBack(false)
    }

    /// "Downgrade to <version>?" unanswered for [`GO_BACK_MS`] since it opened or the last
    /// press: the card again (never an answer). True when it went. The caller calls it only
    /// while no button is down.
    pub fn lapse(&mut self, now: Ms) -> bool {
        if self.open && self.page == Page::GoBack && now - self.since >= GO_BACK_MS {
            self.page = Page::Older;
            self.seen = None;
            true
        } else {
            false
        }
    }

    /// The OS's question the page shows, if it is one ([`question_widget`], and
    /// [`go_back_widget`] for "Downgrade to <version>?"; the "Older hub" card is a card,
    /// `crate::splash::Card::Older`).
    pub fn question(&self, hub: Option<&str>) -> Option<Widget> {
        match self.page {
            Page::Older => None,
            Page::GoBack => self.older.as_ref().and_then(go_back_widget),
            page => question_widget(page, hub),
        }
    }

    /// Opens "Trust firmware from <hub>?" over whatever shows (the tiles included), again after
    /// it was closed unanswered. The caller opens it only while no button is down and no finger
    /// is on the glass; nothing answers it until it is seen ([`Control::question_seen`]), and then
    /// only a press or a touch that began [`QUESTION_GUARD_MS`] after that ([`Control::accepts`]).
    pub fn ask_trust(&mut self, changed: bool, key: crate::update::KeyId, now: Ms) {
        *self = Control {
            open: true,
            page: Page::Trust { changed, key },
            since: now,
            ..Control::default()
        };
    }

    /// A question that matters ([`Page::matters`]) is on screen.
    pub fn guarded(&self) -> bool {
        self.open && self.page.matters()
    }

    /// The question that matters on screen is on a lit screen from `at` on: the firmware calls
    /// this when the frame that shows it is on the panel, with `at` past the fade up of a screen
    /// that was dark. Only the first call counts until the question is opened (or, after "Your
    /// hub is older", reached) again.
    pub fn question_seen(&mut self, at: Ms) {
        if self.guarded() && self.seen.is_none() {
            self.seen = Some(at);
        }
    }

    /// Whether a press or a touch that began at `began` may act on what shows. Always, except
    /// on a question that matters ([`Page::matters`]): there only one that began
    /// [`QUESTION_GUARD_MS`] after it was seen, so a hold or a tap meant for another page (or
    /// under way as it opened, or the press that woke the screen) neither says Yes nor No.
    pub fn accepts(&self, began: Ms) -> bool {
        !self.guarded() || self.seen.is_some_and(|s| began >= s + QUESTION_GUARD_MS)
    }

    /// The person leaves the control centre on purpose (the middle hold, a flick up), with a
    /// press or a touch that began at `began`. On the trust question that is its No (when it
    /// [`Control::accepts`] the press; otherwise nothing, it stays); anywhere else
    /// [`Effect::Close`], which the caller carries out. Closing by itself ([`Control::close`]:
    /// the screen going off, something else put up) is never an answer.
    pub fn leave(&mut self, began: Ms, now: Ms) -> Effect {
        if !self.accepts(began) {
            return Effect::None;
        }
        self.since = now;
        match self.page {
            _ if !self.open => Effect::Close,
            Page::Trust { .. } => {
                self.close();
                Effect::Trust(false)
            }
            // Leaving the question on purpose is Cancel: the card again.
            Page::GoBack => self.back_to_card(),
            // A middle hold on the "Older hub" card opens the tiles over it (the card shows
            // again once they close).
            Page::Older => {
                self.page = Page::Tiles;
                self.older = None;
                Effect::None
            }
            _ => Effect::Close,
        }
    }

    /// A tap on an option of the page shown (option values as [`Control::answer_from`]): the
    /// same answer as its hold, except Yes on a question that matters, which a tap never gives
    /// ([`QUESTION_YES_BY_TAP`]).
    pub fn tap(&mut self, option: u8, began: Ms, now: Ms, st: &Status) -> Effect {
        if self.guarded() && option == 1 && !QUESTION_YES_BY_TAP {
            return Effect::None;
        }
        self.answer_from(option, began, now, st)
    }

    /// A button went down at `at` (`acts`, `woke` as [`Presses::down`]); false if it is ignored
    /// (another button is down). On a question that matters a second button going down cancels the
    /// hold under way ([`Presses::void`]), so pressing a second button never completes, or
    /// moves the start of, a hold that the question's guard refused. Everywhere else
    /// [`Presses::down`] itself cancels a hold that has not acted yet when a second button goes
    /// down (design round 8's review); `void` on the trust question also hides its fill.
    ///
    /// [`Presses::down`]: crate::press::Presses::down
    /// [`Presses::void`]: crate::press::Presses::void
    pub fn button_down(
        &self,
        p: &mut crate::press::Presses,
        b: Button,
        at: Ms,
        hold: impl Into<crate::press::Hold>,
        woke: bool,
    ) -> bool {
        if p.down(b, at, hold, woke) {
            return true;
        }
        if self.guarded() {
            p.void();
        }
        false
    }

    /// The trust question is on screen.
    pub fn trusting(&self) -> bool {
        self.open && matches!(self.page, Page::Trust { .. })
    }

    /// The layer this control centre's question holds in the order of who holds the screen
    /// ([`crate::screen::Layer`]), if it shows one: the trust question, or "Your hub is older"
    /// and the question after it. Safe mode's card and an update's are the firmware's own.
    pub fn layer(&self) -> Option<crate::screen::Layer> {
        use crate::screen::Layer;
        if self.trusting() {
            Some(Layer::Trust)
        } else if self.older_open() {
            Some(Layer::Older)
        } else {
            None
        }
    }

    /// `first` takes the screen ([`crate::screen::first`] of all that want it): a question of
    /// this control centre that it outranks closes unanswered ([`Control::close`]: never a No),
    /// and shows again when its turn comes, its guard counting from when it is seen again. True
    /// when one closed.
    pub fn give_way(&mut self, first: Option<crate::screen::Layer>) -> bool {
        match self.layer() {
            Some(mine) if first != Some(mine) => {
                self.close();
                true
            }
            _ => false,
        }
    }

    /// The ringed tile.
    pub fn tile(&self) -> Tile {
        TILES[self.ring]
    }

    /// A short press while open. The confirm's options are answered by a hold, as every ask
    /// ([`Control::answer`]); a short middle there is Cancel, left and right do nothing.
    pub fn press(&mut self, b: Button, now: Ms, st: &Status) -> Effect {
        self.since = now;
        match self.page {
            Page::Tiles => match b {
                Button::Top => {
                    self.ring = (self.ring + TILES.len() - 1) % TILES.len();
                    Effect::None
                }
                Button::Bottom => {
                    self.ring = (self.ring + 1) % TILES.len();
                    Effect::None
                }
                Button::Middle => match self.tile() {
                    Tile::Sleep => {
                        self.close();
                        Effect::Sleep
                    }
                    Tile::Battery => {
                        self.page = Page::Battery;
                        Effect::None
                    }
                    Tile::Bright => Effect::Bright(st.bright % 4 + 1),
                    // Muted with nothing to clear: a press does nothing.
                    Tile::Clear if st.can_clear() => {
                        self.close();
                        Effect::Clear
                    }
                    Tile::Clear => Effect::None,
                    Tile::Hub => {
                        self.page = Page::Shrimp;
                        Effect::None
                    }
                    Tile::Power => {
                        self.page = Page::Confirm;
                        Effect::None
                    }
                },
            },
            Page::Battery | Page::Shrimp | Page::Confirm => {
                if b == Button::Middle {
                    self.page = Page::Tiles;
                }
                Effect::None
            }
            // A short middle on "Forget <hub>?" is Cancel: back to "This shrimp".
            Page::Forget => {
                if b == Button::Middle {
                    self.page = Page::Shrimp;
                }
                Effect::None
            }
            // The trust question is answered by a hold (or a tap on No) only: a short press
            // does nothing, so a press meant for something else never says Yes or No.
            Page::Trust { .. } => Effect::None,
            // "Older hub": a short right opens the question (only with the pill); nothing else
            // does anything (the card stands).
            Page::Older if b == Button::Bottom => self.open_question(now),
            Page::Older => Effect::None,
            // "Downgrade to <version>?": a short middle is Cancel; left and right do nothing, so a
            // press meant for something else never says Go back.
            Page::GoBack if b == Button::Middle => self.back_to_card(),
            Page::GoBack => Effect::None,
        }
    }

    /// An answer by a hold that fires `now`, so began a whole hold before
    /// ([`crate::press::SIDE_MS`]); see [`Control::answer_from`].
    pub fn answer(&mut self, option: u8, now: Ms, st: &Status) -> Effect {
        self.answer_from(option, now - crate::press::SIDE_MS, now, st)
    }

    /// An answer by a hold or a tap that began at `began`: on "Power off?" option 0 Cancel, 1
    /// Turn off; on "This shrimp" 0 Back, 1 Forget (asks first) or, not paired, Pair; on "Forget
    /// <hub>?" 0 Cancel (back to "This shrimp"), 1 Forget; on the trust question 0 No, 1 Yes,
    /// only if it [`Control::accepts`] the press (otherwise nothing at all).
    pub fn answer_from(&mut self, option: u8, began: Ms, now: Ms, st: &Status) -> Effect {
        if !self.accepts(began) {
            return Effect::None;
        }
        self.since = now;
        match (self.page, option) {
            (Page::Confirm, 1) => {
                self.close();
                Effect::PowerOff
            }
            (Page::Confirm, _) | (Page::Shrimp, 0) => {
                self.page = Page::Tiles;
                Effect::None
            }
            (Page::Shrimp, _) if st.hub.is_some() => {
                self.page = Page::Forget;
                Effect::None
            }
            (Page::Shrimp, _) => {
                self.close();
                Effect::Pair
            }
            (Page::Forget, 1) => {
                self.close();
                Effect::Forget
            }
            (Page::Forget, _) => {
                self.page = Page::Shrimp;
                Effect::None
            }
            (Page::Trust { .. }, o) => {
                self.close();
                Effect::Trust(o == 1)
            }
            // The card: the right (a tap on its pill) opens the question; the left is nothing.
            (Page::Older, 1) => self.open_question(now),
            (Page::Older, _) => Effect::None,
            // Yes only when there is a way back: done here; Cancel: the card again.
            (Page::GoBack, 1) if self.older.as_ref().is_some_and(|x| x.back.is_some()) => {
                self.close();
                Effect::GoBack(true)
            }
            (Page::GoBack, _) => self.back_to_card(),
            _ => Effect::None,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The OS's own question

/// "Power off?": the OS's own ask on orange, Cancel and Turn off (the second filled), answered
/// like every ask: hold left for Cancel, hold right for Turn off. Catalog version 2: the device's
/// icon with the question badge and "ShrimpOS" in the byline, the question as the headline.
pub fn confirm_widget() -> Widget {
    let define = format!(
        r#"{{"t":"define","id":"{CONFIRM}","rev":1,"status":"needs-you","kind":"device","surface":"orange","elements":[
            {{"key":"name","type":"Label","props":{{"text":"ShrimpOS"}}}},
            {{"key":"state","type":"Headline","props":{{"text":"Power off?"}}}},
            {{"key":"pick","type":"Choice","props":{{"options":[{{"label":"Cancel","value":"cancel"}},{{"label":"Turn off","value":"off"}}]}}}}]}}"#
    );
    match HubMessage::parse(&define) {
        Ok(HubMessage::Define(w)) => w,
        _ => panic!("control: the confirm does not parse"),
    }
}

/// The confirm full screen.
pub fn confirm_frame() -> Frame {
    full_frame(CONFIRM, "orange")
}

/// A hub's name for the OS's questions: plain characters, at most 24 of them (cut after a
/// whole word when there is one, and marked "…" where it was cut), "your hub" when nothing is
/// left.
fn plain_hub(hub: &str) -> String {
    plain_name(hub, 24)
}

/// [`plain_hub`] with at most `max` characters.
fn plain_name(hub: &str, max: usize) -> String {
    let plain: alloc::vec::Vec<char> = hub
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, '-' | ' ' | '.' | '_'))
        .collect();
    let mut hub: String = plain.iter().take(max).collect();
    let cut = plain.len() > max && plain[max..].iter().any(|c| *c != ' ');
    if cut && plain[max] != ' ' {
        if let Some(i) = hub.rfind(' ') {
            hub.truncate(i);
        }
    }
    let hub = hub.trim();
    if hub.is_empty() {
        "your hub".into()
    } else if cut {
        format!("{hub}…")
    } else {
        hub.into()
    }
}

/// "Forget <hub>?": the OS's own question on orange (as "Power off?"), Cancel and Forget,
/// answered like every ask. `hub`: its name, kept to plain characters.
pub fn forget_widget(hub: &str) -> Widget {
    let hub = plain_hub(hub);
    let define = format!(
        r#"{{"t":"define","id":"{FORGET}","rev":1,"status":"needs-you","kind":"device","surface":"orange","elements":[
            {{"key":"name","type":"Label","props":{{"text":"ShrimpOS"}}}},
            {{"key":"state","type":"Headline","props":{{"text":"Forget {hub}?"}}}},
            {{"key":"pick","type":"Choice","props":{{"options":[{{"label":"Cancel","value":"cancel"}},{{"label":"Forget","value":"forget"}}]}}}}]}}"#
    );
    match HubMessage::parse(&define) {
        Ok(HubMessage::Define(w)) => w,
        _ => panic!("control: the forget question does not parse"),
    }
}

/// Words a hub's name may not bring to the trust question: a name that reads like the project
/// or its releases ("OpenShrimp", "ShrimpOS", "release", "official", …) could pass the owner's
/// own hub off as the source of released firmware, so such a name shows as "your hub". Matched
/// on the name's letters and digits, folded ([`trust_fold`]).
const TRUST_NAME_REFUSED: [&str; 8] = [
    "openshrimp",
    "shrimpos",
    "release",
    "official",
    "verified",
    "signed",
    "trusted",
    "update",
];

/// The characters a hub's name may bring to the trust question as typed: plain ASCII letters,
/// digits, the space and the dash. A name with any other character (an accent, a Cyrillic
/// look-alike, a dot) shows as "your hub" there: the question does not rest on the name (the
/// fingerprint is what to compare), so the rule stays small and dependable instead of trying
/// to tell look-alikes apart. The lab keeps the same rule; both check `trust-vectors.json`.
pub fn trust_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == ' ' || c == '-'
}

/// A name's letters and digits as the refused words are matched: lower case, and the digits
/// that pass for letters folded to them (0 o, 1 i, 3 e, 4 a, 5 s, 7 t), with l read as i (so
/// "Shr1mpOS" and "Officia1" match).
fn trust_fold(s: &str) -> String {
    s.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| match c.to_ascii_lowercase() {
            '0' => 'o',
            '1' | 'l' => 'i',
            '3' => 'e',
            '4' => 'a',
            '5' => 's',
            '7' => 't',
            c => c,
        })
        .collect()
}

/// The hub's name as the trust question shows it: at most 12 characters (the question also
/// carries the key's fingerprint, which is what to compare), and "your hub" for a name with a
/// character outside [`trust_name_char`] or one that reads like the project's own releases
/// ([`TRUST_NAME_REFUSED`], folded).
pub fn trust_hub_name(hub: &str) -> String {
    let folded = trust_fold(hub);
    if !hub.chars().all(trust_name_char)
        || TRUST_NAME_REFUSED
            .iter()
            .any(|w| folded.contains(trust_fold(w).as_str()))
    {
        "your hub".into()
    } else {
        plain_name(hub, 12)
    }
}

/// "Trust firmware from <hub>?" (ADR 0015, section 2): the OS's own question on orange, No and
/// Yes, answered by a hold (left for No, right for Yes) or a tap on No ([`QUESTION_YES_BY_TAP`]).
/// A plain screen in the design language; the design round (epic #174's task 6) restyles it.
/// `hub`: the pinned hub's name ([`trust_hub_name`]). `changed`: the hub offers another key than
/// the one kept, so the question says so ("Trust the new firmware key from <hub>?"): the old key
/// is never replaced without this Yes (ADR 0015, open point 2). `key`: the key's id, shown as
/// its short fingerprint in the question ("Trust firmware key 5bb8 534e from <hub>?"), the same
/// the CLI prints, so the owner can compare.
pub fn trust_widget(hub: &str, changed: bool, key: &crate::update::KeyId) -> Widget {
    let hub = trust_hub_name(hub);
    let fp = crate::update::trust::fingerprint(key);
    let headline = if changed {
        format!("Trust the new firmware key {fp} from {hub}?")
    } else {
        format!("Trust firmware key {fp} from {hub}?")
    };
    let define = format!(
        r#"{{"t":"define","id":"{TRUST}","rev":1,"status":"needs-you","kind":"device","surface":"orange","elements":[
            {{"key":"name","type":"Label","props":{{"text":"ShrimpOS"}}}},
            {{"key":"state","type":"Headline","props":{{"text":"{headline}"}}}},
            {{"key":"pick","type":"Choice","props":{{"options":[{{"label":"No","value":"no"}},{{"label":"Yes","value":"yes"}}]}}}}]}}"#
    );
    match HubMessage::parse(&define) {
        Ok(HubMessage::Define(w)) => w,
        _ => panic!("control: the trust question does not parse"),
    }
}

/// "Downgrade to 0.2.0?": the OS's own question on orange in place of the "Older hub" card
/// (design round 10, `R10Hub`), Cancel and Go back, answered like every ask (hold left for
/// Cancel, the whole hold of right for Go back; a tap only Cancel). None when there is no way
/// back.
pub fn go_back_widget(o: &crate::update::lifeline::Older) -> Option<Widget> {
    let question = o.question()?;
    let define = format!(
        r#"{{"t":"define","id":"{GO_BACK}","rev":1,"status":"needs-you","kind":"device","surface":"orange","elements":[
            {{"key":"name","type":"Label","props":{{"text":"ShrimpOS"}}}},
            {{"key":"state","type":"Headline","props":{{"text":"{question}"}}}},
            {{"key":"pick","type":"Choice","props":{{"options":[{{"label":"Cancel","value":"no"}},{{"label":"Go back","value":"yes"}}]}}}}]}}"#
    );
    match HubMessage::parse(&define) {
        Ok(HubMessage::Define(w)) => Some(w),
        _ => panic!("control: the go-back question does not parse"),
    }
}

/// The OS's question a page shows, if it is one: "Power off?", "Forget <hub>?" or "Trust
/// firmware from <hub>?" (`hub`: the pinned hub's name).
pub fn question_widget(page: Page, hub: Option<&str>) -> Option<Widget> {
    match page {
        Page::Confirm => Some(confirm_widget()),
        Page::Forget => Some(forget_widget(hub.unwrap_or(""))),
        Page::Trust { changed, key } => Some(trust_widget(hub.unwrap_or(""), changed, &key)),
        _ => None,
    }
}

/// A question of the OS's (a widget of [`confirm_widget`]'s form) full screen on orange.
pub fn confirm_frame_of(w: &Widget) -> Frame {
    full_frame(&w.id, "orange")
}

fn full_frame(id: &str, surface: &str) -> Frame {
    let scene = format!(
        r#"{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{id}","size":"full","length":240,"surface":"{surface}"}}]}}"#
    );
    frame_of(&Scene::parse(&scene).expect("control: scene"))
}

/// A widget's peek over the bottom edge, as the OS raises it for an ask.
pub fn peek_frame(id: &str, surface: Surface) -> Frame {
    let s = match surface {
        Surface::Orange => "orange",
        Surface::White => "white",
        Surface::Grey => "grey",
        Surface::Calm2 => "calm2",
        Surface::Black => "black",
    };
    let scene = format!(
        r#"{{"profile":"square-240","layout":"focus","panes":[],"peek":{{"widget":"{id}","edge":"bottom","size":"strip","length":34,"surface":"{s}"}}}}"#
    );
    frame_of(&Scene::parse(&scene).expect("control: peek"))
}

// ---------------------------------------------------------------------------------------------
// Drawing helpers (design units)

fn rect(x: f32, y: f32, w: f32, h: f32) -> PxRect {
    PxRect::from_units(x, y, w, h)
}

fn fill(l: &mut DisplayList, x: f32, y: f32, w: f32, h: f32, r: f32, color: Color) {
    l.cmds.push(Cmd::Fill {
        rect: rect(x, y, w, h),
        radii: [to_fx(r, SCALE); 4],
        color,
        alpha: 255,
    });
}

#[allow(clippy::too_many_arguments)]
fn stroke(l: &mut DisplayList, x: f32, y: f32, w: f32, h: f32, r: f32, width: f32, c: Color) {
    l.cmds.push(Cmd::Stroke {
        rect: rect(x, y, w, h),
        radius: to_fx(r, SCALE),
        width: to_fx(width, SCALE),
        color: c,
        alpha: 255,
    });
}

/// A glyph in a `size` box, its colours in the order of its roles (the device's glyphs have at
/// most two; the third is unused).
fn glyph(l: &mut DisplayList, g: GlyphId, x: f32, y: f32, size: f32, colors: [Color; 2]) {
    l.cmds.push(Cmd::Glyph {
        glyph: g,
        rect: rect(x, y, size, size),
        colors: [colors[0], colors[1], colors[1]],
        alpha: 255,
    });
}

fn style(size: f32, weight: u16) -> TextStyle {
    TextStyle {
        size,
        weight,
        letter_spacing: if weight >= 700 && size >= 28.0 {
            -0.03
        } else {
            0.0
        },
    }
}

fn width(m: &dyn Measure, s: &str, size: f32, weight: u16) -> f32 {
    m.width(s, &style(size, weight))
}

/// A line of text with its line box's top at `y`; `x` is its left edge, or its right edge when
/// `right`. Returns its width.
#[allow(clippy::too_many_arguments)]
fn text(
    l: &mut DisplayList,
    m: &dyn Measure,
    s: &str,
    x: f32,
    y: f32,
    size: f32,
    weight: u16,
    color: Color,
    right: bool,
) -> f32 {
    let st = style(size, weight);
    let w = m.width(s, &st);
    let x = if right { x - w } else { x };
    let t = TextLine {
        x,
        y,
        w,
        line_height: line_box(size),
        size,
        weight,
        letter_spacing: st.letter_spacing,
        color,
        text: s.into(),
        align: 0.0,
    };
    l.push_text(&t, x, y, 1.0, color, 255);
    w
}

fn line_box(size: f32) -> f32 {
    crate::num::round(size * 1.2)
}

/// Pips of 8 × 4, 2 apart, centred at `cx`.
fn pips(l: &mut DisplayList, cx: f32, y: f32, n: u8, on: u8) {
    let w = n as f32 * 8.0 + (n as f32 - 1.0) * 2.0;
    for i in 0..n {
        let c = if i < on { W } else { PIP_OFF };
        fill(l, cx - w / 2.0 + i as f32 * 10.0, y, 8.0, 4.0, 2.0, c);
    }
}

/// Wi-Fi bars in a `size` box (a 24 grid): `n` of 4 lit, the rest quiet.
fn bars(l: &mut DisplayList, x: f32, y: f32, size: f32, n: u8) {
    let k = size / 24.0;
    for (i, h) in [6.0f32, 10.5, 15.0, 19.5].iter().enumerate() {
        let c = if (i as u8) < n { W } else { QUIET };
        fill(
            l,
            x + (2.0 + 5.4 * i as f32) * k,
            y + (21.6 - h) * k,
            3.8 * k,
            h * k,
            1.5 * k,
            c,
        );
    }
}

/// The cross badge (round 5's): a disc of 12 in the accent with a cross, ringed in `under`.
fn cross_badge(l: &mut DisplayList, cx: f32, cy: f32, under: Color) {
    fill(l, cx - 7.5, cy - 7.5, 15.0, 15.0, 7.5, under);
    glyph(l, GlyphId::Disc, cx - 6.0, cy - 6.0, 12.0, [ORANGE, ORANGE]);
    glyph(l, GlyphId::DiscCross, cx - 6.0, cy - 6.0, 12.0, [K, K]);
}

/// The battery in a `size` box: its level as a bar inside, or whole with a bolt while it
/// charges. `under`: the colour behind it.
fn battery(l: &mut DisplayList, x: f32, y: f32, size: f32, st: &Status, under: Color) {
    if st.charging {
        glyph(l, GlyphId::BatteryCharging, x, y, size, [W, under]);
        return;
    }
    glyph(l, GlyphId::Battery, x, y, size, [W, W]);
    let k = size / 24.0;
    let level = st.percent.unwrap_or(0) as f32 / 100.0;
    let w = (11.4 * level).max(1.6);
    fill(l, x + 5.0 * k, y + 9.2 * k, w * k, 5.6 * k, 0.9 * k, W);
}

/// The black screen with its rounded corners: how every OS screen starts.
fn begin(l: &mut DisplayList) {
    let screen = PxRect::screen();
    l.cmds.push(Cmd::Clip {
        rect: screen,
        radii: [to_fx(crate::tokens::profile::CANVAS_CORNER_RADIUS, SCALE); 4],
    });
    l.cmds.push(Cmd::Fill {
        rect: screen,
        radii: [0; 4],
        color: K,
        alpha: 255,
    });
}

/// The "Back" hint: three dots, the middle one lit, and the word.
fn back(l: &mut DisplayList, m: &dyn Measure, x: f32, y: f32) {
    for (i, c) in [QUIET, W, QUIET].iter().enumerate() {
        fill(l, x + i as f32 * 7.0, y + 6.0, 5.0, 5.0, 2.5, *c);
    }
    text(l, m, "Back", x + 26.0, y, 14.0, 600, W, false);
}

// ---------------------------------------------------------------------------------------------
// The screens

/// The words of the ringed tile's line: its name and how it stands (the state in the text
/// colour when `bright`, else dim).
pub fn line(tile: Tile, st: &Status) -> (String, String, bool) {
    match tile {
        Tile::Sleep => ("Sleep".into(), "screen off".into(), false),
        Tile::Battery => match (st.charging, st.percent) {
            (true, _) => ("Battery".into(), "charging".into(), false),
            (false, Some(p)) => ("Battery".into(), format!("{p}%"), true),
            (false, None) => ("Battery".into(), "unknown".into(), false),
        },
        Tile::Bright => (
            "Brightness".into(),
            format!("{}%", BRIGHT_PERCENT[(st.bright.clamp(1, 4) - 1) as usize]),
            true,
        ),
        Tile::Clear if st.can_clear() => (
            "Clear".into(),
            format!("{} of {}", st.clearable, st.shown.max(st.clearable)),
            true,
        ),
        Tile::Clear => ("Clear".into(), "nothing to clear".into(), false),
        Tile::Hub => match &st.link {
            Link::Hub => ("Hub".into(), "connected".into(), false),
            Link::NoWifi => ("No hub".into(), "joining Wi-Fi".into(), false),
            Link::Looking => ("No hub".into(), "looking for it".into(), false),
            Link::NotPaired => (
                "Not paired".into(),
                format!("key {}", st.key.get(..4).unwrap_or("")),
                false,
            ),
            Link::Refused(_) => ("No hub".into(), "refused".into(), false),
        },
        Tile::Power => ("Power off".into(), "asks first".into(), false),
    }
}

/// The tiles: the grid of six, the ring, the line of words; above them the time (when known,
/// #94) and the device's name.
pub fn tiles(c: &Control, st: &Status, m: &dyn Measure) -> DisplayList {
    let mut l = DisplayList::default();
    begin(&mut l);
    if let Some(t) = &st.time {
        text(&mut l, m, t, 30.0, 23.0, 17.0, 700, W, false);
    }
    let name = st.name.as_deref().unwrap_or("ShrimpOS");
    text(&mut l, m, name, 210.0, 26.0, 14.0, 600, DIM, true);
    for (i, t) in TILES.iter().enumerate() {
        let x = 30.0 + (i % 3) as f32 * 63.0;
        let y = 54.0 + (i / 3) as f32 * 63.0;
        fill(&mut l, x, y, 54.0, 54.0, 16.0, TILE);
        if i == c.ring {
            stroke(&mut l, x - 6.0, y - 6.0, 66.0, 66.0, 22.0, 3.0, W);
        }
        let cx = x + 27.0;
        match t {
            Tile::Sleep => glyph(&mut l, GlyphId::Moon, cx - 15.0, y + 12.0, 30.0, [W, TILE]),
            Tile::Power => glyph(&mut l, GlyphId::Power, cx - 15.0, y + 12.0, 30.0, [W, W]),
            Tile::Battery => {
                battery(&mut l, cx - 14.0, y + 4.0, 28.0, st, TILE);
                let p = st
                    .percent
                    .map_or_else(|| String::from("–"), |p| format!("{p}"));
                let w = width(m, &p, 14.0, 700);
                text(&mut l, m, &p, cx - w / 2.0, y + 31.0, 14.0, 700, W, false);
            }
            Tile::Bright => {
                glyph(&mut l, GlyphId::Sun, cx - 13.0, y + 9.0, 26.0, [W, W]);
                pips(&mut l, cx, y + 40.0, 4, st.bright);
            }
            // A cross and the widgets on screen under it; muted (no number) with nothing to
            // clear.
            Tile::Clear if st.can_clear() => {
                glyph(&mut l, GlyphId::Clear, cx - 12.0, y + 6.0, 24.0, [W, W]);
                let n = format!("{}", st.shown.max(st.clearable));
                let w = width(m, &n, 14.0, 700);
                text(&mut l, m, &n, cx - w / 2.0, y + 31.0, 14.0, 700, W, false);
            }
            Tile::Clear => glyph(
                &mut l,
                GlyphId::Clear,
                cx - 13.0,
                y + 14.0,
                26.0,
                [QUIET, QUIET],
            ),
            Tile::Hub => {
                let n = if st.link == Link::NoWifi { 0 } else { st.bars };
                bars(&mut l, cx - 14.0, y + 13.0, 28.0, n);
                if st.link != Link::Hub {
                    cross_badge(&mut l, cx + 11.0, y + 38.0, TILE);
                }
            }
        }
    }
    let (name, state, lit) = line(c.tile(), st);
    text(&mut l, m, &name, 30.0, 178.0, 17.0, 600, W, false);
    if lit {
        text(&mut l, m, &state, 210.0, 179.0, 15.0, 700, W, true);
    } else {
        text(&mut l, m, &state, 210.0, 180.0, 14.0, 600, DIM, true);
    }
    l
}

/// The battery's detail: the byline, the percent at 72, "Back".
pub fn battery_page(st: &Status, m: &dyn Measure) -> DisplayList {
    let mut l = DisplayList::default();
    begin(&mut l);
    let y0 = 62.0;
    battery(&mut l, 30.0, y0 - 1.0, 22.0, st, K);
    text(&mut l, m, "Battery", 58.0, y0, 15.0, 600, W, false);
    if st.charging {
        text(&mut l, m, "charging", 210.0, y0 + 1.0, 14.0, 600, DIM, true);
    }
    let p = st
        .percent
        .map_or_else(|| String::from("–"), |p| format!("{p}"));
    let w = text(&mut l, m, &p, 28.0, y0 + 22.0, 72.0, 700, W, false);
    text(
        &mut l,
        m,
        "%",
        28.0 + w + 2.0,
        y0 + 50.0,
        36.0,
        700,
        W,
        false,
    );
    back(&mut l, m, 30.0, y0 + 112.0);
    l
}

/// "This shrimp"'s two buttons (Back; Forget or Pair), 85 × 40, and their hit areas: each half
/// of the screen from [`SHRIMP_BUTTONS_TOP`] to the bottom edge (120 × 63).
pub const SHRIMP_BUTTONS_TOP: f32 = 177.0;

/// The second button's word: Forget on a paired shrimp, else Pair.
pub fn shrimp_second(st: &Status) -> &'static str {
    if st.hub.is_some() {
        "Forget"
    } else {
        "Pair"
    }
}

/// The release and the short hash in [`Status::version`] (`0.3.0+5c25cc2`): the text before the
/// last `+` and after it; a cable image's (no `+`) has no release.
pub fn release_and_hash(version: &str) -> (Option<&str>, &str) {
    match version.rsplit_once('+') {
        Some((r, h)) if !r.is_empty() => (Some(r), h),
        _ => (None, version),
    }
}

/// "This shrimp" (`R7Pair`): the shrimp and "This shrimp", the device's name as the headline,
/// its rows (Hub, Key, OpenShrimp and Firmware: the release and the image's short hash; a cable
/// image has no OpenShrimp row), the buttons Back and Forget (or Pair).
pub fn shrimp_page(st: &Status, m: &dyn Measure) -> DisplayList {
    let mut l = DisplayList::default();
    begin(&mut l);
    let y0 = 34.0;
    glyph(&mut l, GlyphId::Shrimp, 30.0, y0, 22.0, [W, W]);
    glyph(&mut l, GlyphId::ShrimpEyeOpen, 30.0, y0, 22.0, [K, K]);
    text(
        &mut l,
        m,
        "This shrimp",
        58.0,
        y0 + 1.5,
        15.0,
        600,
        W,
        false,
    );
    let name = st
        .name
        .as_deref()
        .filter(|n| width(m, n, 36.0, 700) <= 180.0)
        .unwrap_or("ShrimpOS");
    text(&mut l, m, name, 28.0, y0 + 24.0, 36.0, 700, W, false);
    let hub = match &st.link {
        Link::Hub => "connected".into(),
        Link::NoWifi | Link::Looking => String::from("not reachable"),
        Link::NotPaired => "not paired".into(),
        Link::Refused(why) => why.clone(),
    };
    let (release, hash) = release_and_hash(&st.version);
    let mut rows: Vec<(&str, String)> = vec![("Hub", hub), ("Key", st.key.clone())];
    if let Some(r) = release {
        rows.push(("OpenShrimp", crate::update::lifeline::plain_version(r)));
    }
    rows.push(("Firmware", hash.into()));
    // Four rows fit above the buttons at 18 apart (three kept the board's 20).
    let step = if rows.len() > 3 { 18.0 } else { 20.0 };
    let mut y = y0 + if rows.len() > 3 { 68.0 } else { 70.0 };
    for (k, v) in &rows {
        text(&mut l, m, k, 30.0, y, 15.0, 500, DIM, false);
        text(&mut l, m, v, 210.0, y, 15.0, 600, W, true);
        y += step;
    }
    for (i, word) in ["Back", shrimp_second(st)].iter().enumerate() {
        let x = 30.0 + i as f32 * 95.0;
        stroke(&mut l, x, SHRIMP_BUTTONS_TOP, 85.0, 40.0, 20.0, 2.0, W);
        let w = width(m, word, 17.0, 600);
        text(
            &mut l,
            m,
            word,
            x + 42.5 - w / 2.0,
            SHRIMP_BUTTONS_TOP + 9.5,
            17.0,
            600,
            W,
            false,
        );
    }
    l
}

/// "Keep holding to power off": the power icon, two lines at 28, the bar, "Let go to stay on".
pub fn keep_holding(p: f32, m: &dyn Measure) -> DisplayList {
    let mut l = DisplayList::default();
    begin(&mut l);
    let y0 = 38.0;
    glyph(&mut l, GlyphId::Power, 26.0, y0, 52.0, [W, W]);
    text(
        &mut l,
        m,
        "Keep holding",
        28.0,
        y0 + 60.0,
        28.0,
        700,
        W,
        false,
    );
    text(
        &mut l,
        m,
        "to power off",
        28.0,
        y0 + 90.0,
        28.0,
        700,
        W,
        false,
    );
    let by = y0 + 132.0;
    fill(&mut l, 30.0, by, 180.0, 8.0, 4.0, TILE);
    let w = (180.0 * p.clamp(0.0, 1.0)).max(8.0);
    fill(&mut l, 30.0, by, w, 8.0, 4.0, W);
    text(
        &mut l,
        m,
        "Let go to stay on",
        30.0,
        by + 16.0,
        15.0,
        500,
        DIM,
        false,
    );
    l
}

/// "Off": the sleeping shrimp, "Off", "Hold middle to turn on".
pub fn off(m: &dyn Measure) -> DisplayList {
    let mut l = DisplayList::default();
    begin(&mut l);
    let y0 = 46.0;
    glyph(&mut l, GlyphId::Shrimp, 26.0, y0, 84.0, [W, W]);
    glyph(&mut l, GlyphId::ShrimpEyeAsleep, 26.0, y0, 84.0, [K, K]);
    text(&mut l, m, "Off", 28.0, y0 + 88.0, 44.0, 700, W, false);
    text(
        &mut l,
        m,
        "Hold middle to turn on",
        30.0,
        y0 + 144.0,
        15.0,
        500,
        DIM,
        false,
    );
    l
}

/// A control-centre page as a display list (the confirm is a widget: the firmware composes it
/// like the hub's). `peek`: the frame of a widget's peek over the bottom edge, and the widget.
pub fn compose(
    c: &Control,
    st: &Status,
    peek: Option<(&Frame, &Widget)>,
    now: Ms,
    m: &dyn Measure,
    cache: &mut LayoutCache,
) -> DisplayList {
    let mut l = match c.page {
        Page::Battery => battery_page(st, m),
        Page::Shrimp => shrimp_page(st, m),
        _ => tiles(c, st, m),
    };
    if let Some((f, w)) = peek {
        for p in &f.panes {
            if open_pane(&mut l, p, 0.0) {
                rest_content(&mut l, p, w, None, now, m, cache);
                l.cmds.push(Cmd::Unclip);
            }
        }
    }
    l.cmds.push(Cmd::Unclip);
    l
}

/// The closing [`Cmd::Unclip`] of the screen for the full screens of the hold.
pub fn finish(mut l: DisplayList) -> DisplayList {
    l.cmds.push(Cmd::Unclip);
    l
}

// ---------------------------------------------------------------------------------------------
// The hold mark and the option fill (drawn over whatever shows)

/// The hold mark under a held button: a black disc of 30, 2 from the top edge, with a ring of
/// 3 that closes (`p`, 0…1; grey track, warm white) round a 14-unit glyph: for the middle
/// button the app (the hold opens the control centre) or, `back`, the back arrow (a hold that
/// began in the control centre closes it, #94); the check for left and right. Pushed after the
/// composed frame.
pub fn push_mark(l: &mut DisplayList, b: Button, p: f32, back: bool) {
    let g = if b == Button::Middle && back {
        GlyphId::HoldBack
    } else if b == Button::Middle {
        GlyphId::HoldApp
    } else {
        GlyphId::MarkCheck
    };
    push_mark_glyph(l, b, p, g);
}

/// [`push_mark`] with its glyph: putting away shows the check for "Dismiss" and the arrow down
/// for "Hide" ([`crate::shelf::PutAway::glyph`], round 9).
pub fn push_mark_glyph(l: &mut DisplayList, b: Button, p: f32, g: GlyphId) {
    let closed = reopen(l);
    let cx = BUTTON_X[match b {
        Button::Top => 0,
        Button::Middle => 1,
        Button::Bottom => 2,
    }];
    let cy = 17.0;
    fill(l, cx - 15.0, cy - 15.0, 30.0, 30.0, 15.0, K);
    stroke(l, cx - 13.5, cy - 13.5, 27.0, 27.0, 13.5, 3.0, QUIET);
    arc(l, cx, cy, 12.0, 3.0, p, W);
    let s = HOLD_GLYPH;
    glyph(l, g, cx - s / 2.0, cy - s / 2.0, s, [W, W]);
    if closed {
        l.cmds.push(Cmd::Unclip);
    }
}

/// [`push_mark_glyph`] with a word beside it (the hold that opens the shelf where nothing is
/// looked at, #252: "Shelf"): the black disc grows into a pill to the right that carries the
/// word (15, weight 600, warm white), 4 after the disc.
pub fn push_mark_word(
    l: &mut DisplayList,
    b: Button,
    p: f32,
    g: GlyphId,
    word: &str,
    m: &dyn Measure,
) {
    let closed = reopen(l);
    let cx = BUTTON_X[match b {
        Button::Top => 0,
        Button::Middle => 1,
        Button::Bottom => 2,
    }];
    let cy = 17.0;
    let ww = width(m, word, 15.0, 600);
    fill(
        l,
        cx - 15.0,
        cy - 15.0,
        30.0 + 4.0 + ww + 12.0,
        30.0,
        15.0,
        K,
    );
    text(
        l,
        m,
        word,
        cx + 15.0 + 4.0,
        cy - line_box(15.0) / 2.0,
        15.0,
        600,
        W,
        false,
    );
    if closed {
        l.cmds.push(Cmd::Unclip);
    }
    push_mark_glyph(l, b, p, g);
}

/// Takes off the screen's closing [`Cmd::Unclip`] (true if there was one), so what follows
/// stays inside the screen's rounded corners.
pub(crate) fn reopen(l: &mut DisplayList) -> bool {
    if matches!(l.cmds.last(), Some(Cmd::Unclip)) {
        l.cmds.pop();
        true
    } else {
        false
    }
}

/// A ring's part from 12 o'clock clockwise (`p` of a turn), with round ends.
pub fn arc(l: &mut DisplayList, cx: f32, cy: f32, r: f32, w: f32, p: f32, c: Color) {
    if p <= 0.0 {
        return;
    }
    if p >= 1.0 {
        stroke(
            l,
            cx - r - w / 2.0,
            cy - r - w / 2.0,
            2.0 * r + w,
            2.0 * r + w,
            r + w / 2.0,
            w,
            c,
        );
        return;
    }
    let (s, co) = turn_sin_cos(p);
    let (ex, ey) = (s * r, -co * r);
    let fx = |v: f32| to_fx(v, SCALE);
    l.cmds.push(Cmd::Arc {
        cx: fx(cx),
        cy: fx(cy),
        r: fx(r),
        width: fx(w),
        end: pseudo_angle(fx(ex), fx(ey)),
        color: c,
        alpha: 255,
    });
    fill(l, cx - w / 2.0, cy - r - w / 2.0, w, w, w / 2.0, c);
    fill(l, cx + ex - w / 2.0, cy + ey - w / 2.0, w, w, w / 2.0, c);
}

/// While left or right is held on an ask: the option the hold picks (`option`) becomes an
/// outline and fills in the text colour from the held button's side (`p`, 0…1), its label
/// inverting where the fill has passed; the other option takes the dimmed colour of the
/// answered state. Pushed after the composed frame.
#[allow(clippy::too_many_arguments)]
pub fn push_option_fill(
    l: &mut DisplayList,
    frame: &Frame,
    w: &Widget,
    element: u8,
    option: u8,
    p: f32,
    now: Ms,
    m: &dyn Measure,
    cache: &mut LayoutCache,
) {
    let Some(pane) = frame.panes.iter().find(|q| q.widget == w.id) else {
        return;
    };
    let size = pane.layout_size();
    let dx = pane.rect.x + (pane.rect.w - size.w) / 2.0;
    let dy = pane.rect.y + (pane.rect.h - size.h) / 2.0;
    let lay = pane_layout(cache, pane, w, None, now, m);
    let colors = pane.surface.colors();
    let (bg, fg, dim) = (
        colors.get(ColorRole::Background),
        colors.get(ColorRole::Text),
        colors.get(ColorRole::Dim),
    );
    let find = |part: Part| {
        lay.draws
            .iter()
            .find(|k| k.key == Key { element, part })
            .map(|k| &k.draw)
    };
    let fx = |v: f32| to_fx(v, SCALE);
    let closed = reopen(l);
    // The screen's and the pane's clips, so nothing spills past the pane's corners.
    l.cmds.push(Cmd::Clip {
        rect: PxRect::from_units(pane.rect.x, pane.rect.y, pane.rect.w, pane.rect.h),
        radii: [0; 4],
    });
    for i in 0..2u8 {
        let (
            Some(Draw::Rect {
                x, y, w: bw, h, r, ..
            }),
            Some(Draw::Text(t)),
        ) = (find(Part::Button(i)), find(Part::ButtonText(i)))
        else {
            continue;
        };
        let (bx, by) = (x + dx, y + dy);
        let held = i == option;
        let border = crate::tokens::metrics::CHOICE.border;
        fill(l, bx, by, *bw, *h, *r, bg);
        stroke(l, bx, by, *bw, *h, *r, border, if held { fg } else { dim });
        l.push_text(t, t.x + dx, t.y + dy, 1.0, if held { fg } else { dim }, 255);
        if held && p > 0.0 {
            let fw = bw * p.clamp(0.0, 1.0);
            let fx0 = if option == 0 { bx } else { bx + bw - fw };
            l.cmds.push(Cmd::Clip {
                rect: PxRect::from_units(bx, by, *bw, *h),
                radii: [fx(*r); 4],
            });
            l.cmds.push(Cmd::Clip {
                rect: PxRect::from_units(fx0, by, fw, *h),
                radii: [0; 4],
            });
            fill(l, bx, by, *bw, *h, *r, fg);
            l.push_text(t, t.x + dx, t.y + dy, 1.0, bg, 255);
            l.cmds.push(Cmd::Unclip);
            l.cmds.push(Cmd::Unclip);
        }
    }
    l.cmds.push(Cmd::Unclip);
    if closed {
        l.cmds.push(Cmd::Unclip);
    }
}

/// The hold mark's glyph, units (baked at this size for `holdHide`).
pub const HOLD_GLYPH: f32 = 14.0;

/// The hold's word on what is finished (round 7: it said "Seen"; seeing is quiet and by itself
/// now, and the hold takes the notice off the screen, so it says what it does).
pub const HOLD_WORD: &str = "Dismiss";
/// The hold's word on what is alive (round 9, #251): to the shelf, its job runs on.
pub const HIDE_WORD: &str = "Hide";

/// While left is held on a widget it puts away (from 0.3 s, `control-centre.md`; round 9): the
/// time at the right of its byline gives its place to `word` ([`HOLD_WORD`] or [`HIDE_WORD`],
/// [`crate::shelf::PutAway::word`]; 15, weight 600, the text colour). The word always stands at
/// the byline's right end: where the time sits right after the name (the outcome form) the time
/// is covered there and the word stands at the right, so it never reads as part of the name.
/// Pushed after the composed frame.
#[allow(clippy::too_many_arguments)]
pub fn push_hold_word(
    l: &mut DisplayList,
    frame: &Frame,
    w: &Widget,
    word: &str,
    now: Ms,
    m: &dyn Measure,
    cache: &mut LayoutCache,
) {
    let Some(pane) = frame.panes.iter().find(|q| q.widget == w.id) else {
        return;
    };
    let size = pane.layout_size();
    let dx = pane.rect.x + (pane.rect.w - size.w) / 2.0;
    let dy = pane.rect.y + (pane.rect.h - size.h) / 2.0;
    let lay = pane_layout(cache, pane, w, None, now, m);
    let colors = pane.surface.colors();
    let (bg, fg) = (
        colors.get(ColorRole::Background),
        colors.get(ColorRole::Text),
    );
    let find = |part: Part| {
        lay.draws
            .iter()
            .find(|k| {
                k.key
                    == Key {
                        element: BYLINE,
                        part,
                    }
            })
            .map(|k| &k.draw)
    };
    // The line the word sits on, and its right end: the byline's (a time at the right ends
    // there), and where the time sits elsewhere (after the name), the time to cover.
    let end = size.w - crate::tokens::profile::PADDING_X;
    let (right, top, lh, inline) = match (find(Part::Time), find(Part::Icon)) {
        (Some(Draw::Text(t)), _) if t.x + t.w >= end - 0.5 => (t.x + t.w, t.y, t.line_height, None),
        (Some(Draw::Text(t)), _) => (end + 1.0, t.y, t.line_height, Some((t.x, t.w))),
        (_, Some(Draw::Glyph { y, h, .. })) => (end + 1.0, *y, *h, None),
        _ => return,
    };
    let ww = width(m, word, 15.0, 600);
    let y = top + (lh - line_box(15.0)) / 2.0;
    let closed = reopen(l);
    l.cmds.push(Cmd::Clip {
        rect: PxRect::from_units(pane.rect.x, pane.rect.y, pane.rect.w, pane.rect.h),
        radii: [0; 4],
    });
    // Cover the time (and what the longer word overlaps) with the pane's surface.
    let cover = match (find(Part::Time), inline) {
        (Some(Draw::Text(t)), None) => t.w.max(ww + 2.0),
        _ => ww + 2.0,
    };
    if let Some((x, w)) = inline {
        fill(
            l,
            dx + x,
            dy + top.min(y),
            w,
            lh.max(line_box(15.0)),
            0.0,
            bg,
        );
    }
    fill(
        l,
        dx + right - cover,
        dy + top.min(y),
        cover,
        lh.max(line_box(15.0)),
        0.0,
        bg,
    );
    text(l, m, word, dx + right - 1.0, dy + y, 15.0, 600, fg, true);
    l.cmds.push(Cmd::Unclip);
    if closed {
        l.cmds.push(Cmd::Unclip);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::font::FontMeasure;

    fn st() -> Status {
        Status {
            percent: Some(83),
            charging: false,
            bright: 3,
            shown: 6,
            clearable: 5,
            link: Link::Hub,
            bars: 3,
            key: "21fe-31df-a154".into(),
            version: "0.1.0".into(),
            time: Some("14:05".into()),
            name: None,
            hub: Some("OpenShrimp hub".into()),
        }
    }

    #[test]
    fn the_ring_moves_round_the_ends_and_opens_on_sleep() {
        let mut c = Control::default();
        c.open(0);
        assert_eq!(c.tile(), Tile::Sleep);
        c.press(Button::Top, 1, &st());
        assert_eq!(c.tile(), Tile::Power);
        c.press(Button::Bottom, 2, &st());
        c.press(Button::Bottom, 3, &st());
        assert_eq!(c.tile(), Tile::Battery);
        c.ring = 5;
        c.close();
        c.open(10);
        assert_eq!(c.tile(), Tile::Sleep);
    }

    #[test]
    fn tiles_act() {
        let s = st();
        let mut c = Control::default();
        c.open(0);
        assert_eq!(c.press(Button::Middle, 1, &s), Effect::Sleep);
        assert!(!c.open);
        c.open(0);
        c.ring = 1;
        assert_eq!(c.press(Button::Middle, 1, &s), Effect::None);
        assert_eq!(c.page, Page::Battery);
        // Left and right do nothing on a detail; middle goes back.
        c.press(Button::Bottom, 2, &s);
        assert_eq!((c.page, c.ring), (Page::Battery, 1));
        c.press(Button::Middle, 3, &s);
        assert_eq!(c.page, Page::Tiles);
        c.ring = 2;
        assert_eq!(c.press(Button::Middle, 4, &s), Effect::Bright(4));
        let s4 = Status {
            bright: 4,
            ..s.clone()
        };
        assert_eq!(c.press(Button::Middle, 5, &s4), Effect::Bright(1));
        c.ring = 3;
        assert_eq!(c.press(Button::Middle, 6, &s), Effect::Clear);
        assert!(!c.open, "Clear closes the tiles");
        c.open(7);
        c.ring = 3;
        let nothing = Status {
            clearable: 0,
            ..s.clone()
        };
        assert_eq!(c.press(Button::Middle, 7, &nothing), Effect::None);
        assert_eq!(
            (c.open, c.page),
            (true, Page::Tiles),
            "muted: a press does nothing"
        );
        c.ring = 4;
        c.press(Button::Middle, 8, &s);
        assert_eq!(c.page, Page::Shrimp);
        c.press(Button::Middle, 9, &s);
        c.ring = 5;
        c.press(Button::Middle, 10, &s);
        assert_eq!(c.page, Page::Confirm);
        // A short middle cancels; a hold answers.
        c.press(Button::Middle, 11, &s);
        assert_eq!(c.page, Page::Tiles);
        c.press(Button::Middle, 12, &s);
        assert_eq!(c.answer(0, 13, &s), Effect::None);
        assert_eq!((c.page, c.open), (Page::Tiles, true));
        c.press(Button::Middle, 14, &s);
        assert_eq!(c.answer(1, 15, &s), Effect::PowerOff);
        assert!(!c.open);
    }

    #[test]
    fn forget_lives_behind_the_hub_tile_and_asks_first() {
        let s = st();
        let mut c = Control::default();
        c.open(0);
        c.ring = 4;
        c.press(Button::Middle, 1, &s);
        assert_eq!(c.page, Page::Shrimp);
        // Back (a hold of left, a tap on it): the tiles.
        assert_eq!(c.answer(0, 2, &s), Effect::None);
        assert_eq!(c.page, Page::Tiles);
        c.press(Button::Middle, 3, &s);
        // Forget asks first; Cancel (or a short middle) goes back to "This shrimp".
        assert_eq!(c.answer(1, 4, &s), Effect::None);
        assert_eq!(c.page, Page::Forget);
        c.press(Button::Middle, 5, &s);
        assert_eq!(c.page, Page::Shrimp);
        c.answer(1, 6, &s);
        assert_eq!(c.answer(0, 7, &s), Effect::None);
        assert_eq!(c.page, Page::Shrimp);
        c.answer(1, 8, &s);
        assert_eq!(c.answer(1, 9, &s), Effect::Forget);
        assert!(!c.open);
        // Not paired: the second button is Pair, and looks for a window.
        let unpaired = Status { hub: None, ..s };
        c.open(10);
        c.page = Page::Shrimp;
        assert_eq!(shrimp_second(&unpaired), "Pair");
        assert_eq!(c.answer(1, 11, &unpaired), Effect::Pair);
        assert!(!c.open);
    }

    #[test]
    fn the_forget_question_names_the_hub() {
        let w = forget_widget("studio");
        assert_eq!(w.id, FORGET);
        let l = crate::display::compose(
            &confirm_frame_of(&w),
            &|id| (id == w.id).then_some(&w),
            0,
            &FontMeasure,
        );
        let t: alloc::vec::Vec<String> = l
            .cmds
            .iter()
            .filter_map(|c| match c {
                Cmd::Text(t) => Some(t.text.clone()),
                _ => None,
            })
            .collect();
        assert!(t.iter().any(|s| s.contains("Forget")), "{t:?}");
        assert!(t.iter().any(|s| s.contains("studio")), "{t:?}");
        assert!(t.contains(&"Cancel".into()));
        // A name with odd characters is kept plain.
        assert!(forget_widget("{\"x\"}").id == FORGET);
    }

    #[test]
    fn the_tiles_and_this_shrimp_name_the_device() {
        let m = FontMeasure;
        let s = Status {
            name: Some("kitchen".into()),
            ..st()
        };
        let mut c = Control::default();
        c.open(0);
        let words = |l: &DisplayList| -> alloc::vec::Vec<String> {
            l.cmds
                .iter()
                .filter_map(|c| match c {
                    Cmd::Text(t) => Some(t.text.clone()),
                    _ => None,
                })
                .collect()
        };
        assert!(words(&tiles(&c, &s, &m)).contains(&"kitchen".into()));
        assert!(words(&tiles(&c, &st(), &m)).contains(&"ShrimpOS".into()));
        let p = words(&shrimp_page(&s, &m));
        for w in [
            "This shrimp",
            "kitchen",
            "Hub",
            "Key",
            "Firmware",
            "Back",
            "Forget",
        ] {
            assert!(p.contains(&w.into()), "{w}: {p:?}");
        }
    }

    #[test]
    fn it_closes_after_20_s_without_a_press() {
        let mut c = Control::default();
        c.open(1000);
        assert!(!c.expired(20_999));
        c.press(Button::Bottom, 15_000, &st());
        assert!(!c.expired(34_999));
        assert!(c.expired(35_000));
    }

    #[test]
    fn steps_map_onto_the_settings() {
        assert_eq!(bright_step(255), 4);
        assert_eq!(bright_step(48), 1);
        assert_eq!(bright_step(191), 3);
    }

    #[test]
    fn clear_counts_come_from_the_scene_and_mute_the_tile_without_them() {
        let m = FontMeasure;
        let scene = |extra: &str| {
            Scene::parse(&format!(
                r#"{{"profile":"square-240","layout":"focus","panes":[
                    {{"widget":"a","size":"full","length":240,"surface":"grey"}}],
                    "dots":{{"at":0,"statuses":["working","needs-you","calm"]}}{extra}}}"#
            ))
            .unwrap()
        };
        assert_eq!(Status::of_scene(None), (0, 0));
        assert_eq!(Status::of_scene(Some(&scene(r#","clearable":2"#))), (3, 2));
        // An older hub says nothing: muted.
        assert_eq!(Status::of_scene(Some(&scene(""))), (3, 0));
        // Never more than is on screen.
        assert_eq!(Status::of_scene(Some(&scene(r#","clearable":9"#))), (3, 3));
        let words = |st: &Status| -> Vec<String> {
            let mut c = Control::default();
            c.open(0);
            c.ring = 3;
            tiles(&c, st, &m)
                .cmds
                .iter()
                .filter_map(|c| match c {
                    Cmd::Text(t) => Some(t.text.clone()),
                    _ => None,
                })
                .collect()
        };
        let lit = words(&st());
        assert!(
            lit.contains(&"6".into()) && lit.contains(&"5 of 6".into()),
            "{lit:?}"
        );
        let muted = words(&Status {
            shown: 0,
            clearable: 0,
            ..st()
        });
        assert!(muted.contains(&"nothing to clear".into()), "{muted:?}");
        assert!(
            !muted.contains(&"0".into()),
            "a muted tile carries no number: {muted:?}"
        );
    }

    #[test]
    fn lines_say_how_it_stands() {
        let mut s = st();
        assert_eq!(line(Tile::Battery, &s).1, "83%");
        s.charging = true;
        assert_eq!(line(Tile::Battery, &s).1, "charging");
        assert_eq!(line(Tile::Bright, &s).1, "75%");
        assert_eq!(
            line(Tile::Clear, &s),
            ("Clear".into(), "5 of 6".into(), true)
        );
        let nothing = Status {
            shown: 2,
            clearable: 0,
            ..s.clone()
        };
        assert_eq!(line(Tile::Clear, &nothing).1, "nothing to clear");
        s.link = Link::NotPaired;
        assert_eq!(line(Tile::Hub, &s).0, "Not paired");
        assert_eq!(line(Tile::Hub, &s).1, "key 21fe");
        s.link = Link::Looking;
        assert_eq!(line(Tile::Hub, &s).1, "looking for it");
    }

    #[test]
    fn the_screens_compose_and_close_their_clips() {
        let m = FontMeasure;
        let mut c = Control::default();
        c.open(0);
        let balanced = |l: &DisplayList| {
            let open = l
                .cmds
                .iter()
                .filter(|c| matches!(c, Cmd::Clip { .. }))
                .count();
            let close = l.cmds.iter().filter(|c| matches!(c, Cmd::Unclip)).count();
            open == close
        };
        let mut cache = LayoutCache::default();
        for page in [Page::Tiles, Page::Battery, Page::Shrimp] {
            c.page = page;
            let l = compose(&c, &st(), None, 0, &m, &mut cache);
            assert!(balanced(&l), "{page:?}");
        }
        assert!(balanced(&finish(keep_holding(0.5, &m))));
        assert!(balanced(&finish(off(&m))));
        let w = confirm_widget();
        assert_eq!(w.id, CONFIRM);
        let f = confirm_frame();
        let mut l = crate::display::compose(&f, &|id| (id == w.id).then_some(&w), 0, &m);
        push_option_fill(&mut l, &f, &w, 2, 1, 0.5, 0, &m, &mut cache);
        push_mark(&mut l, Button::Bottom, 0.5, false);
        assert!(balanced(&l));
    }

    #[test]
    fn the_hold_on_a_notice_says_dismiss_where_the_time_was() {
        let m = FontMeasure;
        let w = match HubMessage::parse(
            r#"{"t":"define","id":"done","rev":1,"status":"notice","kind":"agent","mark":"check","since":"2026-12-10T10:00:00Z","elements":[
                {"key":"label","type":"Label","props":{"text":"shrimp-firmware"}},
                {"key":"h","type":"Headline","props":{"text":"Display driver ported"}}]}"#,
        ) {
            Ok(HubMessage::Define(w)) => w,
            e => panic!("{e:?}"),
        };
        let f = full_frame("done", "white");
        let now = crate::time::parse_timestamp("2026-12-10T10:04:00Z").unwrap();
        let mut cache = LayoutCache::default();
        let mut l = crate::display::compose(&f, &|id| (id == w.id).then_some(&w), now, &m);
        let before = l.cmds.len();
        push_hold_word(&mut l, &f, &w, HOLD_WORD, now, &m, &mut cache);
        let words: alloc::vec::Vec<_> = l.cmds[before..]
            .iter()
            .filter_map(|c| match c {
                Cmd::Text(t) => Some(t.text.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(words, [HOLD_WORD]);
        assert_eq!(HOLD_WORD, "Dismiss");
        // A widget without a time: the word still shows, at the byline's right end.
        let mut w2 = w.clone();
        w2.since = None;
        let mut l = crate::display::compose(&f, &|id| (id == w2.id).then_some(&w2), now, &m);
        let before = l.cmds.len();
        push_hold_word(
            &mut l,
            &f,
            &w2,
            HOLD_WORD,
            now,
            &m,
            &mut LayoutCache::default(),
        );
        assert!(l.cmds.len() > before);
        // On what is alive the word is "Hide" (round 9, #251), in the same place.
        let mut l = crate::display::compose(&f, &|id| (id == w.id).then_some(&w), now, &m);
        let before = l.cmds.len();
        push_hold_word(
            &mut l,
            &f,
            &w,
            HIDE_WORD,
            now,
            &m,
            &mut LayoutCache::default(),
        );
        assert!(l.cmds[before..]
            .iter()
            .any(|c| matches!(c, Cmd::Text(t) if t.text == "Hide")));
        // The mark's glyph: the arrow down for Hide.
        let mut l = crate::display::compose(&f, &|id| (id == w.id).then_some(&w), now, &m);
        push_mark_glyph(&mut l, Button::Top, 1.0, GlyphId::HoldHide);
        assert!(l.cmds.iter().any(|c| matches!(
            c,
            Cmd::Glyph {
                glyph: GlyphId::HoldHide,
                ..
            }
        )));
        assert!(matches!(l.cmds.last(), Some(Cmd::Unclip)));
    }

    #[test]
    fn pseudo_angles_grow_clockwise_from_12() {
        let a = |dx, dy| pseudo_angle(dx, dy);
        assert_eq!(a(0, -10), 0);
        assert_eq!(a(10, 0), 1024);
        assert_eq!(a(0, 10), 2048);
        assert_eq!(a(-10, 0), 3072);
        assert!(a(1, -10) < a(10, -10) && a(10, -10) < a(10, -1));
        assert!(a(-10, -1) < a(-1, -10) + 4096);
        let (s, c) = turn_sin_cos(0.25);
        assert!((s - 1.0).abs() < 0.01 && c.abs() < 0.01);
        let (s, c) = turn_sin_cos(0.5);
        assert!(s.abs() < 0.01 && (c + 1.0).abs() < 0.01);
    }

    fn older(back: bool) -> crate::update::lifeline::Older {
        use crate::update::lifeline::{older, HubImage, Lifeline};
        let images = if back {
            vec![HubImage {
                board: "c6".into(),
                version: "0.2.0".into(),
                order: 4,
                image: [1; 32],
            }]
        } else {
            vec![]
        };
        let l = Lifeline {
            v: 3,
            oldest: 2,
            hub: "0.2.0".into(),
            images,
        };
        let running = crate::update::Running {
            order: 9,
            sha256: [0x5c; 32],
        };
        older(&l, 5, "c6", &running, Some("0.3.0"), 0)
    }

    #[test]
    fn the_older_hub_card_stands_and_its_pill_opens_the_question() {
        let s = st();
        let mut c = Control::default();
        c.ask_older(older(true), 0);
        assert!(c.older_open());
        assert_eq!(c.page, Page::Older);
        // It never closes by itself, and it is a card, not a widget.
        assert!(!c.expired(10_000_000));
        assert!(c.question(None).is_none());
        // Left and the short middle do nothing: the card stands (design round 10, `R10Build`).
        assert_eq!(c.press(Button::Top, 1, &s), Effect::None);
        assert_eq!(c.press(Button::Middle, 2, &s), Effect::None);
        assert_eq!(c.tap(0, 2, 3, &s), Effect::None);
        assert_eq!(c.page, Page::Older);
        // A short right (or a tap on the pill) opens the question in place.
        assert_eq!(c.press(Button::Bottom, 3, &s), Effect::None);
        assert_eq!(c.page, Page::GoBack);
        assert!(c.guarded());
        let q = c.question(None).expect("the question");
        assert_eq!(q.id, GO_BACK);
        // Its words (design round 10, the user's): "Downgrade to <version>?", Cancel and Go back.
        assert_eq!(
            c.older.as_ref().and_then(|o| o.question()).as_deref(),
            Some("Downgrade to 0.2.0?")
        );
        let words = format!("{:?}", q.elements);
        assert!(
            words.contains("Cancel") && words.contains("Go back"),
            "{words}"
        );
        // A short left or right on the question does nothing.
        assert_eq!(c.press(Button::Bottom, 4, &s), Effect::None);
        assert_eq!(c.press(Button::Top, 4, &s), Effect::None);
        assert_eq!(c.page, Page::GoBack);
        // Not seen yet: nothing answers it, a Yes no more than a Cancel.
        assert_eq!(c.answer_from(1, 5000, 6000, &s), Effect::None);
        assert_eq!(c.answer_from(0, 5000, 6000, &s), Effect::None);
        assert_eq!(c.leave(5000, 6000), Effect::None);
        // Seen at 1000: from 1500 on a whole hold answers; a tap may say Cancel but never Yes.
        c.question_seen(1000);
        c.question_seen(4000);
        assert_eq!(c.answer_from(1, 1499, 3000, &s), Effect::None);
        assert_eq!(c.tap(1, 1600, 1700, &s), Effect::None);
        assert_eq!(c.page, Page::GoBack);
        assert_eq!(c.answer_from(1, 1500, 3000, &s), Effect::GoBack(true));
        assert!(!c.open);
        // Cancel: the left hold, a tap on Cancel, a short middle, or leaving it on purpose. The
        // card stands again, and its pill opens the question again (the shrimp never asks by
        // itself), its guard counting from when it is seen again.
        for no in 0..4 {
            c.ask_go_back(older(true), 10_000);
            c.question_seen(10_000);
            let e = match no {
                0 => c.answer_from(0, 10_600, 11_400, &s),
                1 => c.tap(0, 10_600, 10_700, &s),
                2 => c.press(Button::Middle, 10_700, &s),
                _ => c.leave(10_600, 11_400),
            };
            assert_eq!(e, Effect::GoBack(false));
            assert!(c.open);
            assert_eq!(c.page, Page::Older);
            assert_eq!(c.press(Button::Bottom, 12_000, &s), Effect::None);
            assert_eq!(c.page, Page::GoBack);
            assert_eq!(c.answer_from(1, 11_600, 12_400, &s), Effect::None);
        }
        // 20 s without a press: the card again, never an answer.
        c.ask_go_back(older(true), 40_000);
        assert!(!c.lapse(40_000 + GO_BACK_MS - 1));
        assert!(c.lapse(40_000 + GO_BACK_MS));
        assert_eq!(c.page, Page::Older);
        assert!(c.open);
        assert!(!c.lapse(90_000));
        // A middle hold on the card opens the tiles over it.
        assert_eq!(c.leave(90_000, 90_100), Effect::None);
        assert!(c.open && c.page == Page::Tiles);
        assert!(!c.older_open());
        // Closed by itself (the screen going off) is no answer; a new question counts again.
        c.ask_go_back(older(true), 20_000);
        c.question_seen(20_000);
        c.close();
        c.ask_go_back(older(true), 30_000);
        assert_eq!(c.answer_from(1, 20_600, 31_000, &s), Effect::None);
        // A second button during a hold cancels it.
        c.question_seen(30_000);
        let mut p = crate::press::Presses::new(6000, crate::press::TILES_MS);
        assert!(c.button_down(&mut p, Button::Bottom, 30_600, true, false));
        assert!(!c.button_down(&mut p, Button::Top, 30_700, true, false));
        assert_eq!(p.poll(30_600 + crate::press::SIDE_MS), None);
    }

    #[test]
    fn the_full_screens_take_the_screen_in_one_order() {
        use crate::screen::{first, Layer, Layer::*};
        assert_eq!(
            Layer::ORDER,
            [Safe, Updating, Approval, Trust, Older, Talk, After, Question, Widgets]
        );
        assert_eq!(first(&[]), None);
        assert_eq!(first(&[Older, Trust]), Some(Trust));
        assert_eq!(first(&[Older, Updating]), Some(Updating));
        assert_eq!(first(&[Trust, Older, Updating, Safe]), Some(Safe));
        assert_eq!(first(&[Older, Trust, Approval]), Some(Approval));
        assert_eq!(first(&[Talk, Older]), Some(Older));
        // An open page that an earlier screen outranks closes unanswered; its own turn keeps it.
        let mut c = Control::default();
        c.ask_older(older(true), 0);
        assert_eq!(c.layer(), Some(Older));
        assert!(!c.give_way(Some(Older)));
        assert!(c.older_open());
        assert!(c.give_way(Some(Updating)));
        assert!(!c.open);
        c.ask_older(older(true), 1);
        assert!(c.give_way(Some(Trust)));
        c.ask_older(older(true), 1);
        assert!(c.give_way(Some(Approval)));
        assert!(!c.older_open());
        c.ask_trust(true, [7; 8], 2);
        assert_eq!(c.layer(), Some(Trust));
        assert!(!c.give_way(Some(Trust)));
        assert!(c.give_way(Some(Safe)));
        assert!(!c.trusting());
        c.ask_trust(true, [7; 8], 3);
        assert!(c.give_way(Some(Approval)));
        assert!(!c.trusting());
        // Nothing of its own open: nothing to give.
        assert!(!c.give_way(Some(Safe)));
    }

    // The order (`screen::Layer::ORDER`), neighbour by neighbour: a press or a touch begun on
    // one never acts on the next, in either direction, during the change or after it.
    #[test]
    fn a_press_never_crosses_between_neighbours() {
        use crate::buttons::Button as B;
        use crate::overlay::{Overlay, QuestionGuard, RISE_MS};
        use crate::protocol::{Talk, TalkState};
        use crate::screen::{cover, first, Above, Cover, Layer, Layer::*, Panel};
        use crate::splash::Card;
        let m = &crate::font::FontMeasure;
        let s = st();
        let approval = || Talk {
            approval: Some("q1".into()),
            no: Some("No".into()),
            yes: Some("Yes".into()),
            ..Talk::of(TalkState::Approval)
        };
        let reply = || Talk::with_text(TalkState::Reply, "Pasta timer set: 12 minutes.");
        let panel = |c: &Control| Panel {
            control: c.open,
            lit: true,
            ..Panel::default()
        };
        // Every neighbour pair below, in the order's own order.
        let pairs: Vec<(Layer, Layer)> = Layer::ORDER.windows(2).map(|w| (w[0], w[1])).collect();
        assert_eq!(
            pairs,
            [
                (Safe, Updating),
                (Updating, Approval),
                (Approval, Trust),
                (Trust, Older),
                (Older, Talk),
                (Talk, After),
                (After, Question),
                (Question, Widgets)
            ]
        );

        // Safe | Updating: safe mode keeps the screen through an update under way. Neither takes
        // an answer (in safe mode the buttons only leave it, `boot::Leave`; the update card takes
        // none), and both cover the overlay above approvals: no press passes to it.
        assert_eq!(first(&[Updating, Safe]), Some(Safe));
        let safe = Card::Safe { asked: true };
        let updating = Card::Updating(crate::splash::Progress {
            percent: 40,
            from: "0.2.0".into(),
            to: "0.3.0".into(),
            under: crate::splash::Under::Plugged,
        });
        let on = |c| Panel {
            card: Some(c),
            lit: true,
            ..Panel::default()
        };
        assert_eq!(cover(&on(&safe)), Cover::Above(Above::Safe));
        assert_eq!(cover(&on(&updating)), Cover::Above(Above::Update));

        // Updating | Approval: an approval under the update takes nothing, neither while it is
        // covered nor afterwards from an input begun under the cover.
        assert_eq!(first(&[Approval, Updating]), Some(Updating));
        let mut o = Overlay::default();
        o.hub(approval(), 0, m);
        o.cover(cover(&on(&updating)), 0);
        assert_eq!(o.press_from(B::Bottom, Some(100), 200), None);
        o.cover(Cover::Seen, 5000);
        assert_eq!(o.press_from(B::Bottom, Some(4900), 9000), None);
        assert_eq!(o.press_from(B::Top, Some(4999), 9000), None);
        let after = 5000 + RISE_MS + QuestionGuard::MS;
        assert!(o.press_from(B::Bottom, Some(after), after + 100).is_some());

        // Approval | Trust: the question gives way to the approval; neither takes the other's.
        let mut c = Control::default();
        let mut o = Overlay::default();
        c.ask_trust(false, [7; 8], 1000);
        c.question_seen(1000);
        o.hub(approval(), 2000, m);
        o.cover(cover(&panel(&c)), 2000);
        assert!(c.give_way(first(&[Approval, Trust])));
        assert!(!c.open);
        o.cover(cover(&panel(&c)), 2000);
        assert!(!o.covered());
        assert_eq!(o.press_from(B::Bottom, Some(1900), 4000), None);
        let after = 2000 + RISE_MS + QuestionGuard::MS;
        assert!(o.press_from(B::Bottom, Some(after), after + 100).is_some());
        o.hub(Talk::of(TalkState::Idle), 6000, m);
        assert_eq!(first(&[Trust]), Some(Trust));
        c.ask_trust(false, [7; 8], 6100);
        c.question_seen(6100);
        assert_eq!(c.answer_from(1, 5900, 7000, &s), Effect::None);
        assert_eq!(c.answer_from(0, 5900, 7000, &s), Effect::None);
        let after = 6100 + QUESTION_GUARD_MS;
        assert_eq!(
            c.answer_from(1, after, after + 800, &s),
            Effect::Trust(true)
        );

        // Trust | Older: "Downgrade?" gives way to the trust question; neither takes the other's.
        let mut c = Control::default();
        c.ask_go_back(older(true), 1000);
        c.question_seen(1000);
        assert!(c.give_way(first(&[Older, Trust])));
        c.ask_trust(false, [7; 8], 3000);
        c.question_seen(3000);
        assert_eq!(c.answer_from(1, 2900, 4000, &s), Effect::None);
        assert_eq!(c.leave(2900, 4000), Effect::None);
        let after = 3000 + QUESTION_GUARD_MS;
        assert_eq!(
            c.answer_from(0, after, after + 800, &s),
            Effect::Trust(false)
        );
        c.ask_go_back(older(true), 8000);
        c.question_seen(8000);
        assert_eq!(c.answer_from(1, 7900, 9000, &s), Effect::None);
        let after = 8000 + QUESTION_GUARD_MS;
        assert_eq!(
            c.answer_from(1, after, after + 800, &s),
            Effect::GoBack(true)
        );

        // Older | Talk: a reply that comes while "Downgrade?" is up waits covered and takes nothing
        // begun on the question; the question, back once the overlay closed, takes nothing begun
        // on the reply.
        let mut c = Control::default();
        let mut o = Overlay::default();
        c.ask_go_back(older(true), 1000);
        c.question_seen(1000);
        o.hub(reply(), 2000, m);
        assert_eq!(first(&[Older, Talk]), Some(Older));
        assert!(!c.give_way(first(&[Older, Talk])));
        o.cover(cover(&panel(&c)), 2000);
        assert_eq!(o.press_from(B::Top, Some(2100), 2200), None);
        let after = 1000 + QUESTION_GUARD_MS;
        assert_eq!(c.answer_from(0, after, 3000, &s), Effect::GoBack(false));
        // Cancel: the "Older hub" card stands again, and the reply waits under it until the card
        // goes (the hub was updated).
        assert!(c.older_open() && c.page == Page::Older);
        o.cover(cover(&panel(&c)), 3000);
        assert_eq!(o.press_from(B::Top, Some(3000), 3100), None);
        c.close();
        o.cover(cover(&panel(&c)), 3000);
        assert_eq!(o.press_from(B::Top, Some(2900), 3100), None);
        assert!(o.press_from(B::Top, Some(3000), 3100).is_some());
        c.ask_go_back(older(true), 5000);
        c.question_seen(5000);
        assert_eq!(c.answer_from(1, 4900, 6000, &s), Effect::None);

        // Talk | Widgets: the overlay takes nothing begun on the scene before it opened.
        let mut o = Overlay::default();
        o.hub(reply(), 600, m);
        assert_eq!(o.press_from(B::Top, Some(500), 700), None);
        assert!(o.press_from(B::Top, Some(600), 700).is_some());

        // Talk | After: a listen or a talk hides "Went back" (round 10, moment 4): it closes
        // unanswered and shows again once the overlay is gone; a press begun on the overlay never
        // dismisses it (its guard counts from when it is seen again).
        use crate::update::after::Moments;
        assert_eq!(first(&[After, Talk]), Some(Talk));
        let mut told = Moments::default();
        assert!(told.went_back(crate::update::Reason::Timeout, "0.3.0", "0.2.0"));
        told.open();
        told.seen(0);
        told.close();
        assert!(!told.press(10_000), "hidden: the press is the overlay's");
        told.open();
        told.seen(20_000);
        assert!(!told.press(19_900), "begun on the overlay");

        // After | Question: "Update?" waits until the card is gone (it may not open while the
        // card wants the screen), and a press that dismisses the card never answers it.
        assert_eq!(first(&[Question, After]), Some(After));
        assert!(told.press(20_000 + crate::update::after::GUARD_MS));
        assert_eq!(told.card(20_600), None);

        // Talk | Question: a talk gets past "Update?" (round 10): it closes unanswered, never a
        // Later, and returns once the shrimp is calm and quiet again; nothing begun before it
        // is seen again answers it.
        use crate::update::ask::{self, Choice, Offered, Question as Ask, Stage};
        use crate::update::{Accepted, Decision, Offer, Origin, Signer};
        assert_eq!(first(&[Question, Talk]), Some(Talk));
        let offer = Offer {
            id: 3,
            manifest: alloc::vec![0; 256],
            origin: Origin::Auto,
        };
        let assessed = Ok((
            Accepted {
                manifest: offer.manifest.clone(),
                order: 2,
                floor: 0,
                size: 4096,
                sha256: [1; 32],
                signer: Signer::Release,
            },
            Decision::Ask,
        ));
        let mut q = Ask::default();
        assert_eq!(q.offered(&offer, &assessed, 0, None), Offered::Asking);
        assert!(q.may_open(ask::QUIET_MS, true, 0));
        q.open();
        q.seen(ask::QUIET_MS);
        q.close(ask::QUIET_MS + 100);
        assert_eq!(q.stage(), Some(Stage::Waiting));
        assert!(!q.may_open(ask::QUIET_MS + 200, true, 0));
        assert!(q.may_open(2 * ask::QUIET_MS + 100, true, 0));
        q.open();
        q.seen(200_000);
        assert_eq!(
            q.answer(Choice::Update, 199_000, false, 201_000, None),
            None
        );

        // Question | Widgets: over the scene it takes nothing begun on the scene before it was
        // seen (plus the guard), and then a hold or a tap.
        assert_eq!(first(&[Widgets, Question]), Some(Question));
        assert_eq!(q.answer(Choice::Later, 200_100, true, 201_000, None), None);
        assert!(q
            .answer(Choice::Later, 200_000 + ask::GUARD_MS, true, 201_000, None)
            .is_some());
    }

    #[test]
    fn without_a_way_back_the_older_hub_card_only_says_it() {
        let s = st();
        let mut c = Control::default();
        c.ask_older(older(false), 0);
        // Nothing opens a question, and nothing says Yes: the card stands.
        for b in [Button::Top, Button::Middle, Button::Bottom] {
            assert_eq!(c.press(b, 1, &s), Effect::None);
        }
        assert_eq!(c.answer(1, 1, &s), Effect::None);
        assert_eq!(c.tap(1, 1, 2, &s), Effect::None);
        assert!(c.open && c.page == Page::Older);
        // With no way back the question never opens.
        c.ask_go_back(older(false), 2);
        assert!(c.open && c.page == Page::Older);
        assert!(go_back_widget(&older(false)).is_none());
    }

    #[test]
    fn this_shrimp_shows_the_release_and_the_firmware() {
        assert_eq!(
            release_and_hash("0.3.0+5c25cc2"),
            (Some("0.3.0"), "5c25cc2")
        );
        assert_eq!(
            release_and_hash("0.3.0-rc.1+b+5c25cc2"),
            (Some("0.3.0-rc.1+b"), "5c25cc2")
        );
        assert_eq!(release_and_hash("5c25cc2"), (None, "5c25cc2"));
        let m = FontMeasure;
        let words = |version: &str| -> Vec<String> {
            let st = Status {
                version: version.into(),
                ..st()
            };
            shrimp_page(&st, &m)
                .cmds
                .iter()
                .filter_map(|c| match c {
                    Cmd::Text(t) => Some(t.text.clone()),
                    _ => None,
                })
                .collect()
        };
        let w = words("0.3.0+5c25cc2");
        for x in ["OpenShrimp", "0.3.0", "Firmware", "5c25cc2"] {
            assert!(w.iter().any(|t| t == x), "{x} in {w:?}");
        }
        let w = words("5c25cc2");
        assert!(!w.iter().any(|t| t == "OpenShrimp"), "{w:?}");
        assert!(w.iter().any(|t| t == "5c25cc2"));
    }

    /// Review of #197: "Downgrade to <version>?" appears on a press (a short right or a tap on
    /// the card's pill), so like the trust question (#194's review) it must
    /// take no answer from a hold that began before it appeared: a hold that fires 1 ms after
    /// the question appeared began a whole hold (`press::SIDE_MS`) before it, on the other page.
    #[test]
    fn review_197_go_back_takes_no_yes_from_a_hold_begun_before_it_appeared() {
        let s = st();
        let mut c = Control::default();
        c.ask_older(older(true), 0);
        // The pill at 10 000 ms: the question appears.
        c.press(Button::Bottom, 10_000, &s);
        assert_eq!(c.page, Page::GoBack);
        // A hold that fires 1 ms later began before the question was on screen.
        assert_eq!(
            c.answer(1, 10_001, &s),
            Effect::None,
            "a hold begun before the go-back question appeared said Yes to a downgrade"
        );
    }

    // The lifeline's question meets round 8's overlay (as the trust question does,
    // `an_input_begun_on_an_overlay_approval_never_answers_the_trust_question`): "Your hub is
    // older" opens only once the overlay is closed, and a hold or a touch begun while an
    // approval was on screen never answers "Downgrade to <version>?".
    #[test]
    fn an_input_begun_on_an_overlay_approval_never_answers_go_back() {
        use crate::press::SIDE_MS;
        let s = st();
        let mut c = Control::default();
        // Right went down on an approval at 1000; the approval went; "Older hub" opens at 1300,
        // its pill is pressed at 1400, and the question is seen at 1450.
        let began = 1000;
        c.ask_older(older(true), 1300);
        c.press(Button::Bottom, 1400, &s);
        assert_eq!(c.page, Page::GoBack);
        c.question_seen(1450);
        assert_eq!(c.answer_from(1, began, began + SIDE_MS, &s), Effect::None);
        assert_eq!(c.answer_from(0, began, began + SIDE_MS, &s), Effect::None);
        assert_eq!(c.leave(began, 2500), Effect::None);
        assert_eq!(c.tap(0, began, 1600, &s), Effect::None);
        assert_eq!(c.page, Page::GoBack);
        c.since = 1400;
        // Begun on the question, the guard after it was seen: it answers.
        assert_eq!(
            c.answer_from(1, 1450 + QUESTION_GUARD_MS, 3000, &s),
            Effect::GoBack(true)
        );
    }
}
