//! Tests of the splash, the pairing screens, the hand-over and the empty state (#147).

use super::*;
use crate::font::FontMeasure;
use alloc::vec;

/// The link crate's vector address (`shrimp_link::address`), as the boards' sample.
const ADDRESS: &str =
    "openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw";

fn texts(l: &DisplayList) -> Vec<(String, Fx, Fx, Color)> {
    l.cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Text(t) => Some((t.text.clone(), t.x, t.y, t.color)),
            _ => None,
        })
        .collect()
}

use crate::display::Fx;

fn u(v: f32) -> Fx {
    to_fx(v, SCALE)
}

const CARDS: [Card; 11] = [
    Card::Boot,
    Card::Wifi,
    Card::Connecting(None),
    Card::Connected(None),
    Card::NotSetUp,
    Card::ReadyToPair,
    Card::Asleep(None),
    Card::TooOld,
    Card::LowBattery,
    Card::Boot,
    Card::Boot,
];

#[test]
fn the_title_card_stands_on_its_grid_in_every_state() {
    let m = FontMeasure;
    let mut all: Vec<Card> = CARDS.to_vec();
    all.push(Card::Connecting(Some("studio".into())));
    all.push(Card::Asleep(Some("14:32".into())));
    all.push(Card::Safe { asked: false });
    all.push(Card::Safe { asked: true });
    for c in &all {
        let l = card(c, &m);
        // The word at top 126, centred: nothing jumps between states.
        let word = texts(&l)
            .into_iter()
            .find(|t| t.0 == "ShrimpOS")
            .unwrap_or_else(|| panic!("{c:?}: no word"));
        assert_eq!(word.2, u(126.0), "{c:?}");
        // The mark (or the battery) is 88 at (76, 32).
        let mark = l
            .cmds
            .iter()
            .find_map(|c| match c {
                Cmd::Glyph {
                    glyph: GlyphId::Shrimp | GlyphId::Battery,
                    rect,
                    ..
                } => Some(*rect),
                _ => None,
            })
            .unwrap_or_else(|| panic!("{c:?}: no mark"));
        assert_eq!(mark, PxRect::from_units(76.0, 32.0, 88.0, 88.0), "{c:?}");
        // Every line fits the card's width and sits on the grid.
        for t in l.cmds.iter().filter_map(|c| match c {
            Cmd::Text(t) if t.text != "ShrimpOS" => Some(t),
            _ => None,
        }) {
            assert!(
                [u(168.0), u(190.0)].contains(&t.y),
                "{c:?}: {:?} at {}",
                t.text,
                t.y
            );
            assert!(t.w <= u(LINE_WIDTH), "{c:?}: {:?}", t.text);
        }
    }
}

#[test]
fn your_turn_is_full_orange_with_a_black_shrimp() {
    let m = FontMeasure;
    for c in [Card::NotSetUp, Card::ReadyToPair] {
        let l = card(&c, &m);
        assert!(matches!(
            l.cmds[2],
            Cmd::Fill {
                color: color::ORANGE,
                ..
            }
        ));
        let body = l.cmds.iter().find_map(|c| match c {
            Cmd::Glyph {
                glyph: GlyphId::Shrimp,
                colors,
                ..
            } => Some(colors[0]),
            _ => None,
        });
        assert_eq!(body, Some(color::BLACK));
        assert!(texts(&l).iter().all(|t| t.3 == color::BLACK));
    }
    // By itself: black, the shrimp orange, the lit dots warm white (the only orange is the
    // shrimp).
    let l = card(&Card::Connecting(Some("studio".into())), &m);
    assert!(!l.cmds.iter().any(|c| matches!(
        c,
        Cmd::Fill {
            color: color::ORANGE,
            ..
        }
    )));
    let dots: Vec<Color> = l
        .cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Fill { rect, color, .. } if rect.h == u(8.0) => Some(*color),
            _ => None,
        })
        .collect();
    assert_eq!(
        dots,
        vec![color::WARM_WHITE, color::WARM_WHITE, color::DIM_ON_WHITE]
    );
    // The hub away: the shrimp asleep in the dim grey.
    let l = card(&Card::Asleep(Some("14:32".into())), &m);
    assert!(l.cmds.iter().any(|c| matches!(
        c,
        Cmd::Glyph {
            glyph: GlyphId::ShrimpEyeAsleep,
            ..
        }
    )));
    assert!(texts(&l).iter().any(|t| t.0 == "No hub since 14:32"));
}

