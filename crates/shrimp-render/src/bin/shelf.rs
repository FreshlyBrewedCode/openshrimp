//! `shelf <out-dir>`: putting away on the device (design round 9, ADR 0017, epic #249), through
//! the firmware's own pieces: `shrimp_core::hub::Hub` for what the hub sent, `press::Presses`
//! for the hold's clock, `shelf::put_away` for its word and glyph, and the drawing the firmware
//! does over the composed frame (`control::push_hold_word`, `control::push_mark_glyph`).
//!
//! `hold.png`, four across (#251): a working agent full screen with the left button held, at
//! 0.3 s (the word "Hide" and the mark with its arrow down, the ring empty), at 0.55 s (half),
//! at 0.8 s and after (armed: the ring whole), and after the release (the hub hid it: the timer
//! that was behind it, alone, with the shelf's hint on the left edge). Then the same on a finished
//! agent ("Dismiss", the check), and on an older hub (a living widget: no mark, nothing).
//! One PNG per screen as well (`hold-<n>.png`).
//!
//! `screen.png`, four across (#252), on a hub that opens the shelf (level 2): the hint on the
//! left edge; the ladder at 0.55 s, 1.2 s and 1.59 s (the word "Hide" stays, the ring runs a
//! second time towards the shelf, which opens at 1.6 s); the shelf open, as the hub composes it
//! (`os:shelf`, a roster grid with the caption "Shelf" at the top) with one widget and with
//! eight; the pointer stepped once; the widget chosen, back full screen; an even split held at
//! 0.55 s and 0.79 s (nothing looked at: the mark with the word "Shelf", the shelf at 0.8 s);
//! and a question peeking over the open shelf (nothing orange waits out of sight).
//! One PNG per screen as well (`screen-<n>.png`).

use shrimp_core::buttons::Button;
use shrimp_core::control;
use shrimp_core::display::{compose_answered, DisplayList, LayoutCache};
use shrimp_core::font::FontMeasure;
use shrimp_core::hub::Hub;
use shrimp_core::press::{Act, Hold, Presses};
use shrimp_core::protocol::HubMessage;
use shrimp_core::raster::{Area, Options};
use shrimp_core::shelf::{left_hold, looked_at, mark_glyph, mark_word, put_away, SHELF_WIDGET};
use shrimp_render::{render, rgb, write_png, Cut};

/// 2026-12-10T10:04:00Z: four minutes after the agents' `since`.
const NOW: i64 = 1_796_897_040_000;

const API: &str = r#"{"t":"define","id":"api","rev":1,"status":"working","kind":"agent","since":{"$elapsed":"2026-12-10T10:01:46Z"},"elements":[
    {"key":"label","type":"Label","props":{"text":"api"}},
    {"key":"h","type":"Headline","props":{"text":"Fixing the login redirect"}}]}"#;
const DONE: &str = r#"{"t":"define","id":"done","rev":1,"status":"notice","kind":"agent","mark":"check","since":{"$elapsed":"2026-12-10T10:00:00Z"},"elements":[
    {"key":"label","type":"Label","props":{"text":"shrimp-firmware"}},
    {"key":"h","type":"Headline","props":{"text":"Display driver ported"}},
    {"key":"d","type":"Detail","props":{"text":"12 files · tests pass"}}]}"#;
const PASTA: &str = r#"{"t":"define","id":"pasta","rev":1,"status":"calm","kind":"timer","elements":[
    {"key":"value","type":"Value","props":{"text":"12:40"}},
    {"key":"label","type":"Label","props":{"text":"Pasta"}},
    {"key":"detail","type":"Detail","props":{"text":"of 20 minutes"}}]}"#;

const DOCS: &str = r#"{"t":"define","id":"docs","rev":1,"status":"needs-you","kind":"agent","since":{"$elapsed":"2026-12-10T10:03:20Z"},"elements":[
    {"key":"headline","type":"Headline","props":{"text":"Delete the dist folder?"}},
    {"key":"choice","type":"Choice","props":{"options":[{"label":"Keep","value":"keep"},{"label":"Delete","value":"delete"}]}},
    {"key":"name","type":"Label","props":{"text":"docs"}}]}"#;

