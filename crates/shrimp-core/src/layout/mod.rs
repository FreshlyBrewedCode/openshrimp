//! Widget + pane → pane layout: which elements keep a place and in which form (the drop table,
//! then the space left), how large the hero can be, and where each element goes by its type
//! (principle 2). A port of the lab's `packages/lab/src/render/layout.ts` for the elements agents
//! and asks use; the lab is the design reference and the comparison tests hold the two together.
//!
//! Every pane says, in order (design round 5): the surface; the kind icon with its state badge;
//! the headline or the value; the name and the time (the **byline**, drawn from the root's
//! `kind`, `mark` and `since` and the Label); the detail at full screen. The drop order is the
//! same everywhere: the detail, the seconds of the time, the time, the headline steps down its
//! sizes, the headline is cut, the name is cut.
//!
//! The result is in **pane coordinates, design units** (`f32`), keyed per element part like the
//! lab's display list, so motion can match the same thing in two layouts. The screen-level
//! display list (`display`) turns it into fixed-point device pixels.
//!
//! How an element gets in: its [`Kind`] is matched in the arrangement that shows it
//! (`column.rs` for full and half, `ask.rs` for a Choice with its question and for the
//! full-screen outcome, `row.rs` for third, quarter and strip and the narrow column; the byline
//! in `byline.rs`); elements a layout does not match are simply not shown.

mod ask;
mod byline;
pub(crate) mod checklist;
mod column;
pub(crate) mod entities;
mod parts;
mod row;
mod text;

use alloc::string::String;
use alloc::vec::Vec;

use crate::font::Measure;
use crate::time::Ms;
use crate::tokens::{
    metrics, profile, Color, ColorRole, Form, GlyphId, Step, Surface, SurfaceColors,
};
use crate::widget::{Badge, Kind, Widget, WidgetKind};

pub use entities::questions;
pub use text::Str;

/// A size in design units.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Size {
    pub w: f32,
    pub h: f32,
}

/// Corner radii of a pane (design units): the OS knows where the pane sits on the screen.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Corners {
    pub tl: f32,
    pub tr: f32,
    pub br: f32,
    pub bl: f32,
}

impl Corners {
    pub const fn all(r: f32) -> Corners {
        Corners {
            tl: r,
            tr: r,
            br: r,
            bl: r,
        }
    }
}

/// The option a person chose on a widget's Choice, on this device: device-local state (the
/// firmware sets it when a button answers; the scene carries no answer). The Choice is then
/// drawn confirmed: the chosen button filled with a check, the other dimmed, no touch targets
/// (the "got it" while the OS holds the widget a moment before it goes; the lab's
/// `render/answered.ts`). A [`Hit`] gives both numbers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Answer {
    /// The Choice: its index in the widget's keep-order.
    pub element: u8,
    /// The chosen option's index.
    pub option: u8,
}

/// The pane a widget is laid out in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pane {
    pub size: Size,
    pub corners: Corners,
    /// The surface the OS gives the pane (e.g. calm 2 in a stack); default: the widget's own.
    pub surface: Option<Surface>,
    /// Apply this step's rules whatever the size (catalog pages); default: from the size.
    pub step: Option<Step>,
    /// The answer chosen on this device, if any.
    pub answer: Option<Answer>,
}

