//! The shrimp overlay (#118, epic #101; design round 5's "Stage", boards `R5dStage` and
//! `R5dTalkFlow`): talking with the shrimp. Not a widget: a layer the device draws itself over
//! the scene, from the hub's `talk` state ([`Talk`]), above everything in the widget UI (asks
//! included). The lab's simulator draws the same from the same numbers
//! (`packages/lab/src/sim/overlay.ts`).
//!
//! - **The stage:** the scene underneath keeps playing, dimmed: every colour of its display list
//!   at `Overlay.dim` (half), a second palette rather than a translucent layer ([`dim`]: the
//!   commands change colour, no pixel blends). The assistant's shrimp (112 units, orange) rises
//!   from the bottom edge in `riseMs` and sits `shrimpBelow` under it; the bubble sits above it,
//!   centred, its bottom edge fixed, so a conversation is one bubble whose content changes.
//! - **States** ([`TalkState`]): `listening` (a microphone until the first speech, then the
//!   level of the voice; no tail, the shrimp's wide eye), `thinking` (three dots, one lifting at a time, no tail), `reply`, `approval` (the
//!   question, No / Yes pills at the top edge under the side buttons) and `error` (a short calm
//!   bubble), the last three with a tail: the shrimp speaks.
//! - **Buttons** while it is open ([`Overlay::press`]): listening, left dismisses and middle
//!   sends (`listen-end`); thinking, left dismisses; a reply that ends goes on left and right,
//!   and middle holds it (again: it goes on); a part with more to come turns to the next on
//!   right (design round 8); a reply that awaits goes on left, and middle listens at once; an
//!   approval takes left for No and right for Yes (middle does nothing); an error goes on any
//!   press. Everything else does
//!   nothing: the presses never reach the scene underneath. After the spoken playtest: a middle
//!   press within [`SECOND_PRESS_MS`] of this device's listen opening is a double press's second
//!   one and does nothing, and on a listening this device only shows (another device's, or the
//!   hub's after a reconnect: [`Overlay::own`]) middle listens here, never sends nothing.
//! - **Opening:** a double press of the middle button ([`DoublePress`]: the second press within
//!   `doubleMs` of the first's release); the overlay opens listening at once and says
//!   `listen-start`. The first press of a double press does nothing; a single middle press acts
//!   when the window has passed.
//! - **Listening again:** when the hub turns the exchange this device owns to `listening` (a
//!   reply that awaits, after its time), [`Overlay::hub`] says `listen-start`: the device
//!   captures and streams as after its own double press. A `stop` ends a listen at once (`cap`
//!   and `busy` show the dots until the hub's state follows); the link dropping while it listens
//!   or thinks shows [`LINK_LOST`] ([`Overlay::lost`]).
//! - **Whose exchange** (talk ownership, #100): a hub that says so (`mine` on every `talk`) is
//!   the truth; only an older hub's state is guessed from what this device sent last. Answers
//!   name the hub's revision of what showed (`rev`) when the hub sends one.
//! - **Who owns which timer:** the device owns the short ones: the double press window, closing
//!   a listening overlay after `silenceMs` without speech (only on the device that opened it or
//!   sent last: it says `dismiss`), closing an error bubble after `errorMs` (it says nothing:
//!   the hub closes its own errors too, and one it sent only to this device, a refusal, must not
//!   be answered) and **a reply's clock** (design round 8): the device knows the reply's parts
//!   and is the one that pauses, so it runs the bar and tells a hub that says `paced` when the
//!   reply has been shown (`talk` `shown`) and when a person holds it (`talk` `hold`). The hub
//!   owns the exchange: closing it, turning a reply that awaits to listening (on `shown`, or by
//!   its own generous timer), the approval's time-out.
//! - **Time on screen** ([`show_ms`]): `readMs` (1 s, to find the words) plus `charMs` (70 ms)
//!   a character, never under `minMs` (2 s); in parts, each part its own. A bubble that goes on
//!   by itself carries **the bar** under its text: `barH` high, filling left to right in steps
//!   of `barStepMs`, one segment per part (P2: the bar is the count). When it is full the bubble
//!   closes, turns to the next part, or (a reply that awaits) the hub opens the listen.
//! - **Hold:** a finger on the glass ([`Overlay::finger`]) or the middle button holds the bar;
//!   letting go runs it on with at least `holdLeftMs` left; a held bubble runs on by itself after
//!   `holdMs`. No pause mark (the user's call: it would make the layout jump).
//! - **Long text** ([`fit`]): three lines of 17 in 176 units; else four lines of 15 (the floor);
//!   else parts of three lines of 17 (F2), at most `parts`, each shown once; a part ends where a
//!   sentence ends when the rest still fits the parts that are left, and a last part that cannot
//!   hold the rest ends in " …". The bubble keeps the size of its largest part, the text at its
//!   top, so the bar never moves.
//! - **Icons in a bubble** ([`icon_y`]): centred between the bubble's top edge and its bar, or
//!   its bottom edge when it has none.
//!
//! Cheap on purpose (the C6): after the entrance only the shrimp's eye, the dots (a 46 × 14 box
//! three times a second), the level or a page of text change; the firmware redraws only the
//! rows of the commands that changed ([`push`] draws the same commands in the same order while
//! nothing changes). The dim is a colour change of the scene's commands: the first frame of the
//! overlay and the first after it redraw the scene once, as a cut.

use alloc::string::String;
use alloc::vec::Vec;

use crate::buttons::Button;
use crate::display::{Cmd, DisplayList, PxRect, SCALE};
use crate::font::{Measure, TextStyle};
use crate::frame::{ease, Rect};
use crate::layout::TextLine;
use crate::num::{round, to_fx};
use crate::protocol::{Event, StopReason, Talk, TalkState};
use crate::screen::Cover;
use crate::time::Ms;
use crate::tokens::{color, metrics::OVERLAY as O, profile, Color, GlyphId};
use crate::touch::{Dir, Gesture};

/// The window for the second press of a double press (from the first one's release).
pub const DOUBLE_MS: Ms = O.double_ms as Ms;
/// Listening without speech closes after this long.
pub const SILENCE_MS: Ms = O.silence_ms as Ms;
/// An error bubble closed after this long before design round 8 (the hub's backstop still).
pub const ERROR_MS: Ms = O.error_ms as Ms;
/// An error stays its words' time ([`show_ms`]) with a bar, at least this long (design round 8).
pub const ERROR_MIN_MS: Ms = O.error_min_ms as Ms;
/// The link dropped while it listened or thought: the device waits this long for it (design
/// round 8, the link drop in two steps).
pub const LINK_WAIT_MS: Ms = O.link_wait_ms as Ms;
/// A listen this device holds ends here by itself, speech or not (the device review): the hub
/// caps a listen at 30 s of audio (`stop` `cap`, protocol README, "The cap"); should that
/// `stop` never come (a hub that hangs, a hub without the cap), the device ends the listen
/// 5 s later as the middle press does (`listen-end`, the dots). The microphone never streams
/// longer than this, whatever the room sounds like.
pub const LISTEN_CAP_MS: Ms = 35_000;
/// The hub's cap on a listen (`stop` `cap` at 30 s of audio, protocol README, "The cap"). The
/// device counts it from its own listen's start to show the cut coming ([`CAP_CUE_MS`]).
pub const CAP_MS: Ms = O.cap_ms as Ms;
/// The last stretch before the hub's cap (design round 8, C1): a bar fills under the waves, the
/// same bar every bubble that goes on by itself has, so the person sees the microphone about to
/// close before it cuts the sentence (the spoken playtest: a 30 s sentence was cut with no cue).
pub const CAP_CUE_MS: Ms = O.cap_cue_ms as Ms;
/// The microphone becomes the waves (design round 8, M2): three steps this long, the bars
/// growing out of the middle, then the live level.
pub const GROW_STEP_MS: Ms = O.grow_step_ms as Ms;
/// No speech this long: the microphone goes pale (design round 8, H2), before it closes at
/// [`SILENCE_MS`].
pub const PALE_MS: Ms = O.pale_ms as Ms;
/// A reply with no text is a nod (design round 8, N1): the check, this long.
pub const NOD_MS: Ms = O.nod_ms as Ms;
/// Under the thinking dots after the hub's cap cut the listen (design round 8).
pub const STOPPED: &str = "Stopped at 30 s";
/// An approval answered (design round 8): the chosen pill fills with a check, the other dims,
/// this long; and a new question's pills take no answer for as long.
pub const GOT_MS: Ms = O.got_ms as Ms;
/// What a cut header part or detail line ends with.
pub const CUT: &str = "\u{2026}";
/// A middle press this soon after this device's listen began is the second press of a double
/// press (the person's habit to talk), not a send: nothing that short is a sentence (the hub
/// takes under 300 ms of audio as nothing said). The first press began the listen on a reply
/// that awaits, the second one's release comes up to a press's length after the window.
pub const SECOND_PRESS_MS: Ms = 2 * DOUBLE_MS;
/// The bubble for a `stop` `refused` (the hub's `TALK_REFUSED`, `packages/hub/src/hub.ts`).
pub const STOP_REFUSED: &str = "I can't talk over this link yet.";
/// The bubble for a `stop` `unavailable` (the hub's `voiceOff`, `packages/hub/src/talk.ts`),
/// with [`VOICE_SETUP`] under it.
pub const STOP_UNAVAILABLE: &str = "Voice isn't set up yet.";
/// Where to set voice up: the dim line under [`STOP_UNAVAILABLE`].
pub const VOICE_SETUP: &str = "openshrimp voice setup";
/// The bubble when the link drops while the shrimp listens or thinks (the device's own: the
/// hub is not there to say anything). It waits for the link, [`LINK_WAIT_MS`] at most.
pub const LINK_LOST: &str = "I lost the connection. One moment.";
/// The link came back in time: a reply that awaits, then the microphone opens by itself.
pub const LINK_BACK: &str = "I'm back. Say it again?";
/// The link stayed down: an error that goes by itself.
pub const LINK_DOWN: &str = "Still no connection. Try again later.";
/// The shrimp rises (and sinks) in this long.
pub const RISE_MS: Ms = O.rise_ms as Ms;
/// The thinking dots step this often (four steps: each dot, then a beat with none).
pub const DOT_STEP_MS: Ms = O.dot_step_ms as Ms;
/// A bubble that goes on by itself stays this long to find the words…
pub const READ_MS: Ms = O.read_ms as Ms;
/// …plus this for every character…
pub const CHAR_MS: Ms = O.char_ms as Ms;
/// …and never less than this (design round 8, "Time on screen").
pub const MIN_MS: Ms = O.min_ms as Ms;
/// A reply has at most this many parts (F2: three lines of 17 each).
pub const PARTS: usize = O.parts as usize;
/// The bar steps this often (linear).
pub const BAR_STEP_MS: Ms = O.bar_step_ms as Ms;
/// A held bubble runs on by itself after this long…
pub const HOLD_MS: Ms = O.hold_ms as Ms;
/// …and letting go leaves it at least this long.
pub const HOLD_LEFT_MS: Ms = O.hold_left_ms as Ms;
/// A hold is told to the hub once it has lasted a tap's length (a tap holds for a moment too).
pub const HOLD_SAID_MS: Ms = crate::touch::TAP_MS;
/// While the shrimp moves, a frame this often (30 fps).
pub const FRAME_MS: Ms = 33;

const W: Color = color::WARM_WHITE;
const K: Color = color::BLACK;
const PALE: Color = color::PALE;
const TRACK: Color = color::TRACK_ON_WHITE;
const DIM_ON_WHITE: Color = color::DIM_ON_WHITE;
const ORANGE: Color = color::ORANGE;
/// The quiet text on the orange bubble (an approval's header and labels).
const ORANGE_HALF: Color = color::ORANGE_HALF;
/// The middle pill's border (the `off` role on black) and its marks (`dim`).
const OFF: Color = color::DIM_ON_WHITE;
const DIM: Color = color::DIM;
/// What a page that goes on ends with.
pub const MORE: &str = " …";

/// How long a text stays on screen: [`READ_MS`] plus [`CHAR_MS`] a character, at least
/// [`MIN_MS`] (each part of a long reply its own).
pub fn show_ms(text: &str) -> Ms {
    (READ_MS + CHAR_MS * text.chars().count() as Ms).max(MIN_MS)
}

/// How long an error stays from the moment it opens the overlay: the shrimp rises, then its words'
/// time ([`show_ms`]) and at least [`ERROR_MIN_MS`] (design round 8). The hub keeps a note to
/// one device up at least this long (`errorMs`, `packages/hub/src/talk.ts`; the vectors check
/// they agree).
pub fn error_ms(text: &str) -> Ms {
    RISE_MS + show_ms(text).max(ERROR_MIN_MS)
}

/// Where an icon `size` high sits in a bubble (design round 8's rule): its top, centred between
/// the bubble's top edge `top` and `below`, the top of its bar (its bottom edge when it has
/// none).
pub fn icon_y(top: f32, below: f32, size: f32) -> f32 {
    (top + below - size) / 2.0
}

