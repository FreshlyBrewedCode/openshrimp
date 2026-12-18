//! Touch: the recogniser against the shared traces (`packages/schema/touch-gestures.json`, which
//! the simulator plays too), the controller's report, the hit areas, the rule set per screen
//! (the scene, the control centre, the overlay) and the wake.

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use super::cst92xx::{self, Map, Report};
use super::rules::{self, Action, Scene};
use super::target::{self, option_areas, Roster, Target};
use super::*;
use crate::buttons::Button;
use crate::control::{Control, Effect, Link, Page, Status};
use crate::font::EstimateMeasure;
use crate::frame::{frame_of, Frame, Rect};
use crate::idle::{Idle, IdleSettings};
use crate::overlay::Overlay;
use crate::protocol::{Event, HubMessage, Scene as HubScene, Talk, TalkState};
use crate::widget::Widget;

const M: EstimateMeasure = EstimateMeasure;
const NOW: Ms = 1_765_000_000_000;

// ---------- the recogniser: the shared traces ----------

fn show(t: &Touch) -> String {
    match *t {
        Touch::Down { x, y } => format!("down {x} {y}"),
        Touch::Cancel => "cancel".into(),
        Touch::Gesture(Gesture::Tap { x, y }) => format!("tap {x} {y}"),
        Touch::Gesture(Gesture::Flick { dir, x, y, edge }) => {
            format!(
                "flick {} {x} {y}{}",
                dir.name(),
                if edge { " edge" } else { "" }
            )
        }
    }
}

#[test]
fn the_recogniser_plays_every_shared_trace() {
    let json: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../packages/schema/touch-gestures.json"
    ))
    .unwrap();
    let cases = json["cases"].as_array().unwrap();
    assert!(cases.len() >= 15);
    for c in cases {
        let name = c["name"].as_str().unwrap();
        let mut events: Vec<(Ms, Option<Sample>)> = c["samples"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| {
                let n = |i: usize| s[i].as_f64().unwrap();
                (
                    n(0) as Ms,
                    Some(Sample {
                        contacts: n(1) as u8,
                        x: n(2) as f32,
                        y: n(3) as f32,
                    }),
                )
            })
            .collect();
        for p in c["poll"].as_array().into_iter().flatten() {
            events.push((p.as_i64().unwrap(), None));
        }
        events.sort_by_key(|e| e.0);
        let mut r = Recogniser::default();
        let mut out = Vec::new();
        for (t, s) in events {
            let got = match s {
                Some(s) => r.feed(s, t),
                None => r.poll(t),
            };
            out.extend(got.map(|g| show(&g)));
        }
        let want: Vec<String> = c["expect"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e.as_str().unwrap().to_string())
            .collect();
        assert_eq!(out, want, "{name}");
    }
}

#[test]
fn the_numbers_are_the_rounds() {
    // R7TouchTargets: 44 units is a fingertip (7 mm), a tap moves under 12 (2 mm), a flick
    // travels 24 (4 mm) within 0.4 s, the top band is 24, a grip rests 0.5 s.
    assert_eq!(
        (TARGET, NAVIGATE, TAP_TRAVEL, FLICK_TRAVEL, EDGE_BAND),
        (44.0, 30.0, 12.0, 24.0, 24.0)
    );
    assert_eq!(
        (TAP_MS, FLICK_MS, PALM_QUIET_MS, LIVE_MS),
        (500, 400, 500, 400)
    );
}

#[test]
fn a_resting_finger_asks_for_the_clock_and_is_down_until_it_lifts() {
    let mut r = Recogniser::default();
    assert_eq!(r.next_at(), None);
    assert!(!r.down());
    r.feed(Sample::at(10.0, 10.0), 100);
    assert_eq!(r.next_at(), Some(100 + TAP_MS));
    assert!(r.down());
    assert_eq!(r.poll(100 + TAP_MS - 1), None);
    assert_eq!(r.poll(100 + TAP_MS), Some(Touch::Cancel));
    assert_eq!(r.next_at(), None);
    assert!(r.down(), "spent, still on the glass");
    assert_eq!(r.feed(Sample::up(), 900), None);
    assert!(!r.down());
}

// ---------- the controller ----------

fn report(points: u8, event: u8, x: u16, y: u16) -> [u8; cst92xx::REPORT_LEN] {
    let mut b = [0u8; cst92xx::REPORT_LEN];
    b[0] = 0x10 | event;
    b[1] = (x >> 4) as u8;
    b[2] = (y >> 4) as u8;
    b[3] = ((x & 0x0F) << 4) as u8 | (y & 0x0F) as u8;
    b[5] = points;
    b[6] = cst92xx::ACK;
    b
}

#[test]
fn the_report_is_parsed_as_the_sources_read_it() {
    let r = cst92xx::parse(&report(1, 0x06, 0x123, 0x0AB)).unwrap();
    assert_eq!(
        r,
        Report {
            contacts: 1,
            x: 0x123,
            y: 0x0AB
        }
    );
    // A lift: no point, or the first point no longer touching.
    assert_eq!(cst92xx::parse(&report(0, 0x00, 0, 0)).unwrap().contacts, 0);
    assert_eq!(cst92xx::parse(&report(1, 0x00, 5, 5)).unwrap().contacts, 0);
    // Two fingers stay two, whatever the first one does.
    assert_eq!(cst92xx::parse(&report(2, 0x06, 5, 5)).unwrap().contacts, 2);
    assert_eq!(
        cst92xx::parse(&report(0x82, 0x06, 5, 5)).unwrap().contacts,
        2
    );
    // Not a report: byte 6 is not the acknowledge, or byte 0 is.
    let mut b = report(1, 0x06, 5, 5);
    b[6] = 0;
    assert_eq!(cst92xx::parse(&b), None);
    let mut b = report(1, 0x06, 5, 5);
    b[0] = cst92xx::ACK;
    assert_eq!(cst92xx::parse(&b), None);
    assert_eq!(
        cst92xx::chip(&[0x01, 0x00, 0x17, 0x92]),
        cst92xx::CHIP_CST9217
    );
}

