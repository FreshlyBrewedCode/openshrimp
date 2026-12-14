//! The device's own moments (design round 7, `R7Build`; #147): the **splash** (the title card in
//! its states), the **pairing moment** (P2: the QR code and the six digits, checking, a wrong
//! code, paused, the celebration and the hand-over to the overlay's shrimp, "Can't verify the
//! hub") and the **empty state** (E1: a small shrimp in the orange at half strength that steps
//! round a square). Display lists in design units, drawn by the firmware and by `shrimp-render`;
//! the lab's simulator draws the same from the same numbers (`packages/lab/src/sim/splash.ts`).
//!
//! **The title card** stands on a fixed grid so nothing jumps between its states: the mark
//! (88) at (76, 32), the word "ShrimpOS" (36 / 38) at top 126, the first line at top 168, then
//! three dots of 8 at top 200 or a second line at top 190. Black with the orange shrimp while
//! the device gets on by itself; full orange with a black shrimp when it is your turn (not set
//! up, ready to pair); the sleeping shrimp in the dim grey when the hub is away.
//!
//! **Pairing (P2):** a warm white pane of 148 with the QR code of the pairing address (version
//! 6, level M, 41 modules of 3 units) and, under a gap of 2, the black pane with the byline
//! ("Pair", the hub's name or "2 of 3") and the six digits at 40. "Wrong code" stays
//! [`WRONG_MS`], then the new code at once; after three, "Pairing paused". The celebration
//! (confetti, a check, "Paired · with <hub>") stays [`CELEBRATE_MS`] with no shrimp, then the
//! overlay's shrimp rises over it, dimmed, and says "Here I am." ([`Handover`]).
//!
//! **The empty state:** with no widget at all the screen is black but for one shrimp of 36 in
//! [`EMPTY_COLOR`], whose centre steps 2 units round the square (72, 72)–(168, 168) every 15 s.
//! Where it stands comes from the clock ([`empty_step`]): nothing is stored. It never holds the
//! screen on and is not a touch target; a redraw is its box of 40 (two of them when it steps).
//!
//! Everything is opaque fills, glyphs at sizes baked for them, text at sizes the type scale bakes,
//! a QR code as one [`Cmd::Bits`] and the confetti as [`Cmd::Quad`]s.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::display::{turn_sin_cos, Cmd, DisplayList, PxRect, SCALE};
use crate::font::{Measure, TextStyle};
use crate::frame::Rect;
use crate::layout::TextLine;
use crate::num::to_fx;
use crate::protocol::{Talk, TalkState};
use crate::time::Ms;
use crate::tokens::metrics::{EMPTY, OVERLAY, SPLASH};
use crate::tokens::{color, profile, Color, GlyphId};

/// The splash stays up at least this long ("Connected" is held until then).
pub const MIN_MS: Ms = SPLASH.min_ms as Ms;
/// The link down this long: the "Reconnecting" strip over the last scene.
pub const STRIP_MS: Ms = SPLASH.strip_ms as Ms;
/// No hub this long: the sleeping card takes the screen.
pub const ASLEEP_MS: Ms = SPLASH.asleep_ms as Ms;
/// Too low to start: the card this long, then the power goes.
pub const LOW_BATTERY_MS: Ms = SPLASH.low_battery_ms as Ms;
/// "Wrong code" stays this long, then the new code at once (ADR 0010, amended by #147).
pub const WRONG_MS: Ms = SPLASH.wrong_ms as Ms;
/// The celebration, before the shrimp rises.
pub const CELEBRATE_MS: Ms = SPLASH.celebrate_ms as Ms;
/// The shrimp rises and sinks in the overlay's time.
pub const RISE_MS: Ms = OVERLAY.rise_ms as Ms;
/// "Here I am." stays a bubble's time for its words (design round 8: 1 s plus 70 ms a
/// character, at least 2 s), as [`crate::overlay::show_ms`] gives it.
pub const HERE_MS: Ms = {
    let t = OVERLAY.read_ms as Ms + OVERLAY.char_ms as Ms * HERE.len() as Ms;
    let min = OVERLAY.min_ms as Ms;
    if t > min {
        t
    } else {
        min
    }
};
/// What the shrimp says when it arrives.
pub const HERE: &str = "Here I am.";
/// The empty state's step.
pub const EMPTY_STEP_MS: Ms = EMPTY.step_ms as Ms;
/// The empty state's shrimp: its size (units) and colour (the orange at half strength, as the
/// overlay's dim computes it; the token `orangeHalf`).
pub const EMPTY_SIZE: f32 = EMPTY.size;
pub const EMPTY_COLOR: Color = color::ORANGE_HALF;

const W: Color = color::WARM_WHITE;
const K: Color = color::BLACK;
const O: Color = color::ORANGE;
const DIM: Color = color::DIM;
const OFF: Color = color::DIM_ON_WHITE;

/// The title card's grid (units).
const MARK: f32 = SPLASH.mark;
const MARK_X: f32 = 120.0 - MARK / 2.0;
const MARK_TOP: f32 = SPLASH.mark_top;
const WORD_TOP: f32 = 126.0;
const LINE1_TOP: f32 = 168.0;
const LINE2_TOP: f32 = 190.0;
const DOTS_TOP: f32 = 200.0;
/// A line of the title card is at most this wide.
pub const LINE_WIDTH: f32 = SPLASH.line_width;

// ---------------------------------------------------------------------------------------------
// The title card

/// The title card's states (`R7Splash`, `R7Build` part 1).
#[derive(Clone, Debug, PartialEq)]
pub enum Card {
    /// The first second: the mark and the word.
    Boot,
    /// "Joining Wi-Fi", the first dot.
    Wifi,
    /// "Connecting to <hub>" (the pinned hub's name, or none), the second dot.
    Connecting(Option<String>),
    /// "Connected" in warm white, three dots: held until the splash has been up [`MIN_MS`].
    /// With the firmware's name on a boot that follows an update ("Connected · 0.3.0", design
    /// round 10, `R10After`; [`crate::update::after::splash_version`]).
    Connected(Option<String>),
    /// Your turn: "Set me up over USB", `openshrimp device setup`.
    NotSetUp,
    /// Your turn: "Ready to pair", `openshrimp device pair`.
    ReadyToPair,
    /// The hub is away: the sleeping shrimp, "No hub since HH:MM" (None: the time is not known).
    Asleep(Option<String>),
    /// A hub without the encrypted link answered: the warning badge, "Hub too old".
    TooOld,
    /// Too low to start: the battery, "Plug me in"; [`LOW_BATTERY_MS`], then off.
    LowBattery,
    /// Safe mode (#105, `shrimp_core::boot`): the warning badge as on "Hub too old", what
    /// happened and what to do. `asked`: the owner asked for it (serial `safe-mode next`), so
    /// nothing went wrong.
    Safe { asked: bool },
    /// "Update?" (design round 10, moment 1, variant B): the card in its "your turn" colours with
    /// the pills Later and Update ([`Ask`]; [`crate::update::ask`]).
    Question(Ask),
    /// "Plug me in": the Yes was given below the power rule; the update starts on the cable.
    /// `to`: the version; `percent`: the battery's, when known.
    PlugIn { to: String, percent: Option<u8> },
    /// A firmware update over the air (round 10, P2): the shrimp fills, "42 %", from → to.
    Updating(Progress),
    /// Every byte is in and the image is checked: "Checking", every part lit.
    Checking(Progress),
    /// The image is written and checked: "Restarting", the shrimp whole, "Back in a moment".
    /// The next boot's card is the ordinary one.
    Restarting { from: String, to: String },
    /// "Went back" or "Stopped" (design round 10, moment 4; [`crate::update::after`]): black,
    /// the orange shrimp with the warning badge, the word, the reason, "Still on <version>".
    /// Until a press or a tap.
    Told(Told),
    /// "Older hub" (design round 10, moment 5, H1; `R10Hub`): the hub keeps this shrimp on the
    /// lifeline. Black, the orange shrimp with the warning badge, the word, the way out, the
    /// versions; the outlined pill "Go back" under the right button when the hub has firmware to
    /// go back to ([`HubOlder`], from `crate::update::lifeline::Older`). It stands.
    Older(HubOlder),
}

