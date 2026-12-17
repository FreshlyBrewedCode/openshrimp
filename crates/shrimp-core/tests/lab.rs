//! The core against the lab, scene by scene: every shared scenario's scenes (frames, each
//! pane's layout) and the frames in motion between them must match what the lab computes
//! (`packages/lab/src/core-fixtures.ts`), with the lab's estimate measure on both sides, so
//! this checks the layout logic, not the fonts.

mod common;

use common::*;
use serde_json::Value;
use shrimp_core::font::EstimateMeasure;
use shrimp_core::frame::{frame_of, interpolate, Frame};
use shrimp_core::layout::{layout, Answer, Corners, Draw, Pane, Size};
use shrimp_core::tokens::Surface;
use shrimp_core::widget::Kind;

const EPS: f64 = 0.01;

/// Panes where the core differs from the lab on purpose: (scenario, scene, widget, why). The
/// test fails when one of them matches again, so the list stays true.
const KNOWN: &[(&str, usize, &str, &str)] = &[];

fn close(a: f64, b: &Value) -> bool {
    (a - b.as_f64().unwrap()).abs() <= EPS
}

fn color(v: &Value) -> Option<u32> {
    v.as_str()
        .map(|s| u32::from_str_radix(s.trim_start_matches('#'), 16).unwrap())
}

fn compare_frame(f: &Frame, want: &Value, at: &str, errors: &mut Vec<String>) {
    let want = want.as_array().unwrap();
    if f.panes.len() != want.len() {
        errors.push(format!(
            "{at}: {} panes, the lab has {}",
            f.panes.len(),
            want.len()
        ));
        return;
    }
    for (p, w) in f.panes.iter().zip(want) {
        let at = format!("{at} {}", p.widget);
        let r = &w["rect"];
        let rect_ok = [p.rect.x, p.rect.y, p.rect.w, p.rect.h]
            .iter()
            .enumerate()
            .all(|(i, v)| close(*v as f64, &r[i]));
        let layout_ok = match (&p.layout, w["layout"].as_array()) {
            (None, None) => true,
            (Some(s), Some(l)) => close(s.w as f64, &l[0]) && close(s.h as f64, &l[1]),
            _ => false,
        };
        let corners_ok = match (&p.corners, w["corners"].as_array()) {
            (None, None) => true,
            (Some(c), Some(l)) => [c.tl, c.tr, c.br, c.bl]
                .iter()
                .enumerate()
                .all(|(i, v)| close(*v as f64, &l[i])),
            _ => false,
        };
        let ok = p.widget == w["widget"].as_str().unwrap()
            && rect_ok
            && layout_ok
            && corners_ok
            && p.surface.name() == w["surface"].as_str().unwrap()
            && p.from.map(Surface::name) == w["from"].as_str()
            && close(p.mix as f64, &w["mix"])
            && close(p.opacity as f64, &w["opacity"])
            && close(p.content as f64, &w["content"])
            && p.peek.is_some() == !w["peek"].is_null();
        if !ok {
            errors.push(format!("{at}: {p:?}\n  lab: {w}"));
        }
    }
}