#[test]
fn the_board_maps_the_controllers_axes_as_both_waveshare_sources_do() {
    // Arduino's lcd_touch.cpp: y = x_raw, x = 480 - y_raw (pixels), in units halved.
    let s = Map::BOARD.sample(&Report {
        contacts: 1,
        x: 100,
        y: 40,
    });
    assert_eq!((s.x, s.y), ((479.0 - 40.0) / 2.0, 50.0));
    // The four corners land on the screen's.
    let at = |x, y| {
        let s = Map::BOARD.sample(&Report { contacts: 1, x, y });
        (s.x, s.y)
    };
    assert_eq!(at(0, 479), (0.0, 0.0));
    assert_eq!(at(479, 0), (239.5, 239.5));
    // Out of range is clamped; the bits round-trip (`tune touch_map=`).
    assert_eq!(at(900, 900), (0.0, 239.5));
    for b in 0..8 {
        assert_eq!(Map::from_bits(b).bits(), b);
    }
    assert_eq!(Map::BOARD.bits(), 3);
}

// ---------- hit areas ----------

fn rect(x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect { x, y, w, h }
}

#[test]
fn buttons_of_46_are_their_own_hit_areas() {
    let b = [
        rect(30.0, 170.0, 85.0, 46.0),
        rect(125.0, 170.0, 85.0, 46.0),
    ];
    assert_eq!(option_areas(b, rect(0.0, 0.0, 240.0, 240.0)), b);
}

#[test]
fn lower_buttons_grow_into_the_padding_and_meet_in_the_middle() {
    // A half (120 high): buttons of 40 near its bottom reach down to the pane's edge.
    let pane = rect(0.0, 120.0, 240.0, 120.0);
    let [a, b] = option_areas(
        [
            rect(30.0, 184.0, 86.0, 40.0),
            rect(124.0, 184.0, 86.0, 40.0),
        ],
        pane,
    );
    assert_eq!(a, rect(0.0, 184.0, 120.0, 56.0));
    assert_eq!(b, rect(120.0, 184.0, 120.0, 56.0));
    // A third (80): buttons of 34 take the pane's lower 44 (or more), split in the middle.
    let pane = rect(0.0, 80.0, 240.0, 80.0);
    let [a, b] = option_areas(
        [
            rect(30.0, 120.0, 86.0, 34.0),
            rect(124.0, 120.0, 86.0, 34.0),
        ],
        pane,
    );
    assert_eq!((a.y, a.h, a.x + a.w, b.x), (116.0, 44.0, 120.0, 120.0));
    for r in [a, b] {
        assert!(r.w >= TARGET && r.h >= TARGET, "{r:?}");
    }
}

fn define(json: &str) -> Widget {
    match HubMessage::parse(json).unwrap() {
        HubMessage::Define(w) => w,
        m => panic!("not a define: {m:?}"),
    }
}

fn ask(id: &str) -> Widget {
    define(&format!(
        r#"{{"t":"define","id":"{id}","rev":1,"status":"needs-you","kind":"agent","elements":[
            {{"key":"label","type":"Label","props":{{"text":"docs"}}}},
            {{"key":"q","type":"Headline","props":{{"text":"Delete the dist folder?"}}}},
            {{"key":"pick","type":"Choice","props":{{"options":[
                {{"label":"Keep","value":"keep"}},{{"label":"Delete","value":"delete"}}]}}}}]}}"#
    ))
}

fn agent(id: &str, status: &str) -> Widget {
    define(&format!(
        r#"{{"t":"define","id":"{id}","rev":1,"status":"{status}","kind":"agent","elements":[
            {{"key":"label","type":"Label","props":{{"text":"{id}"}}}},
            {{"key":"h","type":"Headline","props":{{"text":"Display driver ported"}}}}]}}"#
    ))
}

fn scene(json: &str) -> Frame {
    frame_of(&HubScene::parse(json).unwrap())
}

fn focus(id: &str, surface: &str) -> Frame {
    scene(&format!(
        r#"{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{id}","size":"full","length":240,"surface":"{surface}"}}]}}"#
    ))
}

fn split(a: &str, sa: &str, b: &str, sb: &str) -> Frame {
    scene(&format!(
        r#"{{"profile":"square-240","layout":"stack","direction":"vertical","panes":[
            {{"widget":"{a}","size":"half","length":119,"surface":"{sa}"}},
            {{"widget":"{b}","size":"half","length":119,"surface":"{sb}"}}]}}"#
    ))
}

fn widgets(list: &[Widget]) -> BTreeMap<String, Widget> {
    list.iter().map(|w| (w.id.clone(), w.clone())).collect()
}

fn hit(f: &Frame, ws: &BTreeMap<String, Widget>, done: &[&str], x: f32, y: f32) -> Target {
    target::at(f, &|id| ws.get(id), &|id| done.contains(&id), NOW, &M, x, y)
}

#[test]
fn every_option_on_screen_has_a_hit_area_of_44_and_they_never_overlap() {
    let ws = widgets(&[ask("ask"), agent("api", "working")]);
    for f in [
        focus("ask", "orange"),
        split("api", "grey", "ask", "orange"),
    ] {
        let p = f.panes.iter().find(|p| p.widget == "ask").unwrap();
        let (choice, [a, b]) = target::options(p, ws.get("ask").unwrap(), NOW, &M).unwrap();
        assert_eq!(choice.key, "pick");
        assert_eq!(choice.options[0].1, "keep");
        for r in [a, b] {
            assert!(r.w >= TARGET && r.h >= TARGET, "{r:?}");
            assert!(p.rect.contains(r.x, r.y), "inside its pane: {r:?}");
        }
        assert!(a.x + a.w <= b.x, "{a:?} {b:?}");
        // The middle of each area hits that option.
        for (i, r) in [a, b].iter().enumerate() {
            match hit(&f, &ws, &[], r.x + r.w / 2.0, r.y + r.h / 2.0) {
                Target::Option { index, .. } => assert_eq!(index, i),
                t => panic!("{t:?}"),
            }
        }
    }
}

