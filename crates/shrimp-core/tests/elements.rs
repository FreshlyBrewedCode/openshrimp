//! Each element across the size classes, with the baked font metrics (what the device draws):
//! the forms the drop table gives, and a snapshot of every layout (`tests/snapshots/elements/`).

mod common;

use common::*;
use shrimp_core::font::FontMeasure;
use shrimp_core::layout::{
    layout, Answer, Arrangement, Corners, Draw, Pane, PaneLayout, Part, Size,
};
use shrimp_core::protocol::HubMessage;
use shrimp_core::time::parse_timestamp;
use shrimp_core::tokens::{Form, GlyphId, Step};
use shrimp_core::widget::Widget;

fn widget(json: &str) -> Widget {
    match HubMessage::parse(json).unwrap() {
        HubMessage::Define(w) => w,
        m => panic!("{m:?}"),
    }
}

const NOW: &str = "2026-12-04T18:00:00Z";

fn now() -> i64 {
    parse_timestamp(NOW).unwrap()
}

/// The panes of a vertical stack at each size class, as the OS makes them (focus, two, three,
/// four, a strip of an accordion), and a narrow column of a horizontal stack.
fn panes() -> Vec<(&'static str, Pane)> {
    let r = 46.0;
    let pane = |w: f32, h: f32, corners: Corners| Pane {
        size: Size { w, h },
        corners,
        surface: None,
        step: None,
        answer: None,
    };
    let top = Corners {
        tl: r,
        tr: r,
        ..Corners::default()
    };
    vec![
        ("full", pane(240.0, 240.0, Corners::all(r))),
        ("half", pane(240.0, 119.0, top)),
        ("third", pane(240.0, 78.67, Corners::default())),
        ("quarter", pane(240.0, 58.5, Corners::default())),
        ("strip", pane(240.0, 34.0, Corners::default())),
        (
            "narrow",
            pane(
                78.67,
                240.0,
                Corners {
                    tl: r,
                    bl: r,
                    ..Corners::default()
                },
            ),
        ),
    ]
}

fn widgets() -> Vec<(&'static str, Widget)> {
    vec![
        (
            "agent-working",
            widget(
                r#"{"t":"define","id":"a","rev":0,"status":"working","elements":[
                {"key":"state","type":"Value","props":{"text":"Working"}},
                {"key":"name","type":"Label","props":{"text":"openshrimp · core","short":"openshrimp"}},
                {"key":"shrimp","type":"Shrimp","props":{"state":"working"}},
                {"key":"detail","type":"Detail","props":{"text":["cargo test",{"$elapsed":"2026-12-04T17:58:10Z"}]}}]}"#,
            ),
        ),
        (
            "agent-needs-you",
            widget(
                r#"{"t":"define","id":"b","rev":0,"status":"needs-you","elements":[
                {"key":"state","type":"Value","props":{"text":"Needs you","short":"asks"}},
                {"key":"name","type":"Label","props":{"text":"docs"}},
                {"key":"detail","type":"Detail","props":{"text":["Allow Bash",{"$elapsed":"2026-12-04T17:59:30Z"}]}},
                {"key":"shrimp","type":"Shrimp","props":{"state":"asks"}}]}"#,
            ),
        ),
        (
            "ask",
            widget(
                r#"{"t":"define","id":"c","rev":0,"status":"needs-you","elements":[
                {"key":"question","type":"Value","props":{"text":"Run the migration on staging?","short":"asks"}},
                {"key":"name","type":"Label","props":{"text":"docs"}},
                {"key":"choice","type":"Choice","props":{"options":[{"label":"No","value":"no"},{"label":"Yes","value":"yes"}]}}]}"#,
            ),
        ),
        (
            "ask-short",
            widget(
                r#"{"t":"define","id":"c2","rev":0,"status":"needs-you","elements":[
                {"key":"question","type":"Value","props":{"text":"Push to main?","short":"asks"}},
                {"key":"name","type":"Label","props":{"text":"api"}},
                {"key":"choice","type":"Choice","props":{"options":[{"label":"Later","value":"later"},{"label":"Push","value":"push"}],"primary":1}}]}"#,
            ),
        ),
        (
            "done",
            widget(
                r#"{"t":"define","id":"d","rev":0,"status":"notice","elements":[
                {"key":"state","type":"Value","props":{"text":"Done"}},
                {"key":"result","type":"Result","props":{"mark":"check"}},
                {"key":"name","type":"Label","props":{"text":"api"}},
                {"key":"detail","type":"Detail","props":{"text":["12 files","tests pass"]}}]}"#,
            ),
        ),
        (
            "failed",
            widget(
                r#"{"t":"define","id":"e","rev":0,"status":"notice","elements":[
                {"key":"state","type":"Value","props":{"text":"Failed"}},
                {"key":"result","type":"Result","props":{"mark":"cross"}},
                {"key":"name","type":"Label","props":{"text":"web · e2e"}}]}"#,
            ),
        ),
        (
            "timer",
            widget(
                r#"{"t":"define","id":"f","rev":0,"status":"calm","elements":[
                {"key":"value","type":"Value","props":{"text":{"$countdown":"2026-12-04T18:12:40Z"}}},
                {"key":"label","type":"Label","props":{"text":"Pasta"}},
                {"key":"bar","type":"Bar","props":{"value":{"$progress":"2026-12-04T17:52:40Z","to":"2026-12-04T18:12:40Z","remaining":true}}},
                {"key":"detail","type":"Detail","props":{"text":"of 20 min"}}]}"#,
            ),
        ),
    ]
}

