//! Every shared scenario's scenes composed into display lists with the baked font metrics:
//! snapshots (`tests/snapshots/scenes/`), the size of a list, strips, and ticking time values.

mod common;

use common::*;
use shrimp_core::display::{compose, Cmd, DisplayList, PxRect};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::{frame_of, interpolate, transition_ms};
use shrimp_core::layout::{layout, Draw, Pane, Part};
use shrimp_core::widget::Widget;
use std::collections::BTreeMap;

fn list_of(sc: &serde_json::Value) -> (DisplayList, BTreeMap<String, Widget>) {
    let widgets = widgets_of(sc);
    let frame = frame_of(&scene_of(&sc["scene"]));
    let now = sc["now"].as_i64().unwrap();
    let list = compose(&frame, &|id| widgets.get(id), now, &FontMeasure);
    (list, widgets)
}

#[test]
#[ignore = "headline: the core follows in #68"]
fn scenes_compose_into_small_display_lists() {
    for (id, fx) in fixtures() {
        let mut out = String::new();
        for (i, sc) in fx["scenes"].as_array().unwrap().iter().enumerate() {
            let (list, _) = list_of(sc);
            // A full screen is tens of commands, and the clips balance.
            assert!(
                list.cmds.len() < 100,
                "{id} scene {i}: {} commands",
                list.cmds.len()
            );
            let opens = list
                .cmds
                .iter()
                .filter(|c| matches!(c, Cmd::Clip { .. }))
                .count();
            let closes = list
                .cmds
                .iter()
                .filter(|c| matches!(c, Cmd::Unclip))
                .count();
            assert_eq!(opens, closes, "{id} scene {i}");
            out += &format!("== scene {i} at {} ms\n{list}", sc["at"]);
        }
        snapshot(&format!("scenes/{id}"), &out);
    }
}

#[test]
fn a_full_screen_of_agents_is_a_few_kilobytes() {
    let fx = &fixtures()["agents-and-timer"];
    let mut most = 0;
    for sc in fx["scenes"].as_array().unwrap() {
        let (list, _) = list_of(sc);
        let bytes: usize = list
            .cmds
            .iter()
            .map(|c| {
                std::mem::size_of::<Cmd>()
                    + match c {
                        Cmd::Text(t) => t.text.capacity(),
                        _ => 0,
                    }
            })
            .sum();
        most = most.max(bytes);
    }
    assert!(most < 8 * 1024, "{most} bytes");
}

#[test]
fn a_strip_gets_only_what_touches_it() {
    let fx = &fixtures()["agents-and-timer"];
    let sc = fx["scenes"].as_array().unwrap().last().unwrap();
    let (list, _) = list_of(sc);
    let screen = PxRect::screen();
    // Column strips, right to left, as the C6 writes them.
    let strip_w = 16 * 16;
    let mut x = screen.w - strip_w;
    let mut drawn = 0;
    while x >= 0 {
        let strip = PxRect {
            x,
            y: 0,
            w: strip_w,
            h: screen.h,
        };
        let cmds: Vec<&Cmd> = list.touching(&strip).collect();
        drawn += cmds
            .iter()
            .filter(|c| !matches!(c, Cmd::Clip { .. } | Cmd::Unclip))
            .count();
        for c in &cmds {
            if let Some(b) = c.bounds() {
                assert!(b.intersects(&strip) || matches!(c, Cmd::Clip { .. }));
            }
        }
        x -= strip_w;
    }
    let total = list
        .cmds
        .iter()
        .filter(|c| !matches!(c, Cmd::Clip { .. } | Cmd::Unclip))
        .count();
    assert!(drawn >= total, "every command reaches some strip");
}

