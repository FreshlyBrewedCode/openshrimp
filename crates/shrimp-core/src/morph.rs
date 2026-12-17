//! The content morph: what a pane draws while it moves between two layouts (or its widget or
//! surface changes in place), as the lab draws it (`packages/lab/src/render/interpolate.ts` and
//! `sim/content.ts`, "morph is the rule", lab PRs #23 and #24).
//!
//! The two ends are the pane's widget laid out at its two end sizes. Draws with the same key in
//! both are one thing in two places:
//! - **Text** moves and scales: its anchor (on its ink, at the aligned side, on the first line's
//!   middle) travels in a straight line and the glyphs scale with the line's width. The same text
//!   is drawn from the old layout's lines until halfway, then from the new one's, both scaled to
//!   the same box. A text that reads differently at the two ends (another string, a short form,
//!   other line breaks) cross-fades in place inside the moving box: texts that mostly agree (an
//!   ellipsis cut elsewhere) swap quickly around the middle, others take turns over the move.
//! - **Shapes** (fills, strokes, glyphs) interpolate their rectangles and colours.
//! - Draws in only one layout fade out over the first [`FADE`] of the move or in over the last.
//!
//! Progress is the move's eased progress (the pane's rectangle moves on the same), so content and
//! pane arrive together; a widget that changes in place morphs over `motion.durations.content`
//! from the move's start; colours follow a surface cross-fade's own clock.
//!
//! For the device: [`Morph::new`] lays both ends out and pairs them once; [`Morph::compose`]
//! then gives the display list of any moment of the move without laying anything out (a time
//! value that ticks lays its pane out again, once a second). Text at an in-between size is a
//! [`crate::display::TextCmd`] at that size: the rasterizer draws it bilinear from the nearest
//! larger baked size; at the ends every scale is exactly 1 and the text is the crisp one.

use alloc::string::String;
use alloc::vec::Vec;

use crate::display::{
    alpha, begin_screen, end_screen, open_pane, rest_content, Cmd, DisplayList, LayoutCache,
};
use crate::font::Measure;
use crate::frame::{ease, interpolate, Frame, FramePane};
use crate::layout::{self, Answer, Corners, Draw, Pane, Part, Size, TextLine};
use crate::num::lerp;
use crate::time::Ms;
use crate::tokens::{motion, Color, Surface};
use crate::widget::Widget;

/// How much of the move (in eased progress) a fade takes: what only the old layout has is gone
/// by `FADE`, what only the new one has starts at `1 - FADE` (the lab's `FADE`).
pub const FADE: f32 = 0.55;

/// Half the swap between two texts that mostly agree, around the middle of the move.
const NEAR: f32 = 0.1;

/// What pairs a draw of one layout with a draw of the other: the element's key in the widget
/// (not its index, so a widget that changes during the move still pairs) and the part. All lines
/// of an element's text are one block, keyed by its first line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ItemKey {
    pub element: String,
    pub part: Part,
}

/// What an item draws.
#[derive(Clone, Debug, PartialEq)]
pub enum Thing {
    /// An element's text: its lines, in the item's coordinates (before its scale).
    Text(Vec<TextLine>),
    /// A rectangle or a glyph ([`Draw::Rect`], [`Draw::Glyph`]).
    Shape(Draw),
}

/// One thing a pane draws in one frame (the lab's `Item`): placed in pane coordinates (design
/// units), at an opacity, text scaled about an origin.
#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub key: ItemKey,
    /// False for the fading copy of a text that reads differently (the lab's `~out`): it never
    /// pairs again when a new move starts from this picture.
    pub pairs: bool,
    pub thing: Thing,
    pub opacity: f32,
    /// Text: drawn `scale` times its size about `origin`; else 1.
    pub scale: f32,
    pub origin: Option<(f32, f32)>,
}

impl Item {
    /// The text's lines as drawn: (line, x, y, scale) of each line's box, scale applied.
    pub fn lines(&self) -> impl Iterator<Item = (&TextLine, f32, f32, f32)> {
        let lines: &[TextLine] = match &self.thing {
            Thing::Text(l) => l,
            Thing::Shape(_) => &[],
        };
        let s = self.scale;
        let o = self.origin;
        lines.iter().map(move |l| match o {
            Some((ox, oy)) => (l, ox + s * (l.x - ox), oy + s * (l.y - oy), s),
            None => (l, l.x, l.y, 1.0),
        })
    }
}

/// Which content morphs: the device's switch for frames that would not fit.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Scope {
    /// Everything, as the lab.
    #[default]
    All,
    /// No text scales: a text moves with its anchor as in `All` but stays at its end's baked
    /// size (drawn from the old layout until halfway, then from the new one), so it takes the
    /// crisp blit and costs what it costs at rest. Its size changes at halfway in one step.
    /// Shapes and glyphs morph as in `All`.
    Crisp,
}

/// One end of a pane's move: the items (a layout's draws, or what the pane showed when a new
/// scene interrupted its move), the size they are laid out at and the pane's size there; the
/// layout sits centred in the pane.
#[derive(Clone, Debug, PartialEq)]
pub struct End {
    pub items: Vec<Item>,
    pub size: Size,
    pub pane: Size,
}

