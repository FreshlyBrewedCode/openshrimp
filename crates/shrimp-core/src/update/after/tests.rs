use super::*;
use crate::update::REASONS;
use alloc::vec::Vec;

const TRIED: &str = "0.3.0";
const STILL: &str = "0.2.0";

fn went_back(reason: Reason) -> Moments {
    let mut m = Moments::default();
    assert!(m.went_back(reason, TRIED, STILL));
    m
}

#[test]
fn the_reasons_are_the_rounds_table() {
    // Section 4 of round 10, row by row.
    let rows: [(Ended, &[Reason], Word, &str); 8] = [
        (
            Ended::RolledBack,
            &[Reason::Timeout],
            Word::WentBack,
            "0.3.0 lost the hub",
        ),
        (
            Ended::RolledBack,
            &[Reason::Reset],
            Word::WentBack,
            "0.3.0 did not start",
        ),
        (
            Ended::Refused,
            &[Reason::Signature, Reason::Approval],
            Word::Stopped,
            "No signature I trust",
        ),
        (
            Ended::Refused,
            &[Reason::Board, Reason::Chip, Reason::Layout],
            Word::Stopped,
            "Not for this shrimp",
        ),
        (
            Ended::Refused,
            &[Reason::Floor],
            Word::Stopped,
            "Too old to install",
        ),
        (
            Ended::Failed,
            &[
                Reason::Header,
                Reason::Manifest,
                Reason::Hash,
                Reason::Image,
            ],
            Word::Stopped,
            "Damaged on the way",
        ),
        (
            Ended::Failed,
            &[Reason::Size, Reason::Write],
            Word::Stopped,
            "Could not write it",
        ),
        (
            Ended::Failed,
            &[Reason::Gap, Reason::Idle],
            Word::Stopped,
            "The hub went away",
        ),
    ];
    for (ended, reasons, word, text) in rows {
        for r in reasons {
            let (w, l, _) = line(ended, *r, TRIED).unwrap();
            assert_eq!((w, l.as_str()), (word, text), "{ended:?} {r:?}");
        }
    }
    // What the hub sorts out by itself never reaches the screen.
    for r in [
        Reason::Busy,
        Reason::Pending,
        Reason::Same,
        Reason::Battery,
        Reason::Cancelled,
        Reason::Slot,
        Reason::Replaces,
        Reason::Downgrade,
        Reason::Sideways,
        Reason::Memory,
    ] {
        for e in [Ended::Refused, Ended::Failed] {
            assert_eq!(line(e, r, TRIED), None, "{e:?} {r:?}");
        }
    }
    // A rollback for any other reason (the mark that failed) did not start.
    assert_eq!(
        line(Ended::RolledBack, Reason::Write, TRIED).unwrap().1,
        "0.3.0 did not start"
    );
    // The short form drops the version.
    assert_eq!(
        line(Ended::RolledBack, Reason::Timeout, TRIED).unwrap().2,
        "It lost the hub"
    );
}

#[test]
fn went_back_shows_until_a_press_begun_after_it_was_seen_then_never_again() {
    let mut m = went_back(Reason::Timeout);
    assert_eq!(m.card(0).unwrap().line, "0.3.0 lost the hub");
    assert_eq!(m.card(0).unwrap().still, "0.2.0");
    assert!(!m.may_open(0, false), "not while the moment is wrong");
    assert!(m.may_open(0, true));
    m.open();
    assert!(!m.may_open(0, true), "already up");
    // Not seen yet: no press dismisses it.
    assert!(!m.press(10_000));
    m.seen(1_000);
    m.seen(5_000); // only the first counts
    assert!(!m.press(1_499), "begun within the guard");
    assert!(m.card(2_000).is_some());
    assert!(m.press(1_500));
    assert_eq!(m.card(2_000), None);
    assert!(!m.may_open(3_000, true), "shown once");
}

#[test]
fn a_dark_panel_and_a_waking_press_do_not_dismiss_it() {
    let mut m = went_back(Reason::Reset);
    m.open();
    m.seen(1_000);
    // The panel goes dark: it stays, unseen; the press that wakes the panel began before the
    // card was seen again.
    m.unseen();
    assert!(!m.press(30_000));
    m.seen(30_200);
    assert!(!m.press(30_000), "the waking press");
    assert!(m.press(30_700));
}

