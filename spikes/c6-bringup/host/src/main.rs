//! Host renderer for the spike's pure drawing code: renders demo frames to PNG so they can be looked at.
#[path = "../../src/demo.rs"] mod demo;
#[path = "../../src/font.rs"] mod font;
#[path = "../../src/render.rs"] mod render;
#[path = "../../src/scaled.rs"] mod scaled;

use render::{Band, Rect};

fn render_png(path: &str, cmds: &[render::Cmd], area: Rect) {
    let mut px = vec![0u16; (area.w * area.h) as usize];
    let mut b = Band { area, px: &mut px };
    b.clear(demo::BG);
    b.draw(cmds);
    let mut rgb = Vec::new();
    for p in px {
        let p = u16::from_be(p);
        let (r, g, bl) = ((p >> 11) & 31, (p >> 5) & 63, p & 31);
        rgb.extend_from_slice(&[(r << 3 | r >> 2) as u8, (g << 2 | g >> 4) as u8, (bl << 3 | bl >> 2) as u8]);
    }
    let f = std::fs::File::create(path).unwrap();
    let mut enc = png::Encoder::new(std::io::BufWriter::new(f), area.w as u32, area.h as u32);
    enc.set_color(png::ColorType::Rgb);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().unwrap().write_image_data(&rgb).unwrap();
}

/// Total "ink" of a run (sum of the green channel, white on black).
fn ink(f: scaled::Filter, size16: i32, x256: i32, y256: i32, text: &str) -> f64 {
    let area = Rect::new(0, 0, 480, 200);
    let mut px = vec![0u16; (area.w * area.h) as usize];
    let mut b = Band { area, px: &mut px };
    b.clear(0);
    b.run(x256, y256, size16, scaled::Family::Text(&font::SEMIBOLD), f, 0xFFFF, 256, text);
    px.iter().map(|&p| ((u16::from_be(p) >> 5) & 63) as f64).sum()
}

/// Brightness steadiness: ink / size^2 across sizes (a pop shows as a jump between neighbours) and
/// across sub-pixel offsets at a fixed size (shimmer shows as a spread).
fn stats() {
    use scaled::Filter::*;
    for (name, f) in [("nn_larger", NnLarger), ("bilin_larger", BilinLarger), ("bilin_nearest", BilinNearest), ("blend", Blend)] {
        let mut v = Vec::new();
        for s16 in (56 * 16..=88 * 16).step_by(8) {
            v.push(ink(f, s16, 20 << 8, 150 << 8, "Working") / ((s16 as f64 / 16.0).powi(2)));
        }
        let mean = v.iter().sum::<f64>() / v.len() as f64;
        let jump = v.windows(2).map(|w| (w[1] - w[0]).abs() / mean).fold(0.0, f64::max);
        let lo = v.iter().cloned().fold(f64::MAX, f64::min);
        let hi = v.iter().cloned().fold(0.0, f64::max);
        // Sub-pixel sweep at 72 px: x and y offsets in 1/16 px.
        let mut o = Vec::new();
        for i in 0..32 {
            o.push(ink(f, 72 * 16, (20 << 8) + i * 16, (150 << 8) + i * 8, "Working"));
        }
        let om = o.iter().sum::<f64>() / o.len() as f64;
        let spread = (o.iter().cloned().fold(0.0, f64::max) - o.iter().cloned().fold(f64::MAX, f64::min)) / om;
        println!("{name}: ink/size^2 56..88 px: range {:.1} % of mean, largest step between 0.5 px sizes {:.2} %; sub-pixel sweep at 72 px: spread {:.2} %", 100.0 * (hi - lo) / mean, 100.0 * jump, 100.0 * spread);
    }
}

fn zoom(path: &str, filters: &[scaled::Filter], size16: i32) {
    // A crop of "Wo" at the given size per filter, 4x nearest-neighbour zoom, stacked.
    let (cw, ch, z) = (120, 80, 4);
    let area = Rect::new(0, 0, cw, ch);
    let mut rgb = Vec::new();
    for &f in filters {
        let mut px = vec![0u16; (cw * ch) as usize];
        let mut b = Band { area, px: &mut px };
        b.clear(0);
        b.run((6 << 8) + 90, (60 << 8) + 40, size16, scaled::Family::Text(&font::SEMIBOLD), f, 0xFFFF, 256, "Wo");
        for y in 0..ch {
            for _ in 0..z {
                for x in 0..cw {
                    let p = u16::from_be(px[(y * cw + x) as usize]);
                    let g = (((p >> 5) & 63) << 2) as u8;
                    for _ in 0..z {
                        rgb.extend_from_slice(&[g, g, g]);
                    }
                }
            }
        }
    }
    let f = std::fs::File::create(path).unwrap();
    let mut enc = png::Encoder::new(std::io::BufWriter::new(f), (cw * z) as u32, (ch * z * filters.len() as i32) as u32);
    enc.set_color(png::ColorType::Rgb);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().unwrap().write_image_data(&rgb).unwrap();
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("stats") {
        stats();
        return;
    }
    if let Some(dir) = std::env::args().nth(1).filter(|a| a == "zoom") .and(std::env::args().nth(2)) {
        use scaled::Filter::*;
        zoom(&format!("{dir}/zoom72.png"), &[NnLarger, BilinLarger, BilinNearest, Blend, Snap], 72 * 16);
        zoom(&format!("{dir}/zoom64.png"), &[NnLarger, BilinLarger, BilinNearest, Blend, Snap], 64 * 16);
        return;
    }
    let out = std::env::args().nth(1).unwrap_or_else(|| ".".into());
    let full = Rect::new(0, 0, 480, 480);
    // Stills: rest states and mid-morph for each filter, and the comparison page.
    for (i, p) in demo::PARTS.iter().enumerate() {
        let mid = match p.kind {
            demo::Kind::Still => demo::View { filter: scaled::Filter::Snap, s: 0, moving: false, pace_us: 0 },
            demo::Kind::Fast(f) | demo::Kind::Slow(f) => demo::View { filter: f, s: 40000, moving: true, pace_us: 0 },
            demo::Kind::Tear(_) | demo::Kind::Geo(_) => demo::view(p, 250),
        };
        render_png(&format!("{out}/part{i}_mid.png"), &demo::screen(i, &mid, false, "npm test"), full);
    }
    for (n, s) in [("rest0", 0u32), ("rest1", 65536), ("q", 20000), ("late", 58000)] {
        let v = demo::View { filter: scaled::Filter::BilinLarger, s, moving: s != 0 && s != 65536, pace_us: 0 };
        render_png(&format!("{out}/bl_{n}.png"), &demo::screen(demo::N_TEAR + 2, &v, false, "npm test"), full);
    }
}
