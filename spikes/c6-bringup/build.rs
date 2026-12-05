// Bakes Space Grotesk glyph alpha maps (8-bit coverage) at fixed pixel sizes at build time,
// so the device carries no font rasterizer (ADR 0001: fonts baked at a small, fixed set of sizes).

use std::{env, fmt::Write as _, fs, path::PathBuf};

/// (const name, ttf file, pixel size). Pixel sizes are 2x the design units (16u label, 44u value).
const FONTS: &[(&str, &str, f32)] = &[
    ("MEDIUM_20", "assets/fonts/SpaceGrotesk-Medium.ttf", 20.0),
    ("MEDIUM_24", "assets/fonts/SpaceGrotesk-Medium.ttf", 24.0),
    ("MEDIUM_32", "assets/fonts/SpaceGrotesk-Medium.ttf", 32.0),
    ("SEMIBOLD_40", "assets/fonts/SpaceGrotesk-SemiBold.ttf", 40.0),
    ("SEMIBOLD_56", "assets/fonts/SpaceGrotesk-SemiBold.ttf", 56.0),
    ("SEMIBOLD_88", "assets/fonts/SpaceGrotesk-SemiBold.ttf", 88.0),
];
/// Shrimp glyph bitmaps (alpha, square), baked from the geometry in packages/schema/glyphs.json.
const SHRIMP_SIZES: &[u32] = &[48, 96];

fn charset() -> Vec<char> {
    let mut v: Vec<char> = (32u8..=126).map(char::from).collect();
    v.push('\u{00B7}'); // middle dot, used as a separator in detail lines
    v
}

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("espidf") {
        embuild::espidf::sysenv::output();
    }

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
    for &n in SHRIMP_SIZES {
        let bm = shrimp(n);
        let bin = format!("shrimp_{n}.bin");
        fs::write(out.join(&bin), &bm).unwrap();
        writeln!(
            code,
            "pub static SHRIMP_{n}: Icon = Icon {{ px: {n}, bitmap: include_bytes!(concat!(env!(\"OUT_DIR\"), \"/{bin}\")) }};"
        )
        .unwrap();
    }
    // The motion easing (cubic-bezier(0.65, 0, 0.2, 1), tokens.json) as a 257-entry table, 0..=65536.
    let mut ease = String::new();
    for i in 0..=256 {
        write!(ease, "{},", (bezier_y(0.65, 0.0, 0.2, 1.0, i as f64 / 256.0) * 65536.0).round() as u32).unwrap();
    }
    writeln!(code, "pub static EASE: [u32; 257] = [{ease}];").unwrap();
    fs::write(out.join("fonts.rs"), code).unwrap();
}

fn bezier_y(x1: f64, y1: f64, x2: f64, y2: f64, x: f64) -> f64 {
    let b = |t: f64, a: f64, c: f64| 3.0 * a * (1.0 - t) * (1.0 - t) * t + 3.0 * c * (1.0 - t) * t * t + t * t * t;
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..60 {
        let t = (lo + hi) / 2.0;
        if b(t, x1, x2) < x {
            lo = t;
        } else {
            hi = t;
        }
    }
    b((lo + hi) / 2.0, y1, y2)
}

/// Coverage (0..=255) of the shrimp body in a 100x100 viewBox rendered at n x n px, 6x6 samples per
/// pixel; the eye is cut out of the body. Geometry from packages/schema/glyphs.json ("shrimp").
fn shrimp(n: u32) -> Vec<u8> {
    // (start deg, sweep deg, stroke width), centre (50,50), radius 26, butt caps.
    let arcs = [(174.0, 58.0, 22.0), (236.0, 34.0, 20.0), (274.0, 34.0, 19.0), (312.0, 34.0, 17.0), (350.0, 32.0, 15.0), (26.0, 30.0, 13.0), (60.0, 26.0, 11.0)];
    let tail = [(50.0, 71.0), (33.0, 64.0), (37.0, 76.0), (32.0, 88.0), (50.0, 81.0)];
    // Whiskers: two cubic beziers, flattened, round caps, width 2.5.
    let cubics = [[(15.0, 50.0), (4.0, 56.0), (2.0, 70.0), (8.0, 82.0)], [(18.0, 52.0), (10.0, 62.0), (10.0, 74.0), (16.0, 84.0)]];
    let mut segs: Vec<((f64, f64), (f64, f64))> = Vec::new();
    for c in cubics {
        let pt = |t: f64| {
            let u = 1.0 - t;
            (
                u * u * u * c[0].0 + 3.0 * u * u * t * c[1].0 + 3.0 * u * t * t * c[2].0 + t * t * t * c[3].0,
                u * u * u * c[0].1 + 3.0 * u * u * t * c[1].1 + 3.0 * u * t * t * c[2].1 + t * t * t * c[3].1,
            )
        };
        for i in 0..24 {
            segs.push((pt(i as f64 / 24.0), pt((i + 1) as f64 / 24.0)));
        }
    }
    let in_poly = |x: f64, y: f64| {
        let mut inside = false;
        let mut j = tail.len() - 1;
        for i in 0..tail.len() {
            let (xi, yi) = tail[i];
            let (xj, yj) = tail[j];
            if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
                inside = !inside;
            }
            j = i;
        }
        inside
    };
    let dist_seg = |x: f64, y: f64, a: (f64, f64), b: (f64, f64)| {
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let t = (((x - a.0) * dx + (y - a.1) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
        ((x - a.0 - t * dx).powi(2) + (y - a.1 - t * dy).powi(2)).sqrt()
    };
    let body = |x: f64, y: f64| {
        let (dx, dy) = (x - 50.0, y - 50.0);
        let r = (dx * dx + dy * dy).sqrt();
        let mut ang = dy.atan2(dx).to_degrees();
        if ang < 0.0 {
            ang += 360.0;
        }
        for (start, sweep, w) in arcs {
            if (r - 26.0).abs() <= w / 2.0 && (ang - start).rem_euclid(360.0) <= sweep {
                return true;
            }
        }
        in_poly(x, y) || segs.iter().any(|&(a, b)| dist_seg(x, y, a, b) <= 1.25)
    };
    let eye = |x: f64, y: f64| (x - 23.0).powi(2) + (y - 37.0).powi(2) <= 3.2 * 3.2;
    const SS: u32 = 6;
    let mut out = Vec::with_capacity((n * n) as usize);
    for py in 0..n {
        for px in 0..n {
            let mut hit = 0u32;
            for sy in 0..SS {
                for sx in 0..SS {
                    let x = (px as f64 + (sx as f64 + 0.5) / SS as f64) * 100.0 / n as f64;
                    let y = (py as f64 + (sy as f64 + 0.5) / SS as f64) * 100.0 / n as f64;
                    if body(x, y) && !eye(x, y) {
                        hit += 1;
                    }
                }
            }
            out.push((hit * 255 / (SS * SS)) as u8);
        }
    }
    out
}