#[test]
fn a_point_hits_a_peek_first_then_a_pane_and_an_answered_ask_has_no_options() {
    let ws = widgets(&[ask("ask"), agent("api", "working"), agent("done", "notice")]);
    let f = split("api", "grey", "ask", "orange");
    assert_eq!(
        hit(&f, &ws, &[], 120.0, 40.0),
        Target::Pane {
            widget: "api".into(),
            peek: false
        }
    );
    // On the separator between the halves: the nearest pane.
    assert!(matches!(
        hit(&f, &ws, &[], 120.0, 119.5),
        Target::Pane { .. }
    ));
    // An answered ask: its buttons take no touches, the pane still navigates.
    let p = f.panes.iter().find(|p| p.widget == "ask").unwrap();
    let (_, [a, _]) = target::options(p, ws.get("ask").unwrap(), NOW, &M).unwrap();
    assert_eq!(
        hit(&f, &ws, &["ask"], a.x + 4.0, a.y + 4.0),
        Target::Pane {
            widget: "ask".into(),
            peek: false
        }
    );
    let peek = scene(
        r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"api","size":"full","length":240,"surface":"grey"}],
            "peek":{"widget":"done","edge":"bottom","size":"strip","length":34,"surface":"white"}}"#,
    );
    assert_eq!(
        hit(&peek, &ws, &[], 120.0, 225.0),
        Target::Pane {
            widget: "done".into(),
            peek: true
        }
    );
    // The empty screen is nothing; the device's own panes are nothing to the scene's rules.
    assert_eq!(
        act(&focus("~link", "black"), &ws, true, tap(120.0, 120.0)),
        Action::None
    );
    let empty = scene(r#"{"profile":"square-240","layout":"focus","panes":[]}"#);
    assert_eq!(hit(&empty, &ws, &[], 120.0, 120.0), Target::Nothing);
}

#[test]
fn the_roster_picks_the_nearest_icon_inside_it() {
    let area = rect(30.0, 150.0, 180.0, 72.0);
    let centres: Vec<(f32, f32)> = (0..12)
        .map(|i| (45.0 + (i % 6) as f32 * 30.0, 168.0 + (i / 6) as f32 * 36.0))
        .collect();
    let c = || centres.iter().copied().enumerate();
    assert_eq!(target::roster(area, c(), 46.0, 170.0), Roster::Icon(0));
    assert_eq!(target::roster(area, c(), 61.0, 200.0), Roster::Icon(7));
    assert_eq!(target::roster(area, c(), 120.0, 100.0), Roster::Outside);
    assert_eq!(
        target::roster(area, core::iter::empty(), 46.0, 170.0),
        Roster::Outside
    );
    // (`ROSTER_STEPS_ON` is off: the fallback waits for the panel.)
}

// ---------- the rule set: the scene ----------

fn act(f: &Frame, ws: &BTreeMap<String, Widget>, live: bool, g: Gesture) -> Action {
    rules::scene(
        &g,
        &Scene {
            frame: f,
            widget: &|id| ws.get(id),
            answered: &|_| false,
            live,
            now: NOW,
            measure: &M,
            grid: None,
            shelf: crate::shelf::HUB_HIDES,
        },
    )
}

// ---------- the grid's roster (#223) ----------

/// A grid of `n` agents shown alone full screen, on the device's hub state.
fn grid_hub(n: usize) -> crate::hub::Hub {
    let items: Vec<String> = (0..n)
        .map(|i| format!(r#"{{"id":"s{i}","name":"s{i}","headline":"On it","status":"working"}}"#))
        .collect();
    let mut h = crate::hub::Hub::default();
    for m in [
        format!(
            r#"{{"t":"define","id":"g","rev":1,"status":"working","kind":"agent","elements":[{{"key":"g","type":"Entities","props":{{"items":[{}]}}}}]}}"#,
            items.join(",")
        ),
        r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"g","size":"full","length":240,"surface":"black"}]}}"#.to_string(),
    ] {
        h.apply(crate::protocol::HubMessage::parse(&m).unwrap());
    }
    h
}

/// A gesture on the grid the way the firmware asks: the widgets as sent, the hub's grid.
fn grid_act(h: &crate::hub::Hub, g: Gesture) -> Action {
    rules::scene(
        &g,
        &Scene {
            frame: &focus("g", "black"),
            widget: &|id| h.widget(id),
            answered: &|_| false,
            live: true,
            now: NOW,
            measure: &M,
            grid: h.pointer_grid(),
            shelf: crate::shelf::HUB_HIDES,
        },
    )
}

/// Where the roster draws each place (screen units: the pane is the screen), from the layout.
fn places(h: &crate::hub::Hub) -> Vec<(f32, f32)> {
    places_of(h, "g")
}

fn places_of(h: &crate::hub::Hub, id: &str) -> Vec<(f32, f32)> {
    use crate::layout::{layout, Draw, Pane, Part};
    let f = focus(id, "black");
    let p = &f.panes[0];
    let l = layout(
        h.widget(id).unwrap(),
        &Pane {
            size: p.layout_size(),
            corners: p.content_corners(),
            surface: Some(p.surface),
            step: None,
            answer: None,
        },
        NOW,
        &M,
    );
    let mut out: Vec<(f32, f32)> = l
        .draws
        .iter()
        .filter_map(|k| match (k.key.part, &k.draw) {
            (Part::ItemIcon(_), Draw::Glyph { x, y, w, h, .. }) => Some((x + w / 2.0, y + h / 2.0)),
            _ => None,
        })
        .collect();
    out.extend(l.draws.iter().filter_map(|k| match (k.key.part, &k.draw) {
        (Part::More, Draw::Text(t)) => Some((t.x + t.w / 2.0, t.y + t.line_height / 2.0)),
        _ => None,
    }));
    out
}