impl End {
    /// A layout of `size` as an end in a pane of `pane`: an element's text lines become one
    /// block.
    pub fn of_layout(l: &layout::PaneLayout, w: &Widget, size: Size, pane: Size) -> End {
        let mut items: Vec<Item> = Vec::with_capacity(l.draws.len());
        for d in &l.draws {
            let element = d.key.element_key(w);
            match (&d.draw, d.key.part) {
                (Draw::Text(t), Part::Line(i)) => {
                    if i > 0 {
                        if let Some(Item {
                            key,
                            thing: Thing::Text(lines),
                            ..
                        }) = items.last_mut()
                        {
                            if key.element == element && key.part == Part::Line(0) {
                                lines.push(t.clone());
                                continue;
                            }
                        }
                    }
                    items.push(item(
                        element,
                        Part::Line(0),
                        Thing::Text(alloc::vec![t.clone()]),
                    ));
                }
                // A grid item's headline lines are one block too (#215).
                (Draw::Text(t), Part::ItemText(n, i)) => {
                    if i > 0 {
                        if let Some(Item {
                            key,
                            thing: Thing::Text(lines),
                            ..
                        }) = items.last_mut()
                        {
                            if key.element == element && key.part == Part::ItemText(n, 0) {
                                lines.push(t.clone());
                                continue;
                            }
                        }
                    }
                    items.push(item(
                        element,
                        Part::ItemText(n, 0),
                        Thing::Text(alloc::vec![t.clone()]),
                    ));
                }
                (Draw::Text(t), part) => {
                    items.push(item(element, part, Thing::Text(alloc::vec![t.clone()])))
                }
                (draw, part) => items.push(item(element, part, Thing::Shape(draw.clone()))),
            }
        }
        End { items, size, pane }
    }

    /// What a pane showed (its items, in pane coordinates of a pane of `pane`), as the end a new
    /// move starts from.
    pub fn snapshot(items: Vec<Item>, pane: Size) -> End {
        End {
            items,
            size: pane,
            pane,
        }
    }

    /// Bytes this end holds on the heap.
    fn heap_bytes(&self) -> usize {
        let mut n = self.items.capacity() * core::mem::size_of::<Item>();
        for it in &self.items {
            n += it.key.element.capacity();
            if let Thing::Text(lines) = &it.thing {
                n += lines.capacity() * core::mem::size_of::<TextLine>();
                n += lines.iter().map(|l| l.text.capacity()).sum::<usize>();
            }
        }
        n
    }
}

fn item(element: &str, part: Part, thing: Thing) -> Item {
    Item {
        key: ItemKey {
            element: element.into(),
            part,
        },
        pairs: true,
        thing,
        opacity: 1.0,
        scale: 1.0,
        origin: None,
    }
}

// ---------------------------------------------------------------------------------------------
// Pairing (once per move)

#[derive(Clone, Copy, Debug, PartialEq)]
enum Op {
    /// A draw only the new layout has: fades in.
    In(usize),
    /// A text in both (indices into the old and the new end): the same text morphs, a text
    /// that reads differently cross-fades (quickly around the middle when they mostly agree).
    Text {
        a: usize,
        b: usize,
        same: bool,
        near: bool,
    },
    /// A shape in both.
    Shape { a: usize, b: usize },
}

/// Two ends and how their items pair.
#[derive(Clone, Debug, PartialEq)]
struct Pairing {
    a: End,
    b: End,
    /// Old items without a partner, in their order, and whether they may pair again.
    only_a: Vec<(usize, bool)>,
    /// The new layout's items in order.
    ops: Vec<Op>,
}

fn texts(lines: &[TextLine]) -> impl Iterator<Item = &str> {
    lines.iter().map(|l| l.text.as_str())
}

impl Pairing {
    fn new(a: End, b: End) -> Pairing {
        let mut matched_a = alloc::vec![false; a.items.len()];
        let mut ops = Vec::with_capacity(b.items.len());
        for (j, ib) in b.items.iter().enumerate() {
            let found = a
                .items
                .iter()
                .rposition(|ia| ia.pairs && ia.key == ib.key)
                .filter(|&i| compatible(&a.items[i], ib));
            ops.push(match found {
                None => Op::In(j),
                Some(i) => {
                    matched_a[i] = true;
                    match (&a.items[i].thing, &ib.thing) {
                        (Thing::Text(la), Thing::Text(lb)) => {
                            let same = la.len() == lb.len()
                                && texts(la).eq(texts(lb))
                                && (la.len() == 1 || la[0].align == lb[0].align);
                            let join = |l: &[TextLine]| texts(l).collect::<Vec<_>>().join("\n");
                            let near = !same && similar(&join(la), &join(lb));
                            Op::Text {
                                a: i,
                                b: j,
                                same,
                                near,
                            }
                        }
                        _ => Op::Shape { a: i, b: j },
                    }
                }
            });
        }
        let only_a = a
            .items
            .iter()
            .enumerate()
            .filter(|(i, _)| !matched_a[*i])
            .map(|(i, ia)| (i, ia.pairs && !b.items.iter().any(|ib| ib.key == ia.key)))
            .collect();
        Pairing { a, b, only_a, ops }
    }

    fn heap_bytes(&self) -> usize {
        self.a.heap_bytes()
            + self.b.heap_bytes()
            + self.only_a.capacity() * core::mem::size_of::<(usize, bool)>()
            + self.ops.capacity() * core::mem::size_of::<Op>()
    }
}

