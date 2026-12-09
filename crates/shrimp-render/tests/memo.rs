//! `raster::draw_in` remembers corner insets across strips and frames (a `Memo`, as the
//! firmware keeps one): it must draw **exactly** what `draw` draws, and with `moving` exactly
//! what `draw_moving` draws. Every scene of every scenario and every morph frame of its moves
//! (t = k/8, `all` and `crisp`, nearest), plus the board's moves of the C6 estimate, in the
//! firmware's 48-column strips, one memo throughout.

use shrimp_core::display::DisplayList;
use shrimp_core::morph::{Options as MorphOptions, Scope};
use shrimp_core::raster::{draw, draw_in, draw_moving, Area, Filter, Memo, Options};
use shrimp_render::*;

/// Draws `list` both ways, strip by strip, and fails on the first pixel that differs.
fn same(list: &DisplayList, opts: &Options, memo: &Memo, what: &str) {
    let strip_px = (48 * Area::screen().h) as usize;
    let (mut a, mut b) = (vec![0u16; strip_px], vec![0u16; strip_px]);
    for moving in [false, true] {
        for area in Area::screen().columns(48) {
            if moving {
                draw_moving(list, area, &mut a, opts);
            } else {
                draw(list, area, &mut a, opts);
            }
            draw_in(list, area, &mut b, opts, moving, memo);
            let n = area.pixels();
            assert!(
                a[..n] == b[..n],
                "{what}: strip at x {} differs (moving: {moving})",
                area.x
            );
        }
    }
}

/// Every morph frame (t = k/8) of the move from `a` to `b`, `all` and `crisp`, nearest.
fn morph_frames(a: &Step, b: &Step, memo: &Memo, name: &str) {
    let nn = Options {
        filter: Filter::Nearest,
    };
    for scope in [Scope::All, Scope::Crisp] {
        let mut m = morph(a, b, MorphOptions { scope });
        for k in 1..8 {
            let t = k as f32 / 8.0;
            same(
                &morph_at(&mut m, a, b, t),
                &nn,
                memo,
                &format!("{name} t {t}"),
            );
        }
    }
}

#[test]
fn drawing_with_a_memo_draws_the_same_pixels() {
    let memo = Memo::default();
    for id in scenario_ids() {
        let steps = scenario(&id);
        for (i, s) in steps.iter().enumerate() {
            same(&s.list(), &Options::default(), &memo, &format!("{id} {i}"));
        }
        for (i, w) in steps.windows(2).enumerate() {
            morph_frames(&w[0], &w[1], &memo, &format!("{id} {i}"));
        }
    }
    for (name, a, b) in shrimp_render::c6::board_moves() {
        same(&a.list(), &Options::default(), &memo, name);
        morph_frames(&a, &b, &memo, name);
    }
}