#[test]
fn a_tap_on_a_roster_icon_points_at_it_and_the_nearest_icon_wins() {
    let h = grid_hub(12);
    let at = places(&h);
    assert_eq!(at.len(), 12);
    // On an icon, and off it towards its neighbour but still nearer to it.
    let (x, y) = at[3];
    assert_eq!(grid_act(&h, tap(x, y)), Action::Point(3));
    assert_eq!(grid_act(&h, tap(x + 12.0, y + 8.0)), Action::Point(3));
    assert_eq!(grid_act(&h, tap(x + 16.0, y)), Action::Point(4));
    // Under the second row's icons, on the pointer bar's line: still that icon.
    let (x, y) = at[8];
    assert_eq!(grid_act(&h, tap(x, y + 16.0)), Action::Point(8));
    // The pointed icon (the first) opens.
    let (x, y) = at[0];
    assert_eq!(grid_act(&h, tap(x, y)), Action::Open);
    // The hero is the pane, as before: at full screen the hub takes it back to the stack.
    assert_eq!(grid_act(&h, tap(120.0, 40.0)), Action::Tap("g".into()));
}

/// Like an option, the roster takes taps only on a scene at rest: during a move the frame's
/// places are the old scene's and the grid the new one's.
#[test]
fn a_tap_on_the_roster_during_a_move_does_nothing() {
    let mut h = grid_hub(12);
    let at = places(&h);
    let unsettled = |h: &crate::hub::Hub, x: f32, y: f32| {
        rules::scene(
            &tap(x, y),
            &Scene {
                frame: &focus("g", "black"),
                widget: &|id| h.widget(id),
                answered: &|_| false,
                live: false,
                now: NOW,
                measure: &M,
                grid: h.pointer_grid(),
                shelf: crate::shelf::HUB_HIDES,
            },
        )
    };
    assert_eq!(unsettled(&h, at[3].0, at[3].1), Action::None);
    assert_eq!(unsettled(&h, at[0].0, at[0].1), Action::None, "nor opens");
    // The hero is the pane, which navigates through a move as before.
    assert_eq!(unsettled(&h, 120.0, 40.0), Action::Tap("g".into()));
    assert!(h.press(Button::Middle));
    assert_eq!(unsettled(&h, 120.0, 120.0), Action::None, "nor goes back");
    assert_eq!(grid_act(&h, tap(120.0, 120.0)), Action::Open);
}

#[test]
fn a_tap_on_more_points_at_the_first_item_without_an_icon_and_opens_it_when_pointed() {
    let mut h = grid_hub(24);
    let at = places(&h);
    assert_eq!(at.len(), 18, "17 icons and +7");
    let (x, y) = at[17];
    assert_eq!(grid_act(&h, tap(x, y)), Action::Point(17));
    // The bar under "+N" (any item past the icons): a tap on it opens.
    assert!(h.point(20));
    assert_eq!(grid_act(&h, tap(x, y)), Action::Open);
    let (x, y) = at[2];
    assert_eq!(grid_act(&h, tap(x, y)), Action::Point(2));
}

#[test]
fn a_tap_on_the_opened_item_goes_back_and_the_roster_is_only_alone_full_screen() {
    let mut h = grid_hub(12);
    assert!(h.press(Button::Middle), "opened");
    assert_eq!(h.pointer_grid(), Some(("g", true)));
    for (x, y) in [(120.0, 40.0), (60.0, 180.0), (200.0, 220.0)] {
        assert_eq!(grid_act(&h, tap(x, y)), Action::Open, "back to the grid");
    }
    assert!(h.press(Button::Middle), "closed");
    // Text rows have no pointer: the grid is a pane like any other.
    let h3 = grid_hub(3);
    assert_eq!(h3.pointer_grid(), None);
    assert_eq!(grid_act(&h3, tap(120.0, 120.0)), Action::Tap("g".into()));
    // In a split the roster is part of the pane, and a tap opens it.
    let ws = widgets(&[h.widget("g").unwrap().clone(), agent("api", "working")]);
    assert_eq!(
        act(
            &split("g", "black", "api", "grey"),
            &ws,
            true,
            tap(60.0, 100.0)
        ),
        Action::Tap("g".into())
    );
    // Flicks step as the buttons do (the firmware asks `Hub::press` first).
    let (x, y) = places(&h)[4];
    assert_eq!(
        grid_act(&h, flick(Dir::Up, x, y)),
        Action::Step(Button::Bottom)
    );
    assert_eq!(
        grid_act(&h, flick(Dir::Down, x, y)),
        Action::Step(Button::Top)
    );
}

fn tap(x: f32, y: f32) -> Gesture {
    Gesture::Tap { x, y }
}

fn flick(dir: Dir, x: f32, y: f32) -> Gesture {
    Gesture::Flick {
        dir,
        x,
        y,
        edge: y < EDGE_BAND,
    }
}

#[test]
fn a_tap_on_a_pane_goes_to_the_hub_and_a_tap_on_an_option_answers_at_once() {
    let ws = widgets(&[ask("ask"), agent("api", "working")]);
    let f = split("api", "grey", "ask", "orange");
    assert_eq!(
        act(&f, &ws, true, tap(120.0, 50.0)),
        Action::Tap("api".into())
    );
    let p = f.panes.iter().find(|p| p.widget == "ask").unwrap();
    let (_, [a, b]) = target::options(p, ws.get("ask").unwrap(), NOW, &M).unwrap();
    for (i, r) in [a, b].iter().enumerate() {
        match act(&f, &ws, true, tap(r.x + 5.0, r.y + r.h - 2.0)) {
            Action::Answer(c, index) => {
                assert_eq!((c.widget.as_str(), index), ("ask", i));
            }
            x => panic!("{x:?}"),
        }
        // Not live yet (moving, or at rest under 0.4 s): nothing, not even the pane.
        assert_eq!(act(&f, &ws, false, tap(r.x + 5.0, r.y + 5.0)), Action::None);
    }
    // Full screen: a tap anywhere but on an option is the pane's.
    let f = focus("api", "grey");
    assert_eq!(
        act(&f, &ws, true, tap(200.0, 200.0)),
        Action::Tap("api".into())
    );
}