/// What the "Older hub" card says ([`Card::Older`]).
#[derive(Clone, Debug, PartialEq)]
pub struct HubOlder {
    /// "Older hub" ("Older shrimp" for a shrimp older than its hub).
    pub word: String,
    /// "Update your hub", or the hub's words when it turned the Yes down.
    pub line: String,
    /// "hub 0.2.0 · shrimp 0.3.0", or "no way back to 0.2.0" below the floor (dim).
    pub versions: String,
    /// The pill "Go back" under the right button: there is a way back.
    pub pill: bool,
}

impl HubOlder {
    pub fn of(o: &crate::update::lifeline::Older) -> HubOlder {
        HubOlder {
            word: o.word().into(),
            line: o.detail(),
            versions: o.versions(),
            pill: o.back.is_some(),
        }
    }
}

/// The pill's word on the "Older hub" card.
pub const GO_BACK: &str = "Go back";

/// What "Went back" and "Stopped" say (from `crate::update::after`).
pub use crate::update::after::{Told, Word};

/// What "Update?" says and how its pills stand ([`Card::Question`]).
#[derive(Clone, Debug, PartialEq)]
pub struct Ask {
    /// The version offered ("0.3.0"): the first line reads "OpenShrimp 0.3.0".
    pub version: String,
    /// What the Yes covers ("this shrimp", "starts once plugged in"), the second line.
    pub covers: String,
    /// A hold under way: the pill it picks and how far it has filled (0…100).
    pub fill: Option<(Choice, u8)>,
    /// Answered: the chosen pill wears its check ([`crate::update::ask::GOT_IT_MS`]).
    pub chosen: Option<Choice>,
}

/// An update's progress ([`Card::Updating`], [`Card::Checking`]).
#[derive(Clone, Debug, PartialEq)]
pub struct Progress {
    /// 0…100: the parts of the shrimp lit ([`lit_parts`]) and the word.
    pub percent: u8,
    pub from: String,
    pub to: String,
    /// The second line.
    pub under: Under,
}

/// The progress card's second line.
#[derive(Clone, Debug, PartialEq)]
pub enum Under {
    /// On USB power: "Keep me plugged in", dim.
    Plugged,
    /// On the battery: "Leave me on", dim.
    Battery,
    /// A press or a tap came: "Buttons pause for now" in white, [`PAUSED_MS`].
    Paused,
    /// The link is down: "Waiting for <hub>" in white.
    Waiting(String),
}

/// "Buttons pause for now" stays this long after a press or a tap on the progress card.
pub const PAUSED_MS: Ms = 2_000;

/// The pills of "Update?" (from `crate::update::ask`).
pub use crate::update::ask::Choice;

/// How many of the shrimp's eight parts are lit at `percent`: one per 12.5 % (`R10Build`).
pub fn lit_parts(percent: u8) -> u8 {
    ((percent.min(100) as u16 * 8) / 100) as u8
}

/// The shrimp's eight parts, from the head (with its antennae) to the tail fan.
pub const GAUGE: [GlyphId; 8] = [
    GlyphId::ShrimpGauge1,
    GlyphId::ShrimpGauge2,
    GlyphId::ShrimpGauge3,
    GlyphId::ShrimpGauge4,
    GlyphId::ShrimpGauge5,
    GlyphId::ShrimpGauge6,
    GlyphId::ShrimpGauge7,
    GlyphId::ShrimpGauge8,
];

/// Safe mode's way out, on its card: [`crate::boot::Leave`].
pub const SAFE_LEAVE: &str = "Hold left + right to retry";

impl Card {
    /// Full orange with a black shrimp: it is the person's turn.
    pub fn yours(&self) -> bool {
        matches!(self, Card::NotSetUp | Card::ReadyToPair | Card::Question(_))
    }

    /// One of an update's own cards (design round 10): drawn by [`push_update`].
    pub fn update(&self) -> bool {
        matches!(
            self,
            Card::Question(_)
                | Card::PlugIn { .. }
                | Card::Updating(_)
                | Card::Checking(_)
                | Card::Restarting { .. }
                | Card::Told(_)
                | Card::Older(_)
        )
    }

    /// The lit dots (0: none drawn).
    pub fn dots(&self) -> u8 {
        match self {
            Card::Wifi => 1,
            Card::Connecting(_) => 2,
            Card::Connected(_) => 3,
            _ => 0,
        }
    }

    /// The card's two lines (empty: none), as drawn: the hub's name only where it fits.
    pub fn lines(&self, m: &dyn Measure) -> (String, String) {
        let (a, b): (String, &str) = match self {
            Card::Boot => (String::new(), ""),
            Card::Wifi => ("Joining Wi-Fi".into(), ""),
            Card::Connecting(hub) => {
                let named = hub
                    .as_deref()
                    .map(|h| format!("Connecting to {h}"))
                    .filter(|s| width(m, s, 16.0, 500) <= LINE_WIDTH);
                (named.unwrap_or_else(|| "Connecting to the hub".into()), "")
            }
            Card::Connected(None) => ("Connected".into(), ""),
            Card::Connected(Some(v)) => {
                let named = format!("Connected · {v}");
                let fits = width(m, &named, 16.0, 500) <= LINE_WIDTH;
                (if fits { named } else { "Connected".into() }, "")
            }
            Card::NotSetUp => ("Set me up over USB".into(), "openshrimp device setup"),
            Card::ReadyToPair => ("Ready to pair".into(), "openshrimp device pair"),
            Card::Asleep(Some(t)) => (format!("No hub since {t}"), ""),
            Card::Asleep(None) => ("No hub".into(), ""),
            Card::TooOld => ("Hub too old".into(), "Update your hub"),
            Card::LowBattery => ("Plug me in".into(), "Too low to start"),
            Card::Safe { asked: false } => ("Something failed".into(), SAFE_LEAVE),
            Card::Safe { asked: true } => ("Safe mode".into(), SAFE_LEAVE),
            // An update's cards say more than two lines: [`push_update`].
            Card::Question(a) => return (question_line(m, &a.version), a.covers.clone()),
            Card::PlugIn { to, .. } => (format!("to update to {to}"), ""),
            Card::Updating(p) | Card::Checking(p) => (format!("{} to {}", p.from, p.to), ""),
            Card::Restarting { from, to } => (format!("{from} to {to}"), "Back in a moment"),
            Card::Told(t) => return (t.line.clone(), format!("Still on {}", t.still)),
            Card::Older(o) => return (o.line.clone(), o.versions.clone()),
        };
        (a, b.into())
    }
}