#[test]
fn a_hub_name_that_does_not_fit_says_the_hub() {
    let m = FontMeasure;
    let c = Card::Connecting(Some("OpenShrimp hub on the desk upstairs".into()));
    assert_eq!(c.lines(&m).0, "Connecting to the hub");
    let c = Card::Connecting(Some("studio".into()));
    assert_eq!(c.lines(&m).0, "Connecting to studio");
}

#[test]
fn the_qr_code_is_version_6_at_level_m_and_matches_the_simulators() {
    let q = Qr::encode(ADDRESS).unwrap();
    assert_eq!(q.n, QR_MODULES);
    assert_eq!(q.n, 41);
    // The finder patterns' corners.
    for (x, y) in [(0, 0), (40, 0), (0, 40), (6, 6), (34, 6), (6, 34)] {
        assert!(q.get(x, y), "({x}, {y})");
    }
    assert!(!q.get(7, 7));
    // The simulator encodes with `uqr` (the same generator in TypeScript): the lab's test reads
    // this fixture and must draw the same modules (packages/lab/src/sim/splash.test.ts).
    // `SHRIMP_WRITE_QR_FIXTURE=1 cargo test -p shrimp-core qr` writes it again.
    let rows: Vec<String> = (0..q.n)
        .map(|y| {
            (0..q.n)
                .map(|x| if q.get(x, y) { '1' } else { '0' })
                .collect()
        })
        .collect();
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/pairing-qr.json");
    if std::env::var_os("SHRIMP_WRITE_QR_FIXTURE").is_some() {
        let json =
            serde_json::json!({ "address": ADDRESS, "version": 6, "ecc": "M", "rows": rows });
        std::fs::write(&path, serde_json::to_string_pretty(&json).unwrap() + "\n").unwrap();
    }
    let fixture: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).expect("the QR fixture")).unwrap();
    assert_eq!(fixture["address"], ADDRESS);
    let want: Vec<String> = fixture["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r.as_str().unwrap().into())
        .collect();
    assert_eq!(rows, want);
    // More than version 6 at M carries: none.
    assert!(Qr::encode(&"x".repeat(107)).is_none());
}

#[test]
fn the_code_screen_has_the_code_the_digits_and_the_byline() {
    let m = FontMeasure;
    let qr = Qr::encode(ADDRESS).unwrap();
    let l = pair(
        &Pair::Code {
            code: *b"481516",
            right: code_right("studio", 0),
            qr: qr.clone(),
        },
        &m,
    );
    let t = texts(&l);
    assert!(t.iter().any(|t| t.0 == "481 516" && t.2 == u(183.0)));
    assert!(t.iter().any(|t| t.0 == "studio"));
    assert!(t.iter().any(|t| t.0 == "Pair" && t.1 == u(61.0)));
    let bits = l.cmds.iter().find_map(|c| match c {
        Cmd::Bits {
            x, y, module, n, ..
        } => Some((*x, *y, *module, *n)),
        _ => None,
    });
    // 41 modules of 3 units (6 px: whole pixels) at (58.5, 12.5).
    assert_eq!(bits, Some((u(58.5), u(12.5), u(3.0), 41)));
    assert_eq!(u(3.0) % 16, 0);
    assert_eq!(code_right("studio", 1), "2 of 3");
    assert_eq!(code_right("studio", 2), "3 of 3");
    assert_eq!(spaced(b"007300"), "007 300");
    // Larger: 4 units a module, 164 at (38, 38).
    let l = pair(&Pair::Large(qr), &m);
    assert!(l
        .cmds
        .iter()
        .any(|c| matches!(c, Cmd::Bits { module, .. } if *module == u(4.0))));
}

#[test]
fn a_wrong_code_counts_the_try_and_says_what_follows() {
    let m = FontMeasure;
    let t1 = texts(&pair(&Pair::Wrong(1), &m));
    assert!(t1.iter().any(|t| t.0 == "1 of 3"));
    assert!(t1.iter().any(|t| t.0 == "Wrong code" && t.2 == u(133.0)));
    assert!(t1.iter().any(|t| t.0 == "A new code follows"));
    let t3 = texts(&pair(&Pair::Wrong(3), &m));
    assert!(t3.iter().any(|t| t.0 == "That was the third"));
    let p = texts(&pair(&Pair::Paused, &m));
    assert!(p.iter().any(|t| t.0 == "Press or tap to retry"));
    // "Can't verify the hub" has no button that pairs again: only the way to "This shrimp".
    let c = texts(&pair(&Pair::CantVerify("studio".into()), &m));
    assert!(c.iter().any(|t| t.0 == "This shrimp"));
    assert!(!c.iter().any(|t| t.0.contains("Pair")));
}

