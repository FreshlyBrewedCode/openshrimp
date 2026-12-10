//! The rasterizer (feature `raster`): draws a [`DisplayList`] into **any rectangle of the screen**
//! ([`Area`]), RGB565, so the device needs no frame buffer. The C6 asks for column strips, right
//! to left, a few columns wide ([`Area::columns`]), and for 32-line bands as a fallback
//! ([`Area::bands`]); the host renders a frame strip by strip the same way.
//!
//! - **Integer only** in every drawing path (the C6 has no FPU): positions in 1/16 px (shapes)
//!   and 1/256 px (glyphs), scales in 16.16. **No heap**: the clip stack and the scaled blit's row
//!   buffer live on the stack (see [`STACK_BYTES`]).
//! - **Shapes:** fills and strokes of rounded rectangles (a radius per corner, so the 46-unit
//!   screen corner and pane corners), clip rectangles with rounded corners nested up to
//!   [`MAX_CLIPS`] deep, anti-aliased edges and corners (coverage from the signed distance of a
//!   pixel's centre, only on the edge pixels; the rest of a row is a solid run).
//! - **Text** from the baked sizes ([`baked`]): at a baked size the glyphs are blitted crisp at
//!   whole pixels (snap at rest); any other size is drawn **bilinear from the nearest larger
//!   baked size** at sub-pixel positions ([`Filter::Nearest`] is the cheaper fallback). A
//!   character a size lacks (the biggest sizes carry only digits and the like) is drawn scaled
//!   from the nearest size that has it. Glyphs sit on the pen the layout measured with.
//! - **Glyphs of `glyphs.json`** (kind icons, badges, the check): crisp at whole pixels at a
//!   baked size, else bilinear from the nearest larger one, one colour per role.
//! - **Opacity** per command; coverage is blended onto what is already there.
//!
//! The buffer holds pixels in **wire order** (big-endian RGB565, as the panel takes them), so the
//! firmware sends a strip as it is; [`rgb565`] and [`from_wire`] convert.

pub mod baked;
mod shape;

use crate::display::{Cmd, DisplayList, Fx, PxRect, TextCmd};
use crate::tokens::{Color, GlyphId};
use baked::{texel, BakedFont, Mask};
use core::cell::Cell;
use shape::{ceil16, floor16, RRect, Span};

/// How deep clips nest (the screen, a pane, and room to spare).
pub const MAX_CLIPS: usize = 6;
/// The widest source row the scaled blit handles (a glyph's bitmap; wider ones are cut).
const ROW: usize = 384;
/// Peak stack of [`draw`] by its buffers, for the firmware's task sizing: the clip stack and one
/// scaled-blit row, plus room for locals and frames.
pub const STACK_BYTES: usize = MAX_CLIPS * core::mem::size_of::<RRect>()
    + ROW
    + 2 * core::mem::size_of::<Canvas<'static, false>>()
    + LOCAL_SLOTS * core::mem::size_of::<shape::Slot>()
    + 2048;

/// A rectangle of the screen in device pixels: what one call draws.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Area {
    /// The whole screen.
    pub fn screen() -> Area {
        let s = PxRect::screen();
        Area {
            x: s.x >> 4,
            y: s.y >> 4,
            w: s.w >> 4,
            h: s.h >> 4,
        }
    }

    /// Column strips `width` wide, **right to left** (the panel's scan, spike #22); the last
    /// (leftmost) one may be narrower.
    pub fn columns(self, width: i32) -> impl Iterator<Item = Area> {
        let width = width.max(1);
        let n = (self.w + width - 1) / width;
        (0..n).map(move |i| {
            let x1 = self.x + self.w - i * width;
            let x0 = (x1 - width).max(self.x);
            Area {
                x: x0,
                y: self.y,
                w: x1 - x0,
                h: self.h,
            }
        })
    }

    /// Bands of rows `height` high, top to bottom; the last may be lower.
    pub fn bands(self, height: i32) -> impl Iterator<Item = Area> {
        let height = height.max(1);
        let n = (self.h + height - 1) / height;
        (0..n).map(move |i| {
            let y0 = self.y + i * height;
            Area {
                x: self.x,
                y: y0,
                w: self.w,
                h: (self.y + self.h).min(y0 + height) - y0,
            }
        })
    }

    pub fn pixels(&self) -> usize {
        (self.w.max(0) * self.h.max(0)) as usize
    }

    fn x1(&self) -> i32 {
        self.x + self.w
    }

    fn y1(&self) -> i32 {
        self.y + self.h
    }

    /// Whether a rectangle in 1/16 px, grown by `m` pixels, touches it.
    fn touches(&self, r: &PxRect, m: i32) -> bool {
        (r.x >> 4) - m < self.x1()
            && ((r.x + r.w + 15) >> 4) + m > self.x
            && (r.y >> 4) - m < self.y1()
            && ((r.y + r.h + 15) >> 4) + m > self.y
    }
}

/// How text at an in-between size and the glyphs of `glyphs.json` are scaled.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Filter {
    /// From the nearest larger baked size (spike #22's choice: the steadiest).
    #[default]
    Bilinear,
    /// Nearest neighbour from the same source: cheaper, for frames that would not fit.
    Nearest,
}

/// How [`draw`] draws.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Options {
    pub filter: Filter,
}

/// RGB565 in wire order (big-endian) from a colour, each channel rounded to the nearest level
/// (truncating would tint the warm white pink and the warm grey olive).
pub const fn rgb565(c: Color) -> u16 {
    let r = (c.r() as u32 * 31 + 127) / 255;
    let g = (c.g() as u32 * 63 + 127) / 255;
    let b = (c.b() as u32 * 31 + 127) / 255;
    (((r << 11) | (g << 5) | b) as u16).to_be()
}