// ---------------------------------------------------------------------------------------------
// The double press

/// A question's guard against an answer meant for something else (round 8's I2 and the review
/// of round 8): an input answers only if it BEGAN (the button or the finger went down) once the
/// question had been on screen for [`QuestionGuard::MS`]; one that began before, or whose start
/// is not known, does nothing. Small and on its own, so the update's questions can share it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct QuestionGuard {
    /// When the question was on screen (the bubble up, or the bubble it cut into).
    shown_at: Ms,
}

impl QuestionGuard {
    /// How long a question is on screen before an input that begins takes it.
    pub const MS: Ms = GOT_MS;

    /// A question on screen from `at`.
    pub fn shown(at: Ms) -> QuestionGuard {
        QuestionGuard { shown_at: at }
    }

    /// An input that began at `began` (None: not known) answers.
    pub fn takes(&self, began: Option<Ms>) -> bool {
        began.is_some_and(|b| b >= self.shown_at + Self::MS)
    }

    /// The question could not be seen at `at` (something else covered it): it counts as on
    /// screen from then on at the earliest.
    pub fn covered(&mut self, at: Ms) {
        self.shown_at = self.shown_at.max(at);
    }
}

/// An approval `t` that cannot be shown under a card above approvals (`why`: safe mode, an
/// update under way; [`crate::screen::Above`]): `unshown` for the hub, once per approval (`told`
/// keeps which). [`Overlay::cover`] uses it; so does the firmware in safe mode, where the overlay
/// stays closed (#105). Anything but an approval: nothing.
pub fn unshown(
    t: &Talk,
    why: crate::screen::Above,
    rev: Option<u32>,
    told: &mut Option<Option<String>>,
) -> Option<Event> {
    if t.state != TalkState::Approval || told.as_ref() == Some(&t.approval) {
        return None;
    }
    *told = Some(t.approval.clone());
    Some(Event::Unshown {
        approval: t.approval.clone(),
        why: why.name(),
        rev,
    })
}

/// The double press of the middle button. Where a double press means something (the overlay is
/// closed and the hub's scene shows), a single middle press waits [`DOUBLE_MS`] after its
/// release ([`DoublePress::first`]); a middle press going down within that window is the second
/// one ([`DoublePress::second`]: the overlay opens), else the single press acts when
/// [`DoublePress::poll`] says the window has passed.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DoublePress {
    /// When the first press was released.
    first: Option<Ms>,
}

impl DoublePress {
    /// A single middle press was released at `at`: hold it for the window.
    pub fn first(&mut self, at: Ms) {
        self.first = Some(at);
    }

    /// The middle button went down at `at`: true if this is the second press of a double press
    /// (the held single press is used up).
    pub fn second(&mut self, at: Ms) -> bool {
        match self.first {
            Some(t) if at - t < DOUBLE_MS => {
                self.first = None;
                true
            }
            _ => false,
        }
    }

    /// True once the window has passed at `now`: the held single press acts now.
    pub fn poll(&mut self, now: Ms) -> bool {
        if self.first.is_some_and(|t| now - t >= DOUBLE_MS) {
            self.first = None;
            return true;
        }
        false
    }

    /// When the window closes.
    pub fn next_at(&self) -> Option<Ms> {
        self.first.map(|t| t + DOUBLE_MS)
    }

    /// A single press is waiting.
    pub fn pending(&self) -> bool {
        self.first.is_some()
    }

    /// A tap that means middle (a grid's Open, #223) while a single press waits: the two are one
    /// middle, so the waiting press is used up and only the tap acts. True when one waited.
    pub fn join(&mut self) -> bool {
        self.first.take().is_some()
    }

    /// Forget a waiting single press.
    pub fn cancel(&mut self) {
        self.first = None;
    }
}

// ---------------------------------------------------------------------------------------------
// Text that fits the bubble

/// A text laid out for the bubble: its size, and its lines part by part.
#[derive(Clone, Debug, PartialEq)]
pub struct Fit {
    pub size: f32,
    pub line_height: f32,
    /// Parts of lines (one part when it fits one bubble); a last part that cannot hold the
    /// rest ends in [`MORE`].
    pub parts: Vec<Vec<String>>,
    /// Each line's width, as `parts`.
    pub widths: Vec<Vec<f32>>,
    /// The widest line of all parts (the bubble keeps it from part to part).
    pub w: f32,
}

impl Fit {
    /// The lines of the part with the most.
    pub fn lines(&self) -> usize {
        self.parts.iter().map(Vec::len).max().unwrap_or(0)
    }

    /// How long part `i` stays ([`show_ms`] of its words).
    pub fn part_ms(&self, i: usize) -> Ms {
        self.parts.get(i).map_or(0, |p| show_ms(&p.join(" ")))
    }
}

fn style(size: f32) -> TextStyle {
    TextStyle {
        size,
        weight: O.weight as u16,
        letter_spacing: 0.0,
    }
}

/// Greedy word wrap; line `i` may be `max(i)` wide; a word wider than its line breaks between
/// characters.
fn wrap(text: &str, s: &TextStyle, m: &dyn Measure, max: impl Fn(usize) -> f32) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut cur = String::new();
    for word in text.split_whitespace() {
        let mut cand = cur.clone();
        if !cand.is_empty() {
            cand.push(' ');
        }
        cand.push_str(word);
        if m.width(&cand, s) <= max(lines.len()) {
            cur = cand;
            continue;
        }
        if !cur.is_empty() {
            lines.push(core::mem::take(&mut cur));
        }
        let mut rest: &str = word;
        while m.width(rest, s) > max(lines.len()) {
            // The longest start of the word that fits (at least one character).
            let mut cut = rest.char_indices().nth(1).map_or(rest.len(), |(i, _)| i);
            for (i, _) in rest.char_indices().skip(2) {
                if m.width(&rest[..i], s) > max(lines.len()) {
                    break;
                }
                cut = i;
            }
            lines.push(rest[..cut].into());
            rest = &rest[cut..];
        }
        cur = rest.into();
    }
    if !cur.is_empty() {
        lines.push(cur);
    }
    lines
}

/// A word that ends a sentence (a closing quote or bracket may follow its mark).
fn ends_sentence(w: &str) -> bool {
    w.trim_end_matches(['"', '\'', '”', '’', ')'])
        .ends_with(['.', '!', '?', '…'])
}

/// Lays a text out for the bubble: three lines of 17 within 176 units; else four of 15 (the
/// floor); else parts of three lines of 17 (design round 8's F2), at most [`PARTS`]. A part ends
/// where a sentence ends when the rest still fits the parts that are left; else it holds as many
/// words as its three lines take. A last part that cannot hold the rest ends in [`MORE`].
pub fn fit(text: &str, m: &dyn Measure) -> Fit {
    fit_width(text, m, O.text_width)
}

/// [`fit`] within `width` (an error's words beside its mark: 146).
pub fn fit_width(text: &str, m: &dyn Measure, width: f32) -> Fit {
    let sizes = O.text_sizes;
    let n = sizes.len();
    let at = |i: usize| (sizes[i], O.line_heights[i], O.lines[i] as usize);
    let done = |size: f32, lh: f32, parts: Vec<Vec<String>>| {
        let s = style(size);
        let widths: Vec<Vec<f32>> = parts
            .iter()
            .map(|p| p.iter().map(|l| m.width(l, &s)).collect())
            .collect();
        let w = widths.iter().flatten().fold(0.0f32, |a, b| a.max(*b));
        Fit {
            size,
            line_height: lh,
            parts,
            widths,
            w,
        }
    };
    for i in 0..n {
        let (size, lh, lines) = at(i);
        let l = wrap(text, &style(size), m, |_| width);
        if l.len() <= lines {
            return done(size, lh, alloc::vec![l]);
        }
    }
    let (size, lh, per) = at(0);
    let s = style(size);
    let words: Vec<&str> = text.split_whitespace().collect();
    let lines_of = |w: &[&str]| wrap(&w.join(" "), &s, m, |_| width);
    let mut parts: Vec<Vec<String>> = Vec::new();
    let mut i = 0;
    while i < words.len() {
        let rest = &words[i..];
        let all = lines_of(rest);
        if all.len() <= per {
            parts.push(all);
            break;
        }
        if parts.len() + 1 >= PARTS {
            // The last part: as much as three lines hold, then " …".
            let more = m.width(MORE, &s);
            let mut l = wrap(&rest.join(" "), &s, m, |k| {
                if k + 1 == per {
                    width - more
                } else {
                    width
                }
            });
            l.truncate(per);
            if let Some(last) = l.last_mut() {
                last.push_str(MORE);
            }
            parts.push(l);
            break;
        }
        // The most words its lines take…
        let mut k = 1;
        for j in (1..rest.len()).rev() {
            if lines_of(&rest[..j]).len() <= per {
                k = j;
                break;
            }
        }
        // …or fewer, to the end of a sentence, when the rest still fits the parts left.
        let left = (PARTS - parts.len() - 1) * per;
        if let Some(j) = (1..=k)
            .rev()
            .find(|&j| ends_sentence(rest[j - 1]) && lines_of(&rest[j..]).len() <= left)
        {
            k = j;
        }
        parts.push(lines_of(&rest[..k]));
        i += k;
    }
    done(size, lh, parts)
}

// ---------------------------------------------------------------------------------------------
// The state

/// Where the shrimp is going: from `from` (0 down, 1 up) to `to`, starting at `at`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Rise {
    from: f32,
    to: f32,
    at: Ms,
}

impl Rise {
    /// How far up, unshaped (0…1), at `now`.
    fn linear(&self, now: Ms) -> f32 {
        let span = (self.to - self.from).abs();
        if span <= 0.0 {
            return self.to;
        }
        let k = ((now - self.at) as f32 / (RISE_MS as f32 * span)).clamp(0.0, 1.0);
        self.from + (self.to - self.from) * k
    }

    fn moving(&self, now: Ms) -> bool {
        self.linear(now) != self.to
    }
}

/// A bubble's own clock (design round 8): the part on show, its time, the hold.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Clock {
    /// The part on show.
    part: usize,
    /// When the part's time began (moved on by a hold).
    at: Ms,
    /// Held since then (a finger on the glass, the middle button).
    held: Option<Ms>,
    /// A finger rests on the glass.
    finger: bool,
    /// The middle button holds it.
    button: bool,
    /// The hub has been told of this hold (`hold`), once a tap's length has passed.
    hold_said: bool,
    /// The hub has been told the reply was shown (`shown`).
    said: bool,
    /// An approval in parts: its last part has been on show (Yes answers from then on).
    seen: bool,
    /// Something else is on screen instead ([`crate::screen::Cover`]): it holds the clock as a
    /// finger does, for as long as it lasts (no 30 s run-on: nobody sees the bar), and the bar
    /// runs on with at least [`HOLD_LEFT_MS`] once the bubble shows again.
    covered: bool,
}

/// The overlay as the device shows it: the hub's talk state, or the device's own step ahead of
/// it (a press shows its effect at once; the hub's next `talk` is the truth again).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Overlay {
    talk: Talk,
    /// When the content on show began (the dots, the pages and the device's timers count
    /// from here).
    since: Ms,
    /// The text on show, laid out.
    fit: Option<Fit>,
    /// The approval's two pills: label and width.
    pills: Option<[(String, f32); 2]>,
    /// The approval's header and detail, laid out (design round 8, S2).
    ask: Option<Ask>,
    /// The approval shows its detail: the page on show (the middle button, a tap on the bubble).
    detail: Option<usize>,
    /// An approval was just answered: which pill (true: Yes) and when ("got it").
    got: Option<(bool, Ms)>,
    /// The question on show takes an answer only from an input that began after it was on
    /// screen for a moment (round 8's I2, and the review of round 8).
    guard: QuestionGuard,
    /// How many of the detail's pages have been on show for the question on screen (the second
    /// review of round 8: Yes waits for the last when the bubble cut the question).
    seen_pages: usize,
    /// The link-lost bubble waits for the link ([`LINK_LOST`], no bar).
    waiting: bool,
    /// The bubble is the device's own reply that awaits ([`LINK_BACK`]): at its end it listens
    /// by itself (no hub said it).
    local: bool,
    /// An error's dim line, laid out.
    note: Option<(String, f32)>,
    /// [`LINK_DOWN`] laid out when the link dropped (the wait's end has no measure at hand).
    down_fit: Option<Fit>,
    /// The person's own press started a listen here, or ended one, and the hub has not answered
    /// since: a link drop now may end in [`LINK_BACK`] and one listen by itself (the review of
    /// round 8). The automatic listen does not arm it, so a flapping link opens the microphone
    /// by itself at most once per press.
    armed: bool,
    /// The link dropped while armed: back within the wait, the device asks and listens.
    back: bool,
    /// [`LINK_BACK`]'s automatic listen holds until then: the bubble must be on screen by
    /// [`LINK_WAIT_MS`] after the link's return and stay so. Covered at or after it, the
    /// permission lapses, and the bubble's words wait for a press (`None`: lapsed, or none).
    listen_by: Option<Ms>,
    rise: Rise,
    /// This device opened the conversation or sent last: its silence closes the listening.
    mine: bool,
    /// This device sent the last sentence (or answer) the hub has, even after its overlay
    /// closed: a reply that opens the overlay later (the turn worked on after its bubble was
    /// closed, or the brain speaks by itself) belongs to it. Another device's listen or
    /// sentence (the hub's `listening` or `thinking` this device did not cause) clears it.
    last: bool,
    /// Speech is heard now (the microphone's reading, `audio::speech`; in the simulator the
    /// typed sentence stands in).
    speech: bool,
    /// The level of the voice while listening (`audio::level`, 0 to `audio::LEVEL_STEPS`);
    /// None: no microphone reading yet (the bars are flat in silence and full while speech is
    /// heard, as the simulator draws them).
    level: Option<u8>,
    /// Speech has been heard since this listen began: the bubble shows the level (the waves)
    /// from then on; until then the microphone.
    heard: bool,
    /// When this device's listen began (its `listen-start`): [`LISTEN_CAP_MS`] counts from
    /// here, not from the last speech.
    listen_at: Ms,
    /// The listening on show is this device's own listen (its double press, a press, or the
    /// hub's turn to listening it followed): its microphone runs for it. False for a listening
    /// it only shows (another device's, or one the hub says after a reconnect): a middle press
    /// there starts a listen here rather than sending nothing (the playtest's "nothing heard").
    own: bool,
    /// The revision of the hub's last `talk` (#100): answers name it. None from an older hub.
    hub_rev: Option<u32>,
    /// A reply's clock: its parts, its bar, the hold (design round 8).
    clock: Clock,
    /// When the first speech of this listen was heard (the waves grow out of the microphone).
    heard_at: Ms,
    /// The hub's cap cut this device's listen: "Stopped at 30 s" under the dots while it thinks
    /// (the line's width).
    capped: Option<f32>,
    /// Whether it can be seen ([`Overlay::cover`], decided by [`crate::screen::cover`]).
    cover: Cover,
    /// The approval the hub was told this device cannot show (`unshown`), once per approval.
    unshown: Option<Option<String>>,
    /// Since when it is on screen for input: it opened, or it was seen again after a cover. A
    /// press or a touch begun before was meant for what was there then, and never reaches it.
    seen_from: Ms,
}

