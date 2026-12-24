//! The phone's requests (ADR 0019) against the same NVS map as USB setup's tests.

use super::*;
use crate::hub::{Effect, Hub};
use crate::link::store::tests::{desk_board, Map};
use crate::protocol::HubMessage;
use alloc::string::ToString;
use serde_json::{json, Value};

const HUB: &str = "ws://192.0.2.10:7979/device";
const ID: &str = "0123456789abcdef";

const TAILNET: TailnetState = TailnetState {
    supported: true,
    enabled: true,
    state: "connected",
    route: "tailnet",
};

fn request(action: Value) -> Option<NetworkRequest> {
    let text = json!({"t": "networks", "id": ID, "action": action}).to_string();
    match HubMessage::parse(&text).unwrap() {
        HubMessage::Networks(r) => Some(r),
        HubMessage::Unknown => None,
        m => panic!("{m:?}"),
    }
}

fn action(a: Value) -> Result<NetworkAction, &'static str> {
    request(a).unwrap().action
}

fn save_action(ssid: &str, password: &str) -> Result<NetworkAction, &'static str> {
    action(json!({"kind": "save", "ssid": ssid, "password": password}))
}

/// A board joined to the first of these networks.
fn joined(names: &[&str]) -> (Map, Setup) {
    let mut m = desk_board();
    let nets: Vec<Wifi> = names
        .iter()
        .map(|n| Wifi {
            ssid: n.to_string(),
            pass: "password".into(),
        })
        .collect();
    save_all(
        &mut m,
        &Net::new(names[0], "password", HUB).unwrap(),
        Some(&nets),
    )
    .unwrap();
    let mut s = start(&mut m);
    assert!(s.wifi_up(Some(names[0].as_bytes())).is_empty());
    (m, s)
}

fn start(m: &mut Map) -> Setup {
    let loaded = load(m);
    let list = load_list_for(m, &loaded).unwrap();
    Setup::new(&boot(loaded, None), false).with_saved(list)
}

fn stage(m: &mut Map, s: &mut Setup, ssid: &str, pass: &str) -> Result<(), &'static str> {
    s.stage(ssid, pass, |l| save_list(m, l).is_ok())
}

fn unstage(m: &mut Map, s: &mut Setup, ssid: &str) -> Result<(), &'static str> {
    s.unstage(ssid, |l| save_list(m, l).is_ok())
}

fn names(s: &Setup) -> Vec<&str> {
    s.saved.iter().map(|w| w.ssid.as_str()).collect()
}

fn never(_: &[Wifi]) -> bool {
    panic!("nothing to write")
}

#[test]
fn every_action_reads() {
    use NetworkAction as A;
    assert_eq!(action(json!({"kind": "list"})), Ok(A::List));
    assert_eq!(action(json!({"kind": "disable"})), Ok(A::Disable));
    assert_eq!(action(json!({"kind": "logout"})), Ok(A::Logout));
    assert_eq!(
        action(json!({"kind": "forget", "ssid": "Café ☕"})),
        Ok(A::Forget {
            ssid: "Café ☕".into()
        })
    );
    assert_eq!(
        action(json!({"kind": "enable", "endpoint": "100.64.0.1:7979"})),
        Ok(A::Enable {
            endpoint: "100.64.0.1:7979".into()
        })
    );
    // The hub's own order of fields does not matter, and a quote or a backslash survives.
    let text = r#"{"action":{"password":"a\"b\\cdefg","ssid":"x\"","kind":"save"},"id":"0123456789abcdef","t":"networks"}"#;
    let Ok(HubMessage::Networks(r)) = HubMessage::parse(text) else {
        panic!()
    };
    assert_eq!(
        r.action,
        Ok(A::Save {
            ssid: "x\"".into(),
            password: "a\"b\\cdefg".into()
        })
    );
}

#[test]
fn a_request_without_a_usable_id_is_ignored() {
    for id in [
        json!(""),
        json!("0123456789abcde"),
        json!("0123456789abcdef0"),
        json!("0123456789ABCDEF"),
        json!("0123456789abcdeg"),
        json!(12),
        json!(null),
    ] {
        let text = json!({"t": "networks", "id": id, "action": {"kind": "list"}}).to_string();
        assert_eq!(HubMessage::parse(&text), Ok(HubMessage::Unknown), "{text}");
    }
    let text = json!({"t": "networks", "action": {"kind": "list"}}).to_string();
    assert_eq!(HubMessage::parse(&text), Ok(HubMessage::Unknown));
}

