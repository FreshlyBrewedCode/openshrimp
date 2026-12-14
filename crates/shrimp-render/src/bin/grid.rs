//! `grid <out-dir>`: what the device does with a grid (#221) under its buttons, through the
//! firmware's own `shrimp_core::hub::Hub`: the scenario `entities-ask`'s twelve agents alone
//! full screen, the pointer stepped, the middle button opening the pointed agent (#222), right
//! opening the next, an ask and a finished agent opened, the ask rising (which closes it), and
//! middle going back. One PNG per screen at rest (`<n>-<name>.png`), the opening's content morph
//! at a quarter, half and three quarters (`open-t25.png` …), and `board.png` (four across).

use std::collections::BTreeMap;

use serde_json::Value;
use shrimp_core::buttons::Button;
use shrimp_core::display::{compose_answered, DisplayList, LayoutCache};
use shrimp_core::font::FontMeasure;
use shrimp_core::hub::Hub;
use shrimp_core::layout::Answer;
use shrimp_core::morph::{self, Content, Morph};
use shrimp_core::protocol::HubMessage;
use shrimp_core::raster::{Area, Options};
use shrimp_core::tokens::motion::CONTENT_MS;
use shrimp_core::widget::Widget;
use shrimp_render::{fixtures_dir, render, rgb, write_png, Cut};

/// The scenes of a fixture as hub messages: per scene its defines and the scene.
fn messages(id: &str) -> Vec<(i64, Vec<String>, String)> {
    let text = std::fs::read_to_string(fixtures_dir().join(format!("{id}.json"))).unwrap();
    let v: Value = serde_json::from_str(&text).unwrap();
    v["scenes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|sc| {
            let defines = sc["defines"]
                .as_object()
                .unwrap()
                .values()
                .map(|d| d.to_string())
                .collect();
            let scene = format!(r#"{{"t":"scene","scene":{}}}"#, sc["scene"]);
            (sc["now"].as_i64().unwrap(), defines, scene)
        })
        .collect()
}

fn apply(hub: &mut Hub, json: &str) {
    hub.apply(HubMessage::parse(json).unwrap());
}

/// What is drawn now.
fn list(hub: &Hub, now: i64) -> DisplayList {
    let frame = hub.frame.clone().unwrap();
    compose_answered(
        &frame,
        &|id| hub.drawn(id),
        &|id| hub.answer(id),
        now,
        &FontMeasure,
    )
}

/// The version before a change (`Hub::take_kept`), else the hub's.
struct Before<'a> {
    kept: &'a BTreeMap<String, (Widget, Option<Answer>)>,
    hub: &'a Hub,
}

impl Content for Before<'_> {
    fn widget(&self, id: &str) -> Option<&Widget> {
        self.kept
            .get(id)
            .map(|k| &k.0)
            .or_else(|| self.hub.drawn(id))
    }
    fn answer(&self, id: &str) -> Option<Answer> {
        self.kept
            .get(id)
            .map_or_else(|| self.hub.answer(id), |k| k.1)
    }
}

struct After<'a>(&'a Hub);

impl Content for After<'_> {
    fn widget(&self, id: &str) -> Option<&Widget> {
        self.0.drawn(id)
    }
    fn answer(&self, id: &str) -> Option<Answer> {
        self.0.answer(id)
    }
}