fn lay(w: &Widget, p: &Pane) -> PaneLayout {
    layout(w, p, now(), &FontMeasure)
}

fn form_of(w: &Widget, l: &PaneLayout, ty: &str) -> Option<Form> {
    l.shown
        .iter()
        .find(|s| w.elements[s.element as usize].kind.type_name() == ty)
        .map(|s| s.form)
}

#[test]
fn every_element_at_every_size_class() {
    for (name, w) in widgets() {
        let mut out = String::new();
        for (size, p) in panes() {
            let l = lay(&w, &p);
            out += &format!("== {size}: ");
            out += &describe(&w, &l);
            // Nothing is drawn outside the pane. Except, as in the lab, a value too wide for a
            // narrow column even at its smallest size: the pane clips it.
            for d in l
                .draws
                .iter()
                .filter(|_| l.arrangement != Arrangement::Narrow)
            {
                let (x, y, dw, dh) = match &d.draw {
                    Draw::Text(t) => (t.x, t.y, t.w, t.line_height),
                    Draw::Rect { x, y, w, h, .. } | Draw::Glyph { x, y, w, h, .. } => {
                        (*x, *y, *w, *h)
                    }
                };
                assert!(
                    x >= -0.01
                        && y >= -0.01
                        && x + dw <= p.size.w + 0.01
                        && y + dh <= p.size.h + 0.01,
                    "{name} at {size}: {:?} leaves the pane",
                    d
                );
            }
        }
        snapshot(&format!("elements/{name}"), &out);
    }
}

#[test]
fn the_drop_table_decides_the_forms() {
    let ws = widgets();
    let find = |n: &str| ws.iter().find(|(x, _)| *x == n).unwrap().1.clone();
    let ps = panes();
    let pane = |n: &str| ps.iter().find(|(x, _)| *x == n).unwrap().1;

    // The value never drops; the label stays at every size.
    for (name, w) in &ws {
        for (size, p) in &ps {
            let l = lay(w, p);
            assert!(
                form_of(w, &l, "Value").is_some(),
                "{name} at {size}: no value"
            );
            assert!(
                form_of(w, &l, "Label").is_some(),
                "{name} at {size}: no label"
            );
        }
    }
    let agent = find("agent-working");
    assert_eq!(lay(&agent, &pane("full")).step, Step::Full);
    assert_eq!(
        form_of(&agent, &lay(&agent, &pane("third")), "Shrimp"),
        Some(Form::Show)
    );
    assert_eq!(
        form_of(&agent, &lay(&agent, &pane("quarter")), "Shrimp"),
        None
    );
    assert_eq!(
        form_of(&agent, &lay(&agent, &pane("full")), "Detail"),
        Some(Form::Show)
    );
    assert_eq!(
        form_of(&agent, &lay(&agent, &pane("third")), "Detail"),
        None
    );

    // An ask keeps its buttons at full and in an accordion's open pane (132 of 240). In a
    // pane of an equal split (119) label, value and buttons need 98 of its 87 units, so the
    // buttons drop, in the lab too: the OS opens an ask instead (design round 5 may change it).
    let ask = find("ask-short");
    let mut open = pane("half");
    open.size.h = 132.0;
    assert!(form_of(&ask, &lay(&ask, &open), "Choice").is_some());
    let long = find("ask");
    assert!(form_of(&long, &lay(&long, &pane("full")), "Choice").is_some());
    for (size, has) in [
        ("full", true),
        ("half", false),
        ("third", false),
        ("strip", false),
    ] {
        let l = lay(&ask, &pane(size));
        assert_eq!(
            form_of(&ask, &l, "Choice").is_some(),
            has,
            "choice at {size}"
        );
        assert_eq!(l.hits.len(), if has { 2 } else { 0 }, "hits at {size}");
    }
    // At the strip the question becomes its short form.
    let strip = lay(&ask, &pane("strip"));
    assert!(strip
        .draws
        .iter()
        .any(|d| matches!(&d.draw, Draw::Text(t) if t.text == "asks")));

    let done = find("done");
    assert_eq!(
        form_of(&done, &lay(&done, &pane("full")), "Result"),
        Some(Form::Disc)
    );
    assert_eq!(
        form_of(&done, &lay(&done, &pane("third")), "Result"),
        Some(Form::Mark)
    );

    let timer = find("timer");
    for (size, form) in [
        ("full", Form::Bar),
        ("half", Form::Bar),
        ("third", Form::Thin),
        ("quarter", Form::Edge),
        ("strip", Form::Edge),
    ] {
        let l = lay(&timer, &pane(size));
        assert_eq!(form_of(&timer, &l, "Bar"), Some(form), "bar at {size}");
    }
    let edge = lay(&timer, &pane("strip"));
    assert!(edge.draws.iter().any(|d| d.key.part == Part::Edge));

    let narrow = lay(&agent, &pane("narrow"));
    assert_eq!(narrow.arrangement, Arrangement::Narrow);
    assert_eq!(narrow.shown.len(), 2);
}

