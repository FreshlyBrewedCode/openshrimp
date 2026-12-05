//! Scaled glyph blit (spike #22): draws a baked glyph run at any size between the baked ones, with
//! sub-pixel position, fixed-point only (the C6 has no FPU), plus opacity. Filters compared:
//!
//! - `NnLarger`: nearest neighbour from the nearest larger baked size (cheapest)
//! - `BilinLarger`: bilinear from the nearest larger baked size (a downscale)
//! - `BilinNearest`: bilinear from the nearest baked size, either way (geometric nearest)
//! - `Blend`: bilinear from both neighbouring baked sizes, mixed by the size's position between them
//! - `Snap`: no scaling: the nearest baked size at whole-pixel positions (the lab's current rule)
//!
//! Bilinear is done separably: one vertical blend per destination row into a small u8 row (about
//! the source width), then a 2-tap horizontal pass per destination pixel that composites straight
//! into the band. Source coordinates are 16.16 and advance by a constant step per pixel.

use crate::font::{Font, Icon};
use crate::render::{blend, Band};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Filter {
    Snap,
    NnLarger,
    BilinLarger,
    BilinNearest,
    Blend,
}

#[derive(Clone, Copy)]
pub enum Family {
    Text(&'static [&'static Font]),
    Icon(&'static [&'static Icon]),
}

struct GlyphSrc<'a> {
    bm: &'a [u8],
    w: i32,
    h: i32,
    xmin: i32,
    ymin: i32,
    px: i32,
    adv16: i32,
}

impl Family {
    fn len(&self) -> usize {
        match self {
            Family::Text(f) => f.len(),
            Family::Icon(i) => i.len(),
        }
    }
    pub fn px(&self, i: usize) -> i32 {
        match self {
            Family::Text(f) => f[i].px as i32,
            Family::Icon(f) => f[i].px as i32,
        }
    }
    fn src(&self, i: usize, c: char) -> GlyphSrc<'static> {
        match self {
            Family::Text(f) => {
                let font = f[i];
                let g = font.glyph(c);
                GlyphSrc {
                    bm: &font.bitmap[g.off as usize..g.off as usize + g.w as usize * g.h as usize],
                    w: g.w as i32,
                    h: g.h as i32,
                    xmin: g.xmin as i32,
                    ymin: g.ymin as i32,
                    px: font.px as i32,
                    adv16: g.adv16 as i32,
                }
            }
            Family::Icon(f) => {
                let ic = f[i];
                GlyphSrc { bm: ic.bitmap, w: ic.px as i32, h: ic.px as i32, xmin: 0, ymin: 0, px: ic.px as i32, adv16: 0 }
            }
        }
    }
    /// Which baked size(s) a filter draws `size16` (px x 16) from: (main, optional (second, weight 0..=256 of the second)).
    pub fn pick(&self, size16: i32, f: Filter) -> (usize, Option<(usize, i32)>) {
        let (mut lo, mut hi) = (None, None);
        for i in 0..self.len() {
            let p = self.px(i) * 16;
            if p <= size16 {
                lo = Some(i);
            }
            if p >= size16 && hi.is_none() {
                hi = Some(i);
            }
        }
        match f {
            Filter::NnLarger | Filter::BilinLarger => (hi.or(lo).unwrap(), None),
            Filter::Snap | Filter::BilinNearest => match (lo, hi) {
                (Some(l), Some(h)) => {
                    let (pl, ph) = (self.px(l) as i64 * 16, self.px(h) as i64 * 16);
                    if (size16 as i64) * (size16 as i64) < pl * ph { (l, None) } else { (h, None) }
                }
                (Some(i), None) | (None, Some(i)) => (i, None),
                _ => unreachable!(),
            },
            Filter::Blend => match (lo, hi) {
                (Some(l), Some(h)) if l != h => {
                    let (pl, ph) = (self.px(l) * 16, self.px(h) * 16);
                    (l, Some((h, (size16 - pl) * 256 / (ph - pl))))
                }
                (Some(i), _) | (None, Some(i)) => (i, None),
                _ => unreachable!(),
            },
        }
    }
}

const PAD: usize = 6;
const MAXW: usize = 168;

/// One source glyph mapped onto the destination: position in 1/256 px, scale as 16.16.
struct Layer {
    bm: &'static [u8],
    w: i32,
    h: i32,
    ik: i32,
    gx: i32,
    gt: i32,
    kq: i32,
    tmp: [u8; MAXW + 2 * PAD],
}