#[test]
fn flicks_step_up_is_next_and_down_is_previous_and_the_edge_opens_the_tiles() {
    let ws = widgets(&[ask("ask"), agent("api", "working")]);
    let f = focus("api", "grey");
    assert_eq!(
        act(&f, &ws, true, flick(Dir::Up, 120.0, 200.0)),
        Action::Step(Button::Bottom)
    );
    assert_eq!(
        act(&f, &ws, true, flick(Dir::Down, 120.0, 100.0)),
        Action::Step(Button::Top)
    );
    assert_eq!(
        act(&f, &ws, true, flick(Dir::Down, 120.0, 10.0)),
        Action::Tiles
    );
    // Flicks never answer: one that starts on an option steps.
    let f = focus("ask", "orange");
    assert_eq!(
        act(&f, &ws, true, flick(Dir::Up, 160.0, 200.0)),
        Action::Step(Button::Bottom)
    );
}

#[test]
fn a_sideways_flick_puts_away_what_is_not_a_question() {
    let ws = widgets(&[
        ask("ask"),
        agent("api", "working"),
        agent("done", "notice"),
        agent("idle", "calm"),
    ]);
    // Round 9 (#251): a notice is dismissed, what is alive hidden; both are `dismiss` to the hub.
    let f = split("api", "grey", "done", "white");
    for dir in [Dir::Left, Dir::Right] {
        assert_eq!(
            act(&f, &ws, true, flick(dir, 120.0, 180.0)),
            Action::Dismiss("done".into())
        );
        assert_eq!(
            act(&f, &ws, true, flick(dir, 120.0, 60.0)),
            Action::Dismiss("api".into())
        );
    }
    for (id, s, expect) in [
        ("ask", "orange", Action::None),
        ("idle", "black", Action::Dismiss("idle".into())),
        ("api", "grey", Action::Dismiss("api".into())),
    ] {
        assert_eq!(
            act(&focus(id, s), &ws, true, flick(Dir::Right, 120.0, 120.0)),
            expect,
            "{id}"
        );
    }
    // A hub older than the shelf (no `shelf` in its `welcome`): only a notice, as before.
    let older = |f: &Frame, g| {
        rules::scene(
            &g,
            &Scene {
                frame: f,
                widget: &|id| ws.get(id),
                answered: &|_| false,
                live: true,
                now: NOW,
                measure: &M,
                grid: None,
                shelf: 0,
            },
        )
    };
    assert_eq!(
        older(&f, flick(Dir::Left, 120.0, 180.0)),
        Action::Dismiss("done".into())
    );
    assert_eq!(older(&f, flick(Dir::Left, 120.0, 60.0)), Action::None);
    assert_eq!(
        older(&focus("idle", "black"), flick(Dir::Right, 120.0, 120.0)),
        Action::None
    );
}

// ---------- the rule set: the control centre ----------

fn status() -> Status {
    Status {
        percent: Some(83),
        charging: false,
        bright: 3,
        shown: 0,
        clearable: 0,
        link: Link::Hub,
        bars: 3,
        key: "7c2e".into(),
        version: "0.1.0".into(),
        time: None,
        name: None,
        hub: Some("OpenShrimp hub".into()),
    }
}

#[test]
fn a_tap_on_a_tile_rings_and_presses_it() {
    // The cells: 63 wide from 25.5, rows from 49.5.
    assert_eq!(rules::tile_at(57.0, 81.0), Some(0));
    assert_eq!(rules::tile_at(120.0, 81.0), Some(1));
    assert_eq!(rules::tile_at(183.0, 144.0), Some(5));
    assert_eq!(rules::tile_at(26.0, 50.0), Some(0), "the cell's corner");
    assert_eq!(rules::tile_at(120.0, 30.0), None, "the clock's line");
    assert_eq!(
        rules::tile_at(120.0, 190.0),
        None,
        "the words under the grid"
    );
    let st = status();
    let mut c = Control::default();
    c.open(0);
    // Brightness: one step on, the ring goes with the finger.
    assert_eq!(
        rules::control(&mut c, &tap(183.0, 81.0), 10, 10, &st, &M),
        Effect::Bright(4)
    );
    assert_eq!(c.ring, 2);
    // Battery opens its detail; a tap there goes back.
    assert_eq!(
        rules::control(&mut c, &tap(120.0, 81.0), 20, 20, &st, &M),
        Effect::None
    );
    assert_eq!(c.page, Page::Battery);
    assert_eq!(
        rules::control(&mut c, &tap(10.0, 10.0), 30, 30, &st, &M),
        Effect::None
    );
    assert_eq!(c.page, Page::Tiles);
    // Sleep: the screen goes off, the tiles close.
    assert_eq!(
        rules::control(&mut c, &tap(57.0, 81.0), 40, 40, &st, &M),
        Effect::Sleep
    );
    assert!(!c.open);
}

#[test]
fn power_off_asks_and_a_tap_answers_and_a_flick_up_closes() {
    let st = status();
    let mut c = Control::default();
    c.open(0);
    assert_eq!(
        rules::control(&mut c, &tap(183.0, 144.0), 10, 10, &st, &M),
        Effect::None
    );
    assert_eq!(c.page, Page::Confirm);
    // Cancel (left) answers and goes back to the tiles.
    let f = crate::control::confirm_frame();
    let w = crate::control::confirm_widget();
    let (_, [cancel, off]) = target::options(&f.panes[0], &w, 0, &M).unwrap();
    assert_eq!(
        rules::control(
            &mut c,
            &tap(cancel.x + 10.0, cancel.y + 10.0),
            20,
            20,
            &st,
            &M
        ),
        Effect::None
    );
    assert_eq!(c.page, Page::Tiles);
    rules::control(&mut c, &tap(183.0, 144.0), 30, 30, &st, &M);
    assert_eq!(
        rules::control(&mut c, &tap(off.x + 10.0, off.y + 10.0), 40, 40, &st, &M),
        Effect::PowerOff
    );
    let mut c = Control::default();
    c.open(0);
    assert_eq!(
        rules::control(&mut c, &flick(Dir::Up, 120.0, 200.0), 50, 50, &st, &M),
        Effect::Close
    );
    // Other flicks do nothing there.
    for d in [Dir::Down, Dir::Left, Dir::Right] {
        assert_eq!(
            rules::control(&mut c, &flick(d, 120.0, 100.0), 60, 60, &st, &M),
            Effect::None
        );
    }
}

