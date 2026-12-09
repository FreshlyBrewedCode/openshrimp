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
use shrimp_core::widget::{Badge, Widget};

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
                r#"{"t":"define","id":"a","rev":0,"status":"working","kind":"agent","since":{"$elapsed":"2026-12-04T17:57:46Z"},"elements":[
                {"key":"headline","type":"Headline","props":{"text":"Fixing the login redirect"}},
                {"key":"name","type":"Label","props":{"text":"openshrimp"}},
                {"key":"detail","type":"Detail","props":{"text":["cargo test",{"$elapsed":"2026-12-04T17:58:10Z"}]}}]}"#,
            ),
        ),
        (
            "agent-needs-you",
            widget(
                r#"{"t":"define","id":"b","rev":0,"status":"needs-you","kind":"agent","since":"4m","elements":[
                {"key":"headline","type":"Headline","props":{"text":"Waiting for your answer"}},
                {"key":"name","type":"Label","props":{"text":"docs"}},
                {"key":"detail","type":"Detail","props":{"text":["Allow Bash",{"$elapsed":"2026-12-04T17:59:30Z"}]}}]}"#,
            ),
        ),
        (
            "ask",
            widget(
                r#"{"t":"define","id":"c","rev":0,"status":"needs-you","kind":"agent","since":"1m","elements":[
                {"key":"question","type":"Headline","props":{"text":"Run the migration on the staging server?"}},
                {"key":"name","type":"Label","props":{"text":"docs"}},
                {"key":"choice","type":"Choice","props":{"options":[{"label":"No","value":"no"},{"label":"Yes","value":"yes"}]}}]}"#,
            ),
        ),
        (
            "ask-short",
            widget(
                r#"{"t":"define","id":"c2","rev":0,"status":"needs-you","kind":"agent","elements":[
                {"key":"question","type":"Headline","props":{"text":"Push to main?"}},
                {"key":"name","type":"Label","props":{"text":"api"}},
                {"key":"choice","type":"Choice","props":{"options":[{"label":"Later","value":"later"},{"label":"Push","value":"push"}],"primary":1}}]}"#,
            ),
        ),
        (
            "done",
            widget(
                r#"{"t":"define","id":"d","rev":0,"status":"notice","kind":"agent","mark":"check","since":"2m","elements":[
                {"key":"headline","type":"Headline","props":{"text":"Tests pass"}},
                {"key":"name","type":"Label","props":{"text":"api"}},
                {"key":"detail","type":"Detail","props":{"text":["12 files","tests pass"]}}]}"#,
            ),
        ),
        (
            "failed",
            widget(
                r#"{"t":"define","id":"e","rev":0,"status":"notice","surface":"black","kind":"agent","mark":"cross","elements":[
                {"key":"headline","type":"Headline","props":{"text":"Build failed"}},
                {"key":"name","type":"Label","props":{"text":"web · e2e"}}]}"#,
            ),
        ),
        (
            "timer",
            widget(
                r#"{"t":"define","id":"f","rev":0,"status":"calm","kind":"timer","elements":[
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

    // The hero never drops above the strip; the name stays at every size but in the compact
    // ask (a half or a third: the icon and the question over the buttons); the kind icon is
    // on every pane but a narrow column.
    let hero = |w: &Widget, l: &PaneLayout| {
        form_of(w, l, "Value")
            .or(form_of(w, l, "Headline"))
            .is_some()
    };
    for (name, w) in &ws {
        for (size, p) in &ps {
            let l = lay(w, p);
            if *size != "strip" {
                assert!(hero(w, &l), "{name} at {size}: no hero");
            }
            let compact = l.arrangement == Arrangement::Ask && matches!(*size, "half" | "third");
            assert_eq!(
                form_of(w, &l, "Label").is_some(),
                !compact,
                "{name} at {size}: the name"
            );
            assert_eq!(
                l.draws.iter().any(|d| d.key.part == Part::Icon),
                *size != "narrow",
                "{name} at {size}: the icon"
            );
        }
    }
    let agent = find("agent-working");
    assert_eq!(lay(&agent, &pane("full")).step, Step::Full);
    // The detail gives way first, before the headline steps down: a headline on three lines
    // leaves it no room. A value leaves room; the detail is at full screen only.
    assert_eq!(form_of(&agent, &lay(&agent, &pane("full")), "Detail"), None);
    let timer = find("timer");
    assert_eq!(
        form_of(&timer, &lay(&timer, &pane("full")), "Detail"),
        Some(Form::Show)
    );
    assert_eq!(form_of(&timer, &lay(&timer, &pane("half")), "Detail"), None);

    // An ask keeps its two buttons down to a third (round 5); the OS never leaves an open ask
    // below a third.
    let ask = find("ask-short");
    for (size, has) in [
        ("full", true),
        ("half", true),
        ("third", true),
        ("quarter", false),
        ("strip", false),
    ] {
        let l = lay(&ask, &pane(size));
        assert_eq!(
            form_of(&ask, &l, "Choice").is_some(),
            has,
            "choice at {size}"
        );
        assert_eq!(l.hits.len(), if has { 2 } else { 0 }, "hits at {size}");
        // The OS adds the question badge to an ask whose headline asks a question.
        assert_eq!(l.badge, Some(Badge::Question), "badge at {size}");
    }
    let long = find("ask");
    assert!(form_of(&long, &lay(&long, &pane("full")), "Choice").is_some());

    // A done agent at full screen is an outcome (the big icon with its check); in a row its
    // badge says it.
    let done = find("done");
    let full = lay(&done, &pane("full"));
    assert_eq!(full.arrangement, Arrangement::Outcome);
    assert_eq!(full.badge, Some(Badge::Check));
    let third = lay(&done, &pane("third"));
    assert_eq!(third.arrangement, Arrangement::Row);
    assert!(third.draws.iter().any(|d| d.key.part == Part::Badge));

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
    // The chosen one filled in the accent, the other in the opaque `off` colour.
    assert_eq!(
        buttons,
        [(Some(c.accent.0), c.accent.0), (None, c.off.0)],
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
    // The label follows the check, and the two are centred in the button together; when both
    // do not fit, the check is alone ("Later" at full: 18 + 5 + its width is over the 65 inside).
    let text = |i: u8| {
        l.draws.iter().find_map(|d| match (&d.key.part, &d.draw) {
            (Part::ButtonText(j), Draw::Text(t)) if *j == i => Some(t.clone()),
            _ => None,
        })
    };
    match text(0) {
        Some(later) => {
            assert!(later.x > *x);
            assert_eq!(later.color, c.background);
        }
        None => {
            let Some(b) = l.draws.iter().find(|d| d.key.part == Part::Button(0)) else {
                panic!("no button")
            };
            let Draw::Rect { x: bx, w: bw, .. } = b.draw else {
                panic!()
            };
            let Draw::Glyph { w: gw, .. } = check[0].draw else {
                panic!()
            };
            assert!(
                (x + gw / 2.0 - (bx + bw / 2.0)).abs() < 0.01,
                "centred alone"
            );
        }
    }
    assert_eq!(text(1).unwrap().color, c.off);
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

/// #94, item 5 (a photo of the board: "billing  Migrate inv…" among strips that show "1m"): in
/// a strip the headline shows while at least ten of its characters fit beside the whole name
/// (`Headline.stripMinChars`, the boards' `R5bMixed`: "api  Fixing the logi…"); otherwise the
/// time takes its place. A short name leaves room for the headline, a long one does not; the
/// state (failed or working) plays no part.
#[test]
fn a_strip_shows_the_headline_beside_a_short_name_and_the_time_beside_a_long_one() {
    let agent = |name: &str, status: &str, extra: &str| {
        widget(&format!(
            r#"{{"t":"define","id":"a","rev":1,"status":"{status}","kind":"agent"{extra},"since":{{"$elapsed":"2026-12-04T17:59:00Z"}},"elements":[
                {{"key":"headline","type":"Headline","props":{{"text":"Migrate invoices to the new ledger"}}}},
                {{"key":"name","type":"Label","props":{{"text":"{name}"}}}}]}}"#
        ))
    };
    let strip = Pane {
        size: Size { w: 240.0, h: 34.0 },
        corners: Corners::default(),
        surface: None,
        step: None,
        answer: None,
    };
    let right = |w: &Widget| {
        let l = lay(w, &strip);
        let headline = form_of(w, &l, "Headline").is_some();
        let time = l.draws.iter().any(|k| k.key.part == Part::Time);
        (headline, time)
    };
    let failed = r#","surface":"black","mark":"cross""#;
    for (status, extra) in [("notice", failed), ("working", "")] {
        assert_eq!(
            right(&agent("billing", status, extra)),
            (true, false),
            "{status}: a short name, the headline"
        );
        assert_eq!(
            right(&agent("shrimp-site", status, extra)),
            (false, true),
            "{status}: a longer name, the time"
        );
    }
}

