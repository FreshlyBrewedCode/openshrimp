//! Exercise the actual board adapter without ESP-IDF or a socket.
#[path = "../../../shrimp-firmware/src/checklist.rs"]
mod board;

use super::{fixture, next_scene, receive, signed, state};
use board::{Action, Checklist, Input};
use serde_json::{json, Value};
use shrimp_core::buttons::Button;
use shrimp_core::display::Cmd;
use shrimp_core::hub::{Effect, Hub};
use shrimp_core::input::Outbox;
use shrimp_core::link::shrimp_link::{Accepted, HubKeyPair, Kind};
use shrimp_core::link::{Connect, Pin};
use shrimp_core::protocol::HubIntro;
use shrimp_core::screen::Panel;
use shrimp_core::sign_in::decode_exact;
use shrimp_core::touch::{Gesture, Recogniser, Sample, Touch};
use shrimp_core::widget::RowState;

#[derive(Default)]
struct Board {
    hub: Hub,
    rows: Checklist,
    finger: Recogniser,
    out: Outbox,
    seq: u32,
    sent: Vec<(u32, Value)>,
    fail: bool,
}

impl Board {
    fn new() -> Self {
        let mut b = Self {
            out: Outbox::new(42),
            ..Self::default()
        };
        b.connect(7);
        b.present(100);
        b
    }

    fn connect(&mut self, g: u32) {
        let f = fixture();
        let intro = HubIntro::parse(f["intro"].to_string().as_bytes()).unwrap();
        let (_, receipt) = board::hello(signed(Some(&intro)), true);
        self.rows.begin(&mut self.hub, g, receipt.unwrap());
        for key in ["welcome", "define", "scene"] {
            self.receive(&f[key], 0);
        }
    }

    fn receive(&mut self, frame: &Value, now: i64) -> Effect {
        let effect = receive(&mut self.hub, frame);
        self.rows.drain(&mut self.hub, now);
        effect
    }

    fn present(&mut self, at: i64) -> Vec<String> {
        let frame = self.hub.frame.clone().unwrap();
        let mut page = self.rows.compose(&self.hub, &frame).unwrap();
        let display = std::mem::take(&mut page.display);
        let words = display
            .cmds
            .into_iter()
            .filter_map(|c| match c {
                Cmd::Text(t) => Some(t.text.to_string()),
                _ => None,
            })
            .collect();
        page.present(&mut self.hub, &frame, at);
        words
    }

    fn report(&mut self, sample: Sample, at: i64, lag: i64, reliable: bool) -> Action {
        self.seq += 1;
        let input = Input {
            sample,
            touch: self.finger.feed(sample, at),
            at: at * 1000,
            sequence: self.seq,
            reliable,
        };
        self.rows
            .input(&mut self.hub, &mut self.out, input, at + lag, |g, text| {
                self.sent.push((g, serde_json::from_str(text).unwrap()));
                !self.fail
            })
    }

    fn down(&mut self, at: i64) -> Action {
        self.report(Sample::at(80., 91.), at, 0, true)
    }

    fn up(&mut self, at: i64) -> Action {
        self.report(Sample::up(), at, 0, true)
    }
}

#[test]
fn encrypted_transport_has_one_write_and_older_hubs_get_no_echo() {
    let f = fixture();
    let intro = &f["intro"];
    let keys = HubKeyPair::generate().unwrap();
    let pin = Pin {
        hub_id: decode_exact(intro["hubId"].as_str().unwrap()).unwrap(),
        key: keys.public,
        name: "Hub".into(),
    };
    for (offered, ready) in [(true, true), (true, false), (false, true)] {
        let mut payload = intro.clone();
        if !offered {
            payload.as_object_mut().unwrap().remove("rowEdits");
        }
        let (device, first) = Connect::start(&pin).unwrap();
        let (second, mut peer) = Accepted::read(&keys.private, &first)
            .unwrap()
            .respond(payload.to_string().as_bytes())
            .unwrap();
        let mut receipt = None;
        let mut connected = device
            .finish(&second, &[7; 32], |key, sig, hub| {
                let mut hello = signed(Some(hub));
                hello.key = Some(key);
                hello.sig = Some(sig);
                let (text, link) = board::hello(hello, ready);
                receipt = link;
                text
            })
            .unwrap();
        let mut bytes = vec![];
        assert_eq!(
            peer.link.open(&connected.hello, &mut bytes).unwrap(),
            Kind::Text
        );
        let hello: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            hello.get("rowEdits"),
            (ready && offered).then_some(&json!(true))
        );
        assert_eq!(receipt.is_some(), ready && offered);
        if receipt.is_some() {
            let mut calls = 0;
            assert!(!board::send_once(
                &mut connected.link,
                &mut Vec::new(),
                &f["press"].to_string(),
                |frame| {
                    calls += 1;
                    assert_eq!(peer.link.open(frame, &mut bytes).unwrap(), Kind::Text);
                    assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), f["press"]);
                    false // ambiguous socket failure
                }
            ));
            assert_eq!(calls, 1);
        }
    }
}