impl Pane {
    pub fn new(w: f32, h: f32) -> Pane {
        Pane {
            size: Size { w, h },
            corners: Corners::default(),
            surface: None,
            step: None,
            answer: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Arrangement {
    /// Full and half: the byline, then the hero, then the rest in an order set by their type.
    Column,
    /// Third, quarter, strip: the byline over the headline, or one line: icon, name … value.
    Row,
    /// A check, cross, warning or info at full screen: the big icon, the name, the hero.
    Outcome,
    /// A Choice with its question: the buttons never drop, down to a third.
    Ask,
    /// A column of a horizontal stack: value over label, centred.
    Narrow,
    /// The multi-entity grid (#215): text rows, the hero and the roster, or the count.
    Entities,
}

/// The element index of the byline's own draws (the kind icon, its badge, the time): they
/// belong to the widget's root, not to an element. The lab keys them `byline/…`.
pub const BYLINE: u8 = u8::MAX;

/// Which part of an element a draw is: with the element, its stable key across layouts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Part {
    /// A line of the element's text.
    Line(u8),
    /// The byline's kind icon, its badge and its time ([`BYLINE`]).
    Icon,
    Badge,
    Time,
    /// The bar's track and fill, and the bar as the pane's bottom edge.
    Track,
    Fill,
    Edge,
    /// A choice button, its text, and the check on the chosen one.
    Button(u8),
    ButtonText(u8),
    ButtonCheck(u8),
    /// A list row's dot and its text, by the row's index in the List.
    RowDot(u8),
    RowText(u8),
    /// The grid's (#215): an item's icon, its badge, the state shrimp's eye, its name and its
    /// headline's lines (the text rows), by the item's place; "+N", the pointer bar, the hero's
    /// name; the count, and its badges and numbers.
    ItemIcon(u8),
    ItemBadge(u8),
    ItemEye(u8),
    ItemName(u8),
    ItemText(u8, u8),
    More,
    Pointer,
    Name,
    /// The grid's caption (`title`: the shelf's "Shelf").
    Title,
    Count,
    CountBadge(u8),
    CountNumber(u8),
}

/// The element (index in the widget's keep-order, or [`BYLINE`]) and the part.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Key {
    pub element: u8,
    pub part: Part,
}

impl Key {
    /// The element's key in the widget (`byline` for the byline's own draws), what the content
    /// morph pairs by.
    pub fn element_key<'a>(&self, w: &'a Widget) -> &'a str {
        if self.element == BYLINE {
            "byline"
        } else {
            &w.elements[self.element as usize].key
        }
    }
}

