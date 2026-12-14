//! The rule set (round 7, `R7TouchRules`): a gesture and what is on screen to what it does.
//! Every gesture is a press the OS already has; only a tap on a target of [`super::TARGET`]
//! acts, a flick only navigates or puts away the widget it began on (never a question).
//!
//! | Gesture                       | Does                                                                     | The same on the buttons            |
//! | ----------------------------- | ------------------------------------------------------------------------ | ---------------------------------- |
//! | tap a pane, a strip, a peek   | opens it; on the open pane, full screen; at full screen, back to the stack | middle, on the thing you touch     |
//! | tap a roster icon, "+N"       | points at it; on the pointed one, opens it; on the opened item, back to the grid | left or right to it; middle   |
//! | tap an option, a pill         | answers, at once (no hold)                                               | hold left or right; in the overlay a short press |
//! | tap a tile                    | presses it; the ring goes with the finger                                | left or right to it, then middle   |
//! | flick up / down               | the next / the previous widget, pane or agent of a grid                  | right / left                       |
//! | flick to the side             | puts away: dismisses what is finished, hides what is alive (round 9)     | hold left                          |
//! | flick down from the top edge  | opens the tiles; a flick up closes them                                  | hold middle                        |
//! | flick down on the overlay     | the shrimp sinks ([`crate::overlay::Overlay::touch`])                    | left                               |
//! | a hold, two fingers           | nothing                                                                  |                                    |
//!
//! Decided where the boards are silent (#145, the calmest reading of the table):
//!
//! - **A tap on nothing** (empty black, a separator's far side, the device's own screens) does
//!   nothing; on "Pairing paused" a tap asks again, as a press does ("Press or tap to retry").
//! - **An option that is not live yet** (its pane moving, or at rest under [`super::LIVE_MS`])
//!   does nothing and shows nothing pressed: no answer under a finger that aimed elsewhere, and
//!   no navigation either (a tap on "Yes" never opens the pane instead).
//! - **A flick during a move** navigates like a press during a move: the next scene starts from
//!   where the panes are. A flick that starts on an option navigates (flicks never answer).
//! - **A sideways flick** puts away the widget under the finger (in full screen the one in
//!   view, in a stack the pane it began on, a peek itself), as the hold of left does
//!   ([`crate::shelf::put_away`], #251): a notice is dismissed, a calm or working widget hidden
//!   (the hub decides; a hub older than the shelf is sent only notices). An open question:
//!   nothing (folding an ask with a flick is round 9's life epic, not built).
//! - **In the tiles:** a tap on a tile rings and presses it; a tap on the battery's detail goes
//!   back to the tiles (the middle press, which the page offers as "Back"); on "This shrimp" a
//!   tap on Back or Forget (each half of the screen's bottom 63 units) answers, as a hold of left
//!   or right does; on "Power off?" and "Forget <hub>?" a tap on an option answers; a flick up
//!   closes the control centre from any page; other gestures there do nothing.
//! - **The grid's roster** (#223; round 7: "the nearest icon wins"): only on a grid alone full
//!   screen with a pointer ([`Scene::grid`]); in a stack, a split or a column the grid is one
//!   pane and a tap opens it. A tap on an icon points at its item (on "+N", at the first item
//!   without an icon); on the place the bar is under, it opens the item as middle does; on the
//!   opened item it goes back to the grid. A tap on the hero is a tap on the pane, as before.
//!   Like an option, the roster and the opened item take taps only on a scene at rest
//!   (`live`): during a move they do nothing.
//!   Pointing is the device's own, as the buttons' steps are: the hub never hears of it.
//! - **The device's own moments** (#147, [`splash`]): a tap on the QR code's pane shows the code
//!   alone, larger, and any tap there goes back; on "Can't verify the hub" a tap opens "This
//!   shrimp"; on "Pairing paused" a tap asks again; the splash and the empty state take none.

use alloc::string::String;

use super::target::{self, Roster, Target};
use super::{Dir, Gesture};
use crate::buttons::Button;
use crate::control::{self, Control, Effect, Page, Status, TILES};
use crate::font::Measure;
use crate::frame::{Frame, Rect};
use crate::input::ButtonChoice;
use crate::time::Ms;
use crate::tokens::metrics::TOUCH;
use crate::widget::Widget;

/// What a gesture on the hub's scene does.
#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    None,
    /// A pane, a strip, a peek: to the hub as `tap` (the middle button on that pane).
    Tap(String),
    /// A rightward flick from the left edge's band ([`super::SHELF_BAND`]) where the shelf opens:
    /// to the hub as `shelf` (#252).
    Shelf,
    /// A tap on the shelf's hero or its pointed icon: bring the pointed widget back, to the hub
    /// as `choose` ([`crate::hub::Hub::shelf_choice`], #252).
    Bring,
    /// An option: answered on the device at once ("got it"), `choose` to the hub.
    Answer(ButtonChoice, usize),
    /// Flick up (next: [`Button::Bottom`]) or down (previous: [`Button::Top`]): the short press.
    Step(Button),
    /// A sideways flick on what can be put away: to the hub as `dismiss` (it dismisses a notice
    /// and hides what is alive).
    Dismiss(String),
    /// A flick down from the top edge: the control centre.
    Tiles,
    /// A tap on a roster place of the grid alone full screen: point at that item
    /// ([`crate::hub::Hub::point`]); on the device only.
    Point(usize),
    /// A tap on the pointed place, or on the opened item: the grid's middle press, which opens
    /// the item or goes back to the grid ([`crate::hub::Hub::toggle_open`]); on the device only.
    Open,
}

