//! `dots <out-dir>`: the position dots (#81) as the device draws them, against the board
//! `Cc2eDots`. Five widgets (an agent working, one done, one asking, a timer, the mail) in the
//! scenes `packages/os` makes for them: a split, thirds and an accordion (no dots: everything is
//! on screen), then full screen on each widget, each "just moved" (all of them, 0 s) and "at
//! rest" (5 s: only the asks). Then the shrink half-way (2.1 s), `tune dots=always`, two asks,
//! and a peek rising over a focused widget. One PNG per screen (`<name>.png`) and `board.png`
//! (two across: just moved, at rest).

use shrimp_core::display::{compose, DisplayList};
use shrimp_core::dots::{self, Dots, DotsMode};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::frame_of;
use shrimp_core::protocol::{HubMessage, Scene};
use shrimp_core::raster::{Area, Options};
use shrimp_core::time::parse_timestamp;
use shrimp_core::widget::Widget;
use shrimp_render::{render, rgb, write_png, Cut};

const NOW: &str = "2026-12-04T18:00:00Z";

fn defines() -> Vec<Widget> {
    [
        r#"{"t":"define","id":"api","rev":0,"status":"working","kind":"agent","since":{"$elapsed":"2026-12-04T17:57:46Z"},"elements":[
            {"key":"headline","type":"Headline","props":{"text":"Fixing the login redirect"}},
            {"key":"name","type":"Label","props":{"text":"api"}}]}"#,
        r#"{"t":"define","id":"fw","rev":0,"status":"notice","kind":"agent","mark":"check","since":{"$elapsed":"2026-12-04T17:56:00Z"},"elements":[
            {"key":"headline","type":"Headline","props":{"text":"Display driver ported"}},
            {"key":"name","type":"Label","props":{"text":"shrimp-firmware"}},
            {"key":"detail","type":"Detail","props":{"text":"12 files · tests pass"}}]}"#,
        r#"{"t":"define","id":"docs","rev":0,"status":"needs-you","kind":"agent","since":{"$elapsed":"2026-12-04T17:59:20Z"},"elements":[
            {"key":"headline","type":"Headline","props":{"text":"Delete the dist folder?"}},
            {"key":"choice","type":"Choice","props":{"options":[{"label":"Keep","value":"keep"},{"label":"Delete","value":"delete"}]}},
            {"key":"name","type":"Label","props":{"text":"docs"}}]}"#,
        r#"{"t":"define","id":"pasta","rev":0,"status":"calm","kind":"timer","elements":[
            {"key":"value","type":"Value","props":{"text":{"$countdown":"2026-12-04T18:12:40Z"}}},
            {"key":"label","type":"Label","props":{"text":"Pasta"}},
            {"key":"detail","type":"Detail","props":{"text":"of 20 minutes"}}]}"#,
        r#"{"t":"define","id":"mail","rev":0,"status":"calm","kind":"mail","elements":[
            {"key":"headline","type":"Headline","props":{"text":"3 unread"}},
            {"key":"name","type":"Label","props":{"text":"Mail"}}]}"#,
    ]
    .iter()
    .map(|d| match HubMessage::parse(d) {
        Ok(HubMessage::Define(w)) => w,
        e => panic!("{e:?}"),
    })
    .collect()
}

const STATUSES: &str = r#"["working","notice","needs-you","calm","calm"]"#;

fn focus(id: &str, surface: &str, at: u32, statuses: &str, peek: &str) -> String {
    format!(
        r#"{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{id}","size":"full","length":240,"surface":"{surface}"}}]{peek},"dots":{{"at":{at},"statuses":{statuses}}}}}"#
    )
}

