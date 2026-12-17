//! The display list: a frame of the screen as flat draw commands in **device pixels, fixed
//! point (1/16 px)**, ready for a rasterizer that draws any rectangle of the screen into a
//! buffer (column strips on the C6). Every command knows its bounds, so a strip skips what does
//! not touch it; clips nest (the screen's rounded corners, then each pane's).
//!
//! A full screen is a few tens of commands (every scene of the shared scenarios: at most 29), a few kilobytes of heap;
//! nothing here needs a frame buffer.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use crate::font::{face, Measure};
use crate::frame::{corners_of, separators_of, Frame, FramePane, Rect};
use crate::layout::{self, Answer, Corners, Draw, Pane, PaneLayout, TextLine};
use crate::num::{round, to_fx};
use crate::time::Ms;
use crate::tokens::{metrics::SHELF, profile, Color, ColorRole, GlyphId, Surface};
use crate::widget::Widget;

/// 1/16 of a device pixel.
pub type Fx = i32;

/// Device pixels per design unit.
pub const SCALE: f32 = profile::CANVAS_PIXEL_SCALE;

/// A rectangle in 1/16 device pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct PxRect {
    pub x: Fx,
    pub y: Fx,
    pub w: Fx,
    pub h: Fx,
}

impl PxRect {
    /// A rectangle in design units, at `(dx, dy)`. Edges are rounded, not the size, so
    /// neighbouring rectangles never leave a gap.
    pub fn from_units(x: f32, y: f32, w: f32, h: f32) -> PxRect {
        let x0 = to_fx(x, SCALE);
        let y0 = to_fx(y, SCALE);
        PxRect {
            x: x0,
            y: y0,
            w: to_fx(x + w, SCALE) - x0,
            h: to_fx(y + h, SCALE) - y0,
        }
    }

    pub fn intersects(&self, o: &PxRect) -> bool {
        self.x < o.x + o.w && o.x < self.x + self.w && self.y < o.y + o.h && o.y < self.y + self.h
    }

    /// The whole screen.
    pub fn screen() -> PxRect {
        PxRect::from_units(0.0, 0.0, profile::CANVAS_WIDTH, profile::CANVAS_HEIGHT)
    }
}

/// Corner radii, 1/16 px: top left, top right, bottom right, bottom left.
pub type Radii = [Fx; 4];

pub(crate) fn radii(c: Corners) -> Radii {
    [
        to_fx(c.tl, SCALE),
        to_fx(c.tr, SCALE),
        to_fx(c.br, SCALE),
        to_fx(c.bl, SCALE),
    ]
}

/// Opacity 0…1 as 0…255.
pub(crate) fn alpha(o: f32) -> u8 {
    round(o.clamp(0.0, 1.0) * 255.0) as u8
}

/// A line of text.
#[derive(Clone, Debug, PartialEq)]
pub struct TextCmd {
    /// Where the ink starts.
    pub x: Fx,
    /// Top of the line box; the glyphs are centred vertically in it ([`TextCmd::baseline`]).
    pub y: Fx,
    pub line_height: Fx,
    /// The advance width, for culling.
    pub w: Fx,
    /// The font size.
    pub size: Fx,
    pub weight: u16,
    /// In em.
    pub letter_spacing: f32,
    /// The letter spacing in 1/256 px per character, so the rasterizer needs no floats.
    pub track: i32,
    pub color: Color,
    pub alpha: u8,
    pub text: String,
}

impl TextCmd {
    /// The baseline, 1/16 px.
    pub fn baseline(&self) -> Fx {
        let f = face(self.weight);
        self.y + round(f.baseline(self.size as f32, self.line_height as f32)) as Fx
    }

    /// The baseline, 1/256 px, in integers (the rasterizer's).
    pub fn baseline256(&self) -> i32 {
        self.y * 16 + face(self.weight).baseline_fx(self.size, self.line_height)
    }

    /// Each glyph and the x of its origin (1/256 px), on the pen the layout measured with, in
    /// integers (the rasterizer's).
    pub fn glyphs256(&self, mut each: impl FnMut(char, i32)) {
        self.glyphs256_while(|c, x| {
            each(c, x);
            true
        });
    }