/// What is on screen for [`scene`]: the frame drawn (a pane can be touched all through its
/// move), the widgets, which were answered on this device, and whether options are live (the
/// scene at rest for [`super::LIVE_MS`]).
pub struct Scene<'a, 'w> {
    pub frame: &'a Frame,
    pub widget: &'a dyn Fn(&str) -> Option<&'w Widget>,
    pub answered: &'a dyn Fn(&str) -> bool,
    pub live: bool,
    pub now: Ms,
    pub measure: &'a dyn Measure,
    /// The grid shown alone full screen with a pointer, and whether one of its items is open
    /// ([`crate::hub::Hub::pointer_grid`]): its roster takes taps.
    pub grid: Option<(&'a str, bool)>,
    /// The hub's shelf level (`welcome`'s `shelf`, [`crate::hub::Hub::shelf`]): from
    /// [`crate::shelf::HUB_HIDES`] a flick hides what is alive.
    pub shelf: u8,
}

/// A gesture on the hub's scene.
pub fn scene(g: &Gesture, s: &Scene) -> Action {
    if g.from_top_edge() {
        return Action::Tiles;
    }
    let (x, y) = g.at();
    // The device's own panes (ids starting with `~`: the "No hub" strip) are nothing here.
    let hit = || match target::at(s.frame, s.widget, s.answered, s.now, s.measure, x, y) {
        Target::Pane { widget, .. } if widget.starts_with('~') => Target::Nothing,
        t => t,
    };
    match *g {
        Gesture::Tap { .. } => match hit() {
            Target::Option { choice, index } if s.live => Action::Answer(choice, index),
            Target::Option { .. } | Target::Nothing => Action::None,
            Target::Pane { widget, .. } => {
                roster_tap(s, &widget, x, y).unwrap_or(Action::Tap(widget))
            }
        },
        // From the left edge's band (where the hint is) a flick right is the shelf's, never a
        // put-away: it opens the shelf if there is one to open, else it does nothing (the hint
        // also shows for what waits for room, #252).
        Gesture::Flick {
            dir: Dir::Right, x, ..
        } if x < super::SHELF_BAND => {
            if crate::shelf::opens(s.frame, s.shelf) {
                Action::Shelf
            } else {
                Action::None
            }
        }
        Gesture::Flick { dir: Dir::Up, .. } => Action::Step(Button::Bottom),
        Gesture::Flick { dir: Dir::Down, .. } => Action::Step(Button::Top),
        Gesture::Flick { .. } => {
            let id = match hit() {
                Target::Option { choice, .. } => choice.widget,
                Target::Pane { widget, .. } => widget,
                Target::Nothing => return Action::None,
            };
            // An item opened from the grid (#244) puts nothing away: back to the grid first.
            if s.grid.is_some_and(|(g, open)| open && g == id) {
                return Action::None;
            }
            match (s.widget)(&id).and_then(|w| crate::shelf::put_away(w, s.shelf)) {
                Some(_) => Action::Dismiss(id),
                None => Action::None,
            }
        }
    }
}

/// A tap on pane `widget` that the grid's roster takes ([`Scene::grid`]): None for any other.
fn roster_tap(s: &Scene, widget: &str, x: f32, y: f32) -> Option<Action> {
    let (grid, open) = s.grid.filter(|g| g.0 == widget)?;
    let shelf = grid == crate::shelf::SHELF_WIDGET;
    // As an option: only on a scene at rest (`live`). During a move the frame's places are the
    // old scene's while the grid is the new one's; a tap then does nothing, not a wrong item.
    if open {
        return Some(if s.live { Action::Open } else { Action::None });
    }
    let w = (s.widget)(widget)?;
    let (items, pointer) = w.entities()?;
    let p = s.frame.panes.iter().find(|p| p.widget == grid)?;
    match target::roster_at(p, w, s.now, s.measure, x, y) {
        // The shelf's hero (anywhere off the roster): bring the pointed widget back.
        Roster::Outside if shelf => Some(if s.live { Action::Bring } else { Action::None }),
        Roster::Outside => None,
        _ if !s.live => Some(Action::None),
        Roster::Icon(i) if shelf && i == pointer.min(roster_last(items.len())) => {
            Some(Action::Bring)
        }
        Roster::StepOn => Some(Action::Step(Button::Bottom)),
        // "+N" is the place of every item without an icon: the bar under it is "pointed".
        Roster::Icon(i) if i == pointer.min(roster_last(items.len())) => Some(Action::Open),
        Roster::Icon(i) => Some(Action::Point(i)),
    }
}

/// The last place of a full screen roster of `n` items ("+N" when more come than places).
fn roster_last(n: usize) -> usize {
    let places = crate::tokens::metrics::ENTITIES
        .places
        .get(crate::tokens::Step::Full) as usize;
    n.min(places).saturating_sub(1)
}

/// The tile under `(x, y)`: each answers from its cell (54 with 9 between: a cell of 63).
pub fn tile_at(x: f32, y: f32) -> Option<usize> {
    let cell = TOUCH.tile_cell;
    let gap = cell - 54.0;
    let (x0, y0) = (30.0 - gap / 2.0, 54.0 - gap / 2.0);
    let (cx, cy) = ((x - x0) / cell, (y - y0) / cell);
    if cx < 0.0 || cy < 0.0 || cx >= 3.0 || cy >= 2.0 {
        return None;
    }
    let i = cy as usize * 3 + cx as usize;
    (i < TILES.len()).then_some(i)
}

/// A gesture in the control centre whose finger went down at `began`: what it asks of the
/// firmware (as [`Control::press`], [`Control::tap`] and [`Control::leave`] say it),
/// [`Effect::Close`] to leave the control centre (on the trust question a flick up is its No).
pub fn control(
    c: &mut Control,
    g: &Gesture,
    began: Ms,
    now: Ms,
    st: &Status,
    m: &dyn Measure,
) -> Effect {
    // A touch that began before the trust question was seen does nothing on it: no answer, and
    // no leaving it (a No).
    if !c.accepts(began) {
        return Effect::None;
    }
    // A flick up leaves on purpose: on the trust question that is its No.
    if let Gesture::Flick { dir: Dir::Up, .. } = g {
        return c.leave(began, now);
    }
    let Gesture::Tap { x, y } = *g else {
        return Effect::None;
    };
    match c.page {
        Page::Tiles => match tile_at(x, y) {
            Some(i) => {
                c.ring = i;
                c.press(Button::Middle, now, st)
            }
            None => Effect::None,
        },
        Page::Battery => c.press(Button::Middle, now, st),
        Page::Shrimp => {
            if y < control::SHRIMP_BUTTONS_TOP {
                return Effect::None;
            }
            c.tap(u8::from(x >= 120.0), began, now, st)
        }
        // The "Older hub" card: a tap on its pill (the right half of the top band, as on
        // "Update?") opens the question; anywhere else nothing (the card stands).
        Page::Older => match crate::update::ask::Choice::at(x, y) {
            Some(crate::update::ask::Choice::Update) => c.tap(1, began, now, st),
            _ => Effect::None,
        },
        Page::Confirm | Page::Forget | Page::Trust { .. } | Page::GoBack => {
            let Some(w) = c.question(st.hub.as_deref()) else {
                return Effect::None;
            };
            let frame = control::confirm_frame_of(&w);
            match target::at(
                &frame,
                &|id| (id == w.id).then_some(&w),
                &|_| false,
                0,
                m,
                x,
                y,
            ) {
                // A tap on Yes on a question that matters gives nothing (`control::QUESTION_YES_BY_TAP`).
                Target::Option { choice, index } => c.tap(choice.options[index].0, began, now, st),
                _ => Effect::None,
            }
        }
    }
}

/// What a gesture does on the device's own moments (#147).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Moment {
    None,
    /// The code screen: show the QR code alone, larger (or back from it).
    Larger,
    /// "Can't verify the hub": open "This shrimp".
    ThisShrimp,
    /// "Pairing paused": ask again.
    Retry,
}