impl Overlay {
    /// What the overlay shows.
    pub fn talk(&self) -> &Talk {
        &self.talk
    }

    /// Open: presses go to it, and nothing in the widget UI answers them.
    pub fn open(&self) -> bool {
        self.talk.state != TalkState::Idle
    }

    /// Where it stands in the order of who holds the screen ([`crate::screen::Layer`]): an
    /// approval above the trust question, the rest of it under; `None` when closed.
    pub fn layer(&self) -> Option<crate::screen::Layer> {
        use crate::screen::Layer;
        match self.talk.state {
            TalkState::Idle => None,
            TalkState::Approval => Some(Layer::Approval),
            _ => Some(Layer::Talk),
        }
    }

    /// Anything to draw (open, or the shrimp still sinking).
    pub fn shows(&self, now: Ms) -> bool {
        self.open() || self.rise.linear(now) > 0.0
    }

    /// How far the shrimp is up at `now`, eased (0…1).
    pub fn up(&self, now: Ms) -> f32 {
        ease(self.rise.linear(now))
    }

    /// The text on show, laid out.
    pub fn fit(&self) -> Option<&Fit> {
        self.fit.as_ref()
    }

    /// This device's timers run (it opened the conversation or sent last; a hub that says
    /// whose the exchange is, #100, decides).
    pub fn mine(&self) -> bool {
        self.mine
    }

    /// This device's own listen is on show (its microphone runs for it; [`Overlay::own`]).
    pub fn own(&self) -> bool {
        self.talk.state == TalkState::Listening && self.own
    }

    /// The cap's bar at `now` (design round 8, C1): how far it has filled (0…1, in steps of
    /// [`BAR_STEP_MS`]) from [`CAP_CUE_MS`] before the hub's cap; full at the cap. None outside
    /// it: not this device's listen, no speech yet, or earlier.
    pub fn cue(&self, now: Ms) -> Option<f32> {
        if !self.own() || !self.heard {
            return None;
        }
        let into = now - self.listen_at - (CAP_MS - CAP_CUE_MS);
        if into < 0 {
            return None;
        }
        let e = (into / BAR_STEP_MS * BAR_STEP_MS).min(CAP_CUE_MS);
        Some(e as f32 / CAP_CUE_MS as f32)
    }

    /// When the cap's bar steps next after `now` (a redraw), if it does.
    fn cue_step_after(&self, now: Ms) -> Option<Ms> {
        if !self.own() || !self.heard {
            return None;
        }
        let start = self.listen_at + CAP_MS - CAP_CUE_MS;
        let end = self.listen_at + CAP_MS;
        if now >= end {
            return None;
        }
        if now < start {
            return Some(start);
        }
        Some(start + ((now - start) / BAR_STEP_MS + 1) * BAR_STEP_MS)
    }

    /// The step of the waves growing out of the microphone at `now` (design round 8, M2): 0 to
    /// 2, the rings of bars from the middle out; None once the live level shows.
    pub fn grow(&self, now: Ms) -> Option<usize> {
        if self.talk.state != TalkState::Listening || !self.heard {
            return None;
        }
        let g = now - self.heard_at;
        let n = O.grow.len() as Ms;
        (0..n * GROW_STEP_MS)
            .contains(&g)
            .then_some((g / GROW_STEP_MS) as usize)
    }

    /// The microphone is pale (design round 8, H2): no speech for [`PALE_MS`] on the device
    /// whose silence closes the listen.
    pub fn mic_pale(&self, now: Ms) -> bool {
        self.mic() && self.mine && !self.speech && now - self.since >= PALE_MS
    }

    /// A reply with no text: the nod (design round 8, N1).
    pub fn nod(&self) -> bool {
        self.talk.state == TalkState::Reply && self.talk.text.is_none()
    }

    /// The revision of the hub's talk state this device shows (#100), None from an older hub.
    pub fn hub_rev(&self) -> Option<u32> {
        self.hub_rev
    }

    fn set(&mut self, t: Talk, now: Ms, m: Option<&dyn Measure>) {
        if t == self.talk {
            return;
        }
        // The same words again (a new revision, the turn's end, `mine` changing): the bubble and
        // its clock go on as they are.
        let words = matches!(
            t.state,
            TalkState::Reply | TalkState::Approval | TalkState::Error
        );
        if words
            && t.state == self.talk.state
            && t.text == self.talk.text
            && t.awaits == self.talk.awaits
            && t.approval == self.talk.approval
            && (self.fit.is_some() || m.is_none() || t.text.is_none())
        {
            self.talk = t;
            return;
        }
        let was = self.open();
        if !was && t.state != TalkState::Idle {
            self.seen_from = self.seen_from.max(now);
        }
        let listened = self.talk.state == TalkState::Listening;
        let capped = (self.talk.state == TalkState::Thinking && t.state == TalkState::Thinking)
            .then_some(self.capped)
            .flatten();
        self.capped = capped;
        self.waiting = false;
        self.local = false;
        self.back = false;
        // The hub answered (or the device says something itself): the press is spent.
        if matches!(
            t.state,
            TalkState::Reply | TalkState::Approval | TalkState::Error
        ) {
            self.armed = false;
        }
        self.note = match (&t.note, m) {
            (Some(n), Some(m)) if t.state == TalkState::Error => {
                Some(cut_to(n, O.text_width, &style(O.text_sizes[1]), m))
            }
            _ => None,
        };
        self.since = now;
        self.level = None;
        if !(listened && t.state == TalkState::Listening) {
            self.heard = false;
            self.own = false;
        }
        self.fit = match (&t.text, m) {
            // An error's words beside its warning mark (E2).
            (Some(s), Some(m)) if t.state == TalkState::Error => {
                Some(fit_width(s, m, O.error_text_w))
            }
            (Some(s), Some(m))
                if t.state != TalkState::Listening && t.state != TalkState::Thinking =>
            {
                Some(fit(s, m))
            }
            _ => None,
        };
        // S2: under the header the question is quoted on two lines, its start and its end
        // (what the Yes rests on is at its end); a question cut so is whole in the detail.
        let header = m.and_then(|m| header(t.server.as_deref(), t.tool.as_deref(), m));
        let mut cut_question = None;
        if let (TalkState::Approval, Some(_), Some(s), Some(m)) = (t.state, &header, &t.text, m) {
            let (f, cut) = fit_ends(s, m, O.quote_lines as usize);
            self.fit = Some(f);
            cut_question = cut.then_some(s.as_str());
        }
        // Without the header a question past three parts ends in … (an older hub's): its whole
        // is in the detail too, so nothing it says is out of reach.
        let more = self
            .fit
            .as_ref()
            .and_then(|f| f.parts.last())
            .and_then(|p| p.last())
            .is_some_and(|l| l.ends_with(MORE));
        if let (TalkState::Approval, None, Some(s), true) = (t.state, &header, &t.text, more) {
            cut_question = Some(s.as_str());
        }
        self.ask = match (t.state, m) {
            (TalkState::Approval, Some(m)) => Some(Ask::of(&t, header, cut_question, m)),
            _ => None,
        };
        // A new question: another id, or (a hub that names none) another state before it or
        // other words (the second review of round 8: None == None never reset the guard).
        let asks = t.state == TalkState::Approval
            && (self.talk.state != TalkState::Approval
                || self.talk.approval != t.approval
                || self.talk.text != t.text);
        if t.state != TalkState::Approval || asks {
            self.detail = None;
        }
        if asks {
            self.seen_pages = 0;
        }
        if t.state != TalkState::Thinking {
            self.got = None;
        }
        self.pills = match (t.state, m) {
            (TalkState::Approval, Some(m)) => {
                let s = style(O.text_sizes[0]);
                let label = |l: &Option<String>, d: &str| {
                    let l: String = l.clone().unwrap_or_else(|| d.into());
                    let w = m.width(&l, &s);
                    (l, w)
                };
                Some([label(&t.no, "No"), label(&t.yes, "Yes")])
            }
            _ => None,
        };
        self.talk = t;
        let open = self.open();
        if open != was {
            let from = self.rise.linear(now);
            self.rise = Rise {
                from,
                to: if open { 1.0 } else { 0.0 },
                at: now,
            };
        }
        if !open {
            self.mine = false;
        }
        // The clock starts once the bubble shows (the shrimp up).
        let start = if self.rise.moving(now) && self.rise.to > 0.0 {
            self.rise.at + (RISE_MS as f32 * (1.0 - self.rise.from)) as Ms
        } else {
            now
        };
        self.clock = Clock {
            at: start,
            ..Clock::default()
        };
        // One rhythm (I2), and the review of round 8: a question takes an answer only from an
        // input that began once it was on screen for a moment (the bubble up, or the one it cut
        // into), never from a press meant for the scene or the last question.
        if asks {
            self.guard = QuestionGuard::shown(start);
        }
        // New words while something else is on screen: they wait for it as the old ones did.
        if self.cover.covered() {
            self.wait_covered(now);
        }
    }

    /// Covered at `now`: a question counts as on screen only once it shows again, a bubble on
    /// its clock holds.
    fn wait_covered(&mut self, now: Ms) {
        if self.talk.state == TalkState::Approval {
            self.guard.covered(now);
        }
        if self.timed() && !self.clock.covered {
            self.clock.covered = true;
            if self.clock.held.is_none() {
                self.clock.held = Some(now);
                self.clock.hold_said = false;
            }
        }
    }

    // ---------- a reply's clock (design round 8) ----------

    /// The bubble goes on by itself: a reply with words (with its bar), or the nod.
    fn timed(&self) -> bool {
        match self.talk.state {
            TalkState::Reply => self.fit.is_some() || self.talk.text.is_none(),
            // An error goes by itself with its bar (design round 8), but the link-lost wait.
            TalkState::Error => self.fit.is_some() && !self.waiting,
            _ => false,
        }
    }

    /// How many parts the text on show has.
    pub fn parts(&self) -> usize {
        self.fit.as_ref().map_or(0, |f| f.parts.len())
    }

    /// The part on show (0 for one bubble).
    pub fn part(&self) -> usize {
        self.clock.part
    }

    fn part_ms(&self) -> Ms {
        if self.talk.state == TalkState::Error {
            let t = self.talk.text.as_deref().unwrap_or("");
            return show_ms(t).max(ERROR_MIN_MS);
        }
        self.fit
            .as_ref()
            .map_or(NOD_MS, |f| f.part_ms(self.clock.part))
    }

    fn elapsed(&self, now: Ms) -> Ms {
        (self.clock.held.unwrap_or(now) - self.clock.at).max(0)
    }

    /// The bubble is held (a finger on the glass, the middle button).
    pub fn held(&self) -> bool {
        self.clock.held.is_some()
    }