/// The title card as a whole screen.
pub fn card(c: &Card, m: &dyn Measure) -> DisplayList {
    screen(|l| push_card(l, c, m))
}

/// The title card's commands, inside the screen's clip (an underlay: [`insert_under`]).
pub fn push_card(l: &mut DisplayList, c: &Card, m: &dyn Measure) {
    if c.update() {
        push_update(l, c, m);
        return;
    }
    let yours = c.yours();
    let (fg, eye) = if yours { (K, O) } else { (O, K) };
    if yours {
        fill(l, 0.0, 0.0, 240.0, 240.0, 0.0, O);
    }
    let (mx, my) = (MARK_X, MARK_TOP);
    match c {
        Card::Asleep(_) => {
            glyph(l, GlyphId::Shrimp, mx, my, MARK, [DIM, DIM, DIM]);
            glyph(l, GlyphId::ShrimpEyeAsleep, mx, my, MARK, [K, K, K]);
            // The "z z" of the grid's idle shrimp, up to the right (its 100-unit box).
            let k = MARK / 100.0;
            let at = |x: f32, y: f32| (mx + x * k, my + y * k);
            let w = 3.2 * k;
            for z in [
                [(80.0, 2.0), (92.0, 2.0), (80.0, 15.0), (92.0, 15.0)],
                [(99.0, -13.0), (107.0, -13.0), (99.0, -4.0), (107.0, -4.0)],
            ] {
                for s in z.windows(2) {
                    let (a, b) = (at(s[0].0, s[0].1), at(s[1].0, s[1].1));
                    segment(l, a, b, w, DIM);
                }
            }
        }
        Card::LowBattery => {
            glyph(l, GlyphId::Battery, mx, my, MARK, [W, W, W]);
            // The level: almost empty (6 %), inside the outline (the glyph's 24 grid).
            let k = MARK / 24.0;
            fill(l, mx + 5.0 * k, my + 9.2 * k, 1.6 * k, 5.6 * k, 0.9 * k, W);
        }
        _ => {
            glyph(l, GlyphId::Shrimp, mx, my, MARK, [fg, fg, fg]);
            glyph(l, GlyphId::ShrimpEyeOpen, mx, my, MARK, [eye, eye, eye]);
            if matches!(c, Card::TooOld | Card::Safe { .. }) {
                push_warning(l);
            }
        }
    }
    let word = if yours { K } else { W };
    centred(l, m, "ShrimpOS", WORD_TOP, 36.0, 38.0, 700, word);
    let (a, b) = c.lines(m);
    match c {
        Card::NotSetUp | Card::ReadyToPair => {
            centred(l, m, &a, LINE1_TOP, 17.0, 22.0, 600, K);
            centred(l, m, &b, LINE2_TOP, 14.0, 18.0, 600, K);
        }
        Card::TooOld | Card::LowBattery | Card::Safe { .. } => {
            centred(l, m, &a, LINE1_TOP, 17.0, 22.0, 600, W);
            centred(l, m, &b, LINE2_TOP, 14.0, 18.0, 500, DIM);
        }
        _ if !a.is_empty() => {
            let c1 = if matches!(c, Card::Connected(_)) {
                W
            } else {
                DIM
            };
            centred(l, m, &a, LINE1_TOP, 16.0, 22.0, 500, c1);
        }
        _ => {}
    }
    let on = c.dots();
    if on > 0 {
        for i in 0..3u8 {
            let x = 100.0 + i as f32 * 16.0;
            fill(l, x, DOTS_TOP, 8.0, 8.0, 4.0, if i < on { W } else { OFF });
        }
    }
}

// ---------------------------------------------------------------------------------------------
// An update's cards (design round 10, `R10Build` part 1)

/// The pills of "Update?": 28 high, their top at 6, centred under the left and the right
/// button, as wide as their word plus 24 (56 at least, 86 at most).
const PILL_TOP: f32 = 6.0;
const PILL_H: f32 = 28.0;
const PILL_BORDER: f32 = 2.0;
const PILL_MIN: f32 = 56.0;
const PILL_MAX: f32 = 86.0;
/// The chosen pill grows this much towards the middle, its outer edge staying.
const PILL_GROWS: f32 = 21.0;
/// The check before the chosen pill's word, and the gap after it.
const CHECK: f32 = 17.0;
const CHECK_GAP: f32 = 4.0;
/// The arrow between two versions: 18 × 11, a stroke of 2.4, 7 from each number.
const ARROW_W: f32 = 18.0;
const ARROW_H: f32 = 11.0;
const ARROW_STROKE: f32 = 2.4;
const ARROW_GAP: f32 = 7.0;
/// The pill and the colour of a part not lit, on orange and on black.
const TRACK_ON_ORANGE: Color = color::TRACK_ON_ORANGE;
const UNLIT: Color = color::ORANGE_HALF;

/// The pills' words.
pub const LATER: &str = "Later";
pub const UPDATE: &str = "Update";

/// "OpenShrimp <version>" where it fits the line, else the version alone.
pub fn question_line(m: &dyn Measure, version: &str) -> String {
    fit(
        m,
        &format!("OpenShrimp {version}"),
        version,
        17.0,
        600,
        LINE_WIDTH,
    )
}

/// The progress card's second line, as said, and whether it is white (else dim).
pub fn under_line(m: &dyn Measure, u: &Under) -> (String, bool) {
    match u {
        Under::Plugged => ("Keep me plugged in".into(), false),
        Under::Battery => ("Leave me on".into(), false),
        Under::Paused => ("Buttons pause for now".into(), true),
        Under::Waiting(hub) => (
            fit(
                m,
                &format!("Waiting for {hub}"),
                "Waiting for the hub",
                14.0,
                500,
                LINE_WIDTH,
            ),
            true,
        ),
    }
}

/// The pill's box under button `i` (0: left, 1: right) for its word `w` wide: (x, width).
fn pill_box(i: usize, word: f32, grown: bool) -> (f32, f32) {
    let w = (word + 24.0).clamp(PILL_MIN, PILL_MAX) + if grown { PILL_GROWS } else { 0.0 };
    let base = (word + 24.0).clamp(PILL_MIN, PILL_MAX);
    let centre = if i == 0 { 60.0 } else { 180.0 };
    // The outer edge stays where the pill's own box has it; it grows towards the middle.
    let x = if i == 0 {
        centre - base / 2.0
    } else {
        centre + base / 2.0 - w
    };
    (x, w)
}

