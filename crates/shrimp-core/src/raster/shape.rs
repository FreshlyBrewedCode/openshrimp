//! Rounded rectangles in 1/16 px: which pixels of a row they cover fully, which partly, and the
//! partial coverage of one pixel (anti-aliased edges and corners). Integer only.

use crate::display::{Fx, PxRect, Radii};
use core::cell::Cell;

/// Floor of the square root.
#[inline]
pub(crate) const fn isqrt(n: u32) -> u32 {
    // Digit by digit: no division, 16 steps.
    let mut op = n;
    let mut res = 0u32;
    let mut one = 1u32 << 30;
    while one > op {
        one >>= 2;
    }
    while one != 0 {
        if op >= res + one {
            op -= res + one;
            res = (res >> 1) + one;
        } else {
            res >>= 1;
        }
        one >>= 2;
    }
    res
}

#[inline]
pub(crate) fn floor16(v: Fx) -> i32 {
    v >> 4
}

#[inline]
pub(crate) fn ceil16(v: Fx) -> i32 {
    (v + 15) >> 4
}

/// The pixels of one row a shape touches: `[o0, o1)` partly or fully, `[s0, s1)` fully
/// (`o0 <= s0 <= s1 <= o1`). Empty when `o0 >= o1`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Span {
    pub o0: i32,
    pub o1: i32,
    pub s0: i32,
    pub s1: i32,
}

impl Span {
    pub const EMPTY: Span = Span {
        o0: 0,
        o1: 0,
        s0: 0,
        s1: 0,
    };

    pub fn is_empty(&self) -> bool {
        self.o0 >= self.o1
    }

    /// Both spans: covered where both cover, fully where both do.
    pub fn and(self, o: Span) -> Span {
        let o0 = self.o0.max(o.o0);
        let o1 = self.o1.min(o.o1);
        if o0 >= o1 {
            return Span::EMPTY;
        }
        let s0 = self.s0.max(o.s0).clamp(o0, o1);
        let s1 = self.s1.min(o.s1).clamp(s0, o1);
        Span { o0, o1, s0, s1 }
    }
}

const fn inset_computed(r: Fx, dy: Fx) -> Fx {
    r - isqrt((r * r - dy * dy) as u32) as Fx
}

/// The screen's corner radius, 1/16 px.
const SCREEN_R: Fx = (crate::tokens::profile::CANVAS_CORNER_RADIUS
    * crate::tokens::profile::CANVAS_PIXEL_SCALE
    * 16.0) as Fx;

/// [`RRect::inset_at`] for the screen's radius, every `dy` in `0..SCREEN_R` (3 KB of flash).
static SCREEN_INSET: [u16; SCREEN_R as usize] = {
    let mut t = [0u16; SCREEN_R as usize];
    let mut dy = 1;
    while dy < SCREEN_R {
        t[dy as usize] = inset_computed(SCREEN_R, dy) as u16;
        dy += 1;
    }
    t
};

/// One remembered corner inset: (radius, dy, inset).
pub(crate) type Slot = Cell<(Fx, Fx, Fx)>;

/// Corner insets computed lately (radius, dy → inset), so a row's lower edge is not worked out
/// again as the next row's upper edge, nor a row again in the next strip or frame when the
/// slots outlive the draw (`raster::Memo`): each is a square root on the C6. An inset depends
/// on nothing else, so a remembered one is always right. Sets of [`WAYS`] by the pixel row of
/// `dy` (a stroke's outer and inner edge and a fill beside it share a row's set); a miss
/// replaces the ways in turn. `roots` counts the square roots taken (for the work count).
pub(crate) struct Insets<'a> {
    slots: &'a [Slot],
    /// The way the next miss replaces.
    next: Cell<usize>,
    pub roots: Cell<u32>,
}

/// Slots per set of [`Insets`].
pub(crate) const WAYS: usize = 4;

impl<'a> Insets<'a> {
    /// Over `slots`: a power of two, at least [`WAYS`].
    pub fn new(slots: &'a [Slot]) -> Insets<'a> {
        debug_assert!(slots.len().is_power_of_two() && slots.len() >= WAYS);
        Insets {
            slots,
            next: Cell::new(0),
            roots: Cell::new(0),
        }
    }

    fn get(&self, r: Fx, dy: Fx) -> Fx {
        let sets = self.slots.len() / WAYS;
        let at = ((dy >> 4) as usize & (sets - 1)) * WAYS;
        let set = &self.slots[at..at + WAYS];
        for slot in set {
            let (sr, sdy, v) = slot.get();
            if sr == r && sdy == dy {
                return v;
            }
        }
        let v = inset_computed(r, dy);
        self.roots.set(self.roots.get() + 1);
        let way = self.next.get();
        self.next.set((way + 1) % WAYS);
        set[way].set((r, dy, v));
        v
    }
}

/// A rectangle with a radius per corner (top left, top right, bottom right, bottom left),
/// 1/16 px, radii clamped to half the shorter side.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct RRect {
    pub x0: Fx,
    pub y0: Fx,
    pub x1: Fx,
    pub y1: Fx,
    pub r: Radii,
}