/// Whether two draws with the same key are one thing (else the old fades out, the new in).
fn compatible(a: &Item, b: &Item) -> bool {
    match (&a.thing, &b.thing) {
        (Thing::Text(_), Thing::Text(_)) => true,
        (Thing::Shape(Draw::Rect { .. }), Thing::Shape(Draw::Rect { .. })) => true,
        (
            Thing::Shape(Draw::Glyph { glyph: ga, .. }),
            Thing::Shape(Draw::Glyph { glyph: gb, .. }),
        ) => ga == gb,
        _ => false,
    }
}

/// Two texts that share most of their start: one is the other cut shorter, or nearly (the lab's
/// `similar`).
pub fn similar(a: &str, b: &str) -> bool {
    let x: Vec<char> = a.strip_suffix('…').unwrap_or(a).chars().collect();
    let y: Vec<char> = b.strip_suffix('…').unwrap_or(b).chars().collect();
    let n = x.len().min(y.len());
    if n < 3 {
        return false;
    }
    let i = x.iter().zip(&y).take_while(|(p, q)| p == q).count();
    i == n || i as f32 >= 0.6 * x.len().max(y.len()) as f32
}

// ---------------------------------------------------------------------------------------------
// One frame (pure arithmetic over the pairing)

fn clamp01(v: f32) -> f32 {
    v.clamp(0.0, 1.0)
}

/// Opacity of what only the old end has at eased progress `k`.
pub fn fade_out(k: f32) -> f32 {
    clamp01(1.0 - k / FADE)
}

/// Opacity of what only the new end has at eased progress `k`.
pub fn fade_in(k: f32) -> f32 {
    clamp01((k - (1.0 - FADE)) / FADE)
}

/// Scales within a rounding error of 1 are 1, so the ends draw exactly as at rest.
fn exact(s: f32) -> f32 {
    if (s - 1.0).abs() < 1e-5 {
        1.0
    } else {
        s
    }
}

/// Where a layout of `size` sits in a pane of `pane`: centred.
fn offset_in(size: Size, pane: Size) -> (f32, f32) {
    ((pane.w - size.w) / 2.0, (pane.h - size.h) / 2.0)
}

/// One item of a frame, borrowing the pairing's draws (nothing is copied to draw it).
struct View<'a> {
    key: &'a ItemKey,
    pairs: bool,
    opacity: f32,
    kind: ViewKind<'a>,
}

enum ViewKind<'a> {
    /// Lines moved by (dx, dy), then scaled about `origin`; line colours and letter spacing
    /// between the two ends' lines when `blend` is set (the same text in both).
    Text {
        lines: &'a [TextLine],
        dx: f32,
        dy: f32,
        scale: f32,
        origin: Option<(f32, f32)>,
        blend: Option<Blend<'a>>,
    },
    Shape(Draw),
}

impl View<'_> {
    fn to_item(&self) -> Item {
        let (thing, scale, origin) = match &self.kind {
            ViewKind::Text {
                lines,
                dx,
                dy,
                scale,
                origin,
                blend,
            } => {
                let lines = lines
                    .iter()
                    .enumerate()
                    .map(|(i, l)| {
                        let b = blended(l, i, *blend);
                        let mut l = l.clone();
                        l.x = b.x + dx;
                        l.y += dy;
                        l.color = b.color;
                        l.letter_spacing = b.letter_spacing;
                        l.w = b.w;
                        l
                    })
                    .collect();
                (Thing::Text(lines), *scale, *origin)
            }
            ViewKind::Shape(d) => (Thing::Shape(d.clone()), 1.0, None),
        };
        Item {
            key: self.key.clone(),
            pairs: self.pairs,
            thing,
            opacity: self.opacity,
            scale,
            origin,
        }
    }

    /// Appends the item's commands, the pane's top left at (px, py), at `o` times its opacity.
    fn push(&self, list: &mut DisplayList, px: f32, py: f32, o: f32) {
        let a = alpha(self.opacity * o);
        if a == 0 {
            return;
        }
        match &self.kind {
            ViewKind::Text {
                lines,
                dx,
                dy,
                scale,
                origin,
                blend,
            } => {
                for (i, l) in lines.iter().enumerate() {
                    let b = blended(l, i, *blend);
                    let (mut x, mut y) = (b.x + dx, l.y + dy);
                    if let Some((ox, oy)) = origin {
                        x = ox + scale * (x - ox);
                        y = oy + scale * (y - oy);
                    }
                    list.push_line(l, x + px, y + py, *scale, b.color, b.letter_spacing, b.w, a);
                }
            }
            ViewKind::Shape(d) => list.push_draw(d, px, py, a),
        }
    }
}

/// How the same text's lines blend between its two ends: colours at `ck`, letter spacing at
/// `k` (a headline is tighter than a small one: the tracking moves with the size, so the
/// glyphs keep one size across the switch from the old lines to the new; the lab's `recolor`
/// and `tracked`).
#[derive(Clone, Copy)]
struct Blend<'a> {
    a: &'a [TextLine],
    b: &'a [TextLine],
    k: f32,
    ck: f32,
}

/// A line as a blend draws it.
struct Blended {
    color: Color,
    letter_spacing: f32,
    /// Its width at that spacing, and where its ink starts in its box.
    w: f32,
    x: f32,
}