#[test]
fn this_shrimp_answers_back_and_forget_by_a_tap_and_forget_asks_first() {
    let st = status();
    let mut c = Control::default();
    c.open(0);
    // The hub tile (the fifth): "This shrimp".
    rules::control(&mut c, &tap(120.0, 144.0), 10, 10, &st, &M);
    assert_eq!(c.page, Page::Shrimp);
    // Above the buttons: nothing (no tap goes back by accident any more).
    assert_eq!(
        rules::control(&mut c, &tap(120.0, 100.0), 20, 20, &st, &M),
        Effect::None
    );
    assert_eq!(c.page, Page::Shrimp);
    // Back: the left half of the bottom band (120 × 63).
    rules::control(&mut c, &tap(30.0, 230.0), 30, 30, &st, &M);
    assert_eq!(c.page, Page::Tiles);
    rules::control(&mut c, &tap(120.0, 144.0), 40, 40, &st, &M);
    // Forget: the right half; it asks first, "Forget <hub>?" on orange.
    assert_eq!(
        rules::control(&mut c, &tap(200.0, 190.0), 50, 50, &st, &M),
        Effect::None
    );
    assert_eq!(c.page, Page::Forget);
    let w = crate::control::forget_widget(st.hub.as_deref().unwrap());
    let f = crate::control::confirm_frame_of(&w);
    let (_, [cancel, forget]) = target::options(&f.panes[0], &w, 0, &M).unwrap();
    rules::control(
        &mut c,
        &tap(cancel.x + 10.0, cancel.y + 10.0),
        60,
        60,
        &st,
        &M,
    );
    assert_eq!(c.page, Page::Shrimp);
    rules::control(&mut c, &tap(200.0, 190.0), 70, 70, &st, &M);
    assert_eq!(
        rules::control(
            &mut c,
            &tap(forget.x + 10.0, forget.y + 10.0),
            80,
            80,
            &st,
            &M
        ),
        Effect::Forget
    );
    assert!(!c.open);
}

#[test]
fn the_devices_own_moments_take_only_their_taps() {
    use rules::{moment, Moment, On};
    // The code: a tap on its pane shows it larger, a tap on the digits does nothing; larger,
    // any tap goes back.
    assert_eq!(
        moment(&tap(120.0, 60.0), On::Code { large: false }),
        Moment::Larger
    );
    assert_eq!(
        moment(&tap(120.0, 200.0), On::Code { large: false }),
        Moment::None
    );
    assert_eq!(
        moment(&tap(120.0, 200.0), On::Code { large: true }),
        Moment::Larger
    );
    assert_eq!(
        moment(&tap(120.0, 120.0), On::CantVerify),
        Moment::ThisShrimp
    );
    assert_eq!(moment(&tap(120.0, 120.0), On::Paused), Moment::Retry);
    // The splash, a wrong code, the celebration, the empty state: no tap does anything, and
    // a flick does nothing on any of them.
    assert_eq!(moment(&tap(120.0, 120.0), On::Other), Moment::None);
    for on in [
        On::Code { large: false },
        On::CantVerify,
        On::Paused,
        On::Other,
    ] {
        assert_eq!(moment(&flick(Dir::Up, 120.0, 120.0), on), Moment::None);
    }
}

// ---------- the rule set: the overlay ----------

fn overlay(t: Talk) -> Overlay {
    let mut o = Overlay::default();
    o.hub(t, 0, &M);
    o
}

#[test]
fn the_overlay_takes_every_touch_as_its_presses() {
    let dismiss = Some(Event::Talk {
        answer: "dismiss",
        approval: None,
        rev: None,
    });
    // Approval: each pill answers from its half of the top band; a flick does nothing.
    let approval = || {
        overlay(Talk {
            approval: Some("q1".into()),
            no: Some("No".into()),
            yes: Some("Yes".into()),
            ..Talk::with_text(TalkState::Approval, "Send it to the list?")
        })
    };
    let answer = |a: &'static str| {
        Some(Event::Talk {
            answer: a,
            approval: Some("q1".into()),
            rev: None,
        })
    };
    assert_eq!(approval().touch(&tap(10.0, 40.0), 1100), answer("no"));
    assert_eq!(approval().touch(&tap(230.0, 5.0), 1100), answer("yes"));
    assert_eq!(approval().touch(&tap(120.0, 120.0), 900), None);
    assert_eq!(approval().touch(&flick(Dir::Down, 120.0, 100.0), 900), None);
    // Listening (this device's own listen): the bubble sends; a flick down dismisses; elsewhere
    // nothing.
    let mut o = Overlay::default();
    o.begin(0);
    assert_eq!(o.touch(&tap(120.0, 20.0), 900), None);
    assert_eq!(
        o.touch(&tap(120.0, 240.0 - 72.0 - 10.0), 900),
        Some(Event::ListenEnd { text: None })
    );
    // A listening it only shows (the hub's after a reconnect): the tap listens here.
    let mut o = overlay(Talk::of(TalkState::Listening));
    assert_eq!(
        o.touch(&tap(120.0, 240.0 - 72.0 - 10.0), 900),
        Some(Event::ListenStart { audio: None })
    );
    let mut o = overlay(Talk::of(TalkState::Listening));
    assert_eq!(o.touch(&flick(Dir::Down, 120.0, 60.0), 900), dismiss);
    // A reply that ends: a tap anywhere sends it away; one that awaits only on a flick down.
    let mut o = overlay(Talk::with_text(TalkState::Reply, "Ten legs."));
    assert_eq!(o.touch(&tap(30.0, 30.0), 900), dismiss);
    let mut o = overlay(Talk {
        awaits: true,
        ..Talk::with_text(TalkState::Reply, "Which one?")
    });
    assert_eq!(o.touch(&tap(120.0, 150.0), 900), None);
    assert_eq!(o.touch(&flick(Dir::Up, 120.0, 150.0), 900), None);
    assert_eq!(o.touch(&flick(Dir::Down, 120.0, 100.0), 900), dismiss);
    // An error closes on any tap and says nothing.
    let mut o = overlay(Talk::with_text(TalkState::Error, "No brain."));
    assert_eq!(o.touch(&tap(30.0, 200.0), 900), None);
    assert!(!o.open());
}

