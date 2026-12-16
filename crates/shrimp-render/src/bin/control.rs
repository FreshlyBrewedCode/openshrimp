//! `control <out.png>`: the control centre (#69) as the device draws it, every screen on one
//! board (four across): the tiles with the ring on each, Clear with nothing to clear, the states of the battery and the hub
//! tile, the details, the confirm with right held, the hold's screens, the hold mark over the
//! tiles, an ask's option filling while left is held, and a peek over the tiles; then the
//! firmware's own screens (`screens.rs`: the sign-in's refusals, the "Reconnecting" strip over
//! the hub's last scene; the splash and the pairing screens are `--bin splash` and `--bin
//! pairing`). For looking at the design on the host; the device draws the same
//! display lists.

#[allow(dead_code)]
#[path = "../../../shrimp-firmware/src/screens.rs"]
mod screens;

use shrimp_core::buttons::Button;
use shrimp_core::control::{self, Control, Link, Page, Status};
use shrimp_core::display::{compose, DisplayList, LayoutCache};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::frame_of;
use shrimp_core::protocol::{HubMessage, Scene};
use shrimp_core::raster::{Area, Options};
use shrimp_core::tokens::Surface;
use shrimp_core::widget::Widget;
use shrimp_render::{render, rgb, write_png, Cut};

const ACROSS: usize = 4;

fn status() -> Status {
    Status {
        percent: Some(83),
        charging: false,
        bright: 3,
        // Round 9's board: six widgets on screen, Clear takes five (the question stays).
        shown: 6,
        clearable: 5,
        link: Link::Hub,
        bars: 3,
        key: "21fe-31df-a154".into(),
        version: "0.1.0+abc1234".into(),
        time: Some("14:05".into()),
        name: None,
        hub: Some("OpenShrimp hub".into()),
    }
}

fn ask() -> Widget {
    let define = r#"{"t":"define","id":"docs","rev":1,"status":"needs-you","kind":"agent","elements":[
        {"key":"name","type":"Label","props":{"text":"docs"}},
        {"key":"state","type":"Headline","props":{"text":"Delete the dist folder?"}},
        {"key":"pick","type":"Choice","props":{"options":[{"label":"Keep","value":"keep"},{"label":"Delete","value":"delete"}]}}]}"#;
    match HubMessage::parse(define) {
        Ok(HubMessage::Define(w)) => w,
        e => panic!("ask: {e:?}"),
    }
}