fn blended(l: &TextLine, i: usize, blend: Option<Blend>) -> Blended {
    let mut out = Blended {
        color: l.color,
        letter_spacing: l.letter_spacing,
        w: l.w,
        x: l.x,
    };
    let Some(Blend { a, b, k, ck }) = blend else {
        return out;
    };
    let (Some(ra), Some(rb)) = (a.get(i), b.get(i)) else {
        return out;
    };
    out.color = ra.color.mix(rb.color, ck);
    if ra.letter_spacing != rb.letter_spacing {
        // Letter spacing adds the same after every character (as CSS and both measures do),
        // so the width follows without measuring; the line keeps its aligned side in its box.
        out.letter_spacing = lerp(ra.letter_spacing, rb.letter_spacing, k);
        let n = l.text.chars().count() as f32;
        out.w = l.w + (out.letter_spacing - l.letter_spacing) * l.size * n;
        out.x = l.x + (l.w - out.w) * l.align;
    }
    out
}

/// An item as it is, moved by `off` (its origin with it), at `opacity`.
fn shifted<'a>(it: &'a Item, off: (f32, f32), opacity: f32, pairs: bool) -> View<'a> {
    let kind = match &it.thing {
        Thing::Text(lines) => ViewKind::Text {
            lines,
            dx: off.0,
            dy: off.1,
            scale: it.scale,
            origin: it.origin.map(|(x, y)| (x + off.0, y + off.1)),
            blend: None,
        },
        Thing::Shape(d) => {
            let mut d = d.clone();
            d.shift(off.0, off.1);
            ViewKind::Shape(d)
        }
    };
    View {
        key: &it.key,
        pairs,
        opacity,
        kind,
    }
}

/// A text's ink: where its widest line starts and how wide it is.
fn ink(lines: &[TextLine]) -> (f32, f32) {
    let mut best = (lines[0].x, 0.0f32);
    for l in lines {
        if l.w > best.1 {
            best = (l.x, l.w);
        }
    }
    best
}

impl Pairing {
    /// Every item at eased progress `k` (colours at `ck`) in a pane of `now`, in paint order,
    /// to `f` (the lab's `interpolateContent`, mode morph).
    fn each(&self, now: Size, k: f32, ck: f32, scope: Scope, f: &mut dyn FnMut(View)) {
        let (a, b) = (&self.a, &self.b);
        let off_now_a = offset_in(a.size, now);
        let off_now_b = offset_in(b.size, now);
        // The ends are the two lists as they are, in their own order.
        if k <= 0.0 && ck <= 0.0 {
            for it in a.items.iter().filter(|it| it.opacity > 0.0) {
                f(shifted(it, off_now_a, it.opacity, it.pairs));
            }
            return;
        }
        if k >= 1.0 && ck >= 1.0 {
            for it in &b.items {
                f(shifted(it, off_now_b, 1.0, true));
            }
            return;
        }
        let out_a = if k <= 0.0 {
            1.0
        } else if k >= 1.0 {
            0.0
        } else {
            fade_out(k)
        };
        let in_b = if k >= 1.0 {
            1.0
        } else if k <= 0.0 {
            0.0
        } else {
            fade_in(k)
        };
        // What only the old end has fades out, under the rest.
        for &(i, pairs) in &self.only_a {
            let it = &a.items[i];
            let o = it.opacity * out_a;
            if o > 0.0 {
                f(shifted(it, off_now_a, o, pairs));
            }
        }
        let off_a = offset_in(a.size, a.pane);
        let off_b = offset_in(b.size, b.pane);
        // Matched shapes and texts on their way (not fully opaque) first, in the new order;
        // then what only the new end has and the opaque texts, in the new order (a disc's mark
        // over its disc).
        for later in [false, true] {
            for op in &self.ops {
                match *op {
                    Op::In(j) => {
                        if later && in_b > 0.0 {
                            f(shifted(&b.items[j], off_now_b, in_b, true));
                        }
                    }
                    Op::Shape { a: i, b: j } => {
                        let ia = &a.items[i];
                        let was = lerp(ia.opacity, 1.0, k);
                        if !later && was > 0.0 {
                            let (Thing::Shape(da), Thing::Shape(db)) =
                                (&ia.thing, &b.items[j].thing)
                            else {
                                continue;
                            };
                            f(View {
                                key: &b.items[j].key,
                                pairs: true,
                                opacity: was,
                                kind: ViewKind::Shape(morph_shape(da, off_a, db, off_b, k, ck)),
                            });
                        }
                    }
                    Op::Text {
                        a: i,
                        b: j,
                        same,
                        near,
                    } => {
                        let ia = &a.items[i];
                        let was = lerp(ia.opacity, 1.0, k);
                        let how = (same, near, scope == Scope::All);
                        morph_text(ia, off_a, &b.items[j], off_b, k, ck, how, &mut |v| {
                            let o = v.opacity * was;
                            if (o < 1.0) != later {
                                f(View { opacity: o, ..v });
                            }
                        });
                    }
                }
            }
        }
    }
}