    /// [`TextCmd::glyphs256`] until `each` returns false.
    pub fn glyphs256_while(&self, mut each: impl FnMut(char, i32) -> bool) {
        face(self.weight).place_fx_while(&self.text, self.size, self.track, |c, x| {
            each(c, self.x * 16 + x)
        });
    }

    /// Whether each glyph of the run starts right of the one before (1/256 px): the face's
    /// smallest step at this size, less a rounding, plus the letter spacing, is positive, and
    /// the run has no character without width.
    pub fn glyphs_advance(&self) -> bool {
        let f = face(self.weight);
        (f.min_step as i64 * self.size as i64 * 16) / f.units_per_em as i64 - 1 + self.track as i64
            > 0
            // No character without width (a combining mark: none below U+0300).
            && self
                .text
                .chars()
                .all(|c| (c as u32) < 0x300 || f.advance(c) > 0)
    }

    /// Each glyph and the x of its origin (1/16 px), on the pen the layout measured with.
    pub fn glyphs(&self, mut each: impl FnMut(char, Fx)) {
        face(self.weight).place(&self.text, self.size as f32, self.letter_spacing, |c, x| {
            each(c, self.x + round(x) as Fx)
        });
    }
}

/// One draw command.
#[derive(Clone, Debug, PartialEq)]
pub enum Cmd {
    /// Clips what follows to a rounded rectangle, inside the current clip, until [`Cmd::Unclip`].
    Clip {
        rect: PxRect,
        radii: Radii,
    },
    Unclip,
    /// A filled rounded rectangle.
    Fill {
        rect: PxRect,
        radii: Radii,
        color: Color,
        alpha: u8,
    },
    /// A rounded rectangle's outline, `width` wide, inside its bounds.
    Stroke {
        rect: PxRect,
        radius: Fx,
        width: Fx,
        color: Color,
        alpha: u8,
    },
    Text(TextCmd),
    /// Part of a ring: centred on (`cx`, `cy`), `r` to the middle of its line, `width` wide,
    /// from 12 o'clock clockwise up to `end`, a pseudo-angle ([`pseudo_angle`], 0…4096 for a
    /// whole turn). Its ends are cut along the radius; a caller wanting round ends adds discs.
    Arc {
        cx: Fx,
        cy: Fx,
        r: Fx,
        width: Fx,
        end: i32,
        color: Color,
        alpha: u8,
    },
    /// A glyph of `glyphs.json` scaled into `rect`, one colour per role (`GlyphId::roles`).
    Glyph {
        glyph: GlyphId,
        rect: PxRect,
        colors: [Color; 3],
        alpha: u8,
    },
    /// A square of `n` × `n` modules, each `module` wide, from (`x`, `y`): the set bits
    /// (row-major, most significant first) in `color`, the others left as they are. Crisp: a
    /// QR code (#147) whose modules are whole pixels.
    Bits {
        x: Fx,
        y: Fx,
        module: Fx,
        n: u16,
        bits: Vec<u8>,
        color: Color,
        alpha: u8,
    },
    /// A convex quadrilateral (clockwise on screen, y down), anti-aliased: the celebration's
    /// confetti, each square turned a little (#147).
    Quad {
        pts: [(Fx, Fx); 4],
        color: Color,
        alpha: u8,
    },
}

impl Cmd {
    /// Where the command draws (None for the clip markers).
    pub fn bounds(&self) -> Option<PxRect> {
        match self {
            Cmd::Clip { rect, .. } => Some(*rect),
            Cmd::Unclip => None,
            Cmd::Fill { rect, .. } | Cmd::Stroke { rect, .. } | Cmd::Glyph { rect, .. } => {
                Some(*rect)
            }
            Cmd::Bits {
                x, y, module, n, ..
            } => Some(PxRect {
                x: *x,
                y: *y,
                w: module * *n as Fx,
                h: module * *n as Fx,
            }),
            Cmd::Quad { pts, .. } => {
                let (mut x0, mut y0, mut x1, mut y1) = (Fx::MAX, Fx::MAX, Fx::MIN, Fx::MIN);
                for (x, y) in pts {
                    (x0, y0, x1, y1) = (x0.min(*x), y0.min(*y), x1.max(*x), y1.max(*y));
                }
                Some(PxRect {
                    x: x0,
                    y: y0,
                    w: x1 - x0,
                    h: y1 - y0,
                })
            }
            Cmd::Text(t) => Some(PxRect {
                x: t.x,
                y: t.y,
                w: t.w,
                h: t.line_height,
            }),
            Cmd::Arc {
                cx, cy, r, width, ..
            } => {
                let o = r + width / 2 + 16;
                Some(PxRect {
                    x: cx - o,
                    y: cy - o,
                    w: 2 * o,
                    h: 2 * o,
                })
            }
        }
    }
}