/// The colour of a pixel in wire order (channels expanded to 8 bits).
pub const fn from_wire(p: u16) -> Color {
    let v = u16::from_be(p) as u32;
    let r = (v >> 11) & 31;
    let g = (v >> 5) & 63;
    let b = v & 31;
    Color(((r << 3 | r >> 2) << 16) | ((g << 2 | g >> 4) << 8) | (b << 3 | b >> 2))
}

/// Blends `src` (native RGB565) over a wire-order pixel by `a` (0..=256).
#[inline(always)]
fn blend(dst: u16, src: u32, a: u32) -> u16 {
    let d = u16::from_be(dst) as u32;
    // Spread to 0x07E0F81F so the three channels blend with one multiply (5-bit alpha).
    let d2 = (d | (d << 16)) & 0x07E0_F81F;
    let s2 = (src | (src << 16)) & 0x07E0_F81F;
    let a5 = a >> 3;
    let o = (d2 + ((s2.wrapping_sub(d2)).wrapping_mul(a5) >> 5)) & 0x07E0_F81F;
    ((o | (o >> 16)) as u16).to_be()
}

/// Blends `src` over every pixel of a run by `a`, working the blend out once per run of equal
/// pixels (a translucent fill over a pane's flat colour is one blend a row). Returns the blends
/// computed.
#[inline]
fn blend_run(run: &mut [u16], src: u32, a: u32) -> u32 {
    let mut computed = 0;
    let mut last: Option<(u16, u16)> = None;
    for p in run {
        let d = *p;
        *p = match last {
            Some((i, o)) if i == d => o,
            _ => {
                computed += 1;
                let o = blend(d, src, a);
                last = Some((d, o));
                o
            }
        };
    }
    computed
}

/// Fills a run with one pixel value: two pixels per 32-bit store, eight stores a step. The C6
/// does not unroll `[u16]::fill` and takes six times as long for it (31.6 against 4.9 ns a
/// pixel, measured on the board).
#[inline]
fn fill_px(run: &mut [u16], v: u16) {
    // SAFETY: every bit pattern is a valid `u16` and `u32`.
    let (head, mid, tail) = unsafe { run.align_to_mut::<u32>() };
    head.fill(v);
    tail.fill(v);
    // Both halves hold the same pixel, so the byte order of the word does not matter.
    let w = u32::from(v) * 0x1_0001;
    let (steps, rest) = mid.as_chunks_mut::<8>();
    for q in steps {
        *q = [w; 8];
    }
    rest.fill(w);
}

/// A mask byte (0..=255) as coverage 0..=256.
#[inline(always)]
fn cov8(m: u8) -> u32 {
    m as u32 + (m as u32 >> 7)
}

/// Draws `list` into `buf`: the pixels of `area` row by row (`area.w` per row, wire order).
/// The area is cleared to black first (outside the screen's rounded corners stays black).
/// The same pixels come out whatever the area: a strip of a frame is exactly that part of the
/// whole frame.
pub fn draw(list: &DisplayList, area: Area, buf: &mut [u16], opts: &Options) {
    let slots: [shape::Slot; LOCAL_SLOTS] = Default::default();
    draw_with::<false>(list, area, buf, opts, 0, &slots);
}

/// Corner insets one draw remembers on its own (on the stack).
const LOCAL_SLOTS: usize = 16;

/// What draws remember from one to the next, for a caller that draws many strips and frames
/// ([`draw_in`]): the corner insets of rounded rectangles off the screen's radius (a button's
/// pill, the outline inside it), each a square root on the C6, worked out once instead of in
/// every strip the corner crosses and every frame it stays put. An inset depends only on the
/// radius and the row, so what is remembered is never stale: **the same pixels** as [`draw`].
/// 256 slots, 3 KB.
#[derive(Clone)]
pub struct Memo {
    slots: [shape::Slot; 256],
}

impl Default for Memo {
    fn default() -> Memo {
        Memo {
            slots: core::array::from_fn(|_| Default::default()),
        }
    }
}

/// [`draw`] (or, with `moving`, [`draw_moving`]) remembering corner insets in `memo` across
/// calls: the same pixels, fewer square roots.
pub fn draw_in(
    list: &DisplayList,
    area: Area,
    buf: &mut [u16],
    opts: &Options,
    moving: bool,
    memo: &Memo,
) {
    let floor = if moving { FADE_FLOOR } else { 0 };
    draw_with::<false>(list, area, buf, opts, floor, &memo.slots);
}

/// Opacity below which [`draw_moving`] leaves a draw out (about 10 %): a fade that would
/// still show for one frame at under half of one frame's step (at 20 fps a fade over the
/// morph's `FADE` of a 480 ms move moves about 20 % a frame).
pub const FADE_FLOOR: u8 = 26;

/// [`draw`] for a frame in motion that is over its budget: draws fainter than
/// [`FADE_FLOOR`] are left out (a text fading out vanishes a frame early, one fading in
/// starts a frame late). **Not pixel-identical**: the cheaper step a firmware can take
/// before giving up the morph (`docs/agents/core.md`, the C6 estimate). Never at rest.
pub fn draw_moving(list: &DisplayList, area: Area, buf: &mut [u16], opts: &Options) {
    let slots: [shape::Slot; LOCAL_SLOTS] = Default::default();
    draw_with::<false>(list, area, buf, opts, FADE_FLOOR, &slots);
}

/// [`draw`], counting the work it does by kind ([`Work`]): the input of the C6 cost model
/// (`shrimp-render`'s `bench`). The same pixels as `draw`; the counting is compiled out of
/// `draw` itself (a const parameter), so the device pays nothing for it.
/// With `moving`, as [`draw_moving`]; with a `memo`, as [`draw_in`].
pub fn draw_counted(
    list: &DisplayList,
    area: Area,
    buf: &mut [u16],
    opts: &Options,
    moving: bool,
    memo: Option<&Memo>,
) -> Work {
    let floor = if moving { FADE_FLOOR } else { 0 };
    let local: [shape::Slot; LOCAL_SLOTS] = Default::default();
    let slots = memo.map_or(&local[..], |m| &m.slots[..]);
    draw_with::<true>(list, area, buf, opts, floor, slots)
}

