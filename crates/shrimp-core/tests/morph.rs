//! The content morph against the lab: for every transition of every shared scenario, at a few
//! moments, what each pane drawn as items shows (the lab's `movingContent` with content motion
//! `morph`, written by `packages/lab/src/core-fixtures.ts` with the estimate measure on both
//! sides): which items, in which order, at which opacity, and where each text line, rectangle
//! and glyph is drawn and how large.

mod common;

use common::*;
use serde_json::Value;
use shrimp_core::font::EstimateMeasure;
use shrimp_core::frame::{frame_of, transition_ms};
use shrimp_core::layout::{layout, Draw, Pane};
use shrimp_core::morph::{End, Item, Lookup, Morph, Options, Thing};
use shrimp_core::tokens::{motion, Color};

const EPS: f64 = 0.01;

fn close(a: f32, b: &Value) -> bool {
    (a as f64 - b.as_f64().unwrap()).abs() <= EPS
}

/// Colours within one step per channel (the lab mixes in f64, the core in f32).
fn color_close(c: Color, v: &Value) -> bool {
    let Some(s) = v.as_str() else { return false };
    let w = Color(u32::from_str_radix(s.trim_start_matches('#'), 16).unwrap());
    [(c.r(), w.r()), (c.g(), w.g()), (c.b(), w.b())]
        .iter()
        .all(|(a, b)| a.abs_diff(*b) <= 1)
}

/// The core's items in the fixture's shape: one entry per text line, rectangle or glyph.
fn flatten(items: &[Item]) -> Vec<(String, f32, Flat)> {
    let mut out = Vec::new();
    for it in items {
        let key = item_key(&it.key) + if it.pairs { "" } else { "~out" };
        match &it.thing {
            Thing::Text(_) => {
                for (i, (l, x, y, s)) in it.lines().enumerate() {
                    out.push((
                        format!("{key}@{i}"),
                        it.opacity,
                        Flat::Text {
                            x,
                            y,
                            size: l.size * s,
                            lh: l.line_height * s,
                            color: l.color,
                            text: l.text.clone(),
                        },
                    ));
                }
            }
            Thing::Shape(Draw::Rect {
                x,
                y,
                w,
                h,
                r,
                fill,
                ..
            }) => out.push((
                key,
                it.opacity,
                Flat::Rect {
                    x: *x,
                    y: *y,
                    w: *w,
                    h: *h,
                    r: *r,
                    fill: *fill,
                },
            )),
            Thing::Shape(Draw::Glyph {
                glyph,
                x,
                y,
                w,
                h,
                colors,
            }) => out.push((
                key,
                it.opacity,
                Flat::Glyph {
                    name: glyph.name().to_string(),
                    x: *x,
                    y: *y,
                    w: *w,
                    h: *h,
                    color: colors[0],
                },
            )),
            Thing::Shape(Draw::Text(_)) => unreachable!("text is a Thing::Text"),
        }
    }
    out
}

#[derive(Debug)]
enum Flat {
    Text {
        x: f32,
        y: f32,
        size: f32,
        lh: f32,
        color: Color,
        text: String,
    },
    Rect {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        r: f32,
        fill: Option<Color>,
    },
    Glyph {
        name: String,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        color: Color,
    },
}

fn matches(f: &Flat, w: &Value) -> bool {
    match f {
        Flat::Text {
            x,
            y,
            size,
            lh,
            color,
            text,
        } => {
            w["kind"] == "text"
                && close(*x, &w["x"])
                && close(*y, &w["y"])
                && close(*size, &w["size"])
                && close(*lh, &w["lh"])
                && color_close(*color, &w["color"])
                && w["text"] == text.as_str()
        }
        Flat::Rect {
            x,
            y,
            w: rw,
            h,
            r,
            fill,
        } => {
            w["kind"] == "rect"
                && close(*x, &w["x"])
                && close(*y, &w["y"])
                && close(*rw, &w["w"])
                && close(*h, &w["h"])
                && close(*r, &w["r"])
                && match fill {
                    Some(c) => color_close(*c, &w["fill"]),
                    None => w["fill"].is_null(),
                }
        }
        Flat::Glyph {
            name,
            x,
            y,
            w: gw,
            h,
            color,
        } => {
            w["kind"] == "glyph"
                && w["glyph"] == name.as_str()
                && close(*x, &w["x"])
                && close(*y, &w["y"])
                && close(*gw, &w["w"])
                && close(*h, &w["h"])
                && color_close(*color, &w["colors"][0])
        }
    }
}

