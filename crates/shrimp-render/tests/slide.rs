//! The shelf's slide (#328) in pixels: at every moment of a move the screen is the shelf's picture,
//! shifted, left of its edge, and the resting picture of what is under it right of it. So there
//! is no hole, nothing under the shelf jumps, and the panes' covered parts may go undrawn.

use shrimp_core::display::compose;
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::{interpolate, Frame};
use shrimp_core::raster::Options;
use shrimp_core::shelf::SHELF_WIDGET;
use shrimp_render::*;

const W: usize = 480;

fn moves() -> (Step, Step) {
    let shelf = scenario("shelf")
        .into_iter()
        .find(|s| s.frame.panes.iter().any(|p| p.widget == SHELF_WIDGET))
        .expect("a scene with the shelf open");
    let mut under = scenario("agents-and-timer")
        .into_iter()
        .find(|s| s.frame.panes.len() == 3 && s.frame.panes.iter().all(|p| p.peek.is_none()))
        .expect("three panes");
    under.now = shelf.now;
    (under, shelf)
}

#[test]
fn the_shelf_slides_over_a_picture_that_stands_still() {
    let (under, shelf) = moves();
    let draw = |f: &Frame| {
        let widget = |id: &str| under.widgets.get(id).or(shelf.widgets.get(id));
        let l = compose(f, &widget, under.now, &FontMeasure);
        render(&l, Cut::Columns(48), &Options::default())
    };
    let (below, over) = (draw(&under.frame), draw(&shelf.frame));
    let check = |f: &Frame, what: &str| {
        let x = f
            .panes
            .iter()
            .find(|p| p.widget == SHELF_WIDGET)
            .unwrap()
            .rect
            .x;
        let edge = (x * 2.0) + W as f32;
        let px = draw(f);
        for (i, p) in px.iter().enumerate() {
            let col = i % W;
            if col as f32 >= edge + 1.0 {
                assert_eq!(*p, below[i], "{what}: under the shelf at {col}, {}", i / W);
            }
        }
        // The shelf's own text, shifted: as much light on its part as there is in its picture
        // (a shift between two pixels spreads it, so whole rows are compared, loosely).
        let lit = |px: &[u16], from: usize, to: usize| {
            (0..px.len())
                .filter(|i| (from..to).contains(&(i % W)) && px[*i] != 0)
                .count() as f32
        };
        let cols = edge as usize;
        let (got, want) = (lit(&px, 0, cols.saturating_sub(1)), lit(&over, W - cols, W));
        assert!(
            (got - want).abs() <= want * 0.35 + 400.0,
            "{what}: {got} lit, {want} in the shelf"
        );
        x
    };
    let mut last = -240.0;
    for i in 1..20 {
        let t = i as f32 / 20.0;
        let x = check(&interpolate(&under.frame, &shelf.frame, t, 960), "opening");
        assert!(x >= last, "to the right");
        last = x;
        check(&interpolate(&shelf.frame, &under.frame, t, 960), "closing");
        // Turned round on the way, from either side.
        for (a, b) in [(&under.frame, &shelf.frame), (&shelf.frame, &under.frame)] {
            let mid = interpolate(a, b, 0.4, 960);
            let from = check(&mid, "mid-way");
            assert!((check(&interpolate(&mid, a, 0.0, 960), "turned") - from).abs() < 0.01);
            check(&interpolate(&mid, a, t, 960), "turned");
        }
    }
}
