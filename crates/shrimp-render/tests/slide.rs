//! The shelf's slide (#328) in pixels: at every moment of a move the screen is the shelf's picture,
//! shifted, left of its edge, and the resting picture of what is under it right of it. So there
//! is no hole, nothing under the shelf jumps, and the panes' covered parts may go undrawn.

use std::collections::BTreeMap;

use shrimp_core::display::{compose, LayoutCache};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::{interpolate, separators_of, transition_ms, Frame, FramePane, Rect};
use shrimp_core::morph::Morph;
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

/// Whether pixel `i` is on the rounded rim of the screen's corners (radius 46 units): two
/// surfaces on top of each other blend there twice, so a skipped one leaves a slightly darker rim.
fn on_the_rim(i: usize) -> bool {
    let r = 92.0;
    let from_center = |v: usize| (r - v.min(W - 1 - v) as f32 - 0.5).max(0.0);
    let (dx, dy) = (from_center(i % W), from_center(i / W));
    dx > 0.0 && dy > 0.0 && (dx.hypot(dy) - r).abs() < 1.5
}

/// How many pixels of two pictures differ by more than `by` in a channel (of 255), the corners'
/// rim left out.
fn differ(a: &[u16], b: &[u16], by: u8) -> usize {
    let far = |i: usize| {
        let (p, q) = (rgb(&a[i..=i]), rgb(&b[i..=i]));
        p.iter().zip(&q).any(|(p, q)| p.abs_diff(*q) > by)
    };
    let wrong = |i: &usize| a[*i] != b[*i] && !on_the_rim(*i) && far(*i);
    (0..a.len()).filter(wrong).count()
}

/// The moves of `shelf-question` (a question that is a pane under the shelf and a peek over it),
/// each interrupted by the next scene and that one by the next again, drawn as the device draws
/// them: what is skipped under the shelf never shows, no part of the screen is left uncovered, the
/// shelf is on top of everything but the question's strip, and a move starts from the picture it
/// interrupted.
#[test]
fn an_interrupted_slide_hides_only_what_the_shelf_covers() {
    let mut steps = scenario("shelf-question");
    // A scene of the fixture has the widgets on screen only, the device all of them (and one that
    // is gone while a frame still shows it): what a scene lacks is as it last was.
    let mut known = BTreeMap::new();
    for s in &mut steps {
        known.extend(s.widgets.clone());
        s.widgets.clone_from(&known);
    }
    let is_shelf = |p: &FramePane| p.widget == SHELF_WIDGET;
    let (mut drawn, mut skipped) = (0, 0);
    for (i, w) in steps.windows(4).enumerate() {
        if !w.iter().any(|s| s.frame.panes.iter().any(is_shelf)) {
            continue;
        }
        for (first, second) in [
            (0.1, 0.5),
            (0.3, 0.3),
            (0.4, 0.3),
            (0.45, 0.8),
            (0.7, 0.45),
            (0.95, 0.1),
        ] {
            let mut from = w[0].frame.clone();
            let mut snapshot = None;
            let mut last: Option<Vec<u16>> = None;
            for (j, until) in [(1, first), (2, second), (3, 1.0)] {
                let (a, b) = (&w[j - 1], &w[j]);
                let ms = transition_ms(&from, &b.frame);
                let mut m = Morph::new(
                    from.clone(),
                    b.frame.clone(),
                    ms,
                    a,
                    b,
                    b.now,
                    &FontMeasure,
                    Default::default(),
                    snapshot.take(),
                );
                for k in 0..=5 {
                    let t = until * k as f32 / 5.0;
                    let f = m.frame_at(t);
                    let what = format!("scene {i}+{j}, interrupted at {first} and {second}, t{t}");
                    let mut draw = |f: &Frame| {
                        let mut cache = LayoutCache::default();
                        let l = m.compose(f, t, b.now, a, b, &FontMeasure, &mut cache);
                        (render(&l, Cut::Columns(48), &Options::default()), l)
                    };
                    // A hair of transparency: too little to show, and the shelf covers nothing.
                    let mut whole = f.clone();
                    for p in whole.panes.iter_mut().filter(|p| is_shelf(p)) {
                        p.opacity = 0.9999;
                    }
                    let ((px, list), (want, all)) = (draw(&f), draw(&whole));
                    let wrong = differ(&px, &want, 0);
                    assert_eq!(wrong, 0, "{what}: pixels differ from the unskipped draw");
                    drawn += 1;
                    skipped += usize::from(list != all);
                    if k == 0 && from.panes.iter().any(is_shelf) {
                        if let Some(last) = &last {
                            // A fade within a fade rounds its colours once more.
                            let jumped = differ(&px, last, 40);
                            assert_eq!(jumped, 0, "{what}: not the picture it interrupted");
                        }
                    }
                    if k == 5 {
                        last = Some(px);
                    }
                    let mut seps = separators_of(&f);
                    seps.retain(|r| r.h <= 2.5);
                    let rects = || f.panes.iter().map(|p| &p.rect).chain(&seps);
                    for (x, y) in (0..240 * 240).map(|n| (n % 240, n / 240)) {
                        let (x, y) = (x as f32 + 0.5, y as f32 + 0.5);
                        let on = |r: &Rect| {
                            x >= r.x - 1.0
                                && x <= r.x + r.w + 1.0
                                && y >= r.y - 1.0
                                && y <= r.y + r.h + 1.0
                        };
                        assert!(rects().any(on), "{what}: nothing at {x}, {y}");
                    }
                    if let Some(at) = f.panes.iter().position(is_shelf) {
                        assert_eq!(f.panes[at].rect.h, 240.0, "{what}");
                        let over = &f.panes[at + 1..];
                        assert!(
                            over.iter().all(|p| p.rect.h < 60.0),
                            "{what}: over the shelf"
                        );
                    }
                }
                from = m.frame_at(until);
                snapshot = Some(m.snapshot(&from, until));
            }
        }
    }
    assert!(
        drawn > 400 && skipped > 100,
        "{drawn} drawn, {skipped} with something skipped"
    );
}
