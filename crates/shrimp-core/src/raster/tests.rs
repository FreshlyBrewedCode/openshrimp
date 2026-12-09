use super::*;
use crate::display::Radii;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

const WHITE: Color = Color(0xFFFFFF);
const ORANGE: Color = Color(0xFF6A3D);
const BLACK: Color = Color(0x000000);

fn px(x: i32, y: i32, w: i32, h: i32) -> PxRect {
    PxRect {
        x: x * 16,
        y: y * 16,
        w: w * 16,
        h: h * 16,
    }
}

fn fill(rect: PxRect, radii: Radii, color: Color, alpha: u8) -> Cmd {
    Cmd::Fill {
        rect,
        radii,
        color,
        alpha,
    }
}

fn text(x: i32, y: i32, size: i32, weight: u16, s: &str, color: Color) -> Cmd {
    let lh = size * 5 / 4;
    Cmd::Text(TextCmd {
        x,
        y,
        line_height: lh,
        w: crate::font::face(weight).place(s, size as f32, 0.0, |_, _| {}) as i32,
        size,
        weight,
        letter_spacing: 0.0,
        track: 0,
        color,
        alpha: 255,
        text: String::from(s),
    })
}

/// The whole screen drawn in one go.
fn frame(list: &DisplayList, opts: &Options) -> Vec<u16> {
    let a = Area::screen();
    let mut buf = vec![0u16; a.pixels()];
    draw(list, a, &mut buf, opts);
    buf
}

/// The whole screen drawn strip by strip.
fn by_strips(list: &DisplayList, strips: impl Iterator<Item = Area>) -> Vec<u16> {
    let s = Area::screen();
    let mut out = vec![0xAAAAu16; s.pixels()];
    let mut buf = vec![0u16; s.pixels()];
    for a in strips {
        draw(list, a, &mut buf, &Options::default());
        for y in 0..a.h {
            let row = &buf[(y * a.w) as usize..((y + 1) * a.w) as usize];
            let at = ((a.y + y) * s.w + a.x) as usize;
            out[at..at + a.w as usize].copy_from_slice(row);
        }
    }
    out
}

fn at(buf: &[u16], x: i32, y: i32) -> Color {
    from_wire(buf[(y * 480 + x) as usize])
}

fn lum(c: Color) -> u32 {
    c.r() as u32 + c.g() as u32 + c.b() as u32
}

/// A small scene with everything the rasterizer draws.
fn scene() -> DisplayList {
    let screen = px(0, 0, 480, 480);
    let pane = px(0, 242, 480, 238);
    DisplayList {
        cmds: vec![
            Cmd::Clip {
                rect: screen,
                radii: [92 * 16; 4],
            },
            fill(screen, [0; 4], BLACK, 255),
            Cmd::Clip {
                rect: pane,
                radii: [0, 0, 92 * 16, 92 * 16],
            },
            fill(pane, [0, 0, 92 * 16, 92 * 16], ORANGE, 255),
            text(60 * 16, 260 * 16, 30 * 16, 600, "fix-auth", BLACK),
            text(
                60 * 16 + 5,
                300 * 16 + 3,
                41 * 16 + 8,
                700,
                "Run migration?",
                BLACK,
            ),
            Cmd::Stroke {
                rect: px(60, 380, 170, 92),
                radius: 46 * 16,
                width: 4 * 16,
                color: BLACK,
                alpha: 255,
            },
            fill(px(250, 380, 170, 92), [46 * 16; 4], BLACK, 200),
            Cmd::Unclip,
            Cmd::Glyph {
                glyph: GlyphId::KindTimer,
                rect: PxRect {
                    x: 60 * 16 + 7,
                    y: 70 * 16,
                    w: 152 * 16,
                    h: 152 * 16,
                },
                colors: [WHITE, BLACK, BLACK],
                alpha: 255,
            },
            text(240 * 16, 120 * 16, 120 * 16, 700, "12:40", WHITE),
            Cmd::Unclip,
        ],
    }
}