#[test]
fn something_higher_up_hides_it_and_it_comes_back() {
    let mut m = went_back(Reason::Timeout);
    m.open();
    m.seen(0);
    // An approval, a talk, the trust question or "Your hub is older": closed unanswered.
    m.close();
    assert!(!m.shown());
    assert!(!m.press(10_000), "not on screen");
    assert!(m.may_open(20_000, true));
    m.open();
    m.seen(20_000);
    assert!(!m.press(20_100), "its guard counts again");
    assert!(m.press(20_500));
}

#[test]
fn stopped_is_said_only_for_what_the_person_must_know() {
    let mut m = Moments::default();
    assert!(!m.stopped(4, Ended::Failed, Reason::Memory, TRIED, STILL, 0));
    assert!(!m.stopped(4, Ended::Refused, Reason::Cancelled, TRIED, STILL, 0));
    assert_eq!(m.card(0), None);
    assert!(m.stopped(4, Ended::Failed, Reason::Hash, TRIED, STILL, 0));
    let t = m.card(0).unwrap();
    assert_eq!(
        (t.word, t.line.as_str(), t.still.as_str()),
        (Word::Stopped, "Damaged on the way", "0.2.0")
    );
}

#[test]
fn after_a_gap_the_card_waits_for_the_hubs_retry() {
    let mut m = Moments::default();
    assert!(m.stopped(4, Ended::Failed, Reason::Gap, TRIED, STILL, 1_000));
    assert_eq!(m.card(5_999), None);
    assert!(!m.may_open(5_999, true));
    // The hub offers the same update again: the story goes on.
    m.offered(4);
    assert_eq!(m.card(6_000), None);
    // Its last try fails too and no offer comes: the card shows.
    assert!(m.stopped(4, Ended::Failed, Reason::Gap, TRIED, STILL, 10_000));
    m.offered(5); // another update's offer leaves it
    assert!(m.card(15_000).is_some());
    // A transfer that starts drops a card from before.
    m.started();
    assert_eq!(m.card(15_000), None);
    // Other reasons show at once.
    assert!(m.stopped(6, Ended::Failed, Reason::Idle, TRIED, STILL, 20_000));
    assert!(m.card(20_000).is_some());
}

#[test]
fn went_back_survives_an_offer_and_a_transfer() {
    // A rollback's card is about the boot, not an offer: the hub's next offer leaves it.
    let mut m = went_back(Reason::Timeout);
    m.offered(9);
    m.started();
    assert!(m.card(0).is_some());
}

#[test]
fn the_strip_shows_for_six_seconds_from_when_it_is_seen() {
    let mut m = Moments::default();
    assert_eq!(m.strip(0), None);
    m.proven(Some(false), "0.3.0");
    // Not seen yet (a dark panel, or the overlay over the scene): it waits, however long.
    assert_eq!(m.strip(600_000), Some((Some(false), "0.3.0")));
    assert!(!m.tick(600_000));
    m.strip_seen(600_000);
    m.strip_seen(601_000); // once
    assert_eq!(m.strip(605_999), Some((Some(false), "0.3.0")));
    assert!(!m.tick(605_999));
    assert_eq!(m.strip(606_000), None);
    assert!(m.tick(606_000));
    assert!(!m.tick(606_000));
    // Going back to an older image says so.
    m.proven(Some(true), "0.2.0");
    assert_eq!(m.strip(0), Some((Some(true), "0.2.0")));
    // The way not known (a cable image before, no kept manifest): only the version.
    m.proven(None, "0.3.0");
    assert_eq!(m.strip(0), Some((None, "0.3.0")));
}

#[test]
fn the_way_is_known_only_from_two_different_orders() {
    assert_eq!(way(Some(3), Some(2)), Some(false));
    assert_eq!(way(Some(2), Some(3)), Some(true));
    // No kept manifest of the image it replaced (a cable image), or none of its own.
    assert_eq!(way(Some(3), None), None);
    assert_eq!(way(None, Some(3)), None);
    // The same order (a sideways build): neither up nor back.
    assert_eq!(way(Some(3), Some(3)), None);
    assert_eq!(strip_text(None, "0.3.0"), "Now on 0.3.0");
    assert_eq!(strip_text(Some(true), "0.2.0"), "Back on 0.2.0");
    assert_eq!(strip_text(Some(false), "0.3.0"), "Updated to 0.3.0");
}

