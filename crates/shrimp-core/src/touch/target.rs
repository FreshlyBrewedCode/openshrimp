//! What a point on the screen hits (round 7, `R7TouchTargets`). Two classes:
//!
//! - **A target that acts** (an option of an ask, a tile, the overlay's pills) has a hit area of
//!   at least [`TARGET`] × [`TARGET`]; the hit area may be larger than the picture, and two
//!   neighbours meet in the middle of their gap. Nothing is drawn larger for touch.
//! - **A target that navigates** (a pane, a strip, a peek) may be as low as [`super::NAVIGATE`]
//!   at the full width: a miss is the wrong pane, which shows at once and costs one tap.
//!
//! | Element                           | Drawn            | Hit area                                              |
//! | --------------------------------- | ---------------- | ----------------------------------------------------- |
//! | choice buttons, full              | 85 × 46          | as drawn                                              |
//! | choice buttons, opened pane, half | 85 × 40          | into the padding below, to the pane's bottom; the two meet in the middle |
//! | choice buttons, a third           | 86 × 34, 8 apart | the pane's lower 44 (or more), split in the middle   |
//! | a pane, a strip, a peek           | 240 × 30 and up  | the pane                                              |
//! | a roster icon (the grid)          | 22, cell 30 × 36 | the nearest icon wins ([`roster`]; the grid is not built yet) |
//!
//! Never a target: the position dots, badges, pips, the hold mark, list rows and toggles (rows
//! of 26 would need 44 to be ticked by touch: a later round).

use alloc::string::String;
use alloc::vec::Vec;

use super::TARGET;
use crate::font::Measure;
use crate::frame::{Frame, FramePane, Rect};
use crate::input::ButtonChoice;
use crate::layout::{layout, Pane};
use crate::time::Ms;
use crate::widget::Widget;

/// The fallback the round names for the grid's roster: if icons of 22 in cells of 30 × 36 prove
/// too small under a finger on the panel, a tap anywhere on the roster steps on (as right does)
/// instead of picking the nearest icon. Off until the panel says otherwise.
pub const ROSTER_STEPS_ON: bool = false;

/// A point's target.
#[derive(Clone, Debug, PartialEq)]
pub enum Target {
    /// An option of an unanswered ask whose buttons show (`index` 0 is the first, the left one).
    Option {
        choice: ButtonChoice,
        index: usize,
    },
    /// A pane (`peek`: the peek rising over the others).
    Pane {
        widget: String,
        peek: bool,
    },
    Nothing,
}

impl Rect {
    pub fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
}

/// The hit areas of an ask's two buttons (`buttons`, screen units, first then second) in its
/// pane `pane`. A button at least [`TARGET`] high is its own hit area; a lower one reaches down
/// into the padding to the pane's bottom (at least the pane's lower [`TARGET`]), and the two
/// share the pane's width, split in the middle of their gap.
pub fn option_areas(buttons: [Rect; 2], pane: Rect) -> [Rect; 2] {
    if buttons.iter().all(|b| b.h >= TARGET) {
        return buttons;
    }
    let bottom = pane.y + pane.h;
    let top = buttons
        .iter()
        .map(|b| b.y)
        .fold(f32::MAX, f32::min)
        .min(bottom - TARGET)
        .max(pane.y);
    let (first, second) = (buttons[0], buttons[1]);
    let mid = if first.x <= second.x {
        (first.x + first.w + second.x) / 2.0
    } else {
        (second.x + second.w + first.x) / 2.0
    };
    let left = Rect {
        x: pane.x,
        y: top,
        w: mid - pane.x,
        h: bottom - top,
    };
    let right = Rect {
        x: mid,
        y: top,
        w: pane.x + pane.w - mid,
        h: bottom - top,
    };
    if first.x <= second.x {
        [left, right]
    } else {
        [right, left]
    }
}