#[test]
fn colours_go_out_in_wire_order() {
    assert_eq!(rgb565(WHITE), 0xFFFF);
    // 0xFF6A3D: 31, 26.1, 7.4 levels, rounded.
    assert_eq!(u16::from_be(rgb565(ORANGE)), (31 << 11) | (26 << 5) | 7);
    // Warm white stays warm: blue below red.
    let w = from_wire(rgb565(Color(0xF4EFE8)));
    assert!(w.b() < w.r(), "{w:?}");
    assert_eq!(from_wire(rgb565(WHITE)), WHITE);
    assert_eq!(from_wire(rgb565(BLACK)), BLACK);
}

#[test]
fn any_rectangle_draws_the_same_pixels() {
    let list = scene();
    let whole = frame(&list, &Options::default());
    let s = Area::screen();
    for (what, strips) in [
        ("columns of 32", by_strips(&list, s.columns(32))),
        ("columns of 7", by_strips(&list, s.columns(7))),
        ("bands of 32", by_strips(&list, s.bands(32))),
        (
            "odd rectangles",
            by_strips(
                &list,
                s.bands(61)
                    .flat_map(|b| b.columns(53))
                    .collect::<Vec<_>>()
                    .into_iter(),
            ),
        ),
    ] {
        let diff = whole.iter().zip(&strips).filter(|(a, b)| a != b).count();
        assert_eq!(diff, 0, "{what}: {diff} pixels differ");
    }
}

#[test]
fn columns_run_right_to_left_and_cover_the_screen() {
    let s = Area::screen();
    let cols: Vec<Area> = s.columns(32).collect();
    assert_eq!(cols.len(), 15);
    assert_eq!(cols[0].x, 448);
    assert_eq!(cols[14].x, 0);
    assert!(cols.windows(2).all(|p| p[1].x + p[1].w == p[0].x));
    let odd: Vec<Area> = s.columns(100).collect();
    assert_eq!(odd.last().unwrap().w, 80);
    assert_eq!(s.bands(32).map(|b| b.h).sum::<i32>(), 480);
}

#[test]
fn the_screen_corner_is_round_and_smooth() {
    let screen = px(0, 0, 480, 480);
    let list = DisplayList {
        cmds: vec![
            Cmd::Clip {
                rect: screen,
                radii: [92 * 16; 4],
            },
            fill(screen, [0; 4], WHITE, 255),
            Cmd::Unclip,
        ],
    };
    let buf = frame(&list, &Options::default());
    assert_eq!(at(&buf, 0, 0), BLACK);
    assert_eq!(at(&buf, 479, 479), BLACK);
    assert_eq!(at(&buf, 240, 0), WHITE);
    assert_eq!(at(&buf, 0, 240), WHITE);
    assert_eq!(at(&buf, 92, 92), WHITE);
    // The four corners mirror each other.
    for (x, y) in [(27, 27), (10, 50), (50, 10), (3, 70)] {
        let c = at(&buf, x, y);
        assert_eq!(c, at(&buf, 479 - x, y));
        assert_eq!(c, at(&buf, x, 479 - y));
        assert_eq!(c, at(&buf, 479 - x, 479 - y));
    }
    // Along a row through the corner, the ramp from black to white is monotonic and short.
    let row: Vec<u32> = (0..60).map(|x| lum(at(&buf, x, 10))).collect();
    assert!(row.windows(2).all(|p| p[0] <= p[1]));
    let partial = row.iter().filter(|&&l| l > 0 && l < 765).count();
    assert!((1..=3).contains(&partial), "{partial} edge pixels");
}