#[test]
fn intermediate_exit_gap_bad_read_delayed_reports_and_console_input_cancel() {
    let mut b = Board::new();
    b.present(350); // same pixels do not restart the guard
    b.down(499);
    assert_eq!(b.up(550), Action::Consumed);
    b.down(600);
    b.report(Sample::at(80., 93.), 620, 0, true);
    b.report(Sample::at(80., 91.), 640, 0, true);
    assert_eq!(b.up(670), Action::Consumed);
    b.down(700);
    b.seq += 1;
    assert_eq!(b.up(750), Action::Consumed);
    b.down(800);
    assert_eq!(b.report(Sample::up(), 850, 0, false), Action::Consumed);
    b.down(900);
    assert_eq!(b.report(Sample::up(), 950, 80, true), Action::Consumed);
    b.report(Sample::at(80., 91.), 1100, 100, true);
    assert_eq!(b.up(1220), Action::Consumed);
    let fake = Input::simulated(Touch::Down { x: 80., y: 91. }, 1_300_000);
    b.rows
        .input(&mut b.hub, &mut b.out, fake, 1300, |_, _| panic!());
    let lift = Input::simulated(Touch::Gesture(Gesture::Tap { x: 80., y: 91. }), 1_320_000);
    assert_eq!(
        b.rows
            .input(&mut b.hub, &mut b.out, lift, 1320, |_, _| panic!()),
        Action::Consumed
    );
    assert!(b.sent.is_empty());
    b.down(1400);
    assert_eq!(b.up(1450), Action::Sent);
    assert_eq!(b.sent, [(7, fixture()["press"].clone())]);
    assert!(b.out.pending().is_empty());
}

#[test]
fn wake_needs_the_last_cover_gone_and_a_new_resting_frame() {
    let mut b = Board::new();
    let mut panel = Panel {
        control: true,
        ..Panel::default()
    };
    b.down(500);
    assert!(!b.rows.cover(&mut b.hub, &panel, true, false));
    panel.lit = true;
    assert!(!b.rows.cover(&mut b.hub, &panel, true, false));
    panel.control = false;
    assert!(!b.rows.cover(&mut b.hub, &panel, true, false)); // still sinking
    assert_eq!(b.up(570), Action::Consumed);
    assert_eq!(b.down(600), Action::Pass); // owned by overlay
    assert!(!b.rows.cover(&mut b.hub, &panel, false, true));
    assert!(b.rows.cover(&mut b.hub, &panel, false, false));
    b.present(650);
    assert_eq!(b.up(690), Action::Pass);
    b.down(1049);
    assert_eq!(b.up(1100), Action::Consumed);
    b.down(1200);
    assert!(b.rows.interrupt(&mut b.hub));
    assert!(b.hub.press(Button::Top));
    assert!(b.present(1230).contains(&"1–4/8".into()));
    assert_eq!(b.up(1280), Action::Consumed);
    b.down(1630);
    assert_eq!(b.up(1700), Action::Sent);
    assert_eq!(b.sent[0].1["row"], 0);
    assert_eq!(b.sent[0].1["done"], false);
}

#[test]
fn lost_ack_or_send_keeps_the_readable_page_without_any_replay() {
    for case in ["send", "timeout", "lost", "resync"] {
        let mut b = Board::new();
        b.fail = case == "send";
        b.down(500);
        let action = b.up(550);
        let now = match case {
            "send" => {
                assert_eq!(action, Action::Resync);
                550
            }
            "timeout" => {
                assert_eq!(b.rows.next_at(), Some(10550));
                assert!(!b.rows.timeout(&mut b.hub, 10549));
                assert!(b.rows.timeout(&mut b.hub, 10550));
                10550
            }
            "resync" => {
                assert_eq!(
                    b.receive(&json!({"t":"patch","id":"w","rev":1,"set":{}}), 600),
                    Effect::Resync
                );
                600
            }
            _ => 600,
        };
        b.rows.disconnect(&mut b.hub, now);
        let words = b.present(now);
        assert!(words.contains(&"Couldn't confirm save.".into()));
        assert!(words.contains(&"Knife".into()));
        assert!(b.rows.expire(&b.hub, now + 3000));
        assert!(b.present(now + 3000).contains(&"5–8/8".into()));
        assert_eq!(b.down(now + 3500), Action::Consumed);
        b.connect(8);
        b.present(now + 3510);
        assert_eq!(b.up(now + 3550), Action::Consumed);
        assert!(b.out.resend(now + 3550).is_empty());
        assert_eq!(b.sent.len(), 1);
        b.fail = false;
        b.down(now + 4000);
        assert_eq!(b.up(now + 4050), Action::Sent);
        assert_eq!(b.sent[1].0, 8);
        assert_eq!(b.sent[1].1["n"], 43);
    }
}