/// The screen a gesture lands on, for [`moment`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum On {
    /// The code and the digits; `large`: the code alone.
    Code {
        large: bool,
    },
    CantVerify,
    Paused,
    /// The splash, checking, a wrong code, the celebration, the empty state: nothing to tap.
    Other,
}

/// A gesture on the device's own moments: only taps act. The flick from the top edge opens the
/// tiles everywhere ([`super::Gesture::from_top_edge`], the caller's).
pub fn moment(g: &Gesture, on: On) -> Moment {
    let Gesture::Tap { y, .. } = *g else {
        return Moment::None;
    };
    match on {
        On::Code { large: true } => Moment::Larger,
        On::Code { large: false } if y < crate::splash::QR_PANE_H => Moment::Larger,
        On::CantVerify => Moment::ThisShrimp,
        On::Paused => Moment::Retry,
        _ => Moment::None,
    }
}

/// The overlay's pills' hit areas: each half of the top band (120 × 46), No then Yes.
pub fn pill_areas() -> [Rect; 2] {
    let (w, h) = (TOUCH.pill_hit_w, TOUCH.pill_hit_h);
    [
        Rect {
            x: 0.0,
            y: 0.0,
            w,
            h,
        },
        Rect { x: w, y: 0.0, w, h },
    ]
}