// ---------- accidents: the wake ----------

#[test]
fn the_first_touch_on_a_dark_screen_only_wakes_and_the_sleep_tile_wants_a_button() {
    let mut i = Idle::new(IdleSettings::default(), 0);
    assert_eq!(i.touch(10), Some(false), "active: a touch is activity");
    let off = IdleSettings::default().off_after + 1000;
    i.update(off);
    assert_ne!(i.power(), crate::idle::Power::Active);
    assert_eq!(i.touch(off + 10), Some(true), "it only woke the screen");
    assert_eq!(i.touch(off + 20), Some(false));
    i.sleep(off + 30);
    assert!(i.slept());
    assert_eq!(i.touch(off + 40), None, "the Sleep tile: touch is ignored");
    assert_eq!(i.touch(off + 50), None);
    assert!(i.press(off + 60), "a button wakes it");
    assert!(!i.slept());
    assert_eq!(i.touch(off + 70), Some(false));
}

// ---------- an option is live only if it stood still before the finger landed ----------

#[test]
fn an_option_is_live_only_after_standing_still_before_the_finger_landed() {
    // The scene at rest since 1000: a finger landing 400 ms later may answer.
    assert!(live(1000 + LIVE_MS, false, 1000, None));
    assert!(!live(1000 + LIVE_MS - 1, false, 1000, None));
    // Anything moving: never.
    assert!(!live(10_000, true, 1000, None));
}

#[test]
fn an_ask_that_arrives_under_a_resting_finger_answers_nothing() {
    // The finger lands at 5000 on empty black; the ask's scene arrives at 5050 and the tap is
    // released at 5480 (a tap may last up to TAP_MS): counted from the landing, the scene was
    // not still before it, so the option is not live (counted from the release it would be).
    let (down, arrived, up) = (5000, 5050, 5480);
    const { assert!(TAP_MS > LIVE_MS, "a tap outlasts the live time") };
    assert!(up - arrived >= LIVE_MS);
    assert!(!live(down, false, arrived, None));
}

#[test]
fn a_widget_that_changed_in_place_is_not_live_for_a_while() {
    // The scene stood still long ago, but the ask's widget was patched (a new question) just
    // before the finger landed, or after it: not live.
    assert!(!live(9000, false, 1000, Some(8800)));
    assert!(!live(9000, false, 1000, Some(9100)));
    assert!(live(9000, false, 1000, Some(9000 - LIVE_MS)));
}

/// Review of #197: a double tap on the "Older hub" card's pill: the first tap opens the question,
/// the second lands on it under the finger 50 ms later and would say Yes (a downgrade) though the
/// person never saw the question. #194's review fixed exactly this for
/// the trust question (an input that began before the question appeared, plus 500 ms, never
/// answers it).
#[test]
fn review_197_a_double_tap_on_the_older_screen_does_not_say_yes_to_going_back() {
    use crate::update::lifeline::{older, HubImage, Lifeline};
    let st = status();
    let l = Lifeline {
        v: 3,
        oldest: 2,
        hub: "0.2.0".into(),
        images: alloc::vec![HubImage {
            board: "c6".into(),
            version: "0.2.0".into(),
            order: 4,
            image: [1; 32],
        }],
    };
    let running = crate::update::Running {
        order: 9,
        sha256: [0x5c; 32],
    };
    let o = older(&l, 5, "c6", &running, Some("0.3.0"), 0);
    let w = crate::control::go_back_widget(&o).unwrap();
    let f = crate::control::confirm_frame_of(&w);
    let (_, [_, yes]) = target::options(&f.panes[0], &w, 0, &M).unwrap();
    let (x, y) = (yes.x + 10.0, yes.y + 10.0);
    let mut c = Control::default();
    c.ask_older(o, 0);
    // A tap off the pill does nothing: the card stands.
    rules::control(&mut c, &tap(60.0, 120.0), 9_000, 9_000, &st, &M);
    rules::control(&mut c, &tap(60.0, 20.0), 9_100, 9_100, &st, &M);
    assert_eq!(c.page, Page::Older);
    // First tap (at 10 000 ms) on the pill; the question appears.
    rules::control(&mut c, &tap(180.0, 20.0), 10_000, 10_000, &st, &M);
    assert_eq!(c.page, Page::GoBack);
    // The second tap of the double tap, 50 ms later, on the same spot.
    assert_eq!(
        rules::control(&mut c, &tap(x, y), 10_050, 10_050, &st, &M),
        Effect::None,
        "the second tap of a double tap said Yes to going back"
    );
}

// ---------- the shelf (#252) ----------

/// The shelf open: `os:shelf`, a roster grid of `n` hidden widgets, alone full screen.
fn shelf_hub(n: usize) -> crate::hub::Hub {
    let items: Vec<String> = (0..n)
        .map(|i| format!(r#"{{"id":"w{i}","name":"w{i}","headline":"On it","status":"working"}}"#))
        .collect();
    let mut h = crate::hub::Hub::default();
    for m in [
        format!(
            r#"{{"t":"define","id":"os:shelf","rev":0,"status":"calm","elements":[{{"key":"items","type":"Entities","props":{{"items":[{}],"roster":true,"title":"Shelf"}}}}]}}"#,
            items.join(",")
        ),
        r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"os:shelf","size":"full","length":240,"surface":"black"}]}}"#.to_string(),
    ] {
        h.apply(crate::protocol::HubMessage::parse(&m).unwrap());
    }
    h
}