fn main() {
    let out = std::path::PathBuf::from(std::env::args().nth(1).expect("dots <out-dir>"));
    std::fs::create_dir_all(&out).unwrap();
    let widgets = defines();
    let now = parse_timestamp(NOW).unwrap();
    // The scenes `sceneOf` makes (packages/os): an ask in a split stays half; three calm
    // widgets are equal thirds; five with the ask open are an accordion.
    let split = r#"{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{"widget":"api","size":"half","length":119,"surface":"grey"},{"widget":"docs","size":"half","length":119,"surface":"orange"}]}"#.to_string();
    let thirds = r#"{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{"widget":"api","size":"third","length":79,"surface":"grey"},{"widget":"pasta","size":"third","length":79,"surface":"black"},{"widget":"mail","size":"third","length":78,"surface":"calm2"}]}"#.to_string();
    let accordion = r#"{"profile":"square-240","layout":"accordion","direction":"vertical","panes":[{"widget":"api","size":"strip","length":34,"surface":"grey"},{"widget":"fw","size":"strip","length":34,"surface":"white"},{"widget":"docs","size":"third","length":96,"surface":"orange","open":true},{"widget":"pasta","size":"strip","length":34,"surface":"black"},{"widget":"mail","size":"strip","length":34,"surface":"calm2"}]}"#.to_string();
    let two_asks = r#"["working","notice","needs-you","calm","needs-you"]"#;
    let peek = r#","peek":{"widget":"docs","edge":"bottom","size":"strip","length":34,"surface":"orange"}"#;
    // (name, scene, ms since the brief began, mode)
    let b = DotsMode::Brief;
    let mut cases: Vec<(String, String, u64, DotsMode)> = Vec::new();
    for (name, scene) in [
        ("split", &split),
        ("thirds", &thirds),
        ("accordion", &accordion),
    ] {
        cases.push((format!("{name}-moved"), scene.clone(), 0, b));
        cases.push((format!("{name}-rest"), scene.clone(), 5000, b));
    }
    for (id, surface, at) in [
        ("api", "grey", 0),
        ("pasta", "black", 3),
        ("fw", "white", 1),
        ("docs", "orange", 2),
    ] {
        let s = focus(id, surface, at, STATUSES, "");
        cases.push((format!("full-{id}-moved"), s.clone(), 0, b));
        cases.push((format!("full-{id}-rest"), s, 5000, b));
    }
    let api = focus("api", "grey", 0, STATUSES, "");
    cases.push(("full-api-leaving".into(), api.clone(), 2100, b));
    cases.push(("full-api-always".into(), api, 5000, DotsMode::Always));
    let s = focus("docs", "orange", 2, two_asks, "");
    cases.push(("full-docs-two-asks-moved".into(), s.clone(), 0, b));
    cases.push(("full-docs-two-asks-rest".into(), s, 5000, b));
    let s = focus("pasta", "black", 3, STATUSES, peek);
    cases.push(("full-pasta-peek-moved".into(), s.clone(), 0, b));
    cases.push(("full-pasta-peek-rest".into(), s, 5000, b));

    let m = FontMeasure;
    let mut lists: Vec<DisplayList> = Vec::new();
    for (name, json, t, mode) in &cases {
        let scene = Scene::parse(json).unwrap_or_else(|e| panic!("{name}: {e}"));
        let frame = frame_of(&scene);
        let mut l = compose(&frame, &|id| widgets.iter().find(|w| w.id == id), now, &m);
        let mut clock = Dots::default();
        clock.scene(Some(&scene), 0);
        if let Some(d) = &scene.dots {
            clock.push(&mut l, d, dots::surface_under(&frame), *mode, *t as i64);
        }
        let px = rgb(&render(&l, Cut::Columns(48), &Options::default()));
        let path = out.join(format!("{name}.png"));
        write_png(&path, &px, 480, 480);
        println!("{}", path.display());
        lists.push(l);
    }

    let s = Area::screen();
    let (sw, sh) = (s.w as usize, s.h as usize);
    let (across, gap) = (2usize, 16usize);
    let rows = lists.len().div_ceil(across);
    let (bw, bh) = (across * (sw + gap) + gap, rows * (sh + gap) + gap);
    let mut board = vec![0x44u8; bw * bh * 3];
    for (i, l) in lists.iter().enumerate() {
        let px = rgb(&render(l, Cut::Columns(48), &Options::default()));
        let (ox, oy) = (
            gap + (i % across) * (sw + gap),
            gap + (i / across) * (sh + gap),
        );
        for y in 0..sh {
            let at = ((oy + y) * bw + ox) * 3;
            board[at..at + sw * 3].copy_from_slice(&px[y * sw * 3..(y + 1) * sw * 3]);
        }
    }
    let path = out.join("board.png");
    write_png(&path, &board, bw as u32, bh as u32);
    println!("{} screens -> {}", lists.len(), path.display());
}
