//! The overlay's state machine, its button map, the double press, the text fit and what it
//! draws. The lab's `packages/lab/src/sim/overlay.test.ts` checks the same numbers.

use super::*;
use crate::font::EstimateMeasure;
use alloc::string::ToString;
use alloc::vec;

const M: EstimateMeasure = EstimateMeasure;

fn dismiss() -> Option<Event> {
    Some(Event::Talk {
        answer: "dismiss",
        approval: None,
        rev: None,
    })
}

fn reply(text: &str, awaits: bool) -> Talk {
    Talk {
        awaits,
        ..Talk::with_text(TalkState::Reply, text)
    }
}

fn approval() -> Talk {
    Talk {
        approval: Some("q1".into()),
        no: Some("No".into()),
        yes: Some("Yes".into()),
        ..Talk::with_text(TalkState::Approval, "Send it to the list?")
    }
}

/// An overlay the hub has opened in `t` at 0, the shrimp up.
fn showing(t: Talk) -> Overlay {
    let mut o = Overlay::default();
    o.hub(t, 0, &M);
    o
}

// ---------- the double press ----------

#[test]
fn a_second_press_within_the_window_is_a_double_press() {
    let mut d = DoublePress::default();
    d.first(1000);
    assert!(d.pending());
    assert_eq!(d.next_at(), Some(1000 + DOUBLE_MS));
    assert!(!d.poll(1000 + DOUBLE_MS - 1));
    assert!(d.second(1000 + DOUBLE_MS - 1));
    assert!(!d.pending());
    // The single press is used up: nothing acts later.
    assert!(!d.poll(5000));
}

#[test]
fn a_single_press_acts_when_the_window_has_passed() {
    let mut d = DoublePress::default();
    d.first(1000);
    assert!(!d.second(1000 + DOUBLE_MS), "the window ends at 250 ms");
    assert!(d.poll(1000 + DOUBLE_MS));
    assert!(!d.poll(1000 + DOUBLE_MS + 1), "once");
    assert!(!d.second(1100 + DOUBLE_MS), "nothing waits now");
    assert_eq!(DOUBLE_MS, 250);
}

#[test]
fn a_press_with_no_single_press_waiting_is_no_second_press() {
    let mut d = DoublePress::default();
    assert!(!d.second(10));
    d.first(20);
    d.cancel();
    assert!(!d.second(30));
    assert_eq!(d.next_at(), None);
}

// ---------- the state machine and the buttons ----------

#[test]
fn the_double_press_opens_listening_and_says_listen_start() {
    let mut o = Overlay::default();
    assert!(!o.open());
    assert_eq!(o.begin(100), Event::ListenStart { audio: None });
    assert!(o.open());
    assert!(o.mine());
    assert_eq!(o.talk().state, TalkState::Listening);
    // The hub agrees: nothing changes on screen.
    let before = o.clone();
    o.hub(Talk::of(TalkState::Listening), 150, &M);
    assert_eq!(o, before);
}

#[test]
fn listening_middle_sends_left_dismisses_right_does_nothing() {
    let mut o = Overlay::default();
    o.begin(0);
    assert_eq!(o.press(Button::Bottom, 10), None);
    assert_eq!(o.talk().state, TalkState::Listening);
    assert_eq!(
        o.press(Button::Middle, 2000),
        Some(Event::ListenEnd { text: None })
    );
    assert_eq!(o.talk().state, TalkState::Thinking);

    let mut o = Overlay::default();
    o.begin(0);
    assert_eq!(o.press(Button::Top, 20), dismiss());
    assert!(!o.open());
}

#[test]
fn thinking_left_dismisses_and_nothing_else_does_anything() {
    let mut o = showing(Talk::of(TalkState::Thinking));
    assert_eq!(o.press(Button::Middle, 10), None);
    assert_eq!(o.press(Button::Bottom, 10), None);
    assert_eq!(o.talk().state, TalkState::Thinking);
    assert_eq!(o.press(Button::Top, 10), dismiss());
    assert!(!o.open());
}

#[test]
fn a_reply_that_ends_goes_on_any_press() {
    for b in [Button::Top, Button::Middle, Button::Bottom] {
        let mut o = showing(reply("Pasta timer set: 12 minutes.", false));
        assert_eq!(o.press(b, 10), dismiss(), "{b:?}");
        assert!(!o.open());
    }
}

#[test]
fn a_reply_that_awaits_goes_on_left_and_middle_listens_at_once() {
    let mut o = showing(reply("For how long?", true));
    assert_eq!(o.press(Button::Bottom, 10), None);
    assert_eq!(o.talk().state, TalkState::Reply);
    assert_eq!(
        o.press(Button::Middle, 10),
        Some(Event::ListenStart { audio: None })
    );
    assert_eq!(o.talk().state, TalkState::Listening);
    assert!(o.mine());

    let mut o = showing(reply("For how long?", true));
    assert_eq!(o.press(Button::Top, 10), dismiss());
}

#[test]
fn an_approval_takes_left_for_no_and_right_for_yes_with_its_id() {
    let mut o = showing(approval());
    assert_eq!(o.press(Button::Middle, 10), None);
    assert_eq!(o.talk().state, TalkState::Approval);
    assert_eq!(
        o.press(Button::Top, 10),
        Some(Event::Talk {
            answer: "no",
            approval: Some("q1".into()),
            rev: None,
        })
    );
    assert_eq!(o.talk().state, TalkState::Thinking);

    let mut o = showing(approval());
    assert_eq!(
        o.press(Button::Bottom, 10),
        Some(Event::Talk {
            answer: "yes",
            approval: Some("q1".into()),
            rev: None,
        })
    );
}

#[test]
fn an_error_goes_on_any_press_and_says_nothing() {
    for b in [Button::Top, Button::Middle, Button::Bottom] {
        let mut o = showing(Talk::with_text(TalkState::Error, "I can't talk here yet."));
        assert_eq!(o.press(b, 10), None);
        assert!(!o.open());
    }
}

#[test]
fn a_closed_overlay_takes_no_press() {
    let mut o = Overlay::default();
    assert_eq!(o.press(Button::Middle, 0), None);
    assert!(!o.open());
}

