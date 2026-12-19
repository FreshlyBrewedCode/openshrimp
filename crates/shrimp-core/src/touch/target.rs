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
//! | a roster icon, "+N" (the grid)    | 22, cell 30 × 36 | the nearest place in the roster wins ([`roster_at`])  |
//!
//! Never a target: the position dots, badges, pips, the hold mark, list rows and toggles (rows
//! of 26 would need 44 to be ticked by touch: a later round).

use alloc::string::String;
use alloc::vec::Vec;

use super::TARGET;
use crate::font::Measure;
use crate::frame::{Frame, FramePane, Rect};
use crate::input::ButtonChoice;
use crate::layout::{layout, Draw, Keyed, Pane, Part};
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
    // Top to bottom, then left to right (two hits: a stable sort of two, without its scratch
    // on the device's stack, #283).
    if (hits[1].y, hits[1].x).partial_cmp(&(hits[0].y, hits[0].x))
        == Some(core::cmp::Ordering::Less)
    {
        hits.swap(0, 1);
    }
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

/// What a tap on the grid's roster picks (G2 · Hero and roster, #223): the place whose centre
/// is nearest, if the point is inside the roster's `area` (the largest hit areas that fit: every
/// point of the roster belongs to its nearest icon). A place is an item's index: the icons are
/// the first items, "+N" holds the place of the first item without one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Roster {
    Icon(usize),
    /// [`ROSTER_STEPS_ON`]: the tap steps on, as right does.
    StepOn,
    Outside,
}

/// The nearest of `centres` (each a place and its centre) to `(x, y)` inside `area`.
pub fn roster(
    area: Rect,
    centres: impl Iterator<Item = (usize, (f32, f32))>,
    x: f32,
    y: f32,
) -> Roster {
    if !area.contains(x, y) {
        return Roster::Outside;
    }
    let d = |c: (f32, f32)| (c.0 - x) * (c.0 - x) + (c.1 - y) * (c.1 - y);
    let Some((i, _)) = centres.min_by(|a, b| d(a.1).total_cmp(&d(b.1))) else {
        return Roster::Outside;
    };
    if ROSTER_STEPS_ON {
        return Roster::StepOn;
    }
    Roster::Icon(i)
}

/// The roster's places in a grid's laid-out draws (pane coordinates): each icon's centre (its
/// glyph's box), and "+N"'s (its line's middle). Nothing collected: an iterator over the draws.
fn roster_places(draws: &[Keyed]) -> impl Iterator<Item = (usize, (f32, f32))> + Clone + '_ {
    let more = draws
        .iter()
        .filter(|k| matches!(k.key.part, Part::ItemIcon(_)))
        .count();
    draws
        .iter()
        .filter_map(move |k| match (k.key.part, &k.draw) {
            (Part::ItemIcon(i), Draw::Glyph { x, y, w, h, .. }) => {
                Some((i as usize, (x + w / 2.0, y + h / 2.0)))
            }
            (Part::More, Draw::Text(t)) => {
                Some((more, (t.x + t.w / 2.0, t.y + t.line_height / 2.0)))
            }
            _ => None,
        })
}

/// The roster's area around its places: each place's cell (a column wide, from half a row gap
/// above the icon to half one below its pointer bar), together.
fn roster_area(places: impl Iterator<Item = (usize, (f32, f32))>) -> Option<Rect> {
    let m = crate::tokens::metrics::ENTITIES;
    let (above, below) = (
        m.icon / 2.0 + m.row_gap / 2.0,
        m.icon / 2.0 + m.pointer_gap + m.pointer_height + m.row_gap / 2.0,
    );
    places.fold(None, |r: Option<Rect>, (_, (cx, cy))| {
        let cell = Rect {
            x: cx - m.column / 2.0,
            y: cy - above,
            w: m.column,
            h: above + below,
        };
        Some(match r {
            None => cell,
            Some(r) => {
                let (x0, y0) = (r.x.min(cell.x), r.y.min(cell.y));
                let (x1, y1) = (
                    (r.x + r.w).max(cell.x + cell.w),
                    (r.y + r.h).max(cell.y + cell.h),
                );
                Rect {
                    x: x0,
                    y: y0,
                    w: x1 - x0,
                    h: y1 - y0,
                }
            }
        })
    })
}

/// What a tap at `(x, y)` (screen units) picks in the roster of grid `w` drawn in pane `p`: the
/// grid laid out as it is drawn (the pointer in it), its places read off the draws.
pub fn roster_at(
    p: &FramePane,
    w: &Widget,
    now: Ms,
    measure: &dyn Measure,
    x: f32,
    y: f32,
) -> Roster {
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
    let (dx, dy) = (
        p.rect.x + (p.rect.w - size.w) / 2.0,
        p.rect.y + (p.rect.h - size.h) / 2.0,
    );
    roster_in(&l.draws, x - dx, y - dy)
}

/// Hit-test the actual roster draws in pane coordinates, including a trusted question grid.
pub fn roster_in(draws: &[Keyed], x: f32, y: f32) -> Roster {
    let places = roster_places(draws);
    let Some(area) = roster_area(places.clone()) else {
        return Roster::Outside;
    };
    // The underline reaches past the midpoint between two icon rows. A tap
    // on the bar belongs to the icon directly above it, including the +N cell.
    let m = crate::tokens::metrics::ENTITIES;
    for k in draws {
        if let (
            Part::Pointer,
            Draw::Rect {
                x: left,
                y: top,
                w,
                h,
                ..
            },
        ) = (k.key.part, &k.draw)
        {
            if x >= *left && x < left + w && y >= *top && y < top + h {
                return roster(area, places, x, top - m.pointer_gap - m.icon / 2.0);
            }
        }
    }
    roster(area, places, x, y)
}
