//! checklist <out-dir> — synthetic shared lists via the opt-in host receiver.
use serde_json::{json, Value};
use shrimp_core::buttons::Button;
use shrimp_core::font::FontMeasure;
use shrimp_core::hub::{Hub, RowResult};
use shrimp_core::protocol::{Hello, HubIntro};
use shrimp_core::raster::Options;
use shrimp_render::{render, rgb, write_png, Cut};

fn main() {
    let dir = std::path::PathBuf::from(std::env::args().nth(1).expect("checklist <out-dir>"));
    std::fs::create_dir_all(&dir).unwrap();
    let mut f: Value =
        serde_json::from_str(include_str!("../../../../packages/protocol/checklist.json")).unwrap();
    let intro = HubIntro::parse(f["intro"].to_string().as_bytes()).unwrap();
    let mut hello = Hello::for_link("test", "test", Some(&intro), true);
    hello.key = Some("key");
    hello.sig = Some("sig");
    let draw = |hub: &mut Hub, name: &str, feedback| {
        let frame = hub.frame.clone().unwrap();
        let page = hub.compose_rows(&frame, &FontMeasure, feedback).unwrap();
        let pixels = rgb(&render(
            &page.display,
            Cut::Columns(48),
            &Options::default(),
        ));
        write_png(
            &dir.join(format!("checklist-{name}.png")),
            &pixels,
            480,
            480,
        );
        page.present(hub, &frame, 0);
    };
    let mut hub = Hub::default();
    let names = [
        "Potatoes",
        "Olive oil",
        "Whole wheat crackers",
        "Lemons",
        "Lemons",
        "Oat milk",
        "Fresh basil",
        "Dark chocolate",
    ];
    for count in [8, 5] {
        let rows: Vec<_> = names
            .iter()
            .take(count)
            .enumerate()
            .map(|(i, name)| {
                let state = if count == 5 || i < 1 {
                    "done"
                } else if i == 1 {
                    "current"
                } else {
                    "todo"
                };
                json!({"text": name, "state": state})
            })
            .collect();
        f["define"]["elements"][0]["props"]["rows"] = json!(rows);
        hub.begin_rows(hello.clone().to_json_with_rows().1.unwrap());
        for frame in ["welcome", "define", "scene"] {
            hub.receive(&f[frame].to_string(), None).unwrap();
        }
        if count == 8 {
            draw(&mut hub, "first", None);
            assert!(hub.press(Button::Bottom));
            draw(&mut hub, "second", None);
            draw(&mut hub, "stale", Some(RowResult::Stale));
            draw(&mut hub, "failed", Some(RowResult::Unavailable));
        } else {
            draw(&mut hub, "done", None);
        }
    }
}
