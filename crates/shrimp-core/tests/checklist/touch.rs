//! Exercise the path from the display list to raw panel samples and back.
use super::{connect, fixture, next_scene, receive, state};
use serde_json::{json, Value};
use shrimp_core::buttons::Button;
use shrimp_core::display::{Cmd, DisplayList, PxRect};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::interpolate;
use shrimp_core::hub::{Hub, RowFrame, RowResult};
use shrimp_core::input::Outbox;
use shrimp_core::screen::{cover, Panel};
use shrimp_core::touch::rows::{RowAction, RowTouch};
use shrimp_core::touch::rules::{self, Action};
use shrimp_core::touch::{Recogniser, Sample, Touch, LIVE_MS, TAP_MS, TARGET};
use shrimp_core::widget::RowState;

fn shared(f: &Value) -> Hub {
    let mut h = Hub::default();
    connect(&mut h, f);
    receive(&mut h, &f["define"]);
    receive(&mut h, &f["scene"]);
    h
}

fn compose(h: &Hub) -> Option<RowFrame> {
    h.compose_rows(h.frame.as_ref().unwrap(), &FontMeasure, None)
}

fn present(h: &mut Hub, at: i64) -> DisplayList {
    let frame = h.frame.clone().unwrap();
    let page = compose(h).unwrap();
    let display = page.display.clone();
    page.present(h, &frame, at);
    display
}

fn words(list: &DisplayList) -> Vec<&str> {
    list.cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Text(t) => Some(t.text.as_str()),
            _ => None,
        })
        .collect()
}

#[derive(Default)]
struct PanelInput {
    recogniser: Recogniser,
    rows: RowTouch,
    out: Outbox,
}

impl PanelInput {
    fn sample(&mut self, h: &mut Hub, s: Sample, at: i64) -> (RowAction, Action) {
        let touch = self.recogniser.feed(s, at);
        let row = self.rows.feed(h, s, touch, at, &mut self.out);
        let action = match touch {
            Some(Touch::Gesture(g)) if row == RowAction::Pass => rules::scene(
                &g,
                &rules::Scene {
                    frame: h.frame.as_ref().unwrap(),
                    widget: &|id| h.widget(id),
                    answered: &|_| false,
                    live: true,
                    now: at,
                    measure: &FontMeasure,
                    grid: h.pointer_grid(),
                    shelf: h.shelf,
                },
            ),
            _ => Action::None,
        };
        (row, action)
    }

    fn tap(&mut self, h: &mut Hub, x: f32, y: f32, at: i64) -> (RowAction, Action) {
        self.sample(h, Sample::at(x, y), at);
        self.sample(h, Sample::up(), at + 80)
    }
}

fn sent((row, action): (RowAction, Action)) -> Value {
    assert_eq!(action, Action::None);
    let RowAction::Send(n, text) = row else {
        panic!("no edit")
    };
    let event: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(event["n"], n);
    event
}

#[test]
fn every_row_is_reachable_even_done_and_duplicate_labels() {
    let f = fixture();
    for index in 0..8 {
        let mut h = shared(&f);
        let mut input = PanelInput {
            out: Outbox::new(42),
            ..PanelInput::default()
        };
        assert_eq!(
            words(&present(&mut h, 0)),
            ["Checklist", "5–8/8", "Cup", "Cup", "Fork", "Knife"]
        );
        assert!(!h.press(Button::Bottom));
        assert!(!h.press(Button::Middle));
        if index < 4 {
            assert!(h.press(Button::Top));
            assert_eq!(
                words(&present(&mut h, 10)),
                ["Checklist", "1–4/8", "Bowl", "Spoon", "Plate", "Cup"]
            );
            assert!(!h.press(Button::Top));
        }
        let y = 48.0 + (index % 4) as f32 * TARGET;
        assert_eq!(h.row_hit(30., y, 500), Some((index, true)));
        assert_eq!(h.row_hit(209.99, y + 43.99, 500), Some((index, true)));
        assert_eq!(h.row_hit(29.99, y, 500), None);
        assert_eq!(h.row_hit(210., y, 500), None);
        assert_eq!(h.row_hit(38., 47.99, 500), None);
        assert_eq!(h.row_hit(38., 224., 500), None);
        assert!(!h.row_down("w", (index + 4) % 8));
        let event = sent(input.tap(&mut h, 38., y + 22., 500));
        let mut expected = f["press"].clone();
        expected["row"] = json!(index);
        expected["done"] = json!(index >= 4);
        assert_eq!(event, expected);
        assert!(input.out.pending().is_empty());
    }
}