#[test]
fn the_hub_is_the_truth_again_after_a_press() {
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 100);
    o.hub(reply("Done.", false), 900, &M);
    assert_eq!(o.talk().state, TalkState::Reply);
    o.hub(Talk::idle(), 5000, &M);
    assert!(!o.open());
    assert!(!o.mine());
}

// ---------- the device's timers ----------

#[test]
fn listening_without_speech_closes_after_8_s_on_the_device_that_opened_it() {
    let mut o = Overlay::default();
    o.begin(1000);
    assert_eq!(o.next_at(1000 + RISE_MS), Some(1000 + SILENCE_MS));
    assert_eq!(o.poll(1000 + SILENCE_MS - 1), None);
    assert_eq!(o.poll(1000 + SILENCE_MS), dismiss());
    assert!(!o.open());
    assert_eq!(SILENCE_MS, 8000);
}

#[test]
fn speech_holds_the_silence_and_it_counts_again_when_speech_stops() {
    let mut o = Overlay::default();
    o.begin(0);
    o.hear(true, 2000);
    assert_eq!(o.poll(20_000), None);
    // Speech holds the silence, not the cap (the next change: the cap's cue begins).
    assert_eq!(
        o.next_at(20_000),
        Some(CAP_MS - CAP_CUE_MS + CAP_CUE_MS / 10)
    );
    o.hear(false, 20_000);
    assert_eq!(o.poll(20_000 + SILENCE_MS - 1), None);
    assert_eq!(o.poll(20_000 + SILENCE_MS), dismiss());
}

#[test]
fn listening_the_hub_started_elsewhere_does_not_time_out_here() {
    // A second device sees the hub's listening (a reply that awaited): its timer does not run.
    let mut o = showing(Talk::of(TalkState::Listening));
    assert!(!o.mine());
    assert_eq!(o.poll(60_000), None);
    assert!(o.open());
}

#[test]
fn listening_after_a_reply_that_awaits_times_out_on_the_device_that_sent() {
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 500);
    o.hub(reply("For how long?", true), 2000, &M);
    o.hub(Talk::of(TalkState::Listening), 6000, &M);
    assert_eq!(o.poll(6000 + SILENCE_MS), dismiss());
}

#[test]
fn an_error_closes_after_5_s_and_says_nothing() {
    let mut o = showing(Talk::with_text(TalkState::Error, "I can't talk here yet."));
    assert_eq!(o.next_at(RISE_MS), Some(ERROR_MS));
    assert_eq!(o.poll(ERROR_MS - 1), None);
    assert!(o.open());
    assert_eq!(o.poll(ERROR_MS), None);
    assert!(!o.open());
}

// ---------- the shrimp's rise ----------

#[test]
fn the_shrimp_rises_in_640_ms_and_sinks_as_long() {
    let mut o = Overlay::default();
    o.begin(1000);
    assert_eq!(o.up(1000), 0.0);
    assert!(o.up(1320) > 0.0 && o.up(1320) < 1.0);
    assert_eq!(o.up(1000 + RISE_MS), 1.0);
    assert_eq!(o.next_at(1100), Some(1100 + FRAME_MS));
    o.press(Button::Top, 3000);
    assert!(!o.open());
    assert!(o.shows(3000 + RISE_MS - 1));
    assert!(!o.shows(3000 + RISE_MS));
    // Opened again while it sinks: it rises from where it is.
    o.begin(3000 + RISE_MS / 2);
    let mid = o.up(3000 + RISE_MS / 2);
    assert!(mid > 0.0 && mid < 1.0, "{mid}");
    assert_eq!(o.up(3000 + RISE_MS), 1.0);
}

// ---------- text that does not fit ----------

#[test]
fn a_short_text_is_three_lines_of_17_or_fewer() {
    let f = fit(
        "Trash goes out at 7. I set a reminder for a quarter to.",
        &M,
    );
    assert_eq!(f.size, 17.0);
    assert_eq!(f.line_height, 21.0);
    assert_eq!(f.pages.len(), 1);
    assert!(f.lines() <= 3, "{:?}", f.pages);
    assert!(f.w <= 176.0);
}

#[test]
fn a_longer_text_takes_the_floor_of_15_in_four_lines() {
    let t = "The pasta timer is set for twelve minutes and I will tell you when the water boils.";
    let f = fit(t, &M);
    assert_eq!(f.size, 15.0);
    assert_eq!(f.line_height, 19.0);
    assert_eq!(f.pages.len(), 1, "{:?}", f.pages);
    assert!(f.lines() <= 4);
    assert_eq!(f.pages[0].join(" "), t);
}

#[test]
fn the_longest_text_pages_and_each_page_that_goes_on_says_so() {
    let t = "I moved the dentist to Thursday at 10, told Sam you will be late, and set a reminder for the train at 8:40 so you have time to pack the bag.";
    assert!(t.len() <= 140);
    let f = fit(t, &M);
    assert_eq!(f.size, 15.0);
    assert_eq!(f.pages.len(), 2, "{:?}", f.pages);
    // The lab's `overlay.test.ts` lays it out the same.
    assert_eq!(f.pages.iter().map(Vec::len).collect::<Vec<_>>(), vec![4, 3]);
    assert!(f.pages.iter().all(|p| p.len() <= 4));
    assert!(f.pages[0].last().unwrap().ends_with(MORE));
    assert!(!f.pages[1].last().unwrap().ends_with(MORE));
    let joined = f
        .pages
        .iter()
        .flatten()
        .map(|l| l.trim_end_matches(MORE).to_string())
        .collect::<Vec<_>>()
        .join(" ");
    assert_eq!(joined, t);
    for (p, ws) in f.pages.iter().zip(&f.widths) {
        for (l, w) in p.iter().zip(ws) {
            assert!(*w <= 176.0 + 0.01, "{l}: {w}");
        }
    }
    // Each page stays a message's time of its lines, then round again.
    let first = message_ms(f.pages[0].len());
    assert_eq!(f.page_at(0), 0);
    assert_eq!(f.page_at(first - 1), 0);
    assert_eq!(f.page_at(first), 1);
    let total = first + message_ms(f.pages[1].len());
    assert_eq!(f.page_at(total), 0);
    assert_eq!(f.next_turn(10), Some(first));
    assert_eq!(f.next_turn(first), Some(total));
}

#[test]
fn a_word_wider_than_the_bubble_breaks() {
    let f = fit("Supercalifragilisticexpialidociousandthensome", &M);
    assert!(f.pages.iter().flatten().count() >= 2);
    assert!(f.w <= 176.0);
}