/// A direction's angle from 12 o'clock, clockwise on screen (y down), as a pseudo-angle: 0…4096
/// for a whole turn, 1024 a quadrant, monotonic in the true angle but not proportional to it
/// (integer only, no trigonometry: the rasterizer compares it per pixel). `(dx, dy)` in any
/// unit, `dy` downwards.
pub fn pseudo_angle(dx: i32, dy: i32) -> i32 {
    let (u, v) = (dx as i64, -(dy as i64));
    let q = |a: i64, b: i64| {
        if a + b == 0 {
            0
        } else {
            (a * 1024 / (a + b)) as i32
        }
    };
    if u >= 0 && v > 0 {
        q(u, v)
    } else if u > 0 && v <= 0 {
        1024 + q(-v, u)
    } else if u <= 0 && v < 0 {
        2048 + q(-u, -v)
    } else {
        3072 + q(v, -u)
    }
}

/// sin and cos of a turn's fraction `p` (0…1, from 12 o'clock clockwise: (sin, -cos) is the
/// direction on screen), close enough for drawing (Bhaskara's sine, 0.2 % at most).
pub fn turn_sin_cos(p: f32) -> (f32, f32) {
    use core::f32::consts::PI;
    let sin = |x: f32| {
        // x in [0, 2π)
        let (x, sign) = if x > PI { (x - PI, -1.0) } else { (x, 1.0) };
        sign * 16.0 * x * (PI - x) / (5.0 * PI * PI - 4.0 * x * (PI - x))
    };
    let a = (p - crate::num::floor(p)) * 2.0 * PI;
    let c = a + PI / 2.0;
    let c = if c >= 2.0 * PI { c - 2.0 * PI } else { c };
    (sin(a), sin(c))
}

/// A frame of the screen.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct DisplayList {
    pub cmds: Vec<Cmd>,
}

impl DisplayList {
    /// The commands a rasterizer needs for `area` (a strip): the clip markers and whatever
    /// touches it, in order.
    pub fn touching<'a>(&'a self, area: &'a PxRect) -> impl Iterator<Item = &'a Cmd> + 'a {
        self.cmds.iter().filter(move |c| match c {
            Cmd::Clip { .. } | Cmd::Unclip => true,
            c => c.bounds().is_some_and(|b| b.intersects(area)),
        })
    }

    /// Appends a pane's layout, placed at (dx, dy) design units, at opacity `o`.
    pub fn push_layout(&mut self, l: &PaneLayout, dx: f32, dy: f32, o: f32) {
        let a = alpha(o);
        if a == 0 {
            return;
        }
        for k in &l.draws {
            self.push_draw(&k.draw, dx, dy, a);
        }
    }

    /// Appends one draw of a layout, placed at (dx, dy) design units, at opacity `a` (0…255).
    pub fn push_draw(&mut self, d: &Draw, dx: f32, dy: f32, a: u8) {
        match d {
            Draw::Text(t) => self.push_text(t, t.x + dx, t.y + dy, 1.0, t.color, a),
            Draw::Rect {
                x,
                y,
                w,
                h,
                r,
                fill,
                stroke,
            } => {
                let rect = PxRect::from_units(x + dx, y + dy, *w, *h);
                let radius = to_fx(*r, SCALE);
                if let Some(color) = fill {
                    self.cmds.push(Cmd::Fill {
                        rect,
                        radii: [radius; 4],
                        color: *color,
                        alpha: a,
                    });
                }
                if let Some((color, width)) = stroke {
                    self.cmds.push(Cmd::Stroke {
                        rect,
                        radius,
                        width: to_fx(*width, SCALE),
                        color: *color,
                        alpha: a,
                    });
                }
            }
            Draw::Glyph {
                glyph,
                x,
                y,
                w,
                h,
                colors,
            } => self.cmds.push(Cmd::Glyph {
                glyph: *glyph,
                rect: PxRect::from_units(x + dx, y + dy, *w, *h),
                colors: *colors,
                alpha: a,
            }),
        }
    }

    /// Appends a line of text with its line box's top left at (x, y) design units, drawn
    /// `scale` times its size (line box, size and letter spacing scale together; at scale 1 and
    /// a baked size the rasterizer blits it crisp).
    pub fn push_text(&mut self, t: &TextLine, x: f32, y: f32, scale: f32, color: Color, a: u8) {
        self.push_line(t, x, y, scale, color, t.letter_spacing, t.w, a);
    }

    /// [`DisplayList::push_text`] at another letter spacing (and the width it gives): a text
    /// morphing between two styles.
    #[allow(clippy::too_many_arguments)]
    pub fn push_line(
        &mut self,
        t: &TextLine,
        x: f32,
        y: f32,
        scale: f32,
        color: Color,
        letter_spacing: f32,
        w: f32,
        a: u8,
    ) {
        let size = t.size * scale;
        self.cmds.push(Cmd::Text(TextCmd {
            x: to_fx(x, SCALE),
            y: to_fx(y, SCALE),
            line_height: to_fx(t.line_height * scale, SCALE),
            w: to_fx(w * scale, SCALE),
            size: to_fx(size, SCALE),
            weight: t.weight,
            letter_spacing,
            track: round(letter_spacing * size * SCALE * 256.0) as i32,
            color,
            alpha: a,
            text: t.text.clone(),
        }));
    }
}

