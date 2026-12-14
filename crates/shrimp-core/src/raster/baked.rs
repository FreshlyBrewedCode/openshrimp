//! The baked bitmaps (`build/bake.rs`, feature `raster`): Space Grotesk at every size of the
//! type scale and the glyphs of `glyphs.json` at a ladder of sizes, 4-bit coverage, static
//! arrays (flash on the device).

use crate::tokens::GlyphId;

/// A coverage bitmap: its top-left relative to the origin (text: on the baseline; a glyph of
/// `glyphs.json`: the view box's top-left), in pixels of its baked size, cropped to the ink.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Mask {
    pub x: i16,
    pub y: i16,
    pub w: u16,
    pub h: u16,
    /// Where its bytes start: rows of [`Mask::stride`] bytes, two pixels to a byte (4-bit
    /// coverage, low nibble first).
    pub off: u32,
}

impl Mask {
    /// Bytes per row.
    pub const fn stride(&self) -> usize {
        (self.w as usize).div_ceil(2)
    }

    /// Bytes of the whole bitmap.
    pub const fn len(&self) -> usize {
        self.stride() * self.h as usize
    }

    pub const fn is_empty(&self) -> bool {
        self.w == 0 || self.h == 0
    }
}

/// Coverage 0..=255 of pixel `x` of a packed row.
#[inline(always)]
pub fn texel(row: &[u8], x: usize) -> u8 {
    ((row[x >> 1] >> ((x & 1) * 4)) & 15) * 17
}

/// One weight at one size.
#[derive(Debug)]
pub struct BakedFont {
    pub weight: u16,
    /// The font size in device pixels.
    pub px: u16,
    /// Only the characters of time and number values (the biggest sizes).
    pub reduced: bool,
    /// The characters, sorted, as `u16`.
    pub chars: &'static [u16],
    /// One per character.
    pub masks: &'static [Mask],
    pub data: &'static [u8],
}

impl BakedFont {
    /// The bitmap of `c`, if this size has it.
    pub fn mask(&self, c: char) -> Option<&Mask> {
        let c = u16::try_from(c as u32).ok()?;
        self.chars.binary_search(&c).ok().map(|i| &self.masks[i])
    }

    /// The coverage bytes of a mask.
    pub fn bytes(&self, m: &Mask) -> &'static [u8] {
        &self.data[m.off as usize..m.off as usize + m.len()]
    }
}

/// A glyph of `glyphs.json`, one colour role, at one size.
#[derive(Debug)]
pub struct BakedIcon {
    pub glyph: GlyphId,
    /// Index into `GlyphId::roles`.
    pub role: u8,
    /// The view box's longer side, in device pixels.
    pub px: u16,
    pub mask: Mask,
}

impl BakedIcon {
    pub fn bytes(&self) -> &'static [u8] {
        let m = &self.mask;
        &ICON_DATA[m.off as usize..m.off as usize + m.len()]
    }
}

include!(concat!(env!("OUT_DIR"), "/baked.rs"));

/// The baked sizes of the weight nearest to `weight`, ascending.
pub fn sizes_of(weight: u16) -> &'static [&'static BakedFont] {
    let mut best = FONTS[0].weight;
    for f in FONTS.iter() {
        if f.weight.abs_diff(weight) < best.abs_diff(weight) {
            best = f.weight;
        }
    }
    let start = FONTS.iter().position(|f| f.weight == best).unwrap_or(0);
    let end = FONTS[start..]
        .iter()
        .position(|f| f.weight != best)
        .map_or(FONTS.len(), |n| start + n);
    &FONTS[start..end]
}

/// The rungs of a glyph's role, ascending.
pub fn icons_of(glyph: GlyphId, role: u8) -> impl Iterator<Item = &'static BakedIcon> {
    ICONS
        .iter()
        .filter(move |i| i.glyph == glyph && i.role == role)
}

/// Flash taken by the baked bitmaps: (what, bytes), per font size and for the glyphs. Tables
/// (characters, masks) included.
pub fn flash_cost() -> impl Iterator<Item = (&'static BakedFont, usize)> {
    FONTS.iter().map(|f| {
        (
            *f,
            f.data.len() + f.chars.len() * 2 + core::mem::size_of_val(f.masks),
        )
    })
}