#[test]
fn a_message_lasts_4_s_and_1_5_s_a_further_line() {
    assert_eq!(message_ms(1), 4000);
    assert_eq!(message_ms(3), 7000);
    assert_eq!(message_ms(0), 4000);
}

// ---------- what it draws ----------

fn drawn(o: &Overlay, now: Ms) -> DisplayList {
    let mut l = DisplayList::default();
    o.push(&mut l, now);
    l
}

fn glyphs(l: &DisplayList) -> Vec<GlyphId> {
    l.cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Glyph { glyph, .. } => Some(*glyph),
            _ => None,
        })
        .collect()
}

fn texts(l: &DisplayList) -> Vec<String> {
    l.cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Text(t) => Some(t.text.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn the_bubble_shows_once_the_shrimp_is_up() {
    let o = showing(reply("Trash goes out at 7.", false));
    let rising = drawn(&o, RISE_MS / 2);
    assert_eq!(glyphs(&rising), vec![GlyphId::Assistant]);
    assert!(texts(&rising).is_empty());
    let up = drawn(&o, RISE_MS);
    assert_eq!(glyphs(&up), vec![GlyphId::Assistant, GlyphId::TalkTail]);
    assert_eq!(texts(&up), vec!["Trash goes out at 7.".to_string()]);
}

#[test]
fn the_shrimp_sits_36_below_the_edge_and_the_bubble_72_above_it() {
    let o = showing(reply("Trash goes out at 7.", false));
    let l = drawn(&o, RISE_MS);
    let Some(Cmd::Glyph { rect, .. }) = l.cmds.iter().find(|c| matches!(c, Cmd::Glyph { .. }))
    else {
        panic!("no shrimp")
    };
    assert_eq!(*rect, PxRect::from_units(70.0, 164.0, 112.0, 112.0));
    // The bubble: warm white, its bottom at 168, one line of 21 and 11 above and below.
    let bubble = l
        .cmds
        .iter()
        .find_map(|c| match c {
            Cmd::Fill { rect, color, .. } if *color == W => Some(*rect),
            _ => None,
        })
        .unwrap();
    assert_eq!(bubble.y + bubble.h, to_fx(168.0, SCALE));
    assert_eq!(bubble.h, to_fx(43.0, SCALE));
}

#[test]
fn listening_and_thinking_have_no_tail() {
    // Listening shows the microphone until the first speech, and no tail.
    let l = drawn(&showing(Talk::of(TalkState::Listening)), RISE_MS);
    assert_eq!(glyphs(&l), vec![GlyphId::Assistant, GlyphId::Mic]);
    let l = drawn(&showing(Talk::of(TalkState::Thinking)), RISE_MS);
    assert_eq!(glyphs(&l), vec![GlyphId::Assistant]);
}

#[test]
fn thinking_changes_only_the_dots_and_only_every_300_ms() {
    let o = showing(Talk::of(TalkState::Thinking));
    // 1200 ms: the fourth round's first step (the first dot); 1500: the second dot.
    let a = drawn(&o, 1200);
    let b = drawn(&o, 1400);
    assert_eq!(a, b, "the same step draws the same commands");
    let c = drawn(&o, 1500);
    assert_eq!(a.cmds.len(), c.cmds.len());
    let changed: Vec<usize> = (0..a.cmds.len())
        .filter(|i| a.cmds[*i] != c.cmds[*i])
        .collect();
    assert_eq!(changed.len(), 2, "one dot lifts, one settles: {changed:?}");
    // The beat with none (900 to 1200 ms): only the lifted dot settles.
    let beat = drawn(&o, 1000);
    let changed = (0..a.cmds.len())
        .filter(|i| a.cmds[*i] != beat.cmds[*i])
        .count();
    assert_eq!(changed, 1);
    assert_eq!(o.next_at(1000), Some(1200));
}

#[test]
fn an_approval_draws_no_and_yes_under_the_side_buttons() {
    let l = drawn(&showing(approval()), RISE_MS);
    let t = texts(&l);
    assert_eq!(t, vec!["Send it to the list?", "No", "Yes"]);
    let pills: Vec<PxRect> = l
        .cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Stroke { rect, .. } => Some(*rect),
            _ => None,
        })
        .collect();
    assert_eq!(pills.len(), 2);
    assert_eq!(pills[0], PxRect::from_units(32.0, 6.0, 56.0, 28.0));
    assert_eq!(pills[1], PxRect::from_units(152.0, 6.0, 56.0, 28.0));
}

#[test]
fn a_long_reply_turns_its_pages() {
    let t = "I moved the dentist to Thursday at 10, told Sam you will be late, and set a reminder for the train at 8:40 so you have time to pack the bag.";
    let o = showing(reply(t, false));
    let f = o.fit().unwrap().clone();
    let first = texts(&drawn(&o, RISE_MS));
    assert_eq!(first, f.pages[0]);
    let turn = message_ms(f.pages[0].len());
    assert_eq!(texts(&drawn(&o, turn)), f.pages[1]);
    assert_eq!(o.next_at(RISE_MS), Some(turn));
}

#[test]
fn nothing_is_drawn_once_the_shrimp_has_sunk() {
    let mut o = showing(reply("Done.", false));
    o.hub(Talk::idle(), 5000, &M);
    assert!(!drawn(&o, 5000 + RISE_MS / 2).cmds.is_empty());
    assert!(drawn(&o, 5000 + RISE_MS).cmds.is_empty());
}

#[test]
fn the_dim_keeps_half_of_every_colour() {
    assert_eq!(dim_color(Color(0xF4EFE8), 0.5), Color(0x7A7874));
    assert_eq!(dim_color(Color(0xFF6A3D), 0.5), Color(0x80351F));
    assert_eq!(dim_color(K, 0.5), K);
    let mut l = DisplayList::default();
    fill(&mut l, 0.0, 0.0, 10.0, 10.0, 0.0, Color(0xFFFFFF));
    dim(&mut l);
    assert!(matches!(
        l.cmds[0],
        Cmd::Fill {
            color: Color(0x808080),
            ..
        }
    ));
}

