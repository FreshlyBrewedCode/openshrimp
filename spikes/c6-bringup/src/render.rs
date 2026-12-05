//! A tiny band renderer: a display list of flat draw commands rasterized into any rectangle of
//! the screen (a "band"), RGB565, anti-aliased rounded rects and baked text. Integer math only
//! (the ESP32-C6 has no FPU). The buffer holds pixels byte-swapped (big-endian), the way the panel
//! wants them on the wire, so no extra pass is needed before a transfer.

use crate::font::Font;
use crate::scaled::{Family, Filter};

/// RGB565 from 0xRRGGBB.
pub const fn rgb(hex: u32) -> u16 {
    let r = (hex >> 16) & 0xff;
    let g = (hex >> 8) & 0xff;
    let b = hex & 0xff;
    (((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)) as u16
}

#[derive(Clone, Copy, Debug)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }
    fn x1(&self) -> i32 {
        self.x + self.w
    }
    fn y1(&self) -> i32 {
        self.y + self.h
    }
}

pub enum Cmd {
    /// Fill a rect (integer edges) with rounded, anti-aliased corners of radius `r` px.
    RoundRect { rect: Rect, r: i32, color: u16 },
    /// Text with its baseline at `y`, left edge at `x`.
    Text { x: i32, y: i32, font: &'static Font, color: u16, text: heapless_str::Str },
    /// Scaled text run (spike #22): position in 1/256 px, size in 1/16 px, opacity 0..=256.
    Run { x: i32, y: i32, size16: i32, fam: Family, filter: Filter, color: u16, op: u32, text: heapless_str::Str },
    /// Scaled alpha icon, top-left at (x, y) in 1/256 px.
    Icon { x: i32, y: i32, size16: i32, fam: Family, filter: Filter, color: u16, op: u32 },
}

/// Small owned string without pulling in a crate (text changes at runtime: counters).
pub mod heapless_str {
    #[derive(Clone)]
    pub struct Str {
        buf: [u8; 32],
        len: u8,
    }
    impl Str {
        pub fn new(s: &str) -> Self {
            let mut buf = [0u8; 32];
            let n = s.len().min(32);
            buf[..n].copy_from_slice(&s.as_bytes()[..n]);
            Self { buf, len: n as u8 }
        }
        pub fn as_str(&self) -> &str {
            core::str::from_utf8(&self.buf[..self.len as usize]).unwrap_or("?")
        }
    }
}

/// A target rectangle of the screen and its pixel buffer (row stride = width).
pub struct Band<'a> {
    pub area: Rect,
    pub px: &'a mut [u16],
}

#[inline(always)]
pub(crate) fn blend(dst_be: u16, src: u16, a: u32) -> u16 {
    // a in 0..=256
    let d = u16::from_be(dst_be) as u32;
    let s = src as u32;
    // Spread to 0x07E0F81F so all three channels blend with one multiply.
    let d2 = (d | (d << 16)) & 0x07E0_F81F;
    let s2 = (s | (s << 16)) & 0x07E0_F81F;
    let a5 = a >> 3; // 0..=32
    let o = (d2 + (((s2.wrapping_sub(d2)).wrapping_mul(a5)) >> 5)) & 0x07E0_F81F;
    ((o | (o >> 16)) as u16).to_be()
}

/// Integer square root (floor).
#[inline]
fn isqrt(n: u32) -> u32 {
    if n == 0 {
        return 0;
    }
    let mut x = 1u32 << ((32 - n.leading_zeros() + 1) / 2);
    loop {
        let y = (x + n / x) >> 1;
        if y >= x {
            return x;
        }
        x = y;
    }
}

