//! Touch (#145): design round 7's **B · direct, as flicks**, the user's pick on #105. You touch
//! the thing itself and flick the stack; every gesture is a press the OS already has, nothing
//! follows the finger and nothing is drawn for touch.
//!
//! - [`Recogniser`]: a contact's samples become at most one gesture: a **tap** (released within
//!   [`TAP_MS`] after moving less than [`TAP_TRAVEL`]), a **flick** in one of four directions
//!   (decided the moment it has travelled [`FLICK_TRAVEL`] within [`FLICK_MS`], mostly
//!   straight), and whether it started in the top edge's band ([`EDGE_BAND`]). Nothing else:
//!   touch has no hold (a contact that rests [`TAP_MS`] is a grip and is ignored, also when it
//!   moves or lifts later), and two contacts or more ignore touch until [`PALM_QUIET_MS`] after
//!   the last one lifts. It decides once per contact, on release or on crossing the flick's
//!   distance; it never tracks the finger frame by frame.
//! - [`target`]: what a point hits: an option of an ask (its hit area grown to [`TARGET`] where
//!   the picture is smaller), a pane, the roster of the grid (not built yet), or nothing.
//! - [`rules`]: the round's table, a gesture and what is on screen to an [`rules::Action`] (the
//!   scene, the control centre); the overlay's share is [`crate::overlay::Overlay::touch`].
//! - [`cst92xx`]: the C6 board's touch controller (a Hynitron CST9220, CST92xx family): its report
//!   parsed and placed on the screen. The firmware's driver does the bus.
//!
//! The simulator follows the same numbers (`metrics.Touch` in `tokens.json`) and the same
//! gesture traces (`packages/schema/touch-gestures.json`), checked on both sides
//! (`packages/lab/src/sim/touch.ts`).
//!
//! Coordinates are design units (the 240 square), times ms on any monotonic clock.

pub mod cst92xx;
pub mod rows;
pub mod rules;
pub mod target;
#[cfg(test)]
mod tests;

use crate::time::Ms;
use crate::tokens::metrics::TOUCH as T;

/// A tap moves less than this (2 mm).
pub const TAP_TRAVEL: f32 = T.tap_travel;
/// A tap is released within this; a contact that rests longer is a grip, never a gesture.
pub const TAP_MS: Ms = T.tap_ms as Ms;
/// A flick has travelled this far (4 mm)…
pub const FLICK_TRAVEL: f32 = T.flick_travel;
/// …within this long after the contact began.
pub const FLICK_MS: Ms = T.flick_ms as Ms;
/// …mostly straight: along its axis at least this many times across it.
pub const STRAIGHT: f32 = T.straight;
/// Two contacts or more: touch is ignored until this long after the last one lifts.
pub const PALM_QUIET_MS: Ms = T.palm_quiet_ms as Ms;
/// The top edge's band (4 mm, where the buttons are): a flick down from it opens the tiles.
pub const EDGE_BAND: f32 = T.edge_band;
/// A rightward flick that began this close to the left edge opens the shelf (#252): as wide as
/// the top edge's band, its own token.
pub const SHELF_BAND: f32 = T.shelf_band;
/// An option answers only once its pane has been at rest this long.
pub const LIVE_MS: Ms = T.live_ms as Ms;
/// Whether an option under a finger may answer (the device review): nothing on screen moves,
/// and both the scene and the option's widget have stood still for [`LIVE_MS`] **before the
/// finger landed** at `down`. An ask that arrived, moved or changed under a finger already
/// resting on the glass answers nothing: a tap is up to [`TAP_MS`] long, longer than
/// [`LIVE_MS`], so counting from the release would let a tap answer a question that came after
/// the finger aimed. `still`: when the scene last moved or changed; `changed`: when the
/// option's widget last changed in place (a `define` or `patch`), if it did.
pub fn live(down: Ms, moving: bool, still: Ms, changed: Option<Ms>) -> bool {
    !moving && down - still >= LIVE_MS && !matches!(changed, Some(c) if down - c < LIVE_MS)
}