/// One line of text, one style. `x` is where its ink starts (alignment already applied).
#[derive(Clone, Debug, PartialEq)]
pub struct TextLine {
    pub x: f32,
    /// Top of the line box; the glyphs are centred vertically in it.
    pub y: f32,
    /// The advance width of `text`.
    pub w: f32,
    pub line_height: f32,
    pub size: f32,
    pub weight: u16,
    /// In em.
    pub letter_spacing: f32,
    pub color: Color,
    /// As drawn (upper-cased where the style says so).
    pub text: String,
    /// How the line sits in the box it was laid out in: 0 left, 0.5 centred, 1 right (the
    /// lab's `align`). Motion keeps the aligned side of a text where it is going.
    pub align: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Draw {
    Text(TextLine),
    /// A rounded rectangle, filled and/or stroked inside its bounds.
    Rect {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        r: f32,
        fill: Option<Color>,
        stroke: Option<(Color, f32)>,
    },
    /// A glyph of `glyphs.json` in a box, one colour per role (`GlyphId::roles`, in order).
    Glyph {
        glyph: GlyphId,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        colors: [Color; 3],
    },
}

impl Draw {
    /// Moves the draw by (dx, dy).
    pub fn shift(&mut self, dx: f32, dy: f32) {
        match self {
            Draw::Text(t) => {
                t.x += dx;
                t.y += dy;
            }
            Draw::Rect { x, y, .. } | Draw::Glyph { x, y, .. } => {
                *x += dx;
                *y += dy;
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Keyed {
    pub key: Key,
    pub draw: Draw,
}

/// A touch target in pane coordinates: touching it chooses `value` of the element (a Choice
/// button). The device hit-tests the same rectangles.
#[derive(Clone, Debug, PartialEq)]
pub struct Hit {
    pub element: u8,
    /// The option's index (for [`Answer`]) and its value (for the `input` event).
    pub option: u8,
    pub value: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// An element that keeps a place, and the form it takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shown {
    pub element: u8,
    pub form: Form,
}

/// A widget laid out in a pane.
#[derive(Clone, Debug, PartialEq)]
pub struct PaneLayout {
    pub step: Step,
    pub arrangement: Arrangement,
    /// The badge on the kind icon, if any.
    pub badge: Option<Badge>,
    pub surface: Surface,
    pub colors: SurfaceColors,
    pub shown: Vec<Shown>,
    /// In paint order.
    pub draws: Vec<Keyed>,
    pub hits: Vec<Hit>,
}

/// An element that has a place at this step.
#[derive(Clone, Copy)]
pub(crate) struct El<'a> {
    pub index: u8,
    pub kind: &'a Kind,
    pub form: Form,
}

pub(crate) struct Ctx<'a> {
    pub step: Step,
    pub size: Size,
    pub corners: Corners,
    pub colors: SurfaceColors,
    pub measure: &'a dyn Measure,
    pub now: Ms,
    pub pad_x: f32,
    pub pad_y: f32,
    /// Offset of the content centre away from a rounded edge.
    pub shift: f32,
    pub answer: Option<Answer>,
    /// The root's props the OS draws: the kind icon, its badge, the byline's time (its forms,
    /// longest first: `2m 14s`, then `2m`).
    pub kind: WidgetKind,
    pub badge: Option<Badge>,
    pub times: Vec<Str>,
}

pub(crate) struct Arranged {
    pub arrangement: Arrangement,
    pub shown: Vec<Shown>,
    pub draws: Vec<Keyed>,
    pub hits: Vec<Hit>,
}

/// Lays out `widget` in `pane` at `now`. Time values show their digits at `now` but are measured
/// in their widest form, so sizes, cuts and boxes hold every second until the time's shape
/// grows; only the time's own text (and, aligned right or centred, its x) ticks.
pub fn layout(widget: &Widget, pane: &Pane, now: Ms, measure: &dyn Measure) -> PaneLayout {
    // A grid that stands for one agent where it would be the count line (#316): drawn as that
    // agent's own widget there, on the grid's surface, not "1 agent". Not the shelf (`roster`),
    // not a column. Laid out by `layout_pane` directly (no recursion: the stacks' check sees it).
    let size = pane.size;
    let step = pane.step.unwrap_or(Step::for_size(size.w, size.h));
    let one = widget
        .elements
        .iter()
        .enumerate()
        .find_map(|(i, e)| match &e.kind {
            Kind::Entities {
                items,
                roster: false,
                count,
                ..
            } if items.len() == 1 && count.map_or(1, |c| c.n) == 1 => Some((i as u8, &items[0])),
            _ => None,
        });
    if let Some((index, item)) = one {
        let form = crate::tokens::drop_form("Entities", step);
        if form.is_some_and(|f| f != Form::Roster)
            && entities::column_cols_in(size.w, size.h).is_none()
        {
            if let Some(w) = widget.item_widget(item) {
                let p = Pane {
                    surface: Some(pane.surface.unwrap_or(widget.own_surface())),
                    ..*pane
                };
                // Keyed and shown as the grid's element (the item widget's indexes are its own:
                // its headline 0, its name 1, which the grid does not have).
                let mut l = layout_pane(&w, &p, now, measure);
                for d in &mut l.draws {
                    match d.key.element {
                        0 => d.key.element = index,
                        1 => d.key = key(index, Part::Name),
                        _ => {}
                    }
                }
                l.shown = alloc::vec![Shown {
                    element: index,
                    form: form.unwrap_or(Form::Roster),
                }];
                return l;
            }
        }
    }
    layout_pane(widget, pane, now, measure)
}

fn context<'a>(widget: &Widget, pane: &Pane, now: Ms, measure: &'a dyn Measure) -> Ctx<'a> {
    let size = pane.size;
    let real_step = Step::for_size(size.w, size.h);
    let step = pane.step.unwrap_or(real_step);
    let surface = pane.surface.unwrap_or(widget.own_surface());
    let colors = surface.colors();
    Ctx {
        step,
        size,
        corners: pane.corners,
        colors,
        measure,
        now,
        pad_x: profile::PADDING_X,
        // Padding follows the pane's real size, also when a catalog page forces a step.
        pad_y: metrics::PANE.padding_y.get(real_step),
        shift: corner_shift(pane.corners, real_step),
        answer: pane.answer,
        kind: widget.kind,
        badge: widget.badge(),
        times: widget
            .since
            .as_ref()
            .map(|t| Str::time_forms(t, now))
            .unwrap_or_default(),
    }
}

/// [`layout`] without the grid of one's own form.
fn layout_pane(widget: &Widget, pane: &Pane, now: Ms, measure: &dyn Measure) -> PaneLayout {
    let ctx = context(widget, pane, now, measure);
    let (size, step, colors) = (ctx.size, ctx.step, ctx.colors);
    let surface = pane.surface.unwrap_or(widget.own_surface());

    let els: Vec<El> = widget
        .elements
        .iter()
        .enumerate()
        .filter(|(_, e)| !matches!(e.kind, Kind::Other(_)))
        .filter_map(|(i, e)| {
            let form = crate::tokens::drop_form(e.kind.type_name(), step)?;
            Some(El {
                index: i as u8,
                kind: &e.kind,
                form,
            })
        })
        .collect();

    let narrow = size.w < size.h && size.w <= profile::narrow::MAX_WIDTH;
    let has = |t: &str| els.iter().any(|e| e.kind.type_name() == t);
    let hero = has("Headline") || has("Value");
    let choice = els.iter().find(|e| matches!(e.kind, Kind::Choice { .. }));
    let grid = els.iter().find(|e| matches!(e.kind, Kind::Entities { .. }));
    let a = if let Some(e) = grid {
        entities::entities(&ctx, e)
    } else if narrow {
        row::narrow(&ctx, &els)
    } else if let (Some(c), true) = (choice, hero || step == Step::Third) {
        ask::ask(&ctx, &els, c)
    } else if ask::is_outcome(&ctx, &els) {
        ask::outcome(&ctx, &els)
    } else if matches!(step, Step::Full | Step::Half) {
        column::column(&ctx, &els)
    } else {
        row::row(&ctx, &els)
    };
    PaneLayout {
        step,
        arrangement: a.arrangement,
        badge: ctx.badge,
        surface,
        colors,
        shown: a.shown,
        draws: a.draws,
        hits: a.hits,
    }
}

impl Ctx<'_> {
    pub fn color(&self, role: ColorRole) -> Color {
        self.colors.get(role)
    }
}