#[test]
fn a_stop_refused_or_unavailable_shows_the_calm_error_and_closes_by_itself() {
    for (reason, text) in [
        (StopReason::Refused, STOP_REFUSED),
        (StopReason::Unavailable, STOP_UNAVAILABLE),
    ] {
        let mut o = Overlay::default();
        assert_eq!(o.begin(0), Event::ListenStart { audio: None });
        o.hear(true, 100);
        o.stop(reason, 200, &M);
        assert_eq!(o.talk(), &Talk::with_text(TalkState::Error, text));
        assert!(o.fit().is_some());
        // Capturing stopped: no speech is heard any more.
        assert!(!o.speech);
        assert_eq!(o.next_at(1000), Some(200 + ERROR_MS));
        assert_eq!(o.poll(200 + ERROR_MS), None);
        assert!(!o.open());
    }
}

#[test]
fn a_stop_busy_ends_the_listen_at_once_and_shows_the_dots_never_a_dismiss() {
    // The hub refused this device's double press (the shrimp is on the last sentence, or
    // another device holds the exchange, #100): the listen ends here at once. Before, it kept
    // showing listening and its silence sent `dismiss` 8 s later, which could cancel someone's
    // running turn.
    let mut o = Overlay::default();
    o.begin(0);
    o.hear(true, 100);
    o.stop(StopReason::Busy, 200, &M);
    assert_eq!(o.talk(), &Talk::of(TalkState::Thinking));
    assert!(!o.speech);
    for t in [200 + SILENCE_MS, LISTEN_CAP_MS + 1, 60_000] {
        assert_eq!(o.poll(t), None, "no dismiss, no listen-end at {t}");
    }
    // The hub's state follows and is the truth (another device's listening here).
    o.hub(
        Talk {
            mine: Some(false),
            rev: Some(8),
            ..Talk::of(TalkState::Listening)
        },
        300,
        &M,
    );
    assert!(!o.mine());
    assert_eq!(o.poll(300 + SILENCE_MS), None);
    // A busy while this device only shows the hub's state changes nothing on screen.
    let mut o = showing(Talk {
        mine: Some(false),
        ..reply("On it.", false)
    });
    o.stop(StopReason::Busy, 10, &M);
    assert_eq!(o.talk().state, TalkState::Reply);
}

// ---------- whose exchange it is (talk ownership, #100) ----------

fn owned(t: Talk, mine: bool, rev: u32) -> Talk {
    Talk {
        mine: Some(mine),
        rev: Some(rev),
        ..t
    }
}

#[test]
fn another_devices_listen_over_this_devices_reply_opens_no_microphone_here() {
    // The review's finding 12: this device sent the sentence, its reply awaits; another device
    // double-presses and the hub turns the exchange to listening. The hub says it is not this
    // device's: no listen starts here, and its silence closes nothing.
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 1000);
    o.hub(owned(Talk::of(TalkState::Thinking), true, 2), 1100, &M);
    o.hub(owned(reply("For how long?", true), true, 3), 3000, &M);
    assert!(o.mine());
    assert_eq!(
        o.hub(owned(Talk::of(TalkState::Listening), false, 4), 5000, &M),
        None
    );
    assert!(!o.mine());
    assert_eq!(o.poll(5000 + SILENCE_MS), None);
    assert!(o.open());
}

#[test]
fn a_listen_the_hub_gives_to_another_device_ends_here() {
    // Two double presses in the same moment: this device opened listening itself, but the hub
    // gave the exchange to the other one: not this device's any more (the firmware's capture
    // runs only while `mine`), and no silence timer.
    let mut o = Overlay::default();
    o.begin(0);
    assert!(o.mine());
    o.hub(owned(Talk::of(TalkState::Listening), false, 5), 40, &M);
    assert!(!o.mine());
    assert_eq!(o.poll(40 + SILENCE_MS), None);
    assert_eq!(o.next_at(40 + SILENCE_MS), None);
}

#[test]
fn the_hub_says_whose_the_brains_own_words_are() {
    // The brain speaks by itself to this device (it spoke last, or it is the first trusted
    // board): the hub says mine, and the listening after the reply that awaits starts here,
    // although this device sent nothing.
    let mut o = Overlay::default();
    assert_eq!(o.hub(owned(reply("Another?", true), true, 9), 0, &M), None);
    assert!(o.mine());
    assert_eq!(
        o.hub(owned(Talk::of(TalkState::Listening), true, 10), 4000, &M),
        Some(Event::ListenStart { audio: None })
    );
    // Nobody's (no device spoke lately, no trusted board): shown here, no microphone opens.
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 1000);
    o.hub(Talk::idle(), 2000, &M);
    o.hub(owned(reply("Water the plants?", true), false, 11), 9000, &M);
    assert_eq!(
        o.hub(owned(Talk::of(TalkState::Listening), false, 12), 13_000, &M),
        None
    );
    // Middle there asks to listen here (the hub gives it to the first device to answer, or
    // refuses calmly when another device holds it): never `listen-end`, which would close it.
    assert_eq!(
        o.press(Button::Middle, 13_500),
        Some(Event::ListenStart { audio: None })
    );
    assert!(o.mine());
}

#[test]
fn answers_name_the_revision_the_hub_showed() {
    // A hub that names its states: a Yes, a No and a dismiss carry the revision on show, so a
    // late one (a held button, a frame that waited) cannot answer something that changed.
    let mut o = showing(owned(approval(), true, 41));
    assert_eq!(
        o.press(Button::Bottom, 10),
        Some(Event::Talk {
            answer: "yes",
            approval: Some("q1".into()),
            rev: Some(41),
        })
    );
    o.hub(owned(Talk::of(TalkState::Thinking), true, 42), 20, &M);
    assert_eq!(
        o.press(Button::Top, 30),
        Some(Event::Talk {
            answer: "dismiss",
            approval: None,
            rev: Some(42),
        })
    );
    assert_eq!(o.hub_rev(), Some(42));
    // An older hub sends none: none is named (its strict schema would refuse the field).
    let mut o = showing(approval());
    assert_eq!(
        o.press(Button::Top, 10),
        Some(Event::Talk {
            answer: "no",
            approval: Some("q1".into()),
            rev: None,
        })
    );
}