#[test]
fn the_celebration_has_no_shrimp_and_seven_confetti() {
    let m = FontMeasure;
    let l = pair(&Pair::Paired("studio".into()), &m);
    assert_eq!(
        l.cmds
            .iter()
            .filter(|c| matches!(c, Cmd::Quad { .. }))
            .count(),
        7
    );
    assert!(!l.cmds.iter().any(|c| matches!(
        c,
        Cmd::Glyph {
            glyph: GlyphId::Shrimp | GlyphId::Assistant | GlyphId::KindAgent,
            ..
        }
    )));
    let t = texts(&l);
    assert!(t.iter().any(|t| t.0 == "Paired" && t.2 == u(126.0)));
    assert!(t.iter().any(|t| t.0 == "with studio" && t.2 == u(164.0)));
}

#[test]
fn the_hand_over_celebrates_then_the_shrimp_says_here_i_am() {
    let h = Handover { at: 1000 };
    assert_eq!(h.talk(1000).state, TalkState::Idle);
    assert_eq!(h.talk(3999).state, TalkState::Idle);
    let t = h.talk(4000);
    assert_eq!((t.state, t.text.as_deref()), (TalkState::Reply, Some(HERE)));
    // It rises in 640 ms, stays its words' time (2 s, design round 8), sinks in 640 ms.
    assert_eq!(HERE_MS, crate::overlay::show_ms(HERE));
    assert_eq!(h.sinks(), 1000 + 3000 + 640 + 2000);
    assert_eq!(h.talk(h.sinks() - 1).state, TalkState::Reply);
    assert_eq!(h.talk(h.sinks()).state, TalkState::Idle);
    assert_eq!(h.ends(), h.sinks() + 640);
    assert!(!h.done(h.ends() - 1));
    assert!(h.done(h.ends()));
    assert_eq!(h.next_at(1000), Some(4000));
    assert_eq!(h.next_at(4000), Some(h.sinks()));
    assert_eq!(h.next_at(h.sinks()), Some(h.ends()));
    assert_eq!(h.next_at(h.ends()), None);
}

#[test]
fn the_empty_state_steps_round_its_square() {
    assert_eq!(EMPTY_STEPS, 192);
    assert_eq!(empty_centre(0), (72.0, 72.0));
    assert_eq!(empty_centre(48), (168.0, 72.0));
    assert_eq!(empty_centre(96), (168.0, 168.0));
    assert_eq!(empty_centre(144), (72.0, 168.0));
    assert_eq!(empty_centre(191), (72.0, 74.0));
    assert_eq!(empty_centre(192), empty_centre(0));
    // 2 units a step, every step.
    for s in 0..EMPTY_STEPS {
        let (a, b) = (empty_centre(s), empty_centre(s + 1));
        assert_eq!((a.0 - b.0).abs() + (a.1 - b.1).abs(), 2.0, "step {s}");
    }
    // From the clock: 15 s a step, a lap in 48 minutes, nothing stored.
    assert_eq!(empty_step(0), 0);
    assert_eq!(empty_step(14_999), 0);
    assert_eq!(empty_step(15_000), 1);
    assert_eq!(empty_step(48 * 60_000), 0);
    assert_eq!(empty_next_at(14_999), 15_000);
    assert_eq!(empty_next_at(15_000), 30_000);
    // Its box (40) stays clear of the rounded corners, the hold's mark, the dots and the bottom
    // edge where a pane or the strip comes up.
    for s in 0..EMPTY_STEPS {
        let b = empty_box(s);
        assert_eq!((b.w, b.h), (40.0, 40.0));
        assert!(b.x >= 50.0 && b.y >= 50.0 && b.x + b.w <= 190.0 && b.y + b.h <= 190.0);
    }
    let mut l = DisplayList::default();
    push_empty(&mut l, 0);
    assert_eq!(
        l.cmds,
        vec![Cmd::Glyph {
            glyph: GlyphId::KindAgent,
            rect: PxRect::from_units(54.0, 54.0, 36.0, 36.0),
            colors: [EMPTY_COLOR, color::BLACK, color::BLACK],
            alpha: 255,
        }]
    );
    // The orange at half strength, as the overlay's dim computes it.
    assert_eq!(EMPTY_COLOR, crate::overlay::dim_color(color::ORANGE, 0.5));
}