/// The hit area of each pill, in the top band (`R10Build`: "each pill answers from its half of
/// the top band, 120 × 46"): [`crate::update::ask::Choice::at`].
fn push_pills(l: &mut DisplayList, a: &Ask, m: &dyn Measure) {
    let words = [LATER, UPDATE];
    for (i, word) in words.iter().enumerate() {
        let choice = Choice::of_option(i as u8);
        let ww = width(m, word, 17.0, 600);
        let chosen = a.chosen == Some(choice);
        let other_chosen = a.chosen.is_some() && !chosen;
        let held = a.fill.filter(|(c, _)| *c == choice);
        let other_held = a.fill.is_some() && held.is_none();
        let (x, w) = pill_box(i, ww, chosen);
        let (y, h, r) = (PILL_TOP, PILL_H, PILL_H / 2.0);
        let ty = y + (h - 21.0) / 2.0;
        if chosen {
            // Got it: filled, the check before its word.
            fill(l, x, y, w, h, r, K);
            let total = CHECK + CHECK_GAP + ww;
            let x0 = x + (w - total) / 2.0;
            glyph(
                l,
                GlyphId::MarkCheck,
                x0,
                y + (h - CHECK) / 2.0,
                CHECK,
                [O, O, O],
            );
            text(
                l,
                m,
                word,
                x0 + CHECK + CHECK_GAP,
                ty,
                17.0,
                21.0,
                600,
                O,
                0.0,
            );
        } else if other_chosen || other_held {
            // The other one dims to the surface's off colour.
            stroke(l, x, y, w, h, r, PILL_BORDER, TRACK_ON_ORANGE);
            text(
                l,
                m,
                word,
                x + w / 2.0,
                ty,
                17.0,
                21.0,
                600,
                TRACK_ON_ORANGE,
                0.5,
            );
        } else if let Some((_, p)) = held {
            // The hold picks it: an outline that fills from the held button's side, its word
            // inverting where the fill has passed.
            stroke(l, x, y, w, h, r, PILL_BORDER, K);
            text(l, m, word, x + w / 2.0, ty, 17.0, 21.0, 600, K, 0.5);
            let fw = w * (p.min(100) as f32 / 100.0);
            if fw > 0.0 {
                let fx0 = if i == 0 { x } else { x + w - fw };
                l.cmds.push(Cmd::Clip {
                    rect: PxRect::from_units(x, y, w, h),
                    radii: [to_fx(r, SCALE); 4],
                });
                l.cmds.push(Cmd::Clip {
                    rect: PxRect::from_units(fx0, y, fw, h),
                    radii: [0; 4],
                });
                fill(l, x, y, w, h, r, K);
                text(l, m, word, x + w / 2.0, ty, 17.0, 21.0, 600, O, 0.5);
                l.cmds.push(Cmd::Unclip);
                l.cmds.push(Cmd::Unclip);
            }
        } else if i == 0 {
            // Later: outlined.
            stroke(l, x, y, w, h, r, PILL_BORDER, K);
            text(l, m, word, x + w / 2.0, ty, 17.0, 21.0, 600, K, 0.5);
        } else {
            // Update: filled.
            fill(l, x, y, w, h, r, K);
            text(l, m, word, x + w / 2.0, ty, 17.0, 21.0, 600, O, 0.5);
        }
    }
}

/// The shrimp as the gauge: `lit` of its eight parts orange from the head, the rest in the
/// orange at half; the eye black.
fn push_gauge(l: &mut DisplayList, lit: u8) {
    for (i, g) in GAUGE.iter().enumerate() {
        let c = if (i as u8) < lit { O } else { UNLIT };
        glyph(l, *g, MARK_X, MARK_TOP, MARK, [c, c, c]);
    }
    glyph(l, GlyphId::ShrimpEyeOpen, MARK_X, MARK_TOP, MARK, [K, K, K]);
}

/// "from → to", centred at `top`: 17 / 22 weight 600 where it fits, else 14 / 18 weight 500,
/// else the arrow and `to` alone. The arrow is a shape.
fn push_from_to(l: &mut DisplayList, m: &dyn Measure, from: &str, to: &str, top: f32) {
    let arrow = ARROW_GAP + ARROW_W + ARROW_GAP;
    let (size, lh, weight, from) = [(17.0, 22.0, 600), (14.0, 18.0, 500)]
        .into_iter()
        .find(|&(s, _, w)| width(m, from, s, w) + arrow + width(m, to, s, w) <= LINE_WIDTH)
        .map_or((14.0, 18.0, 500, ""), |(s, h, w)| (s, h, w, from));
    let wa = width(m, from, size, weight);
    let wb = width(m, to, size, weight);
    let total = if from.is_empty() {
        ARROW_W + ARROW_GAP + wb
    } else {
        wa + arrow + wb
    };
    let mut x = 120.0 - total / 2.0;
    if !from.is_empty() {
        text(l, m, from, x, top, size, lh, weight, W, 0.0);
        x += wa + ARROW_GAP;
    }
    let ay = top + (lh - ARROW_H) / 2.0;
    let mid = ay + ARROW_H / 2.0;
    let half = ARROW_STROKE / 2.0;
    segment(
        l,
        (x + half, mid),
        (x + ARROW_W - 2.0 * half, mid),
        ARROW_STROKE,
        W,
    );
    let tip = (x + ARROW_W - half, mid);
    segment(l, (tip.0 - ARROW_H / 2.0, ay + half), tip, ARROW_STROKE, W);
    segment(
        l,
        (tip.0 - ARROW_H / 2.0, ay + ARROW_H - half),
        tip,
        ARROW_STROKE,
        W,
    );
    text(
        l,
        m,
        to,
        x + ARROW_W + ARROW_GAP,
        top,
        size,
        lh,
        weight,
        W,
        0.0,
    );
}