#[test]
fn welcome_shows_the_truth_after_a_reconnect() {
    // A bubble left from before the hub restarted mid-exchange: the welcome says idle, it goes.
    let mut o = showing(owned(reply("On it.", false), true, 7));
    o.welcome(Some(owned(Talk::idle(), false, 900)), 100, &M);
    assert!(!o.open());
    assert_eq!(o.hub_rev(), Some(900));
    // The link lost while thinking: the bubble says so; a hub that says idle leaves it its 5 s.
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 100);
    o.lost(200, &M);
    o.welcome(Some(owned(Talk::idle(), false, 5)), 300, &M);
    assert_eq!(o.talk().text.as_deref(), Some(LINK_LOST));
    // The hub still on it (the link dropped, not the hub): the truth at once, this device's.
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 100);
    o.lost(200, &M);
    o.welcome(Some(owned(Talk::of(TalkState::Thinking), true, 6)), 300, &M);
    assert_eq!(o.talk().state, TalkState::Thinking);
    assert!(o.mine());
    // An older hub (no talk in welcome): closes, but the link-lost bubble stays its 5 s.
    let mut o = showing(reply("On it.", false));
    o.welcome(None, 100, &M);
    assert!(!o.open());
    assert_eq!(o.hub_rev(), None);
    let mut o = Overlay::default();
    o.begin(0);
    o.lost(10, &M);
    o.welcome(None, 20, &M);
    assert_eq!(o.talk().state, TalkState::Error);
}

#[test]
fn a_stop_cap_ends_the_listening_on_screen_at_once_and_says_nothing() {
    // The playtest: 30 s heard, the microphone is closed: the dots, as after the middle press
    // (the hub transcribes what it has), so nobody talks on into a closed microphone.
    let mut o = Overlay::default();
    o.begin(0);
    o.hear(true, 100);
    o.stop(StopReason::Cap, 30_000, &M);
    assert_eq!(o.talk(), &Talk::of(TalkState::Thinking));
    assert!(!o.speech);
    assert!(o.mine(), "the exchange stays this device's");
    // The dots step from the stop on; the silence's close does not run any more.
    assert_eq!(o.next_at(30_000), Some(30_000 + DOT_STEP_MS));
    assert_eq!(o.poll(60_000), None);
    // Middle does nothing on the dots; left still dismisses.
    assert_eq!(o.press(Button::Middle, 30_100), None);
    assert_eq!(o.press(Button::Top, 30_200), dismiss());
    // A cap after the press (thinking already) or on a closed overlay changes nothing.
    let mut o = showing(Talk::of(TalkState::Thinking));
    o.stop(StopReason::Cap, 10, &M);
    assert_eq!(o.talk(), &Talk::of(TalkState::Thinking));
    let mut o = Overlay::default();
    o.stop(StopReason::Cap, 10, &M);
    assert!(!o.open());
}

// ---------- listening again after a reply that awaits (the playtest) ----------

#[test]
fn the_hub_turning_this_devices_exchange_to_listening_starts_a_listen() {
    // The device opened it and sent the sentence; the reply awaits; after its time the hub
    // says listening: the device starts the listen itself (capture, `listen-start`).
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 3000);
    assert_eq!(o.hub(Talk::of(TalkState::Thinking), 3100, &M), None);
    assert_eq!(o.hub(reply("For how long?", true), 5000, &M), None);
    assert_eq!(
        o.hub(Talk::of(TalkState::Listening), 9000, &M),
        Some(Event::ListenStart { audio: None })
    );
    assert!(o.mic(), "a new listen shows the microphone");
    // The hub saying listening again (after its `ack`, a resend) starts nothing more.
    assert_eq!(o.hub(Talk::of(TalkState::Listening), 9100, &M), None);
    // Its silence closes it like the device's own listen: 8 s without speech says dismiss.
    assert_eq!(o.next_at(9100), Some(9000 + SILENCE_MS));
    assert_eq!(o.poll(9000 + SILENCE_MS), dismiss());
    assert!(!o.open());
}

#[test]
fn a_listen_the_device_started_itself_is_not_started_again() {
    // The middle press on a reply that awaits listens at once; the hub's listening that
    // follows (its echo of the `listen-start`, or its own turn after the reply's time) does
    // not start a second listen.
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 1000);
    o.hub(reply("For how long?", true), 2000, &M);
    assert_eq!(
        o.press(Button::Middle, 3000),
        Some(Event::ListenStart { audio: None })
    );
    assert_eq!(o.hub(Talk::of(TalkState::Listening), 3050, &M), None);
}

#[test]
fn another_devices_exchange_turning_to_listening_starts_nothing_here() {
    // A device that only shows the exchange (another device opened it, or it came after a
    // reconnect) never opens its microphone, and its silence closes nothing.
    let mut o = showing(reply("For how long?", true));
    assert!(!o.mine());
    assert_eq!(o.hub(Talk::of(TalkState::Listening), 5000, &M), None);
    assert_eq!(o.poll(5000 + SILENCE_MS + 1), None);
    assert!(o.open());
    // An approval answered here makes the exchange this device's: its next listen is too.
    let mut o = showing(approval());
    o.press(Button::Bottom, 100);
    o.hub(reply("Sent. Anything else?", true), 2000, &M);
    assert_eq!(
        o.hub(Talk::of(TalkState::Listening), 6000, &M),
        Some(Event::ListenStart { audio: None })
    );
}

#[test]
fn a_reply_after_its_bubble_was_closed_still_listens_on_the_device_that_sent() {
    // The hub's reply first, then the work: closing a reply that ends lets the turn work on
    // (the hub's `dismiss` after `done`). When that turn asks something later, the overlay
    // opens from idle; the device that sent the sentence still owns it and listens.
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 1000);
    o.hub(Talk::of(TalkState::Thinking), 1100, &M);
    o.hub(reply("Checking Göttingen.", false), 3000, &M);
    assert_eq!(o.press(Button::Top, 3500), dismiss());
    assert!(!o.open());
    assert_eq!(o.hub(reply("Which Göttingen?", true), 9000, &M), None);
    assert!(o.mine());
    assert_eq!(
        o.hub(Talk::of(TalkState::Listening), 13_000, &M),
        Some(Event::ListenStart { audio: None })
    );
    assert_eq!(o.poll(13_000 + SILENCE_MS), dismiss());
    // The brain speaking by itself to a device that never talked: it only shows.
    let mut o = Overlay::default();
    assert_eq!(o.hub(reply("Time's up. Another?", true), 0, &M), None);
    assert!(!o.mine());
    assert_eq!(o.hub(Talk::of(TalkState::Listening), 4000, &M), None);
}