#[test]
fn a_patch_across_a_page_boundary_keeps_the_same_slots_and_only_the_hub_changes_marks() {
    let mut f = fixture();
    f["define"]["elements"][0]["props"]["rows"][3]["state"] = json!("current");
    f["define"]["elements"][0]["props"]["rows"][4]["state"] = json!("todo");
    let mut h = shared(&f);
    let mut input = PanelInput {
        out: Outbox::new(42),
        ..PanelInput::default()
    };
    let before = present(&mut h, 0);
    assert_eq!(sent(input.tap(&mut h, 115., 202., 500))["row"], 3);
    assert_eq!(present(&mut h, 600), before);
    assert_eq!(
        input.tap(&mut h, 115., 202., 610),
        (RowAction::Consumed, Action::None)
    );
    receive(&mut h, &f["ack"]);
    assert_eq!(h.take_row_result(), Some(RowResult::Saved));
    assert_eq!(present(&mut h, 700), before);
    receive(&mut h, &f["patch"]);
    receive(&mut h, &next_scene(&f));
    let after = present(&mut h, 800);
    assert_ne!(before, after);
    assert_eq!(words(&before), words(&after));
    assert_eq!(sent(input.tap(&mut h, 115., 202., 1200))["done"], false);
}

#[test]
fn long_rows_and_a_partial_final_page_stay_in_bounds() {
    let mut f = fixture();
    let rows = f["define"]["elements"][0]["props"]["rows"]
        .as_array_mut()
        .unwrap();
    rows.truncate(6);
    for row in &mut *rows {
        row["state"] = json!("done");
    }
    rows[4]["text"] = json!("WWWWWWWWWWWWWWWWWWWW");
    rows[5]["text"] = json!("Wrap warm wool coats");
    let mut h = shared(&f);
    let display = present(&mut h, 0);
    assert_eq!(words(&display)[1], "5–6/6");
    let mut lines = 0;
    for cmd in &display.cmds {
        if let Cmd::Text(t) = cmd {
            if t.x == PxRect::from_units(56., 0., 0., 0.).x {
                lines += 1;
                let b = PxRect::from_units(56., 48., 154., 88.);
                assert!(t.x + t.w <= b.x + b.w && t.y >= b.y && t.y + t.line_height <= b.y + b.h);
            }
        }
    }
    assert_eq!(lines, 4);
    assert_eq!(words(&display)[2..4].concat(), "WWWWWWWWWWWWWWWWWWWW");
    assert_eq!(h.row_hit(65., 136., 500), None);
    assert_eq!(
        sent(PanelInput::default().tap(&mut h, 120., 115., 500))["done"],
        false
    );
}

#[test]
fn a_down_must_follow_presentation_and_the_full_rest_interval() {
    let mut h = shared(&fixture());
    let mut input = PanelInput::default();
    let page = compose(&h).unwrap();
    let frame = h.frame.clone().unwrap();
    input.sample(&mut h, Sample::at(90., 70.), 0);
    page.present(&mut h, &frame, 1);
    assert_eq!(
        input.sample(&mut h, Sample::up(), 450).0,
        RowAction::Consumed
    );
    present(&mut h, 500); // identical redraw keeps the first presentation time
    assert_eq!(h.row_hit(90., 70., 501), Some((4, true)));
    h.cover_rows(true);
    h.cover_rows(false);
    present(&mut h, 600);
    assert_eq!(
        input.tap(&mut h, 90., 70., 600 + LIVE_MS - 1),
        (RowAction::Consumed, Action::None)
    );
    assert_eq!(sent(input.tap(&mut h, 90., 70., 1100))["row"], 4);
}