#[test]
fn an_underlay_goes_under_the_panes() {
    let mut l = screen(|l| fill(l, 0.0, 200.0, 240.0, 40.0, 0.0, color::CALM2));
    let under = card(&Card::Connected(None), &FontMeasure);
    let n = l.cmds.len();
    insert_under(&mut l, &under.cmds[2..under.cmds.len() - 1]);
    assert_eq!(l.cmds.len(), n + under.cmds.len() - 3);
    assert!(matches!(l.cmds[0], Cmd::Clip { .. }));
    assert_eq!(l.cmds[2], under.cmds[2]);
    // The pane's fill is drawn last, over the card.
    assert!(matches!(
        l.cmds[l.cmds.len() - 2],
        Cmd::Fill {
            color: color::CALM2,
            ..
        }
    ));
}

#[cfg(feature = "raster")]
mod pixels {
    use super::*;
    use crate::raster::{draw, rgb565, Area, Options};

    fn pixels(l: &DisplayList) -> Vec<u16> {
        let a = Area::screen();
        let mut buf = vec![0u16; a.pixels()];
        draw(l, a, &mut buf, &Options::default());
        buf
    }

    fn at(buf: &[u16], x: i32, y: i32) -> u16 {
        u16::from_be(buf[(y * Area::screen().w + x) as usize])
    }

    #[test]
    fn every_module_of_the_code_is_its_six_pixels() {
        let q = Qr::encode(ADDRESS).unwrap();
        let l = pair(
            &Pair::Code {
                code: *b"481516",
                right: "studio".into(),
                qr: q.clone(),
            },
            &FontMeasure,
        );
        let buf = pixels(&l);
        let (k, w) = (rgb565(color::BLACK), rgb565(color::WARM_WHITE));
        for my in 0..q.n {
            for mx in 0..q.n {
                let want = if q.get(mx, my) { k } else { w };
                for (dx, dy) in [(0, 0), (5, 5), (2, 3)] {
                    let (x, y) = (117 + 6 * mx as i32 + dx, 25 + 6 * my as i32 + dy);
                    assert_eq!(at(&buf, x, y), u16::from_be(want), "module ({mx}, {my})");
                }
            }
        }
        // The quiet zone: four modules of white round it, up to the pane's edge.
        assert_eq!(at(&buf, 116, 25), u16::from_be(w));
        assert_eq!(at(&buf, 117, 273), u16::from_be(w));
    }

    #[test]
    fn confetti_are_turned_squares() {
        let l = pair(&Pair::Paired("studio".into()), &FontMeasure);
        let buf = pixels(&l);
        // Each piece's centre has its colour, and a turned square leaves a corner of its
        // unturned box empty.
        for (x, y, s, c, _) in CONFETTI {
            let (cx, cy) = ((2.0 * (x + s / 2.0)) as i32, (2.0 * (y + s / 2.0)) as i32);
            assert_eq!(at(&buf, cx, cy), u16::from_be(rgb565(c)), "({x}, {y})");
        }
        let (x, y) = (2 * 182, 2 * 32);
        assert_eq!(at(&buf, x, y), 0, "the corner of a square turned by 15°");
    }
}

#[test]
fn safe_mode_says_what_happened_and_what_to_do_within_the_line() {
    let m = FontMeasure;
    for asked in [false, true] {
        let c = Card::Safe { asked };
        let (a, b) = c.lines(&m);
        assert_eq!(b, SAFE_LEAVE);
        assert_eq!(
            a,
            if asked {
                "Safe mode"
            } else {
                "Something failed"
            }
        );
        // Both lines fit the card's width as measured (not only as boxed).
        assert!(width(&m, &a, 17.0, 600) <= LINE_WIDTH, "{a:?}");
        assert!(width(&m, &b, 14.0, 500) <= LINE_WIDTH, "{b:?}");
        // Calm: black, the orange shrimp, the warning badge as on "Hub too old"; no dots.
        let l = card(&c, &m);
        assert!(!c.yours());
        assert_eq!(c.dots(), 0);
        assert!(l.cmds.iter().any(|c| matches!(
            c,
            Cmd::Glyph {
                glyph: GlyphId::BadgeWarning,
                ..
            }
        )));
        assert!(!l.cmds.iter().any(|c| matches!(
            c,
            Cmd::Fill {
                color: color::ORANGE,
                ..
            }
        )));
    }
}