/// A target that acts has a hit area of at least this (7 mm) in both directions.
pub const TARGET: f32 = T.target;
/// A target that only navigates may be this low at the full width.
pub const NAVIGATE: f32 = T.navigate;

/// What the touch panel reports: how many contacts, and where the first one is.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    pub contacts: u8,
    pub x: f32,
    pub y: f32,
}

impl Sample {
    pub fn up() -> Sample {
        Sample {
            contacts: 0,
            x: 0.0,
            y: 0.0,
        }
    }

    pub fn at(x: f32, y: f32) -> Sample {
        Sample { contacts: 1, x, y }
    }
}

/// Which way a flick went (the finger's way: up is towards the buttons).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dir {
    Up,
    Down,
    Left,
    Right,
}

impl Dir {
    pub fn name(self) -> &'static str {
        match self {
            Dir::Up => "up",
            Dir::Down => "down",
            Dir::Left => "left",
            Dir::Right => "right",
        }
    }

    /// Sideways.
    pub fn side(self) -> bool {
        matches!(self, Dir::Left | Dir::Right)
    }
}

/// A gesture: where the contact began, and what it did.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Gesture {
    Tap {
        x: f32,
        y: f32,
    },
    /// `edge`: it began in the top edge's band ([`EDGE_BAND`]).
    Flick {
        dir: Dir,
        x: f32,
        y: f32,
        edge: bool,
    },
}

impl Gesture {
    /// Where the contact began.
    pub fn at(&self) -> (f32, f32) {
        match *self {
            Gesture::Tap { x, y } | Gesture::Flick { x, y, .. } => (x, y),
        }
    }

    /// A flick down that began in the top edge's band: the tiles.
    pub fn from_top_edge(&self) -> bool {
        matches!(
            self,
            Gesture::Flick {
                dir: Dir::Down,
                edge: true,
                ..
            }
        )
    }
}

/// What the recogniser says about a contact. Every [`Touch::Down`] is followed by exactly one
/// [`Touch::Gesture`] or [`Touch::Cancel`]; a contact ignored from the start says nothing.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Touch {
    /// One finger came down here: a dark screen wakes, an option shows itself pressed.
    Down {
        x: f32,
        y: f32,
    },
    Gesture(Gesture),
    /// The contact will be no gesture (it rests, slid between a tap and a flick, a second
    /// finger came, it went too slowly): a pressed option lets go.
    Cancel,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum State {
    Idle,
    /// One contact, undecided: where and when it began, where it is.
    Down {
        x: f32,
        y: f32,
        t: Ms,
        lx: f32,
        ly: f32,
    },
    /// The contact decided (a gesture, a cancel) or was ignored from the start: nothing more
    /// until every finger is up; then quiet until `quiet` (a contact that came down while touch
    /// was quiet keeps the quiet's end).
    Spent {
        quiet: Ms,
    },
    /// Two contacts or more: nothing until they are all up, then [`State::Quiet`].
    Palm,
    /// Nothing before `until`.
    Quiet {
        until: Ms,
    },
}

/// One contact at a time to at most one gesture; see the module.
#[derive(Clone, Debug)]
pub struct Recogniser {
    state: State,
}

impl Default for Recogniser {
    fn default() -> Self {
        Recogniser { state: State::Idle }
    }
}