/// An update's card (design round 10): the question on orange; "Plug me in", progress,
/// "Checking" and "Restarting" on black. The title card's grid: the mark (88) at (76, 32), the
/// word (36 / 38) at 126, the lines at 168 and 190.
pub fn push_update(l: &mut DisplayList, c: &Card, m: &dyn Measure) {
    match c {
        Card::Question(a) => {
            fill(l, 0.0, 0.0, 240.0, 240.0, 0.0, O);
            glyph(l, GlyphId::Shrimp, MARK_X, MARK_TOP, MARK, [K, K, K]);
            glyph(l, GlyphId::ShrimpEyeOpen, MARK_X, MARK_TOP, MARK, [O, O, O]);
            centred(l, m, "Update?", WORD_TOP, 36.0, 38.0, 700, K);
            let first = question_line(m, &a.version);
            centred(l, m, &first, LINE1_TOP, 17.0, 22.0, 600, K);
            let covers = fit(m, &a.covers, "", 14.0, 500, LINE_WIDTH);
            centred(l, m, &covers, LINE2_TOP, 14.0, 18.0, 500, K);
            push_pills(l, a, m);
        }
        Card::PlugIn { to, percent } => {
            glyph(l, GlyphId::Battery, MARK_X, MARK_TOP, MARK, [W, W, W]);
            // The level inside the outline (the glyph's 24 grid: 4.7 to 17.6 wide inside),
            // at least a sliver.
            let k = MARK / 24.0;
            let p = percent.unwrap_or(0).min(100) as f32 / 100.0;
            let lw = (12.9 * p).max(1.6);
            fill(
                l,
                MARK_X + 4.7 * k,
                MARK_TOP + 9.2 * k,
                lw * k,
                5.6 * k,
                0.9 * k,
                W,
            );
            centred(l, m, "Plug me in", WORD_TOP, 36.0, 38.0, 700, W);
            let first = fit(
                m,
                &format!("to update to {to}"),
                "to update",
                17.0,
                600,
                LINE_WIDTH,
            );
            centred(l, m, &first, LINE1_TOP, 17.0, 22.0, 600, W);
            let second = match percent {
                Some(p) => format!("{p} % · it starts above 50 %"),
                None => "it starts above 50 %".into(),
            };
            centred(l, m, &second, LINE2_TOP, 14.0, 18.0, 500, DIM);
        }
        Card::Updating(p) | Card::Checking(p) => {
            let checking = matches!(c, Card::Checking(_));
            push_gauge(l, if checking { 8 } else { lit_parts(p.percent) });
            let word = if checking {
                "Checking".into()
            } else {
                format!("{} %", p.percent.min(100))
            };
            centred(l, m, &word, WORD_TOP, 36.0, 38.0, 700, W);
            push_from_to(l, m, &p.from, &p.to, LINE1_TOP);
            let (line, white) = under_line(m, &p.under);
            centred(
                l,
                m,
                &line,
                LINE2_TOP,
                14.0,
                18.0,
                500,
                if white { W } else { DIM },
            );
        }
        Card::Restarting { from, to } => {
            glyph(l, GlyphId::Shrimp, MARK_X, MARK_TOP, MARK, [O, O, O]);
            glyph(l, GlyphId::ShrimpEyeOpen, MARK_X, MARK_TOP, MARK, [K, K, K]);
            centred(l, m, "Restarting", WORD_TOP, 36.0, 38.0, 700, W);
            push_from_to(l, m, from, to, LINE1_TOP);
            centred(l, m, "Back in a moment", LINE2_TOP, 14.0, 18.0, 500, DIM);
        }
        Card::Told(t) => {
            glyph(l, GlyphId::Shrimp, MARK_X, MARK_TOP, MARK, [O, O, O]);
            glyph(l, GlyphId::ShrimpEyeOpen, MARK_X, MARK_TOP, MARK, [K, K, K]);
            push_warning(l);
            centred(l, m, t.word.text(), WORD_TOP, 36.0, 38.0, 700, W);
            let line = fit(m, &t.line, &t.short, 17.0, 600, LINE_WIDTH);
            centred(l, m, &line, LINE1_TOP, 17.0, 22.0, 600, W);
            let still = fit(
                m,
                &format!("Still on {}", t.still),
                "",
                14.0,
                500,
                LINE_WIDTH,
            );
            centred(l, m, &still, LINE2_TOP, 14.0, 18.0, 500, DIM);
        }
        Card::Older(o) => {
            glyph(l, GlyphId::Shrimp, MARK_X, MARK_TOP, MARK, [O, O, O]);
            glyph(l, GlyphId::ShrimpEyeOpen, MARK_X, MARK_TOP, MARK, [K, K, K]);
            push_warning(l);
            centred(l, m, &o.word, WORD_TOP, 36.0, 38.0, 700, W);
            let line = fit(m, &o.line, "", 17.0, 600, LINE_WIDTH);
            centred(l, m, &line, LINE1_TOP, 17.0, 22.0, 600, W);
            let versions = fit(m, &o.versions, "", 14.0, 500, LINE_WIDTH);
            centred(l, m, &versions, LINE2_TOP, 14.0, 18.0, 500, DIM);
            if o.pill {
                // Outlined, under the right button, where "Update?" has its Update.
                let ww = width(m, GO_BACK, 17.0, 600);
                let (x, w) = pill_box(1, ww, false);
                let (y, h, r) = (PILL_TOP, PILL_H, PILL_H / 2.0);
                stroke(l, x, y, w, h, r, PILL_BORDER, W);
                text(
                    l,
                    m,
                    GO_BACK,
                    x + w / 2.0,
                    y + (h - 21.0) / 2.0,
                    17.0,
                    21.0,
                    600,
                    W,
                    0.5,
                );
            }
        }
        _ => {}
    }
}

/// The warning badge at the mark's lower right (39, its ring 6/48 more), as on "Hub too old".
fn push_warning(l: &mut DisplayList) {
    let b = 49.0; // 39 and its ring (48.75), at a size baked whole
    glyph(
        l,
        GlyphId::BadgeWarning,
        MARK_X + MARK + 19.0 - b,
        MARK_TOP + MARK + 3.0 - b,
        b,
        [K, W, K],
    );
}

/// A rounded rectangle's outline, `w` wide, inside its box.
#[allow(clippy::too_many_arguments)]
fn stroke(l: &mut DisplayList, x: f32, y: f32, bw: f32, bh: f32, r: f32, w: f32, color: Color) {
    l.cmds.push(Cmd::Stroke {
        rect: PxRect::from_units(x, y, bw, bh),
        radius: to_fx(r, SCALE),
        width: to_fx(w, SCALE),
        color,
        alpha: 255,
    });
}

// ---------------------------------------------------------------------------------------------
// Pairing

/// A QR code: `n` × `n` modules, row-major, most significant bit first.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Qr {
    pub n: u16,
    pub bits: Vec<u8>,
}

/// The QR code's version and the modules it has (ADR 0010: the pairing address is 90 bytes).
pub const QR_VERSION: u8 = 6;
pub const QR_MODULES: u16 = 17 + 4 * QR_VERSION as u16;

impl Qr {
    /// `text` as a QR code of version 6 at level M (byte mode, the mask by the standard's
    /// penalty), as `R7Build` draws it; None if it does not fit (more than 106 bytes).
    pub fn encode(text: &str) -> Option<Qr> {
        use qrcodegen_no_heap::{QrCode, QrCodeEcc, Version};
        let v = Version::new(QR_VERSION);
        let mut data = [0u8; Version::new(QR_VERSION).buffer_len()];
        let mut out = [0u8; Version::new(QR_VERSION).buffer_len()];
        let bytes = text.as_bytes();
        if bytes.len() > data.len() {
            return None;
        }
        data[..bytes.len()].copy_from_slice(bytes);
        let q = QrCode::encode_binary(
            &mut data,
            bytes.len(),
            &mut out,
            QrCodeEcc::Medium,
            v,
            v,
            None,
            false,
        )
        .ok()?;
        let n = q.size() as u16;
        let mut bits = alloc::vec![0u8; (n as usize * n as usize).div_ceil(8)];
        for y in 0..n as i32 {
            for x in 0..n as i32 {
                if q.get_module(x, y) {
                    let i = (y * n as i32 + x) as usize;
                    bits[i / 8] |= 0x80 >> (i % 8);
                }
            }
        }
        Some(Qr { n, bits })
    }