#[test]
fn clips_cut_what_is_inside_them() {
    let list = DisplayList {
        cmds: vec![
            Cmd::Clip {
                rect: px(100, 100, 50, 50),
                radii: [0; 4],
            },
            fill(px(0, 0, 480, 480), [0; 4], WHITE, 255),
            Cmd::Clip {
                rect: px(120, 120, 100, 100),
                radii: [0; 4],
            },
            fill(px(0, 0, 480, 480), [0; 4], ORANGE, 255),
            Cmd::Unclip,
            Cmd::Unclip,
            fill(px(300, 300, 10, 10), [0; 4], WHITE, 255),
        ],
    };
    let buf = frame(&list, &Options::default());
    assert_eq!(at(&buf, 99, 120), BLACK);
    assert_eq!(at(&buf, 100, 100), WHITE);
    assert_eq!(at(&buf, 149, 110), WHITE);
    assert_eq!(at(&buf, 150, 110), BLACK);
    // The inner clip is cut by the outer one.
    assert_eq!(from_wire(rgb565(ORANGE)), at(&buf, 130, 130));
    assert_eq!(at(&buf, 160, 130), BLACK);
    // After both are closed, drawing is free again.
    assert_eq!(at(&buf, 305, 305), WHITE);
    let ink = buf.iter().filter(|p| **p != 0).count();
    assert_eq!(ink, 50 * 50 + 100);
}

#[test]
fn a_fill_of_the_clips_own_shape_is_not_anti_aliased_twice() {
    // A pane's surface fills exactly its clip: its corner edge must be as bright as without
    // the clip, not coverage squared.
    let pane = px(0, 0, 200, 200);
    let r = [46 * 16; 4];
    let clipped = DisplayList {
        cmds: vec![
            Cmd::Clip {
                rect: pane,
                radii: r,
            },
            fill(pane, r, WHITE, 255),
            Cmd::Unclip,
        ],
    };
    let plain = DisplayList {
        cmds: vec![fill(pane, r, WHITE, 255)],
    };
    assert_eq!(
        frame(&clipped, &Options::default()),
        frame(&plain, &Options::default())
    );
}

#[test]
fn opacity_blends_onto_what_is_there() {
    let list = DisplayList {
        cmds: vec![
            fill(px(0, 0, 10, 10), [0; 4], WHITE, 128),
            fill(px(10, 0, 10, 10), [0; 4], WHITE, 0),
            fill(px(20, 0, 10, 10), [0; 4], ORANGE, 255),
            fill(px(20, 0, 10, 10), [0; 4], BLACK, 64),
        ],
    };
    let buf = frame(&list, &Options::default());
    let half = at(&buf, 5, 5);
    assert!((120..=136).contains(&half.r()), "{half:?}");
    assert_eq!(at(&buf, 15, 5), BLACK);
    let dimmed = at(&buf, 25, 5);
    assert!(dimmed.r() < 0xFF && dimmed.r() > 0xB0, "{dimmed:?}");
}

#[test]
fn a_fractional_edge_is_partly_covered() {
    let list = DisplayList {
        cmds: vec![fill(
            PxRect {
                x: 10 * 16 + 8,
                y: 0,
                w: 20 * 16,
                h: 16 * 4,
            },
            [0; 4],
            WHITE,
            255,
        )],
    };
    let buf = frame(&list, &Options::default());
    assert_eq!(at(&buf, 9, 1), BLACK);
    let l = at(&buf, 10, 1);
    let r = at(&buf, 30, 1);
    assert!((120..=136).contains(&l.r()), "{l:?}");
    assert_eq!(l, r);
    assert_eq!(at(&buf, 11, 1), WHITE);
}

#[test]
fn a_stroke_leaves_its_inside_alone() {
    let list = DisplayList {
        cmds: vec![Cmd::Stroke {
            rect: px(10, 10, 170, 92),
            radius: 46 * 16,
            width: 4 * 16,
            color: WHITE,
            alpha: 255,
        }],
    };
    let buf = frame(&list, &Options::default());
    assert_eq!(at(&buf, 95, 12), WHITE);
    assert_eq!(at(&buf, 95, 15), BLACK);
    assert_eq!(at(&buf, 95, 56), BLACK);
    assert_eq!(at(&buf, 11, 56), WHITE);
    assert_eq!(at(&buf, 15, 56), BLACK);
    assert_eq!(at(&buf, 10, 11), BLACK);
}