#[test]
#[ignore = "headline: the core follows in #68"]
fn content_in_motion_matches_the_lab() {
    let mut errors = Vec::new();
    let (mut panes_checked, mut items_checked) = (0, 0);
    for (id, fx) in fixtures() {
        let scenes = fx["scenes"].as_array().unwrap();
        for tr in fx["transitions"].as_array().unwrap() {
            let (ia, ib) = (
                tr["from"].as_u64().unwrap() as usize,
                tr["to"].as_u64().unwrap() as usize,
            );
            let (sa, sb) = (&scenes[ia], &scenes[ib]);
            let (wa, wb) = (widgets_of(sa), widgets_of(sb));
            let (aa, ab) = (answers_of(sa, &wa), answers_of(sb, &wb));
            let a = frame_of(&scene_of(&sa["scene"]));
            let b = frame_of(&scene_of(&sb["scene"]));
            let same = sa["scene"] == sb["scene"];
            let ms = if same {
                motion::CONTENT_MS
            } else {
                transition_ms(&a, &b)
            };
            let before = Lookup {
                widget: &|w| wa.get(w),
                answer: &|w| aa.get(w).copied(),
            };
            let after = Lookup {
                widget: &|w| wb.get(w),
                answer: &|w| ab.get(w).copied(),
            };
            let now = sb["now"].as_i64().unwrap();
            let m = Morph::new(
                a,
                b,
                ms,
                &before,
                &after,
                now,
                &EstimateMeasure,
                Options::default(),
                None,
            );
            for f in tr["frames"].as_array().unwrap() {
                let t = f["t"].as_f64().unwrap() as f32;
                let at = format!("{id} {ia}→{ib} t{t}");
                let frame = m.frame_at(t);
                let want = f["content"].as_object().unwrap();
                let mut seen = Vec::new();
                for p in &frame.panes {
                    if p.rect.w < 0.5 || p.rect.h < 0.5 || seen.contains(&&p.widget) {
                        continue;
                    }
                    seen.push(&p.widget);
                    let items = m.items(p, t);
                    let lab = want.get(&p.widget);
                    let (items, lab) = match (items, lab) {
                        (None, None) => continue,
                        (Some(i), Some(l)) => (i, l.as_array().unwrap()),
                        // A pane that only shifts: the lab draws it as items, the core as its
                        // layout. The same draws in the same places (the lab paints matched
                        // shapes under the texts while moving, so the order is not compared).
                        (None, Some(l)) => {
                            let w = wb.get(&p.widget).or(wa.get(&p.widget)).unwrap();
                            let pane = Pane {
                                size: p.layout_size(),
                                corners: p.content_corners(),
                                surface: Some(p.surface),
                                step: None,
                                answer: ab.get(&p.widget).copied(),
                            };
                            let l0 = layout(w, &pane, now, &EstimateMeasure);
                            let size = p.layout_size();
                            let mut end = End::of_layout(&l0, w, size, size);
                            let (dx, dy) = ((p.rect.w - size.w) / 2.0, (p.rect.h - size.h) / 2.0);
                            for it in &mut end.items {
                                match &mut it.thing {
                                    Thing::Text(lines) => lines.iter_mut().for_each(|l| {
                                        l.x += dx;
                                        l.y += dy;
                                    }),
                                    Thing::Shape(d) => d.shift(dx, dy),
                                }
                            }
                            let mut core = flatten(&end.items);
                            let mut lab: Vec<&Value> = l.as_array().unwrap().iter().collect();
                            core.sort_by(|x, y| x.0.cmp(&y.0));
                            lab.sort_by_key(|v| v["key"].as_str().unwrap().to_string());
                            panes_checked += 1;
                            let same = core.len() == lab.len()
                                && core.iter().zip(&lab).all(|((k, o, f), w)| {
                                    w["key"] == k.as_str() && close(*o, &w["o"]) && matches(f, w)
                                });
                            if !same {
                                errors.push(format!(
                                    "{at} {}: at rest the core draws {core:?}\n  the lab's items: {lab:?}",
                                    p.widget
                                ));
                            }
                            continue;
                        }
                        (i, l) => {
                            errors.push(format!(
                                "{at} {}: the core morphs it: {}, the lab: {}",
                                p.widget,
                                i.is_some(),
                                l.is_some()
                            ));
                            continue;
                        }
                    };
                    panes_checked += 1;
                    let core = flatten(&items);
                    let keys: Vec<&str> = core.iter().map(|c| c.0.as_str()).collect();
                    let lab_keys: Vec<&str> =
                        lab.iter().map(|v| v["key"].as_str().unwrap()).collect();
                    if keys != lab_keys {
                        errors.push(format!(
                            "{at} {}: items {keys:?}\n  lab: {lab_keys:?}",
                            p.widget
                        ));
                        continue;
                    }
                    for ((key, o, flat), w) in core.iter().zip(lab) {
                        items_checked += 1;
                        if !close(*o, &w["o"]) || !matches(flat, w) {
                            errors.push(format!(
                                "{at} {} {key}: o{o} {flat:?}\n  lab: {w}",
                                p.widget
                            ));
                        }
                    }
                }
                for w in want.keys() {
                    if !seen.contains(&w) {
                        errors.push(format!("{at} {w}: the lab draws it, the core has no pane"));
                    }
                }
            }
        }
    }
    assert!(panes_checked > 50, "only {panes_checked} panes checked");
    assert!(items_checked > 500, "only {items_checked} items checked");
    assert!(
        errors.is_empty(),
        "{} differences from the lab ({panes_checked} panes, {items_checked} items):\n{}",
        errors.len(),
        errors
            .iter()
            .take(30)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}

// ---------------------------------------------------------------------------------------------
// Edge cases, with the baked font metrics

use shrimp_core::display::{compose_cached, Cmd, LayoutCache};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::Frame;
use shrimp_core::morph::{fade_in, fade_out, Content as _, Snapshot, FADE};
use shrimp_core::protocol::{HubMessage, Scene};
use shrimp_core::time::parse_timestamp;
use shrimp_core::widget::Widget;
use std::collections::BTreeMap;

fn widget(json: &str) -> Widget {
    match HubMessage::parse(json).unwrap() {
        HubMessage::Define(w) => w,
        m => panic!("{m:?}"),
    }
}

fn frame(json: &str) -> Frame {
    frame_of(&Scene::parse(json).unwrap())
}

const FOCUS_A: &str = r#"{"profile":"square-240","layout":"focus","panes":[
    {"widget":"a","size":"full","length":240,"surface":"black"}]}"#;