#[test]
fn sizes_and_shapes_are_checked_at_their_limits() {
    for (ssid, pass, ok) in [
        ("x", "", true),
        ("x", "12345678", true),
        ("x", "1234567", false),
        ("x", &"p".repeat(63), true),
        // 64 hex digits are a raw key: USB only.
        ("x", &"a".repeat(64), false),
        ("x", "pass\0word", false),
        ("x", "pässword1", false),
        ("x", " ~ ~ ~ ~", true),
        ("x", "tab\tpassword", false),
        ("x", "delete\x7fword", false),
        (" x ", "password", true),
        ("", "password", false),
        (&"n".repeat(32), "password", true),
        (&"n".repeat(33), "password", false),
        // Bytes, not characters.
        (&"é".repeat(16), "password", true),
        (&"é".repeat(17), "password", false),
        ("a\0b", "password", false),
    ] {
        let got = save_action(ssid, pass);
        assert_eq!(got.is_ok(), ok, "{ssid:?} {pass:?}");
        if !ok {
            assert_eq!(got, Err("invalid"));
            // The core's own check, whoever calls it.
            let (_, mut s) = joined(&["Home"]);
            assert_eq!(s.stage(ssid, pass, never), Err("invalid"));
        }
    }
    for bad in [
        json!(null),
        json!("list"),
        json!({}),
        json!({"kind": 1}),
        // No password is not an open network: that is said with an empty one.
        json!({"kind": "save", "ssid": "x"}),
        json!({"kind": "save", "ssid": "x", "password": null}),
        json!({"kind": "forget"}),
        json!({"kind": "forget", "ssid": "n".repeat(33)}),
        json!({"kind": "enable"}),
        // Fields that do not belong there.
        json!({"kind": "list", "ssid": "x"}),
        json!({"kind": "save", "ssid": "x", "password": "password", "hidden": true}),
        json!({"kind": "forget", "ssid": "x", "password": "password"}),
        json!({"kind": "enable", "endpoint": "100.64.0.1:7979", "ssid": "x"}),
        json!({"kind": "logout", "force": true}),
    ] {
        assert_eq!(action(bad.clone()), Err("invalid"), "{bad}");
    }
    // A newer hub's action is answered too.
    assert_eq!(
        action(json!({"kind": "rename", "to": "x"})),
        Err("unsupported")
    );
    let more = json!({"t": "networks", "id": ID, "action": {"kind": "logout"}, "more": 1});
    let Ok(HubMessage::Networks(r)) = HubMessage::parse(&more.to_string()) else {
        panic!()
    };
    assert_eq!(r.action, Err("invalid"));
    // A field twice.
    let twice = r#"{"kind":"forget","ssid":"a","ssid":"b"}"#;
    let text = format!(r#"{{"t":"networks","id":"{ID}","action":{twice}}}"#);
    let Ok(HubMessage::Networks(r)) = HubMessage::parse(&text) else {
        panic!()
    };
    assert_eq!(r.action, Err("invalid"));
}

#[test]
fn only_a_tailnet_address_is_an_endpoint() {
    for ok in [
        "100.64.0.0:1",
        "100.100.1.2:7979",
        "100.115.91.1:7979",
        "100.115.94.1:7979",
        "100.127.255.255:65535",
    ] {
        assert!(tailnet_endpoint(ok).is_some(), "{ok}");
    }
    for bad in [
        "",
        "100.64.0.1",
        "100.64.0.1:0",
        "100.64.0.1:65536",
        "100.63.255.255:7979",
        "100.128.0.0:7979",
        "100.100.0.1:7979",
        "100.100.100.100:7979",
        "100.115.92.9:7979",
        "100.115.93.9:7979",
        "100.064.0.1:7979",
        "100.64.0.1:07979",
        "192.0.2.10:7979",
        "127.0.0.1:7979",
        "[fd7a::1]:7979",
        "hub.example.com:7979",
        "ws://100.64.0.1:7979",
        "100.64.0.1:7979/device",
        " 100.64.0.1:7979",
        "100.64.0.1:7979\n",
    ] {
        assert_eq!(tailnet_endpoint(bad), None, "{bad:?}");
        let a = json!({"kind": "enable", "endpoint": bad});
        assert_eq!(action(a), Err("invalid"), "{bad:?}");
    }
}

#[test]
fn the_console_turns_the_tailnet_on_and_off() {
    use NetworkAction as A;
    assert_eq!(tailnet_command("tailnet"), Some(Ok(A::List)));
    assert_eq!(tailnet_command("tailnet disable"), Some(Ok(A::Disable)));
    assert_eq!(tailnet_command("tailnet logout"), Some(Ok(A::Logout)));
    assert_eq!(
        tailnet_command("tailnet 100.64.0.1:7979"),
        Some(Ok(A::Enable {
            endpoint: "100.64.0.1:7979".into()
        }))
    );
    for bad in [
        "tailnet on",
        "tailnet 192.0.2.10:7979",
        "tailnet 100.64.0.1",
        "tailnet disable now",
        "tailnet 100.64.0.1:7979 logout",
    ] {
        assert_eq!(tailnet_command(bad), Some(Err("invalid")), "{bad}");
    }
    for other in ["", "status", "tailnets", "wifi-drop 5"] {
        assert_eq!(tailnet_command(other), None, "{other}");
    }
}

#[test]
fn nothing_printed_or_refused_carries_a_value() {
    let secret = "hunter2hunter2";
    let r = request(json!({"kind": "save", "ssid": "Private", "password": secret})).unwrap();
    let mut h = Hub::default();
    let text = json!({"t": "networks", "id": ID, "action":
        {"kind": "save", "ssid": "Private", "password": secret}})
    .to_string();
    let effect = h.receive(&text, None).unwrap();
    assert_eq!(effect, Effect::Networks(r.clone()));
    let mut said = format!("{r:?} {effect:?} {:?}", HubMessage::parse(&text));
    // Damaged frames: whatever is said about them does not quote them.
    for cut in 0..text.len() {
        said += &format!("{:?}", HubMessage::parse(&text[..cut]));
    }
    let wrong = json!({"t": "networks", "id": ID, "action":
        {"kind": "save", "ssid": ["Private"], "password": {"a": secret}}});
    said += &format!("{:?}", HubMessage::parse(&wrong.to_string()));
    for v in ["Private", "hunter2"] {
        assert!(!said.contains(v));
    }
}

#[test]
fn staging_keeps_the_network_in_use_and_survives_a_reboot() {
    let (mut m, mut s) = joined(&["Home"]);
    let record = m.blobs[KEY].clone();
    assert_eq!(stage(&mut m, &mut s, "Hotspot", "password"), Ok(()));
    assert_eq!(stage(&mut m, &mut s, "Café", ""), Ok(()));
    // A new password for a saved one: no second entry.
    assert_eq!(stage(&mut m, &mut s, "Hotspot", "new password"), Ok(()));
    assert_eq!(s.joining().unwrap().ssid, "Home");
    assert!(!s.trying());
    assert_eq!(s.deadline(), None);
    assert_eq!(m.blobs[KEY], record, "the record is not touched");
    let mut s = start(&mut m);
    assert_eq!(names(&s), ["Home", "Hotspot", "Café"]);
    assert_eq!(s.saved[1].pass, "new password");
    // Away from home, the staged one gets its turn.
    s.disconnected(201);
    assert!(matches!(&s.disconnected(201)[..], [Action::Join(n)]
        if n.ssid == "Hotspot" && n.pass == "new password" && n.hub == HUB));
}

#[test]
fn the_network_in_use_does_not_change_from_the_phone() {
    let (_, mut s) = joined(&["Home", "Office"]);
    assert_eq!(s.stage("Home", "other password", never), Err("active"));
    assert_eq!(s.unstage("Home", never), Err("active"));
    // The record still says Home while Office has its turn: both are in use.
    s.wifi_down();
    s.disconnected(201);
    s.disconnected(201);
    assert_eq!(s.joining().unwrap().ssid, "Office");
    for ssid in ["Home", "Office"] {
        assert_eq!(s.stage(ssid, "password", never), Err("active"));
        assert_eq!(s.unstage(ssid, never), Err("active"));
    }
}

#[test]
fn a_full_list_drops_nothing() {
    let all = ["1", "2", "3", "4", "5", "6", "7", "8"];
    assert_eq!(all.len(), NETS_MAX);
    let (mut m, mut s) = joined(&all);
    assert_eq!(s.stage("New", "password", never), Err("full"));
    assert_eq!(names(&s), all);
    assert_eq!(stage(&mut m, &mut s, "8", "other password"), Ok(()));
    assert_eq!(unstage(&mut m, &mut s, "2"), Ok(()));
    assert_eq!(stage(&mut m, &mut s, "New", "password"), Ok(()));
    assert_eq!(
        names(&start(&mut m)),
        ["1", "3", "4", "5", "6", "7", "8", "New"]
    );
}

/// Firmware from before the list, after a rollback, joined a ninth network.
#[test]
fn a_list_over_the_limit_is_reported_within_it_with_the_current_one() {
    let all = ["1", "2", "3", "4", "5", "6", "7", "8"];
    let (mut m, _) = joined(&all);
    save(&mut m, &Net::new("9", "password", HUB).unwrap()).unwrap();
    let mut s = start(&mut m);
    s.wifi_up(Some(b"9"));
    let told = |s: &Setup| -> Vec<(String, bool)> {
        let v: Value =
            serde_json::from_str(&s.networks_reply(ID, Ok(()), TailnetState::UNSUPPORTED)).unwrap();
        let wifi = v["state"]["wifi"].as_array().unwrap();
        wifi.iter()
            .map(|w| {
                (
                    w["ssid"].as_str().unwrap().into(),
                    w["current"].as_bool().unwrap(),
                )
            })
            .collect()
    };
    let seen = told(&s);
    assert_eq!(seen.len(), NETS_MAX);
    assert_eq!(seen.last(), Some(&("9".into(), true)));
    assert_eq!(seen.iter().filter(|w| w.1).count(), 1);
    assert!(!seen.iter().any(|w| w.0 == "8"));
    // Nothing was dropped: with one forgotten, the one left out shows.
    assert_eq!(s.stage("New", "password", never), Err("full"));
    assert_eq!(unstage(&mut m, &mut s, "1"), Ok(()));
    assert!(told(&s).iter().any(|w| w.0 == "8"));
    assert_eq!(told(&s).len(), NETS_MAX);
    assert_eq!(s.stage("New", "password", never), Err("full"));
}

#[test]
fn forgetting_one_keeps_the_one_in_use_in_place() {
    let (mut m, mut s) = joined(&["A", "B", "C"]);
    // Joined C since: it comes after the one that goes.
    for a in s.wifi_up(Some(b"C")) {
        if let Action::Save(n, l) = a {
            save_all(&mut m, &n, l.as_deref()).unwrap();
        }
    }
    assert_eq!(unstage(&mut m, &mut s, "A"), Ok(()));
    assert_eq!(s.joining().unwrap().ssid, "C");
    assert_eq!(s.kept().unwrap().ssid, "C");
    assert_eq!(s.unstage("A", never), Err("missing"));
    assert_eq!(names(&start(&mut m)), ["B", "C"]);
    for v in m.blobs.values() {
        assert!(!v.windows(2).any(|p| p == [1, b'A']));
    }
}

#[test]
fn a_write_that_fails_changes_nothing() {
    let (mut m, mut s) = joined(&["Home", "Office"]);
    let before = m.blobs.clone();
    m.fail_after = Some(m.writes);
    assert_eq!(stage(&mut m, &mut s, "New", "password"), Err("storage"));
    assert_eq!(
        stage(&mut m, &mut s, "Office", "new password"),
        Err("storage")
    );
    assert_eq!(unstage(&mut m, &mut s, "Office"), Err("storage"));
    assert_eq!(m.blobs, before);
    assert_eq!(names(&s), ["Home", "Office"]);
    assert_eq!(s.saved[1].pass, "password");
    // Storage answers again: so does the edit.
    m.fail_after = None;
    assert_eq!(unstage(&mut m, &mut s, "Office"), Ok(()));
}

#[test]
fn a_trial_a_foreign_list_and_no_setup_refuse_edits() {
    let (_, mut s) = joined(&["Home", "Office"]);
    let trial = Command::Wifi {
        ssid: "New".into(),
        pass: "password".into(),
        hub: None,
    };
    s.command(trial, 0);
    assert_eq!(s.stage("Other", "password", never), Err("busy"));
    assert_eq!(s.unstage("Office", never), Err("busy"));
    // A later firmware's list.
    let (mut m, _) = joined(&["Home"]);
    m.blobs.insert(LIST_KEY.into(), alloc::vec![2, 9, 9]);
    let mut s = start(&mut m);
    assert_eq!(s.stage("Other", "password", never), Err("storage"));
    assert_eq!(s.unstage("Other", never), Err("storage"));
    let mut s = start(&mut desk_board());
    assert_eq!(s.stage("Other", "password", never), Err("storage"));
}

#[test]
fn the_reply_names_networks_and_the_route_never_a_password() {
    let (mut m, mut s) = joined(&["Home \"5G\""]);
    stage(&mut m, &mut s, "Café ☕", "").unwrap();
    let text = s.networks_reply(ID, Ok(()), TAILNET);
    assert!(!text.contains("password"));
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap(),
        json!({"t": "networks-result", "id": ID, "state": {
            "wifi": [
                {"ssid": "Home \"5G\"", "current": true, "secured": true},
                {"ssid": "Café ☕", "current": false, "secured": false},
            ],
            "tailnet": {"supported": true, "enabled": true, "state": "connected",
                "route": "tailnet"},
        }})
    );
    assert_eq!(
        s.networks_reply(ID, Err("full"), TailnetState::UNSUPPORTED),
        format!(r#"{{"t":"networks-result","id":"{ID}","error":"full"}}"#)
    );
}