#[test]
fn an_unshown_went_back_is_never_replaced_by_a_later_stopped() {
    let mut m = went_back(Reason::Timeout);
    // The hub offers again and that transfer stops on a hash before the card was seen.
    m.offered(9);
    m.started();
    assert!(!m.stopped(9, Ended::Failed, Reason::Hash, TRIED, STILL, 0));
    assert_eq!(m.card(0).unwrap().word, Word::WentBack);
    assert!(m.holds_went_back());
    // Once it is dismissed, a "Stopped" is said again.
    m.open();
    m.seen(0);
    assert!(m.press(GUARD_MS));
    assert!(!m.holds_went_back());
    assert!(m.stopped(10, Ended::Failed, Reason::Hash, TRIED, STILL, 0));
    assert!(!m.holds_went_back());
}

/// A store in memory (the firmware's is NVS, the update keys' namespace).
#[cfg(feature = "link")]
#[derive(Default)]
struct Map(alloc::collections::BTreeMap<String, Vec<u8>>);

#[cfg(feature = "link")]
impl crate::link::store::Store for Map {
    type Error = ();
    fn get(&self, key: &str, buf: &mut [u8]) -> Result<Option<usize>, ()> {
        match self.0.get(key) {
            None => Ok(None),
            Some(v) if v.len() > buf.len() => Err(()),
            Some(v) => {
                buf[..v.len()].copy_from_slice(v);
                Ok(Some(v.len()))
            }
        }
    }
    fn set(&mut self, key: &str, value: &[u8]) -> Result<(), ()> {
        self.0.insert(String::from(key), value.to_vec());
        Ok(())
    }
    fn remove(&mut self, key: &str) -> Result<(), ()> {
        self.0.remove(key);
        Ok(())
    }
}

#[cfg(feature = "link")]
#[test]
fn an_unsaid_went_back_outlives_a_restart_until_the_press() {
    let mut nvs = Map::default();
    assert_eq!(load_unsaid(&nvs), None);
    // The boot that found the rollback keeps it.
    let m = went_back(Reason::Timeout);
    let t = m.card(0).unwrap().clone();
    keep_unsaid(&mut nvs, &t).unwrap();
    assert_eq!(nvs.0.keys().collect::<Vec<_>>(), [NVS_UNSAID]);
    // A restart before the press: the hub has had the report, the card comes back from NVS.
    let mut again = Moments::default();
    again.restore(load_unsaid(&nvs).unwrap());
    assert_eq!(again.card(0), Some(&t));
    assert!(again.holds_went_back());
    // The press dismisses it: nothing is left to say, and nothing else in the store is touched.
    nvs.0.insert(String::from("pin_key"), alloc::vec![7; 32]);
    again.open();
    again.seen(0);
    assert!(again.press(GUARD_MS));
    said(&mut nvs).unwrap();
    assert_eq!(load_unsaid(&nvs), None);
    assert_eq!(nvs.0.keys().collect::<Vec<_>>(), ["pin_key"]);
}

#[test]
fn an_unsaid_card_round_trips_and_garbage_is_none() {
    for (r, _) in REASONS {
        if let Some(t) = told(
            Ended::RolledBack,
            *r,
            "0.4.0-pre.123456",
            "0.3.0-pre.654321",
        ) {
            assert_eq!(Told::decode(t.encode().as_bytes()), Some(t.clone()));
            assert!(t.encode().len() <= UNSAID_MAX, "{}", t.encode());
        }
    }
    for junk in [
        &b""[..],
        b"W",
        b"X\na\nb\nc",
        b"W\n\nb\nc",
        b"W\na\nb\nc\nd",
        &[0xff, 0xfe],
    ] {
        assert_eq!(Told::decode(junk), None);
    }
}

#[test]
fn the_splash_names_the_firmware_only_after_an_update() {
    let report = Report::Proven {
        id: Some(1),
        order: 2,
        image: [2; 32],
    };
    assert_eq!(
        splash_version(Some(&report), "0.3.0").as_deref(),
        Some("0.3.0")
    );
    assert_eq!(splash_version(None, "0.3.0"), None);
    // A cable image is named by its hash; a long build part goes.
    assert_eq!(name(None, &[0x5c; 32]), "5c5c5c5");
    assert_eq!(name(Some("0.3.0+5c25cc2"), &[0; 32]), "0.3.0");
}