#[test]
fn on_the_shelf_middle_the_hero_and_the_pointed_icon_bring_back_another_icon_points() {
    let mut h = shelf_hub(2);
    assert_eq!(h.shelf_choice(), Some(("items".into(), "w0".into())));
    // Middle is not #222's open here: the firmware sends `choose` instead.
    assert!(!h.press(Button::Middle));
    assert!(h.opened().is_none());
    let act = |h: &crate::hub::Hub, g| {
        rules::scene(
            &g,
            &Scene {
                frame: &focus(crate::shelf::SHELF_WIDGET, "black"),
                widget: &|id| h.widget(id),
                answered: &|_| false,
                live: true,
                now: NOW,
                measure: &M,
                grid: h.pointer_grid(),
                shelf: crate::shelf::HUB_OPENS,
            },
        )
    };
    let at = places_of(&h, crate::shelf::SHELF_WIDGET);
    assert_eq!(at.len(), 2, "a roster from the first widget");
    assert_eq!(act(&h, tap(at[0].0, at[0].1)), Action::Bring);
    assert_eq!(act(&h, tap(at[1].0, at[1].1)), Action::Point(1));
    assert_eq!(act(&h, tap(120.0, 80.0)), Action::Bring, "the hero");
    // Right steps the bar; past the last the press goes to the hub (which closes the shelf).
    assert!(h.press(Button::Bottom));
    assert_eq!(h.shelf_choice(), Some(("items".into(), "w1".into())));
    assert!(!h.press(Button::Bottom));
    // On any other screen: nothing to bring back.
    assert_eq!(grid_hub(5).shelf_choice(), None);
}

#[test]
fn a_rightward_flick_from_the_left_edge_opens_the_shelf_or_does_nothing_any_other_puts_away() {
    let ws = widgets(&[agent("api", "working")]);
    let f = scene(
        r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"api","size":"full","length":240,"surface":"grey"}],"shelf":1}"#,
    );
    let at = |hub: u8, g| {
        rules::scene(
            &g,
            &Scene {
                frame: &f,
                widget: &|id| ws.get(id),
                answered: &|_| false,
                live: true,
                now: NOW,
                measure: &M,
                grid: None,
                shelf: hub,
            },
        )
    };
    assert_eq!(at(2, flick(Dir::Right, 10.0, 120.0)), Action::Shelf);
    assert_eq!(
        at(2, flick(Dir::Right, SHELF_BAND - 0.5, 120.0)),
        Action::Shelf
    );
    assert_eq!(
        at(2, flick(Dir::Right, SHELF_BAND, 120.0)),
        Action::Dismiss("api".into()),
        "outside the band: the flick to the side"
    );
    assert_eq!(
        at(2, flick(Dir::Left, 10.0, 120.0)),
        Action::Dismiss("api".into())
    );
    // A hub that does not open it: from the band, nothing (never a put-away there).
    assert_eq!(at(1, flick(Dir::Right, 10.0, 120.0)), Action::None);
    // Nothing on the shelf (the hint may show for what waits for room): nothing.
    let empty = focus("api", "grey");
    let g = flick(Dir::Right, 10.0, 120.0);
    let a = rules::scene(
        &g,
        &Scene {
            frame: &empty,
            widget: &|id| ws.get(id),
            answered: &|_| false,
            live: true,
            now: NOW,
            measure: &M,
            grid: None,
            shelf: 2,
        },
    );
    assert_eq!(a, Action::None);
}

#[test]
fn an_agent_opened_from_the_grid_is_never_put_away_back_to_the_grid_first() {
    // #244 opens the pointed agent full screen on the device; a hold or a flick would hide the
    // whole grid under a word drawn over one agent (#251 review): nothing until back.
    let mut h = grid_hub(5);
    h.shelf = crate::shelf::HUB_HIDES;
    let side = flick(Dir::Right, 120.0, 120.0);
    assert_eq!(grid_act(&h, side), Action::Dismiss("g".into()));
    assert!(h.put_away("g").is_some());
    assert!(
        h.press(crate::buttons::Button::Middle),
        "middle opens the agent"
    );
    assert_eq!(h.opened(), Some("g"));
    assert_eq!(grid_act(&h, side), Action::None);
    assert_eq!(h.put_away("g"), None, "the hold of left: no word, no ring");
    assert!(h.press(crate::buttons::Button::Middle), "back to the grid");
    assert_eq!(grid_act(&h, side), Action::Dismiss("g".into()));
    assert!(h.put_away("g").is_some());
}

#[test]
fn under_a_question_s_peek_the_shelf_keeps_its_bar_and_its_choice() {
    // Round 9: nothing orange waits out of sight. The question peeks over the open shelf for as
    // long as it is open, and the shelf still takes the buttons and its roster's taps.
    let mut h = shelf_hub(3);
    h.apply(
        crate::protocol::HubMessage::parse(
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"os:shelf","size":"full","length":240,"surface":"black"}],"peek":{"widget":"ask","edge":"bottom","size":"strip","length":34,"surface":"orange"}}}"#,
        )
        .unwrap(),
    );
    assert!(h.press(Button::Bottom), "right steps the shelf's bar");
    assert_eq!(h.shelf_choice(), Some(("items".into(), "w1".into())));
    assert_eq!(h.pointer_grid(), Some((crate::shelf::SHELF_WIDGET, false)));
    // Any other grid under a peek: the press is the hub's, as before.
    let mut g = grid_hub(6);
    g.apply(
        crate::protocol::HubMessage::parse(
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"g","size":"full","length":240,"surface":"black"}],"peek":{"widget":"ask","edge":"bottom","size":"strip","length":34,"surface":"orange"}}}"#,
        )
        .unwrap(),
    );
    assert!(!g.press(Button::Bottom));
}

#[test]
fn missing_reports_never_turn_a_remaining_finger_into_a_second_press() {
    let one = Sample::at(80., 90.);
    for n in [1, 2] {
        let mut rec = Recogniser::default();
        rec.feed(Sample { contacts: n, ..one }, 0);
        assert_eq!(rec.lost_report(), (n == 1).then_some(Touch::Cancel));
        assert_eq!(rec.lost_report(), None);
        assert_eq!(rec.feed(one, 100), None);
        assert_eq!(rec.feed(Sample::up(), 120), None);
        assert_eq!(rec.feed(one, 130), None);
        assert_eq!(rec.feed(Sample::up(), 140), None);
        assert!(matches!(
            rec.feed(one, 120 + PALM_QUIET_MS),
            Some(Touch::Down { .. })
        ));
    }
}
