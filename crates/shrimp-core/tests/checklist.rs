//! The shared protocol recording, through the same receiver as a ready device.
use serde_json::{json, Value};
use shrimp_core::font::FontMeasure;
use shrimp_core::hub::{Effect, Hub, RowResult};
use shrimp_core::input::Outbox;
use shrimp_core::layout::{layout, Pane, Part};
use shrimp_core::protocol::{Event, Hello, HubIntro};
use shrimp_core::widget::{Kind, RowState};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../packages/protocol/checklist.json")).unwrap()
}

fn signed(intro: Option<&HubIntro>) -> Hello<'static> {
    let mut hello = Hello::for_link("test", "test", intro, true);
    hello.key = Some("key");
    hello.sig = Some("sig");
    hello
}

fn receive(h: &mut Hub, frame: &Value) -> Effect {
    h.receive(&frame.to_string(), None).unwrap()
}

fn connect(h: &mut Hub, f: &Value) {
    let intro = HubIntro::parse(f["intro"].to_string().as_bytes()).unwrap();
    let (text, link) = signed(Some(&intro)).to_json_with_rows();
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap()["rowEdits"],
        true
    );
    h.begin_rows(link.unwrap());
    assert!(matches!(receive(h, &f["welcome"]), Effect::Welcome(..)));
}

fn settle(h: &mut Hub) {
    let render = h.row_render();
    h.settled_rows(&h.frame.clone().unwrap(), render);
}

fn ready(f: &Value) -> Hub {
    let mut h = Hub::default();
    connect(&mut h, f);
    assert_eq!(receive(&mut h, &f["define"]), Effect::None);
    assert_eq!(receive(&mut h, &f["scene"]), Effect::Redraw);
    assert!(!h.row_down("w", 4));
    settle(&mut h);
    h
}

fn press(h: &mut Hub, out: &mut Outbox, index: u8) -> Value {
    assert!(h.row_down("w", index));
    let (n, text) = h.row_up("w", index, out).unwrap();
    assert_eq!(out.next_number(), n.wrapping_add(1));
    assert!(h.row_up("w", index, out).is_none());
    serde_json::from_str(&text).unwrap()
}

fn next_scene(f: &Value) -> Value {
    let mut scene = f["scene"].clone();
    scene["rowOffer"]["drawing"] = f["patch"]["rowDrawing"].clone();
    scene["rowOffer"]["offer"] = json!("d".repeat(32));
    scene
}

fn state(h: &Hub) -> RowState {
    let Kind::List { rows } = &h.widget("w").unwrap().elements[0].kind else {
        panic!()
    };
    rows[4].state
}