fn main() {
    let out = std::env::args().nth(1).expect("control <out.png>");
    let m = FontMeasure;
    let mut cache = LayoutCache::default();
    let mut screens: Vec<DisplayList> = Vec::new();
    let mut c = Control::default();
    c.open(0);
    let st = status();
    for ring in 0..6 {
        c.ring = ring;
        screens.push(control::compose(&c, &st, None, 0, &m, &mut cache));
    }
    // Clear with nothing to clear (#255): muted.
    c.ring = 3;
    let nothing = Status {
        shown: 1,
        clearable: 0,
        ..status()
    };
    screens.push(control::compose(&c, &nothing, None, 0, &m, &mut cache));
    c.ring = 1;
    let charging = Status {
        charging: true,
        percent: Some(46),
        ..status()
    };
    screens.push(control::compose(&c, &charging, None, 0, &m, &mut cache));
    c.ring = 4;
    for link in [Link::NoWifi, Link::Looking, Link::NotPaired] {
        let s = Status { link, ..status() };
        screens.push(control::compose(&c, &s, None, 0, &m, &mut cache));
    }
    c.page = Page::Battery;
    screens.push(control::compose(&c, &st, None, 0, &m, &mut cache));
    screens.push(control::compose(&c, &charging, None, 0, &m, &mut cache));
    c.page = Page::Shrimp;
    screens.push(control::compose(&c, &st, None, 0, &m, &mut cache));
    let unpaired = Status {
        link: Link::NotPaired,
        ..status()
    };
    screens.push(control::compose(&c, &unpaired, None, 0, &m, &mut cache));
    // The confirm, right held half-way.
    let w = control::confirm_widget();
    let f = control::confirm_frame();
    let mut l = compose(&f, &|id| (id == w.id).then_some(&w), 0, &m);
    control::push_option_fill(&mut l, &f, &w, 2, 1, 0.5, 0, &m, &mut cache);
    control::push_mark(&mut l, Button::Bottom, 0.5, false);
    screens.push(l);
    // The hold's screens.
    screens.push(control::finish(control::keep_holding(0.15, &m)));
    screens.push(control::finish(control::keep_holding(0.8, &m)));
    screens.push(control::finish(control::off(&m)));
    // The mark over the tiles (a hold that closes them: the back arrow, half-way) and over an
    // ask (half-way: the app, it opens them), the ask's fill from the left.
    c.page = Page::Tiles;
    c.ring = 0;
    let mut l = control::compose(&c, &st, None, 0, &m, &mut cache);
    control::push_mark(&mut l, Button::Middle, 0.6, true);
    screens.push(l);
    let a = ask();
    let scene = Scene::parse(
        r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"docs","size":"full","length":240,"surface":"orange"}]}"#,
    )
    .unwrap();
    let fa = frame_of(&scene);
    let mut l = compose(&fa, &|id| (id == a.id).then_some(&a), 0, &m);
    control::push_mark(&mut l, Button::Middle, 0.4, false);
    screens.push(l);
    let mut l = compose(&fa, &|id| (id == a.id).then_some(&a), 0, &m);
    control::push_option_fill(&mut l, &fa, &a, 2, 0, 0.6, 0, &m, &mut cache);
    control::push_mark(&mut l, Button::Top, 0.6, false);
    screens.push(l);
    // A question arriving while the tiles are open: its peek.
    c.ring = 3;
    let pf = control::peek_frame("docs", Surface::Orange);
    screens.push(control::compose(
        &c,
        &st,
        Some((&pf, &a)),
        0,
        &m,
        &mut cache,
    ));
    // The firmware's own screens.
    let local = |l: screens::Local| {
        compose(
            &l.frame,
            &|id| (id == l.widget.id).then_some(&l.widget),
            0,
            &m,
        )
    };
    use screens::Why;
    for why in [
        Why::Refused("protocol".into()),
        Why::NotPaired("21fe".into()),
        Why::SignInFailed("21fe".into()),
        Why::OtherHub,
    ] {
        screens.push(local(screens::no_hub(&why)));
    }
    // The strip over the hub's last scene (the ask above it).
    let strip = screens::link(&Why::Hub, Some("studio"));
    let scene = Scene::parse(
        r#"{"profile":"square-240","layout":"stack","panes":[{"widget":"docs","size":"full","length":200,"surface":"orange"},{"widget":"~link","size":"strip","length":40,"surface":"black"}]}"#,
    )
    .unwrap();
    let fs = frame_of(&scene);
    screens.push(compose(
        &fs,
        &|id| match id {
            "docs" => Some(&a),
            "~link" => Some(&strip),
            _ => None,
        },
        0,
        &m,
    ));

    let s = Area::screen();
    let (sw, sh) = (s.w as usize, s.h as usize);
    let gap = 16;
    let rows = screens.len().div_ceil(ACROSS);
    let (bw, bh) = (ACROSS * (sw + gap) + gap, rows * (sh + gap) + gap);
    let mut board = vec![0x44u8; bw * bh * 3];
    for (i, l) in screens.iter().enumerate() {
        let px = rgb(&render(l, Cut::Columns(48), &Options::default()));
        let (ox, oy) = (
            gap + (i % ACROSS) * (sw + gap),
            gap + (i / ACROSS) * (sh + gap),
        );
        for y in 0..sh {
            let src = &px[y * sw * 3..(y + 1) * sw * 3];
            let at = ((oy + y) * bw + ox) * 3;
            board[at..at + sw * 3].copy_from_slice(src);
        }
    }
    write_png(std::path::Path::new(&out), &board, bw as u32, bh as u32);
    println!("{} screens -> {out}", screens.len());
}
