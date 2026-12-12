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
/// An update's bar: below the second line (which the dots' place would cut through).
const BAR_TOP: f32 = 214.0;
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
    Connected,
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
    /// A firmware update over the air (ADR 0015, section 6): "Updating 42 %", from → to under it
    /// (`shrimp_core::update::device::from_to`), the progress as a bar in the dots' place. A
    /// plain screen; the design round (epic #174's task 6) restyles it.
    Updating { percent: u8, from_to: String },
    /// The image is written and checked: "Restarting", the bar full. The next boot's card is
    /// the ordinary one.
    Restarting { from_to: String },
}

/// Safe mode's way out, on its card: [`crate::boot::Leave`].
pub const SAFE_LEAVE: &str = "Hold left + right to retry";

impl Card {
    /// Full orange with a black shrimp: it is the person's turn.
    pub fn yours(&self) -> bool {
        matches!(self, Card::NotSetUp | Card::ReadyToPair)
    }

    /// The lit dots (0: none drawn).
    pub fn dots(&self) -> u8 {
        match self {
            Card::Wifi => 1,
            Card::Connecting(_) => 2,
            Card::Connected => 3,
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
            Card::Connected => ("Connected".into(), ""),
            Card::NotSetUp => ("Set me up over USB".into(), "openshrimp device setup"),
            Card::ReadyToPair => ("Ready to pair".into(), "openshrimp device pair"),
            Card::Asleep(Some(t)) => (format!("No hub since {t}"), ""),
            Card::Asleep(None) => ("No hub".into(), ""),
            Card::TooOld => ("Hub too old".into(), "Update your hub"),
            Card::LowBattery => ("Plug me in".into(), "Too low to start"),
            Card::Safe { asked: false } => ("Something failed".into(), SAFE_LEAVE),
            Card::Safe { asked: true } => ("Safe mode".into(), SAFE_LEAVE),
            Card::Updating { percent, from_to } => {
                let a = format!("Updating {} %", (*percent).min(100));
                return (a, fitting(m, from_to));
            }
            Card::Restarting { from_to } => return ("Restarting".into(), fitting(m, from_to)),
        };
        (a, b.into())
    }
}

/// An update's second line (from → to) where it fits the card, else none.
fn fitting(m: &dyn Measure, s: &str) -> String {
    if width(m, s, 14.0, 500) <= LINE_WIDTH {
        s.into()
    } else {
        String::new()
    }
}

/// The title card as a whole screen.
pub fn card(c: &Card, m: &dyn Measure) -> DisplayList {
    screen(|l| push_card(l, c, m))
}

/// The title card's commands, inside the screen's clip (an underlay: [`insert_under`]).
pub fn push_card(l: &mut DisplayList, c: &Card, m: &dyn Measure) {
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
                // The warning badge (39, its ring 6/48 more), at the mark's lower right.
                let b = 49.0; // 39 and its ring (48.75), at a size baked whole
                glyph(
                    l,
                    GlyphId::BadgeWarning,
                    mx + MARK + 19.0 - b,
                    my + MARK + 3.0 - b,
                    b,
                    [K, W, K],
                );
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
        Card::Updating { .. } | Card::Restarting { .. } => {
            centred(l, m, &a, LINE1_TOP, 16.0, 22.0, 500, W);
            if !b.is_empty() {
                centred(l, m, &b, LINE2_TOP, 14.0, 18.0, 500, DIM);
            }
        }
        _ if !a.is_empty() => {
            let c1 = if *c == Card::Connected { W } else { DIM };
            centred(l, m, &a, LINE1_TOP, 16.0, 22.0, 500, c1);
        }
        _ => {}
    }
    // An update's progress, under the two lines: a bar as wide as the three dots and their gaps
    // (40), the done part warm white on the dots' dim track.
    let progress = match c {
        Card::Updating { percent, .. } => Some((*percent).min(100) as f32 / 100.0),
        Card::Restarting { .. } => Some(1.0),
        _ => None,
    };
    if let Some(p) = progress {
        fill(l, 100.0, BAR_TOP, 40.0, 8.0, 4.0, OFF);
        if p > 0.0 {
            fill(l, 100.0, BAR_TOP, (40.0 * p).max(8.0), 8.0, 4.0, W);
        }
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

fn width(m: &dyn Measure, s: &str, size: f32, weight: u16) -> f32 {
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