#[test]
fn the_choice_reports_its_options() {
    let ws = widgets();
    let ask = &ws.iter().find(|(n, _)| *n == "ask-short").unwrap().1;
    let l = lay(ask, &panes()[0].1);
    let values: Vec<&str> = l.hits.iter().map(|h| h.value.as_str()).collect();
    assert_eq!(values, ["later", "push"]);
    // The primary option (default 1) is filled.
    let fills: Vec<bool> = l
        .draws
        .iter()
        .filter_map(|d| match (&d.key.part, &d.draw) {
            (Part::Button(_), Draw::Rect { fill, .. }) => Some(fill.is_some()),
            _ => None,
        })
        .collect();
    assert_eq!(fills, [false, true]);
    assert_eq!(l.hits.iter().map(|h| h.option).collect::<Vec<_>>(), [0, 1]);
}

#[test]
fn an_answered_choice_shows_the_answer_and_takes_no_touches() {
    let ws = widgets();
    let ask = &ws.iter().find(|(n, _)| *n == "ask-short").unwrap().1;
    let choice = ask
        .elements
        .iter()
        .position(|e| e.kind.type_name() == "Choice")
        .unwrap() as u8;
    // "later" (option 0, not the primary) chosen on the device.
    let pane = Pane {
        answer: Some(Answer {
            element: choice,
            option: 0,
        }),
        ..panes()[0].1
    };
    let l = lay(ask, &pane);
    assert!(l.hits.is_empty(), "no touches once answered");
    let c = l.colors;
    let buttons: Vec<(Option<u32>, u32)> = l
        .draws
        .iter()
        .filter_map(|d| match (&d.key.part, &d.draw) {
            (Part::Button(_), Draw::Rect { fill, stroke, .. }) => {
                Some((fill.map(|f| f.0), stroke.unwrap().0 .0))
            }
            _ => None,
        })
        .collect();
    // The chosen one filled in the accent, the other dimmed.
    assert_eq!(
        buttons,
        [(Some(c.accent.0), c.accent.0), (None, c.dim.0)],
        "{buttons:?}"
    );
    let check: Vec<_> = l
        .draws
        .iter()
        .filter(|d| d.key.part == Part::ButtonCheck(0))
        .collect();
    assert_eq!(check.len(), 1);
    let Draw::Glyph {
        glyph, x, colors, ..
    } = &check[0].draw
    else {
        panic!("the check is a glyph");
    };
    assert_eq!(*glyph, GlyphId::MarkCheck);
    assert_eq!(colors[0], c.background);
    // The label follows the check, and the two are centred in the button together.
    let text = |i: u8| {
        l.draws
            .iter()
            .find_map(|d| match (&d.key.part, &d.draw) {
                (Part::ButtonText(j), Draw::Text(t)) if *j == i => Some(t.clone()),
                _ => None,
            })
            .unwrap()
    };
    let later = text(0);
    assert!(later.x > *x);
    assert_eq!(later.color, c.background);
    assert_eq!(text(1).color, c.dim);
    // Another element's answer, or none, leaves the choice open.
    let other = Pane {
        answer: Some(Answer {
            element: choice + 1,
            option: 0,
        }),
        ..pane
    };
    assert_eq!(lay(ask, &other).hits.len(), 2);
}
