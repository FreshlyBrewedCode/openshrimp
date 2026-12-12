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
    Card::Connected,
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
    let under = card(&Card::Connected, &FontMeasure);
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

#[test]
fn an_update_shows_its_percent_from_to_and_a_bar() {
    let m = FontMeasure;
    let bars = |l: &DisplayList| -> Vec<(Fx, Color)> {
        l.cmds
            .iter()
            .filter_map(|c| match c {
                Cmd::Fill { rect, color, .. } if rect.y == u(BAR_TOP) => Some((rect.w, *color)),
                _ => None,
            })
            .collect()
    };
    let c = Card::Updating {
        percent: 42,
        from_to: "0.2.4 to 0.3.0".into(),
    };
    assert_eq!(
        c.lines(&m),
        ("Updating 42 %".into(), "0.2.4 to 0.3.0".into())
    );
    let l = card(&c, &m);
    // The track (40 wide) and the done part (42 % of it); no dots.
    assert_eq!(bars(&l), vec![(u(40.0), OFF), (u(40.0 * 0.42), W)]);
    assert_eq!(c.dots(), 0);
    assert!(!c.yours());
    // Every line on the grid, within the card's width.
    for t in texts(&l).iter().filter(|t| t.0 != "ShrimpOS") {
        assert!([u(168.0), u(190.0)].contains(&t.2), "{:?}", t.0);
    }
    // Nothing done yet: the track alone; over 100 reads as 100.
    let zero = card(
        &Card::Updating {
            percent: 0,
            from_to: String::new(),
        },
        &m,
    );
    assert_eq!(bars(&zero), vec![(u(40.0), OFF)]);
    assert_eq!(
        texts(&zero).len(),
        2,
        "the word and one line: no empty second line"
    );
    let over = Card::Updating {
        percent: 250,
        from_to: String::new(),
    };
    assert_eq!(over.lines(&m).0, "Updating 100 %");
    // Restarting: the bar full, the same from → to.
    let r = Card::Restarting {
        from_to: "0.2.4 to 0.3.0".into(),
    };
    assert_eq!(r.lines(&m), ("Restarting".into(), "0.2.4 to 0.3.0".into()));
    assert_eq!(bars(&card(&r, &m)), vec![(u(40.0), OFF), (u(40.0), W)]);
    // A from → to too wide for the card is left out rather than cut.
    let wide = Card::Updating {
        percent: 5,
        from_to: "a-very-long-development-release to another-long-one".into(),
    };
    assert_eq!(wide.lines(&m).1, "");
}