fn progress(percent: u8, under: Under) -> Progress {
    Progress {
        percent,
        from: "0.2.0".into(),
        to: "0.3.0".into(),
        under,
    }
}

fn ask(fill: Option<(Choice, u8)>, chosen: Option<Choice>) -> Card {
    Card::Question(Ask {
        version: "0.3.0".into(),
        covers: "this shrimp".into(),
        fill,
        chosen,
    })
}

/// The colours of the shrimp's eight parts, in order.
fn gauge(l: &DisplayList) -> Vec<Color> {
    l.cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Glyph { glyph, colors, .. } if GAUGE.contains(glyph) => Some(colors[0]),
            _ => None,
        })
        .collect()
}

#[test]
fn the_shrimp_fills_one_part_per_eighth() {
    assert_eq!(lit_parts(0), 0);
    assert_eq!(lit_parts(12), 0);
    assert_eq!(lit_parts(13), 1, "one from 12.5 %");
    assert_eq!(lit_parts(42), 3, "the board's 42 %: three of eight");
    assert_eq!(lit_parts(87), 6, "the board's 87 %: six");
    assert_eq!(lit_parts(99), 7);
    assert_eq!(lit_parts(100), 8);
    assert_eq!(lit_parts(250), 8);
    let m = FontMeasure;
    let l = card(&Card::Updating(progress(42, Under::Plugged)), &m);
    let mut want = vec![color::ORANGE; 3];
    want.extend([color::ORANGE_HALF; 5]);
    assert_eq!(gauge(&l), want);
    // Every part at the mark's place, 88 at (76, 32), the eye over them in black.
    for c in &l.cmds {
        if let Cmd::Glyph { glyph, rect, .. } = c {
            assert_eq!(
                (rect.x, rect.y, rect.w),
                (u(76.0), u(32.0), u(88.0)),
                "{glyph:?}"
            );
        }
    }
    assert!(l.cmds.iter().any(|c| matches!(
        c,
        Cmd::Glyph { glyph: GlyphId::ShrimpEyeOpen, colors, .. } if colors[0] == K
    )));
    // Checking: every part lit.
    let l = card(&Card::Checking(progress(100, Under::Plugged)), &m);
    assert_eq!(gauge(&l), vec![color::ORANGE; 8]);
}