/// Flash taken by the glyphs of `glyphs.json` (bitmaps and tables).
pub fn icon_flash_cost() -> usize {
    ICON_DATA.len() + core::mem::size_of_val(&ICONS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tokens::{profile::type_scale, Step};

    #[test]
    fn every_size_of_the_type_scale_is_baked() {
        let scale = crate::tokens::profile::CANVAS_PIXEL_SCALE;
        for style in [
            type_scale::VALUE,
            type_scale::LABEL,
            type_scale::DETAIL,
            type_scale::BUTTON,
            type_scale::HEADLINE,
            type_scale::HEADLINE_SMALL,
            type_scale::TIME,
        ] {
            for step in Step::ALL {
                for s in style.sizes(step) {
                    let px = (s * scale) as u16;
                    assert!(
                        sizes_of(style.weight)
                            .iter()
                            .any(|f| f.px == px && f.weight == style.weight),
                        "{} at {px}",
                        style.weight
                    );
                }
            }
        }
    }

    #[test]
    fn sizes_are_sorted_and_have_their_characters() {
        for w in [500, 600, 700] {
            let s = sizes_of(w);
            assert!(!s.is_empty());
            assert!(s.windows(2).all(|p| p[0].px < p[1].px));
            for f in s {
                assert_eq!(f.chars.len(), f.masks.len());
                assert!(f.chars.windows(2).all(|p| p[0] < p[1]));
                for c in "0123456789:".chars() {
                    assert!(f.mask(c).is_some(), "{w}/{} lacks {c}", f.px);
                }
                if !f.reduced {
                    for c in "Working Needs you·…".chars() {
                        assert!(f.mask(c).is_some(), "{w}/{} lacks {c}", f.px);
                    }
                }
            }
        }
    }

    #[test]
    fn every_glyph_role_has_a_ladder() {
        use crate::tokens::metrics;
        let px = |units: f32| (units * 2.0 - 1e-3).ceil() as u16;
        let ring = |b: f32| b * 60.0 / 48.0;
        let (icon, large) = (px(metrics::ICON.size), px(metrics::ICON.large));
        let (badge, badge_large) = (
            px(ring(metrics::BADGE.size)),
            px(ring(metrics::BADGE.large)),
        );
        // Every role of a glyph that scales in a morph: its two rest sizes and rungs between.
        for (g, lo, hi) in [
            (GlyphId::KindTimer, icon, large),
            (GlyphId::KindApp, icon, large),
            (GlyphId::BadgeCheck, badge, badge_large),
            (GlyphId::BadgeQuestion, badge, badge_large),
        ] {
            for r in 0..g.roles().len() as u8 {
                let rungs: alloc::vec::Vec<u16> = icons_of(g, r).map(|i| i.px).collect();
                assert_eq!(rungs.first(), Some(&lo), "{g:?}");
                assert_eq!(rungs.last(), Some(&hi), "{g:?}");
                assert!(rungs.len() > 4, "{g:?}: {rungs:?}");
                assert!(rungs.windows(2).all(|p| p[0] < p[1]));
            }
        }
        // The shrimp's two cuts, each at its size; glyphs nothing draws: none; the device's own
        // (the control centre, its screens) on the whole ladder, 192 px down by 2^(1/4) (17 the last).
        let at = |g| icons_of(g, 0).map(|i| i.px).collect::<alloc::vec::Vec<_>>();
        // The heavy cut also at 36 units, the empty state's (#147).
        assert_eq!(at(GlyphId::KindAgent), [icon, 72]);
        assert_eq!(at(GlyphId::KindAgentLarge), [large]);
        assert!(at(GlyphId::Handoff).is_empty() && at(GlyphId::Phone).is_empty());
        for g in [GlyphId::Moon, GlyphId::Disc, GlyphId::HoldApp] {
            let rungs = at(g);
            assert_eq!(
                (rungs.first(), rungs.last()),
                (Some(&17), Some(&192)),
                "{g:?}"
            );
        }
        // The shrimp also at the grid's text sizes (#215: 104, 64, 48 and 38 units), and its
        // eyes there.
        let shrimp = at(GlyphId::Shrimp);
        assert_eq!((shrimp.first(), shrimp.last()), (Some(&17), Some(&208)));
        for px in [76, 96, 128, 208] {
            assert!(shrimp.contains(&px), "{px}");
            assert!(at(GlyphId::ShrimpEyeHappy).contains(&px), "{px}");
        }
        let check = icons_of(GlyphId::MarkCheck, 0).last().unwrap();
        assert!(check.mask.w > check.px / 2 && !check.bytes().is_empty());
    }
}