/// A frame of the screen as a display list: the screen's rounded clip and background, the
/// lines between panes, then each pane (clipped to its rectangle and corners) with its surface
/// and its widget laid out at its content size, centred. While a surface cross-fades, the
/// content is laid out on both surfaces, the new one over the old at the fade's progress.
/// Panes whose widget `widget` does not know are left out.
pub fn compose<'w>(
    frame: &Frame,
    widget: &dyn Fn(&str) -> Option<&'w Widget>,
    now: Ms,
    measure: &dyn Measure,
) -> DisplayList {
    compose_answered(frame, widget, &|_| None, now, measure)
}

/// [`compose`], with the answers chosen on this device (by widget id): an answered Choice is
/// drawn confirmed ([`Answer`]).
pub fn compose_answered<'w>(
    frame: &Frame,
    widget: &dyn Fn(&str) -> Option<&'w Widget>,
    answer: &dyn Fn(&str) -> Option<Answer>,
    now: Ms,
    measure: &dyn Measure,
) -> DisplayList {
    compose_cached(
        frame,
        widget,
        answer,
        now,
        measure,
        &mut LayoutCache::default(),
    )
}

/// Pane layouts kept from frame to frame. A move shifts, resizes and fades panes, but lays each
/// one out at one of its two end sizes, so most frames of a move need no layout at all (on the
/// C6 a layout of three panes costs about 7 ms). An entry is found by everything a layout reads:
/// the widget and its rev, the size, corners, surface, answer, and when its time values tick
/// next (so a `$progress` bar holds still between its redraw steps, as it does at rest). A
/// widget changed without a new rev (a `patch`) is not seen: clear the cache then.
#[derive(Clone, Debug, Default)]
pub struct LayoutCache {
    entries: Vec<(LayoutKey, PaneLayout)>,
}

#[derive(Clone, Debug, PartialEq)]
struct LayoutKey {
    widget: String,
    rev: u32,
    size: (u32, u32),
    corners: [u32; 4],
    surface: Surface,
    answer: Option<Answer>,
    tick: Option<Ms>,
}

impl LayoutCache {
    /// At most this many layouts are kept (the oldest goes first): two ends of six panes, each
    /// on two surfaces while it cross-fades.
    pub const MAX: usize = 24;

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The layout for `key`, laid out now if it is not kept.
    fn get(&mut self, key: LayoutKey, lay: impl FnOnce() -> PaneLayout) -> &PaneLayout {
        let i = match self.entries.iter().position(|(k, _)| *k == key) {
            Some(i) => i,
            None => {
                if self.entries.len() == Self::MAX {
                    self.entries.remove(0);
                }
                self.entries.push((key, lay()));
                self.entries.len() - 1
            }
        };
        &self.entries[i].1
    }
}