fn draw_with<const COUNT: bool>(
    list: &DisplayList,
    area: Area,
    buf: &mut [u16],
    opts: &Options,
    floor: u8,
    slots: &[shape::Slot],
) -> Work {
    let n = area.pixels();
    assert!(buf.len() >= n, "draw: buffer smaller than the area");
    let buf = &mut buf[..n];
    buf.fill(0);
    let mut cv = Canvas::<COUNT> {
        area,
        px: buf,
        clips: [RRect::new(&PxRect::default(), [0; 4]); MAX_CLIPS],
        depth: 0,
        hidden: 0,
        opts: *opts,
        floor,
        cache: Default::default(),
        work: Cell::new(Work {
            cleared: n as u32,
            ..Work::default()
        }),
        insets: shape::Insets::new(slots),
        last: (0, u32::MAX, 0, 0),
    };
    for cmd in &list.cmds {
        cv.cmd(cmd);
    }
    let mut w = cv.work.get();
    w.sqrts += cv.insets.roots.get();
    w
}

/// The work of one [`draw_counted`] call, by kind: what the C6's cost per unit is known for
/// (opaque runs, blended pixels, square roots, mask texels), so a frame's cost on the board can
/// be estimated on the host without trusting the host's own timings.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Work {
    /// Pixels cleared to black (every pixel of the area).
    pub cleared: u32,
    /// Pixels of opaque runs (unrolled 32-bit stores).
    pub solid: u32,
    /// Single pixels stored at full coverage (a blit's opaque texel, an edge pixel).
    pub stores: u32,
    /// Pixels blended (coverage or opacity below full): runs of a translucent fill and every
    /// partly covered pixel of an edge, a blit or a stroke.
    pub blends: u32,
    /// Pixels blended like the pixel before (same pixel, colour and strength): the result
    /// reused, one compare instead of the blend.
    pub reused: u32,
    /// Coverage evaluations of a rounded rectangle's edge (a shape's or a clip's).
    pub edges: u32,
    /// Integer square roots (corner rows outside the screen's table, corner pixels).
    pub sqrts: u32,
    /// A rounded rectangle's span worked out on a row through its corners.
    pub curves: u32,
    /// Rows a fill, a stroke or an arc walks outside its solid block (each looks up the clips'
    /// span of its row; a blit's rows are in its texels).
    pub rows: u32,
    /// Mask texels read by the crisp blit (empty ones included).
    pub texels: u32,
    /// Columns of the scaled blit's vertical pass (one texel each, two when bilinear).
    pub columns: u32,
    /// Pixels walked by the scaled blit's horizontal pass (bilinear).
    pub scaled: u32,
    /// Pixels walked by the nearest-neighbour blit (one texel each, as the crisp blit).
    pub nearest: u32,
    /// Characters of a text run looked at (each finds its mask and position).
    pub chars: u32,
    /// Of `texels` and `nearest`: those that read an empty texel (nothing drawn).
    pub empty: u32,
    /// Commands that reach the area (clips not counted).
    pub cmds: u32,
}

impl Work {
    /// The sum of two counts.
    pub fn add(&mut self, o: &Work) {
        self.cleared += o.cleared;
        self.solid += o.solid;
        self.stores += o.stores;
        self.blends += o.blends;
        self.reused += o.reused;
        self.edges += o.edges;
        self.sqrts += o.sqrts;
        self.curves += o.curves;
        self.rows += o.rows;
        self.texels += o.texels;
        self.columns += o.columns;
        self.scaled += o.scaled;
        self.nearest += o.nearest;
        self.chars += o.chars;
        self.empty += o.empty;
        self.cmds += o.cmds;
    }
}

struct Canvas<'a, const COUNT: bool> {
    area: Area,
    px: &'a mut [u16],
    clips: [RRect; MAX_CLIPS],
    depth: usize,
    /// Clips that leave nothing of the area (or are deeper than `MAX_CLIPS`): while any is open,
    /// nothing is drawn.
    hidden: usize,
    opts: Options,
    /// Draws fainter than this are left out ([`draw_moving`]; 0 for [`draw`]).
    floor: u8,
    /// Per `skip_top`: rows `[a, b)` where the open clips are all straight, and their span
    /// there (the same for every such row). Cleared when a clip opens or closes.
    cache: [Cell<Option<(i32, i32, Span)>>; 2],
    /// What was done (only with `COUNT`).
    work: Cell<Work>,
    /// Corner insets of the rows before (and, with a [`Memo`], of the draws before).
    insets: shape::Insets<'a>,
    /// The last blend `put` computed: (pixel, colour, 5-bit strength) → result.
    last: (u16, u32, u32, u16),
}