    /// How far the bar of the part on show has filled at `now` (0…1, in steps of
    /// [`BAR_STEP_MS`]); None: no bar.
    pub fn bar(&self, now: Ms) -> Option<f32> {
        if self.paged() {
            let (p, at) = self.page(now);
            let d = self.fit.as_ref().map_or(0, |f| f.part_ms(p));
            let e = ((now - at).max(0) / BAR_STEP_MS * BAR_STEP_MS).min(d);
            return Some(if d > 0 { e as f32 / d as f32 } else { 1.0 });
        }
        if !self.timed() || self.nod() {
            return None;
        }
        let d = self.part_ms();
        let e = (self.elapsed(now) / BAR_STEP_MS * BAR_STEP_MS).min(d);
        Some(if d > 0 { e as f32 / d as f32 } else { 1.0 })
    }

    /// An answer that only a hub which runs on the device's clock reads (`paced`).
    fn paced(&self, answer: &'static str) -> Option<Event> {
        self.talk.paced.then_some(Event::Talk {
            answer,
            approval: None,
            rev: self.hub_rev,
        })
    }

    fn hold_on(&mut self, now: Ms) {
        if self.clock.held.is_none() && self.timed() {
            self.clock.held = Some(now);
            self.clock.hold_said = false;
        }
    }

    /// Lets go unless something still holds it: the bar runs on with at least
    /// [`HOLD_LEFT_MS`] left.
    fn hold_off(&mut self, now: Ms) {
        if self.clock.finger || self.clock.button || self.clock.covered {
            return;
        }
        if let Some(h) = self.clock.held.take() {
            self.clock.at += now - h;
            if self.part_ms() - (now - self.clock.at) < HOLD_LEFT_MS {
                self.clock.at = now + HOLD_LEFT_MS - self.part_ms();
            }
        }
    }

    /// A finger came down on the glass (`true`) or left it: while a bubble with a bar shows,
    /// a finger that rests holds it (round 7's one exception: touch has no hold elsewhere).
    /// The firmware passes the contact's start and its lift; a tap holds for a moment, then
    /// acts as its gesture says ([`Overlay::touch`]).
    pub fn finger(&mut self, down: bool, now: Ms) {
        if down && self.cover.covered() {
            return;
        }
        if down && self.timed() && !self.nod() && self.talk.state == TalkState::Reply {
            self.clock.finger = true;
            self.hold_on(now);
        } else if !down {
            self.clock.finger = false;
            self.hold_off(now);
        }
    }

    fn next_part(&mut self, now: Ms) {
        self.clock.part += 1;
        self.clock.at = now;
        self.clock.button = false;
        self.clock.held = self.clock.finger.then_some(now);
        self.clock.hold_said = false;
    }

    /// The reply's clock at `now`: a hold told to the hub, a hold run out, the next part, the
    /// end (a reply that ends closes; one that awaits says `shown` and waits for the hub).
    fn tick(&mut self, now: Ms) -> Option<Event> {
        if let Some(h) = self.clock.held {
            if now - h >= HOLD_MS && !self.clock.covered {
                // Not held forever: it runs on by itself; the finger holds again only after it
                // has lifted.
                self.clock.finger = false;
                self.clock.button = false;
                self.hold_off(now);
            } else {
                if !self.clock.hold_said && now - h >= HOLD_SAID_MS {
                    self.clock.hold_said = true;
                    return self.paced("hold");
                }
                return None;
            }
        }
        let d = self.part_ms();
        if self.elapsed(now) < d {
            return None;
        }
        if self.clock.part + 1 < self.parts() {
            let end = self.clock.at + d;
            self.next_part(end);
            return None;
        }
        // An error goes, saying nothing.
        if self.talk.state == TalkState::Error {
            self.close(now);
            return None;
        }
        // The device's own "I'm back": the microphone opens by itself, once (it arms nothing),
        // unless the bubble was not on screen in time: then its words wait for a press.
        if self.local {
            if self.listen_by.take().is_none() {
                self.clock.said = true;
                return None;
            }
            let e = self.begin(now);
            self.armed = false;
            return Some(e);
        }
        if self.talk.awaits {
            if self.clock.said {
                return None;
            }
            self.clock.said = true;
            return self.paced("shown");
        }
        let e = self.paced("shown");
        self.close(now);
        e
    }

    /// When the reply's clock changes the picture or the state next.
    fn tick_at(&self, now: Ms) -> Option<Ms> {
        if let Some(h) = self.clock.held {
            let said = (!self.clock.hold_said).then_some(h + HOLD_SAID_MS);
            if self.clock.covered {
                return said;
            }
            return Some(said.map_or(h + HOLD_MS, |s| s.min(h + HOLD_MS)));
        }
        let d = self.part_ms();
        let e = self.elapsed(now);
        if e >= d {
            return (!(self.talk.awaits && self.clock.said)).then_some(now);
        }
        let at = self.clock.at.max(now - e);
        Some((at + (e / BAR_STEP_MS + 1) * BAR_STEP_MS).min(at + d))
    }

    /// The hub's `talk`. `m` measures the text. Some(`listen-start`) when the hub turned the
    /// exchange this device owns to listening (a reply that awaits, after its time) and the
    /// device did not start that listen itself: it then captures and streams as after its own
    /// double press (the playtest's "it never got my reply"). Only the device the exchange
    /// belongs to ([`Overlay::mine`]: it opened it or sent the last sentence) listens; the
    /// others show it.
    ///
    /// Only the hub's own turn from a reply that awaits to listening starts a listen: a
    /// `listening` or `thinking` this device did not cause (another device's listen or
    /// sentence, also while this one shows its own reply) makes the exchange someone else's. A
    /// reply or question that opens a closed overlay belongs to the device that sent last.
    ///
    /// A hub that says whose the exchange is (`mine`, talk ownership, #100) is the truth: no
    /// guessing, and a listen of this device that the hub gives to another device ends here (the
    /// firmware's capture runs only while [`Overlay::mine`]).
    pub fn hub(&mut self, t: Talk, now: Ms, m: &dyn Measure) -> Option<Event> {
        let was_open = self.open();
        let from = self.talk.state;
        let awaited = from == TalkState::Reply && self.talk.awaits;
        let said = t.mine;
        if t.rev.is_some() {
            self.hub_rev = t.rev;
        }
        self.set(t, now, Some(m));
        let to = self.talk.state;
        let follows = awaited && to == TalkState::Listening;
        let ours = matches!(from, TalkState::Listening | TalkState::Thinking);
        if let Some(mine) = said {
            self.mine = mine && self.open();
            self.last = mine;
        } else if matches!(to, TalkState::Listening | TalkState::Thinking) && !ours && !follows {
            self.mine = false;
            self.last = false;
        } else if !was_open && self.open() {
            self.mine = self.last;
        }
        if !self.mine {
            self.own = false;
            self.armed = false;
        }
        // Covered, no listen starts: the listening the hub turned to ends at the next
        // [`Overlay::cover`] (`dismiss`), as one under way does.
        let starts = self.mine && follows && !self.cover.covered();
        if starts {
            self.listen_at = now;
            self.own = true;
        }
        starts.then_some(Event::ListenStart { audio: None })
    }

    /// The hub's `welcome` (a new connection), with the talk state it carries (#100): the
    /// overlay shows the truth at once, also over a bubble left from before (the hub restarted
    /// mid-exchange); only the link-lost bubble stays its 5 s when the hub says idle. From an
    /// older hub (None) the overlay closes, but for that error bubble: the hub sends its state
    /// after `welcome` when it is not idle. A listen never starts here; [`LINK_BACK`] listens at
    /// its end only on the device whose own press the drop interrupted ([`Overlay::lost`]).
    pub fn welcome(&mut self, t: Option<Talk>, now: Ms, m: &dyn Measure) {
        let lost = self.talk.state == TalkState::Error;
        self.hub_rev = t.as_ref().and_then(|t| t.rev);
        let idle = t.as_ref().is_none_or(|t| t.state == TalkState::Idle);
        // Back within the wait on a device that only showed the exchange, or after its one
        // automatic listen: the link is back and nothing is on, so the words go (the review of
        // round 8: no microphone nobody pressed for).
        if self.waiting && !self.back && idle {
            self.close(now);
            return;
        }
        // Back within the wait, and the hub has nothing on: "I'm back. Say it again?", then the
        // microphone (design round 8). What was said is gone, and it says so by asking.
        if self.waiting && idle {
            let back = Talk {
                awaits: true,
                ..Talk::with_text(TalkState::Reply, LINK_BACK)
            };
            self.set(back, now, Some(m));
            self.local = true;
            self.mine = true;
            self.listen_by = Some(now + LINK_WAIT_MS);
            return;
        }
        match t {
            Some(t) if !(lost && t.state == TalkState::Idle) => {
                // From the link lost (idle) to a reply that awaits: nothing to follow.
                let _ = self.hub(t, now, m);
            }
            Some(_) => {}
            None if lost => {}
            None => {
                let _ = self.hub(Talk::idle(), now, m);
            }
        }
    }

    /// The double press: the overlay opens listening (or, open, starts listening again).
    pub fn begin(&mut self, now: Ms) -> Event {
        self.set(Talk::of(TalkState::Listening), now, None);
        self.armed = true;
        self.mine = true;
        self.last = true;
        self.listen_at = now;
        self.own = true;
        Event::ListenStart { audio: None }
    }

    /// The overlay cannot be seen (the control centre, the hold's screens, a dark panel, a
    /// preview): a listen of this device ends at once and says `dismiss` (the device review:
    /// the microphone never streams while nobody can see that it listens; what was said is
    /// thrown away, not sent). Anything else stays as it is.
    pub fn hidden(&mut self, now: Ms) -> Option<Event> {
        if self.talk.state == TalkState::Listening && self.mine {
            self.dismiss(now)
        } else {
            None
        }
    }

    /// Whether the overlay can be seen this round ([`crate::screen::cover`], the one place that
    /// decides it): the firmware and the simulator say so every round, before the round's
    /// input. While it is covered (a card, the control centre and its questions, the hold's
    /// screens, a preview, a dark panel):
    ///
    /// - a listen of this device ends at once and says `dismiss` (the device review: the
    ///   microphone never streams while nobody can see that it listens; what was said is thrown
    ///   away), and no listen starts ([`Overlay::listen`], the hub's turn to listening, the
    ///   automatic listen after a link drop: none of them while covered);
    /// - no press and no touch reaches it ([`Overlay::press_from`], [`Overlay::touch_from`],
    ///   [`Overlay::finger`]);
    /// - a bubble on its clock (a reply, the nod, an error) holds, as a held one does (`hold`
    ///   once to a paced hub; the hub's backstop still bounds it), and runs on with at least
    ///   [`HOLD_LEFT_MS`] once it shows again;
    /// - a question counts as on screen only from when it shows again ([`QuestionGuard`]);
    /// - under a card above approvals (safe mode, an update under way) an approval says
    ///   `unshown` once, with why, so the hub lets the phone or the CLI answer it.
    ///
    /// Returns what goes to the hub: `dismiss`, `unshown`, or nothing.
    pub fn cover(&mut self, c: Cover, now: Ms) -> Option<Event> {
        let was = self.cover;
        // "I'm back" not on screen by its time: the automatic listen lapses (the review of the
        // OTA stack: no microphone opens on a press made long before).
        if self.listen_by.is_some_and(|by| now >= by) && (c.covered() || was.covered()) {
            self.listen_by = None;
        }
        // What of an approval in parts was on screen stays seen; nothing counts while covered.
        if c.covered() && !was.covered() && self.paged() && self.parts_seen(now) {
            self.clock.seen = true;
        }
        self.cover = c;
        if !c.covered() {
            if was.covered() {
                self.seen_from = self.seen_from.max(now);
                // Seen again: an approval in parts not yet seen whole starts its cycle afresh.
                if self.paged() && !self.clock.seen {
                    self.clock.part = 0;
                    self.clock.at = self.clock.at.max(now);
                }
            }
            if was.covered() && self.clock.covered {
                self.clock.covered = false;
                self.hold_off(now);
            }
            // The hub was told this approval could not show (`unshown`): it shows now.
            if was.covered() && self.talk.state == TalkState::Approval {
                if let Some(id) = self.unshown.take_if(|id| *id == self.talk.approval) {
                    return Some(Event::Talk {
                        answer: "shown",
                        approval: id,
                        rev: self.hub_rev,
                    });
                }
            }
            return None;
        }
        if self.talk.state == TalkState::Listening && self.mine {
            return self.dismiss(now);
        }
        self.wait_covered(now);
        match c {
            Cover::Above(why) => unshown(&self.talk, why, self.hub_rev, &mut self.unshown),
            _ => None,
        }
    }

    /// The panel fades up from dark: what the overlay shows counts as on screen from `at` (the
    /// fade's end, [`crate::idle::Idle::visible_from`]), as the control centre's questions do. A
    /// question's guard, an approval's parts and any input count from there.
    pub fn visible_from(&mut self, at: Ms) {
        if !self.open() {
            return;
        }
        self.seen_from = self.seen_from.max(at);
        if self.talk.state == TalkState::Approval {
            self.guard.covered(at);
            if self.paged() && !self.clock.seen {
                self.clock.at = self.clock.at.max(at);
            }
        }
    }