/// [`compose_answered`], keeping pane layouts in `cache` for the next frame.
pub fn compose_cached<'w>(
    frame: &Frame,
    widget: &dyn Fn(&str) -> Option<&'w Widget>,
    answer: &dyn Fn(&str) -> Option<Answer>,
    now: Ms,
    measure: &dyn Measure,
    cache: &mut LayoutCache,
) -> DisplayList {
    let mut list = DisplayList::default();
    begin_screen(&mut list, frame);
    let covered = frame.covered();
    for p in &frame.panes {
        let Some(wd) = widget(&p.widget) else {
            continue;
        };
        if open_pane(&mut list, p, covered) {
            rest_content(&mut list, p, wd, answer(&p.widget), now, measure, cache);
            list.cmds.push(Cmd::Unclip);
        }
    }
    end_screen(&mut list, frame);
    list
}

/// How every frame ends: the shelf's hint over the panes ([`push_shelf_hint`]), then the
/// screen's clip closes.
pub(crate) fn end_screen(list: &mut DisplayList, frame: &Frame) {
    push_shelf_hint(list, frame);
    list.cmds.push(Cmd::Unclip);
}

/// The shelf's hint (ADR 0017), at rest: `(x, y, w, h)` in design units. A short handle on the
/// left edge, half-way down: the side the shelf is pulled from (tokens `metrics.Shelf`).
pub fn shelf_hint_rect() -> (f32, f32, f32, f32) {
    let (w, h) = (SHELF.hint_width, SHELF.hint_height);
    (SHELF.hint_inset, (profile::CANVAS_HEIGHT - h) / 2.0, w, h)
}

/// The shelf's hint `frame` shows: its rectangle (design units) and colour, or None while
/// nothing is below the screen ([`Frame::below`]: put away while alive, or waiting for room).
/// The quiet ink of the pane under it, black where there is none (the empty screen); never a
/// number. A peek rises from the bottom edge and never reaches it.
pub fn shelf_hint(frame: &Frame) -> Option<((f32, f32, f32, f32), Color)> {
    if !frame.below() {
        return None;
    }
    let (x, y, w, h) = shelf_hint_rect();
    let (cx, cy) = (x + w / 2.0, y + h / 2.0);
    let surface = frame
        .panes
        .iter()
        .rev()
        .find(|p| {
            p.peek.is_none()
                && cx >= p.rect.x
                && cx < p.rect.x + p.rect.w
                && cy >= p.rect.y
                && cy < p.rect.y + p.rect.h
        })
        .map_or(Surface::Black, |p| p.surface);
    Some(((x, y, w, h), surface.colors().get(ColorRole::Quiet)))
}

/// Pushes the shelf's hint ([`shelf_hint`]): one opaque fill, a pill.
pub fn push_shelf_hint(list: &mut DisplayList, frame: &Frame) {
    let Some(((x, y, w, h), color)) = shelf_hint(frame) else {
        return;
    };
    list.cmds.push(Cmd::Fill {
        rect: PxRect::from_units(x, y, w, h),
        radii: [to_fx(w / 2.0, SCALE); 4],
        color,
        alpha: 255,
    });
}

/// How every frame starts: the screen's rounded clip (closed by the caller's last
/// [`Cmd::Unclip`]), its black background and the lines between panes.
pub(crate) fn begin_screen(list: &mut DisplayList, frame: &Frame) {
    let screen = PxRect::screen();
    list.cmds.push(Cmd::Clip {
        rect: screen,
        radii: radii(Corners::all(profile::CANVAS_CORNER_RADIUS)),
    });
    list.cmds.push(Cmd::Fill {
        rect: screen,
        radii: [0; 4],
        color: Surface::Black.colors().background,
        alpha: 255,
    });
    for s in separators_of(frame) {
        list.cmds.push(Cmd::Fill {
            rect: PxRect::from_units(s.x, s.y, s.w, s.h),
            radii: [0; 4],
            color: profile::PANE_GAP_COLOR,
            alpha: 255,
        });
    }
}