impl<const COUNT: bool> Canvas<'_, COUNT> {
    /// Counts work (compiled out without `COUNT`).
    #[inline(always)]
    fn count(&self, f: impl FnOnce(&mut Work)) {
        if COUNT {
            let mut w = self.work.get();
            f(&mut w);
            self.work.set(w);
        }
    }

    /// `r.row(y)`, counted.
    #[inline(always)]
    fn rrow(&self, r: &RRect, y: i32) -> Span {
        if COUNT && r.curved(y) {
            self.count(|w| w.curves += 1);
        }
        r.row_in(y, self.area.x, self.area.x1(), &self.insets)
    }

    /// `r.cov(x, y)`, counted.
    #[inline(always)]
    fn rcov(&self, r: &RRect, x: i32, y: i32) -> u32 {
        self.count(|w| w.edges += 1);
        r.cov(x, y)
    }

    fn cmd(&mut self, cmd: &Cmd) {
        match cmd {
            Cmd::Clip { rect, radii } => {
                if self.hidden > 0 || self.depth == MAX_CLIPS || !self.area.touches(rect, 0) {
                    self.hidden += 1;
                } else {
                    self.clips[self.depth] = RRect::new(rect, *radii);
                    self.depth += 1;
                    self.cache = Default::default();
                }
            }
            Cmd::Unclip => {
                if self.hidden > 0 {
                    self.hidden -= 1;
                } else {
                    self.depth = self.depth.saturating_sub(1);
                    self.cache = Default::default();
                }
            }
            _ if self.hidden > 0 => {}
            Cmd::Fill { alpha, .. }
            | Cmd::Stroke { alpha, .. }
            | Cmd::Arc { alpha, .. }
            | Cmd::Glyph { alpha, .. }
            | Cmd::Bits { alpha, .. }
            | Cmd::Quad { alpha, .. }
                if *alpha < self.floor => {}
            Cmd::Text(t) if t.alpha < self.floor => {}
            Cmd::Fill {
                rect,
                radii,
                color,
                alpha,
            } => {
                if self.area.touches(rect, 1) {
                    self.count(|w| w.cmds += 1);
                    self.fill(&RRect::new(rect, *radii), *color, cov8(*alpha));
                }
            }
            Cmd::Stroke {
                rect,
                radius,
                width,
                color,
                alpha,
            } => {
                if self.area.touches(rect, 1) {
                    self.count(|w| w.cmds += 1);
                    let outer = RRect::new(rect, [*radius; 4]);
                    self.stroke(&outer, &outer.inset(*width), *color, cov8(*alpha));
                }
            }
            Cmd::Text(t) => self.text(t),
            Cmd::Arc {
                cx,
                cy,
                r,
                width,
                end,
                color,
                alpha,
            } => {
                if let Some(b) = cmd.bounds() {
                    if self.area.touches(&b, 1) {
                        self.arc(*cx, *cy, *r, *width, *end, *color, cov8(*alpha));
                    }
                }
            }
            Cmd::Glyph {
                glyph,
                rect,
                colors,
                alpha,
            } => {
                if self.area.touches(rect, 2) {
                    self.count(|w| w.cmds += 1);
                    self.glyph(*glyph, rect, colors, cov8(*alpha));
                }
            }
            Cmd::Bits {
                x,
                y,
                module,
                n,
                bits,
                color,
                alpha,
            } => {
                if let Some(b) = cmd.bounds() {
                    if self.area.touches(&b, 1) {
                        self.count(|w| w.cmds += 1);
                        self.bits(*x, *y, *module, *n, bits, *color, cov8(*alpha));
                    }
                }
            }
            Cmd::Quad { pts, color, alpha } => {
                if let Some(b) = cmd.bounds() {
                    if self.area.touches(&b, 1) {
                        self.count(|w| w.cmds += 1);
                        self.quad(pts, *color, cov8(*alpha));
                    }
                }
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Clips

    /// What the open clips leave of row `y`; the innermost is left out with `skip_top` (a fill
    /// of exactly the clip's shape, so its edge is not anti-aliased twice).
    /// Rows `[a, b)` where the open clips are all straight, and their span there.
    fn clip_straight(&self, skip_top: bool) -> (i32, i32, Span) {
        let cache = &self.cache[usize::from(skip_top)];
        if let Some(c) = cache.get() {
            return c;
        }
        let n = self.depth - usize::from(skip_top && self.depth > 0);
        let (mut a, mut b) = (i32::MIN / 2, i32::MAX / 2);
        for c in &self.clips[..n] {
            let (ca, cb) = c.straight_rows_in(self.area.x, self.area.x1());
            a = a.max(ca);
            b = b.min(cb);
        }
        let span = if a.max(self.area.y) < b.min(self.area.y1()) {
            self.clip_row_at(a.max(self.area.y), skip_top)
        } else {
            Span::EMPTY
        };
        cache.set(Some((a, b, span)));
        (a, b, span)
    }

    #[inline]
    fn clip_row(&self, y: i32, skip_top: bool) -> Span {
        let (a, b, span) = self.clip_straight(skip_top);
        if y >= a && y < b {
            span
        } else {
            self.clip_row_at(y, skip_top)
        }
    }

    fn clip_row_at(&self, y: i32, skip_top: bool) -> Span {
        let n = self.depth - usize::from(skip_top && self.depth > 0);
        let mut s = Span {
            o0: self.area.x,
            o1: self.area.x1(),
            s0: self.area.x,
            s1: self.area.x1(),
        };
        for c in &self.clips[..n] {
            s = s.and(self.rrow(c, y));
            if s.is_empty() {
                break;
            }
        }
        s
    }

    /// The clips' coverage of an edge pixel (outside the row's solid run).
    fn clip_cov(&self, x: i32, y: i32, skip_top: bool) -> u32 {
        let n = self.depth - usize::from(skip_top && self.depth > 0);
        let mut a = 256;
        for c in &self.clips[..n] {
            let s = self.rrow(c, y);
            if x < s.s0 || x >= s.s1 {
                a = (a * self.rcov(c, x, y)) >> 8;
                if a == 0 {
                    break;
                }
            }
        }
        a
    }

    #[inline(always)]
    fn put(&mut self, i: usize, src: u32, a: u32) {
        if a >= 256 {
            self.count(|w| w.stores += 1);
            self.px[i] = (src as u16).to_be();
        } else if a >= 8 {
            // The same pixel under the same colour at the same strength as last time (inside a
            // glyph at partial opacity, along a straight edge): the same result.
            let d = self.px[i];
            let key = (d, src, a >> 3);
            if (self.last.0, self.last.1, self.last.2) == key {
                self.count(|w| w.reused += 1);
                self.px[i] = self.last.3;
            } else {
                self.count(|w| w.blends += 1);
                let o = blend(d, src, a);
                self.last = (d, src, a >> 3, o);
                self.px[i] = o;
            }
        }
    }

    fn row_base(&self, y: i32) -> isize {
        ((y - self.area.y) * self.area.w - self.area.x) as isize
    }

    // -----------------------------------------------------------------------------------------
    // Shapes

    fn fill(&mut self, r: &RRect, color: Color, alpha: u32) {
        if alpha < 8 {
            return;
        }
        let src = u16::from_be(rgb565(color)) as u32;
        let skip = self.depth > 0 && self.clips[self.depth - 1] == *r;
        let (y0, y1) = r.rows();
        let (ys, ye) = (y0.max(self.area.y), y1.min(self.area.y1()));
        // Rows where the shape and the clips are all straight have one span: a block.
        let (sa, sb) = r.straight_rows_in(self.area.x, self.area.x1());
        let (ca, cb, clip) = self.clip_straight(skip);
        let (ba, bb) = (sa.max(ca).max(ys), sb.min(cb).min(ye));
        if ba < bb {
            for y in ys..ba {
                self.fill_row(r, y, self.rrow(r, y), src, alpha, skip);
            }
            // `clip` lies within the area, so the shape's span is cut to it too.
            let s = self.rrow(r, ba).and(clip);
            if !s.is_empty() {
                if s.o0 < s.s0 || s.s1 < s.o1 {
                    // Fractional sides: row by row.
                    for y in ba..bb {
                        self.fill_row(r, y, s, src, alpha, skip);
                    }
                } else {
                    let w = self.area.w as usize;
                    let n = (s.s1 - s.s0) as usize;
                    let mut at = (self.row_base(ba) + s.s0 as isize) as usize;
                    let v = (src as u16).to_be();
                    let px = n as u32 * (bb - ba) as u32;
                    let mut computed = 0;
                    for _ in ba..bb {
                        let run = &mut self.px[at..at + n];
                        if alpha >= 256 {
                            fill_px(run, v);
                        } else {
                            computed += blend_run(run, src, alpha);
                        }
                        at += w;
                    }
                    self.count(|w| {
                        if alpha >= 256 {
                            w.solid += px;
                        } else {
                            w.blends += computed;
                            w.reused += px - computed;
                        }
                    });
                }
            }
            for y in bb..ye {
                self.fill_row(r, y, self.rrow(r, y), src, alpha, skip);
            }
        } else {
            for y in ys..ye {
                self.fill_row(r, y, self.rrow(r, y), src, alpha, skip);
            }
        }
    }

    /// One row of a fill, `own` being the shape's span on it.
    #[inline]
    fn fill_row(&mut self, r: &RRect, y: i32, own: Span, src: u32, alpha: u32, skip: bool) {
        self.count(|w| w.rows += 1);
        let s = own.and(self.clip_row(y, skip));
        if s.is_empty() {
            return;
        }
        let base = self.row_base(y);
        if s.o0 < s.s0 || s.s1 < s.o1 {
            // Edge pixels: the clips' spans of this row once, not per pixel (each costs square
            // roots), and the shape's own coverage only outside its solid run.
            let n = self.depth - usize::from(skip && self.depth > 0);
            let mut spans = [Span::EMPTY; MAX_CLIPS];
            for (sp, c) in spans.iter_mut().zip(&self.clips[..n]) {
                *sp = self.rrow(c, y);
            }
            let cov = |cv: &Self, x: i32| {
                let mut a = if x >= own.s0 && x < own.s1 {
                    256
                } else {
                    cv.rcov(r, x, y)
                };
                for (sp, c) in spans.iter().zip(&cv.clips[..n]) {
                    if a == 0 {
                        break;
                    }
                    if x < sp.s0 || x >= sp.s1 {
                        a = (a * cv.rcov(c, x, y)) >> 8;
                    }
                }
                a
            };
            for x in (s.o0..s.s0).chain(s.s1..s.o1) {
                let a = cov(self, x);
                self.put((base + x as isize) as usize, src, (a * alpha) >> 8);
            }
        }
        let run = &mut self.px[(base + s.s0 as isize) as usize..(base + s.s1 as isize) as usize];
        let px = run.len() as u32;
        if alpha >= 256 {
            fill_px(run, (src as u16).to_be());
            self.count(|w| w.solid += px);
        } else {
            let computed = blend_run(run, src, alpha);
            self.count(|w| {
                w.blends += computed;
                w.reused += px - computed;
            });
        }
    }

    /// Part of a ring (`Cmd::Arc`): anti-aliased across the line, cut sharp along the radius at
    /// both ends (round ends are discs the caller adds).
    #[allow(clippy::too_many_arguments)]
    fn arc(&mut self, cx: Fx, cy: Fx, r: Fx, width: Fx, end: i32, color: Color, alpha: u32) {
        if alpha < 8 || end <= 0 {
            return;
        }
        let src = u16::from_be(rgb565(color)) as u32;
        let (ro, ri) = (r + width / 2, (r - width / 2).max(0));
        let y0 = floor16(cy - ro).max(self.area.y);
        let y1 = ceil16(cy + ro).min(self.area.y1());
        let x0 = floor16(cx - ro).max(self.area.x);
        let x1 = ceil16(cx + ro).min(self.area.x1());
        for y in y0..y1 {
            self.count(|w| w.rows += 1);
            let base = self.row_base(y);
            let dy = y * 16 + 8 - cy;
            for x in x0..x1 {
                self.count(|w| {
                    w.edges += 1;
                    w.sqrts += 1;
                });
                let dx = x * 16 + 8 - cx;
                let d = shape::isqrt((dx * dx + dy * dy) as u32) as i32;
                // 1/16 px of the pixel inside the line, on each side.
                let co = (ro - d + 8).clamp(0, 16);
                let ci = (d - ri + 8).clamp(0, 16);
                if co == 0 || ci == 0 {
                    continue;
                }
                if end < 4096 && crate::display::pseudo_angle(dx, dy) > end {
                    continue;
                }
                let a = (((co * ci) as u32) * self.clip_cov(x, y, false)) >> 8;
                self.put((base + x as isize) as usize, src, (a * alpha) >> 8);
            }
        }
    }

    /// `Cmd::Bits`: a pixel is set when its centre lies in a set module (crisp; with modules of
    /// whole pixels at a whole-pixel origin every module is exactly its pixels).
    #[allow(clippy::too_many_arguments)]
    fn bits(&mut self, x: Fx, y: Fx, module: Fx, n: u16, bits: &[u8], color: Color, alpha: u32) {
        if alpha < 8 || module <= 0 {
            return;
        }
        let src = u16::from_be(rgb565(color)) as u32;
        let side = module * n as Fx;
        let (y0, y1) = (
            floor16(y).max(self.area.y),
            ceil16(y + side).min(self.area.y1()),
        );
        let (x0, x1) = (
            floor16(x).max(self.area.x),
            ceil16(x + side).min(self.area.x1()),
        );
        let n = n as i32;
        for py in y0..y1 {
            let my = (py * 16 + 8 - y).div_euclid(module);
            if !(0..n).contains(&my) {
                continue;
            }
            self.count(|w| w.rows += 1);
            let clip = self.clip_row(py, false);
            let base = self.row_base(py);
            for px in x0.max(clip.o0)..x1.min(clip.o1) {
                let mx = (px * 16 + 8 - x).div_euclid(module);
                if !(0..n).contains(&mx) {
                    continue;
                }
                let i = (my * n + mx) as usize;
                if bits.get(i / 8).is_none_or(|b| b & (0x80 >> (i % 8)) == 0) {
                    continue;
                }
                let a = if px >= clip.s0 && px < clip.s1 {
                    256
                } else {
                    self.clip_cov(px, py, false)
                };
                self.put((base + px as isize) as usize, src, (a * alpha) >> 8);
            }
        }
    }

    /// `Cmd::Quad`: a convex quadrilateral, clockwise, its coverage from 4 × 4 samples a pixel.
    fn quad(&mut self, pts: &[(Fx, Fx); 4], color: Color, alpha: u32) {
        if alpha < 8 {
            return;
        }
        let src = u16::from_be(rgb565(color)) as u32;
        let (mut bx0, mut by0, mut bx1, mut by1) = (Fx::MAX, Fx::MAX, Fx::MIN, Fx::MIN);
        for (x, y) in pts {
            (bx0, by0, bx1, by1) = (bx0.min(*x), by0.min(*y), bx1.max(*x), by1.max(*y));
        }
        let (y0, y1) = (
            floor16(by0).max(self.area.y),
            ceil16(by1).min(self.area.y1()),
        );
        let (x0, x1) = (
            floor16(bx0).max(self.area.x),
            ceil16(bx1).min(self.area.x1()),
        );
        // Inside every edge: the cross product of the edge and the point, ≥ 0 clockwise (y down).
        let inside = |sx: i32, sy: i32| {
            (0..4).all(|i| {
                let (ax, ay) = pts[i];
                let (bx, by) = pts[(i + 1) % 4];
                (bx - ax) as i64 * (sy - ay) as i64 - (by - ay) as i64 * (sx - ax) as i64 >= 0
            })
        };
        for py in y0..y1 {
            self.count(|w| w.rows += 1);
            let clip = self.clip_row(py, false);
            let base = self.row_base(py);
            for px in x0.max(clip.o0)..x1.min(clip.o1) {
                self.count(|w| w.edges += 1);
                let mut hits = 0u32;
                for j in 0..4 {
                    for i in 0..4 {
                        hits += inside(px * 16 + 2 + 4 * i, py * 16 + 2 + 4 * j) as u32;
                    }
                }
                if hits == 0 {
                    continue;
                }
                let c = if px >= clip.s0 && px < clip.s1 {
                    256
                } else {
                    self.clip_cov(px, py, false)
                };
                let a = (hits * 16 * c) >> 8;
                self.put((base + px as isize) as usize, src, (a * alpha) >> 8);
            }
        }
    }

    fn stroke(&mut self, outer: &RRect, inner: &RRect, color: Color, alpha: u32) {
        if alpha < 8 {
            return;
        }
        let src = u16::from_be(rgb565(color)) as u32;
        let (y0, y1) = outer.rows();
        for y in y0.max(self.area.y)..y1.min(self.area.y1()) {
            self.count(|w| w.rows += 1);
            let clip = self.clip_row(y, false);
            let so = self.rrow(outer, y).and(clip);
            if so.is_empty() {
                continue;
            }
            let si = self.rrow(inner, y);
            let base = self.row_base(y);
            // Only the ring: the inner shape's solid run is skipped, not walked (a button's
            // stroke is mostly interior).
            let (h0, h1) = if si.s0 < si.s1 {
                (si.s0.clamp(so.o0, so.o1), si.s1.clamp(so.o0, so.o1))
            } else {
                (so.o1, so.o1)
            };
            for x in (so.o0..h0).chain(h1..so.o1) {
                let co = if x >= so.s0 && x < so.s1 {
                    256
                } else {
                    (self.rcov(outer, x, y) * self.clip_cov(x, y, false)) >> 8
                };
                let ci = if x < si.o0 || x >= si.o1 {
                    0
                } else {
                    self.rcov(inner, x, y)
                };
                let a = co.saturating_sub(ci);
                self.put((base + x as isize) as usize, src, (a * alpha) >> 8);
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Text

    fn text(&mut self, t: &TextCmd) {
        let px = t.size >> 4;
        let bounds = PxRect {
            x: t.x,
            y: t.y,
            w: t.w,
            h: t.line_height,
        };
        if t.alpha < 2 || !self.area.touches(&bounds, px / 3 + 2) {
            return;
        }
        let sizes = baked::sizes_of(t.weight);
        // At a baked size: crisp at whole pixels. Else from the nearest larger size.
        let exact = sizes.iter().position(|f| f.px as i32 * 16 == t.size);
        let source = exact.unwrap_or_else(|| {
            sizes
                .iter()
                .position(|f| f.px as i32 * 16 > t.size)
                .unwrap_or(sizes.len() - 1)
        });
        let src = u16::from_be(rgb565(t.color)) as u32;
        let op = cov8(t.alpha);
        let base256 = t.baseline256();
        let area = self.area;
        self.count(|w| w.cmds += 1);
        // Glyphs that only step right: the walk ends at the first one past the area.
        let ends = t.glyphs_advance();
        t.glyphs256_while(|c, x256| {
            self.count(|w| w.chars += 1);
            // Cheap reject before any lookup: the glyph's cell, generously.
            let gx = x256 >> 8;
            if gx > area.x1() + 2 {
                return !ends;
            }
            if gx + px * 2 < area.x - 2 {
                return true;
            }
            let Some((i, m)) = pick(sizes, source, c) else {
                return true;
            };
            let font = sizes[i];
            if Some(i) == exact {
                let x = (x256 + 128) >> 8;
                let y = (base256 + 128) >> 8;
                self.blit(font.bytes(m), m, x + m.x as i32, y + m.y as i32, src, op);
            } else {
                // 16.16 scale from the baked size to the drawn one.
                let k = ((t.size as i64) << 12) / font.px as i64;
                self.blit_scaled(font.bytes(m), m, x256, base256, k as i32, src, op);
            }
            true
        });
    }

    // -----------------------------------------------------------------------------------------
    // Glyphs of glyphs.json

    fn glyph(&mut self, glyph: GlyphId, rect: &PxRect, colors: &[Color; 3], op: u32) {
        let (vw, vh) = glyph.view_box();
        let (vw, vh) = (vw as i64, vh as i64);
        // Scale to fit the box (centred), in 1/16 px per unit, as a fraction num/den.
        let (num, den) = if rect.w as i64 * vh <= rect.h as i64 * vw {
            (rect.w as i64, vw)
        } else {
            (rect.h as i64, vh)
        };
        let long = vw.max(vh);
        // The view box's long side, 1/16 px.
        let need = (long * num / den) as i32;
        let ox = rect.x as i64 * 16 + (rect.w as i64 - vw * num / den) * 8;
        let oy = rect.y as i64 * 16 + (rect.h as i64 - vh * num / den) * 8;
        for (role, color) in colors.iter().enumerate().take(glyph.roles().len()) {
            let mut best = None;
            for icon in baked::icons_of(glyph, role as u8) {
                best = Some(icon);
                if icon.px as i32 * 16 >= need {
                    break;
                }
            }
            let Some(icon) = best else { continue };
            let src = u16::from_be(rgb565(*color)) as u32;
            if icon.px as i32 * 16 == need {
                // At a baked size (the icons and badges at rest): crisp at whole pixels, as text.
                let m = &icon.mask;
                let x = ((ox as i32 + 128) >> 8) + m.x as i32;
                let y = ((oy as i32 + 128) >> 8) + m.y as i32;
                self.blit(icon.bytes(), m, x, y, src, op);
                continue;
            }
            let k = ((need as i64) << 12) / icon.px as i64;
            self.blit_scaled(
                icon.bytes(),
                &icon.mask,
                ox as i32,
                oy as i32,
                k as i32,
                src,
                op,
            );
        }
    }

    // -----------------------------------------------------------------------------------------
    // Blits

    /// A mask at whole pixels, top-left at (x, y).
    #[allow(clippy::too_many_arguments)]
    fn blit(&mut self, data: &[u8], mask: &Mask, x: i32, y: i32, src: u32, op: u32) {
        let (w, h, stride) = (mask.w as i32, mask.h as i32, mask.stride());
        let xs = x.max(self.area.x);
        let xe = (x + w).min(self.area.x1());
        let ys = y.max(self.area.y);
        let ye = (y + h).min(self.area.y1());
        if xs >= xe || ys >= ye {
            return;
        }
        for yy in ys..ye {
            let clip = self.clip_row(yy, false);
            let (cs, ce) = (xs.max(clip.o0), xe.min(clip.o1));
            if cs >= ce {
                continue;
            }
            self.count(|w| w.texels += (ce - cs) as u32);
            let r = (yy - y) as usize;
            let row = &data[r * stride..(r + 1) * stride];
            let base = self.row_base(yy);
            for xx in cs..ce {
                let m = texel(row, (xx - x) as usize);
                if m == 0 {
                    self.count(|w| w.empty += 1);
                    continue;
                }
                let mut a = (cov8(m) * op) >> 8;
                if xx < clip.s0 || xx >= clip.s1 {
                    a = (a * self.clip_cov(xx, yy, false)) >> 8;
                }
                self.put((base + xx as isize) as usize, src, a);
            }
        }
    }

    /// A mask scaled by `k` (16.16) with its origin at (`ox`, `oy`) in 1/256 px; the mask's own
    /// offset (`m.x`, `m.y`, baked pixels) is scaled with it.
    #[allow(clippy::too_many_arguments)]
    fn blit_scaled(&mut self, data: &[u8], m: &Mask, ox: i32, oy: i32, k: i32, src: u32, op: u32) {
        if m.w == 0 || k <= 0 {
            return;
        }
        let (w, h, stride) = (m.w as i32, m.h as i32, m.stride());
        let k64 = k as i64;
        // Top-left of the bitmap and its size, 1/256 px.
        let gx = ox + ((m.x as i64 * k64) >> 8) as i32;
        let gy = oy + ((m.y as i64 * k64) >> 8) as i32;
        let gw = ((w as i64 * k64) >> 8) as i32;
        let gh = ((h as i64 * k64) >> 8) as i32;
        let xs = ((gx >> 8) - 1).max(self.area.x);
        let xe = (((gx + gw) >> 8) + 2).min(self.area.x1());
        let ys = ((gy >> 8) - 1).max(self.area.y);
        let ye = (((gy + gh) >> 8) + 2).min(self.area.y1());
        if xs >= xe || ys >= ye {
            return;
        }
        // Source pixels per destination pixel, 16.16.
        let ik = ((1i64 << 32) / k64) as i32;
        let bil = self.opts.filter == Filter::Bilinear;
        // Bilinear samples between pixel centres.
        let half = if bil { 32768 } else { 0 };
        let u_at = |x: i32| ((((x * 256 + 128 - gx) as i64) * ik as i64) >> 8) as i32 - half;
        let v_at = |y: i32| ((((y * 256 + 128 - gy) as i64) * ik as i64) >> 8) as i32 - half;
        // Source columns this area needs: [c0, c0 + n).
        let c0 = u_at(xs) >> 16;
        let c_last = (u_at(xe - 1) >> 16) + 1;
        let n = ((c_last - c0 + 1) as usize).min(ROW);
        let mut tmp = [0u8; ROW];
        for y in ys..ye {
            let v = v_at(y);
            let r = v >> 16;
            let fy = if bil { ((v >> 8) & 255) as u32 } else { 0 };
            let row = |r: i32| {
                (r >= 0 && r < h).then(|| &data[r as usize * stride..(r as usize + 1) * stride])
            };
            let (ra, rb) = if bil {
                (row(r), if fy > 0 { row(r + 1) } else { None })
            } else {
                (row(r), None)
            };
            if ra.is_none() && rb.is_none() {
                continue;
            }
            if !bil {
                // Nearest neighbour reads one texel per pixel: no vertical pass.
                if let Some(ra) = ra {
                    self.nearest_row(ra, y, (xs, xe), (c0, n, w), (u_at(xs), ik), src, op);
                }
                continue;
            }
            // One vertical pass into `tmp` over the columns needed.
            self.count(|w| w.columns += n as u32);
            let mut any = 0u8;
            for (j, t) in tmp[..n].iter_mut().enumerate() {
                let c = c0 + j as i32;
                let v = if c < 0 || c >= w {
                    0
                } else {
                    let a = ra.map_or(0, |s| texel(s, c as usize) as u32);
                    let b = rb.map_or(0, |s| texel(s, c as usize) as u32);
                    ((a * (256 - fy) + b * fy) >> 8) as u8
                };
                *t = v;
                any |= v;
            }
            if any == 0 {
                continue;
            }
            let clip = self.clip_row(y, false);
            let (cs, ce) = (xs.max(clip.o0), xe.min(clip.o1));
            if cs >= ce {
                continue;
            }
            let base = self.row_base(y);
            self.count(|w| w.scaled += (ce - cs) as u32);
            let mut u = u_at(cs);
            for x in cs..ce {
                let j = ((u >> 16) - c0) as usize;
                let t0 = tmp.get(j).copied().unwrap_or(0) as u32;
                let t1 = tmp.get(j + 1).copied().unwrap_or(0) as u32;
                if t0 | t1 == 0 {
                    u += ik;
                    continue;
                }
                let f = ((u >> 8) & 255) as u32;
                let cov = (t0 * (256 - f) + t1 * f) >> 8;
                u += ik;
                if cov == 0 {
                    continue;
                }
                let mut a = (cov8(cov as u8) * op) >> 8;
                if x < clip.s0 || x >= clip.s1 {
                    a = (a * self.clip_cov(x, y, false)) >> 8;
                }
                self.put((base + x as isize) as usize, src, a);
            }
        }
    }
}

impl<const COUNT: bool> Canvas<'_, COUNT> {
    /// One row of a nearest-neighbour blit: each pixel of `[xs, xe)` (within the clips) takes
    /// the texel of source row `ra` at its column (`u` at `xs`, 16.16, advancing `ik` a pixel);
    /// columns outside `[c0, c0 + n)` or the mask's `w` are empty, as the bilinear path's
    /// vertical pass leaves them.
    #[allow(clippy::too_many_arguments)]
    #[inline]
    fn nearest_row(
        &mut self,
        ra: &[u8],
        y: i32,
        (xs, xe): (i32, i32),
        (c0, n, w): (i32, usize, i32),
        (u_xs, ik): (i32, i32),
        src: u32,
        op: u32,
    ) {
        let clip = self.clip_row(y, false);
        let (cs, ce) = (xs.max(clip.o0), xe.min(clip.o1));
        if cs >= ce {
            return;
        }
        let base = self.row_base(y);
        self.count(|wk| wk.nearest += (ce - cs) as u32);
        let mut u = u_xs + (cs - xs) * ik;
        for x in cs..ce {
            let c = u >> 16;
            u += ik;
            let j = c - c0;
            if j < 0 || j as usize >= n || c < 0 || c >= w {
                continue;
            }
            let cov = texel(ra, c as usize) as u32;
            if cov == 0 {
                self.count(|wk| wk.empty += 1);
                continue;
            }
            let mut a = (cov8(cov as u8) * op) >> 8;
            if x < clip.s0 || x >= clip.s1 {
                a = (a * self.clip_cov(x, y, false)) >> 8;
            }
            self.put((base + x as isize) as usize, src, a);
        }
    }
}

/// The size to draw `c` from: the preferred one if it has the character, else the nearest
/// larger one that has it, else the nearest smaller one.
fn pick(
    sizes: &'static [&'static BakedFont],
    preferred: usize,
    c: char,
) -> Option<(usize, &'static Mask)> {
    if let Some(m) = sizes[preferred].mask(c) {
        return Some((preferred, m));
    }
    for (i, f) in sizes.iter().enumerate().skip(preferred + 1) {
        if let Some(m) = f.mask(c) {
            return Some((i, m));
        }
    }
    for i in (0..preferred).rev() {
        if let Some(m) = sizes[i].mask(c) {
            return Some((i, m));
        }
    }
    None
}

#[cfg(test)]
mod tests;