/// A text in both layouts (the lab's `morphText`).
#[allow(clippy::too_many_arguments)]
fn morph_text<'a>(
    from: &'a Item,
    off_a: (f32, f32),
    to: &'a Item,
    off_b: (f32, f32),
    k: f32,
    ck: f32,
    (same, near, scaled): (bool, bool, bool),
    f: &mut dyn FnMut(View<'a>),
) {
    let exact = |s: f32| if scaled { exact(s) } else { 1.0 };
    let (Thing::Text(a), Thing::Text(b)) = (&from.thing, &to.thing) else {
        return;
    };
    let ia = ink(a);
    let ib = ink(b);
    let ax = if a[0].align == b[0].align {
        a[0].align
    } else {
        0.5
    };
    // Where the anchor is on the draw itself, and where it shows: a snapshot's text may be drawn
    // scaled about an origin (it was mid-move), and its next move starts from what showed.
    let anchor_a = (
        off_a.0 + ia.0 + ax * ia.1,
        off_a.1 + a[0].y + a[0].line_height / 2.0,
    );
    let sa = from.scale;
    let o = from
        .origin
        .map_or(anchor_a, |(x, y)| (x + off_a.0, y + off_a.1));
    let shown_a = (o.0 + sa * (anchor_a.0 - o.0), o.1 + sa * (anchor_a.1 - o.1));
    let anchor_b = (
        off_b.0 + ib.0 + ax * ib.1,
        off_b.1 + b[0].y + b[0].line_height / 2.0,
    );
    let p = (
        lerp(shown_a.0, anchor_b.0, k),
        lerp(shown_a.1, anchor_b.1, k),
    );
    let fa = a[0].size;
    let fb = b[0].size;
    let size = lerp(sa * fa, fb, k);
    // The lines of one end placed so that its anchor is at `p` (before scaling about `p`).
    let place =
        |anchor: (f32, f32), off: (f32, f32)| (off.0 + p.0 - anchor.0, off.1 + p.1 - anchor.1);

    if same {
        let from_a = k < 0.5;
        let (src, anchor, off, fs) = if from_a {
            (a, anchor_a, off_a, fa)
        } else {
            (b, anchor_b, off_b, fb)
        };
        let blend = Blend { a, b, k, ck };
        // The source's ink at the tracking between the ends'.
        let src_w = src
            .iter()
            .enumerate()
            .map(|(i, l)| blended(l, i, Some(blend)).w)
            .fold(0.0, f32::max);
        let width = lerp(sa * ia.1, ib.1, k);
        let scale = if src_w > 0.0 {
            width / src_w
        } else {
            size / fs
        };
        let (dx, dy) = place(anchor, off);
        f(View {
            key: &to.key,
            pairs: true,
            opacity: 1.0,
            kind: ViewKind::Text {
                lines: src,
                dx,
                dy,
                scale: exact(scale),
                origin: Some(p),
                blend: Some(blend),
            },
        });
        return;
    }
    let oa = if k <= 0.0 {
        1.0
    } else if near {
        clamp01((0.5 + NEAR - k) / (2.0 * NEAR))
    } else {
        fade_out(k)
    };
    let ob = if k >= 1.0 {
        1.0
    } else if near {
        clamp01((k - 0.5 + NEAR) / (2.0 * NEAR))
    } else {
        fade_in(k)
    };
    if oa > 0.0 {
        let (dx, dy) = place(anchor_a, off_a);
        f(View {
            key: &from.key,
            pairs: false,
            opacity: oa,
            kind: ViewKind::Text {
                lines: a,
                dx,
                dy,
                scale: exact(size / fa),
                origin: Some(p),
                blend: None,
            },
        });
    }
    if ob > 0.0 {
        let (dx, dy) = place(anchor_b, off_b);
        f(View {
            key: &to.key,
            pairs: true,
            opacity: ob,
            kind: ViewKind::Text {
                lines: b,
                dx,
                dy,
                scale: exact(size / fb),
                origin: Some(p),
                blend: None,
            },
        });
    }
}

/// A shape in both layouts: its rectangle and colours in between (the lab's `morphShape`).
fn morph_shape(a: &Draw, off_a: (f32, f32), b: &Draw, off_b: (f32, f32), k: f32, ck: f32) -> Draw {
    let moved = |d: &Draw, off: (f32, f32)| {
        let mut d = d.clone();
        d.shift(off.0, off.1);
        d
    };
    if k >= 1.0 && ck >= 1.0 {
        return moved(b, off_b);
    }
    if k <= 0.0 && ck <= 0.0 {
        return moved(a, off_a);
    }
    let pos = |pa: f32, oa: f32, pb: f32, ob: f32| lerp(pa + oa, pb + ob, k);
    match (a, b) {
        (
            Draw::Rect {
                x: xa,
                y: ya,
                w: wa,
                h: ha,
                r: ra,
                fill: fa,
                stroke: sa,
            },
            Draw::Rect {
                x: xb,
                y: yb,
                w: wb,
                h: hb,
                r: rb,
                fill: fb,
                stroke: sb,
            },
        ) => Draw::Rect {
            x: pos(*xa, off_a.0, *xb, off_b.0),
            y: pos(*ya, off_a.1, *yb, off_b.1),
            w: lerp(*wa, *wb, k),
            h: lerp(*ha, *hb, k),
            r: lerp(*ra, *rb, k),
            fill: mix_optional(*fa, *fb, ck),
            stroke: match (sa, sb) {
                (Some((ca, wa)), Some((cb, wb))) => Some((ca.mix(*cb, ck), lerp(*wa, *wb, k))),
                (Some((c, wa)), None) if ck < 0.5 => Some((*c, lerp(*wa, 1.0, k))),
                (None, Some((c, wb))) if ck >= 0.5 => Some((*c, lerp(1.0, *wb, k))),
                _ => None,
            },
        },
        (
            Draw::Glyph {
                x: xa,
                y: ya,
                w: wa,
                h: ha,
                colors: ca,
                ..
            },
            Draw::Glyph {
                glyph,
                x: xb,
                y: yb,
                w: wb,
                h: hb,
                colors: cb,
            },
        ) => Draw::Glyph {
            glyph: *glyph,
            x: pos(*xa, off_a.0, *xb, off_b.0),
            y: pos(*ya, off_a.1, *yb, off_b.1),
            w: lerp(*wa, *wb, k),
            h: lerp(*ha, *hb, k),
            colors: [
                ca[0].mix(cb[0], ck),
                ca[1].mix(cb[1], ck),
                ca[2].mix(cb[2], ck),
            ],
        },
        _ => moved(b, off_b),
    }
}