#[test]
fn another_devices_listen_makes_the_exchange_theirs() {
    // This device asked and its reply (done) shows; another device double-presses: the hub
    // says listening. That listen is theirs: no second microphone here, no silence timer.
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 1000);
    o.hub(reply("Five minutes, starting now.", false), 2000, &M);
    assert!(o.mine());
    assert_eq!(o.hub(Talk::of(TalkState::Listening), 3000, &M), None);
    assert!(!o.mine());
    assert_eq!(o.poll(3000 + SILENCE_MS), None);
    // Their reply later, after the overlay closed, does not belong here either.
    o.hub(Talk::idle(), 20_000, &M);
    o.hub(reply("Which list?", true), 30_000, &M);
    assert_eq!(o.hub(Talk::of(TalkState::Listening), 34_000, &M), None);
    // A sentence typed elsewhere (thinking from idle) clears it the same way.
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 1000);
    o.hub(Talk::idle(), 5000, &M);
    o.hub(Talk::of(TalkState::Thinking), 9000, &M);
    o.hub(reply("Sure?", true), 10_000, &M);
    assert_eq!(o.hub(Talk::of(TalkState::Listening), 14_000, &M), None);
}

// ---------- the link drops (the playtest) ----------

#[test]
fn the_link_dropping_while_listening_or_thinking_says_so_and_closes_by_itself() {
    for state in [TalkState::Listening, TalkState::Thinking] {
        let mut o = Overlay::default();
        o.begin(0);
        if state == TalkState::Thinking {
            o.press(Button::Middle, 1000);
        }
        o.lost(2000, &M);
        assert_eq!(o.talk(), &Talk::with_text(TalkState::Error, LINK_LOST));
        assert!(o.fit().is_some());
        let l = drawn(&o, 2000 + RISE_MS);
        assert_eq!(glyphs(&l), vec![GlyphId::Assistant, GlyphId::TalkTail]);
        // It closes by itself after 5 s and says nothing (the hub is not there).
        assert_eq!(o.next_at(2100), Some(2000 + ERROR_MS));
        assert_eq!(o.poll(2000 + ERROR_MS), None);
        assert!(!o.open());
    }
    // A reply, an approval or an error just closes (the hub sends its state again).
    for t in [reply("Done.", false), approval()] {
        let mut o = showing(t);
        o.lost(10, &M);
        assert!(!o.open());
    }
    let mut o = Overlay::default();
    o.lost(10, &M);
    assert!(!o.open());
}

// ---------- the microphone, then the waves (the playtest) ----------

#[test]
fn listening_shows_the_microphone_until_the_first_speech_then_the_level() {
    let mut o = Overlay::default();
    o.begin(0);
    let up = RISE_MS + 10;
    assert!(o.mic());
    let before = drawn(&o, up);
    assert_eq!(glyphs(&before), vec![GlyphId::Assistant, GlyphId::Mic]);
    assert!(bars(&o, up).is_empty());
    // The microphone sits in the middle of the level's bubble, at whole pixels.
    let mic = before
        .cmds
        .iter()
        .find_map(|c| match c {
            Cmd::Glyph {
                glyph: GlyphId::Mic,
                rect,
                ..
            } => Some(*rect),
            _ => None,
        })
        .unwrap();
    let bubble = o.bubble().1;
    assert_eq!(mic.w, to_fx(O.mic, SCALE));
    assert_eq!(
        (mic.x + mic.w / 2) * 2,
        (to_fx(bubble.x, SCALE) * 2 + to_fx(bubble.w, SCALE)),
        "centred"
    );
    assert_eq!(mic.x % 16, 0);
    assert_eq!(mic.y % 16, 0);
    // Readings below speech keep the microphone and draw nothing new.
    assert!(!o.level(2));
    assert!(!o.hear(false, 500));
    assert_eq!(drawn(&o, up), before);
    // The first speech: the waves, at the level read so far; the bubble keeps its size.
    assert!(o.hear(true, 900));
    assert!(!o.mic());
    let after = drawn(&o, up);
    assert_eq!(glyphs(&after), vec![GlyphId::Assistant]);
    assert_eq!(bars(&o, up).len(), O.level.len());
    let fill_w = |l: &DisplayList| {
        l.cmds
            .iter()
            .find_map(|c| match c {
                Cmd::Fill { rect, color, .. } if *color == W => Some(*rect),
                _ => None,
            })
            .unwrap()
    };
    assert_eq!(fill_w(&before), fill_w(&after));
    // A pause does not bring the microphone back (kept simple).
    assert!(!o.hear(false, 2000));
    assert!(!o.mic());
    // A new listen (after the press, a reply that awaits, the middle) starts with it again.
    o.press(Button::Middle, 3000);
    o.hub(reply("For how long?", true), 4000, &M);
    o.press(Button::Middle, 5000);
    assert!(o.mic());
}

#[test]
fn a_stop_after_the_overlay_closed_opens_nothing() {
    let mut o = Overlay::default();
    o.stop(StopReason::Refused, 0, &M);
    assert!(!o.open());
    let mut o = showing(reply("Done.", false));
    o.stop(StopReason::Unavailable, 10, &M);
    assert_eq!(o.talk().state, TalkState::Reply);
}

// ---------- the level of the voice (voice capture, #123) ----------

/// The heights of the listening bars (in 1/16 px), left to right.
fn bars(o: &Overlay, now: Ms) -> Vec<i32> {
    drawn(o, now)
        .cmds
        .iter()
        .filter_map(|c| match c {
            Cmd::Fill { rect, color, .. } if *color == K && rect.w == to_fx(O.level_bar, SCALE) => {
                Some(rect.h)
            }
            _ => None,
        })
        .collect()
}