/// Where an element goes in a column (`columnOrder`): keep-order decides who stays, this
/// decides where. A type the list lacks goes first, as the lab's `indexOf` puts it.
pub(crate) fn order(e: &El) -> isize {
    profile::COLUMN_ORDER
        .iter()
        .position(|t| *t == e.kind.type_name())
        .map_or(-1, |i| i as isize)
}

/// The elements as shown, in the column's visual order (stable: equal orders keep their
/// place). Unstable on (order, place) instead of a stable sort: the same order, without the
/// stable sort's 4 KB scratch on the stack (the device draws on its main task, #283).
pub(crate) fn shown_in_order(set: Vec<El>) -> Vec<Shown> {
    let mut keyed: Vec<(isize, usize, Shown)> = set
        .into_iter()
        .enumerate()
        .map(|(i, e)| {
            let shown = Shown {
                element: e.index,
                form: e.form,
            };
            (order(&e), i, shown)
        })
        .collect();
    keyed.sort_unstable_by_key(|(o, i, _)| (*o, *i));
    keyed.into_iter().map(|(_, _, s)| s).collect()
}

pub(crate) fn key(element: u8, part: Part) -> Key {
    Key { element, part }
}

fn corner_shift(c: Corners, real_step: Step) -> f32 {
    let top = c.tl > 0.0 || c.tr > 0.0;
    let bottom = c.bl > 0.0 || c.br > 0.0;
    // A pane rounded on one side only moves its content away from that edge; a strip less
    // (#94): centred between its divider and the corner's safe line at the content's edge.
    let corner_shift = if real_step == Step::Strip {
        metrics::PANE.strip_corner_shift
    } else {
        metrics::PANE.corner_shift
    } / 2.0;
    if top && !bottom {
        corner_shift
    } else if bottom && !top {
        -corner_shift
    } else {
        0.0
    }
}

#[cfg(test)]
mod order_tests {
    use super::*;
    use alloc::vec::Vec;

    /// #283: the column's order sorts unstably on (order, place) instead of a stable sort (4 KB
    /// of scratch on the device's stack past 20 items): past 20, where the stable sort took its
    /// own path, equal orders keep their place exactly as before.
    #[test]
    fn past_twenty_equal_orders_keep_their_place() {
        let kinds = [
            Kind::Detail { parts: Vec::new() },
            Kind::Label { text: "a".into() },
            Kind::Other("Unknown".into()),
            Kind::Other("Value".into()),
        ];
        let el = |i: u8| El {
            index: i,
            kind: &kinds[(i as usize * 7) % kinds.len()],
            form: Form::Thin,
        };
        let mut want: Vec<u8> = (0..30).collect();
        want.sort_by_key(|&i| order(&el(i)));
        let got: Vec<u8> = shown_in_order((0..30).map(el).collect())
            .iter()
            .map(|s| s.element)
            .collect();
        assert_eq!(got, want);
        assert_ne!(
            want,
            (0..30).collect::<Vec<u8>>(),
            "the orders must differ to show it"
        );
    }
}