#[test]
fn concurrent_patch_cancels_the_press_and_only_committed_rows_move() {
    let f = fixture();
    let mut b = Board::new();
    b.down(500);
    b.receive(&f["patch"], 520);
    b.receive(&next_scene(&f), 530);
    b.present(540);
    assert_eq!(b.up(550), Action::Consumed);
    b.down(940);
    assert_eq!(b.up(990), Action::Sent);
    assert_eq!(b.sent[0].1["done"], false);
    b.receive(&f["ack"], 1010);
    assert_eq!(state(&b.hub), RowState::Done);
    assert_eq!(b.rows.next_at(), None);
    for (result, words) in [
        ("stale", "List changed."),
        ("unavailable", "Couldn't confirm save."),
    ] {
        let mut b = Board::new();
        b.down(500);
        b.up(550);
        b.receive(&json!({"t":"ack","n":42,"rowResult":result}), 600);
        assert!(b.present(610).contains(&words.into()));
        assert_eq!(b.rows.next_at(), Some(3600));
        assert_eq!(state(&b.hub), RowState::Current);
    }
}

#[test]
fn reconnect_without_a_scene_cannot_mix_partial_definitions_into_the_old_page() {
    let mut b = Board::new();
    let mut f = fixture();
    f["define"]["elements"][0]["props"]["rows"][7]["text"] = json!("New");
    let intro = HubIntro::parse(f["intro"].to_string().as_bytes()).unwrap();
    for g in [8, 9] {
        b.rows.disconnect(&mut b.hub, 500);
        let receipt = board::hello(signed(Some(&intro)), true).1.unwrap();
        b.rows.begin(&mut b.hub, g, receipt);
        b.receive(&f["welcome"], 510);
        b.receive(&f["define"], 520);
        assert!(b.present(530).contains(&"Knife".into()));
        assert!(b.hub.row_hit(80., 70., 1200).is_none());
    }
    b.receive(&f["scene"], 1300);
    assert!(b.present(1310).contains(&"New".into()));
    assert_eq!(b.hub.row_hit(80., 70., 1700), Some((4, false)));
}

#[test]
fn a_split_takes_new_taps_and_the_shelf_flick_survives_row_routing() {
    let mut b = Board::new();
    // A flick from the shelf band still reaches the scene rules.
    assert_eq!(b.report(Sample::at(15., 70.), 500, 0, true), Action::Pass);
    assert_eq!(b.report(Sample::at(45., 70.), 550, 0, true), Action::Pass);
    b.up(570);
    b.down(600);
    let split = json!({"t":"scene","scene":{"profile":"square-240","layout":"stack","panes":[
        {"widget":"w","length":119,"size":"half","surface":"black"},
        {"widget":"ask","length":119,"size":"half","surface":"white"}]}});
    b.receive(&split, 610);
    let frame = b.hub.frame.clone().unwrap();
    assert!(b.rows.compose(&b.hub, &frame).is_none());
    b.hub.settled_rows(&frame, None);
    assert_eq!(b.up(650), Action::Consumed);
    assert_eq!(b.down(1100), Action::Pass);
    assert_eq!(b.up(1150), Action::Pass);
    assert!(b.sent.is_empty());
}

#[test]
fn queued_row_tap_stays_reserved_when_the_split_arrives_before_input_drains() {
    let mut b = Board::new();
    let split = json!({"t":"scene","scene":{"profile":"square-240","layout":"stack","panes":[
        {"widget":"w","length":119,"size":"half","surface":"black"},
        {"widget":"ask","length":119,"size":"half","surface":"white"}]}});
    b.receive(&split, 610);
    // The interrupt was first, but the main loop processes network messages first.
    assert_eq!(b.down(600), Action::Consumed);
    let frame = b.hub.frame.clone().unwrap();
    b.hub.settled_rows(&frame, None);
    assert_eq!(b.up(650), Action::Consumed);
    assert_eq!(b.down(1100), Action::Pass);
    assert_eq!(b.up(1150), Action::Pass);
    assert!(b.sent.is_empty());
}

#[test]
fn a_hold_keeps_the_selected_page_without_authorising_any_hits() {
    let mut b = Board::new();
    assert!(b.hub.press(Button::Top));
    assert!(b.hub.press(Button::Bottom));
    let before = b.present(200);
    let mut panel = Panel {
        lit: true,
        hold: true,
        ..Panel::default()
    };
    b.rows.cover(&mut b.hub, &panel, false, false);
    assert_eq!(b.present(700), before);
    assert!(b.hub.row_hit(80., 70., 1200).is_none());
    panel.hold = false;
    assert!(b.rows.cover(&mut b.hub, &panel, false, false));
    assert!(b.hub.row_hit(80., 70., 1300).is_none());
    b.present(1300);
    assert_eq!(b.hub.row_hit(80., 70., 1699), Some((4, false)));
    assert_eq!(b.hub.row_hit(80., 70., 1700), Some((4, true)));
}