fn mix_optional(a: Option<Color>, b: Option<Color>, t: f32) -> Option<Color> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.mix(b, t)),
        _ if t < 0.5 => a,
        _ => b,
    }
}

// ---------------------------------------------------------------------------------------------
// A move of the whole screen

/// What a frame's panes show: the widgets by id, and the answers chosen on this device.
pub trait Content {
    fn widget(&self, id: &str) -> Option<&Widget>;
    /// The answer chosen on this device on the widget's Choice, if any.
    fn answer(&self, id: &str) -> Option<Answer>;
}

/// [`Content`] from two lookups.
#[derive(Clone, Copy)]
pub struct Lookup<'w> {
    pub widget: &'w dyn Fn(&str) -> Option<&'w Widget>,
    pub answer: &'w dyn Fn(&str) -> Option<Answer>,
}

impl Content for Lookup<'_> {
    fn widget(&self, id: &str) -> Option<&Widget> {
        (self.widget)(id)
    }
    fn answer(&self, id: &str) -> Option<Answer> {
        (self.answer)(id)
    }
}

/// How a move's content is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Options {
    pub scope: Scope,
}

/// What every morphing pane showed at one moment of a move ([`Morph::snapshot`]): a move that
/// interrupts it starts each of those panes from that picture, so nothing jumps back to a
/// layout.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Snapshot {
    /// By widget and whether the pane is a peek: under and over the sliding shelf one is both.
    pub panes: Vec<((String, bool), End)>,
}

/// What a pane's content follows from one end to the other.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Clock {
    /// The pane moves or changes size: the move's eased progress (its rectangle's).
    Move,
    /// It stays, but its widget changed: `motion.durations.content` from the move's start.
    Content,
    /// It stays and only its surface changes: the surface cross-fade's progress.
    Surface,
}

/// How an end is laid out, to lay it out again when a time value ticks.
#[derive(Clone, Copy, Debug, PartialEq)]
struct EndSpec {
    size: Size,
    pane: Size,
    corners: Corners,
    surface: Surface,
    /// The widget and answer after the change (else before).
    new: bool,
}

#[derive(Clone, Debug, PartialEq)]
struct PaneMorph {
    widget: String,
    peek: bool,
    clock: Clock,
    pairing: Pairing,
    /// The old end is a snapshot (kept as it is when the new end is laid out again).
    snapshot: bool,
    lay_a: EndSpec,
    lay_b: EndSpec,
}

impl PaneMorph {
    /// Whether it is the content of `p`.
    fn is(&self, p: &FramePane) -> bool {
        self.widget == p.widget && self.peek == p.peek.is_some()
    }
}

/// A move of the screen from one frame to another with its content morphing (the lab's
/// `SceneView` with content motion `morph`): both ends of every pane whose content changes are
/// laid out and paired once, so a frame is arithmetic plus the display list. Panes whose content
/// does not change (they only shift, arrive or leave) are drawn as their layout through the
/// [`LayoutCache`], exactly as [`crate::display::compose_cached`] draws them.
#[derive(Clone, Debug, PartialEq)]
pub struct Morph {
    pub from: Frame,
    pub to: Frame,
    /// The move's length (`frame::transition_ms`; for a widget that changes without a new
    /// scene, `motion::CONTENT_MS` with `from` and `to` the same frame).
    pub ms: u32,
    /// Read every frame: a move may switch to [`Scope::Crisp`] half-way (frames that do not
    /// fit) without being prepared again.
    pub options: Options,
    panes: Vec<PaneMorph>,
    /// When a time value of a morphing pane changes next: its ends are laid out again then.
    next_tick: Option<Ms>,
}