/// `focus` alone full screen; `shelf` widgets on the shelf (the hint shows from 1).
fn scene(focus: &str, surface: &str, shelf: u32) -> String {
    let shelf = if shelf > 0 {
        format!(r#","shelf":{shelf}"#)
    } else {
        String::new()
    };
    format!(
        r#"{{"t":"scene","scene":{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{focus}","size":"full","length":240,"surface":"{surface}"}}]{shelf}}}}}"#
    )
}

fn hub(level: u8, focus: &str, surface: &str) -> Hub {
    let mut h = Hub::default();
    let welcome = if level > 0 {
        format!(r#"{{"t":"welcome","v":3,"hub":"0.0.0","now":{NOW},"shelf":{level}}}"#)
    } else {
        format!(r#"{{"t":"welcome","v":3,"hub":"0.0.0","now":{NOW}}}"#)
    };
    for m in [
        welcome.as_str(),
        API,
        DONE,
        PASTA,
        &scene(focus, surface, 0),
    ] {
        h.apply(HubMessage::parse(m).unwrap());
    }
    h
}

/// What the firmware draws at `t` ms into a hold of left that went down at 0, on `h`.
fn held(h: &Hub, p: &Presses, t: i64) -> DisplayList {
    let frame = h.frame.clone().unwrap();
    let mut l = compose_answered(
        &frame,
        &|id| h.widget(id),
        &|id| h.answer(id),
        NOW,
        &FontMeasure,
    );
    let Some(v) = p.view(t) else { return l };
    let w = looked_at(&frame).and_then(|id| h.widget(id));
    let how = w.and_then(|w| put_away(w, h.shelf));
    let Some(m) = v.mark else { return l };
    if let (Some(w), Some(how)) = (w, how) {
        let mut cache = LayoutCache::default();
        control::push_hold_word(&mut l, &frame, w, how.word(), NOW, &FontMeasure, &mut cache);
    }
    match (mark_glyph(v.shelf, how), mark_word(v.shelf, how)) {
        (Some(g), Some(word)) => {
            control::push_mark_word(&mut l, v.button, m, g, word, &FontMeasure)
        }
        (Some(g), None) => control::push_mark_glyph(&mut l, v.button, m, g),
        (None, _) => control::push_mark(&mut l, v.button, m, false),
    }
    l
}

fn main() {
    let out = std::path::PathBuf::from(std::env::args().nth(1).expect("shelf <out-dir>"));
    std::fs::create_dir_all(&out).unwrap();
    let draw = |l: &DisplayList| rgb(&render(l, Cut::Columns(48), &Options::default()));
    let mut screens = Vec::new();

    // A working agent, a hub that hides: "Hide", the arrow down, armed at 0.8 s, on the release.
    let h = hub(1, "api", "grey");
    let w = h.widget("api").unwrap();
    assert_eq!(put_away(w, h.shelf).map(|p| p.word()), Some("Hide"));
    let mut p = Presses::new(6000, 800);
    p.down(Button::Top, 0, Hold::Release, false);
    for t in [300, 550, 800, 2000] {
        assert_eq!(p.poll(t), None, "nothing while held");
        screens.push(draw(&held(&h, &p, t)));
    }
    assert_eq!(p.up(Button::Top, 2000), Some(Act::Long(Button::Top)));
    // The hub hid it: the timer alone, the hint on the left edge.
    let mut after = h;
    after.apply(HubMessage::parse(&scene("pasta", "black", 1)).unwrap());
    screens.push(draw(&held(&after, &p, 2100)));

    // A finished agent: "Dismiss", the check.
    let h = hub(1, "done", "white");
    let mut p = Presses::new(6000, 800);
    p.down(Button::Top, 0, Hold::Release, false);
    screens.push(draw(&held(&h, &p, 550)));
    screens.push(draw(&held(&h, &p, 1000)));

    // An older hub (no `shelf` in its welcome): a living widget has no hold, nothing shows.
    let h = hub(0, "api", "grey");
    assert_eq!(put_away(h.widget("api").unwrap(), h.shelf), None);
    let mut p = Presses::new(6000, 800);
    p.down(Button::Top, 0, Hold::No, false);
    screens.push(draw(&held(&h, &p, 1000)));

    for (i, s) in screens.iter().enumerate() {
        let a = Area::screen();
        write_png(
            &out.join(format!("hold-{i}.png")),
            s,
            a.w as u32,
            a.h as u32,
        );
    }
    board(&out.join("hold.png"), &screens, 4);
    screen(&out, &draw);
}

/// The hidden widgets on the shelf as the hub sends them (`shelfSpec` in `packages/os`): an id
/// `w<seq>`, the widget's label as the name, its headline (else a countdown's end as a clock
/// time, else its name with the elapsed time in `since`, else a plain value), its status, kind
/// and `since`.
const SHELVED: [(&str, &str, &str, &str, &str, &str); 8] = [
    (
        "w2",
        "api",
        "Fixing the login redirect",
        "working",
        "agent",
        "10:01:46",
    ),
    ("w3", "Pasta", "until 10:20", "calm", "timer", ""),
    (
        "w7",
        "web",
        "Writing the settings page",
        "working",
        "agent",
        "09:58:10",
    ),
    (
        "w6",
        "deploy",
        "Running the migrations",
        "working",
        "agent",
        "10:02:30",
    ),
    ("w9", "Laundry", "until 10:49", "calm", "timer", ""),
    (
        "w5",
        "docs",
        "Waiting for a prompt",
        "calm",
        "agent",
        "09:40:00",
    ),
    ("w8", "Tea", "until 10:06", "calm", "timer", ""),
    (
        "w4",
        "ci",
        "Nightly build green",
        "calm",
        "agent",
        "08:12:00",
    ),
];

/// The define of `os:shelf` with the first `n` of [`SHELVED`] (its rev: `n`).
fn shelf_define(n: usize) -> String {
    let items: Vec<String> = SHELVED[..n]
        .iter()
        .map(|(id, name, head, status, kind, since)| {
            let since = if since.is_empty() {
                String::new()
            } else {
                format!(r#","since":{{"$elapsed":"2026-12-10T{since}Z"}}"#)
            };
            format!(
                r#"{{"id":"{id}","name":"{name}","headline":"{head}","status":"{status}","kind":"{kind}"{since}}}"#
            )
        })
        .collect();
    format!(
        r#"{{"t":"define","id":"{SHELF_WIDGET}","rev":{n},"status":"calm","elements":[{{"key":"items","type":"Entities","props":{{"items":[{}],"roster":true,"title":"Shelf"}}}}]}}"#,
        items.join(",")
    )
}

/// The shelf screen (#252): see the module's doc.
fn screen(out: &std::path::Path, draw: &dyn Fn(&DisplayList) -> Vec<u8>) {
    let mut screens = Vec::new();
    let apply = |h: &mut Hub, m: &str| {
        h.apply(HubMessage::parse(m).unwrap());
    };

    // The hint: two widgets on the shelf, the agent looked at.
    let mut h = hub(2, "api", "grey");
    apply(&mut h, &scene("api", "grey", 2));
    let p = Presses::new(6000, 800);
    screens.push(draw(&held(&h, &p, 0)));

    // The ladder: "Hide" at 0.55 s; from 0.8 s "Hide" stays and the ring runs round again
    // (1.2 s, 1.59 s); the shelf opens at 1.6 s.
    let frame = h.frame.clone().unwrap();
    let how = put_away(h.widget("api").unwrap(), h.shelf);
    assert_eq!(left_hold(&frame, how, h.shelf), Hold::Ladder);
    let mut p = Presses::new(6000, 800);
    p.down(Button::Top, 0, Hold::Ladder, false);
    for t in [550, 1200, 1590] {
        assert_eq!(p.poll(t), None);
        screens.push(draw(&held(&h, &p, t)));
    }
    assert_eq!(p.poll(1600), Some(Act::Shelf));

    // The shelf open: one widget, then eight (no hint on the shelf).
    let open = format!(
        r#"{{"t":"scene","scene":{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{SHELF_WIDGET}","size":"full","length":240,"surface":"black"}}]}}}}"#
    );
    let idle = Presses::new(6000, 800);
    apply(&mut h, &shelf_define(1));
    apply(&mut h, &open);
    screens.push(draw(&held(&h, &idle, 0)));
    // Closed (the scene underneath, then the forget, the screen at rest), and another opening
    // with eight: the pointer starts on the first.
    apply(&mut h, &scene("api", "grey", 1));
    apply(
        &mut h,
        &format!(r#"{{"t":"forget","id":"{SHELF_WIDGET}"}}"#),
    );
    h.settled(&h.frame.clone().unwrap());
    apply(&mut h, &shelf_define(8));
    apply(&mut h, &open);
    screens.push(draw(&held(&h, &idle, 0)));
    assert_eq!(
        h.shelf_choice(),
        Some(("items".into(), "w2".into())),
        "the first is pointed"
    );

    // The pointer stepped once (bottom): the timer is the hero now; middle would bring it back.
    assert!(h.step_pointer(true));
    screens.push(draw(&held(&h, &idle, 0)));
    assert_eq!(h.shelf_choice(), Some(("items".into(), "w3".into())));

    // Chosen: the hub forgets the shelf and shows the timer full screen, seven still hidden.
    apply(&mut h, &scene("pasta", "black", 7));
    apply(
        &mut h,
        &format!(r#"{{"t":"forget","id":"{SHELF_WIDGET}"}}"#),
    );
    screens.push(draw(&held(&h, &idle, 0)));

    // An even split: nothing is looked at, so a hold of left opens the shelf at 0.8 s.
    apply(
        &mut h,
        r#"{"t":"scene","scene":{"profile":"square-240","layout":"stack","direction":"vertical","shelf":2,"panes":[
            {"widget":"api","size":"half","length":119,"surface":"grey"},
            {"widget":"pasta","size":"half","length":119,"surface":"black"}]}}"#,
    );
    let frame = h.frame.clone().unwrap();
    assert_eq!(looked_at(&frame), None);
    assert_eq!(left_hold(&frame, None, h.shelf), Hold::Shelf);
    let mut p = Presses::new(6000, 800);
    p.down(Button::Top, 0, Hold::Shelf, false);
    for t in [550, 790] {
        assert_eq!(p.poll(t), None);
        screens.push(draw(&held(&h, &p, t)));
    }
    assert_eq!(p.poll(800), Some(Act::Shelf));

    // The shelf open with a question waiting: it peeks over the shelf (round 9: nothing orange
    // waits out of sight); the shelf keeps its bar and its choice.
    h.settled(&h.frame.clone().unwrap());
    apply(&mut h, DOCS);
    apply(&mut h, &shelf_define(8));
    apply(
        &mut h,
        &format!(
            r#"{{"t":"scene","scene":{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{SHELF_WIDGET}","size":"full","length":240,"surface":"black"}}],"peek":{{"widget":"docs","edge":"bottom","size":"strip","length":34,"surface":"orange"}}}}}}"#
        ),
    );
    assert_eq!(h.shelf_choice(), Some(("items".into(), "w2".into())));
    screens.push(draw(&held(&h, &idle, 0)));

    for (i, s) in screens.iter().enumerate() {
        let a = Area::screen();
        write_png(
            &out.join(format!("screen-{i}.png")),
            s,
            a.w as u32,
            a.h as u32,
        );
    }
    board(&out.join("screen.png"), &screens, 4);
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
