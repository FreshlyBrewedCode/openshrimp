//! Widget + pane → pane layout: which elements keep a place and in which form (the drop table,
//! then the space left), how large the value can be, and where each element goes by its type
//! (principle 2). A port of the lab's `packages/lab/src/render/layout.ts` for the elements agents
//! and asks use; the lab is the design reference and the comparison tests hold the two together.
//!
//! The result is in **pane coordinates, design units** (`f32`), keyed per element part like the
//! lab's display list, so motion can match the same thing in two layouts. The screen-level
//! display list (`display`) turns it into fixed-point device pixels.
//!
//! How an element gets in: its [`Kind`] is matched in the arrangement that shows it
//! (`column.rs` for full and half, `row.rs` for third, quarter and strip and the narrow
//! column); elements a layout does not match are simply not shown.

mod column;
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
use crate::widget::{Kind, Widget};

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
    /// Full and half: elements stacked top to bottom in an order set by their type.
    Column,
    /// Third, quarter, strip: one line, [shrimp] [label] … [mark] value.
    Row,
    /// A column of a horizontal stack: value over label, centred.
    Narrow,
}

/// Which part of an element a draw is: with the element, its stable key across layouts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Part {
    /// A line of the element's text.
    Line(u8),
    /// The shrimp's body.
    Body,
    /// The shrimp's eye (which one is part of the key, as in the lab).
    Eye(GlyphId),
    /// The result disc and the mark on it.
    Disc,
    DiscMark(GlyphId),
    /// A result mark on its own (rows).
    Mark(GlyphId),
    /// The bar's track and fill, and the bar as the pane's bottom edge.
    Track,
    Fill,
    Edge,
    /// A choice button, its text, and the check on the chosen one.
    Button(u8),
    ButtonText(u8),
    ButtonCheck(u8),
}

/// The element (index in the widget's keep-order) and the part.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Key {
    pub element: u8,
    pub part: Part,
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
    /// A glyph of `glyphs.json` in a box, one colour per role (`GlyphId::roles`).
    Glyph {
        glyph: GlyphId,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        colors: [Color; 2],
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
    let size = pane.size;
    let real_step = Step::for_size(size.w, size.h);
    let step = pane.step.unwrap_or(real_step);
    let surface = pane.surface.unwrap_or(widget.own_surface());
    let colors = surface.colors();
    let c = pane.corners;
    let top = c.tl > 0.0 || c.tr > 0.0;
    let bottom = c.bl > 0.0 || c.br > 0.0;
    let corner_shift = metrics::PANE.corner_shift / 2.0;
    let ctx = Ctx {
        step,
        size,
        corners: c,
        colors,
        measure,
        now,
        pad_x: profile::PADDING_X,
        // Padding follows the pane's real size, also when a catalog page forces a step.
        pad_y: metrics::PANE.padding_y.get(real_step),
        shift: if top && !bottom {
            corner_shift
        } else if bottom && !top {
            -corner_shift
        } else {
            0.0
        },
        answer: pane.answer,
    };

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
    let a = if narrow {
        row::narrow(&ctx, &els)
    } else if matches!(step, Step::Full | Step::Half) {
        column::column(&ctx, &els)
    } else {
        row::row(&ctx, &els)
    };
    PaneLayout {
        step,
        arrangement: a.arrangement,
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
