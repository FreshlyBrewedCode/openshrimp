//! `splash <out-dir> [name]`: the device's own moments of design round 7 (#147) as the device
//! draws them, against `R7Splash`, `R7Pair`, `R7Empty` and `R7Build`: the title card in its nine
//! states, safe mode (#105), the update moments of design round 10 (#265: "Update?", "Plug me in", the
//! shrimp that fills, "Checking", "Restarting"), the way into the scene, the pairing screens (P2 with a real QR code of the pairing
//! address, larger, checking, a wrong code, paused, the celebration, the hand-over, "Can't verify
//! the hub"), the empty state, and the control centre's "This shrimp", "Forget studio?" and the
//! tiles with the device's name. One PNG per screen (`<name>.png`) and `board.png` (four
//! across), drawn in 48-column strips as the firmware does.

use shrimp_core::control::{self, Control, Link, Page, Status};
use shrimp_core::display::{compose, DisplayList, LayoutCache};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::{frame_of, interpolate, transition_ms, Frame, FrameLayout};
use shrimp_core::overlay::{self, Overlay};
use shrimp_core::protocol::{HubMessage, Scene};
use shrimp_core::raster::{Area, Options};
use shrimp_core::splash::{self, Card, Choice, Handover, Pair, Qr, Under};
use shrimp_core::update::after::{self, Ended};
use shrimp_core::update::lifeline::{self, HubImage, Lifeline};
use shrimp_core::update::{Reason, Running};
use shrimp_core::widget::Widget;
use shrimp_render::{render, rgb, write_png, Cut};

/// The boards' sample: the hub "studio", the device "kitchen", the codes 481 516 and 730 284;
/// the QR code carries the link crate's vector address (made-up key and secret).
const HUB: &str = "studio";
const ADDRESS: &str =
    "openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw";

/// "Update?" for 0.3.0 (round 10's sample).
fn ask(fill: Option<(Choice, u8)>, chosen: Option<Choice>, covers: &str) -> Card {
    Card::Question(splash::Ask {
        version: "0.3.0".into(),
        covers: covers.into(),
        fill,
        chosen,
    })
}

/// Round 10's sample update: 0.2.0 → 0.3.0.
fn progress(percent: u8, under: Under) -> splash::Progress {
    splash::Progress {
        percent,
        from: "0.2.0".into(),
        to: "0.3.0".into(),
        under,
    }
}

fn api() -> Widget {
    let d = r#"{"t":"define","id":"api","rev":0,"status":"calm","kind":"agent","since":{"$elapsed":"2026-12-04T17:57:46Z"},"elements":[
        {"key":"name","type":"Label","props":{"text":"api"}},
        {"key":"headline","type":"Headline","props":{"text":"Fixing the login redirect"}}]}"#;
    match HubMessage::parse(d) {
        Ok(HubMessage::Define(w)) => w,
        e => panic!("{e:?}"),
    }
}

fn scene_api() -> Frame {
    frame_of(
        &Scene::parse(r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"api","size":"full","length":240,"surface":"calm2"}]}"#)
            .unwrap(),
    )
}

/// "Went back" or "Stopped" from the round's table, 0.3.0 tried, `still` running.
fn told(ended: Ended, reason: Reason, tried: &str, still: &str) -> Card {
    Card::Told(after::told(ended, reason, tried, still).expect("a line in the table"))
}

/// The hub's scene (`api`) with a strip of the device's own over its bottom edge.
fn strip_over_api(back: Option<bool>, version: &str) -> DisplayList {
    let w = api();
    let strip = after::strip_widget(&after::strip_words(back, version, &FontMeasure));
    let scene = Scene::parse(r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"api","size":"full","length":240,"surface":"calm2"}]}"#).unwrap();
    let f = frame_of(&splash::with_strip(
        &scene,
        after::STRIP,
        Some(shrimp_core::tokens::Surface::Calm2),
    ));
    compose(
        &f,
        &|id| match id {
            "api" => Some(&w),
            after::STRIP => Some(&strip),
            _ => None,
        },
        1_765_000_000_000,
        &FontMeasure,
    )
}

fn empty() -> Frame {
    Frame {
        layout: FrameLayout::Empty,
        direction: None,
        panes: Vec::new(),
        overflow: 0,
        shelf: 0,
    }
}

fn status(link: Link) -> Status {
    Status {
        percent: Some(83),
        charging: false,
        bright: 3,
        shown: 0,
        clearable: 0,
        link,
        bars: 3,
        key: "7c2e-91ab-40d3".into(),
        version: "0.3.0+5c25cc2".into(),
        time: Some("14:32".into()),
        name: Some("kitchen".into()),
        hub: Some(HUB.into()),
    }
}