    /// Covered now ([`Overlay::cover`]).
    pub fn covered(&self) -> bool {
        self.cover.covered()
    }

    /// The double press: a listen opens ([`Overlay::begin`]), unless the overlay is covered
    /// ([`Overlay::cover`]): then nothing.
    pub fn listen(&mut self, now: Ms) -> Option<Event> {
        (!self.cover.covered()).then(|| self.begin(now))
    }

    /// Whether speech is heard now (the simulator: a sentence is typed; the board:
    /// [`crate::audio::SpeechGate`]). Speech holds the silence's close; when it stops, the count
    /// starts again from `now` (the board passes the last reading that counted as speech). The
    /// first speech of a listen turns the microphone into the level: true if the picture changes
    /// so.
    pub fn hear(&mut self, speech: bool, now: Ms) -> bool {
        let listening = self.talk.state == TalkState::Listening;
        if self.speech && !speech && listening {
            self.since = now;
        }
        self.speech = speech;
        let first = listening && speech && !self.heard;
        if first {
            self.heard = true;
            self.heard_at = now;
        }
        first
    }

    /// The bubble shows the microphone (listening, no speech heard yet in this listen).
    pub fn mic(&self) -> bool {
        self.talk.state == TalkState::Listening && !self.heard
    }

    /// The level of the voice now (`audio::level`): the listening bars follow it. True if the
    /// picture changes (only while listening with the bars up, and only when the step changes;
    /// the microphone before the first speech keeps the reading for the bars).
    pub fn level(&mut self, q: u8) -> bool {
        let q = q.min(crate::audio::LEVEL_STEPS);
        if self.talk.state != TalkState::Listening || self.level == Some(q) {
            return false;
        }
        let was = self.level;
        self.level = Some(q);
        if !self.heard {
            return false;
        }
        // No reading yet drew flat bars in silence: a first reading of 0 changes nothing.
        !(was.is_none() && q == 0 && !self.speech)
    }

    /// The hub's `stop` (voice, epic #102): capturing stops (no speech is heard any more). A
    /// listen the hub refuses (`refused`: this link may not talk; `unavailable`: voice is not
    /// set up) shows the calm error bubble, which closes after [`ERROR_MS`] and says nothing.
    /// `cap` (30 s heard: the hub transcribes what it has) ends the listening on screen at
    /// once, as the middle press does: the dots, so nobody talks on into a closed microphone;
    /// nothing goes to the hub.
    ///
    /// Every reason ends a listen of this device at once (the firmware stops the capture and
    /// closes the gate on any `stop`): `busy` (the hub refused it: the shrimp is on the last
    /// sentence, or another device holds the exchange, #100) shows the dots, the state of the
    /// exchange that runs, until the hub's own state follows; never a listening whose silence
    /// timer would send `dismiss` and cancel someone's running turn.
    pub fn stop(&mut self, reason: StopReason, now: Ms, m: &dyn Measure) {
        self.speech = false;
        let text = match reason {
            StopReason::Refused => STOP_REFUSED,
            StopReason::Unavailable => STOP_UNAVAILABLE,
            StopReason::Cap | StopReason::Busy => {
                if self.talk.state == TalkState::Listening && self.mine {
                    self.set(Talk::of(TalkState::Thinking), now, None);
                    // The cap: what was said goes as it is, and the bubble says so.
                    if reason == StopReason::Cap {
                        self.capped = Some(m.width(STOPPED, &style(O.text_sizes[1])));
                    }
                }
                return;
            }
        };
        if matches!(self.talk.state, TalkState::Listening | TalkState::Thinking) {
            let note = (reason == StopReason::Unavailable).then(|| VOICE_SETUP.into());
            let t = Talk {
                note,
                ..Talk::with_text(TalkState::Error, text)
            };
            self.set(t, now, Some(m));
        }
    }

    /// The link to the hub dropped. Listening or thinking (the person waits for the shrimp),
    /// the bubble says so ([`LINK_LOST`]) and waits for the link, [`LINK_WAIT_MS`] at most
    /// (design round 8): back in time, [`LINK_BACK`] and the microphone, but only on the device
    /// whose own press started the listen or sent the sentence the hub has not answered yet,
    /// and once per press (the review of round 8); else the bubble closes when the link is
    /// back. Still down after the wait: [`LINK_DOWN`], which goes by itself. Anything else
    /// closes (the hub sends its state again after the next `welcome`).
    pub fn lost(&mut self, now: Ms, m: &dyn Measure) {
        self.speech = false;
        if matches!(self.talk.state, TalkState::Listening | TalkState::Thinking) {
            let back = self.mine && self.armed;
            self.set(Talk::with_text(TalkState::Error, LINK_LOST), now, Some(m));
            self.waiting = true;
            self.back = back;
            self.down_fit = Some(fit_width(LINK_DOWN, m, O.error_text_w));
            self.mine = false;
        } else {
            self.close(now);
        }
    }

    fn close(&mut self, now: Ms) {
        self.set(Talk::idle(), now, None);
    }

    fn dismiss(&mut self, now: Ms) -> Option<Event> {
        self.close(now);
        Some(Event::Talk {
            answer: "dismiss",
            approval: None,
            rev: self.hub_rev,
        })
    }

    /// A short press while the overlay is open: what it does on screen at once, and what goes
    /// to the hub. Presses never pass to the scene while it is open. The press began (the
    /// button went down) at `now`: a click, a test; the firmware says when with
    /// [`Overlay::press_from`].
    pub fn press(&mut self, b: Button, now: Ms) -> Option<Event> {
        self.press_from(b, Some(now), now)
    }

    /// A short press released at `now` that began at `began` (the button went down; None: not
    /// known). An approval takes an answer only from a press that began once the question was
    /// on screen for a moment ([`QuestionGuard`]); while "got it" shows, no press acts.
    pub fn press_from(&mut self, b: Button, began: Option<Ms>, now: Ms) -> Option<Event> {
        use Button::{Bottom, Middle, Top};
        // Covered, or begun before it was on screen: nothing reaches it (a press then was meant
        // for what covered it, or for the scene under a closed overlay).
        if self.cover.covered() || began.is_some_and(|b| b < self.seen_from) {
            return None;
        }
        // Got it: the answer is given; a second press (a habit's double press) does nothing
        // (the review of round 8: it would dismiss the turn).
        if self.got_shows(now) {
            return None;
        }
        match (self.talk.state, b) {
            (TalkState::Idle, _) => None,
            (TalkState::Listening, Top) | (TalkState::Thinking, Top) => self.dismiss(now),
            // A listening this device only shows (another device's, #100, or the hub's after a
            // reconnect): middle asks to listen here, as the double press does. Nobody's
            // exchange becomes this device's; another device's is refused calmly (`stop busy`,
            // the hub's bubble). Never `listen-end`, which would close it as "nothing heard":
            // nothing was recorded here.
            (TalkState::Listening, Middle) if !self.own => Some(self.begin(now)),
            // The second press of a double press on a reply that awaits (or right after the
            // listen opened): the listen goes on (it would end as "too short").
            (TalkState::Listening, Middle) if now - self.listen_at < SECOND_PRESS_MS => None,
            (TalkState::Listening, Middle) => {
                self.set(Talk::of(TalkState::Thinking), now, None);
                self.armed = true;
                self.mine = true;
                self.last = true;
                Some(Event::ListenEnd { text: None })
            }
            (TalkState::Listening, Bottom) | (TalkState::Thinking, _) => None,
            // The device's own "I'm back": nothing to tell the hub.
            (TalkState::Reply, Top) if self.local => {
                self.close(now);
                None
            }
            (TalkState::Reply, Top) => self.dismiss(now),
            (TalkState::Reply, Middle) if self.talk.awaits => Some(self.begin(now)),
            (TalkState::Reply, _) if self.talk.awaits => None,
            // The nod: left and right send it away, middle does nothing.
            (TalkState::Reply, Middle) if self.nod() => None,
            // Design round 8: the middle button holds a reply (again: it goes on)…
            (TalkState::Reply, Middle) if self.timed() => {
                self.clock.button = !self.clock.button;
                if self.clock.button {
                    self.hold_on(now);
                } else {
                    self.hold_off(now);
                }
                None
            }
            // …and right turns to the next part while there is one.
            (TalkState::Reply, Bottom) if self.clock.part + 1 < self.parts() => {
                self.next_part(now);
                None
            }
            (TalkState::Reply, _) => self.dismiss(now),
            // The middle button opens the detail, turns its pages and goes back (only when there
            // is one); an approval in parts without one turns to its next part.
            (TalkState::Approval, Middle) => {
                if self.has_detail() {
                    let last = self.detail_pages().saturating_sub(1);
                    self.detail = match self.detail {
                        None => Some(0),
                        Some(p) if p < last => Some(p + 1),
                        Some(_) => None,
                    };
                    if let Some(p) = self.detail {
                        self.seen_pages = self.seen_pages.max(p + 1);
                    }
                } else if self.paged() {
                    self.turn(now);
                }
                None
            }
            // A question takes no answer from a press that began before it was on screen for a
            // moment (meant for the scene, or for the last question).
            (TalkState::Approval, _) if !self.guard.takes(began) => None,
            // Yes answers only once every part of a question in parts has been on show, and the
            // detail's last page when the bubble cut the question.
            (TalkState::Approval, Bottom) if !self.seen_all(now) => None,
            (TalkState::Approval, b) => {
                let approval = self.talk.approval.clone();
                let pills = self.pills.clone();
                self.set(Talk::of(TalkState::Thinking), now, None);
                // Got it: the chosen pill fills with a check for a moment over the dots.
                self.pills = pills;
                self.got = Some((b == Bottom, now));
                self.mine = true;
                self.last = true;
                Some(Event::Talk {
                    answer: if b == Bottom { "yes" } else { "no" },
                    approval,
                    rev: self.hub_rev,
                })
            }
            // The link-lost wait: middle does nothing; a bubble that says listening cannot
            // work either. Else the middle button listens again (nearly every error ends in "try
            // again"); left and right close.
            (TalkState::Error, Middle) if !self.listens_again() => None,
            (TalkState::Error, Middle) => Some(self.begin(now)),
            (TalkState::Error, _) => {
                self.close(now);
                None
            }
        }
    }

    /// The device's own timers at `now`: listening without speech closes (and says `dismiss`),
    /// a listen at [`LISTEN_CAP_MS`] ends as the middle press ends it (`listen-end`), an error
    /// bubble closes (and says nothing).
    pub fn poll(&mut self, now: Ms) -> Option<Event> {
        match self.talk.state {
            TalkState::Listening if self.own && now - self.listen_at >= LISTEN_CAP_MS => {
                // Ended as the middle press ends it, but nobody pressed: it arms nothing.
                let armed = self.armed;
                let e = self.press(Button::Middle, now);
                self.armed = armed;
                e
            }
            TalkState::Listening if self.mine && !self.speech && now - self.since >= SILENCE_MS => {
                self.dismiss(now)
            }
            // The link stayed down for the wait: the second step, which goes by itself.
            TalkState::Error if self.waiting && now - self.since >= LINK_WAIT_MS => {
                self.link_down(now);
                None
            }
            TalkState::Error if self.timed() => self.tick(now),
            TalkState::Error if !self.waiting && now - self.since >= self.part_ms() => {
                self.close(now);
                None
            }
            TalkState::Reply if self.timed() => self.tick(now),
            _ => None,
        }
    }

    /// When the picture or the state changes next (a frame while the shrimp moves).
    pub fn next_at(&self, now: Ms) -> Option<Ms> {
        if self.rise.moving(now) {
            return Some(now + FRAME_MS);
        }
        let t = now - self.since;
        match self.talk.state {
            TalkState::Idle => None,
            TalkState::Thinking => {
                let dots = self.since + (t / DOT_STEP_MS + 1) * DOT_STEP_MS;
                let got = self.got.map(|(_, at)| at + GOT_MS).filter(|e| *e > now);
                Some(got.map_or(dots, |g| g.min(dots)))
            }
            TalkState::Listening => {
                let silence = (self.mine && !self.speech).then_some(self.since + SILENCE_MS);
                let pale = (self.mic() && self.mine && !self.speech && now < self.since + PALE_MS)
                    .then_some(self.since + PALE_MS);
                let cap = self.own.then_some(self.listen_at + LISTEN_CAP_MS);
                let cue = self.cue_step_after(now);
                let grow = self
                    .grow(now)
                    .map(|s| self.heard_at + (s as Ms + 1) * GROW_STEP_MS);
                [silence, pale, cap, cue, grow].into_iter().flatten().min()
            }
            TalkState::Error if self.waiting => Some(self.since + LINK_WAIT_MS),
            TalkState::Error if self.timed() => self.tick_at(now),
            TalkState::Error => Some(self.since + self.part_ms()),
            TalkState::Reply if self.timed() => self.tick_at(now),
            TalkState::Approval if self.paged() => {
                let (p, at) = self.page(now);
                let d = self.fit.as_ref().map_or(0, |f| f.part_ms(p));
                let e = (now - at).max(0);
                Some((at + (e / BAR_STEP_MS + 1) * BAR_STEP_MS).min(at + d))
            }
            TalkState::Reply | TalkState::Approval => None,
        }
    }