    /// Whether the module at (`x`, `y`) is dark.
    pub fn get(&self, x: u16, y: u16) -> bool {
        let i = y as usize * self.n as usize + x as usize;
        self.bits
            .get(i / 8)
            .is_some_and(|b| b & (0x80 >> (i % 8)) != 0)
    }
}

/// The pairing moment's screens (`R7Pair`, `R7Build` part 2).
#[derive(Clone, Debug, PartialEq)]
pub enum Pair {
    /// P2: the QR code over the six digits; `right`: the hub's name, or "2 of 3" after a wrong
    /// code.
    Code {
        code: [u8; 6],
        right: String,
        qr: Qr,
    },
    /// The QR code alone, larger (a tap on it, or the middle button).
    Large(Qr),
    /// "Checking the code", the hub's name in the byline.
    Checking(String),
    /// "Wrong code": the try that failed (1…3).
    Wrong(u8),
    /// "Pairing paused · Press or tap to retry" (three wrong codes).
    Paused,
    /// The celebration: confetti, the check, "Paired · with <hub>".
    Paired(String),
    /// A paired shrimp whose hub answers with another key: the hub's name.
    CantVerify(String),
}

/// The code as shown: `481 516`.
pub fn spaced(code: &[u8; 6]) -> String {
    let d = |c: u8| if c.is_ascii_digit() { c as char } else { '0' };
    let mut s = String::with_capacity(7);
    for (i, c) in code.iter().enumerate() {
        if i == 3 {
            s.push(' ');
        }
        s.push(d(*c));
    }
    s
}

/// The byline's right side on the code screen: the hub's name, or the try under way after a
/// wrong code ("2 of 3").
pub fn code_right(hub: &str, failures: u8) -> String {
    if failures == 0 {
        String::from(hub)
    } else {
        format!("{} of 3", failures + 1)
    }
}

/// The QR code's place on the code screen and alone (units): the left, the top, a module.
pub const QR_AT: (f32, f32, f32) = (58.5, 12.5, 3.0);
pub const QR_LARGE_AT: (f32, f32, f32) = (38.0, 38.0, 4.0);
/// The code screen's white pane (its height): a tap on it shows the code larger.
pub const QR_PANE_H: f32 = 148.0;

/// A pairing screen as a whole screen.
pub fn pair(p: &Pair, m: &dyn Measure) -> DisplayList {
    screen(|l| push_pair(l, p, m))
}

/// A pairing screen's commands, inside the screen's clip.
pub fn push_pair(l: &mut DisplayList, p: &Pair, m: &dyn Measure) {
    match p {
        Pair::Code { code, right, qr } => {
            fill(l, 0.0, 0.0, 240.0, QR_PANE_H, 0.0, W);
            bits(l, qr, QR_AT);
            // The byline: the device's icon at 22, "Pair", the hub's name (or the count).
            let y = 159.0;
            glyph(l, GlyphId::KindDevice, 30.0, y, 22.0, [W, K, K]);
            text(l, m, "Pair", 61.0, y + 1.5, 15.0, 19.0, 600, W, 0.0);
            let room = 210.0 - 61.0 - width(m, "Pair", 15.0, 600) - 8.0;
            let right = fit(m, right, "your hub", 14.0, 500, room);
            text(l, m, &right, 210.0, y + 2.0, 14.0, 18.0, 500, DIM, 1.0);
            text(l, m, &spaced(code), 30.0, 183.0, 40.0, 42.0, 700, W, 0.0);
        }
        Pair::Large(qr) => {
            fill(l, 0.0, 0.0, 240.0, 240.0, 0.0, W);
            bits(l, qr, QR_LARGE_AT);
        }
        Pair::Checking(hub) => {
            let y = 54.0;
            glyph(l, GlyphId::KindDevice, 30.0, y, 22.0, [W, K, K]);
            text(l, m, "Pair", 61.0, y + 1.5, 15.0, 19.0, 600, W, 0.0);
            let room = 210.0 - 61.0 - width(m, "Pair", 15.0, 600) - 8.0;
            let hub = fit(m, hub, "your hub", 14.0, 500, room);
            text(l, m, &hub, 210.0, y + 2.0, 14.0, 18.0, 500, DIM, 1.0);
            text(l, m, "Checking", 30.0, y + 32.0, 36.0, 38.0, 700, W, 0.0);
            text(l, m, "the code", 30.0, y + 70.0, 36.0, 38.0, 700, W, 0.0);
            for i in 0..3 {
                let c = if i == 1 { W } else { OFF };
                fill(l, 30.0 + i as f32 * 19.0, y + 122.0, 10.0, 10.0, 5.0, c);
            }
        }
        Pair::Wrong(n) => {
            let n = (*n).clamp(1, 3);
            outcome(l, 44.0, Badge::Cross, DIM);
            text(l, m, "Pair", 30.0, 111.0, 15.0, 19.0, 600, W, 0.0);
            text(
                l,
                m,
                &format!("{n} of 3"),
                210.0,
                111.5,
                14.0,
                18.0,
                500,
                DIM,
                1.0,
            );
            text(l, m, "Wrong code", 30.0, 133.0, 36.0, 38.0, 700, W, 0.0);
            let detail = if n < 3 {
                "A new code follows"
            } else {
                "That was the third"
            };
            text(l, m, detail, 30.0, 174.0, 16.0, 22.0, 500, DIM, 0.0);
        }
        Pair::Paused => {
            outcome(l, 30.0, Badge::Cross, DIM);
            text(l, m, "Pair", 30.0, 97.0, 15.0, 19.0, 600, W, 0.0);
            text(l, m, "3 of 3", 210.0, 97.5, 14.0, 18.0, 500, DIM, 1.0);
            text(l, m, "Pairing", 30.0, 119.0, 28.0, 29.0, 700, W, 0.0);
            text(l, m, "paused", 30.0, 148.0, 28.0, 29.0, 700, W, 0.0);
            text(
                l,
                m,
                "Press or tap to retry",
                30.0,
                180.0,
                16.0,
                22.0,
                500,
                DIM,
                0.0,
            );
        }
        Pair::CantVerify(hub) => {
            outcome(l, 30.0, Badge::Warning, W);
            // The hub's name beside "retrying"; a long one alone (the headline says enough).
            let room = 180.0 - width(m, "retrying", 14.0, 500) - 8.0;
            let alone = !hub.is_empty() && width(m, hub, 15.0, 600) > room;
            let hub = fit(
                m,
                hub,
                "Your hub",
                15.0,
                600,
                if alone { 180.0 } else { room },
            );
            text(l, m, &hub, 30.0, 97.0, 15.0, 19.0, 600, W, 0.0);
            if !alone || hub == "Your hub" {
                text(l, m, "retrying", 210.0, 97.5, 14.0, 18.0, 500, DIM, 1.0);
            }
            text(l, m, "Can't verify", 30.0, 119.0, 28.0, 29.0, 700, W, 0.0);
            text(l, m, "the hub", 30.0, 148.0, 28.0, 29.0, 700, W, 0.0);
            // The way out, two steps away: middle (or a tap) opens "This shrimp".
            for (i, c) in [OFF, W, OFF].iter().enumerate() {
                fill(l, 30.0 + i as f32 * 7.0, 191.0, 5.0, 5.0, 2.5, *c);
            }
            text(l, m, "This shrimp", 56.0, 185.0, 14.0, 18.0, 600, W, 0.0);
        }
        Pair::Paired(hub) => push_celebration(l, hub, m),
    }
}