/// The first pane growing over `under` at `t` (0…1 of the move).
fn arriving(under: &DisplayList, t: f32) -> DisplayList {
    let w = api();
    let to = scene_api();
    let mid = interpolate(&empty(), &to, t, transition_ms(&empty(), &to));
    let mut l = compose(
        &mid,
        &|id| (id == "api").then_some(&w),
        1_765_000_000_000,
        &FontMeasure,
    );
    splash::insert_under(&mut l, &under.cmds[2..under.cmds.len() - 1]);
    l
}

fn main() {
    let out = std::path::PathBuf::from(std::env::args().nth(1).expect("splash <out-dir> [name]"));
    let only = std::env::args().nth(2);
    std::fs::create_dir_all(&out).unwrap();
    let m = FontMeasure;
    let qr = Qr::encode(ADDRESS).expect("the address fits version 6");
    let card = |c: Card| splash::card(&c, &m);
    let pair = |p: Pair| splash::pair(&p, &m);
    let paired = pair(Pair::Paired(HUB.into()));
    let handover = |at: i64| {
        let h = Handover { at: 0 };
        let mut l = paired.clone();
        let mut o = Overlay::default();
        o.hub(h.talk(h.rises()), h.rises(), &m);
        if at >= h.sinks() {
            o.hub(h.talk(h.sinks()), h.sinks(), &m);
        }
        if o.shows(at) {
            overlay::dim(&mut l);
            o.push(&mut l, at);
        }
        l
    };
    let h = Handover { at: 0 };
    let empty_at = |step: u64| {
        let mut l = splash::screen(|_| {});
        let under = splash::screen(|u| splash::push_empty(u, step));
        splash::insert_under(&mut l, &under.cmds[2..under.cmds.len() - 1]);
        l
    };
    let mut cc = Control::default();
    cc.open(0);
    let tiles = control::compose(
        &cc,
        &status(Link::Hub),
        None,
        0,
        &m,
        &mut LayoutCache::default(),
    );
    cc.page = Page::Shrimp;
    let shrimp = control::compose(
        &cc,
        &status(Link::Hub),
        None,
        0,
        &m,
        &mut LayoutCache::default(),
    );
    let shrimp_cant = control::compose(
        &cc,
        &status(Link::Refused("can't verify".into())),
        None,
        0,
        &m,
        &mut LayoutCache::default(),
    );
    let forget = {
        let w = control::forget_widget(HUB);
        let f = control::confirm_frame_of(&w);
        compose(&f, &|id| (id == w.id).then_some(&w), 0, &m)
    };

    // "Trust firmware from <hub>?" (ADR 0015, epic #174's task 4): at pairing, and a new key.
    let trust = |hub: &str, changed: bool| {
        // An example key: its fingerprint is what the CLI prints for it.
        let id = shrimp_core::update::manifest::key_id(&[7; 32]);
        let w = control::trust_widget(hub, changed, &id);
        let f = control::confirm_frame_of(&w);
        compose(&f, &|id| (id == w.id).then_some(&w), 0, &m)
    };

    // "Older hub" (ADR 0015, section 5; design round 10's H1, #267): with the way back to the
    // hub's firmware (and the question its pill opens), without one, below the floor, and a
    // shrimp older than its hub.
    let older =
        |hub_v: u32, images: Vec<HubImage>, release: Option<&str>, floor: u32, question: bool| {
            let l = Lifeline {
                v: hub_v,
                oldest: hub_v - 1,
                hub: "0.2.0".into(),
                images,
            };
            let running = Running {
                order: 9,
                sha256: [0x5c; 32],
            };
            let o = lifeline::older(&l, 5, "c6-amoled-2.16", &running, release, floor);
            if !question {
                return card(Card::Older(splash::HubOlder::of(&o)));
            }
            let w = control::go_back_widget(&o).expect("a way back");
            let f = control::confirm_frame_of(&w);
            compose(&f, &|id| (id == w.id).then_some(&w), 0, &m)
        };
    // The statement again after the hub turned the Yes down, in its words.
    let refused = |words: &str| {
        let l = Lifeline {
            v: 3,
            oldest: 2,
            hub: "0.2.0".into(),
            images: vec![],
        };
        let running = Running {
            order: 9,
            sha256: [0x5c; 32],
        };
        let o = lifeline::older(&l, 5, "c6-amoled-2.16", &running, Some("0.3.0"), 0).refused(words);
        card(Card::Older(splash::HubOlder::of(&o)))
    };
    let hub_image = HubImage {
        board: "c6-amoled-2.16".into(),
        version: "0.2.0".into(),
        order: 4,
        image: [1; 32],
    };

    let cases: Vec<(&str, DisplayList)> = vec![
        ("1-boot", card(Card::Boot)),
        ("2-wifi", card(Card::Wifi)),
        ("3-connecting", card(Card::Connecting(Some(HUB.into())))),
        (
            "3-connecting-long-name",
            card(Card::Connecting(Some("OpenShrimp hub on the desk".into()))),
        ),
        ("4-connected", card(Card::Connected(None))),
        // Design round 10 (#266): a boot that follows an update names the firmware.
        (
            "4-connected-after-update",
            card(Card::Connected(Some("0.3.0".into()))),
        ),
        ("5-not-set-up", card(Card::NotSetUp)),
        ("6-ready-to-pair", card(Card::ReadyToPair)),
        ("7-hub-away", card(Card::Asleep(Some("14:32".into())))),
        ("7-hub-away-no-time", card(Card::Asleep(None))),
        ("8-hub-too-old", card(Card::TooOld)),
        ("9-low-battery", card(Card::LowBattery)),
        ("10-safe-mode", card(Card::Safe { asked: false })),
        ("10-safe-mode-asked", card(Card::Safe { asked: true })),
        // Design round 10 (#265): the question, "Plug me in", the shrimp that fills, "Checking",
        // "Restarting".
        ("u1-question", card(ask(None, None, "this shrimp"))),
        (
            "u1-question-plugged",
            card(ask(None, None, "starts once plugged in")),
        ),
        (
            "u1-question-hold-update",
            card(ask(Some((Choice::Update, 40)), None, "this shrimp")),
        ),
        (
            "u1-question-hold-later",
            card(ask(Some((Choice::Later, 70)), None, "this shrimp")),
        ),
        (
            "u1-question-got-update",
            card(ask(None, Some(Choice::Update), "this shrimp")),
        ),
        (
            "u1-question-got-later",
            card(ask(None, Some(Choice::Later), "this shrimp")),
        ),
        (
            "u1-question-pre-release",
            card(Card::Question(splash::Ask {
                version: "0.4.0-pre.12".into(),
                covers: "this shrimp".into(),
                fill: None,
                chosen: None,
            })),
        ),
        (
            "u2-plug-me-in",
            card(Card::PlugIn {
                to: "0.3.0".into(),
                percent: Some(34),
            }),
        ),
        (
            "u3-progress-0",
            card(Card::Updating(progress(0, Under::Plugged))),
        ),
        (
            "u3-progress-42",
            card(Card::Updating(progress(42, Under::Plugged))),
        ),
        (
            "u3-progress-87",
            card(Card::Updating(progress(87, Under::Plugged))),
        ),
        (
            "u3-progress-battery",
            card(Card::Updating(progress(42, Under::Battery))),
        ),
        (
            "u3-progress-paused",
            card(Card::Updating(progress(42, Under::Paused))),
        ),
        (
            "u3-progress-waiting",
            card(Card::Updating(progress(42, Under::Waiting(HUB.into())))),
        ),
        (
            "u3-progress-cable-image",
            card(Card::Updating(splash::Progress {
                percent: 3,
                from: "5c25cc2".into(),
                to: "0.3.0".into(),
                under: Under::Plugged,
            })),
        ),
        (
            "u3-progress-pre-release",
            card(Card::Updating(splash::Progress {
                percent: 56,
                from: "0.4.0-pre.12".into(),
                to: "0.4.0-pre.13".into(),
                under: Under::Plugged,
            })),
        ),
        (
            "u4-checking",
            card(Card::Checking(progress(100, Under::Plugged))),
        ),
        (
            "u5-restarting",
            card(Card::Restarting {
                from: "0.2.0".into(),
                to: "0.3.0".into(),
            }),
        ),
        // Design round 10 (#266): after the restart.
        ("u6-updated-strip", strip_over_api(Some(false), "0.3.0")),
        (
            "u6-updated-strip-pre-release",
            strip_over_api(Some(false), "0.4.0-pre.13"),
        ),
        (
            "u7-went-back-lost-the-hub",
            card(told(Ended::RolledBack, Reason::Timeout, "0.3.0", "0.2.0")),
        ),
        (
            "u7-went-back-did-not-start",
            card(told(Ended::RolledBack, Reason::Reset, "0.3.0", "0.2.0")),
        ),
        (
            "u7-went-back-long-version",
            card(told(
                Ended::RolledBack,
                Reason::Timeout,
                "0.4.0-pre.1234",
                "0.4.0-pre.1233",
            )),
        ),
        (
            "u8-stopped-damaged",
            card(told(Ended::Failed, Reason::Hash, "0.3.0", "0.2.0")),
        ),
        (
            "u8-stopped-signature",
            card(told(Ended::Refused, Reason::Signature, "0.3.0", "0.2.0")),
        ),
        (
            "u8-stopped-hub-away",
            card(told(Ended::Failed, Reason::Idle, "0.3.0", "5c25cc2")),
        ),
        ("arrival-half", arriving(&card(Card::Connected(None)), 0.5)),
        ("arrival-end", arriving(&card(Card::Connected(None)), 1.0)),
        (
            "pair-code",
            pair(Pair::Code {
                code: *b"481516",
                right: HUB.into(),
                qr: qr.clone(),
            }),
        ),
        ("pair-large", pair(Pair::Large(qr.clone()))),
        ("pair-checking", pair(Pair::Checking(HUB.into()))),
        ("pair-wrong-1", pair(Pair::Wrong(1))),
        (
            "pair-code-2-of-3",
            pair(Pair::Code {
                code: *b"730284",
                right: splash::code_right(HUB, 1),
                qr: qr.clone(),
            }),
        ),
        ("pair-wrong-3", pair(Pair::Wrong(3))),
        ("pair-paused", pair(Pair::Paused)),
        ("pair-paired", paired.clone()),
        (
            "pair-here-i-am-rising",
            handover(h.rises() + splash::RISE_MS / 2),
        ),
        ("pair-here-i-am", handover(h.rises() + splash::RISE_MS)),
        ("pair-sinking", handover(h.sinks() + splash::RISE_MS / 2)),
        ("pair-scene-arrives", arriving(&paired, 0.5)),
        ("pair-cant-verify", pair(Pair::CantVerify(HUB.into()))),
        ("cc-this-shrimp", shrimp),
        ("cc-this-shrimp-cant-verify", shrimp_cant),
        ("cc-forget-confirm", forget),
        ("cc-trust-firmware", trust(HUB, false)),
        ("cc-trust-firmware-new-key", trust(HUB, true)),
        (
            "cc-trust-firmware-long-name",
            trust("Den hub on the desk by the window", true),
        ),
        (
            "cc-trust-firmware-release-name",
            trust("OpenShrimp Releases", false),
        ),
        (
            "cc-hub-older",
            older(3, vec![hub_image.clone()], Some("0.3.0"), 0, false),
        ),
        (
            "cc-hub-older-go-back",
            older(3, vec![hub_image.clone()], Some("0.3.0"), 0, true),
        ),
        (
            "cc-hub-older-cable-image",
            older(3, vec![hub_image.clone()], None, 0, false),
        ),
        (
            "cc-hub-older-below-floor",
            older(3, vec![hub_image.clone()], Some("0.3.0"), 5, false),
        ),
        ("cc-shrimp-older", older(9, vec![], Some("0.1.0"), 0, false)),
        ("cc-hub-older-refused", refused("Hub's key not trusted")),
        (
            "cc-hub-older-refused-busy",
            refused("Being updated already"),
        ),
        ("cc-tiles-name", tiles),
        ("empty-0", empty_at(0)),
        ("empty-48", empty_at(48)),
        ("empty-100", empty_at(100)),
        ("empty-arrival", arriving(&empty_at(100), 0.5)),
    ];
    let lists: Vec<(&str, DisplayList)> = cases
        .into_iter()
        .filter(|(n, _)| only.as_deref().is_none_or(|o| o == *n))
        .collect();
    let s = Area::screen();
    let (sw, sh) = (s.w as usize, s.h as usize);
    let (across, gap) = (4usize.min(lists.len()), 16usize);
    let rows = lists.len().div_ceil(across);
    let (bw, bh) = (across * (sw + gap) + gap, rows * (sh + gap) + gap);
    let mut board = vec![0x44u8; bw * bh * 3];
    for (i, (name, l)) in lists.iter().enumerate() {
        let px = rgb(&render(l, Cut::Columns(48), &Options::default()));
        let path = out.join(format!("{name}.png"));
        write_png(&path, &px, sw as u32, sh as u32);
        println!("{}", path.display());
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
