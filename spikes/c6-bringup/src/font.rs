//! Fonts baked by build.rs: 8-bit alpha maps per glyph, ASCII plus a middle dot.

pub struct Glyph {
    /// Advance in 1/16 px.
    pub adv16: i16,
    pub xmin: i16,
    /// Bottom of the bitmap relative to the baseline, positive up.
    pub ymin: i16,
    pub w: u16,
    pub h: u16,
    pub off: u32,
}

pub struct Font {
    pub px: u16,
    pub ascent: i16,
    pub descent: i16,
    pub glyphs: &'static [Glyph],
    /// (left, right, kerning in 1/16 px), only the non-zero pairs.
    pub kern: &'static [(char, char, i16)],
    pub bitmap: &'static [u8],
}

impl Font {
    pub fn glyph(&self, c: char) -> &Glyph {
        let i = match c {
            ' '..='~' => c as usize - 32,
            '\u{00B7}' => 95,
            _ => '?' as usize - 32,
        };
        &self.glyphs[i]
    }

    pub fn kern16(&self, a: char, b: char) -> i32 {
        // Linear scan is fine for a spike: a few hundred pairs, a handful of glyphs per string.
        self.kern.iter().find(|(x, y, _)| *x == a && *y == b).map_or(0, |k| k.2 as i32)
    }

    /// Width of a string in whole pixels.
    pub fn width(&self, s: &str) -> i32 {
        let mut pen = 0i32;
        let mut prev = None;
        for c in s.chars() {
            if let Some(p) = prev {
                pen += self.kern16(p, c);
            }
            pen += self.glyph(c).adv16 as i32;
            prev = Some(c);
        }
        (pen + 8) >> 4
    }
}

include!(concat!(env!("OUT_DIR"), "/fonts.rs"));

/// A baked alpha-only icon (square bitmap), e.g. the shrimp.
pub struct Icon {
    pub px: u16,
    pub bitmap: &'static [u8],
}

// Baked size sets, ascending. Label: Medium 20/24/32, value: SemiBold 40/56/88, shrimp 48/96.
pub static MEDIUM: [&Font; 3] = [&MEDIUM_20, &MEDIUM_24, &MEDIUM_32];
pub static SEMIBOLD: [&Font; 3] = [&SEMIBOLD_40, &SEMIBOLD_56, &SEMIBOLD_88];
pub static SHRIMP: [&Icon; 2] = [&SHRIMP_48, &SHRIMP_96];