/// The ask's options in a pane at rest: its choice and the two hit areas (screen units). None
/// when the pane shows no unanswered Choice with both buttons.
pub fn options(
    p: &FramePane,
    w: &Widget,
    now: Ms,
    measure: &dyn Measure,
) -> Option<(ButtonChoice, [Rect; 2])> {
    let size = p.layout_size();
    let l = layout(
        w,
        &Pane {
            size,
            corners: p.content_corners(),
            surface: Some(p.surface),
            step: None,
            answer: None,
        },
        now,
        measure,
    );
    let first = l.hits.first()?;
    let mut hits: Vec<_> = l
        .hits
        .iter()
        .filter(|h| h.element == first.element)
        .collect();
    if hits.len() != 2 {
        return None;
    }
    hits.sort_by(|a, b| {
        (a.y, a.x)
            .partial_cmp(&(b.y, b.x))
            .unwrap_or(core::cmp::Ordering::Equal)
    });
    let el = w.elements.get(first.element as usize)?;
    let (dx, dy) = (
        p.rect.x + (p.rect.w - size.w) / 2.0,
        p.rect.y + (p.rect.h - size.h) / 2.0,
    );
    let rect = |i: usize| Rect {
        x: hits[i].x + dx,
        y: hits[i].y + dy,
        w: hits[i].w,
        h: hits[i].h,
    };
    let choice = ButtonChoice {
        widget: p.widget.clone(),
        element: first.element,
        key: el.key.clone(),
        options: [
            (hits[0].option, hits[0].value.clone()),
            (hits[1].option, hits[1].value.clone()),
        ],
        rev: w.rev,
    };
    Some((choice, option_areas([rect(0), rect(1)], p.rect)))
}

/// What `(x, y)` hits in `frame`: an option of an unanswered ask (`answered` says which
/// widgets were answered on this device), else the pane under it (a peek first: it is drawn
/// over the others), else nothing.
pub fn at<'w>(
    frame: &Frame,
    widget: &dyn Fn(&str) -> Option<&'w Widget>,
    answered: &dyn Fn(&str) -> bool,
    now: Ms,
    measure: &dyn Measure,
    x: f32,
    y: f32,
) -> Target {
    let shown = |p: &&FramePane| p.rect.w >= 0.5 && p.rect.h >= 0.5 && p.opacity > 0.0;
    let pane = frame
        .panes
        .iter()
        .filter(shown)
        .filter(|p| p.peek.is_some())
        .chain(
            frame
                .panes
                .iter()
                .filter(shown)
                .filter(|p| p.peek.is_none()),
        )
        .find(|p| p.rect.contains(x, y))
        // On a separator: the nearest pane (two neighbours meet in the middle of their gap).
        .or_else(|| {
            frame
                .panes
                .iter()
                .filter(shown)
                .filter(|p| p.peek.is_none())
                .map(|p| (gap_to(&p.rect, x, y), p))
                .filter(|(d, _)| *d <= 3.0)
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .map(|(_, p)| p)
        });
    let Some(p) = pane else {
        return Target::Nothing;
    };
    if !answered(&p.widget) {
        if let Some((choice, areas)) = widget(&p.widget).and_then(|w| options(p, w, now, measure)) {
            if let Some(index) = areas.iter().position(|a| a.contains(x, y)) {
                return Target::Option { choice, index };
            }
        }
    }
    Target::Pane {
        widget: p.widget.clone(),
        peek: p.peek.is_some(),
    }
}

/// How far a point is outside a rectangle (0 inside).
fn gap_to(r: &Rect, x: f32, y: f32) -> f32 {
    let dx = (r.x - x).max(x - (r.x + r.w)).max(0.0);
    let dy = (r.y - y).max(y - (r.y + r.h)).max(0.0);
    dx.max(dy)
}

/// What a tap on the grid's roster picks (G2 · Hero and roster; the grid is not built yet):
/// the icon whose centre is nearest, if the point is inside the roster's `area` (the largest
/// hit areas that fit: every point of the roster belongs to its nearest icon).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Roster {
    Icon(usize),
    /// [`ROSTER_STEPS_ON`]: the tap steps on, as right does.
    StepOn,
    Outside,
}

pub fn roster(area: Rect, centres: &[(f32, f32)], x: f32, y: f32) -> Roster {
    if !area.contains(x, y) || centres.is_empty() {
        return Roster::Outside;
    }
    if ROSTER_STEPS_ON {
        return Roster::StepOn;
    }
    let d = |c: &(f32, f32)| (c.0 - x) * (c.0 - x) + (c.1 - y) * (c.1 - y);
    let (i, _) = centres
        .iter()
        .enumerate()
        .min_by(|a, b| d(a.1).total_cmp(&d(b.1)))
        .expect("not empty");
    Roster::Icon(i)
}