#[test]
fn the_bars_follow_the_microphone_in_steps() {
    let mut o = Overlay::default();
    o.begin(0);
    let up = RISE_MS + 10;
    let flat = vec![to_fx(O.level_bar, SCALE); O.level.len()];
    let full: Vec<i32> = O.level.iter().map(|b| to_fx(*b, SCALE)).collect();
    // Speech heard, no reading yet: full (as the simulator draws it); then the speech stops:
    // flat.
    o.hear(true, 100);
    assert_eq!(bars(&o, up), full);
    o.hear(false, 200);
    assert_eq!(bars(&o, up), flat);
    // A first reading of 0 (the room) changes nothing on screen.
    assert!(!o.level(0));
    assert_eq!(bars(&o, up), flat);
    assert!(o.level(crate::audio::LEVEL_STEPS));
    assert_eq!(bars(&o, up), full);
    assert!(
        !o.level(crate::audio::LEVEL_STEPS),
        "the same step draws nothing new"
    );
    assert!(o.level(4));
    let half = bars(&o, up);
    for ((h, f), b) in half.iter().zip(&full).zip(&flat) {
        assert!(h >= b && h <= f, "{half:?}");
    }
    assert!(half != flat && half != full);
    // Thinking: the level is gone, and a reading changes nothing.
    o.press(Button::Middle, up);
    assert!(!o.level(3));
}

// ---------- the microphone never streams unseen or for ever (the device review) ----------

#[test]
fn a_listen_ends_at_the_cap_even_while_speech_goes_on() {
    // The hub caps a listen at 30 s of audio; should its `stop` never come, the device ends the
    // listen itself 5 s later, as the middle press does: `listen-end`, the dots.
    let mut o = Overlay::default();
    o.begin(1000);
    o.hear(true, 1500);
    assert_eq!(o.next_at(1000 + CAP_MS), Some(1000 + LISTEN_CAP_MS));
    assert_eq!(o.poll(1000 + LISTEN_CAP_MS - 1), None);
    assert_eq!(
        o.poll(1000 + LISTEN_CAP_MS),
        Some(Event::ListenEnd { text: None })
    );
    assert_eq!(o.talk().state, TalkState::Thinking);
    assert_eq!(LISTEN_CAP_MS, 35_000);
}

#[test]
fn the_cap_counts_from_the_listen_start_not_from_the_last_speech() {
    let mut o = Overlay::default();
    o.begin(0);
    // Speech on and off: the silence's count starts again each time, the cap's does not.
    for t in (1000..LISTEN_CAP_MS - 4000).step_by(4000) {
        o.hear(true, t);
        o.hear(false, t + 2000);
        assert_eq!(o.poll(t + 2000), None);
    }
    assert_eq!(o.poll(LISTEN_CAP_MS), Some(Event::ListenEnd { text: None }));
}

#[test]
fn a_listen_the_hub_opened_here_is_capped_from_its_own_start() {
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 1000);
    o.hub(reply("For how long?", true), 2000, &M);
    assert!(o.hub(Talk::of(TalkState::Listening), 9000, &M).is_some());
    o.hear(true, 9500);
    assert_eq!(o.poll(9000 + LISTEN_CAP_MS - 1), None);
    assert_eq!(
        o.poll(9000 + LISTEN_CAP_MS),
        Some(Event::ListenEnd { text: None })
    );
}

#[test]
fn another_devices_listen_has_no_cap_here() {
    // Nothing is captured here: the hub's state decides.
    let mut o = showing(Talk::of(TalkState::Listening));
    assert_eq!(o.poll(LISTEN_CAP_MS * 3), None);
    assert!(o.open());
}

#[test]
fn hidden_ends_this_devices_listen_and_nothing_else() {
    // The control centre (or a dark panel) over a listen: it ends, `dismiss` (nothing said
    // is sent).
    let mut o = Overlay::default();
    o.begin(0);
    o.hear(true, 100);
    assert_eq!(o.hidden(200), dismiss());
    assert!(!o.open());
    // Another device's listen shown here, a reply, thinking, an approval: unchanged.
    let mut o = showing(Talk::of(TalkState::Listening));
    assert_eq!(o.hidden(100), None);
    assert!(o.open());
    for t in [
        Talk::of(TalkState::Thinking),
        reply("Ten.", false),
        reply("For how long?", true),
        approval(),
    ] {
        let mut o = showing(t.clone());
        assert_eq!(o.hidden(100), None);
        assert_eq!(o.talk(), &t);
    }
}

// ---------- after the spoken playtest: the double press on an open overlay, the link back ----------

#[test]
fn a_double_press_on_a_reply_that_awaits_listens_and_its_second_press_sends_nothing() {
    // The board's trace: the person double presses (their habit to talk) on a reply that
    // awaits; the first press listens at once, the second came 140 ms later and sent the listen
    // (0.1 s of audio, "too short"): the overlay closed and nothing was heard.
    let mut o = showing(owned(reply("Which city are you in?", true), true, 3));
    assert_eq!(
        o.press(Button::Middle, 1000),
        Some(Event::ListenStart { audio: None })
    );
    assert_eq!(o.press(Button::Middle, 1140), None);
    assert_eq!(o.talk().state, TalkState::Listening);
    assert!(o.own());
    // Its release may come a press's length after the window: still the double press.
    assert_eq!(o.press(Button::Middle, 1000 + SECOND_PRESS_MS - 1), None);
    // A press later sends what was said.
    o.hear(true, 1500);
    assert_eq!(
        o.press(Button::Middle, 4000),
        Some(Event::ListenEnd { text: None })
    );
    // The same right after the hub's own turn to listening (the device listened by itself).
    let mut o = showing(owned(reply("Which city are you in?", true), true, 3));
    assert_eq!(
        o.hub(owned(Talk::of(TalkState::Listening), true, 4), 5000, &M),
        Some(Event::ListenStart { audio: None })
    );
    assert_eq!(o.press(Button::Middle, 5200), None);
    assert_eq!(o.talk().state, TalkState::Listening);
}

#[test]
fn a_listening_shown_after_a_reconnect_listens_here_on_a_press_never_sends_nothing() {
    // The link dropped while the reply awaited; the hub went on to listening meanwhile. The
    // welcome shows it as this device's, but nothing records here: a press starts the listen
    // (before: `listen-end` with no audio, "nothing heard", the overlay closed).
    let mut o = Overlay::default();
    o.begin(0);
    o.press(Button::Middle, 3000);
    o.hub(owned(reply("For how long?", true), true, 5), 4000, &M);
    o.lost(5000, &M);
    assert!(!o.open());
    o.welcome(
        Some(owned(Talk::of(TalkState::Listening), true, 6)),
        7000,
        &M,
    );
    assert_eq!(o.talk().state, TalkState::Listening);
    assert!(o.mine() && !o.own(), "shown, not recorded");
    // Its silence closes it as before; no cap runs for a listen that is not this device's own.
    assert_eq!(o.next_at(7000 + RISE_MS), Some(7000 + SILENCE_MS));
    let mut o = Overlay::default();
    o.welcome(
        Some(owned(Talk::of(TalkState::Listening), true, 6)),
        7000,
        &M,
    );
    assert_eq!(
        o.press(Button::Middle, 8000),
        Some(Event::ListenStart { audio: None })
    );
    assert!(o.own());
}