#[test]
fn a_ticking_value_keeps_its_layout_for_the_whole_range() {
    let fx = &fixtures()["agents-and-timer"];
    let sc = &fx["scenes"][0];
    let widgets = widgets_of(sc);
    let frame = frame_of(&scene_of(&sc["scene"]));
    let start = sc["now"].as_i64().unwrap();
    for p in &frame.panes {
        let w = &widgets[&p.widget];
        let pane = Pane {
            size: p.rect.size(),
            corners: p.content_corners(),
            surface: Some(p.surface),
            step: None,
            answer: None,
        };
        let geometry = |now: i64| {
            let l = layout(w, &pane, now, &FontMeasure);
            let mut g: Vec<String> = l
                .draws
                .iter()
                // A progress bar's fill moves with time, as it should.
                .filter(|d| d.key.part != Part::Fill)
                .map(|d| match &d.draw {
                    // Text keeps its line and size; a time's digits (its text, width and,
                    // aligned right or centred, its x) tick. Everything else stays put.
                    Draw::Text(t) => {
                        format!("{:?} {} {} {}", d.key, t.y, t.size, t.line_height)
                    }
                    other => format!("{:?} {other:?}", d.key),
                })
                .collect();
            g.push(format!("{:?}", l.shown));
            g
        };
        // Every second of a minute (a countdown stays in its range: 12:40 to 11:41).
        let first = geometry(start);
        for s in 1..60 {
            assert_eq!(geometry(start + s * 1000), first, "{} at +{s}s", p.widget);
        }
        let ticks = w.next_change(start);
        if let Some(t) = ticks {
            assert!(t > start && t <= start + 1000);
        }
    }
}

#[test]
fn a_surface_fade_is_one_fill_of_the_mixed_colour() {
    let fx = &fixtures()["agents-and-timer"];
    let scenes = fx["scenes"].as_array().unwrap();
    // Find a transition where an opaque pane changes surface.
    for pair in scenes.windows(2) {
        let a = frame_of(&scene_of(&pair[0]["scene"]));
        let b = frame_of(&scene_of(&pair[1]["scene"]));
        let mid = interpolate(&a, &b, 0.3, transition_ms(&a, &b));
        let Some(p) = mid
            .panes
            .iter()
            .find(|p| p.from.is_some() && p.mix > 0.0 && p.mix < 1.0 && p.opacity >= 1.0)
        else {
            continue;
        };
        let widgets = widgets_of(&pair[1]);
        let list = compose(
            &mid,
            &|id| widgets.get(id),
            pair[1]["now"].as_i64().unwrap(),
            &FontMeasure,
        );
        let from = p.from.unwrap().colors().background;
        let to = p.surface.colors().background;
        // The new surface over the old at the fade's alpha paints the mixed colour: one opaque
        // fill of it (an alpha fill of a whole pane is costly on the device).
        let mixed = from.mix(to, (p.mix * 255.0).round() / 255.0);
        let fills: Vec<(u32, u8)> = list
            .cmds
            .iter()
            .filter_map(|c| match c {
                Cmd::Fill { color, alpha, .. } => Some((color.0, *alpha)),
                _ => None,
            })
            .collect();
        assert!(fills.contains(&(mixed.0, 255)), "{fills:?}");
        assert!(
            !fills.iter().any(|(c, a)| *c == to.0 && *a < 255),
            "{fills:?}"
        );
        return;
    }
    panic!("no surface fade in agents-and-timer");
}

#[test]
fn cached_layouts_compose_the_same_frames() {
    use shrimp_core::display::{compose_cached, LayoutCache};
    for (id, fx) in fixtures() {
        let scenes = fx["scenes"].as_array().unwrap();
        let mut cache = LayoutCache::default();
        for pair in scenes.windows(2) {
            // Both ends' widgets: the later scene's win where both have one.
            let mut widgets = widgets_of(&pair[0]);
            widgets.extend(widgets_of(&pair[1]));
            let (a, b) = (
                frame_of(&scene_of(&pair[0]["scene"])),
                frame_of(&scene_of(&pair[1]["scene"])),
            );
            let ms = transition_ms(&a, &b);
            let now = pair[1]["now"].as_i64().unwrap();
            cache.clear(); // the widgets changed
            for i in 0..=30 {
                let f = interpolate(&a, &b, i as f32 / 30.0, ms);
                // Time moves on through the move, a second every ten frames: a ticking value is
                // laid out again. (Within a tick the cache keeps a `$progress` bar where it was,
                // as the device does between its redraws.)
                let t = now + (i / 10) * 1000;
                let plain = compose(&f, &|id| widgets.get(id), t, &FontMeasure);
                let cached = compose_cached(
                    &f,
                    &|id| widgets.get(id),
                    &|_| None,
                    t,
                    &FontMeasure,
                    &mut cache,
                );
                assert_eq!(plain, cached, "{id}, frame {i}");
                assert!(cache.len() <= LayoutCache::MAX);
            }
        }
    }
}