    /// Draws the overlay over `l` (the scene, already dimmed with [`dim`]) at `now`.
    pub fn push(&self, l: &mut DisplayList, now: Ms) {
        if !self.shows(now) {
            return;
        }
        let closed = crate::control::reopen(l);
        let up = self.up(now);
        let k = O.shrimp / O.view_box;
        // Whole pixels, so the eye moves with the glyph (drawn crisp at whole pixels).
        let snap = |v: f32| round(v * SCALE) / SCALE;
        let top = snap(profile::CANVAS_HEIGHT + O.shrimp_below - O.shrimp + O.rise * (1.0 - up));
        if top < profile::CANVAS_HEIGHT {
            l.cmds.push(Cmd::Glyph {
                glyph: GlyphId::Assistant,
                rect: PxRect::from_units(O.shrimp_x, top, O.shrimp, O.shrimp),
                colors: [ORANGE; 3],
                alpha: 255,
            });
            let r = k * if self.talk.state == TalkState::Listening {
                O.eye_listen
            } else {
                O.eye_talk
            };
            let (cx, cy) = (O.shrimp_x + O.eye_x * k, top + O.eye_y * k);
            if self.talk.state == TalkState::Error {
                // Oops (E3): the eye is the kit's cross.
                let (a, w) = (O.oops_arm * k, O.oops_w * k);
                let seg = crate::splash::segment;
                seg(l, (cx - a, cy - a), (cx + a, cy + a), w, K);
                seg(l, (cx + a, cy - a), (cx - a, cy + a), w, K);
            } else {
                fill(l, cx - r, cy - r, 2.0 * r, 2.0 * r, r, K);
            }
        }
        if self.open() && up >= 1.0 {
            self.push_bubble(l, now);
        }
        if closed {
            l.cmds.push(Cmd::Unclip);
        }
    }

    /// The bubble's content size and its rectangle (without the ring).
    fn bubble(&self, now: Ms) -> ((f32, f32), Rect) {
        let (cw, ch) = match self.talk.state {
            // The cap's bar under the waves (C1): the bubble grows by it.
            TalkState::Listening if self.cue(now).is_some() => {
                (level_w(), O.level_h + O.bar_gap + O.bar_h)
            }
            TalkState::Listening => (level_w(), O.level_h),
            // "Stopped at 30 s" under the dots.
            TalkState::Thinking => match self.capped {
                Some(nw) => (O.dots_w.max(nw), O.dots_h + O.note_gap + O.line_heights[1]),
                None => (O.dots_w, O.dots_h),
            },
            TalkState::Reply if self.nod() => (O.nod_w, O.nod_h),
            // E2: the warning mark, 8, the words; the dim line; the bar (not while it waits).
            TalkState::Error if self.fit.is_some() => {
                let f = self.fit.as_ref().unwrap_or_else(|| unreachable!());
                let note = self.note.as_ref().map_or(0.0, |n| n.1);
                let bar = if self.timed() {
                    O.bar_gap + O.bar_h
                } else {
                    0.0
                };
                let lines = f.lines() as f32 * f.line_height;
                let below = if self.note.is_some() {
                    O.ask_gap + O.line_heights[1]
                } else {
                    0.0
                };
                (
                    (O.warn + O.warn_gap + f.w).max(note).max(if bar > 0.0 {
                        O.bar_min_w
                    } else {
                        0.0
                    }),
                    lines + below + bar,
                )
            }
            // The detail: as many rows as its fullest page; a bar counts its pages.
            TalkState::Approval if self.detail.is_some() => {
                let n = self.detail_rows() as f32;
                let bar = if self.detail_pages() > 1 {
                    O.bar_gap + O.bar_h
                } else {
                    0.0
                };
                (
                    O.text_width,
                    n * O.line_heights[1] + (n - 1.0).max(0.0) * O.detail_row_gap + bar,
                )
            }
            TalkState::Approval if self.header().is_some() => {
                let (hw, f) = (self.header().map_or(0.0, |h| h.1), self.fit.as_ref());
                // A cut question has a bar: the bubble and the detail's pages to see.
                let (bw, bar) = if self.cut() {
                    (O.bar_min_w, O.bar_gap + O.bar_h)
                } else {
                    (0.0, 0.0)
                };
                (
                    f.map_or(0.0, |f| f.w).max(hw).max(bw),
                    O.line_heights[1]
                        + O.ask_gap
                        + f.map_or(0.0, |f| f.lines() as f32 * f.line_height)
                        + bar,
                )
            }
            _ => match &self.fit {
                // A reply's bar: under the text, as wide as the text (at least `barMinW`); a
                // reply that awaits ends its bar in the small microphone (W2), the row its height.
                // An approval in parts has the bar too (its segments count the parts).
                Some(f) if self.timed() || self.paged() => (
                    f.w.max(O.bar_min_w),
                    f.lines() as f32 * f.line_height + O.bar_gap + self.bar_row(),
                ),
                Some(f) => (f.w, f.lines() as f32 * f.line_height),
                None => (O.dots_w, O.dots_h),
            },
        };
        let w = round(cw) + 2.0 * O.pad_x;
        let h = ch + 2.0 * O.pad_y;
        let x = round(profile::CANVAS_WIDTH / 2.0 - w / 2.0);
        let y = profile::CANVAS_HEIGHT - O.bubble_bottom - h;
        ((cw, ch), Rect { x, y, w, h })
    }

    /// A gesture while the overlay is open (round 7: while the shrimp is up, touch is the
    /// overlay's, as every press is): what it does on screen at once and what goes to the hub,
    /// through the same steps as [`Overlay::press`].
    ///
    /// | The overlay               | Touch                                                        |
    /// | ------------------------- | ------------------------------------------------------------ |
    /// | listens                   | a tap on the bubble sends (middle); a flick down dismisses   |
    /// | thinks                    | a flick down dismisses                                       |
    /// | shows a reply that ends   | a tap anywhere or a flick down sends it away (a part with more to come: a tap turns to the next) |
    /// | shows a reply that awaits | a flick down dismisses (listening again stays on the button) |
    ///
    /// A finger that rests on a bubble with a bar holds it ([`Overlay::finger`]).
    /// | asks for approval         | a tap on a pill answers (each pill answers from its half of the top band, 120 × 46) |
    /// | shows an error            | a tap anywhere or a flick down closes it                     |
    ///
    /// Decided where the boards are silent (#145): a flick down on an approval does nothing
    /// (it would be "No" on the buttons; a flick never answers), and a tap on a reply that
    /// awaits does nothing (the microphone opens from a button you can feel, never from a brush
    /// of the glass). Other gestures do nothing; opening the overlay stays on the button.
    pub fn touch(&mut self, g: &Gesture, now: Ms) -> Option<Event> {
        self.touch_from(g, Some(now), now)
    }

    /// A gesture that ended at `now` whose contact began at `began` (None: not known): an
    /// approval's pill answers only from a contact that began once the question was on screen
    /// for a moment, as [`Overlay::press_from`].
    pub fn touch_from(&mut self, g: &Gesture, began: Option<Ms>, now: Ms) -> Option<Event> {
        use Button::{Bottom, Middle, Top};
        if self.cover.covered() || began.is_some_and(|b| b < self.seen_from) {
            return None;
        }
        let down = matches!(g, Gesture::Flick { dir: Dir::Down, .. });
        let tap = match *g {
            Gesture::Tap { x, y } => Some((x, y)),
            _ => None,
        };
        let b = match self.talk.state {
            TalkState::Idle => None,
            TalkState::Approval => tap.and_then(|(x, y)| {
                let [no, yes] = crate::touch::rules::pill_areas();
                // The middle pill and the bubble: more / back (the halves keep the rest); a tap
                // on the bubble of an approval in parts turns to the next part.
                let on_bubble = self.bubble(now).1.contains(x, y);
                let more = (self.has_detail() && (more_area().contains(x, y) || on_bubble))
                    || (self.paged() && on_bubble);
                if more {
                    Some(Middle)
                } else if no.contains(x, y) {
                    Some(Top)
                } else if yes.contains(x, y) {
                    Some(Bottom)
                } else {
                    None
                }
            }),
            TalkState::Listening => match tap {
                Some((x, y)) if self.bubble(now).1.contains(x, y) => Some(Middle),
                _ => down.then_some(Top),
            },
            TalkState::Reply if self.talk.awaits => down.then_some(Top),
            TalkState::Thinking => down.then_some(Top),
            TalkState::Reply if tap.is_some() && self.clock.part + 1 < self.parts() => Some(Bottom),
            TalkState::Reply | TalkState::Error => (down || tap.is_some()).then_some(Top),
        }?;
        self.press_from(b, began, now)
    }