/// Opens a pane: its clip (rectangle and corners) and its surface (two while it cross-fades).
/// A pane under the sliding shelf only where it still shows, past `covered` ([`Frame::covered`]).
/// False, with nothing pushed, for a pane too small to draw; else the caller closes the clip.
pub(crate) fn open_pane(list: &mut DisplayList, p: &FramePane, covered: f32) -> bool {
    let mut shown = p.rect;
    let mut corners = corners_of(p.rect);
    if p.peek.is_none() && covered > shown.x {
        shown.w -= covered - shown.x;
        shown.x = covered;
        (corners.tl, corners.bl) = (0.0, 0.0);
    }
    let Rect { x, y, w, h } = shown;
    if w < 0.5 || h < 0.5 {
        return false;
    }
    let rect = PxRect::from_units(x, y, w, h);
    let r = radii(corners);
    list.cmds.push(Cmd::Clip { rect, radii: r });
    let fill = |color: Color, o: f32| Cmd::Fill {
        rect,
        radii: r,
        color,
        alpha: alpha(o),
    };
    match p.from.filter(|_| p.mix < 1.0) {
        Some(from) => {
            let under = p.from_background.unwrap_or(from.colors().background);
            let new = p.surface.colors().background;
            if alpha(p.opacity) == 255 {
                // Two opaque surfaces, the new one over the old at the fade's alpha: one opaque
                // fill of the mixed colour paints the same (an alpha fill of a whole pane costs
                // about 45 times an opaque one on the device).
                let a = alpha(p.mix) as f32 / 255.0;
                list.cmds.push(fill(under.mix(new, a), 1.0));
                return true;
            }
            list.cmds.push(fill(under, p.opacity));
            list.cmds
                .push(fill(p.surface.colors().background, p.opacity * p.mix));
        }
        None => list
            .cmds
            .push(fill(p.surface.colors().background, p.opacity)),
    }
    true
}

/// A pane's layout on its own surface, from `cache` (as [`rest_content`] lays it out, so a
/// pane drawn this frame is a hit).
pub(crate) fn pane_layout<'c>(
    cache: &'c mut LayoutCache,
    p: &FramePane,
    wd: &Widget,
    answered: Option<Answer>,
    now: Ms,
    measure: &dyn Measure,
) -> &'c PaneLayout {
    let size = p.layout_size();
    let corners = p.content_corners();
    let key = LayoutKey {
        widget: p.widget.clone(),
        rev: wd.rev,
        size: (size.w.to_bits(), size.h.to_bits()),
        corners: [corners.tl, corners.tr, corners.br, corners.bl].map(f32::to_bits),
        surface: p.surface,
        answer: answered,
        tick: wd.next_change_in(now, size),
    };
    let pane = Pane {
        size,
        corners,
        surface: Some(p.surface),
        step: None,
        answer: answered,
    };
    cache.get(key, || layout::layout(wd, &pane, now, measure))
}

/// A pane's content as its layout (at rest, or snapping while it moves): the widget laid out
/// at the pane's content size, centred; while the surface cross-fades, on both surfaces, the
/// new one over the old at the fade's progress.
pub(crate) fn rest_content(
    list: &mut DisplayList,
    p: &FramePane,
    wd: &Widget,
    answered: Option<Answer>,
    now: Ms,
    measure: &dyn Measure,
    cache: &mut LayoutCache,
) {
    let Rect { x, y, w, h } = p.rect;
    let size = p.layout_size();
    let dx = x + (w - size.w) / 2.0;
    let dy = y + (h - size.h) / 2.0;
    let content = p.opacity * p.content;
    let corners = p.content_corners();
    let tick = wd.next_change_in(now, size);
    let mut lay = |surface: Surface, o: f32| {
        let key = LayoutKey {
            widget: p.widget.clone(),
            rev: wd.rev,
            size: (size.w.to_bits(), size.h.to_bits()),
            corners: [corners.tl, corners.tr, corners.br, corners.bl].map(f32::to_bits),
            surface,
            answer: answered,
            tick,
        };
        let pane = Pane {
            size,
            corners,
            surface: Some(surface),
            step: None,
            answer: answered,
        };
        let l = cache.get(key, || layout::layout(wd, &pane, now, measure));
        list.push_layout(l, dx, dy, o);
    };
    match p.from.filter(|_| p.mix < 1.0) {
        Some(from) => {
            lay(from, content);
            lay(p.surface, content * p.mix);
        }
        None => lay(p.surface, content),
    }
}