#[test]
fn scenes_and_layouts_match_the_lab() {
    let mut errors = Vec::new();
    let mut known: Vec<(usize, usize)> = KNOWN.iter().map(|_| (0, 0)).collect();
    let mut panes_checked = 0;
    for (id, fx) in fixtures() {
        let scenes = fx["scenes"].as_array().unwrap();
        for (i, sc) in scenes.iter().enumerate() {
            let at = format!("{id} scene {i}");
            let frame = frame_of(&scene_of(&sc["scene"]));
            compare_frame(&frame, &sc["frame"], &at, &mut errors);
            // The shelf's hint (ADR 0017): where and in which colour, or none.
            let hint = shrimp_core::display::shelf_hint(&frame);
            let want = &sc["hint"];
            let hint_ok = match (hint, want.is_null()) {
                (None, true) => true,
                (Some(((x, y, w, h), c)), false) => {
                    [x, y, w, h]
                        .iter()
                        .zip(["x", "y", "w", "h"])
                        .all(|(v, k)| close(*v as f64, &want[k]))
                        && color(&want["color"]) == Some(c.0)
                }
                _ => false,
            };
            if !hint_ok {
                errors.push(format!(
                    "{at}: the shelf's hint {hint:?}, the lab has {want}"
                ));
            }
            let widgets = widgets_of(sc);
            let now = sc["now"].as_i64().unwrap();
            for want in sc["panes"].as_array().unwrap() {
                panes_checked += 1;
                let wid = want["widget"].as_str().unwrap();
                let at = format!("{at} {wid}");
                let w = &widgets[wid];
                let k = KNOWN
                    .iter()
                    .position(|(s, n, x, _)| *s == id && *n == i && *x == wid);
                let before = errors.len();
                let size = &want["size"];
                let c = &want["corners"];
                let cf = |i: usize| c[i].as_f64().unwrap() as f32;
                let pane = Pane {
                    size: Size {
                        w: size[0].as_f64().unwrap() as f32,
                        h: size[1].as_f64().unwrap() as f32,
                    },
                    corners: Corners {
                        tl: cf(0),
                        tr: cf(1),
                        br: cf(2),
                        bl: cf(3),
                    },
                    surface: Surface::from_name(want["surface"].as_str().unwrap()),
                    step: None,
                    // The answer the device shows on its Choice (the lab's `chosen`).
                    answer: want["chosen"].as_str().map(|v| {
                        let (element, options) = w
                            .elements
                            .iter()
                            .enumerate()
                            .find_map(|(i, e)| match &e.kind {
                                Kind::Choice { options, .. } => Some((i as u8, options)),
                                _ => None,
                            })
                            .expect("an answer to a Choice");
                        Answer {
                            element,
                            option: options.iter().position(|o| o.value == v).unwrap() as u8,
                        }
                    }),
                };
                let l = layout(w, &pane, now, &EstimateMeasure);
                let head = format!("{} {:?}", l.step.name(), l.arrangement).to_lowercase();
                let want_head = format!(
                    "{} {}",
                    want["step"].as_str().unwrap(),
                    want["arrangement"].as_str().unwrap()
                );
                if head != want_head {
                    errors.push(format!("{at}: {head}, the lab: {want_head}"));
                }
                let shown: Vec<String> = l
                    .shown
                    .iter()
                    .map(|s| {
                        let e = &w.elements[s.element as usize];
                        format!("{}:{}:{}", e.key, e.kind.type_name(), s.form.name())
                    })
                    .collect();
                let want_shown: Vec<String> = want["shown"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap().to_string())
                    .collect();
                if shown != want_shown {
                    errors.push(format!("{at}: shown {shown:?}, the lab: {want_shown:?}"));
                }
                let draws = want["draws"].as_array().unwrap();
                let keys: Vec<String> = l.draws.iter().map(|d| lab_key(w, &d.key)).collect();
                let want_keys: Vec<&str> =
                    draws.iter().map(|d| d["key"].as_str().unwrap()).collect();
                if keys != want_keys {
                    errors.push(format!("{at}: draws {keys:?}, the lab: {want_keys:?}"));
                    if let Some(k) = k {
                        known[k] = (errors.len() - before, 1);
                        errors.truncate(before);
                    }
                    continue;
                }
                for (d, wd) in l.draws.iter().zip(draws) {
                    let key = lab_key(w, &d.key);
                    let ok = match &d.draw {
                        Draw::Text(t) => {
                            close(t.y as f64, &wd["y"])
                                && close(t.line_height as f64, &wd["lh"])
                                && close(t.size as f64, &wd["size"])
                                && Some(t.color.0) == color(&wd["color"])
                                && close(t.x as f64, &wd["x"])
                                && close(t.w as f64, &wd["w"])
                                && t.text == wd["text"].as_str().unwrap()
                        }
                        Draw::Rect {
                            x,
                            y,
                            w: rw,
                            h,
                            r,
                            fill,
                            stroke,
                        } => {
                            close(*x as f64, &wd["x"])
                                && close(*y as f64, &wd["y"])
                                && close(*rw as f64, &wd["w"])
                                && close(*h as f64, &wd["h"])
                                && close(*r as f64, &wd["r"])
                                && fill.map(|c| c.0) == color(&wd["fill"])
                                && stroke.map(|s| s.0 .0) == color(&wd["stroke"])
                        }
                        Draw::Glyph {
                            glyph,
                            x,
                            y,
                            w: gw,
                            h,
                            colors,
                        } => {
                            glyph.name() == wd["glyph"].as_str().unwrap()
                                && close(*x as f64, &wd["x"])
                                && close(*y as f64, &wd["y"])
                                && close(*gw as f64, &wd["w"])
                                && close(*h as f64, &wd["h"])
                                && Some(colors[0].0) == color(&wd["colors"][0])
                        }
                    };
                    if !ok {
                        errors.push(format!("{at} {key}: {:?}\n  lab: {wd}", d.draw));
                    }
                }
                if let Some(k) = k {
                    known[k] = (errors.len() - before, 1);
                    errors.truncate(before);
                }
            }
        }
    }
    assert!(panes_checked > 50, "only {panes_checked} panes checked");
    for ((s, n, w, why), (diffs, seen)) in KNOWN.iter().zip(&known) {
        assert!(
            *seen == 1 && *diffs > 0,
            "{s} scene {n} {w} matches the lab again (or is gone): remove it from KNOWN ({why})"
        );
    }
    assert!(
        errors.is_empty(),
        "{} differences from the lab:\n{}",
        errors.len(),
        errors.join("\n")
    );
}