impl RRect {
    pub fn new(rect: &PxRect, radii: Radii) -> RRect {
        let half = (rect.w.min(rect.h) / 2).max(0);
        RRect {
            x0: rect.x,
            y0: rect.y,
            x1: rect.x + rect.w.max(0),
            y1: rect.y + rect.h.max(0),
            r: radii.map(|r| r.clamp(0, half)),
        }
    }

    /// Shrunk by `d` on every side, radii by `d` too (a stroke's inner edge).
    pub fn inset(&self, d: Fx) -> RRect {
        let x0 = self.x0 + d;
        let y0 = self.y0 + d;
        let x1 = (self.x1 - d).max(x0);
        let y1 = (self.y1 - d).max(y0);
        let half = ((x1 - x0).min(y1 - y0) / 2).max(0);
        RRect {
            x0,
            y0,
            x1,
            y1,
            r: self.r.map(|r| (r - d).clamp(0, half)),
        }
    }

    /// Pixel rows it touches: `[y0, y1)`.
    pub fn rows(&self) -> (i32, i32) {
        (floor16(self.y0), ceil16(self.y1))
    }

    /// Pixel rows `[a, b)` where the shape's span **within columns `[x0, x1)`** is the same for
    /// every row: between the corners that reach into those columns. A strip in the middle of
    /// the screen never meets the screen's corners, so all its rows are straight.
    pub fn straight_rows_in(&self, x0: i32, x1: i32) -> (i32, i32) {
        let [tl, tr, br, bl] = self.r;
        let left = |r: Fx| if x0 * 16 < self.x0 + r { r } else { 0 };
        let right = |r: Fx| if x1 * 16 > self.x1 - r { r } else { 0 };
        (
            ceil16(self.y0 + left(tl).max(right(tr))),
            floor16(self.y1 - left(bl).max(right(br))),
        )
    }

    /// How far a corner of radius `r` pushes the edge in at `dy` (1/16 px) from its centre line.
    /// The screen's radius (every pane in a screen corner has it) comes from a table: the
    /// square root costs about 16 µs per corner row on the C6, which has no FPU.
    #[inline]
    fn inset_at(r: Fx, dy: Fx, memo: &Insets) -> Fx {
        if r <= 0 || dy <= 0 {
            return 0;
        }
        if dy >= r {
            return r;
        }
        if r == SCREEN_R {
            return SCREEN_INSET[dy as usize] as Fx;
        }
        memo.get(r, dy)
    }

    /// The inset of one side (left: corners tl, bl) over the row `[ya, yb)`: (largest, smallest).
    #[inline]
    fn side(&self, top: Fx, bottom: Fx, ya: Fx, yb: Fx, memo: &Insets) -> (Fx, Fx) {
        let mut far = 0;
        let mut near = 0;
        let ct = self.y0 + top;
        if ya < ct {
            far = far.max(Self::inset_at(top, ct - ya, memo));
            near = near.max(Self::inset_at(top, ct - yb, memo));
        }
        let cb = self.y1 - bottom;
        if yb > cb {
            far = far.max(Self::inset_at(bottom, yb - cb, memo));
            near = near.max(Self::inset_at(bottom, ya - cb, memo));
        }
        (far, near)
    }

    /// The pixels of row `y` it covers.
    #[cfg(test)]
    pub fn row(&self, y: i32) -> Span {
        let slots: [Slot; 16] = Default::default();
        self.row_in(y, i32::MIN / 32, i32::MAX / 32, &Insets::new(&slots))
    }