impl Morph {
    /// Prepares the move from `from` (what is on screen) to `to` at the clock `now`. `before`
    /// gives the widgets (and answers) as they were, `after` as they are: a widget that differs
    /// morphs from its old layout to its new one, carried by its pane's move. `snapshot`: what
    /// the panes showed when this move interrupted another one.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        from: Frame,
        to: Frame,
        ms: u32,
        before: &dyn Content,
        after: &dyn Content,
        now: Ms,
        measure: &dyn Measure,
        options: Options,
        snapshot: Option<Snapshot>,
    ) -> Morph {
        let probe = interpolate(&from, &to, 0.0, ms);
        let mut snaps = snapshot.map(|s| s.panes).unwrap_or_default();
        let mut panes: Vec<PaneMorph> = Vec::new();
        for p in &probe.panes {
            let Some(e) = p.ends else { continue };
            if panes.iter().any(|m| m.is(p)) {
                continue;
            }
            // A pane that becomes a peek (or the other way round) was the only one of its widget.
            let twins = from.panes.iter().filter(|q| q.widget == p.widget).count() > 1;
            let snap = snaps
                .iter()
                .position(|((w, peek), _)| *w == p.widget && (!twins || *peek == p.peek.is_some()))
                .map(|i| snaps.swap_remove(i).1);
            let Some((old, new)) = widgets(&p.widget, before, after) else {
                continue;
            };
            let changed = old != new || before.answer(&p.widget) != after.answer(&p.widget);
            let fading = p.from.is_some();
            // A pane whose content keeps its size and corners only shifts: its one layout,
            // centred, is what the morph would draw too.
            let reshapes = e.from.size != e.to.size
                || e.from.corners != e.to.corners
                || e.from.rect.size() != e.to.rect.size();
            if snap.is_none() && !reshapes && !changed && !fading {
                continue;
            }
            let moves = snap.is_some() || reshapes || e.from.rect != e.to.rect;
            let clock = match (moves, changed) {
                (true, _) => Clock::Move,
                (false, true) => Clock::Content,
                (false, false) => Clock::Surface,
            };
            let surface_a = p.from.unwrap_or(p.surface);
            let (end_a, end_b) = if moves { (e.from, e.to) } else { (e.to, e.to) };
            let spec = |end: crate::frame::PaneEnd, surface, new| EndSpec {
                size: end.size,
                pane: end.rect.size(),
                corners: end.corners,
                surface,
                new,
            };
            let lay_a = spec(end_a, surface_a, false);
            let lay_b = spec(end_b, p.surface, true);
            let snapshot = snap.is_some();
            let a = match snap {
                Some(end) => end,
                None => lay_end(&p.widget, &lay_a, old, before, now, measure),
            };
            let b = lay_end(&p.widget, &lay_b, new, after, now, measure);
            panes.push(PaneMorph {
                widget: p.widget.clone(),
                peek: p.peek.is_some(),
                clock,
                pairing: Pairing::new(a, b),
                snapshot,
                lay_a,
                lay_b,
            });
        }
        let mut m = Morph {
            from,
            to,
            ms,
            options,
            panes,
            next_tick: None,
        };
        m.next_tick = m.tick_after(now, before, after);
        m
    }

    /// The frame of the screen at `t` (0…1 of the move, linear in time).
    pub fn frame_at(&self, t: f32) -> Frame {
        if t >= 1.0 {
            self.to.clone()
        } else {
            interpolate(&self.from, &self.to, t, self.ms)
        }
    }

    /// Whether the pane of `widget` morphs in this move (else it is drawn as its layout).
    pub fn morphs(&self, widget: &str) -> bool {
        self.panes.iter().any(|p| p.widget == widget)
    }

    /// The display list of `frame`, this move's frame at `t` ([`Morph::frame_at`]): morphing
    /// panes as their items, the others as their layout (kept in `cache`). `now` is the clock
    /// time values show; when one ticks, the ends of its pane are laid out again.
    #[allow(clippy::too_many_arguments)]
    pub fn compose(
        &mut self,
        frame: &Frame,
        t: f32,
        now: Ms,
        before: &dyn Content,
        after: &dyn Content,
        measure: &dyn Measure,
        cache: &mut LayoutCache,
    ) -> DisplayList {
        let mut list = DisplayList::default();
        self.compose_into(&mut list, frame, t, now, before, after, measure, cache);
        list
    }

    /// [`Morph::compose`] into `list` (cleared first; its capacity is kept).
    #[allow(clippy::too_many_arguments)]
    pub fn compose_into(
        &mut self,
        list: &mut DisplayList,
        frame: &Frame,
        t: f32,
        now: Ms,
        before: &dyn Content,
        after: &dyn Content,
        measure: &dyn Measure,
        cache: &mut LayoutCache,
    ) {
        if self.next_tick.is_some_and(|n| now >= n) {
            self.relayout(now, before, after, measure);
        }
        list.cmds.clear();
        begin_screen(list, frame);
        let covered = frame.covered();
        for p in &frame.panes {
            let Some(wd) = after.widget(&p.widget).or(before.widget(&p.widget)) else {
                continue;
            };
            if !open_pane(list, p, covered) {
                continue;
            }
            match self.pane_at(p, t) {
                Some((m, k, ck)) => {
                    let (px, py, o) = (p.rect.x, p.rect.y, p.opacity * p.content);
                    m.pairing
                        .each(p.rect.size(), k, ck, self.options.scope, &mut |v| {
                            v.push(list, px, py, o)
                        });
                }
                None => {
                    let answer = after.answer(&p.widget).or(before.answer(&p.widget));
                    rest_content(list, p, wd, answer, now, measure, cache);
                }
            }
            list.cmds.push(Cmd::Unclip);
        }
        end_screen(list, frame);
    }

    /// What a pane of this move's frame at `t` draws as items (in pane coordinates), if it
    /// morphs: the lab's `movingContent` items.
    pub fn items(&self, p: &FramePane, t: f32) -> Option<Vec<Item>> {
        let (m, k, ck) = self.pane_at(p, t)?;
        let mut out = Vec::new();
        m.pairing
            .each(p.rect.size(), k, ck, self.options.scope, &mut |v| {
                out.push(v.to_item())
            });
        Some(out)
    }

    /// What every morphing pane of `frame` (this move's frame at `t`) shows, for a move that
    /// interrupts this one ([`Morph::new`]'s `snapshot`).
    pub fn snapshot(&self, frame: &Frame, t: f32) -> Snapshot {
        let mut panes = Vec::new();
        for p in &frame.panes {
            let key = (p.widget.clone(), p.peek.is_some());
            if panes.iter().any(|(k, _)| *k == key) {
                continue;
            }
            if let Some(items) = self.items(p, t) {
                panes.push((key, End::snapshot(items, p.rect.size())));
            }
        }
        Snapshot { panes }
    }

    /// Bytes the move holds on the heap (both frames and every pane's ends and pairing; the
    /// frames' widget ids and the like included as capacities).
    pub fn heap_bytes(&self) -> usize {
        let frame = |f: &Frame| {
            f.panes.capacity() * core::mem::size_of::<FramePane>()
                + f.panes.iter().map(|p| p.widget.capacity()).sum::<usize>()
        };
        frame(&self.from)
            + frame(&self.to)
            + self.panes.capacity() * core::mem::size_of::<PaneMorph>()
            + self
                .panes
                .iter()
                .map(|p| p.widget.capacity() + p.pairing.heap_bytes())
                .sum::<usize>()
    }

    /// The pane's morph and its progress (content, colours), for `p` of this move's frame at `t`.
    fn pane_at(&self, p: &FramePane, t: f32) -> Option<(&PaneMorph, f32, f32)> {
        let e = p.ends?;
        let m = self.panes.iter().find(|m| m.is(p))?;
        let k = match m.clock {
            Clock::Move => e.k,
            Clock::Content => {
                let ms = t.clamp(0.0, 1.0) * self.ms as f32;
                ease((ms / motion::CONTENT_MS as f32).min(1.0))
            }
            Clock::Surface => p.mix,
        };
        // While the surface cross-fades, colours follow it; once it is over, the old end is
        // the old content on the new surface (the lab's `fromSurfaceOf`), whose colours are
        // the new end's when only the surface changed: they are reached.
        let ck = if p.from.is_some() && p.mix < 1.0 {
            p.mix
        } else if m.lay_a.surface != m.lay_b.surface {
            1.0
        } else {
            k
        };
        Some((m, k, ck))
    }

    fn tick_after(&self, now: Ms, before: &dyn Content, after: &dyn Content) -> Option<Ms> {
        let mut next: Option<Ms> = None;
        for p in &self.panes {
            for c in [before, after] {
                if let Some(t) = c.widget(&p.widget).and_then(|w| w.next_change(now)) {
                    next = Some(next.map_or(t, |n: Ms| n.min(t)));
                }
            }
        }
        next
    }

    /// Lays the ends of every morphing pane out again at `now` (a time value ticked); a
    /// snapshot end stays as it is.
    fn relayout(
        &mut self,
        now: Ms,
        before: &dyn Content,
        after: &dyn Content,
        measure: &dyn Measure,
    ) {
        for m in &mut self.panes {
            let Some((old, new)) = widgets(&m.widget, before, after) else {
                continue;
            };
            let a = if m.snapshot {
                m.pairing.a.clone()
            } else {
                lay_end(&m.widget, &m.lay_a, old, before, now, measure)
            };
            let b = lay_end(&m.widget, &m.lay_b, new, after, now, measure);
            m.pairing = Pairing::new(a, b);
        }
        self.next_tick = self.tick_after(now, before, after);
    }
}