#[test]
fn sliding_out_and_back_a_grip_or_a_second_finger_cancels_the_tap() {
    for s in [
        Sample::at(50., 92.),
        Sample::at(62., 91.9),
        Sample {
            contacts: 2,
            x: 50.,
            y: 91.9,
        },
    ] {
        let mut h = shared(&fixture());
        present(&mut h, 0);
        let mut input = PanelInput::default();
        let start = Sample::at(50., 91.9);
        input.sample(&mut h, start, 500);
        input.sample(&mut h, s, 510);
        input.sample(&mut h, start, 520);
        assert_eq!(input.sample(&mut h, Sample::up(), 530).1, Action::None);
        assert_eq!(input.out.next_number(), 0);
    }
    let mut h = shared(&fixture());
    present(&mut h, 0);
    let mut input = PanelInput::default();
    input.sample(&mut h, Sample::at(90., 70.), 500);
    input.sample(&mut h, Sample::up(), 500 + TAP_MS);
    assert_eq!(input.out.next_number(), 0);
}

#[test]
fn flicks_step_like_buttons_and_leave_the_os_its_edges_and_put_away() {
    let mut f = fixture();
    f["welcome"]["shelf"] = json!(2);
    f["scene"]["scene"]["shelf"] = json!(1);
    let mut h = shared(&f);
    present(&mut h, 0);
    let mut input = PanelInput::default();
    let mut now = 500;
    for (x, y, dx, dy, expected) in [
        (80., 70., 0., 30., Action::Step(Button::Top)),
        (80., 70., 0., -30., Action::Step(Button::Bottom)),
        (80., 70., 30., 0., Action::Dismiss("w".into())),
        (15., 70., 30., 0., Action::Shelf),
        (80., 15., 0., 30., Action::Tiles),
    ] {
        input.sample(&mut h, Sample::at(x, y), now);
        let (row, action) = input.sample(&mut h, Sample::at(x + dx, y + dy), now + 50);
        assert_eq!(row, RowAction::Pass);
        assert_eq!(action, expected);
        if let Action::Step(b) = action {
            assert!(h.press(b));
            let display = present(&mut h, now + 60);
            assert_eq!(
                words(&display)[1],
                if b == Button::Top {
                    "1–4/8"
                } else {
                    "5–8/8"
                }
            );
        }
        input.sample(&mut h, Sample::up(), now + 80);
        now += 500;
    }
    assert_eq!(
        input.tap(&mut h, 85., 25., now),
        (RowAction::Pass, Action::Tap("w".into()))
    );
    assert_eq!(input.out.next_number(), 0);
}

#[test]
fn identical_geometry_cannot_revive_old_pages_or_a_previous_connection() {
    let f = fixture();
    let mut h = shared(&f);
    let frame = h.frame.clone().unwrap();
    let old = compose(&h).unwrap();
    present(&mut h, 0);
    let mut input = PanelInput::default();
    input.sample(&mut h, Sample::at(80., 70.), 500);
    assert!(h.press(Button::Top));
    assert_eq!(h.row_hit(80., 70., 500), None);
    present(&mut h, 510);
    assert_eq!(
        input.sample(&mut h, Sample::up(), 580).0,
        RowAction::Consumed
    );
    assert_eq!(h.row_hit(80., 70., 910), Some((0, true)));
    old.present(&mut h, &frame, 920);
    assert_eq!(h.row_hit(80., 70., 1400), None);
    assert!(!h.row_down("w", 4));
    let old = compose(&h).unwrap();
    assert!(h.press(Button::Bottom));
    assert!(h.press(Button::Top));
    old.present(&mut h, &frame, 1500);
    assert_eq!(h.row_hit(80., 70., 2000), None);
    present(&mut h, 2100);
    let old = compose(&h).unwrap();
    input.sample(&mut h, Sample::at(80., 70.), 2500);
    h.reset();
    assert!(compose(&h).is_none());
    connect(&mut h, &f);
    receive(&mut h, &f["define"]);
    receive(&mut h, &f["scene"]);
    old.present(&mut h, &frame, 2510);
    assert_eq!(h.row_hit(80., 70., 2520), None);
    present(&mut h, 2520);
    assert_eq!(
        input.sample(&mut h, Sample::up(), 2580).0,
        RowAction::Consumed
    );
    assert_eq!(input.out.next_number(), 0);
}