    fn push_bubble(&self, l: &mut DisplayList, now: Ms) {
        let t = now - self.since;
        let ((cw, ch), Rect { x, y, w, h }) = self.bubble(now);
        let bottom = profile::CANVAS_HEIGHT - O.bubble_bottom;
        let r = O.radius.min(h / 2.0);
        let ring = O.ring;
        // The nod says nothing: no tail.
        let speaks = matches!(
            self.talk.state,
            TalkState::Reply | TalkState::Approval | TalkState::Error
        ) && !self.nod();
        fill(
            l,
            x - ring,
            y - ring,
            w + 2.0 * ring,
            h + 2.0 * ring,
            r + ring,
            K,
        );
        if speaks {
            l.cmds.push(Cmd::Glyph {
                glyph: GlyphId::TalkTail,
                rect: PxRect::from_units(O.tail_x, bottom + O.tail_top, O.tail, O.tail),
                colors: [K, self.surface(), self.surface()],
                alpha: 255,
            });
        }
        fill(l, x, y, w, h, r, self.surface());
        let (ix, iy) = (x + O.pad_x, y + O.pad_y);
        match self.talk.state {
            TalkState::Listening if !self.heard => {
                // No speech yet in this listen: the microphone, in the middle of the bubble
                // (the same bubble as the level's, so the first word changes only its inside).
                let mx = ix + (level_w() - O.mic) / 2.0;
                // The icon rule: centred between the top edge and the bottom edge (no bar).
                let my = icon_y(y, y + h, O.mic);
                // Pale for the last 2 s before it closes for want of speech (H2).
                let c = if self.mic_pale(now) { PALE } else { K };
                l.cmds.push(Cmd::Glyph {
                    glyph: GlyphId::Mic,
                    rect: PxRect::from_units(mx, my, O.mic, O.mic),
                    colors: [c; 3],
                    alpha: 255,
                });
            }
            TalkState::Listening if self.grow(now).is_some() => {
                // The waves grow out of the microphone (M2): the middle pair, then the next
                // rings out, in three steps, then the live level.
                let step = self.grow(now).unwrap_or(0);
                let n = O.level.len();
                for i in 0..n {
                    let ring = if i < n / 2 { n / 2 - 1 - i } else { i - n / 2 };
                    if ring > step {
                        continue;
                    }
                    let bh = O.grow[ring];
                    let bx = ix + i as f32 * O.level_step;
                    let by = iy + (O.level_h - bh) / 2.0;
                    fill(l, bx, by, O.level_bar, bh, O.level_bar / 2.0, K);
                }
            }
            TalkState::Listening => {
                // How far the bars stand up: the microphone's level, else flat in silence and
                // full while speech is heard.
                let up = match self.level {
                    Some(q) => q as f32 / crate::audio::LEVEL_STEPS as f32,
                    None if self.speech => 1.0,
                    None => 0.0,
                };
                for (i, bar) in O.level.iter().enumerate() {
                    let bh = round(O.level_bar + (bar - O.level_bar) * up);
                    let bx = ix + i as f32 * O.level_step;
                    let by = iy + (O.level_h - bh) / 2.0;
                    fill(l, bx, by, O.level_bar, bh, O.level_bar / 2.0, K);
                }
                // The cap coming (C1): a bar fills under the waves.
                if let Some(k) = self.cue(now) {
                    push_segments(l, ix, iy + O.level_h + O.bar_gap, cw, 1, 0, k);
                }
            }
            TalkState::Thinking => {
                let step = ((t / DOT_STEP_MS) % 4) as usize;
                push_dots(l, ix + (cw - O.dots_w) / 2.0, iy, step);
                if let Some(nw) = self.capped {
                    let (size, lh) = (O.text_sizes[1], O.line_heights[1]);
                    let ny = iy + O.dots_h + O.note_gap;
                    push_line(
                        l,
                        STOPPED,
                        nw,
                        ix + (cw - nw) / 2.0,
                        ny,
                        size,
                        lh,
                        DIM_ON_WHITE,
                    );
                }
            }
            TalkState::Approval if self.detail.is_some() => {
                // The detail: every labelled line whole at 15, wrapped, in pages of four rows;
                // a bar counts the pages (the middle button turns them, then goes back).
                let (size, lh) = (O.text_sizes[1], O.line_heights[1]);
                let page = self.detail.unwrap_or(0);
                let rows = self.ask.as_ref().and_then(|a| a.pages.get(page));
                for (i, row) in rows.into_iter().flatten().enumerate() {
                    let ly = iy + i as f32 * (lh + O.detail_row_gap);
                    let mut vx = ix;
                    if let Some((label, lw)) = &row.label {
                        push_line(l, label, *lw, ix, ly, size, lh, ORANGE_HALF);
                        vx += lw + O.detail_gap;
                    }
                    push_line(l, &row.text, row.w, vx, ly, size, lh, K);
                }
                let n = self.detail_pages();
                if n > 1 {
                    let by = y + h - O.pad_y - O.bar_h;
                    push_segments(l, ix, by, cw, n, page, 1.0);
                }
            }
            TalkState::Approval if self.header().is_some() => {
                // S2: who asks (server · tool) in the quiet colour at 15, then the question.
                let (size, lh) = (O.text_sizes[1], O.line_heights[1]);
                if let Some((s, sw)) = self.header() {
                    push_line(l, s, *sw, ix, iy, size, lh, ORANGE_HALF);
                }
                if let Some(f) = &self.fit {
                    let qy = iy + lh + O.ask_gap;
                    for (i, s) in f.parts[0].iter().enumerate() {
                        let ly = qy + i as f32 * f.line_height;
                        push_line(l, s, f.widths[0][i], ix, ly, f.size, f.line_height, K);
                    }
                    // The bubble cut the question (the second review of round 8): its bar says
                    // there is more to see, as a reply's parts do: the bubble's segment full,
                    // then one per page of the detail, full once it has been on show. The
                    // middle pill (more) is the way there; Yes waits for the last.
                    if self.cut() {
                        let by = qy + f.lines() as f32 * f.line_height + O.bar_gap;
                        let n = 1 + self.detail_pages();
                        push_segments(l, ix, by, cw, n, 1 + self.seen_pages, 0.0);
                    }
                }
            }
            TalkState::Error if self.fit.is_some() => {
                // E2: the warning mark leads the words, centred between the top edge and the bar
                // (the bottom edge while it waits: no bar).
                let f = self.fit.as_ref().unwrap_or_else(|| unreachable!());
                let tx = ix + O.warn + O.warn_gap;
                let lines = &f.parts[0];
                for (i, s) in lines.iter().enumerate() {
                    let ly = iy + i as f32 * f.line_height;
                    push_line(l, s, f.widths[0][i], tx, ly, f.size, f.line_height, K);
                }
                let mut below = iy + f.lines() as f32 * f.line_height;
                if let Some((n, nw)) = &self.note {
                    let (size, lh) = (O.text_sizes[1], O.line_heights[1]);
                    below += O.ask_gap;
                    // Under the words, from the mark's edge: the whole width (a command).
                    push_line(l, n, *nw, ix, below, size, lh, DIM_ON_WHITE);
                    below += lh;
                }
                let bar_top = if self.timed() {
                    below + O.bar_gap
                } else {
                    y + h
                };
                let s = O.warn;
                l.cmds.push(Cmd::Glyph {
                    glyph: GlyphId::BadgeWarning,
                    rect: PxRect::from_units(ix, icon_y(y, bar_top, s), s, s),
                    colors: [W, K, W],
                    alpha: 255,
                });
                if self.timed() {
                    self.push_bar(l, ix, bar_top, cw, now);
                }
            }
            TalkState::Reply if self.nod() => {
                // The nod: a check in the dots' box, centred (the icon rule, no bar).
                let s = O.nod_check;
                l.cmds.push(Cmd::Glyph {
                    glyph: GlyphId::MarkCheck,
                    rect: PxRect::from_units(ix + (cw - s) / 2.0, icon_y(y, y + h, s), s, s),
                    colors: [K; 3],
                    alpha: 255,
                });
            }
            _ => {
                if let Some(f) = &self.fit {
                    let p = if self.paged() {
                        self.page(now).0
                    } else {
                        self.clock.part
                    };
                    let p = p.min(f.parts.len().saturating_sub(1));
                    let lines = &f.parts[p];
                    // The text at the top: the bubble keeps its largest part's size, so the bar
                    // stays where it is from part to part. Without a bar a shorter text sits in
                    // the middle.
                    let bar = self.timed() || self.paged();
                    let iy = if bar {
                        iy
                    } else {
                        iy + (ch - lines.len() as f32 * f.line_height) / 2.0
                    };
                    for (i, s) in lines.iter().enumerate() {
                        push_line(
                            l,
                            s,
                            f.widths[p][i],
                            ix,
                            iy + i as f32 * f.line_height,
                            f.size,
                            f.line_height,
                            K,
                        );
                    }
                    if bar {
                        let by = iy + f.lines() as f32 * f.line_height + O.bar_gap;
                        let bw = w - 2.0 * O.pad_x;
                        if self.talk.awaits {
                            // W2: the bar runs into the small microphone; when it is full the
                            // microphone opens. The bar sits in the middle of the row.
                            let s = O.mic_small;
                            let bh = (s - O.bar_h) / 2.0;
                            self.push_bar(l, ix, by + bh, bw - s - O.mic_gap, now);
                            l.cmds.push(Cmd::Glyph {
                                glyph: GlyphId::Mic,
                                rect: PxRect::from_units(ix + bw - s, by, s, s),
                                colors: [K; 3],
                                alpha: 255,
                            });
                        } else {
                            self.push_bar(l, ix, by, bw, now);
                        }
                    }
                }
            }
        }
        let got = self
            .got
            .filter(|(_, at)| self.talk.state == TalkState::Thinking && now - at < GOT_MS)
            .map(|(yes, _)| yes);
        let asks = self.talk.state == TalkState::Approval;
        if let (true, Some(pills)) = (asks || got.is_some(), &self.pills) {
            for (i, (label, tw)) in pills.iter().enumerate() {
                let pw = O.pill_w.max(round(*tw) + 2.0 * O.pill_pad);
                let px = O.pill_x[i] - pw / 2.0;
                // Got it: the chosen pill white with a check, the other in the off colour. Yes
                // is off until the last part of a question in parts has been on show.
                let chosen = got.map(|yes| yes == (i == 1));
                let off = i == 1 && !self.seen_all(now);
                let (bg, fg, line) = match chosen {
                    Some(true) => (W, K, W),
                    Some(false) => (K, OFF, OFF),
                    None if off => (K, OFF, OFF),
                    None if i == 0 => (K, W, W),
                    None => (W, K, W),
                };
                fill(l, px, O.pill_top, pw, O.pill_h, O.pill_h / 2.0, bg);
                l.cmds.push(Cmd::Stroke {
                    rect: PxRect::from_units(px, O.pill_top, pw, O.pill_h),
                    radius: to_fx(O.pill_h / 2.0, SCALE),
                    width: to_fx(O.pill_border, SCALE),
                    color: line,
                    alpha: 255,
                });
                if chosen == Some(true) {
                    let s = O.pill_mark;
                    l.cmds.push(Cmd::Glyph {
                        glyph: GlyphId::MarkCheck,
                        rect: PxRect::from_units(
                            O.pill_x[i] - s / 2.0,
                            O.pill_top + (O.pill_h - s) / 2.0,
                            s,
                            s,
                        ),
                        colors: [K; 3],
                        alpha: 255,
                    });
                    continue;
                }
                let size = O.text_sizes[0];
                let lh = O.line_heights[0];
                push_line(
                    l,
                    label,
                    *tw,
                    O.pill_x[i] - tw / 2.0,
                    O.pill_top + (O.pill_h - lh) / 2.0,
                    size,
                    lh,
                    fg,
                );
            }
        }
        if asks && self.has_detail() {
            // The middle pill: more (three dots) or, in the detail, back.
            let (mw, mh) = (O.more_w, O.pill_h);
            let mx = O.more_x - mw / 2.0;
            fill(l, mx, O.pill_top, mw, mh, mh / 2.0, K);
            l.cmds.push(Cmd::Stroke {
                rect: PxRect::from_units(mx, O.pill_top, mw, mh),
                radius: to_fx(mh / 2.0, SCALE),
                width: to_fx(O.pill_border, SCALE),
                color: OFF,
                alpha: 255,
            });
            let cy = O.pill_top + mh / 2.0;
            // Back on the detail's last page; more before it.
            if self.detail.is_some_and(|p| p + 1 >= self.detail_pages()) {
                let s = O.pill_mark;
                l.cmds.push(Cmd::Glyph {
                    glyph: GlyphId::HoldBack,
                    rect: PxRect::from_units(O.more_x - s / 2.0, cy - s / 2.0, s, s),
                    colors: [DIM; 3],
                    alpha: 255,
                });
            } else {
                let d = O.more_dot;
                for k in [-1.0, 0.0, 1.0] {
                    let cx = O.more_x + k * O.more_dot_gap;
                    fill(l, cx - d, cy - d, 2.0 * d, 2.0 * d, d, DIM);
                }
            }
        }
    }
}

impl Overlay {
    /// An approval longer than one bubble (an older hub's, without the header; the review of
    /// round 8): its parts turn by themselves, each its time on screen and then from the first
    /// again, the bar's segments counting them; the middle button (a tap on the bubble) turns
    /// to the next at once. Yes answers only once the last part has been on show; No always.
    fn paged(&self) -> bool {
        self.talk.state == TalkState::Approval && self.parts() > 1
    }

    /// The approval's part on show at `now`, and when it began.
    fn page(&self, now: Ms) -> (usize, Ms) {
        let (mut p, mut at) = (self.clock.part, self.clock.at);
        let Some(f) = self.fit.as_ref().filter(|_| self.paged()) else {
            return (p, at);
        };
        let n = f.parts.len();
        let cycle: Ms = (0..n).map(|i| f.part_ms(i)).sum();
        if cycle <= 0 {
            return (p, at);
        }
        if now - at >= cycle {
            at += (now - at) / cycle * cycle;
        }
        loop {
            let d = f.part_ms(p);
            if now < at + d {
                return (p, at);
            }
            at += d;
            p = (p + 1) % n;
        }
    }

    /// Everything the approval on show says has been on screen by `now`: each of its parts, and
    /// when the bubble cut the question, the detail to its last page (the second review of
    /// round 8: the words a Yes rests on belong on the screen that asks for it).
    pub fn seen_all(&self, now: Ms) -> bool {
        self.parts_seen(now) && self.detail_seen()
    }

    /// The bubble cut the question: Yes waits for the detail's last page.
    pub fn cut(&self) -> bool {
        self.ask.as_ref().is_some_and(|a| a.cut)
    }

    /// The detail's last page has been on show (or nothing was cut).
    fn detail_seen(&self) -> bool {
        !self.cut() || self.seen_pages >= self.detail_pages()
    }

    /// Every part of the approval on show has been on screen by `now` (one part: always).
    fn parts_seen(&self, now: Ms) -> bool {
        let Some(f) = self.fit.as_ref().filter(|_| self.paged()) else {
            return true;
        };
        if self.clock.seen {
            return true;
        }
        if self.cover.covered() {
            return false;
        }
        let to_last: Ms = (self.clock.part..f.parts.len() - 1)
            .map(|i| f.part_ms(i))
            .sum();
        now >= self.clock.at + to_last
    }

    /// The person turns the approval to its next part.
    fn turn(&mut self, now: Ms) {
        let seen = self.parts_seen(now);
        let n = self.parts();
        self.clock.part = (self.page(now).0 + 1) % n;
        self.clock.at = now;
        self.clock.seen = seen || self.clock.part + 1 == n;
    }

    /// The middle button listens again on this error: not while the link-lost bubble waits,
    /// nor on a bubble that says listening cannot work (this link may not talk, voice is not
    /// set up, the link stayed down).
    fn listens_again(&self) -> bool {
        let t = self.talk.text.as_deref().unwrap_or("");
        !self.waiting && ![STOP_REFUSED, STOP_UNAVAILABLE, LINK_DOWN].contains(&t)
    }

    /// The link stayed down for [`LINK_WAIT_MS`]: [`LINK_DOWN`], which goes by itself.
    fn link_down(&mut self, now: Ms) {
        let f = self.down_fit.take();
        self.set(Talk::with_text(TalkState::Error, LINK_DOWN), now, None);
        self.fit = f;
    }

    /// The link-lost bubble waits for the link.
    pub fn waiting(&self) -> bool {
        self.waiting
    }

    /// The bubble's colour: orange when it asks (an approval, design round 8), else white.
    fn surface(&self) -> Color {
        if self.talk.state == TalkState::Approval {
            ORANGE
        } else {
            W
        }
    }

    /// The approval's header (server · tool), laid out.
    fn header(&self) -> Option<&(String, f32)> {
        self.ask.as_ref().and_then(|a| a.header.as_ref())
    }

    /// The approval has a detail view.
    pub fn has_detail(&self) -> bool {
        self.detail_pages() > 0
    }

    /// The approval shows its detail.
    pub fn detail_open(&self) -> bool {
        self.detail.is_some()
    }

    /// The detail's page on show, if it is open.
    pub fn detail_page(&self) -> Option<usize> {
        self.detail
    }