#[test]
fn an_approval_arriving_mid_listen_ends_the_listen_here_and_takes_the_buttons() {
    // The work of an earlier sentence asks for approval while this device listens for the next
    // one: the approval shows, the listen is over here (the firmware's capture runs only while
    // listening), no timer of the listen fires later, and the buttons answer the approval.
    let mut o = Overlay::default();
    o.begin(0);
    o.hear(true, 1000);
    assert_eq!(o.cue(CAP_MS - 1000), Some(2));
    assert_eq!(o.hub(owned(approval(), true, 5), 3000, &M), None);
    assert_eq!(o.talk().state, TalkState::Approval);
    assert!(o.mine() && !o.own());
    assert_eq!(o.cue(CAP_MS - 1000), None, "no cue over an approval");
    // Neither the silence nor the cap ends anything: no stray `listen-end`.
    assert_eq!(o.poll(3000 + SILENCE_MS), None);
    assert_eq!(o.poll(LISTEN_CAP_MS + 1), None);
    assert!(o
        .next_at(3000 + RISE_MS)
        .is_none_or(|t| t > LISTEN_CAP_MS + 1));
    // Middle does nothing on an approval (not even a listen); right says yes with its id.
    assert_eq!(o.press(Button::Middle, LISTEN_CAP_MS + 2), None);
    assert_eq!(
        o.press(Button::Bottom, LISTEN_CAP_MS + 3),
        Some(Event::Talk {
            answer: "yes",
            approval: Some("q1".into()),
            rev: Some(5),
        })
    );
    assert_eq!(o.talk().state, TalkState::Thinking);
}

#[test]
fn a_press_on_a_listening_the_hub_returned_to_after_an_approval_listens_here() {
    // The approval cut this device's listen; answered, the hub goes back to listening for the
    // exchange (this device's). Nothing records here yet: a middle press starts the listen
    // (never a `listen-end` with no audio), and the double press's second one sends nothing.
    let mut o = Overlay::default();
    o.begin(0);
    o.hub(owned(approval(), true, 5), 3000, &M);
    o.press(Button::Bottom, 4000);
    assert_eq!(
        o.hub(owned(Talk::of(TalkState::Listening), true, 6), 4500, &M),
        None,
        "the hub's listening after an approval is no reply that awaited: nothing starts by itself"
    );
    assert!(o.mine() && !o.own(), "shown, not recorded");
    assert_eq!(o.cue(4500 + CAP_MS), None);
    assert_eq!(
        o.press(Button::Middle, 6000),
        Some(Event::ListenStart { audio: None })
    );
    assert!(o.own());
    assert_eq!(o.press(Button::Middle, 6000 + DOUBLE_MS), None);
    assert_eq!(o.talk().state, TalkState::Listening);
    // Its own listen now: speech, then a press sends it.
    o.hear(true, 7000);
    assert_eq!(
        o.press(Button::Middle, 9000),
        Some(Event::ListenEnd { text: None })
    );
    assert_eq!(o.talk().state, TalkState::Thinking);
}

#[test]
fn the_link_lost_while_listening_says_so_and_a_double_press_listens_again_once_it_is_back() {
    let mut o = Overlay::default();
    o.begin(0);
    o.hear(true, 1000);
    o.lost(2000, &M);
    assert_eq!(o.talk().text.as_deref(), Some(LINK_LOST));
    assert!(!o.own());
    // Back: the hub says idle; the bubble stays its 5 s, then closes by itself.
    o.welcome(Some(owned(Talk::idle(), false, 9)), 3000, &M);
    assert_eq!(o.talk().text.as_deref(), Some(LINK_LOST));
    assert_eq!(o.poll(2000 + ERROR_MS), None);
    assert!(!o.open());
    // The double press opens it again.
    assert_eq!(o.begin(8000), Event::ListenStart { audio: None });
    assert!(o.own());
}

fn pale_bars(o: &Overlay, now: Ms) -> usize {
    drawn(o, now)
        .cmds
        .iter()
        .filter(|c| {
            matches!(c, Cmd::Fill { rect, color, .. }
                if *color == PALE && rect.w == to_fx(O.level_bar, SCALE))
        })
        .count()
}

#[test]
fn the_bars_go_pale_one_by_one_in_the_last_5_s_before_the_cap() {
    assert_eq!((CAP_MS, CAP_CUE_MS), (30_000, 5000));
    let n = O.level.len();
    let mut o = Overlay::default();
    o.begin(1000);
    o.hear(true, 2000);
    assert_eq!(o.cue(1000 + 25_000 - 1), None);
    assert_eq!(pale_bars(&o, 1000 + 20_000), 0);
    assert_eq!(o.cue(1000 + 25_000), Some(n));
    assert_eq!(o.next_at(1000 + 25_000), Some(1000 + 25_500));
    assert_eq!(o.cue(1000 + 25_500), Some(n - 1));
    assert_eq!(pale_bars(&o, 1000 + 27_500), 5);
    assert_eq!(bars(&o, 1000 + 27_500).len(), 5);
    assert_eq!(o.cue(1000 + 29_999), Some(1));
    assert_eq!(o.cue(1000 + 30_000), Some(0));
    assert_eq!(pale_bars(&o, 1000 + 30_000), n);
    // The hub's cap: the dots, as today; the cue is gone with the listen.
    o.stop(StopReason::Cap, 1000 + 30_050, &M);
    assert_eq!(o.talk().state, TalkState::Thinking);
    assert_eq!(o.cue(1000 + 30_050), None);
    // Only on this device's own listen, and only once the level shows.
    let mut o = showing(Talk::of(TalkState::Listening));
    o.hear(true, 100);
    assert_eq!(o.cue(28_000), None);
    let mut o = Overlay::default();
    o.begin(0);
    assert_eq!(o.cue(28_000), None, "the microphone, no bars yet");
}