#[test]
fn the_progress_card_says_how_far_from_what_to_what_and_what_to_do() {
    let m = FontMeasure;
    let words = |c: &Card| -> Vec<(String, Fx, Color)> {
        texts(&card(c, &m))
            .into_iter()
            .map(|t| (t.0, t.2, t.3))
            .collect()
    };
    let w = words(&Card::Updating(progress(42, Under::Plugged)));
    assert_eq!(
        w,
        vec![
            ("42 %".into(), u(126.0), W),
            ("0.2.0".into(), u(168.0), W),
            ("0.3.0".into(), u(168.0), W),
            ("Keep me plugged in".into(), u(190.0), DIM),
        ]
    );
    // The arrow between the numbers is a shape: three strokes.
    let quads = card(&Card::Updating(progress(42, Under::Plugged)), &m)
        .cmds
        .iter()
        .filter(|c| matches!(c, Cmd::Quad { .. }))
        .count();
    assert_eq!(quads, 3);
    assert_eq!(
        words(&Card::Updating(progress(5, Under::Battery)))[3].0,
        "Leave me on"
    );
    let paused = words(&Card::Updating(progress(5, Under::Paused)));
    assert_eq!(paused[3], ("Buttons pause for now".into(), u(190.0), W));
    let waiting = words(&Card::Updating(progress(
        5,
        Under::Waiting("studio".into()),
    )));
    assert_eq!(waiting[3], ("Waiting for studio".into(), u(190.0), W));
    // A name too long for the line: "the hub".
    let long = words(&Card::Updating(progress(
        5,
        Under::Waiting("a-hub-with-a-name-far-too-long-for-this".into()),
    )));
    assert_eq!(long[3].0, "Waiting for the hub");
    // Over 100 reads as 100.
    assert_eq!(
        words(&Card::Updating(progress(250, Under::Plugged)))[0].0,
        "100 %"
    );
    assert_eq!(
        words(&Card::Checking(progress(100, Under::Plugged)))[0].0,
        "Checking"
    );
    // Restarting: the shrimp whole, from → to, "Back in a moment".
    let r = Card::Restarting {
        from: "0.2.0".into(),
        to: "0.3.0".into(),
    };
    let rw = words(&r);
    assert_eq!(rw[0].0, "Restarting");
    assert_eq!(rw[3], ("Back in a moment".into(), u(190.0), DIM));
    // Versions too long for 17: the smaller size; too long for that: the arrow and `to`.
    let wide = Card::Updating(Progress {
        percent: 5,
        from: "0.4.0-pre.12".into(),
        to: "0.4.0-pre.13".into(),
        under: Under::Plugged,
    });
    let ww = texts(&card(&wide, &m));
    assert!(ww.iter().any(|t| t.0 == "0.4.0-pre.13"), "{ww:?}");
    let widest = Card::Updating(Progress {
        percent: 5,
        from: "aaaaaaaaaaaaaaaa".into(),
        to: "bbbbbbbbbbbbbbbb".into(),
        under: Under::Plugged,
    });
    let t = texts(&card(&widest, &m));
    assert!(!t.iter().any(|t| t.0 == "aaaaaaaaaaaaaaaa"));
    assert!(t.iter().any(|t| t.0 == "bbbbbbbbbbbbbbbb"));
    // Nothing is wider than the card's line.
    for c in [Card::Updating(progress(42, Under::Plugged)), wide, widest] {
        for t in texts(&card(&c, &m)) {
            let w = m.width(&t.0, &style(17.0, 600));
            assert!(w <= LINE_WIDTH + 0.5, "{t:?}");
        }
    }
    for c in [Card::Updating(progress(1, Under::Plugged)), r] {
        assert!(c.update());
        assert!(!c.yours());
        assert_eq!(c.dots(), 0);
    }
}

#[test]
fn update_asks_on_orange_with_two_pills() {
    let m = FontMeasure;
    let c = ask(None, None);
    assert!(c.yours() && c.update());
    let l = card(&c, &m);
    // Full orange, the black shrimp with the orange eye.
    assert!(l.cmds.iter().any(|c| matches!(
        c,
        Cmd::Fill { rect, color: color::ORANGE, .. } if rect.w == u(240.0) && rect.h == u(240.0)
    )));
    let t = texts(&l);
    let at = |s: &str| t.iter().find(|x| x.0 == s).map(|x| (x.2, x.3));
    assert_eq!(at("Update?"), Some((u(126.0), K)));
    assert_eq!(at("OpenShrimp 0.3.0"), Some((u(168.0), K)));
    assert_eq!(at("this shrimp"), Some((u(190.0), K)));
    // Later outlined, black on orange; Update filled, orange on black; both in the top band,
    // centred under the left and the right button.
    assert_eq!(at("Later").map(|x| x.1), Some(K));
    assert_eq!(at("Update").map(|x| x.1), Some(O));
    let strokes: Vec<&PxRect> = l
        .cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Stroke { rect, .. } => Some(rect),
            _ => None,
        })
        .collect();
    assert_eq!(strokes.len(), 1);
    let r = strokes[0];
    assert_eq!((r.y, r.h), (u(6.0), u(28.0)));
    assert_eq!(r.x + r.w / 2, u(60.0));
    assert!(r.w >= u(56.0) && r.w <= u(86.0));
    let pill = l
        .cmds
        .iter()
        .find_map(|c| match c {
            Cmd::Fill { rect, color, .. } if *color == K && rect.y == u(6.0) => Some(*rect),
            _ => None,
        })
        .expect("the Update pill");
    assert_eq!(pill.x + pill.w / 2, u(180.0));
    // A too long version stands alone on its line.
    let long = Card::Question(Ask {
        version: "0.4.0-pre.12345".into(),
        covers: "starts once plugged in".into(),
        fill: None,
        chosen: None,
    });
    let lt = texts(&card(&long, &m));
    assert!(lt.iter().any(|t| t.0 == "0.4.0-pre.12345"), "{lt:?}");
    assert!(lt.iter().any(|t| t.0 == "starts once plugged in"));
}