// ---------------------------------------------------------------------------------------------
// A readable form, for snapshots and logs: positions in whole pixels where they are whole.

struct Px(Fx);

impl fmt::Display for Px {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let v = self.0;
        if v % 16 == 0 {
            write!(f, "{}", v / 16)
        } else {
            let sign = if v < 0 { "-" } else { "" };
            let a = v.unsigned_abs();
            write!(f, "{sign}{}+{}/16", a / 16, a % 16)
        }
    }
}

impl fmt::Display for PxRect {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{},{} {}x{}",
            Px(self.x),
            Px(self.y),
            Px(self.w),
            Px(self.h)
        )
    }
}

fn hex(c: Color) -> String {
    alloc::format!("#{:06X}", c.0)
}

fn op(a: u8) -> String {
    if a == 255 {
        String::new()
    } else {
        alloc::format!(" a{a}")
    }
}

impl fmt::Display for Cmd {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let rad = |r: &Radii| {
            if r.iter().all(|v| *v == 0) {
                String::new()
            } else if r.iter().all(|v| *v == r[0]) {
                alloc::format!(" r{}", Px(r[0]))
            } else {
                alloc::format!(" r{}/{}/{}/{}", Px(r[0]), Px(r[1]), Px(r[2]), Px(r[3]))
            }
        };
        match self {
            Cmd::Clip { rect, radii } => write!(f, "clip {rect}{}", rad(radii)),
            Cmd::Unclip => write!(f, "unclip"),
            Cmd::Fill {
                rect,
                radii,
                color,
                alpha,
            } => write!(f, "fill {rect}{} {}{}", rad(radii), hex(*color), op(*alpha)),
            Cmd::Stroke {
                rect,
                radius,
                width,
                color,
                alpha,
            } => write!(
                f,
                "stroke {rect} r{} w{} {}{}",
                Px(*radius),
                Px(*width),
                hex(*color),
                op(*alpha)
            ),
            Cmd::Arc {
                cx,
                cy,
                r,
                width,
                end,
                color,
                alpha,
            } => write!(
                f,
                "arc {},{} r{} w{} to{end} {}{}",
                Px(*cx),
                Px(*cy),
                Px(*r),
                Px(*width),
                hex(*color),
                op(*alpha)
            ),
            Cmd::Text(t) => write!(
                f,
                "text {},{} lh{} w{} {}@{} {}{} {:?}",
                Px(t.x),
                Px(t.y),
                Px(t.line_height),
                Px(t.w),
                Px(t.size),
                t.weight,
                hex(t.color),
                op(t.alpha),
                t.text
            ),
            Cmd::Glyph {
                glyph,
                rect,
                colors,
                alpha,
            } => {
                let roles = glyph.roles().len().max(1);
                let cs: Vec<String> = colors[..roles].iter().map(|c| hex(*c)).collect();
                write!(
                    f,
                    "glyph {} {rect} {}{}",
                    glyph.name(),
                    cs.join("/"),
                    op(*alpha)
                )
            }
            Cmd::Bits {
                x,
                y,
                module,
                n,
                color,
                alpha,
                ..
            } => write!(
                f,
                "bits {},{} {n}x{n} of {} {}{}",
                Px(*x),
                Px(*y),
                Px(*module),
                hex(*color),
                op(*alpha)
            ),
            Cmd::Quad { pts, color, alpha } => {
                write!(f, "quad")?;
                for (x, y) in pts {
                    write!(f, " {},{}", Px(*x), Px(*y))?;
                }
                write!(f, " {}{}", hex(*color), op(*alpha))
            }
        }
    }
}

impl fmt::Display for DisplayList {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut depth = 0usize;
        for c in &self.cmds {
            if matches!(c, Cmd::Unclip) {
                depth = depth.saturating_sub(1);
            }
            writeln!(f, "{:indent$}{c}", "", indent = depth * 2)?;
            if matches!(c, Cmd::Clip { .. }) {
                depth += 1;
            }
        }
        Ok(())
    }
}