impl Recogniser {
    /// A sample from the panel at `t`.
    pub fn feed(&mut self, s: Sample, t: Ms) -> Option<Touch> {
        if let Some(out) = self.poll(t) {
            // A grip that ran out between two samples: say so; this sample belongs to it (a spent
            // contact says nothing more).
            let _ = self.feed(s, t);
            return Some(out);
        }
        match (self.state, s.contacts) {
            (State::Quiet { until }, n) if t < until => {
                self.state = match n {
                    0 => State::Quiet { until },
                    1 => State::Spent { quiet: until },
                    _ => State::Palm,
                };
                None
            }
            (State::Quiet { .. } | State::Idle, 0) => {
                self.state = State::Idle;
                None
            }
            (State::Quiet { .. } | State::Idle, 1) => {
                self.state = State::Down {
                    x: s.x,
                    y: s.y,
                    t,
                    lx: s.x,
                    ly: s.y,
                };
                Some(Touch::Down { x: s.x, y: s.y })
            }
            (State::Quiet { .. } | State::Idle, _) => {
                self.state = State::Palm;
                None
            }
            (State::Down { .. }, n) if n >= 2 => {
                self.state = State::Palm;
                Some(Touch::Cancel)
            }
            (
                State::Down {
                    x,
                    y,
                    t: t0,
                    lx,
                    ly,
                },
                0,
            ) => {
                self.state = State::Idle;
                // The last point the panel gave (a lift carries none).
                if t - t0 < TAP_MS && sq(lx - x, ly - y) < TAP_TRAVEL * TAP_TRAVEL {
                    Some(Touch::Gesture(Gesture::Tap { x, y }))
                } else {
                    Some(Touch::Cancel)
                }
            }
            (State::Down { x, y, t: t0, .. }, _) => {
                let (dx, dy) = (s.x - x, s.y - y);
                self.state = State::Down {
                    x,
                    y,
                    t: t0,
                    lx: s.x,
                    ly: s.y,
                };
                if sq(dx, dy) < FLICK_TRAVEL * FLICK_TRAVEL {
                    return None;
                }
                self.state = State::Spent { quiet: 0 };
                let (ax, ay) = (dx.abs(), dy.abs());
                let straight = ax.max(ay) >= STRAIGHT * ax.min(ay);
                if t - t0 > FLICK_MS || !straight {
                    return Some(Touch::Cancel);
                }
                let dir = if ay >= ax {
                    if dy < 0.0 {
                        Dir::Up
                    } else {
                        Dir::Down
                    }
                } else if dx < 0.0 {
                    Dir::Left
                } else {
                    Dir::Right
                };
                Some(Touch::Gesture(Gesture::Flick {
                    dir,
                    x,
                    y,
                    edge: y < EDGE_BAND,
                }))
            }
            (State::Spent { quiet }, 0) => {
                self.state = if t < quiet {
                    State::Quiet { until: quiet }
                } else {
                    State::Idle
                };
                None
            }
            (State::Spent { .. }, n) if n >= 2 => {
                self.state = State::Palm;
                None
            }
            (State::Spent { .. }, _) => None,
            (State::Palm, 0) => {
                self.state = State::Quiet {
                    until: t + PALM_QUIET_MS,
                };
                None
            }
            (State::Palm, _) => None,
        }
    }

    /// A missing controller report cannot prove a lift or exclude a second finger.
    /// Ignore the rest of the contact, including the usual quiet time after a palm.
    pub fn lost_report(&mut self) -> Option<Touch> {
        let cancel = matches!(self.state, State::Down { .. });
        self.state = State::Palm;
        cancel.then_some(Touch::Cancel)
    }

    /// The time alone: a contact that rested [`TAP_MS`] is a grip (a pressed option lets go).
    pub fn poll(&mut self, now: Ms) -> Option<Touch> {
        if let State::Down { t, .. } = self.state {
            if now - t >= TAP_MS {
                self.state = State::Spent { quiet: 0 };
                return Some(Touch::Cancel);
            }
        }
        None
    }

    /// When [`Recogniser::poll`] has something to say next.
    pub fn next_at(&self) -> Option<Ms> {
        match self.state {
            State::Down { t, .. } => Some(t + TAP_MS),
            _ => None,
        }
    }

    /// A finger is on the glass (the driver reads the panel once more if no report comes).
    pub fn down(&self) -> bool {
        matches!(
            self.state,
            State::Down { .. } | State::Spent { .. } | State::Palm
        )
    }
}

/// The square of a distance (`core` has no square root; `num` neither).
fn sq(dx: f32, dy: f32) -> f32 {
    dx * dx + dy * dy
}