const SPLIT_AB: &str = r#"{"profile":"square-240","layout":"stack","direction":"vertical","panes":[
    {"widget":"a","size":"half","length":119,"surface":"black"},
    {"widget":"b","size":"half","length":119,"surface":"grey"}]}"#;
const ACCORDION_BA: &str = r#"{"profile":"square-240","layout":"accordion","direction":"vertical","panes":[
    {"widget":"b","size":"half","length":204,"surface":"grey","open":true},
    {"widget":"a","size":"strip","length":34,"surface":"black"}]}"#;

/// An agent: `status` the widget's (working, calm), `shrimp` the shrimp's state.
fn agent(status: &str, shrimp: &str, state: &str) -> Widget {
    widget(&format!(
        r#"{{"t":"define","id":"a","rev":0,"status":"{status}","elements":[
        {{"key":"state","type":"Value","props":{{"text":"{state}"}}}},
        {{"key":"name","type":"Label","props":{{"text":"openshrimp · core","short":"openshrimp"}}}},
        {{"key":"shrimp","type":"Shrimp","props":{{"state":"{shrimp}"}}}},
        {{"key":"detail","type":"Detail","props":{{"text":["cargo test",{{"$elapsed":"2026-12-04T17:58:10Z"}}]}}}}]}}"#
    ))
}

fn timer() -> Widget {
    widget(
        r#"{"t":"define","id":"b","rev":0,"status":"working","elements":[
        {"key":"label","type":"Label","props":{"text":"Pasta"}},
        {"key":"value","type":"Value","props":{"text":{"$countdown":"2026-12-04T18:12:40Z"}}},
        {"key":"bar","type":"Bar","props":{"value":0.4}}]}"#,
    )
}