#[test]
fn frames_in_motion_match_the_lab() {
    let mut errors = Vec::new();
    let mut checked = 0;
    let mut interrupted = 0;
    for (id, fx) in fixtures() {
        let scenes = fx["scenes"].as_array().unwrap();
        for tr in fx["transitions"].as_array().unwrap() {
            let a = frame_of(&scene_of(
                &scenes[tr["from"].as_u64().unwrap() as usize]["scene"],
            ));
            let b = frame_of(&scene_of(
                &scenes[tr["to"].as_u64().unwrap() as usize]["scene"],
            ));
            let ms = tr["ms"].as_u64().unwrap() as u32;
            assert_eq!(shrimp_core::frame::transition_ms(&a, &b), ms);
            for f in tr["frames"].as_array().unwrap() {
                let t = f["t"].as_f64().unwrap() as f32;
                let at = format!("{id} {}→{} t{t}", tr["from"], tr["to"]);
                compare_frame(&interpolate(&a, &b, t, ms), &f["panes"], &at, &mut errors);
                checked += 1;
            }
        }
        // A move of the shelf interrupted by the next scene (#328).
        for it in fx["interrupted"].as_array().into_iter().flatten() {
            let i = it["from"].as_u64().unwrap() as usize;
            let [a, b, c] = [i, i + 1, i + 2].map(|i| frame_of(&scene_of(&scenes[i]["scene"])));
            let at = it["at"].as_f64().unwrap() as f32;
            let mid = interpolate(&a, &b, at, shrimp_core::frame::transition_ms(&a, &b));
            let ms = shrimp_core::frame::transition_ms(&mid, &c);
            for f in it["frames"].as_array().unwrap() {
                let t = f["t"].as_f64().unwrap() as f32;
                let what = format!("{id} {i}, interrupted at {at}, t{t}");
                compare_frame(
                    &interpolate(&mid, &c, t, ms),
                    &f["panes"],
                    &what,
                    &mut errors,
                );
                interrupted += 1;
            }
        }
    }
    assert!(checked > 50, "only {checked} frames checked");
    assert!(
        interrupted > 50,
        "only {interrupted} interrupted frames checked"
    );
    assert!(
        errors.is_empty(),
        "{} differences from the lab:\n{}",
        errors.len(),
        errors.join("\n")
    );
}