#[test]
fn a_hold_fills_its_pill_and_got_it_wears_a_check() {
    let m = FontMeasure;
    // Held right half way: the Update pill is an outline filling from the right, Later dims.
    let l = card(&ask(Some((Choice::Update, 50)), None), &m);
    let t = texts(&l);
    assert!(t
        .iter()
        .any(|x| x.0 == "Later" && x.3 == color::TRACK_ON_ORANGE));
    let clips: Vec<&PxRect> = l
        .cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Clip { rect, radii } if radii[0] == 0 && rect.y == u(6.0) => Some(rect),
            _ => None,
        })
        .collect();
    assert_eq!(clips.len(), 1);
    let pill = l
        .cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Stroke { rect, color, .. } if *color == K => Some(*rect),
            _ => None,
        })
        .next()
        .expect("the held pill's outline");
    // Half its width, from its right (outer) edge.
    assert_eq!(clips[0].x + clips[0].w, pill.x + pill.w);
    assert!((clips[0].w - pill.w / 2).abs() <= 1);
    // Held left: Later fills from the left.
    let l = card(&ask(Some((Choice::Later, 30)), None), &m);
    let clip = l
        .cmds
        .iter()
        .find_map(|c| match c {
            Cmd::Clip { rect, radii } if radii[0] == 0 && rect.y == u(6.0) => Some(*rect),
            _ => None,
        })
        .unwrap();
    let left = pill_box(0, m.width(LATER, &style(17.0, 600)), false);
    assert_eq!(clip.x, u(left.0));
    // Got it: the chosen pill filled, a check before its word, grown 21 towards the middle,
    // its outer edge where it was.
    for (choice, i) in [(Choice::Later, 0), (Choice::Update, 1)] {
        let l = card(&ask(None, Some(choice)), &m);
        assert!(l.cmds.iter().any(|c| matches!(
            c,
            Cmd::Glyph { glyph: GlyphId::MarkCheck, colors, .. } if colors[0] == O
        )));
        let word = [LATER, UPDATE][i];
        let ww = m.width(word, &style(17.0, 600));
        let (x0, w0) = pill_box(i, ww, false);
        let (x1, w1) = pill_box(i, ww, true);
        assert_eq!(w1, w0 + 21.0);
        if i == 0 {
            assert_eq!(x1, x0);
        } else {
            assert_eq!(x1 + w1, x0 + w0);
        }
        let other = [UPDATE, LATER][i];
        assert!(texts(&l)
            .iter()
            .any(|x| x.0 == other && x.3 == color::TRACK_ON_ORANGE));
    }
}

#[test]
fn plug_me_in_says_why_it_waits() {
    let m = FontMeasure;
    let c = Card::PlugIn {
        to: "0.3.0".into(),
        percent: Some(34),
    };
    let t = texts(&card(&c, &m));
    let s: Vec<&str> = t.iter().map(|x| x.0.as_str()).collect();
    assert_eq!(
        s,
        [
            "Plug me in",
            "to update to 0.3.0",
            "34 % · it starts above 50 %"
        ]
    );
    let none = Card::PlugIn {
        to: "0.3.0".into(),
        percent: None,
    };
    assert_eq!(texts(&card(&none, &m))[2].0, "it starts above 50 %");
    assert!(!c.yours());
}

#[test]
fn a_boot_after_an_update_names_the_firmware_on_the_splash() {
    let m = FontMeasure;
    let t = texts(&card(&Card::Connected(Some("0.3.0".into())), &m));
    let line = t.iter().find(|t| t.0.starts_with("Connected")).unwrap();
    assert_eq!(line.0, "Connected · 0.3.0");
    assert_eq!((line.2, line.3), (u(168.0), color::WARM_WHITE));
    // Too long for the line: "Connected" alone.
    let long = Card::Connected(Some("0.4.0-pre.12345678".into()));
    assert!(texts(&card(&long, &m)).iter().any(|t| t.0 == "Connected"));
}

fn told(word: Word, line: &str, short: &str, still: &str) -> Card {
    Card::Told(Told {
        word,
        line: line.into(),
        short: short.into(),
        still: still.into(),
    })
}