/// The celebration's confetti: (x, y, size, colour, turn in degrees), seven squares, still.
pub const CONFETTI: [(f32, f32, f32, Color, f32); 7] = [
    (44.0, 38.0, 10.0, W, 20.0),
    (182.0, 32.0, 12.0, O, -15.0),
    (200.0, 96.0, 8.0, W, 40.0),
    (28.0, 112.0, 9.0, O, 30.0),
    (114.0, 20.0, 7.0, DIM, 10.0),
    (204.0, 158.0, 7.0, O, 25.0),
    (38.0, 172.0, 6.0, DIM, -20.0),
];

/// "Paired": the confetti, a warm white disc of 64 with a black check, the word, "with <hub>".
/// No shrimp: on the phone it is still saying goodbye.
fn push_celebration(l: &mut DisplayList, hub: &str, m: &dyn Measure) {
    for (x, y, s, c, deg) in CONFETTI {
        let (sin, cos) = turn_sin_cos(deg / 360.0);
        let (cx, cy, h) = (x + s / 2.0, y + s / 2.0, s / 2.0);
        let pts = [(-h, -h), (h, -h), (h, h), (-h, h)]
            .map(|(dx, dy)| px(cx + dx * cos - dy * sin, cy + dx * sin + dy * cos));
        l.cmds.push(Cmd::Quad {
            pts,
            color: c,
            alpha: 255,
        });
    }
    fill(l, 88.0, 52.0, 64.0, 64.0, 32.0, W);
    // The check (markCheck's 24 grid) at 40.5 units, a size the ladder bakes.
    let s = 40.5;
    glyph(
        l,
        GlyphId::MarkCheck,
        120.0 - s / 2.0,
        84.0 - s / 2.0 + 1.0,
        s,
        [K, K, K],
    );
    centred(l, m, "Paired", 126.0, 36.0, 38.0, 700, W);
    let line = format!("with {hub}");
    let line = if width(m, &line, 16.0, 500) <= LINE_WIDTH {
        line
    } else {
        "with your hub".into()
    };
    centred(l, m, &line, 164.0, 16.0, 22.0, 500, DIM);
}

#[derive(Clone, Copy)]
enum Badge {
    Cross,
    Warning,
}

/// The outcome form's icon: the device at 56 from (30, `top`), its badge at the lower right
/// (the large badge, 25 with its ring).
fn outcome(l: &mut DisplayList, top: f32, b: Badge, icon: Color) {
    glyph(l, GlyphId::KindDevice, 30.0, top, 56.0, [icon, K, K]);
    let core = 25.0;
    let ring = core * 60.0 / 48.0;
    let (x, y) = (30.0 + 56.0 + 9.0 - core, top + 56.0 + 7.0 - core);
    let (g, colors) = match b {
        Badge::Cross => (GlyphId::BadgeCross, [K, O, K]),
        Badge::Warning => (GlyphId::BadgeWarning, [K, W, K]),
    };
    let d = (ring - core) / 2.0;
    glyph(l, g, x - d, y - d, ring, colors);
}

// ---------------------------------------------------------------------------------------------
// The hand-over

/// After "Paired": the celebration [`CELEBRATE_MS`] with no shrimp, then the overlay's shrimp
/// rises over it ([`RISE_MS`]), says [`HERE`] for [`HERE_MS`] and sinks; then the hub's scene
/// (its first pane grows over the celebration). Pairing from the command line plays the same.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Handover {
    /// When "Paired" appeared.
    pub at: Ms,
}

impl Handover {
    /// When the shrimp starts to rise, to sink, and is gone.
    pub fn rises(&self) -> Ms {
        self.at + CELEBRATE_MS
    }
    pub fn sinks(&self) -> Ms {
        self.rises() + RISE_MS + HERE_MS
    }
    pub fn ends(&self) -> Ms {
        self.sinks() + RISE_MS
    }

    /// What the overlay shows at `now` (idle: none, or sinking).
    pub fn talk(&self, now: Ms) -> Talk {
        if now >= self.rises() && now < self.sinks() {
            Talk::with_text(TalkState::Reply, HERE)
        } else {
            Talk::idle()
        }
    }

    /// When [`Handover::talk`] changes next, or the hand-over ends.
    pub fn next_at(&self, now: Ms) -> Option<Ms> {
        [self.rises(), self.sinks(), self.ends()]
            .into_iter()
            .find(|t| *t > now)
    }

    pub fn done(&self, now: Ms) -> bool {
        now >= self.ends()
    }
}

// ---------------------------------------------------------------------------------------------
// The empty state

/// Steps round the square: its perimeter over the step.
pub const EMPTY_STEPS: u64 = (4.0 * (EMPTY.to - EMPTY.from) / EMPTY.step) as u64;

/// The step at `ms` on the device's clock (since boot): the seconds over the period, round the
/// square. Nothing is stored; after a sleep the shrimp is somewhere else.
pub fn empty_step(ms: Ms) -> u64 {
    (ms.max(0) / EMPTY_STEP_MS) as u64 % EMPTY_STEPS
}

/// When the step after the one at `ms` begins.
pub fn empty_next_at(ms: Ms) -> Ms {
    (ms.max(0) / EMPTY_STEP_MS + 1) * EMPTY_STEP_MS
}

/// The shrimp's centre at a step: clockwise round the square from its top left corner.
pub fn empty_centre(step: u64) -> (f32, f32) {
    let (a, b) = (EMPTY.from, EMPTY.to);
    let side = b - a;
    let d = (step % EMPTY_STEPS) as f32 * EMPTY.step;
    if d < side {
        (a + d, a)
    } else if d < 2.0 * side {
        (b, a + d - side)
    } else if d < 3.0 * side {
        (b - (d - 2.0 * side), b)
    } else {
        (a, b - (d - 3.0 * side))
    }
}

/// The box a step's shrimp is drawn in (its size, grown by 2 on each side: the 40 to redraw).
pub fn empty_box(step: u64) -> Rect {
    let (x, y) = empty_centre(step);
    let h = EMPTY_SIZE / 2.0 + 2.0;
    Rect {
        x: x - h,
        y: y - h,
        w: 2.0 * h,
        h: 2.0 * h,
    }
}