impl Band<'_> {
    pub fn clear(&mut self, color: u16) {
        self.px.fill(color.to_be());
    }

    #[inline(always)]
    fn span(&mut self, y: i32, x0: i32, x1: i32, color_be: u16) {
        let a = &self.area;
        let x0 = x0.max(a.x);
        let x1 = x1.min(a.x1());
        if x0 >= x1 {
            return;
        }
        let row = ((y - a.y) * a.w) as usize;
        self.px[row + (x0 - a.x) as usize..row + (x1 - a.x) as usize].fill(color_be);
    }

    #[inline(always)]
    fn put(&mut self, x: i32, y: i32, color: u16, alpha: u32) {
        let a = &self.area;
        if x < a.x || x >= a.x1() {
            return;
        }
        let i = ((y - a.y) * a.w + (x - a.x)) as usize;
        if alpha >= 255 {
            self.px[i] = color.to_be();
        } else if alpha > 0 {
            self.px[i] = blend(self.px[i], color, alpha + (alpha >> 7));
        }
    }

    pub fn round_rect(&mut self, rect: Rect, r: i32, color: u16) {
        let y0 = rect.y.max(self.area.y);
        let y1 = rect.y1().min(self.area.y1());
        if y0 >= y1 || rect.x >= self.area.x1() || rect.x1() <= self.area.x {
            return;
        }
        let r = r.min(rect.w / 2).min(rect.h / 2);
        let cbe = color.to_be();
        // Work in 1/64 px so coverage has 64 levels without floats.
        let r64 = r * 64;
        for y in y0..y1 {
            let dy64 = if y < rect.y + r {
                (rect.y + r) * 64 - (y * 64 + 32)
            } else if y >= rect.y1() - r {
                (y * 64 + 32) - (rect.y1() - r) * 64
            } else {
                -1
            };
            if dy64 < 0 {
                self.span(y, rect.x, rect.x1(), cbe);
                continue;
            }
            // Corner rows: the middle is solid; the r columns at each side get coverage.
            self.span(y, rect.x + r, rect.x1() - r, cbe);
            let dy2 = (dy64 * dy64) as u32;
            for i in 0..r {
                // Distance of this column's pixel centre from the corner centre.
                let dx64 = r * 64 - (i * 64 + 32);
                let d = isqrt((dx64 * dx64) as u32 + dy2) as i32;
                let cov = (r64 - d + 32).clamp(0, 64);
                if cov == 0 {
                    continue;
                }
                let alpha = ((cov * 4) as u32).min(255);
                self.put(rect.x + i, y, color, alpha);
                self.put(rect.x1() - 1 - i, y, color, alpha);
            }
        }
    }

    pub fn text(&mut self, x: i32, baseline: i32, font: &Font, color: u16, s: &str) {
        let top = baseline - font.ascent as i32;
        let bottom = baseline - font.descent as i32;
        if bottom <= self.area.y || top >= self.area.y1() {
            return;
        }
        let mut pen16 = x * 16;
        let mut prev = None;
        for c in s.chars() {
            if let Some(p) = prev {
                pen16 += font.kern16(p, c);
            }
            prev = Some(c);
            let g = font.glyph(c);
            let gx = ((pen16 + 8) >> 4) + g.xmin as i32;
            pen16 += g.adv16 as i32;
            if g.w == 0 {
                continue;
            }
            let gy = baseline - g.ymin as i32 - g.h as i32;
            let (w, h) = (g.w as i32, g.h as i32);
            let ys = gy.max(self.area.y);
            let ye = (gy + h).min(self.area.y1());
            let xs = gx.max(self.area.x);
            let xe = (gx + w).min(self.area.x1());
            if ys >= ye || xs >= xe {
                continue;
            }
            let bm = &font.bitmap[g.off as usize..g.off as usize + (w * h) as usize];
            for y in ys..ye {
                let src = &bm[((y - gy) * w) as usize..];
                let row = ((y - self.area.y) * self.area.w - self.area.x) as usize;
                for x in xs..xe {
                    let a = src[(x - gx) as usize] as u32;
                    if a == 0 {
                        continue;
                    }
                    let p = &mut self.px[row + x as usize];
                    *p = if a == 255 { color.to_be() } else { blend(*p, color, a + (a >> 7)) };
                }
            }
        }
    }

    pub fn draw(&mut self, list: &[Cmd]) {
        for c in list {
            match c {
                Cmd::RoundRect { rect, r, color } => self.round_rect(*rect, *r, *color),
                Cmd::Text { x, y, font, color, text } => self.text(*x, *y, font, *color, text.as_str()),
                Cmd::Run { x, y, size16, fam, filter, color, op, text } => {
                    self.run(*x, *y, *size16, *fam, *filter, *color, *op, text.as_str())
                }
                Cmd::Icon { x, y, size16, fam, filter, color, op } => self.icon(*x, *y, *size16, *fam, *filter, *color, *op),
            }
        }
    }
}
