//! Round 12 synthetic snapshots, shared with the lab. No hub or device messages.
use serde_json::Value;
use shrimp_core::display::{Cmd, DisplayList, PxRect};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::{corners_of, Rect};
use shrimp_core::layout::questions::{self, Agent, QuestionGrid, State};
use shrimp_core::layout::{layout, Pane, PaneLayout};
use shrimp_core::raster::Options;
use shrimp_core::tokens::{profile, Status, Surface};
use shrimp_core::widget::{Element, Kind, Text, Widget, WidgetKind};
use shrimp_render::{render, rgb, write_png, Cut};

const EXAMPLES: &str = include_str!("../../../../packages/lab/src/pages/question-grid.json");

fn snapshot(p: &Value, examples: &Value, pane: &Pane) -> PaneLayout {
    if let Some(surface) = p["timer"].as_str() {
        let timer = Widget {
            id: "timer".into(),
            rev: 1,
            status: Status::Calm,
            kind: WidgetKind::Timer,
            surface: Some(Surface::from_name(surface).unwrap()),
            mark: None,
            since: None,
            elements: vec![
                Element {
                    key: "value".into(),
                    kind: Kind::Value {
                        text: Text::Plain("12:40".into()),
                    },
                },
                Element {
                    key: "name".into(),
                    kind: Kind::Label {
                        text: "Pasta".into(),
                    },
                },
            ],
        };
        return layout(&timer, pane, 0, &FontMeasure);
    }
    let agents: Vec<_> = p["agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|id| {
            let a = &examples["agents"][id.as_str().unwrap()];
            Agent {
                state: match a["state"].as_str().unwrap() {
                    "asking" => State::Asking,
                    "deferred" => State::Deferred,
                    "working" => State::Working,
                    "done" => State::Done,
                    "failed" => State::Failed,
                    "quiet" => State::Quiet,
                    "attention" => State::Attention,
                    _ => panic!("unknown fixture state"),
                },
                headline: a["headline"].as_str().unwrap(),
                since: a["since"].as_str().unwrap(),
            }
        })
        .collect();
    questions::layout(
        &QuestionGrid {
            project: p["project"].as_str().unwrap(),
            agents: &agents,
            pointer: p["pointer"].as_u64().map(|n| n as usize),
        },
        pane,
        &FontMeasure,
    )
    .unwrap()
}

fn screen(panes: &Value, examples: &Value) -> DisplayList {
    let mut list = DisplayList::default();
    let radius = PxRect::from_units(0.0, 0.0, profile::CANVAS_CORNER_RADIUS, 0.0).w;
    list.cmds.push(Cmd::Clip {
        rect: PxRect::screen(),
        radii: [radius; 4],
    });
    list.cmds.push(Cmd::Fill {
        rect: PxRect::screen(),
        radii: [0; 4],
        color: profile::PANE_GAP_COLOR,
        alpha: 255,
    });
    let mut y = 0.0;
    for p in panes.as_array().unwrap() {
        let w = profile::CANVAS_WIDTH;
        let h = p["h"].as_f64().unwrap() as f32;
        let mut pane = Pane::new(w, h);
        pane.corners = corners_of(Rect { x: 0.0, y, w, h });
        let l = snapshot(p, examples, &pane);
        let rect = PxRect::from_units(0.0, y, w, h);
        list.cmds.push(Cmd::Clip {
            rect,
            radii: [0; 4],
        });
        list.cmds.push(Cmd::Fill {
            rect,
            radii: [0; 4],
            color: l.colors.background,
            alpha: 255,
        });
        list.push_layout(&l, 0.0, y, 1.0);
        list.cmds.push(Cmd::Unclip);
        y += h + profile::PANE_GAP;
    }
    assert_eq!(y - profile::PANE_GAP, profile::CANVAS_HEIGHT);
    list.cmds.push(Cmd::Unclip);
    list
}

fn main() {
    let dir = std::path::PathBuf::from(std::env::args().nth(1).expect("questions <out-dir>"));
    std::fs::create_dir_all(&dir).unwrap();
    let examples: Value = serde_json::from_str(EXAMPLES).unwrap();
    for (i, panes) in examples["screens"].as_array().unwrap().iter().enumerate() {
        let pixels = render(
            &screen(panes, &examples),
            Cut::Columns(32),
            &Options::default(),
        );
        write_png(&dir.join(format!("{i:02}.png")), &rgb(&pixels), 480, 480);
    }
}

#[test]
fn the_calm_timer_is_separate_and_the_head_stays_inside_the_screen() {
    use shrimp_core::raster::rgb565;
    let examples: Value = serde_json::from_str(EXAMPLES).unwrap();
    let list = screen(&examples["screens"][7], &examples);
    let frame = render(&list, Cut::Columns(32), &Options::default());
    let at = |x: usize, y: usize| frame[y * 480 + x];
    assert_eq!(at(0, 0), rgb565(Surface::Black.colors().background));
    for (y, surface) in [
        (149, Surface::Orange),
        (150, Surface::Black),
        (241, Surface::Black),
        (242, Surface::Calm2),
    ] {
        assert_eq!(at(40, y), rgb565(surface.colors().background));
    }
}