/// A List is the content (#95): its rows take the room at full and half, a Headline beside it
/// is a small caption, the next row (the first not done) shows at a third and a quarter, and
/// a strip has the headline. With the baked fonts; a snapshot of every size.
#[test]
fn a_list_is_the_content() {
    let w = widget(
        r#"{"t":"define","id":"t","rev":0,"status":"calm","elements":[
        {"key":"count","type":"Headline","props":{"text":"1 of 3 done"}},
        {"key":"list","type":"List","props":{"rows":[{"text":"Dentist","state":"done"},{"text":"Pay the rent","state":"todo"},{"text":"Plants","state":"todo"}]}},
        {"key":"name","type":"Label","props":{"text":"Todo"}}]}"#,
    );
    let rows = |l: &PaneLayout| -> Vec<String> {
        l.draws
            .iter()
            .filter_map(|d| match (&d.key.part, &d.draw) {
                (Part::RowText(_), Draw::Text(t)) => Some(t.text.clone()),
                _ => None,
            })
            .collect()
    };
    let caption = |l: &PaneLayout| {
        l.draws.iter().find_map(|d| match (&d.key, &d.draw) {
            (k, Draw::Text(t)) if k.element == 0 => Some(t.size),
            _ => None,
        })
    };
    let mut out = String::new();
    for (size, p) in panes() {
        let l = lay(&w, &p);
        out += &format!("== {size}: ");
        out += &describe(&w, &l);
        match size {
            "full" => {
                assert_eq!(rows(&l), ["Dentist", "Pay the rent", "Plants"]);
                assert_eq!(caption(&l), Some(17.0));
            }
            "half" => {
                assert_eq!(rows(&l), ["Pay the rent"]);
                assert_eq!(caption(&l), Some(17.0));
            }
            "third" | "quarter" => assert_eq!(rows(&l), ["Pay the rent"], "{size}"),
            "strip" => {
                assert!(rows(&l).is_empty());
                assert!(caption(&l).is_some());
            }
            _ => {}
        }
    }
    snapshot("elements/list", &out);
}