#[test]
fn echo_is_per_link_and_only_for_a_ready_signed_touch_receiver() {
    let f = fixture();
    let intro = HubIntro::parse(f["intro"].to_string().as_bytes()).unwrap();
    let old = HubIntro::parse(br#"{"t":"hub","v":3,"name":"Hub","hubId":"test"}"#).unwrap();
    let mut previous = intro.clone();
    previous.v = 2;
    let hello = signed(Some(&intro));
    assert!(!hello.to_json().contains("rowEdits")); // production path
    let mut no_touch = hello.clone();
    no_touch.touch = false;
    let mut fallback = hello.clone();
    fallback.elements = &["Label"];
    let mut older_catalog = hello;
    older_catalog.catalog = 1;
    for hello in [
        signed(None),
        signed(Some(&old)),
        signed(Some(&previous)),
        Hello::for_link("test", "test", Some(&intro), true),
        no_touch,
        fallback,
        older_catalog,
    ] {
        let (text, link) = hello.to_json_with_rows();
        assert!(!text.contains("rowEdits"));
        assert!(link.is_none());
    }
    let mut h = Hub::default();
    for frame in ["welcome", "define", "scene", "patch"] {
        receive(&mut h, &f[frame]);
    }
    settle(&mut h);
    assert_eq!(state(&h), RowState::Done);
    assert!(!h.row_down("w", 4));
    assert_eq!(receive(&mut h, &f["ack"]), Effect::Ack(42));
    assert_eq!(h.take_row_result(), None);
}

#[test]
fn visible_slice_keeps_original_indices_and_only_committed_rows() {
    let f = fixture();
    let mut h = ready(&f);
    let mut out = Outbox::new(42);
    let layout = layout(
        h.widget("w").unwrap(),
        &Pane::new(240., 240.),
        0,
        &FontMeasure,
    );
    let indices: Vec<_> = layout
        .draws
        .iter()
        .filter_map(|draw| match draw.key.part {
            Part::RowText(i) => Some(i),
            _ => None,
        })
        .collect();
    assert_eq!(indices, [4, 5, 6, 7]);
    assert!(!h.row_down("w", 8));
    assert!(!h.row_down("other", 4));
    assert_eq!(press(&mut h, &mut out, indices[0]), f["press"]);
    assert_eq!(state(&h), RowState::Current);
    assert_eq!(receive(&mut h, &f["ack"]), Effect::Ack(42));
    assert_eq!(h.take_row_result(), Some(RowResult::Saved));
    assert_eq!(state(&h), RowState::Current);
    assert!(!h.row_down("w", 4));
    receive(&mut h, &f["patch"]);
    assert_eq!(state(&h), RowState::Done);
    receive(&mut h, &next_scene(&f));
    settle(&mut h);
    let event = press(&mut h, &mut out, 4);
    assert_eq!(event["done"], false);
    assert_eq!(event["n"], 43);
    assert!(out.pending().is_empty());
    assert!(out.resend(0).is_empty());
}

#[test]
fn another_offer_before_the_result_survives_it_and_only_the_matching_ack_counts() {
    let f = fixture();
    let mut h = ready(&f);
    let mut out = Outbox::new(42);
    press(&mut h, &mut out, 4);
    receive(&mut h, &f["patch"]);
    receive(&mut h, &next_scene(&f));
    settle(&mut h);
    receive(&mut h, &json!({"t":"ack","n":43,"rowResult":"saved"}));
    assert_eq!(h.take_row_result(), None);
    assert!(!h.row_down("w", 5));
    receive(&mut h, &f["ack"]);
    assert_eq!(h.take_row_result(), Some(RowResult::Saved));
    let next = press(&mut h, &mut out, 7);
    assert_eq!(next["offer"], "d".repeat(32));
    assert_eq!(next["done"], true);
    receive(&mut h, &f["ack"]);
    assert_eq!(h.take_row_result(), None);
}

#[test]
fn coalesced_identical_rows_rotate_the_drawing_and_cancel_a_held_press() {
    let mut f = fixture();
    f["patch"]["set"]["list"] = f["define"]["elements"][0]["props"].clone();
    let mut h = ready(&f);
    let mut out = Outbox::new(42);
    assert!(h.row_down("w", 4));
    assert_eq!(receive(&mut h, &f["patch"]), Effect::Redraw);
    settle(&mut h);
    assert!(!h.row_down("w", 4));
    receive(&mut h, &next_scene(&f));
    settle(&mut h);
    assert!(h.row_up("w", 4, &mut out).is_none());
    assert_eq!(press(&mut h, &mut out, 4)["offer"], "d".repeat(32));
}

#[test]
fn repeat_is_a_no_op_and_a_conflicting_definition_cannot_relabel_rows() {
    let mut f = fixture();
    let mut h = ready(&f);
    assert!(h.row_down("w", 4));
    assert_eq!(receive(&mut h, &f["define"]), Effect::None);
    assert!(h.row_up("w", 4, &mut Outbox::default()).is_some());

    let mut h = ready(&f);
    assert!(h.row_down("w", 4));
    f["define"]["rowDrawing"] = f["patch"]["rowDrawing"].clone();
    f["define"]["elements"][0]["props"] = f["patch"]["set"]["list"].clone();
    assert_eq!(receive(&mut h, &f["define"]), Effect::Resync);
    assert_eq!(state(&h), RowState::Current);
    receive(&mut h, &next_scene(&f));
    settle(&mut h);
    assert!(!h.row_down("w", 4));
}

#[test]
fn failed_ignored_or_incomplete_updates_fail_closed_without_skipping_rows() {
    let f = fixture();
    for (field, value) in [
        ("/rev", json!(2)),
        ("/id", json!("missing")),
        ("/rowDrawing", json!("A".repeat(32))),
        ("/rowDrawing", json!("abc")),
        ("/rowDrawing", Value::Null),
        ("/set", json!({})),
        ("/set/list", json!({})),
        ("/set/list/rows/3", json!({"state":"done"})),
        ("/set/list/rows/3", json!(["Cup", "done"])),
        ("/set/list", json!([[{"text":"Cup","state":"done"}]])),
        ("/set/list/rows/0/state", json!({"done":null})),
        ("/set/list/rows/0/state", json!("unknown")),
        (
            "/set/list/rows",
            json!(vec![json!({"text":"x","state":"done"}); 9]),
        ),
        ("/set/list/rows", json!([])),
    ] {
        let mut h = ready(&f);
        assert!(h.row_down("w", 4));
        let mut patch = f["patch"].clone();
        *patch.pointer_mut(field).unwrap() = value;
        assert_eq!(receive(&mut h, &patch), Effect::Resync, "{field}");
        assert_eq!(state(&h), RowState::Current);
        assert!(h.row_up("w", 4, &mut Outbox::default()).is_none());
        receive(&mut h, &f["scene"]);
        settle(&mut h);
        assert!(!h.row_down("w", 4));
    }
    let mut h = ready(&f);
    assert!(h.row_down("w", 4));
    assert_eq!(h.receive("{", None), Ok(Effect::Resync));
    assert!(!h.row_down("w", 4));
}

#[test]
fn offer_loss_navigation_peek_overlays_and_gesture_cancellation() {
    let f = fixture();
    let mut scene = f["scene"].clone();
    scene.as_object_mut().unwrap().remove("rowOffer");
    let mut peek = scene.clone();
    peek["scene"]["peek"] =
        json!({"widget":"ask","edge":"bottom","size":"strip","length":30,"surface":"black"});
    let mut other = scene.clone();
    other["scene"]["panes"][0]["widget"] = json!("other");
    let mut rotated = f["scene"].clone();
    rotated["rowOffer"]["offer"] = json!("e".repeat(32));
    for frame in [
        scene,
        peek,
        other,
        rotated.clone(),
        json!({"t":"forget","id":"w"}),
        json!({"t":"talk","state":"thinking"}),
        f["welcome"].clone(),
    ] {
        let mut h = ready(&f);
        assert!(h.row_down("w", 4));
        assert_ne!(receive(&mut h, &frame), Effect::Resync);
        assert!(h.row_up("w", 4, &mut Outbox::default()).is_none());
        assert!(!h.row_down("w", 4));
    }
    let mut h = ready(&f);
    let mut out = Outbox::new(1);
    assert!(h.row_down("w", 4));
    h.cancel_row();
    assert!(h.row_up("w", 4, &mut out).is_none());
    assert!(h.row_down("w", 4));
    assert!(h.row_up("w", 5, &mut out).is_none());
    assert!(h.row_up("w", 4, &mut out).is_none());
    assert!(h.row_down("w", 4));
    h.cover_rows(true);
    h.cover_rows(false);
    assert!(h.row_up("w", 4, &mut out).is_none());
    assert!(!h.row_down("w", 4));
    receive(&mut h, &rotated);
    settle(&mut h);
    assert_eq!(press(&mut h, &mut out, 4)["n"], 1);
}

#[test]
fn failed_saves_bare_ack_and_timeout_need_a_new_offer_and_new_press() {
    let f = fixture();
    for (status, expected) in [
        (Some("stale"), RowResult::Stale),
        (Some("unavailable"), RowResult::Unavailable),
        (Some("other"), RowResult::Unknown),
        (None, RowResult::Unknown),
    ] {
        let mut h = ready(&f);
        let mut out = Outbox::new(42);
        press(&mut h, &mut out, 4);
        let mut ack = json!({"t":"ack","n":42});
        if let Some(result) = status {
            ack["rowResult"] = json!(result);
        }
        receive(&mut h, &ack);
        assert_eq!(h.take_row_result(), Some(expected));
        receive(&mut h, &f["scene"]);
        settle(&mut h);
        assert!(!h.row_down("w", 4));
        let mut rotated = f["scene"].clone();
        rotated["rowOffer"]["offer"] = json!("0".repeat(32));
        receive(&mut h, &rotated);
        settle(&mut h);
        assert_eq!(press(&mut h, &mut out, 4)["n"], 43);
        h.row_timeout(42);
        assert_eq!(h.take_row_result(), None);
        h.row_timeout(43);
        assert_eq!(h.take_row_result(), Some(RowResult::Unknown));
        receive(&mut h, &json!({"t":"ack","n":43,"rowResult":"saved"}));
        assert_eq!(h.take_row_result(), None);
        assert_eq!(state(&h), RowState::Current);
        assert!(out.resend(5).is_empty());
    }
}

#[test]
fn lost_link_keeps_the_picture_and_never_queues_or_replays_a_press() {
    let f = fixture();
    let mut h = ready(&f);
    let mut out = Outbox::new(u32::MAX);
    out.push(
        Event::Button {
            button: "top",
            long: false,
        },
        0,
        true,
    );
    assert_eq!(press(&mut h, &mut out, 4)["n"], 0);
    h.reset();
    assert_eq!(h.take_row_result(), Some(RowResult::Unknown));
    assert_eq!(state(&h), RowState::Current);
    assert!(!h.row_down("w", 4));
    assert!(h.row_up("w", 4, &mut out).is_none());
    let retry = out.resend(1);
    assert_eq!(retry.len(), 1);
    assert!(retry[0].contains("button"));
    assert_eq!(out.next_number(), 1);
    connect(&mut h, &f);
    assert_eq!(state(&h), RowState::Current); // stale picture
    assert!(!h.row_down("w", 4));
    receive(&mut h, &json!({"t":"ack","n":0,"rowResult":"saved"}));
    assert_eq!(h.take_row_result(), None);
    receive(&mut h, &f["define"]);
    assert!(!h.row_down("w", 4));
    receive(&mut h, &f["scene"]);
    settle(&mut h);
    assert!(h.row_down("w", 4));
    h.reset();
    receive(&mut h, &f["welcome"]);
    receive(&mut h, &f["define"]);
    receive(&mut h, &f["scene"]);
    settle(&mut h);
    assert!(h.row_up("w", 4, &mut out).is_none());
    assert!(!h.row_down("w", 4));
}

#[test]
fn drawing_must_match_one_complete_list_in_the_sole_focused_pane() {
    let f = fixture();
    for (field, value) in [
        ("/rowOffer/drawing", json!("b".repeat(32))),
        ("/rowOffer/offer", json!("F".repeat(32))),
        ("/rowOffer", json!(["a".repeat(32), "b".repeat(32)])),
        ("/scene/layout", json!("stack")),
        ("/scene/panes/0/widget", json!("other")),
        ("/scene/panes/0/size", json!("half")),
    ] {
        let mut h = ready(&f);
        let mut bad = f["scene"].clone();
        *bad.pointer_mut(field).unwrap() = value;
        assert!(h.row_down("w", 4));
        assert_eq!(receive(&mut h, &bad), Effect::Resync);
        assert!(h.row_up("w", 4, &mut Outbox::default()).is_none());
    }
    for (field, value) in [
        ("/elements/0/key", json!("items")),
        ("/elements/1", f["define"]["elements"][0].clone()),
        ("/elements/0/props/rows/1", json!({"text":"Cup"})),
    ] {
        let mut h = Hub::default();
        connect(&mut h, &f);
        let mut bad = f["define"].clone();
        *bad.pointer_mut(field).unwrap() = value;
        assert_eq!(receive(&mut h, &bad), Effect::Resync);
        assert!(h.widget("w").is_none());
    }
}

#[test]
fn replacing_a_drawing_is_atomic_and_ordinary_lists_remain_read_only() {
    let mut f = fixture();
    let mut h = ready(&f);
    f["patch"]["rowDrawing"] = f["define"]["rowDrawing"].clone();
    assert_eq!(receive(&mut h, &f["patch"]), Effect::Resync);
    assert_eq!(state(&h), RowState::Current);

    let mut h = ready(&f);
    f["define"]["rev"] = json!(2);
    f["define"].as_object_mut().unwrap().remove("rowDrawing");
    f["scene"].as_object_mut().unwrap().remove("rowOffer");
    f["patch"]["rev"] = json!(2);
    f["patch"].as_object_mut().unwrap().remove("rowDrawing");
    assert!(h.row_down("w", 4));
    for frame in ["define", "scene", "patch"] {
        assert_eq!(receive(&mut h, &f[frame]), Effect::Redraw);
    }
    settle(&mut h);
    assert_eq!(state(&h), RowState::Done);
    assert!(h.row_up("w", 4, &mut Outbox::default()).is_none());
    assert!(!h.row_down("w", 4));
}

#[test]
fn a_talk_overlay_blocks_input_until_idle_and_a_new_offer() {
    let f = fixture();
    let mut h = ready(&f);
    let mut rotated = f["scene"].clone();
    rotated["rowOffer"]["offer"] = json!("d".repeat(32));
    assert!(h.row_down("w", 4));
    receive(
        &mut h,
        &json!({"t":"talk","state":"error","text":"Unavailable"}),
    );
    receive(&mut h, &rotated);
    settle(&mut h);
    assert!(!h.row_down("w", 4));
    receive(&mut h, &json!({"t":"talk","state":"idle"}));
    assert!(!h.row_down("w", 4));
    receive(&mut h, &rotated);
    settle(&mut h);
    assert!(h.row_down("w", 4));
}

#[test]
fn only_the_focused_drawing_changes_input_and_a_stale_frame_disarms_it() {
    let f = fixture();
    let mut h = ready(&f);
    let mut other = f["define"].clone();
    other["id"] = json!("other");
    other["rowDrawing"] = json!("b".repeat(32));
    assert!(h.row_down("w", 4));
    assert_eq!(receive(&mut h, &other), Effect::None);
    let mut patch = f["patch"].clone();
    patch["id"] = json!("other");
    assert_eq!(receive(&mut h, &patch), Effect::None);
    assert!(h.row_up("w", 4, &mut Outbox::default()).is_some());

    let mut h = ready(&f);
    let mut stale = h.frame.clone().unwrap();
    stale.panes[0].widget = "other".into();
    assert!(h.row_down("w", 4));
    h.settled(&stale);
    assert!(!h.row_down("w", 4));
    settle(&mut h);
    assert!(h.row_up("w", 4, &mut Outbox::default()).is_none());
    assert!(h.row_down("w", 4));
}

#[test]
fn old_pixels_cannot_arm_a_new_drawing_with_identical_geometry() {
    let f = fixture();
    let mut h = ready(&f);
    let frame = h.frame.clone().unwrap();
    let render = h.row_render();
    receive(&mut h, &f["patch"]);
    receive(&mut h, &next_scene(&f));
    assert_eq!(h.frame.as_ref(), Some(&frame));
    h.settled(&frame);
    assert!(!h.row_down("w", 4));
    h.settled_rows(&frame, render);
    assert!(!h.row_down("w", 4));
    settle(&mut h);
    assert!(h.row_down("w", 4));
}

#[test]
fn wake_needs_a_redraw_and_new_press_but_no_hub_traffic() {
    let f = fixture();
    let mut h = ready(&f);
    let render = h.row_render();
    let mut out = Outbox::default();
    assert!(h.row_down("w", 4));
    h.cover_rows(true);
    settle(&mut h);
    assert!(!h.row_down("w", 4));
    h.cover_rows(false);
    h.settled_rows(&h.frame.clone().unwrap(), render);
    assert!(!h.row_down("w", 4));
    settle(&mut h);
    assert!(h.row_up("w", 4, &mut out).is_none());
    assert!(h.row_down("w", 4));
}

#[test]
fn replacement_cannot_reuse_a_drawing_token() {
    let mut f = fixture();
    let mut h = ready(&f);
    f["define"]["rev"] = json!(2);
    f["define"]["elements"][0]["props"] = f["patch"]["set"]["list"].clone();
    assert_eq!(receive(&mut h, &f["define"]), Effect::Resync);
    assert_eq!(state(&h), RowState::Current);
    assert!(!h.row_down("w", 4));
}

#[path = "checklist/touch.rs"]
mod touch;

#[path = "checklist/firmware.rs"]
mod firmware;