impl Layer {
    fn new(s: &GlyphSrc<'static>, size16: i32, pen256: i32, base256: i32) -> Self {
        let kq = (size16 << 12) / s.px;
        let ik = ((1u64 << 32) / kq as u64) as i32;
        Layer {
            bm: s.bm,
            w: s.w.min(MAXW as i32),
            h: s.h,
            ik,
            gx: pen256 + ((s.xmin * kq) >> 8),
            gt: base256 - (((s.ymin + s.h) * kq) >> 8),
            kq,
            tmp: [0; MAXW + 2 * PAD],
        }
    }
    /// Destination extents (x0, x1, y0, y1), exclusive ends, with the filter's margin.
    fn extents(&self) -> (i32, i32, i32, i32) {
        let m = (self.kq >> 9) + 128 + 128;
        let gw = (self.w * self.kq) >> 8;
        let gh = (self.h * self.kq) >> 8;
        ((self.gx - m) >> 8, ((self.gx + gw + m) >> 8) + 1, (self.gt - m) >> 8, ((self.gt + gh + m) >> 8) + 1)
    }
    /// Fills `tmp` for destination row `y`. False if the row is empty.
    #[inline(always)]
    fn row(&mut self, y: i32, bil: bool) -> bool {
        let d = (y * 256 + 128 - self.gt) as i64;
        let mut v = ((d * self.ik as i64) >> 8) as i32;
        let w = self.w as usize;
        let bm = self.bm;
        let sw = bm.len() / self.h as usize; // stride (== original w)
        if !bil {
            let r = v >> 16;
            if r < 0 || r >= self.h {
                return false;
            }
            self.tmp[PAD..PAD + w].copy_from_slice(&bm[r as usize * sw..r as usize * sw + w]);
            self.tmp[PAD + w..PAD + w + PAD].fill(0);
            return true;
        }
        v -= 32768;
        let iv = v >> 16;
        let fy = ((v >> 8) & 255) as u32;
        let get = |r: i32| if r >= 0 && r < self.h { Some(&bm[r as usize * sw..r as usize * sw + w]) } else { None };
        let (r0, r1) = (get(iv), get(iv + 1));
        let bm_out = &mut self.tmp[PAD..PAD + w + PAD];
        match (r0, r1) {
            (None, None) => return false,
            (Some(a), Some(b)) => {
                for ((o, &p), &q) in bm_out.iter_mut().zip(a).zip(b) {
                    *o = ((p as u32 * (256 - fy) + q as u32 * fy) >> 8) as u8;
                }
            }
            (Some(a), None) => {
                for c in 0..w {
                    bm_out[c] = ((a[c] as u32 * (256 - fy)) >> 8) as u8;
                }
            }
            (None, Some(b)) => {
                for c in 0..w {
                    bm_out[c] = ((b[c] as u32 * fy) >> 8) as u8;
                }
            }
        }
        bm_out[w..].fill(0);
        true
    }
    #[inline(always)]
    fn u_start(&self, x: i32, bil: bool) -> i32 {
        (((x * 256 + 128 - self.gx) as i64 * self.ik as i64) >> 8) as i32 - if bil { 32768 } else { 0 }
    }
}

#[inline(always)]
fn bil(tmp: &[u8], u: i32) -> u32 {
    let i = ((u >> 16) + PAD as i32) as usize;
    let f = ((u >> 8) & 255) as u32;
    (tmp[i] as u32 * (256 - f) + tmp[i + 1] as u32 * f) >> 8
}

#[inline(always)]
fn nn(tmp: &[u8], u: i32) -> u32 {
    tmp[((u >> 16) + PAD as i32) as usize] as u32
}

