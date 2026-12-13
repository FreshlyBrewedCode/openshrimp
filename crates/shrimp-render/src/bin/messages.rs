//! `messages <file> <out.png> [--at <epoch ms>] [--answer <widget>:<element>:<option>]`: plays a
//! recording of hub messages (one JSON message per line, as a device receives them) and draws
//! the screen at the end, the way the firmware draws it (`compose` at rest, 48-column strips).
//! For "what should the board show now": record what the hub sends on its loopback `/device`
//! and render it here. `--at` is the moment for time values (default: the `now` of the last
//! `welcome`); `--answer` draws a Choice answered on the device (its "got it": the element's
//! index in the widget, the option's index), as the buttons do.

use shrimp_core::display::compose_answered;
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::frame_of;
use shrimp_core::layout::Answer;
use shrimp_core::protocol::{HubMessage, Scene};
use shrimp_core::raster::Options;
use shrimp_core::widget::Widget;
use shrimp_render::{render, rgb, write_png, Cut};
use std::collections::BTreeMap;
use std::path::PathBuf;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 2 || args.iter().any(|a| a == "-h" || a == "--help") {
        eprintln!(
            "messages <file> <out.png> [--at <epoch ms>] [--answer <widget>:<element>:<option>]"
        );
        std::process::exit(2);
    }
    let text = std::fs::read_to_string(&args[0]).unwrap_or_else(|e| panic!("{}: {e}", args[0]));
    let mut at: Option<i64> = args
        .iter()
        .position(|a| a == "--at")
        .and_then(|i| args.get(i + 1))
        .map(|v| v.parse().expect("--at needs epoch ms"));
    let answer: Option<(String, Answer)> = args
        .iter()
        .position(|a| a == "--answer")
        .and_then(|i| args.get(i + 1))
        .map(|v| {
            let mut it = v.rsplitn(3, ':');
            let option = it.next().and_then(|x| x.parse().ok());
            let element = it.next().and_then(|x| x.parse().ok());
            let widget = it.next().map(String::from);
            match (widget, element, option) {
                (Some(w), Some(element), Some(option)) => (w, Answer { element, option }),
                _ => panic!("--answer needs <widget>:<element>:<option>"),
            }
        });
    let mut widgets: BTreeMap<String, Widget> = BTreeMap::new();
    let mut scene: Option<Scene> = None;
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        match HubMessage::parse(line) {
            Ok(HubMessage::Welcome { now, .. }) => {
                widgets.clear();
                scene = None;
                at = at.or(Some(now));
            }
            Ok(HubMessage::Define(w)) => {
                widgets.insert(w.id.clone(), w);
            }
            Ok(HubMessage::Patch { id, rev, set }) => {
                if let Some(w) = widgets.get_mut(&id) {
                    if let Err(e) = w.patch(rev, &set) {
                        eprintln!("patch {id}: {e}");
                    }
                }
            }
            Ok(HubMessage::Scene(s)) => scene = Some(s),
            Ok(HubMessage::Forget { id }) => {
                widgets.remove(&id);
            }
            Ok(_) => {}
            Err(e) => eprintln!("skipped a line: {e}"),
        }
    }
    let scene = scene.expect("no scene in the recording");
    let frame = frame_of(&scene);
    let list = compose_answered(
        &frame,
        &|id: &str| widgets.get(id),
        &|id: &str| answer.as_ref().filter(|(w, _)| w == id).map(|(_, a)| *a),
        at.unwrap_or(0),
        &FontMeasure,
    );
    let px = render(&list, Cut::Columns(48), &Options::default());
    let out = PathBuf::from(&args[1]);
    write_png(&out, &rgb(&px), 480, 480);
    println!(
        "{}: {} panes, {} commands",
        out.display(),
        frame.panes.len(),
        list.cmds.len()
    );
}