/// A pane's widget before and after (one stands in for the other where it is missing).
fn widgets<'w>(
    id: &str,
    before: &'w dyn Content,
    after: &'w dyn Content,
) -> Option<(&'w Widget, &'w Widget)> {
    let old = before.widget(id).or(after.widget(id))?;
    let new = after.widget(id).unwrap_or(old);
    Some((old, new))
}

fn lay_end(
    id: &str,
    s: &EndSpec,
    w: &Widget,
    c: &dyn Content,
    now: Ms,
    measure: &dyn Measure,
) -> End {
    let pane = Pane {
        size: s.size,
        corners: s.corners,
        surface: Some(s.surface),
        step: None,
        answer: c.answer(id),
    };
    End::of_layout(&layout::layout(w, &pane, now, measure), w, s.size, s.pane)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn texts_that_mostly_agree() {
        // One is the other cut shorter (an ellipsis elsewhere), or they share most of a start.
        assert!(similar("openshrimp · core", "openshrimp · c…"));
        assert!(similar("Bash · git push · 3m", "Bash · git pu… · 3m"));
        assert!(!similar("Working", "Done"));
        assert!(!similar("ab", "ab…"), "too short to tell");
        assert!(!similar("Needs you", "asks"));
    }

    #[test]
    fn fades_take_turns_and_overlap_a_little() {
        assert_eq!(fade_out(0.0), 1.0);
        assert_eq!(fade_out(FADE), 0.0);
        assert_eq!(fade_in(1.0 - FADE), 0.0);
        assert_eq!(fade_in(1.0), 1.0);
        // Around the middle both show, each under a third.
        assert!(fade_out(0.5) > 0.0 && fade_out(0.5) < 0.34);
        assert!((fade_in(0.5) - fade_out(0.5)).abs() < 1e-6);
    }

    #[test]
    fn scales_near_one_are_one() {
        assert_eq!(exact(1.0 + 1e-7), 1.0);
        assert_ne!(exact(1.01), 1.0);
    }
}