/// #95 review: every row done, every size shows the same reading: the last rows (the caption
/// says all done), as a third and a quarter show the last row.
#[test]
fn a_list_all_done_shows_its_last_rows_at_every_size() {
    let w = widget(
        r#"{"t":"define","id":"t","rev":0,"status":"calm","elements":[
        {"key":"count","type":"Headline","props":{"text":"All done"}},
        {"key":"list","type":"List","props":{"rows":[{"text":"Dentist","state":"done"},{"text":"Rent","state":"done"},{"text":"Plants","state":"done"},{"text":"Insurance","state":"done"},{"text":"Taxes","state":"done"}]}},
        {"key":"name","type":"Label","props":{"text":"Todo"}}]}"#,
    );
    let rows = |l: &PaneLayout| -> Vec<String> {
        l.draws
            .iter()
            .filter_map(|d| match (&d.key.part, &d.draw) {
                (Part::RowText(_), Draw::Text(t)) => Some(t.text.clone()),
                _ => None,
            })
            .collect()
    };
    for (size, p) in panes() {
        let r = rows(&lay(&w, &p));
        match size {
            "full" => assert_eq!(r, ["Plants", "Insurance", "Taxes"], "{size}"),
            "half" | "third" | "quarter" => assert_eq!(r, ["Taxes"], "{size}"),
            _ => {}
        }
    }
}

/// #95 review: at half a List without a caption shows two rows (it gives up its own gap above
/// for the byline's), beside a caption one. The real half, 119 high, rounded at the top and at
/// the bottom.
#[test]
fn a_list_at_half_shows_two_rows_without_a_caption_and_one_beside_it() {
    let todo = |caption: bool| {
        widget(&format!(
            r#"{{"t":"define","id":"t","rev":0,"status":"calm","elements":[
            {}{{"key":"list","type":"List","props":{{"rows":[{{"text":"One","state":"todo"}},{{"text":"Two","state":"todo"}},{{"text":"Three","state":"todo"}},{{"text":"Four","state":"todo"}},{{"text":"Five","state":"todo"}}]}}}},
            {{"key":"name","type":"Label","props":{{"text":"Todo"}}}}]}}"#,
            if caption {
                r#"{"key":"count","type":"Headline","props":{"text":"0 of 5 done"}},"#
            } else {
                ""
            }
        ))
    };
    let rows = |l: &PaneLayout| {
        l.draws
            .iter()
            .filter(|d| matches!((&d.key.part, &d.draw), (Part::RowText(_), Draw::Text(_))))
            .count()
    };
    let r = 46.0;
    for corners in [
        Corners {
            tl: r,
            tr: r,
            ..Corners::default()
        },
        Corners {
            bl: r,
            br: r,
            ..Corners::default()
        },
    ] {
        let half = Pane {
            size: Size { w: 240.0, h: 119.0 },
            corners,
            surface: None,
            step: None,
            answer: None,
        };
        assert_eq!(rows(&lay(&todo(false), &half)), 2);
        assert_eq!(rows(&lay(&todo(true), &half)), 1);
    }
}