/// Total ink (sum of white levels) of a run drawn white on black.
fn ink(list: &DisplayList, opts: &Options) -> u64 {
    frame(list, opts)
        .iter()
        .map(|p| from_wire(*p).g() as u64)
        .sum()
}

#[test]
fn text_at_a_baked_size_is_the_baked_bitmap() {
    // One glyph at whole pixels: its pixels are the mask's coverage.
    let size = 30 * 16;
    let list = DisplayList {
        cmds: vec![text(100 * 16, 100 * 16, size, 600, "H", WHITE)],
    };
    let buf = frame(&list, &Options::default());
    let font = baked::sizes_of(600).iter().find(|f| f.px == 30).unwrap();
    let m = font.mask('H').unwrap();
    let bytes = font.bytes(m);
    let t = match &list.cmds[0] {
        Cmd::Text(t) => t,
        _ => unreachable!(),
    };
    let base = (t.baseline256() + 128) >> 8;
    let (x0, y0) = (100 + m.x as i32, base + m.y as i32);
    let mut checked = 0;
    for y in 0..m.h as i32 {
        for x in 0..m.w as i32 {
            let want = baked::texel(&bytes[y as usize * m.stride()..], x as usize) as i32;
            let got = at(&buf, x0 + x, y0 + y).g() as i32;
            assert!((want - got).abs() <= 12, "{x},{y}: {want} {got}");
            checked += 1;
        }
    }
    assert!(checked > 100);
    // Nothing outside the mask.
    let total: usize = buf.iter().filter(|p| **p != 0).count();
    assert!(total <= (m.w * m.h) as usize);
}

#[test]
fn text_between_sizes_scales_smoothly() {
    // Ink grows with the size squared between two baked sizes, without jumps (spike #22's
    // brightness test, coarse).
    let mut last = 0.0;
    for tenth in 0..=10 {
        let size = 56 * 16 + tenth * 16 * 4 / 10 * 4; // 56 to 72 px
        let list = DisplayList {
            cmds: vec![text(40 * 16 + tenth, 200 * 16, size, 700, "Working", WHITE)],
        };
        let per = ink(&list, &Options::default()) as f64 / (size as f64 * size as f64);
        if tenth > 0 {
            let step = (per - last).abs() / last;
            assert!(step < 0.06, "size {}: {step}", size as f32 / 16.0);
        }
        last = per;
    }
    // Nearest neighbour draws about as much ink.
    let list = DisplayList {
        cmds: vec![text(40 * 16 + 3, 200 * 16, 66 * 16, 700, "Working", WHITE)],
    };
    let b = ink(&list, &Options::default()) as f64;
    let n = ink(
        &list,
        &Options {
            filter: Filter::Nearest,
        },
    ) as f64;
    assert!((b - n).abs() / b < 0.08, "{b} {n}");
}

#[test]
fn a_character_the_big_size_lacks_comes_from_a_smaller_one() {
    // From 64 px a size carries ASCII and a few marks (and from 160 px only what numbers and
    // times use; no size of catalog version 2 is that large): an "é" at the value's 144 px comes
    // from a smaller size that has every character of the face.
    let big = baked::sizes_of(700).last().unwrap();
    assert!(big.mask('é').is_none() && big.mask('C').is_some());
    assert!(baked::sizes_of(700).iter().any(|f| f.mask('é').is_some()));
    let size = big.px as i32 * 16;
    let list = DisplayList {
        cmds: vec![text(20 * 16, 100 * 16, size, 700, "Café", WHITE)],
    };
    // It is drawn (scaled up), about as wide as the layout measured.
    let buf = frame(&list, &Options::default());
    let cols: Vec<i32> = (0..480)
        .filter(|&x| (0..480).any(|y| at(&buf, x, y) != BLACK))
        .collect();
    let w = match &list.cmds[0] {
        Cmd::Text(t) => t.w >> 4,
        _ => unreachable!(),
    };
    let drawn = cols.last().unwrap() - cols.first().unwrap();
    assert!((drawn - w).abs() < w / 8, "{drawn} against {w}");
}