fn main() {
    let out = std::path::PathBuf::from(std::env::args().nth(1).expect("grid <out-dir>"));
    std::fs::create_dir_all(&out).unwrap();
    let scenes = messages("entities-ask");
    let mut hub = Hub::default();
    // The twelve agents alone full screen (one asks), then the ask peeking over them.
    let (now, defines, scene) = &scenes[1];
    let now = *now;
    for d in defines {
        apply(&mut hub, d);
    }
    apply(&mut hub, scene);
    let _ = hub.take_kept();
    let mut shots: Vec<(String, DisplayList)> = vec![("grid".into(), list(&hub, now))];
    let shot =
        |shots: &mut Vec<(String, DisplayList)>, hub: &mut Hub, name: &str, b: Option<Button>| {
            if let Some(b) = b {
                assert!(hub.press(b), "{name}: the device takes {b:?}");
            }
            let _ = hub.take_kept();
            shots.push((name.into(), list(hub, now)));
        };
    shot(&mut shots, &mut hub, "right", Some(Button::Bottom));
    shot(&mut shots, &mut hub, "right-right", Some(Button::Bottom));
    // The opening, with its morph.
    let before = list(&hub, now);
    assert!(hub.press(Button::Middle));
    let kept = hub.take_kept();
    let frame = hub.frame.clone().unwrap();
    let b = Before {
        kept: &kept,
        hub: &hub,
    };
    let a = After(&hub);
    let mut m = Morph::new(
        frame.clone(),
        frame.clone(),
        CONTENT_MS,
        &b,
        &a,
        now,
        &FontMeasure,
        morph::Options::default(),
        None,
    );
    let mut cache = LayoutCache::default();
    let mut frames = vec![("open-t0".to_string(), before)];
    for t in [0.25f32, 0.5, 0.75] {
        let f = m.frame_at(t);
        frames.push((
            format!("open-t{}", (t * 100.0) as u32),
            m.compose(&f, t, now, &b, &a, &FontMeasure, &mut cache),
        ));
    }
    frames.push(("open-t100".into(), list(&hub, now)));
    shots.push(("opened".into(), list(&hub, now)));
    shot(&mut shots, &mut hub, "opened-right", Some(Button::Bottom));
    shot(
        &mut shots,
        &mut hub,
        "opened-right-right",
        Some(Button::Bottom),
    );
    shot(&mut shots, &mut hub, "back", Some(Button::Middle));
    // The first item asks: back to it, open it.
    for _ in 0..4 {
        assert!(hub.press(Button::Top));
    }
    let _ = hub.take_kept();
    shot(&mut shots, &mut hub, "opened-ask", Some(Button::Middle));
    // The ask peeks: the opened item closes, the grid shows under the peek.
    let (_, defines, scene) = &scenes[2];
    for d in defines {
        apply(&mut hub, d);
    }
    apply(&mut hub, scene);
    assert_eq!(hub.opened(), None);
    shot(&mut shots, &mut hub, "ask-peeks", None);

    let draw = |l: &DisplayList| rgb(&render(l, Cut::Columns(48), &Options::default()));
    let mut all = Vec::new();
    for (i, (name, l)) in shots.iter().enumerate() {
        let path = out.join(format!("{i:02}-{name}.png"));
        let px = draw(l);
        write_png(&path, &px, 480, 480);
        println!("{}", path.display());
        all.push(px);
    }
    let mut strip = Vec::new();
    for (name, l) in &frames {
        let path = out.join(format!("{name}.png"));
        let px = draw(l);
        write_png(&path, &px, 480, 480);
        println!("{}", path.display());
        strip.push(px);
    }
    board(&out.join("board.png"), &all, 4);
    board(&out.join("open-morph.png"), &strip, 5);
}

/// The screens `across` to a row on grey.
fn board(path: &std::path::Path, screens: &[Vec<u8>], across: usize) {
    let s = Area::screen();
    let (sw, sh) = (s.w as usize, s.h as usize);
    let gap = 16usize;
    let rows = screens.len().div_ceil(across);
    let (bw, bh) = (across * (sw + gap) + gap, rows * (sh + gap) + gap);
    let mut px = vec![0x44u8; bw * bh * 3];
    for (i, sc) in screens.iter().enumerate() {
        let (ox, oy) = (
            gap + (i % across) * (sw + gap),
            gap + (i / across) * (sh + gap),
        );
        for y in 0..sh {
            let at = ((oy + y) * bw + ox) * 3;
            px[at..at + sw * 3].copy_from_slice(&sc[y * sw * 3..(y + 1) * sw * 3]);
        }
    }
    write_png(path, &px, bw as u32, bh as u32);
    println!("{}", path.display());
}