/// The cases the lab replays (`packages/lab/src/device/after.test.ts`): the table and the card's
/// and the strip's rules, step by step. After a deliberate change:
/// `SHRIMP_AFTER_WRITE=1 cargo test -p shrimp-core after_vectors`.
#[test]
fn the_after_vectors_are_the_cores() {
    use serde_json::{json, Value};
    extern crate std;

    let ended = |s: &str| match s {
        "rolled-back" => Ended::RolledBack,
        "refused" => Ended::Refused,
        _ => Ended::Failed,
    };
    let n = |v: &Value| v.as_i64().unwrap();
    let reason = |v: &Value| Reason::from_name(v.as_str().unwrap()).unwrap();
    let run = |m: &mut Moments, step: &[Value]| -> Value {
        match step[0].as_str().unwrap() {
            "wentBack" => json!(m.went_back(reason(&step[1]), TRIED, STILL)),
            "stopped" => json!(m.stopped(
                n(&step[1]) as u32,
                ended(step[2].as_str().unwrap()),
                reason(&step[3]),
                TRIED,
                STILL,
                n(&step[4])
            )),
            "offered" => {
                m.offered(n(&step[1]) as u32);
                Value::Null
            }
            "started" => {
                m.started();
                Value::Null
            }
            "card" => json!(m.card(n(&step[1])).map(|t| t.line.clone())),
            "shown" => json!(m.shown()),
            "mayOpen" => json!(m.may_open(n(&step[1]), step[2].as_bool().unwrap())),
            "open" => {
                m.open();
                Value::Null
            }
            "close" => {
                m.close();
                Value::Null
            }
            "seen" => {
                m.seen(n(&step[1]));
                Value::Null
            }
            "unseen" => {
                m.unseen();
                Value::Null
            }
            "accepts" => json!(m.accepts(n(&step[1]))),
            "press" => json!(m.press(n(&step[1]))),
            "proven" => {
                m.proven(step[1].as_bool(), step[2].as_str().unwrap());
                Value::Null
            }
            "strip" => json!(m.strip(n(&step[1])).map(|(b, v)| strip_text(b, v))),
            "stripSeen" => {
                m.strip_seen(n(&step[1]));
                Value::Null
            }
            "tick" => json!(m.tick(n(&step[1]))),
            op => panic!("no such step: {op}"),
        }
    };

    let scripts: Vec<(&str, Value)> = alloc::vec![
        (
            "went back: until a press begun a guard after it was seen, then never again",
            json!([
                ["wentBack", "timeout"],
                ["card", 0],
                ["mayOpen", 0, false],
                ["mayOpen", 0, true],
                ["open"],
                ["press", 10_000],
                ["seen", 1_000],
                ["seen", 5_000],
                ["accepts", 1_499],
                ["press", 1_499],
                ["press", 1_500],
                ["card", 2_000],
                ["mayOpen", 3_000, true]
            ]),
        ),
        (
            "a dark panel, a waking press, and something higher up",
            json!([
                ["wentBack", "reset"],
                ["open"],
                ["seen", 1_000],
                ["unseen"],
                ["press", 30_000],
                ["seen", 30_200],
                ["press", 30_000],
                ["close"],
                ["shown"],
                ["press", 40_000],
                ["mayOpen", 40_000, true],
                ["open"],
                ["seen", 40_000],
                ["press", 40_499],
                ["press", 40_500],
                ["shown"]
            ]),
        ),
        (
            "stopped: what the hub sorts out is not said; a gap waits for the retry",
            json!([
                ["stopped", 4, "failed", "memory", 0],
                ["stopped", 4, "refused", "cancelled", 0],
                ["card", 0],
                ["stopped", 4, "failed", "gap", 1_000],
                ["card", 5_999],
                ["mayOpen", 5_999, true],
                ["offered", 4],
                ["card", 6_000],
                ["stopped", 4, "failed", "gap", 10_000],
                ["offered", 5],
                ["card", 15_000],
                ["started"],
                ["card", 15_000],
                ["stopped", 6, "failed", "idle", 20_000],
                ["card", 20_000],
                ["stopped", 7, "refused", "signature", 21_000],
                ["card", 21_000]
            ]),
        ),
        (
            "went back is about the boot: an offer and a transfer leave it",
            json!([
                ["wentBack", "timeout"],
                ["offered", 9],
                ["started"],
                ["card", 0]
            ]),
        ),
        (
            "the strip: six seconds from when it is seen; back on an older one",
            json!([
                ["strip", 0],
                ["proven", false, "0.3.0"],
                ["strip", 600_000],
                ["tick", 600_000],
                ["stripSeen", 600_000],
                ["stripSeen", 601_000],
                ["strip", 605_999],
                ["tick", 605_999],
                ["strip", 606_000],
                ["tick", 606_000],
                ["tick", 606_000],
                ["proven", true, "0.2.0"],
                ["strip", 0],
                ["proven", null, "0.3.0"],
                ["strip", 0]
            ]),
        ),
        (
            "an unshown went back is not replaced by a later stopped",
            json!([
                ["wentBack", "timeout"],
                ["offered", 9],
                ["started"],
                ["stopped", 9, "failed", "hash", 0],
                ["card", 0],
                ["open"],
                ["seen", 0],
                ["press", 500],
                ["stopped", 10, "failed", "hash", 0],
                ["card", 0]
            ]),
        ),
    ];
    let cases: Vec<Value> = scripts
        .iter()
        .map(|(name, steps)| {
            let mut m = Moments::default();
            let steps: Vec<Value> = steps
                .as_array()
                .unwrap()
                .iter()
                .map(|s| {
                    let is = run(&mut m, s.as_array().unwrap());
                    json!({"do": s, "is": is})
                })
                .collect();
            json!({"name": name, "steps": steps})
        })
        .collect();
    let mut table = Vec::new();
    for e in [Ended::RolledBack, Ended::Refused, Ended::Failed] {
        for (r, rn) in REASONS {
            let l = line(e, *r, TRIED);
            table.push(json!({
                "ended": e.name(),
                "reason": rn,
                "word": l.as_ref().map(|l| l.0.text()),
                "line": l.as_ref().map(|l| l.1.clone()),
                "short": l.as_ref().map(|l| l.2.clone()),
            }));
        }
    }
    let now = json!({
        "_": "After the restart (crates/shrimp-core/src/update/after.rs): the round's table (tried 0.3.0) and the card's and the strip's rules, step by step (tried 0.3.0, still 0.2.0). Checked by the core and the lab (packages/lab/src/device/after.test.ts).",
        "stripMs": STRIP_MS,
        "guardMs": GUARD_MS,
        "retryMs": RETRY_MS,
        "tried": TRIED,
        "still": STILL,
        "table": table,
        "cases": cases,
    });
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/update/after-vectors.json");
    if std::env::var("SHRIMP_AFTER_WRITE").is_ok() {
        std::fs::write(&path, serde_json::to_string_pretty(&now).unwrap() + "\n").unwrap();
    }
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap())
        .expect("after-vectors.json: SHRIMP_AFTER_WRITE=1 writes it");
    assert_eq!(recorded, now);
}