impl Band<'_> {
    #[inline(always)]
    fn put_alpha(&mut self, idx: usize, color: u16, a: u32, op: u32) {
        let a = if op < 256 { (a * op) >> 8 } else { a };
        if a == 0 {
            return;
        }
        let p = &mut self.px[idx];
        *p = if a >= 255 { color.to_be() } else { blend(*p, color, a + (a >> 7)) };
    }

    /// One glyph at sub-pixel position, from one or two sources.
    fn glyph_scaled(&mut self, la: &mut Layer, lb: Option<(&mut Layer, i32)>, filt: Filter, color: u16, op: u32) {
        let bil_mode = !matches!(filt, Filter::NnLarger);
        let (mut x0, mut x1, mut y0, mut y1) = la.extents();
        if let Some((l, _)) = &lb {
            let e = l.extents();
            x0 = x0.min(e.0);
            x1 = x1.max(e.1);
            y0 = y0.min(e.2);
            y1 = y1.max(e.3);
        }
        let a = self.area;
        let (xs, xe) = (x0.max(a.x), x1.min(a.x + a.w));
        let (ys, ye) = (y0.max(a.y), y1.min(a.y + a.h));
        if xs >= xe || ys >= ye {
            return;
        }
        match lb {
            None => {
                let (u0, ik) = (la.u_start(xs, bil_mode), la.ik);
                for y in ys..ye {
                    if !la.row(y, bil_mode) {
                        continue;
                    }
                    let base = ((y - a.y) * a.w - a.x) as usize;
                    let mut u = u0;
                    // The sampling position moves by a constant step: check both ends of the row once,
                    // then index without bounds checks.
                    let ulast = u0 + ik * (xe - xs - 1);
                    if (u0 >> 16) + (PAD as i32) < 0 || (((ulast >> 16) + PAD as i32 + 2) as usize) >= la.tmp.len() {
                        continue;
                    }
                    if bil_mode {
                        for x in xs..xe {
                            // Most columns of a glyph box are empty: skip them before any maths.
                            let i = ((u >> 16) + PAD as i32) as usize;
                            // Safety: i and i + 1 are within `tmp` (range checked above for the whole row).
                            let (t0, t1) = unsafe { (*la.tmp.get_unchecked(i) as u32, *la.tmp.get_unchecked(i + 1) as u32) };
                            if t0 | t1 != 0 {
                                let f = ((u >> 8) & 255) as u32;
                                let al = (t0 * (256 - f) + t1 * f) >> 8;
                                self.put_alpha(base + x as usize, color, al, op);
                            }
                            u += ik;
                        }
                    } else {
                        for x in xs..xe {
                            let al = nn(&la.tmp, u);
                            u += ik;
                            self.put_alpha(base + x as usize, color, al, op);
                        }
                    }
                }
            }
            Some((lb, wt)) => {
                let (ua0, ika) = (la.u_start(xs, true), la.ik);
                let (ub0, ikb) = (lb.u_start(xs, true), lb.ik);
                for y in ys..ye {
                    let va = la.row(y, true);
                    let vb = lb.row(y, true);
                    if !va && !vb {
                        continue;
                    }
                    if !va {
                        la.tmp.fill(0);
                    }
                    if !vb {
                        lb.tmp.fill(0);
                    }
                    let base = ((y - a.y) * a.w - a.x) as usize;
                    let (mut ua, mut ub) = (ua0, ub0);
                    for x in xs..xe {
                        let (ia, ib) = (((ua >> 16) + PAD as i32) as usize, ((ub >> 16) + PAD as i32) as usize);
                        if (la.tmp[ia] | la.tmp[ia + 1] | lb.tmp[ib] | lb.tmp[ib + 1]) != 0 {
                            let p = bil(&la.tmp, ua);
                            let q = bil(&lb.tmp, ub);
                            let al = (p * (256 - wt as u32) + q * wt as u32) >> 8;
                            self.put_alpha(base + x as usize, color, al, op);
                        }
                        ua += ika;
                        ub += ikb;
                    }
                }
            }
        }
    }

    /// A text run with its baseline at `base256` and left edge at `x256` (1/256 px), drawn at
    /// `size16` (px x 16) from the baked family with the given filter and opacity (0..=256).
    pub fn run(&mut self, x256: i32, base256: i32, size16: i32, fam: Family, filt: Filter, color: u16, op: u32, s: &str) {
        let (mut x256, mut base256, mut size16) = (x256, base256, size16);
        let (ia, second) = fam.pick(size16, filt);
        if filt == Filter::Snap {
            // Whole pixels, the baked size itself.
            x256 = (x256 + 128) & !255;
            base256 = (base256 + 128) & !255;
            size16 = fam.px(ia) * 16;
        }
        let exact = size16 == fam.px(ia) * 16 && second.is_none();
        if exact && x256 & 255 == 0 && base256 & 255 == 0 && op >= 256 {
            if let Family::Text(f) = fam {
                self.text(x256 >> 8, base256 >> 8, f[ia], color, s);
                return;
            }
        }
        let mut pen = x256;
        for c in s.chars() {
            let ga = fam.src(ia, c);
            let mut la = Layer::new(&ga, size16, pen, base256);
            let mut adv = (ga.adv16 * la.kq) >> 12;
            if ga.w > 0 && ga.w <= MAXW as i32 {
                match second {
                    None => self.glyph_scaled(&mut la, None, filt, color, op),
                    Some((ib, wt)) => {
                        let gb = fam.src(ib, c);
                        let mut lb = Layer::new(&gb, size16, pen, base256);
                        adv = (adv * (256 - wt) + ((gb.adv16 * lb.kq) >> 12) * wt) >> 8;
                        if gb.w > 0 && gb.w <= MAXW as i32 {
                            self.glyph_scaled(&mut la, Some((&mut lb, wt)), filt, color, op);
                        }
                    }
                }
            }
            pen += adv;
        }
    }

    /// An alpha icon with its top-left at (`x256`, `y256`) and size `size16` (px x 16, square).
    pub fn icon(&mut self, x256: i32, y256: i32, size16: i32, fam: Family, filt: Filter, color: u16, op: u32) {
        let (ia, second) = fam.pick(size16, filt);
        let (mut x256, mut y256, mut size16) = (x256, y256, size16);
        if filt == Filter::Snap {
            x256 = (x256 + 128) & !255;
            y256 = (y256 + 128) & !255;
            size16 = fam.px(ia) * 16;
        }
        let base = y256 + size16 * 16;
        let ga = fam.src(ia, ' ');
        let mut la = Layer::new(&ga, size16, x256, base);
        match second {
            None => self.glyph_scaled(&mut la, None, filt, color, op),
            Some((ib, wt)) => {
                let gb = fam.src(ib, ' ');
                let mut lb = Layer::new(&gb, size16, x256, base);
                self.glyph_scaled(&mut la, Some((&mut lb, wt)), filt, color, op);
            }
        }
    }
}