fn now() -> i64 {
    parse_timestamp("2026-12-04T18:00:00Z").unwrap()
}

struct Map(BTreeMap<String, Widget>);

impl shrimp_core::morph::Content for Map {
    fn widget(&self, id: &str) -> Option<&Widget> {
        self.0.get(id)
    }
    fn answer(&self, _: &str) -> Option<shrimp_core::layout::Answer> {
        None
    }
}

fn map(ws: &[(&str, Widget)]) -> Map {
    Map(ws.iter().map(|(k, w)| (k.to_string(), w.clone())).collect())
}

fn morph(a: &str, b: &str, before: &Map, after: &Map, at: i64) -> Morph {
    let (fa, fb) = (frame(a), frame(b));
    let ms = transition_ms(&fa, &fb);
    Morph::new(
        fa,
        fb,
        ms,
        before,
        after,
        at,
        &FontMeasure,
        Options::default(),
        None,
    )
}

/// The items of pane `id` at `t`, and the pane's eased progress.
fn items_at(m: &Morph, id: &str, t: f32) -> (Vec<Item>, f32) {
    let f = m.frame_at(t);
    let p = f.panes.iter().find(|p| p.widget == id).unwrap();
    (m.items(p, t).expect("it morphs"), p.ends.unwrap().k)
}

fn find<'a>(items: &'a [Item], element: &str, pairs: bool) -> Option<&'a Item> {
    items
        .iter()
        .find(|i| i.key.element == element && i.pairs == pairs && matches!(i.thing, Thing::Text(_)))
}

#[test]
fn an_element_that_drops_out_fades_where_it_was() {
    let w = map(&[
        ("a", agent("working", "working", "Working")),
        ("b", timer()),
    ]);
    let m = morph(FOCUS_A, ACCORDION_BA, &w, &w, now());
    let (start, _) = items_at(&m, "a", 0.0);
    let (end, _) = items_at(&m, "a", 0.9999);
    // The detail line has a place in focus, not in a strip.
    assert!(find(&start, "detail", true).is_some());
    assert!(find(&end, "detail", true).is_none());
    let mut last = 1.0;
    for i in 1..20 {
        let t = i as f32 / 20.0;
        let (items, k) = items_at(&m, "a", t);
        let detail = find(&items, "detail", true);
        if k >= FADE {
            assert!(detail.is_none(), "t{t}: gone by FADE");
            continue;
        }
        let d = detail.unwrap_or_else(|| panic!("t{t}: still fading"));
        assert!((d.opacity - fade_out(k)).abs() < 1e-5);
        assert!(d.opacity <= last, "it only fades");
        last = d.opacity;
        // Drawn at its own size (no scaling), centred in the moving pane as its layout was.
        assert_eq!(d.scale, 1.0);
    }
}

#[test]
fn a_status_change_during_a_size_change_cross_fades_in_one_moving_box() {
    let before = map(&[
        ("a", agent("working", "working", "Working")),
        ("b", timer()),
    ]);
    let after = map(&[("a", agent("calm", "idle", "Done")), ("b", timer())]);
    let m = morph(FOCUS_A, SPLIT_AB, &before, &after, now());
    let mut both = 0;
    // (At the very ends the items are the two layouts as they are.)
    for i in 1..40 {
        let t = i as f32 / 40.0;
        let (items, k) = items_at(&m, "a", t);
        let old = find(&items, "state", false);
        let new = find(&items, "state", true);
        if let Some(o) = old {
            assert!(o.lines().all(|(l, ..)| l.text == "Working"));
            assert!((o.opacity - fade_out(k)).abs() < 1e-5);
        }
        if let Some(n) = new {
            assert!(n.lines().all(|(l, ..)| l.text == "Done"));
            assert!((n.opacity - fade_in(k)).abs() < 1e-5);
        }
        if let (Some(o), Some(n)) = (old, new) {
            both += 1;
            // One box: both versions scale about the same moving anchor to the same size.
            assert_eq!(o.origin, n.origin);
            let size = |it: &Item| it.lines().next().map(|(l, _, _, s)| l.size * s).unwrap();
            assert!((size(o) - size(n)).abs() < 1e-3, "{} {}", size(o), size(n));
        }
        // "Working" and "Done" do not mostly agree: they take turns, never both opaque.
        assert!(old.map_or(0.0, |o| o.opacity) + new.map_or(0.0, |n| n.opacity) <= 1.0 + 1e-5);
        assert!(
            old.is_some() || new.is_some(),
            "t{t}: the value is never missing"
        );
    }
    assert!(both > 0, "they overlap a little around the middle");
}