#[test]
fn went_back_and_stopped_say_the_word_the_reason_and_where_it_stands() {
    let m = FontMeasure;
    let l = card(
        &told(
            Word::WentBack,
            "0.3.0 lost the hub",
            "It lost the hub",
            "0.2.0",
        ),
        &m,
    );
    let t = texts(&l);
    let at = |s: &str| t.iter().find(|t| t.0 == s).unwrap_or_else(|| panic!("{s}"));
    assert_eq!(
        (at("Went back").2, at("Went back").3),
        (u(126.0), color::WARM_WHITE)
    );
    assert_eq!(
        (at("0.3.0 lost the hub").2, at("0.3.0 lost the hub").3),
        (u(168.0), color::WARM_WHITE)
    );
    assert_eq!(
        (at("Still on 0.2.0").2, at("Still on 0.2.0").3),
        (u(190.0), color::DIM)
    );
    // Black, the orange shrimp, the warning badge: nothing asked.
    let glyphs: Vec<GlyphId> = l
        .cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Glyph { glyph, .. } => Some(*glyph),
            _ => None,
        })
        .collect();
    assert!(glyphs.contains(&GlyphId::Shrimp) && glyphs.contains(&GlyphId::BadgeWarning));
    assert!(!l
        .cmds
        .iter()
        .any(|c| matches!(c, Cmd::Fill { color, .. } if *color == color::ORANGE)));
    // A version too long for the line: the reason without it.
    let l = card(
        &told(
            Word::WentBack,
            "0.4.0-pre.12345678 did not start",
            "It did not start",
            "0.4.0-pre.1234567",
        ),
        &m,
    );
    assert!(texts(&l).iter().any(|t| t.0 == "It did not start"));
    let l = card(
        &told(
            Word::Stopped,
            "Damaged on the way",
            "Damaged on the way",
            "5c25cc2",
        ),
        &m,
    );
    let t = texts(&l);
    assert!(t.iter().any(|t| t.0 == "Stopped"));
    assert!(t.iter().any(|t| t.0 == "Still on 5c25cc2"));
}

/// "Older hub" (design round 10, H1, `R10Hub`): the word, the way out, the versions, and the
/// outlined pill "Go back" under the right button only when there is a way back.
#[test]
fn the_older_hub_card_says_the_way_out_and_has_its_pill_only_with_a_way_back() {
    use crate::update::lifeline::{older, HubImage, Lifeline};
    let m = FontMeasure;
    let l = |images: Vec<HubImage>| Lifeline {
        v: 1,
        oldest: 0,
        hub: "0.2.0".into(),
        images,
    };
    let img = vec![HubImage {
        board: "c6".into(),
        version: "0.2.0".into(),
        order: 4,
        image: [1; 32],
    }];
    let running = crate::update::Running {
        order: 9,
        sha256: [0x5c; 32],
    };
    let drawn = |floor: u32| {
        let o = older(&l(img.clone()), 3, "c6", &running, Some("0.3.0"), floor);
        card(&Card::Older(HubOlder::of(&o)), &m)
    };
    let with = drawn(0);
    let t = texts(&with);
    let at = |s: &str| {
        t.iter()
            .find(|t| t.0 == s)
            .unwrap_or_else(|| panic!("{s} in {t:?}"))
    };
    assert_eq!(
        (at("Older hub").2, at("Older hub").3),
        (u(126.0), color::WARM_WHITE)
    );
    assert_eq!(at("Update your hub").2, u(168.0));
    assert_eq!(
        (
            at("hub 0.2.0 · shrimp 0.3.0").2,
            at("hub 0.2.0 · shrimp 0.3.0").3
        ),
        (u(190.0), color::DIM)
    );
    assert_eq!(at(GO_BACK).2, u(6.0 + (28.0 - 21.0) / 2.0));
    let strokes = |l: &DisplayList| {
        l.cmds
            .iter()
            .filter(|c| matches!(c, Cmd::Stroke { .. }))
            .count()
    };
    assert_eq!(strokes(&with), 1);
    // Black, not orange: the card stands for days.
    assert!(!with
        .cmds
        .iter()
        .any(|c| matches!(c, Cmd::Fill { color, .. } if *color == color::ORANGE)));
    // Below the floor: no pill, and the line says there is no way back.
    let below = drawn(5);
    let t = texts(&below);
    assert!(t.iter().any(|t| t.0 == "no way back to 0.2.0"), "{t:?}");
    assert!(!t.iter().any(|t| t.0 == GO_BACK));
    assert_eq!(strokes(&below), 0);
}
