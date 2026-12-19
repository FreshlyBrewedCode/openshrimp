use shrimp_core::font::FontMeasure;
use shrimp_core::layout::questions::{self, Agent, QuestionGrid, State::*};
use shrimp_core::layout::{layout, Draw, Pane, PaneLayout, Part};
use shrimp_core::protocol::HubMessage;
use shrimp_core::tokens::{color, GlyphId, Surface};
use shrimp_core::touch::target::{roster_in, Roster};
use shrimp_core::widget::Badge;

fn draw(states: &[questions::State], pointer: Option<usize>, w: f32, h: f32) -> Option<PaneLayout> {
    let agents: Vec<_> = states
        .iter()
        .map(|&state| Agent {
            state,
            headline: "Supercalifragilisticexpialidocious?",
            since: "2m",
        })
        .collect();
    questions::layout(
        &QuestionGrid {
            project: "a-very-long-project-name",
            agents: &agents,
            pointer,
        },
        &Pane::new(w, h),
        &FontMeasure,
    )
}
fn part(l: &PaneLayout, part: Part) -> Option<&Draw> {
    l.draws.iter().find(|k| k.key.part == part).map(|k| &k.draw)
}
fn text(l: &PaneLayout, p: Part) -> &str {
    let Some(Draw::Text(t)) = part(l, p) else {
        panic!("missing {p:?}")
    };
    &t.text
}

#[test]
fn explicit_waits_only_and_the_pointer_owns_the_head() {
    let states = [Attention, Asking, Deferred, Failed, Done, Asking, Working];
    let l = draw(&states, None, 240., 240.).unwrap();
    assert!(matches!(
        part(&l, Part::Fill),
        Some(Draw::Rect {
            h: 142.,
            fill: Some(color::ORANGE),
            ..
        })
    ));
    assert_eq!(l.surface, Surface::Black);
    assert_eq!(text(&l, Part::Time), "1 of 2");
    assert_eq!(part(&l, Part::ItemBadge(0)), None);
    for (i, badge, fill) in [
        (1, GlyphId::BadgeQuestion, color::ORANGE),
        (2, GlyphId::BadgeQuestion, color::WARM_WHITE),
        (3, GlyphId::BadgeCross, color::ORANGE),
        (4, GlyphId::BadgeCheck, color::WARM_WHITE),
    ] {
        let Some(Draw::Glyph { glyph, colors, .. }) = part(&l, Part::ItemBadge(i)) else {
            panic!()
        };
        assert_eq!(*glyph, badge);
        assert_eq!(
            colors[glyph.roles().iter().position(|&r| r == "badge").unwrap()],
            fill
        );
    }
    for (i, badge) in [
        (0, None),
        (2, Some(Badge::Question)),
        (4, Some(Badge::Check)),
    ] {
        let p = draw(&states, Some(i), 240., 240.).unwrap();
        assert_eq!(p.surface, Surface::Black);
        assert_eq!(p.badge, badge);
        assert_eq!(part(&p, Part::Fill), None);
        assert_eq!(part(&p, Part::ItemBadge(1)), part(&l, Part::ItemBadge(1)));
    }
    assert_eq!(
        text(&draw(&states, Some(5), 240., 119.).unwrap(), Part::Time),
        "2 of 2"
    );
    let single = draw(&[Asking], None, 240., 240.).unwrap();
    assert_eq!(single.surface, Surface::Orange);
    assert_eq!(part(&single, Part::Pointer), None);
    assert!(draw(&[], None, 240., 240.).is_none());
    assert!(draw(&[Asking; 13], None, 240., 240.).is_none());
    assert!(draw(&[Asking], Some(1), 240., 240.).is_none());
}

#[test]
fn the_drawn_places_are_the_hit_map_including_more() {
    for n in [2, 3, 7, 12] {
        let l = draw(&vec![Asking; n], Some(n - 1), 240., 240.).unwrap();
        for i in 0..n {
            let Some(Draw::Glyph { x, y, w, h, .. }) = part(&l, Part::ItemIcon(i as u8)) else {
                panic!()
            };
            assert_eq!(roster_in(&l.draws, x + w / 2., y + h / 2.), Roster::Icon(i));
        }
        assert_eq!(roster_in(&l.draws, 45., 120.), Roster::Outside);
    }
    for i in 0..12 {
        let grid = draw(&[Asking; 12], Some(i), 240., 240.).unwrap();
        let Some(Draw::Rect { x, y, w, h, .. }) = part(&grid, Part::Pointer) else {
            panic!()
        };
        for dy in [0., h / 2., h - 0.1] {
            assert_eq!(roster_in(&grid.draws, x + w / 2., y + dy), Roster::Icon(i));
        }
    }
    let half = draw(&[Asking; 12], Some(11), 240., 119.).unwrap();
    assert_eq!(text(&half, Part::More), "+7");
    assert_eq!(roster_in(&half.draws, 195., 94.), Roster::Icon(5));
    assert_eq!(roster_in(&half.draws, 45., 74.), Roster::Outside);
}

#[test]
fn long_word_and_double_digit_count_fit_each_pane() {
    for h in [240., 168., 119., 79., 59., 34., 30.] {
        let l = draw(&[Asking; 12], Some(11), 240., h).unwrap();
        assert!(l.hits.is_empty());
        assert_eq!(
            text(&l, Part::Time),
            if h <= 34. { "12 ask" } else { "12 of 12" }
        );
        assert!(text(&l, Part::Name).ends_with('…'));
        if h <= 34. {
            assert_eq!(part(&l, Part::Line(0)), None);
        } else {
            assert!(text(&l, Part::Line(0)).ends_with('…'));
        }
        if h < 119. {
            assert_eq!(l.surface, Surface::Orange);
            assert_eq!(part(&l, Part::Pointer), None);
        }
        for k in l.draws {
            if let Draw::Text(t) = k.draw {
                assert!(t.x >= 30. && t.x + t.w <= 210.01 && t.y >= 0. && t.y + t.line_height <= h);
            }
        }
    }
    for w in [119., 79., 59., 30.] {
        let l = draw(&[Asking; 12], None, w, 240.).unwrap();
        assert!(l
            .draws
            .iter()
            .all(|k| matches!(k.draw, Draw::Glyph{x,w:gw,..} if x>=0. && x+gw<=w)));
        assert_eq!(roster_in(&l.draws, w / 2., 120.), Roster::Outside);
    }
}

#[test]
fn a_define_cannot_supply_a_question_grid() {
    let HubMessage::Define(w) = HubMessage::parse(
        r#"{"t":"define","id":"agents","rev":1,"kind":"agent","status":"working",
        "elements":[{"key":"grid","type":"Entities","props":{
          "questions":[{"state":"asking"}],
          "items":[{"id":"a","name":"shop","headline":"Allow?","status":"needs-you","state":"asking"}]
        }}]}"#,
    ).unwrap() else { panic!("expected a define") };
    let l = layout(&w, &Pane::new(240., 240.), 0, &FontMeasure);
    assert_eq!(part(&l, Part::Fill), None);
    assert_eq!(part(&l, Part::Pointer), None);
    assert_eq!(l.badge, None);
    assert!(part(&l, Part::ItemName(0)).is_some());
}