    /// How many pages the detail has.
    pub fn detail_pages(&self) -> usize {
        self.ask.as_ref().map_or(0, |a| a.pages.len())
    }

    /// The rows of the detail's fullest page (the bubble keeps its size from page to page).
    fn detail_rows(&self) -> usize {
        self.ask
            .as_ref()
            .map_or(0, |a| a.pages.iter().map(Vec::len).max().unwrap_or(0))
    }

    /// "Got it" shows: an answer was just given (no press acts meanwhile).
    fn got_shows(&self, now: Ms) -> bool {
        self.talk.state == TalkState::Thinking && self.got.is_some_and(|(_, at)| now - at < GOT_MS)
    }

    /// The reply's bar at (`x`, `y`), `w` wide: one segment per part, the earlier ones full,
    /// the one on show filling, the later ones empty (P2: the bar is the count).
    fn push_bar(&self, l: &mut DisplayList, x: f32, y: f32, w: f32, now: Ms) {
        let frac = self.bar(now).unwrap_or(0.0);
        let part = if self.paged() {
            self.page(now).0
        } else {
            self.clock.part
        };
        push_segments(l, x, y, w, self.parts().max(1), part, frac);
    }

    /// The height of a reply's bar row: the bar's, or the small microphone's at its end (W2).
    fn bar_row(&self) -> f32 {
        if self.talk.awaits {
            O.mic_small
        } else {
            O.bar_h
        }
    }
}

/// An approval laid out (design round 8, S2): who asks, and the detail view's pages.
#[derive(Clone, Debug, PartialEq)]
pub struct Ask {
    /// "Gmail · send mail" at 15, each part cut to fit the bubble (the tool keeps both ends),
    /// and its width. The place a count of the turn's approvals would lead (round 8's I1: not
    /// built).
    pub header: Option<(String, f32)>,
    /// The detail in pages of up to `detailLines` rows: every labelled line whole, its value
    /// wrapped (the review of round 8: nothing the hub put into an approval is out of reach),
    /// and, when the bubble had to cut the question, the whole question last.
    pub pages: Vec<Vec<AskRow>>,
    /// The bubble cut the question (its middle, or a tail past three parts): the whole of it is
    /// the detail's last page, and Yes waits until that page has been on show.
    pub cut: bool,
}

/// A row of an approval's detail: a line's label (on its first row) and a line of its value.
#[derive(Clone, Debug, PartialEq)]
pub struct AskRow {
    pub label: Option<(String, f32)>,
    pub text: String,
    pub w: f32,
}

impl Ask {
    fn of(t: &Talk, header: Option<(String, f32)>, question: Option<&str>, m: &dyn Measure) -> Ask {
        let s = style(O.text_sizes[1]);
        let w = O.text_width;
        let mut rows: Vec<AskRow> = Vec::new();
        for d in &t.detail {
            let (label, label_w) = cut_to(&d.label, w / 2.0, &s, m);
            let room = w - label_w - O.detail_gap;
            let lines = wrap(&d.value, &s, m, |i| if i == 0 { room } else { w });
            let mut label = Some((label, label_w));
            if lines.is_empty() {
                rows.push(AskRow {
                    label: label.take(),
                    text: String::new(),
                    w: 0.0,
                });
            }
            for line in lines {
                let lw = m.width(&line, &s);
                rows.push(AskRow {
                    label: label.take(),
                    text: line,
                    w: lw,
                });
            }
        }
        for line in question.map(|q| wrap(q, &s, m, |_| w)).unwrap_or_default() {
            let lw = m.width(&line, &s);
            rows.push(AskRow {
                label: None,
                text: line,
                w: lw,
            });
        }
        let pages = rows
            .chunks(O.detail_lines.max(1.0) as usize)
            .map(<[AskRow]>::to_vec)
            .collect();
        Ask {
            header,
            pages,
            cut: question.is_some(),
        }
    }
}

/// The header "server · tool" within the bubble's text width at 15: what fits whole; else the
/// shorter part whole (when it takes at most half) and the longer cut at its end; else each cut
/// to half. One part alone is cut to the width.
pub fn header(server: Option<&str>, tool: Option<&str>, m: &dyn Measure) -> Option<(String, f32)> {
    let s = style(O.text_sizes[1]);
    let w = O.text_width;
    fn clean(v: Option<&str>) -> Option<&str> {
        v.map(str::trim).filter(|v| !v.is_empty())
    }
    match (clean(server), clean(tool)) {
        (None, None) => None,
        (Some(a), None) => Some(cut_to(a, w, &s, m)),
        (None, Some(b)) => Some(cut_mid(b, w, &s, m)),
        (Some(a), Some(b)) => {
            const SEP: &str = " \u{b7} ";
            let room = w - m.width(SEP, &s);
            let (aw, bw) = (m.width(a, &s), m.width(b, &s));
            let (ra, rb) = if aw + bw <= room {
                (aw, bw)
            } else if aw <= room / 2.0 {
                (aw, room - aw)
            } else if bw <= room / 2.0 {
                (room - bw, bw)
            } else {
                (room / 2.0, room / 2.0)
            };
            let (a, _) = cut_to(a, ra, &s, m);
            // The tool keeps both its ends (the review of round 8: like a command).
            let (b, _) = cut_mid(b, rb, &s, m);
            let t = alloc::format!("{a}{SEP}{b}");
            let tw = m.width(&t, &s);
            Some((t, tw))
        }
    }
}

/// `text` within `w`: whole when it fits, else its start and its end around [`CUT`] (the start
/// a little shorter, as the hub's `ends`).
fn cut_mid(text: &str, w: f32, s: &TextStyle, m: &dyn Measure) -> (String, f32) {
    let tw = m.width(text, s);
    if tw <= w + 0.01 {
        return (text.into(), tw);
    }
    let chars: Vec<char> = text.chars().collect();
    for k in (0..chars.len()).rev() {
        let head = k * 45 / 100;
        let tail = k - head;
        let a: String = chars[..head].iter().collect();
        let b: String = chars[chars.len() - tail..].iter().collect();
        let cand = alloc::format!("{}{CUT}{}", a.trim_end(), b.trim_start());
        let cw = m.width(&cand, s);
        if cw <= w {
            return (cand, cw);
        }
    }
    (CUT.into(), m.width(CUT, s))
}

/// `text` within `w`: whole when it fits, else its longest start that fits with [`CUT`].
fn cut_to(text: &str, w: f32, s: &TextStyle, m: &dyn Measure) -> (String, f32) {
    let tw = m.width(text, s);
    if tw <= w + 0.01 {
        return (text.into(), tw);
    }
    let mut best = String::from(CUT);
    for (i, _) in text.char_indices().skip(1) {
        let cand = alloc::format!("{}{CUT}", text[..i].trim_end());
        if m.width(&cand, s) > w {
            break;
        }
        best = cand;
    }
    let bw = m.width(&best, s);
    (best, bw)
}

/// A text at 17 on at most `lines` lines in the text width: when it does not fit, its first
/// lines and its END on the last, after [`CUT`] (an approval's question under its header, S2;
/// what the Yes rests on is at the end, as the hub's `ends` keeps a command's tail). True when
/// it was cut.
pub fn fit_ends(text: &str, m: &dyn Measure, lines: usize) -> (Fit, bool) {
    let (size, lh) = (O.text_sizes[0], O.line_heights[0]);
    let s = style(size);
    let w = O.text_width;
    let mut l = wrap(text, &s, m, |_| w);
    let cut = l.len() > lines;
    if cut {
        l.truncate(lines.saturating_sub(1));
        l.push(cut_from(text, w, &s, m).0);
    }
    let widths: Vec<f32> = l.iter().map(|x| m.width(x, &s)).collect();
    let fw = widths.iter().fold(0.0f32, |a, b| a.max(*b));
    let f = Fit {
        size,
        line_height: lh,
        parts: alloc::vec![l],
        widths: alloc::vec![widths],
        w: fw,
    };
    (f, cut)
}

/// `text`'s end within `w` after [`CUT`]: its longest end that fits, from a word's start when
/// that end holds a whole word.
fn cut_from(text: &str, w: f32, s: &TextStyle, m: &dyn Measure) -> (String, f32) {
    let mut from = text.len();
    for (i, _) in text.char_indices().rev() {
        if m.width(&alloc::format!("{CUT}{}", text[i..].trim_start()), s) > w {
            break;
        }
        from = i;
    }
    let mut end = text[from..].trim_start();
    // Mid-word: start at the next word when there is one (no half word after the cut).
    let mid = from > 0 && !text[..from].ends_with(char::is_whitespace);
    if let (true, Some(sp)) = (mid, end.find(' ')) {
        end = end[sp..].trim_start();
    }
    let t = alloc::format!("{CUT}{end}");
    let tw = m.width(&t, s);
    (t, tw)
}

/// The middle pill's hit area (more / back): its column of the top band.
fn more_area() -> Rect {
    let h = crate::touch::rules::pill_areas()[0].h;
    Rect {
        x: O.more_x - O.more_w / 2.0,
        y: 0.0,
        w: O.more_w,
        h,
    }
}

/// A bar of `n` segments at (`x`, `y`), `w` wide: the ones before `part` full, `part` filled to
/// `frac`, the later ones empty (a reply's parts, P2; the cap's bar, C1).
fn push_segments(l: &mut DisplayList, x: f32, y: f32, w: f32, n: usize, part: usize, frac: f32) {
    let gap = O.part_gap;
    let sw = (w - gap * (n - 1) as f32) / n as f32;
    let r = O.bar_h / 2.0;
    // Whole pixels, so a step of the bar changes one column strip's rows only.
    let snap = |v: f32| round(v * SCALE) / SCALE;
    for i in 0..n {
        let sx = snap(x + i as f32 * (sw + gap));
        let sw = snap(x + i as f32 * (sw + gap) + sw) - sx;
        fill(l, sx, y, sw, O.bar_h, r, TRACK);
        let k = match i.cmp(&part) {
            core::cmp::Ordering::Less => 1.0,
            core::cmp::Ordering::Equal => frac,
            core::cmp::Ordering::Greater => 0.0,
        };
        let fw = snap(sw * k);
        if fw >= 1.0 {
            fill(l, sx, y, fw, O.bar_h, r, K);
        }
    }
}

/// The level's width: its bars and the steps between them.
fn level_w() -> f32 {
    O.level.len() as f32 * O.level_step - (O.level_step - O.level_bar)
}

/// The thinking dots in their box at (`x`, `y`): `step` 0…2 lifts that dot (black), 3 none.
fn push_dots(l: &mut DisplayList, x: f32, y: f32, step: usize) {
    let r = O.dot;
    for i in 0..3 {
        let on = i == step;
        let cx = x + r + 1.0 + i as f32 * O.dot_gap;
        let cy = y + O.dots_h / 2.0 - if on { O.dot_lift } else { 0.0 };
        fill(
            l,
            cx - r,
            cy - r,
            2.0 * r,
            2.0 * r,
            r,
            if on { K } else { PALE },
        );
    }
}

fn fill(l: &mut DisplayList, x: f32, y: f32, w: f32, h: f32, r: f32, color: Color) {
    l.cmds.push(Cmd::Fill {
        rect: PxRect::from_units(x, y, w, h),
        radii: [to_fx(r, SCALE); 4],
        color,
        alpha: 255,
    });
}

#[allow(clippy::too_many_arguments)]
fn push_line(l: &mut DisplayList, s: &str, w: f32, x: f32, y: f32, size: f32, lh: f32, c: Color) {
    let t = TextLine {
        x,
        y,
        w,
        line_height: lh,
        size,
        weight: O.weight as u16,
        letter_spacing: 0.0,
        color: c,
        text: s.into(),
        align: 0.0,
    };
    l.push_text(&t, x, y, 1.0, c, 255);
}

// ---------------------------------------------------------------------------------------------
// The dim

/// A colour kept at `keep` (each channel, rounded).
pub fn dim_color(c: Color, keep: f32) -> Color {
    let k = (keep.clamp(0.0, 1.0) * 256.0) as u32;
    let ch = |s: u32| ((((c.0 >> s) & 0xFF) * k + 128) >> 8).min(255) << s;
    Color(ch(16) | ch(8) | ch(0))
}

/// The scene under the overlay: every colour of its commands at `Overlay.dim`. A second
/// palette, not a translucent layer: no pixel blends, and a scene that does not change keeps
/// the same commands frame after frame.
pub fn dim(l: &mut DisplayList) {
    let keep = O.dim;
    for c in &mut l.cmds {
        match c {
            Cmd::Fill { color, .. }
            | Cmd::Stroke { color, .. }
            | Cmd::Arc { color, .. }
            | Cmd::Bits { color, .. }
            | Cmd::Quad { color, .. } => *color = dim_color(*color, keep),
            Cmd::Text(t) => t.color = dim_color(t.color, keep),
            Cmd::Glyph { colors, .. } => {
                for c in colors.iter_mut() {
                    *c = dim_color(*c, keep);
                }
            }
            Cmd::Clip { .. } | Cmd::Unclip => {}
        }
    }
}

#[cfg(test)]
mod tests;