    /// [`RRect::row`] as seen through columns `[x0, x1)`: a side whose corners do not reach
    /// those columns is taken as straight (its insets would only move the span's ends outside
    /// them). The same pixels within the columns, and no square roots for corners a strip
    /// does not meet.
    pub fn row_in(&self, y: i32, x0: i32, x1: i32, memo: &Insets) -> Span {
        let ya = (y * 16).max(self.y0);
        let yb = (y * 16 + 16).min(self.y1);
        if ya >= yb || self.x0 >= self.x1 {
            return Span::EMPTY;
        }
        let [tl, tr, br, bl] = self.r;
        // Between the corners (most rows of a tall shape): straight sides, no square roots.
        if ya >= self.y0 + tl.max(tr) && yb <= self.y1 - br.max(bl) {
            let o0 = floor16(self.x0);
            let o1 = ceil16(self.x1);
            if ya == y * 16 && yb == y * 16 + 16 {
                let s0 = ceil16(self.x0).min(o1);
                return Span {
                    o0,
                    o1,
                    s0,
                    s1: floor16(self.x1).clamp(s0, o1),
                };
            }
            return Span {
                o0,
                o1,
                s0: o0,
                s1: o0,
            };
        }
        let (left, right) = self.reach(x0, x1);
        let (lf, ln) = if left {
            self.side(tl, bl, ya, yb, memo)
        } else {
            (0, 0)
        };
        // Both sides alike (a pill, a button, a pane's top or bottom): the same insets.
        let (rf, rn) = if !right {
            (0, 0)
        } else if left && (tr, br) == (tl, bl) {
            (lf, ln)
        } else {
            self.side(tr, br, ya, yb, memo)
        };
        let o0 = floor16(self.x0 + ln);
        let o1 = ceil16(self.x1 - rn);
        if o0 >= o1 {
            return Span::EMPTY;
        }
        let full = ya == y * 16 && yb == y * 16 + 16;
        let (s0, s1) = if full {
            let s0 = ceil16(self.x0 + lf).clamp(o0, o1);
            (s0, floor16(self.x1 - rf).clamp(s0, o1))
        } else {
            (o0, o0)
        };
        Span { o0, o1, s0, s1 }
    }

    /// Whether the left and the right corners reach into columns `[x0, x1)`.
    #[inline]
    fn reach(&self, x0: i32, x1: i32) -> (bool, bool) {
        let [tl, tr, br, bl] = self.r;
        (
            x0 * 16 < self.x0 + tl.max(bl),
            x1 * 16 > self.x1 - tr.max(br),
        )
    }

    /// Whether [`RRect::row_in`] meets a corner on row `y` (for counting work).
    pub fn curved(&self, y: i32) -> bool {
        let ya = (y * 16).max(self.y0);
        let yb = (y * 16 + 16).min(self.y1);
        let [tl, tr, br, bl] = self.r;
        ya < yb && self.x0 < self.x1 && !(ya >= self.y0 + tl.max(tr) && yb <= self.y1 - br.max(bl))
    }