#[test]
fn a_ticking_time_keeps_its_place_during_a_move() {
    let w = map(&[
        ("a", agent("working", "working", "Working")),
        ("b", timer()),
    ]);
    // The countdown ticks 100 ms into the move (a whole second then).
    let start = now() - 100;
    let mut m = morph(SPLIT_AB, ACCORDION_BA, &w, &w, start);
    let ms = m.ms as f32;
    let (t1, t2) = (90.0 / ms, 110.0 / ms);
    let mut cache = LayoutCache::default();
    let mut value_line = |t: f32, at: i64| {
        let f = m.frame_at(t);
        let list = m.compose(&f, t, at, &w, &w, &FontMeasure, &mut cache);
        let b = f.panes.iter().find(|p| p.widget == "b").unwrap();
        let items = m.items(b, t).unwrap();
        let v = find(&items, "value", true).expect("one value, morphing");
        assert!(
            find(&items, "value", false).is_none(),
            "no cross-fade at the tick"
        );
        let (l, x, _, s) = v.lines().next().unwrap();
        let label = find(&items, "label", true)
            .unwrap()
            .lines()
            .next()
            .unwrap()
            .1;
        assert!(list
            .cmds
            .iter()
            .any(|c| matches!(c, Cmd::Text(tc) if tc.text == l.text)));
        (l.text.clone(), x, x + l.w * s, l.size * s, label)
    };
    let a = value_line(t1, start + 90);
    let b = value_line(t2, start + 110);
    assert_ne!(a.0, b.0, "the time ticked: {} → {}", a.0, b.0);
    // Its aligned (left) edge and its size go on with the move; the label beside it does not
    // move for the tick.
    assert!((a.1 - b.1).abs() < 0.5, "left edge {} → {}", a.1, b.1);
    assert!((a.3 - b.3).abs() < 0.2, "size {} → {}", a.3, b.3);
    assert!((a.4 - b.4).abs() < 0.5, "label {} → {}", a.4, b.4);
}

#[test]
fn a_move_that_interrupts_one_starts_from_its_picture() {
    let w = map(&[
        ("a", agent("working", "working", "Working")),
        ("b", timer()),
    ]);
    let first = morph(FOCUS_A, SPLIT_AB, &w, &w, now());
    let t = 0.4;
    let mid = first.frame_at(t);
    let shot: Snapshot = first.snapshot(&mid, t);
    assert!(shot.panes.iter().any(|(id, _)| id == "a"));
    let to = frame(ACCORDION_BA);
    let ms = transition_ms(&mid, &to);
    let second = Morph::new(
        mid.clone(),
        to,
        ms,
        &w,
        &w,
        now(),
        &FontMeasure,
        Options::default(),
        Some(shot.clone()),
    );
    let f0 = second.frame_at(0.0);
    let p = f0.panes.iter().find(|p| p.widget == "a").unwrap();
    let start = second.items(p, 0.0).unwrap();
    let (_, was) = shot.panes.iter().find(|(id, _)| id == "a").unwrap();
    // The same picture: the first move's items at the moment it was interrupted.
    assert_eq!(start, was.items);
    // And it goes on smoothly from there: nothing jumps in the first step.
    let p1 = second.frame_at(0.02);
    let p1 = p1.panes.iter().find(|p| p.widget == "a").unwrap();
    let next = second.items(p1, 0.02).unwrap();
    for it in next.iter().filter(|i| i.pairs) {
        let Some(old) = start.iter().find(|o| o.key == it.key) else {
            continue;
        };
        for ((_, x0, y0, s0), (_, x1, y1, s1)) in old.lines().zip(it.lines()) {
            assert!(
                (x0 - x1).abs() < 1.0 && (y0 - y1).abs() < 1.0,
                "{:?}",
                it.key
            );
            assert!((s0 - s1).abs() < 0.05);
        }
    }
}