#[test]
fn covers_motion_and_changes_under_a_finger_require_fresh_pixels_and_a_new_tap() {
    for case in [
        "control", "dark", "motion", "talk", "surface", "patch", "middle",
    ] {
        let f = fixture();
        let mut h = shared(&f);
        let frame = h.frame.clone().unwrap();
        present(&mut h, 0);
        let mut input = PanelInput::default();
        input.sample(&mut h, Sample::at(80., 70.), 500);
        match case {
            "talk" => {
                receive(&mut h, &json!({"t":"talk","state":"thinking"}));
                assert!(compose(&h).is_none());
                receive(&mut h, &json!({"t":"talk","state":"idle"}));
                let mut fresh = f["scene"].clone();
                fresh["rowOffer"]["offer"] = json!("d".repeat(32));
                receive(&mut h, &fresh);
            }
            "surface" => {
                let mut changed = f["scene"].clone();
                changed["scene"]["panes"][0]["surface"] = json!("grey");
                receive(&mut h, &changed);
            }
            "patch" => {
                receive(&mut h, &f["patch"]);
                receive(&mut h, &next_scene(&f));
            }
            "middle" => assert!(!h.press(Button::Middle)),
            _ => {
                let panel = Panel {
                    control: case == "control",
                    lit: case != "dark",
                    ..Panel::default()
                };
                h.cover_rows(cover(&panel).covered() || case == "motion");
                assert!(compose(&h).is_none());
                assert!(!h.press(Button::Top));
                h.cover_rows(false);
                assert_eq!(h.frame.as_ref(), Some(&frame));
            }
        }
        if case != "middle" {
            assert_eq!(h.row_hit(80., 70., 520), None, "{case}");
        }
        present(&mut h, 530);
        assert_eq!(
            input.sample(&mut h, Sample::up(), 580).0,
            RowAction::Consumed,
            "{case}"
        );
        assert_eq!(sent(input.tap(&mut h, 80., 70., 930))["row"], 4);
    }
}

#[test]
fn ordinary_lists_peeks_and_splits_use_the_normal_pane_rules() {
    let f = fixture();
    let mut h = Hub::default();
    for frame in ["welcome", "define", "scene"] {
        receive(&mut h, &f[frame]);
    }
    assert!(compose(&h).is_none());
    let mut h = shared(&f);
    let before = h.frame.clone().unwrap();
    present(&mut h, 0);
    let mut peek = f["scene"].clone();
    peek.as_object_mut().unwrap().remove("rowOffer");
    peek["scene"]["peek"] =
        json!({"widget":"ask","edge":"bottom","size":"strip","length":34,"surface":"black"});
    receive(&mut h, &peek);
    assert!(compose(&h).is_none());
    let split = json!({"t":"scene","scene":{"profile":"square-240","layout":"stack","panes":[
        {"widget":"w","length":119,"size":"half","surface":"black"},
        {"widget":"ask","length":119,"size":"half","surface":"white"}]}});
    receive(&mut h, &split);
    let smaller = h.frame.clone().unwrap();
    assert!(compose(&h).is_none());
    let mut input = PanelInput::default();
    // Until the split is visible the same coordinates still belong to the old page.
    assert_eq!(
        input.tap(&mut h, 80., 70., 300),
        (RowAction::Consumed, Action::None)
    );
    h.settled_rows(&smaller, None);
    assert_eq!(
        input.tap(&mut h, 80., 70., 500),
        (RowAction::Pass, Action::Tap("w".into()))
    );
    receive(&mut h, &f["scene"]);
    let moving = interpolate(&smaller, &before, 0.5, 960);
    assert!(h.compose_rows(&moving, &FontMeasure, None).is_none());
    assert_eq!(h.row_hit(80., 70., 600), None);

    let mut ordinary = f["define"].clone();
    ordinary.as_object_mut().unwrap().remove("rowDrawing");
    ordinary["rev"] = json!(2);
    receive(&mut h, &ordinary);
    assert!(compose(&h).is_none());
}