#[test]
fn glyphs_fill_their_box() {
    let list = DisplayList {
        // The badge's ring is a disc the size of its box: all three roles white, a white disc.
        cmds: vec![Cmd::Glyph {
            glyph: GlyphId::BadgeCheck,
            rect: px(100, 100, 60, 60),
            colors: [WHITE, WHITE, WHITE],
            alpha: 255,
        }],
    };
    let buf = frame(&list, &Options::default());
    assert_eq!(at(&buf, 130, 130), WHITE);
    assert_eq!(at(&buf, 130, 101), WHITE);
    assert_eq!(at(&buf, 100, 100), BLACK);
    assert_eq!(at(&buf, 130, 98), BLACK);
    // About the disc's area.
    let area = buf
        .iter()
        .map(|p| from_wire(*p).g() as f64 / 255.0)
        .sum::<f64>();
    let want = core::f64::consts::PI * 30.0 * 30.0;
    assert!((area - want).abs() / want < 0.03, "{area} {want}");
}

#[test]
fn a_pixel_run_fills_whatever_its_start_and_length() {
    let mut buf = [0u16; 64];
    for start in 0..4 {
        for len in [0, 1, 2, 3, 7, 16, 17, 33, 60] {
            if start + len > buf.len() {
                continue;
            }
            buf.fill(0);
            fill_px(&mut buf[start..start + len], 0xA55A);
            for (i, p) in buf.iter().enumerate() {
                let inside = i >= start && i < start + len;
                assert_eq!(
                    *p,
                    if inside { 0xA55A } else { 0 },
                    "start {start} len {len} at {i}"
                );
            }
        }
    }
}

#[test]
fn a_blended_run_is_each_pixel_blended() {
    let mut seed = 0x1234_5678u32;
    let mut px: Vec<u16> = (0..500)
        .map(|i| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            // Runs of equal pixels and single ones.
            if i % 7 < 4 {
                0x1234
            } else {
                seed as u16
            }
        })
        .collect();
    for a in [8, 100, 200, 255] {
        let want: Vec<u16> = px.iter().map(|p| blend(*p, 0xF81F, a)).collect();
        let mut got = px.clone();
        let computed = blend_run(&mut got, 0xF81F, a);
        assert_eq!(got, want);
        assert!(computed < px.len() as u32);
    }
    px.clear();
    assert_eq!(blend_run(&mut px, 0, 100), 0);
}

#[test]
fn drawing_in_motion_leaves_out_only_what_is_fainter_than_the_floor() {
    let text = |alpha: u8, y: i32| match text(40 * 16, y * 16, 88 * 16, 700, "Fixing", WHITE) {
        Cmd::Text(t) => Cmd::Text(TextCmd { alpha, ..t }),
        _ => unreachable!(),
    };
    let fill = |alpha: u8| Cmd::Fill {
        rect: PxRect {
            x: 16 * 16,
            y: 300 * 16,
            w: 200 * 16,
            h: 60 * 16,
        },
        radii: [30 * 16; 4],
        color: Color(0xFF6A3D),
        alpha,
    };
    let faint = FADE_FLOOR - 1;
    let all = DisplayList {
        cmds: vec![
            text(255, 40),
            text(faint, 140),
            text(FADE_FLOOR, 220),
            fill(faint),
            fill(200),
        ],
    };
    let kept = DisplayList {
        cmds: vec![text(255, 40), text(FADE_FLOOR, 220), fill(200)],
    };
    let area = Area::screen();
    let (mut a, mut b) = (vec![0u16; area.pixels()], vec![0u16; area.pixels()]);
    draw_moving(&all, area, &mut a, &Options::default());
    draw(&kept, area, &mut b, &Options::default());
    assert!(a == b);
    draw(&all, area, &mut b, &Options::default());
    assert!(a != b, "the faint draws show in `draw`");
}