#[test]
fn the_strip_is_the_devices_own_widget_with_a_check_in_words_that_fit() {
    use crate::font::FontMeasure;
    use crate::widget::Badge;
    let m = &FontMeasure;
    assert_eq!(strip_words(Some(false), "0.3.0", m), "Updated to 0.3.0");
    assert_eq!(strip_words(Some(true), "0.2.0", m), "Back on 0.2.0");
    assert_eq!(strip_words(None, "0.3.0", m), "Now on 0.3.0");
    // Longer: shorter words, then the version alone (the check says the rest).
    assert_eq!(
        strip_words(Some(false), "0.4.0-pre.13", m),
        "Now on 0.4.0-pre.13"
    );
    assert_eq!(
        strip_words(Some(false), "0.4.0-pre.123456", m),
        "0.4.0-pre.123456"
    );
    assert_eq!(
        strip_words(Some(true), "0.4.0-pre.123456", m),
        "0.4.0-pre.123456"
    );
    assert_eq!(strip_words(None, "0.4.0-pre.123456", m), "0.4.0-pre.123456");
    for v in ["0.3.0", "0.4.0-pre.13", "0.4.0-pre.123456", "5c25cc2"] {
        for back in [Some(false), Some(true), None] {
            let w = strip_words(back, v, m);
            assert!(crate::splash::width(m, &w, 15.0, 600) <= STRIP_ROOM, "{w}");
        }
    }
    let w = strip_widget("Updated to 0.3.0");
    assert_eq!((w.id.as_str(), w.mark), (STRIP, Some(Badge::Check)));
    assert_eq!(w.elements.len(), 1);
}