#[test]
fn failure_feedback_borrows_the_byline_without_changing_the_rows() {
    let f = fixture();
    for (reason, expected) in [
        ("stale", ["List changed.", "Check again."]),
        ("unavailable", ["Couldn't confirm save.", "Check the list."]),
    ] {
        let mut h = shared(&f);
        let before = present(&mut h, 0);
        let mut input = PanelInput::default();
        let event = sent(input.tap(&mut h, 80., 70., 500));
        receive(
            &mut h,
            &json!({"t":"ack","n":event["n"],"rowResult":reason}),
        );
        let result = h.take_row_result().unwrap();
        let frame = h.frame.clone().unwrap();
        let page = h.compose_rows(&frame, &FontMeasure, Some(result)).unwrap();
        assert_eq!(words(&page.display)[..2], expected);
        assert_eq!(words(&page.display)[2..], words(&before)[2..]);
        page.present(&mut h, &frame, 600);
        assert_eq!(state(&h), RowState::Current);
        assert_eq!(h.row_hit(80., 70., 1100), None);
    }
    assert_eq!(RowResult::Saved.feedback(), None);
    assert_eq!(
        RowResult::Unknown.feedback(),
        RowResult::Unavailable.feedback()
    );
}

#[test]
fn pending_rows_consume_the_whole_tap_even_when_a_split_arrives() {
    let f = fixture();
    let mut h = shared(&f);
    let mut input = PanelInput::default();
    present(&mut h, 0);
    sent(input.tap(&mut h, 80., 70., 500));
    input.sample(&mut h, Sample::at(80., 70.), 620);
    let split = json!({"t":"scene","scene":{"profile":"square-240","layout":"stack","panes":[
        {"widget":"other","length":119,"size":"half","surface":"black"},
        {"widget":"w","length":119,"size":"half","surface":"white"}]}});
    receive(&mut h, &split);
    assert_eq!(
        input.sample(&mut h, Sample::up(), 690),
        (RowAction::Consumed, Action::None)
    );
}

#[test]
fn byline_navigation_works_while_the_save_is_pending() {
    let mut h = shared(&fixture());
    let mut input = PanelInput::default();
    present(&mut h, 0);
    sent(input.tap(&mut h, 80., 70., 500));
    assert_eq!(
        input.tap(&mut h, 85., 25., 620),
        (RowAction::Pass, Action::Tap("w".into()))
    );
}

#[test]
fn first_focus_uses_the_latest_unfinished_row() {
    let mut f = fixture();
    f["define"]["elements"][0]["props"]["rows"][3]["state"] = json!("current");
    f["define"]["elements"][0]["props"]["rows"][4]["state"] = json!("todo");
    let mut h = Hub::default();
    connect(&mut h, &f);
    receive(&mut h, &f["define"]);
    receive(&mut h, &f["patch"]);
    receive(&mut h, &next_scene(&f));
    assert_eq!(words(&present(&mut h, 0))[1], "5–8/8");
}
