//! Bakes Space Grotesk glyph alpha maps (8-bit coverage) at fixed pixel sizes at build time,
//! so the device carries no font rasterizer (ADR 0001: fonts baked at a small, fixed set of sizes).

use std::{env, fmt::Write as _, fs, path::PathBuf};

/// (const name, ttf file, pixel size). Pixel sizes are 2x the design units (16u label, 44u value).
const FONTS: &[(&str, &str, f32)] = &[
    ("MEDIUM_32", "assets/fonts/SpaceGrotesk-Medium.ttf", 32.0),
    ("SEMIBOLD_88", "assets/fonts/SpaceGrotesk-SemiBold.ttf", 88.0),
];

fn charset() -> Vec<char> {
    let mut v: Vec<char> = (32u8..=126).map(char::from).collect();
    v.push('\u{00B7}'); // middle dot, used as a separator in detail lines
    v
}

fn main() {
    embuild::espidf::sysenv::output();

    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let chars = charset();
    let mut code = String::new();
    for (name, path, px) in FONTS {
        println!("cargo:rerun-if-changed={path}");
        let bytes = fs::read(path).unwrap();
        let font = fontdue::Font::from_bytes(bytes, fontdue::FontSettings { scale: *px, ..Default::default() }).unwrap();
        let lm = font.horizontal_line_metrics(*px).unwrap();
        let mut bitmap = Vec::new();
        let mut glyphs = String::new();
        for &c in &chars {
            let (m, bm) = font.rasterize(c, *px);
            let off = bitmap.len();
            bitmap.extend_from_slice(&bm);
            write!(
                glyphs,
                "Glyph {{ adv16: {}, xmin: {}, ymin: {}, w: {}, h: {}, off: {} }},",
                (m.advance_width * 16.0).round() as i16,
                m.xmin, m.ymin, m.width, m.height, off
            ).unwrap();
        }
        let mut kern = String::new();
        let mut nk = 0;
        for &a in &chars {
            for &b in &chars {
                if let Some(k) = font.horizontal_kern(a, b, *px) {
                    let k16 = (k * 16.0).round() as i32;
                    if k16 != 0 {
                        write!(kern, "({:?}, {:?}, {}),", a, b, k16).unwrap();
                        nk += 1;
                    }
                }
            }
        }
        let bin = format!("font_{name}.bin");
        fs::write(out.join(&bin), &bitmap).unwrap();
        writeln!(
            code,
            "/// {path} at {px} px: {} glyphs, {} bytes of alpha, {nk} kerning pairs\n\
             pub static {name}: Font = Font {{ px: {}, ascent: {}, descent: {}, glyphs: &[{glyphs}], kern: &[{kern}], bitmap: include_bytes!(concat!(env!(\"OUT_DIR\"), \"/{bin}\")) }};",
            chars.len(), bitmap.len(), *px as u16, lm.ascent.round() as i16, lm.descent.round() as i16
        ).unwrap();
    }
    fs::write(out.join("fonts.rs"), code).unwrap();
}