#[test]
fn moves_start_and_end_on_the_rest_frames() {
    let mut checked = 0;
    for (id, fx) in fixtures() {
        let scenes = fx["scenes"].as_array().unwrap();
        for pair in scenes.windows(2) {
            let (sa, sb) = (&pair[0], &pair[1]);
            let (wa, wb) = (widgets_of(sa), widgets_of(sb));
            let (aa, ab) = (answers_of(sa, &wa), answers_of(sb, &wb));
            let a = frame_of(&scene_of(&sa["scene"]));
            let b = frame_of(&scene_of(&sb["scene"]));
            let ms = if a == b {
                motion::CONTENT_MS
            } else {
                transition_ms(&a, &b)
            };
            let before = Lookup {
                widget: &|w| wa.get(w).or(wb.get(w)),
                answer: &|w| aa.get(w).copied(),
            };
            let after = Lookup {
                widget: &|w| wb.get(w).or(wa.get(w)),
                answer: &|w| ab.get(w).copied(),
            };
            let now = sb["now"].as_i64().unwrap();
            let mut m = Morph::new(
                a,
                b.clone(),
                ms,
                &before,
                &after,
                now,
                &FontMeasure,
                Options::default(),
                None,
            );
            let mut cache = LayoutCache::default();
            let f0 = m.frame_at(0.0);
            let got = m.compose(&f0, 0.0, now, &before, &after, &FontMeasure, &mut cache);
            let want = compose_cached(
                &f0,
                &|w| before.widget(w),
                &|w| before.answer(w),
                now,
                &FontMeasure,
                &mut LayoutCache::default(),
            );
            assert_eq!(got, want, "{id} at the start of {}", sb["at"]);
            // At the end: every text of the rest frame is there, within a pixel and in size.
            let t = 0.995;
            let f1 = m.frame_at(t);
            let near = m.compose(&f1, t, now, &before, &after, &FontMeasure, &mut cache);
            let rest = compose_cached(
                &b,
                &|w| after.widget(w),
                &|w| after.answer(w),
                now,
                &FontMeasure,
                &mut LayoutCache::default(),
            );
            for c in &rest.cmds {
                let Cmd::Text(r) = c else { continue };
                let ok = near.cmds.iter().any(|c| {
                    matches!(c, Cmd::Text(n) if n.text == r.text
                        && (n.x - r.x).abs() <= 16 && (n.y - r.y).abs() <= 16
                        && (n.size - r.size).abs() <= 16)
                });
                assert!(ok, "{id} at the end of {}: {r:?} jumps", sb["at"]);
                checked += 1;
            }
        }
    }
    assert!(checked > 200, "{checked}");
}

#[test]
#[ignore = "headline: the core follows in #68"]
fn morph_frames_as_display_lists() {
    let fx = fixtures();
    for id in ["split-in-motion", "accordion-in-motion"] {
        let scenes = fx[id]["scenes"].as_array().unwrap();
        let mut out = String::new();
        for (i, pair) in scenes.windows(2).enumerate() {
            let (sa, sb) = (&pair[0], &pair[1]);
            let (wa, wb) = (widgets_of(sa), widgets_of(sb));
            let (a, b) = (
                frame_of(&scene_of(&sa["scene"])),
                frame_of(&scene_of(&sb["scene"])),
            );
            if a == b {
                continue;
            }
            let none = |_: &str| None;
            let before = Lookup {
                widget: &|w| wa.get(w),
                answer: &none,
            };
            let after = Lookup {
                widget: &|w| wb.get(w),
                answer: &none,
            };
            let now = sb["now"].as_i64().unwrap();
            let ms = transition_ms(&a, &b);
            let mut m = Morph::new(
                a,
                b,
                ms,
                &before,
                &after,
                now,
                &FontMeasure,
                Options::default(),
                None,
            );
            let f = m.frame_at(0.5);
            let list = m.compose(
                &f,
                0.5,
                now,
                &before,
                &after,
                &FontMeasure,
                &mut LayoutCache::default(),
            );
            out += &format!("== {i} → {} half-way ({ms} ms)\n{list}", i + 1);
        }
        snapshot(&format!("morph/{id}"), &out);
    }
}