    /// Coverage of pixel (x, y), 0..=256: by the signed distance of its centre to the edge.
    pub fn cov(&self, x: i32, y: i32) -> u32 {
        let cx = x * 16 + 8;
        let cy = y * 16 + 8;
        let left = cx * 2 < self.x0 + self.x1;
        let top = cy * 2 < self.y0 + self.y1;
        let r = match (top, left) {
            (true, true) => self.r[0],
            (true, false) => self.r[1],
            (false, false) => self.r[2],
            (false, true) => self.r[3],
        };
        let qx = if left {
            self.x0 + r - cx
        } else {
            cx - (self.x1 - r)
        };
        let qy = if top {
            self.y0 + r - cy
        } else {
            cy - (self.y1 - r)
        };
        let d = if qx > 0 && qy > 0 {
            // Only a centre within half a pixel of the arc needs the distance: inside it the
            // pixel is covered, outside it empty (what the clamp below gives).
            let q = qx * qx + qy * qy;
            let (a, b) = ((r - 8).max(0), r + 8);
            if q <= a * a {
                return 256;
            }
            if q >= b * b {
                return 0;
            }
            // The root lies in [a, b): four halvings of that window, not a square root.
            let mut t = a;
            let mut step = 8;
            while step > 0 {
                if (t + step) * (t + step) <= q {
                    t += step;
                }
                step >>= 1;
            }
            t - r
        } else {
            qx.max(qy) - r
        };
        ((8 - d) * 16).clamp(0, 256) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_screen_radius_table_is_the_square_root() {
        assert_eq!(SCREEN_R, 46 * 2 * 16);
        for dy in 1..SCREEN_R {
            assert_eq!(
                RRect::inset_at(
                    SCREEN_R,
                    dy,
                    &Insets::new(&[(); WAYS].map(|_| Slot::default()))
                ),
                inset_computed(SCREEN_R, dy),
                "{dy}"
            );
        }
        let slots: [Slot; WAYS] = Default::default();
        let m = Insets::new(&slots);
        assert_eq!(RRect::inset_at(SCREEN_R, 0, &m), 0);
        assert_eq!(RRect::inset_at(SCREEN_R, SCREEN_R, &m), SCREEN_R);
    }

    /// A small deterministic generator for the exhaustive-ish checks below.
    fn rng(seed: &mut u32) -> i32 {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 17;
        *seed ^= *seed << 5;
        (*seed >> 1) as i32
    }

    /// Rounded rectangles of every kind the display list has: pills, pane corners, mixed
    /// radii, fractional edges.
    fn shapes() -> alloc::vec::Vec<RRect> {
        let mut seed = 0x9e37_79b9;
        let mut v = alloc::vec::Vec::new();
        for i in 0..400 {
            let w = 16 + rng(&mut seed) % 4000;
            let h = 16 + rng(&mut seed) % 2400;
            let r = |s: &mut u32| match rng(s) % 4 {
                0 => 0,
                1 => SCREEN_R,
                _ => rng(s) % 1600,
            };
            let radii = if i % 3 == 0 {
                [h / 2; 4]
            } else {
                [r(&mut seed), r(&mut seed), r(&mut seed), r(&mut seed)]
            };
            v.push(RRect::new(
                &PxRect {
                    x: rng(&mut seed) % 4000 - 200,
                    y: rng(&mut seed) % 4000 - 200,
                    w,
                    h,
                },
                radii,
            ));
        }
        v
    }

    /// The coverage before the window: the square root of the whole distance.
    fn cov_by_root(r: &RRect, x: i32, y: i32) -> u32 {
        let (cx, cy) = (x * 16 + 8, y * 16 + 8);
        let left = cx * 2 < r.x0 + r.x1;
        let top = cy * 2 < r.y0 + r.y1;
        let rad = match (top, left) {
            (true, true) => r.r[0],
            (true, false) => r.r[1],
            (false, false) => r.r[2],
            (false, true) => r.r[3],
        };
        let qx = if left {
            r.x0 + rad - cx
        } else {
            cx - (r.x1 - rad)
        };
        let qy = if top {
            r.y0 + rad - cy
        } else {
            cy - (r.y1 - rad)
        };
        let d = if qx > 0 && qy > 0 {
            isqrt((qx * qx + qy * qy) as u32) as i32 - rad
        } else {
            qx.max(qy) - rad
        };
        ((8 - d) * 16).clamp(0, 256) as u32
    }

    #[test]
    fn coverage_from_the_window_is_the_square_roots() {
        for r in shapes() {
            let (x0, y0) = (r.x0 >> 4, r.y0 >> 4);
            for y in y0 - 1..(r.y1 >> 4) + 2 {
                for x in (x0 - 1..(r.x1 >> 4) + 2).step_by(3) {
                    assert_eq!(r.cov(x, y), cov_by_root(&r, x, y), "{r:?} {x},{y}");
                }
            }
        }
    }

    #[test]
    fn a_row_through_a_strip_is_the_row_within_it() {
        // One memo for everything, as a strip's draw keeps it across shapes and rows.
        let slots: [Slot; 16] = Default::default();
        let memo = Insets::new(&slots);
        for r in shapes() {
            for x0 in (-16..260).step_by(29) {
                for w in [1, 13, 48] {
                    let (a, b) = (x0, x0 + w);
                    let clip = |s: Span| {
                        s.and(Span {
                            o0: a,
                            o1: b,
                            s0: a,
                            s1: b,
                        })
                    };
                    for y in (r.y0 >> 4) - 1..(r.y1 >> 4) + 2 {
                        assert_eq!(
                            clip(r.row_in(y, a, b, &memo)),
                            clip(r.row(y)),
                            "{r:?} row {y} in [{a}, {b})"
                        );
                    }
                }
            }
        }
    }

    fn rr(x: i32, y: i32, w: i32, h: i32, r: i32) -> RRect {
        RRect::new(
            &PxRect {
                x: x * 16,
                y: y * 16,
                w: w * 16,
                h: h * 16,
            },
            [r * 16; 4],
        )
    }

    #[test]
    fn square_roots() {
        for n in [
            0u32,
            1,
            2,
            3,
            4,
            15,
            16,
            17,
            99,
            100,
            1 << 20,
            2_000_000,
            u32::MAX,
        ] {
            let r = isqrt(n) as u64;
            assert!(r * r <= n as u64 && (r + 1) * (r + 1) > n as u64, "{n}");
        }
    }

    #[test]
    fn a_plain_rectangle_is_solid_on_whole_pixels() {
        let r = rr(2, 3, 10, 4, 0);
        assert_eq!(r.row(2), Span::EMPTY);
        assert_eq!(
            r.row(3),
            Span {
                o0: 2,
                o1: 12,
                s0: 2,
                s1: 12
            }
        );
        assert_eq!(r.row(7), Span::EMPTY);
        assert_eq!(r.cov(2, 3), 256);
        assert_eq!(r.cov(1, 3), 0);
    }

    #[test]
    fn a_fractional_edge_covers_part_of_a_pixel() {
        // Left edge at 2 + 4/16 px: pixel 2 is three quarters covered.
        let r = RRect::new(
            &PxRect {
                x: 36,
                y: 0,
                w: 160,
                h: 160,
            },
            [0; 4],
        );
        let s = r.row(4);
        assert_eq!((s.o0, s.s0), (2, 3));
        assert_eq!(r.cov(2, 4), 192);
        // A row cut in half vertically has no solid pixels.
        let r = RRect::new(
            &PxRect {
                x: 0,
                y: 8,
                w: 160,
                h: 160,
            },
            [0; 4],
        );
        let s = r.row(0);
        assert_eq!((s.o0, s.o1, s.s0, s.s1), (0, 10, 0, 0));
        assert_eq!(r.cov(5, 0), 128);
    }

    #[test]
    fn corners_are_round_and_symmetric() {
        let r = rr(0, 0, 100, 100, 46);
        // The very corner pixel is outside, the centre of the arc's diagonal half covered.
        assert_eq!(r.cov(0, 0), 0);
        assert_eq!(r.cov(99, 99), 0);
        assert_eq!(r.cov(50, 0), 256);
        // Symmetric in all four corners.
        for (x, y) in [(10, 10), (13, 14), (5, 30), (30, 5)] {
            let c = r.cov(x, y);
            assert_eq!(c, r.cov(99 - x, y), "{x},{y}");
            assert_eq!(c, r.cov(x, 99 - y), "{x},{y}");
            assert_eq!(c, r.cov(99 - x, 99 - y), "{x},{y}");
        }
        // Along the diagonal: inside, edge, outside.
        let edge = 46.0 - 46.0 / core::f32::consts::SQRT_2; // where the arc crosses x = y
        let e = edge as i32;
        assert_eq!(r.cov(e + 2, e + 2), 256);
        assert!(r.cov(e, e) > 0 && r.cov(e, e) < 256);
        assert_eq!(r.cov(e - 2, e - 2), 0);
        // Spans agree with the coverage: solid pixels are 256, pixels outside are 0.
        for y in 0..100 {
            let s = r.row(y);
            for x in -2..102 {
                let c = r.cov(x, y);
                if x >= s.s0 && x < s.s1 {
                    assert_eq!(c, 256, "{x},{y}");
                }
                if x < s.o0 || x >= s.o1 {
                    assert_eq!(c, 0, "{x},{y} {s:?}");
                }
            }
        }
    }

    #[test]
    fn spans_combine() {
        let a = Span {
            o0: 0,
            o1: 10,
            s0: 1,
            s1: 9,
        };
        let b = Span {
            o0: 5,
            o1: 20,
            s0: 6,
            s1: 19,
        };
        assert_eq!(
            a.and(b),
            Span {
                o0: 5,
                o1: 10,
                s0: 6,
                s1: 9
            }
        );
        assert!(a
            .and(Span {
                o0: 10,
                o1: 12,
                s0: 10,
                s1: 12
            })
            .is_empty());
    }

    #[test]
    fn a_pill_and_its_outline_are_remembered_across_strips() {
        // A button's outline as the split draws it (a pill at a fractional row, its inner edge
        // 4 px in): the first pass over four strips takes a root per row edge once; the next
        // pass (the next frame, the button at rest) takes none.
        let slots: [Slot; 256] = core::array::from_fn(|_| Default::default());
        let m = Insets::new(&slots);
        let outer = RRect::new(
            &PxRect {
                x: 4000,
                y: 5687,
                w: 2720,
                h: 1280,
            },
            [640; 4],
        );
        let inner = outer.inset(64);
        let pass = || {
            let before = m.roots.get();
            for x0 in [240, 288, 336, 384] {
                let (a, b) = outer.rows();
                for y in a..b {
                    outer.row_in(y, x0, x0 + 48, &m);
                    inner.row_in(y, x0, x0 + 48, &m);
                }
            }
            m.roots.get() - before
        };
        let first = pass();
        assert!(first > 0 && first <= 2 * 82, "{first}");
        assert_eq!(pass(), 0);
    }
}