/// The empty state's shrimp at a step: the heavy cut (as everywhere below 40), the orange at
/// half strength, its eye black.
pub fn push_empty(l: &mut DisplayList, step: u64) {
    let (x, y) = empty_centre(step);
    let s = EMPTY_SIZE;
    glyph(
        l,
        GlyphId::KindAgent,
        x - s / 2.0,
        y - s / 2.0,
        s,
        [EMPTY_COLOR, K, K],
    );
}

// ---------------------------------------------------------------------------------------------
// Underlays and helpers

/// The hub's `scene` with a strip of the device's own (`widget`: "Reconnecting", "Updated to
/// 0.3.0") over its bottom edge, in place of a peek (`R7Splash`, `R10After`). The strip is black
/// unless the pane under it is (`under`: the surface of the lowest pane), then grey, so it stands
/// out.
pub fn with_strip(
    scene: &crate::protocol::Scene,
    widget: &str,
    under: Option<crate::tokens::Surface>,
) -> crate::protocol::Scene {
    use crate::tokens::{Step, Surface};
    let mut scene = scene.clone();
    scene.peek = Some(crate::protocol::ScenePeek {
        widget: widget.into(),
        edge: crate::protocol::Edge::Bottom,
        size: Step::Strip,
        length: Step::Strip.size(),
        surface: if under == Some(Surface::Black) {
            Surface::Grey
        } else {
            Surface::Black
        },
    });
    scene
}

/// A whole screen: the rounded screen clip, black, `body`, the clip closed.
pub fn screen(body: impl FnOnce(&mut DisplayList)) -> DisplayList {
    let mut l = DisplayList::default();
    let s = PxRect::screen();
    l.cmds.push(Cmd::Clip {
        rect: s,
        radii: [to_fx(profile::CANVAS_CORNER_RADIUS, SCALE); 4],
    });
    l.cmds.push(Cmd::Fill {
        rect: s,
        radii: [0; 4],
        color: K,
        alpha: 255,
    });
    body(&mut l);
    l.cmds.push(Cmd::Unclip);
    l
}

/// Puts `under` (commands inside the screen's clip: a card, the celebration, the empty state's
/// shrimp) under a composed frame: after its screen clip and black fill, before its panes. A
/// scene's first pane grows over the splash this way.
pub fn insert_under(l: &mut DisplayList, under: &[Cmd]) {
    let at = match (l.cmds.first(), l.cmds.get(1)) {
        (Some(Cmd::Clip { .. }), Some(Cmd::Fill { .. })) => 2,
        _ => 0,
    };
    l.cmds.splice(at..at, under.iter().cloned());
}

fn px(x: f32, y: f32) -> (i32, i32) {
    (to_fx(x, SCALE), to_fx(y, SCALE))
}

fn fill(l: &mut DisplayList, x: f32, y: f32, w: f32, h: f32, r: f32, color: Color) {
    l.cmds.push(Cmd::Fill {
        rect: PxRect::from_units(x, y, w, h),
        radii: [to_fx(r, SCALE); 4],
        color,
        alpha: 255,
    });
}

fn glyph(l: &mut DisplayList, g: GlyphId, x: f32, y: f32, size: f32, colors: [Color; 3]) {
    l.cmds.push(Cmd::Glyph {
        glyph: g,
        rect: PxRect::from_units(x, y, size, size),
        colors,
        alpha: 255,
    });
}

fn bits(l: &mut DisplayList, qr: &Qr, (x, y, module): (f32, f32, f32)) {
    l.cmds.push(Cmd::Bits {
        x: to_fx(x, SCALE),
        y: to_fx(y, SCALE),
        module: to_fx(module, SCALE),
        n: qr.n,
        bits: qr.bits.clone(),
        color: K,
        alpha: 255,
    });
}

/// A straight stroke from `a` to `b`, `w` wide, with square ends (half its width past each).
pub(crate) fn segment(l: &mut DisplayList, a: (f32, f32), b: (f32, f32), w: f32, color: Color) {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let len = sqrt(dx * dx + dy * dy).max(1e-3);
    let (ux, uy) = (dx / len * w / 2.0, dy / len * w / 2.0);
    // The normal, so the four corners run clockwise on screen (y down).
    let (nx, ny) = (-uy, ux);
    let pts = [
        px(a.0 - ux - nx, a.1 - uy - ny),
        px(b.0 + ux - nx, b.1 + uy - ny),
        px(b.0 + ux + nx, b.1 + uy + ny),
        px(a.0 - ux + nx, a.1 - uy + ny),
    ];
    l.cmds.push(Cmd::Quad {
        pts,
        color,
        alpha: 255,
    });
}

/// A square root for drawing (no_std has none): Newton from a power of two, close to f32's.
fn sqrt(v: f32) -> f32 {
    if v <= 0.0 {
        return 0.0;
    }
    let mut x = if v > 1.0 { v / 2.0 } else { 1.0 };
    for _ in 0..24 {
        x = 0.5 * (x + v / x);
    }
    x
}

fn style(size: f32, weight: u16) -> TextStyle {
    TextStyle {
        size,
        weight,
        // Every headline has a tracking of −0.03 em (R7Build).
        letter_spacing: if weight >= 700 && size >= 28.0 {
            -0.03
        } else {
            0.0
        },
    }
}

pub(crate) fn width(m: &dyn Measure, s: &str, size: f32, weight: u16) -> f32 {
    m.width(s, &style(size, weight))
}

/// `s` if it fits `max`, else `instead`.
fn fit(m: &dyn Measure, s: &str, instead: &str, size: f32, weight: u16, max: f32) -> String {
    if !s.is_empty() && width(m, s, size, weight) <= max {
        s.into()
    } else {
        instead.into()
    }
}

/// A line of text with its box's top at `y`: `x` is its left edge (`align` 0), its centre (0.5)
/// or its right edge (1).
#[allow(clippy::too_many_arguments)]
fn text(
    l: &mut DisplayList,
    m: &dyn Measure,
    s: &str,
    x: f32,
    y: f32,
    size: f32,
    line_height: f32,
    weight: u16,
    color: Color,
    align: f32,
) {
    if s.is_empty() {
        return;
    }
    let st = style(size, weight);
    let w = m.width(s, &st);
    let x = x - w * align;
    let t = TextLine {
        x,
        y,
        w,
        line_height,
        size,
        weight,
        letter_spacing: st.letter_spacing,
        color,
        text: s.into(),
        align: 0.0,
    };
    l.push_text(&t, x, y, 1.0, color, 255);
}

#[allow(clippy::too_many_arguments)]
fn centred(
    l: &mut DisplayList,
    m: &dyn Measure,
    s: &str,
    y: f32,
    size: f32,
    line_height: f32,
    weight: u16,
    color: Color,
) {
    text(l, m, s, 120.0, y, size, line_height, weight, color, 0.5);
}

#[cfg(test)]
mod tests;
