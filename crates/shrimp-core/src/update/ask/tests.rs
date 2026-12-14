use super::*;
use crate::update::{Signer, BOARD_C6, CHIP_C6, LAYOUT, PROJECT};
use alloc::vec::Vec;

fn manifest(version: &str, seed: u8) -> Vec<u8> {
    Manifest {
        name: PROJECT,
        version,
        order: 31,
        min_order: 0,
        floor: 0,
        protocol: 3,
        chip: CHIP_C6,
        board: BOARD_C6,
        layout: LAYOUT,
        size: 4096,
        sha256: [seed; 32],
        key_id: [0; 8],
        signature: [0; 64],
    }
    .encode()
    .unwrap()
    .to_vec()
}

fn offer(id: u32, seed: u8) -> Offer {
    Offer {
        id,
        manifest: manifest("0.3.0", seed),
        origin: Origin::Auto,
    }
}

fn asked(o: &Offer) -> Result<(Accepted, Decision), Reason> {
    let m = Manifest::parse(&o.manifest).unwrap();
    Ok((
        Accepted {
            manifest: o.manifest.clone(),
            order: m.order,
            floor: 0,
            size: m.size,
            sha256: m.sha256,
            signer: Signer::Release,
        },
        Decision::Ask,
    ))
}

/// A question that was offered at 0, opened at 60 s, seen at `seen`.
fn on_screen(seen: Ms) -> (Question, Offer) {
    let mut q = Question::default();
    let o = offer(7, 1);
    assert_eq!(q.offered(&o, &asked(&o), 0, None), Offered::Asking);
    assert!(q.may_open(QUIET_MS, true, 0));
    assert!(q.open());
    q.seen(seen);
    (q, o)
}

#[test]
fn only_an_offer_the_policy_asks_about_is_the_questions() {
    let mut q = Question::default();
    let o = offer(7, 1);
    let mut installs = asked(&o);
    if let Ok((_, d)) = installs.as_mut() {
        *d = Decision::Install;
    }
    assert_eq!(q.offered(&o, &installs, 0, None), Offered::NotMine);
    assert_eq!(
        q.offered(&o, &Err(Reason::Pending), 0, None),
        Offered::NotMine
    );
    assert_eq!(q.stage(), None);
    assert_eq!(q.offered(&o, &asked(&o), 0, None), Offered::Asking);
    assert_eq!(q.version(), Some("0.3.0"));
    assert_eq!(q.stage(), Some(Stage::Waiting));
    // The same offer again (after a dropped link) goes on; another one replaces it.
    assert_eq!(q.offered(&o, &asked(&o), 10, None), Offered::Again);
    let o2 = offer(8, 2);
    assert_eq!(q.offered(&o2, &asked(&o2), 20, None), Offered::Asking);
    assert_eq!(q.id(), Some(8));
    // An offer the owner made (`owner`: installs) takes its place: the question goes.
    let mut owner = asked(&o);
    if let Ok((_, d)) = owner.as_mut() {
        *d = Decision::Install;
    }
    assert_eq!(q.offered(&o, &owner, 30, None), Offered::NotMine);
    assert_eq!(q.id(), None);
}

#[test]
fn it_waits_for_calm_and_a_quiet_minute() {
    let mut q = Question::default();
    let o = offer(7, 1);
    q.offered(&o, &asked(&o), 0, None);
    // Not calm (an ask open, the overlay, …): never.
    assert!(!q.may_open(10 * QUIET_MS, false, 0));
    // Calm, but something was pressed less than a minute ago.
    assert!(!q.may_open(QUIET_MS + 4_999, true, 5_000));
    assert!(q.may_open(QUIET_MS + 5_000, true, 5_000));
    // Its first showing wakes the screen; once back after stepping back it does not.
    assert!(q.open());
    assert!(!q.open(), "already open");
    q.close(70_000);
    assert_eq!(q.stage(), Some(Stage::Waiting));
    // Stepping back counts as activity: the quiet minute starts again from there.
    assert!(!q.may_open(70_000 + QUIET_MS - 1, true, 0));
    assert!(q.may_open(70_000 + QUIET_MS, true, 0));
    assert!(!q.open(), "only the first showing wakes the screen");
    assert!(q.shown());
}

#[test]
fn nothing_begun_before_it_was_seen_answers_it() {
    let (mut q, _) = on_screen(100_000);
    // Not seen yet: nothing counts.
    let mut unseen = Question::default();
    let o = offer(7, 1);
    unseen.offered(&o, &asked(&o), 0, None);
    unseen.open();
    assert_eq!(
        unseen.answer(Choice::Update, 200_000, false, 200_800, None),
        None
    );
    // Begun before it was seen, or within the guard: nothing, neither Later nor Update.
    for began in [99_000, 100_000, 100_000 + GUARD_MS - 1] {
        assert_eq!(q.answer(Choice::Update, began, false, 101_000, None), None);
        assert_eq!(q.answer(Choice::Later, began, true, 101_000, None), None);
    }
    assert!(q.shown());
    assert!(q.accepts(100_000 + GUARD_MS));
    assert_eq!(
        q.answer(Choice::Update, 100_000 + GUARD_MS, false, 101_300, None),
        Some(Answered::Update)
    );
}

#[test]
fn a_tap_answers_update_too() {
    // Round 10: a hold or a tap.
    const { assert!(YES_BY_TAP) };
    let (mut q, _) = on_screen(1_000);
    assert_eq!(
        q.answer(Choice::Update, 2_000, true, 2_100, None),
        Some(Answered::Update)
    );
    assert_eq!(Choice::at(40.0, 20.0), Some(Choice::Later));
    assert_eq!(Choice::at(200.0, 45.0), Some(Choice::Update));
    assert_eq!(Choice::at(200.0, 46.0), None, "below the top band");
    assert_eq!(Choice::of_option(0), Choice::Later);
    assert_eq!(Choice::of_option(1), Choice::Update);
}

#[test]
fn update_wears_its_check_then_starts_with_the_owners_yes() {
    let (mut q, o) = on_screen(1_000);
    q.answer(Choice::Update, 2_000, false, 2_800, None);
    assert_eq!(q.chosen(2_800), Some(Choice::Update));
    assert!(q.on_screen(3_799));
    // During the check nothing starts.
    assert!(q.due().is_none());
    assert!(!q.tick(3_799));
    assert!(q.tick(3_800));
    assert_eq!(q.chosen(3_800), None);
    let due = q.due().expect("due after the check");
    assert_eq!(due.id, o.id);
    assert_eq!(due.manifest, o.manifest);
    assert_eq!(due.origin, Origin::Approved, "the owner's Yes on the panel");
    q.started();
    assert_eq!(q.stage(), None);
}

#[test]
fn below_the_power_rule_it_says_plug_me_in_and_waits() {
    let (mut q, _) = on_screen(1_000);
    q.answer(Choice::Update, 2_000, false, 2_800, None);
    q.tick(3_800);
    assert!(!q.plug(3_800));
    q.waits_for_power(3_900);
    assert!(q.plug(3_900));
    assert!(q.on_screen(3_900 + PLUG_MS - 1));
    assert!(!q.plug(3_900 + PLUG_MS));
    // Once after the Yes: waiting again does not show it again...
    q.waits_for_power(20_000);
    assert!(!q.plug(20_000));
    // ...but every wake does.
    q.woke(60_000);
    assert!(q.plug(60_000));
    // On the cable it starts: still due.
    assert!(q.due().is_some());
}

#[test]
fn later_says_approval_and_holds_until_the_next_day() {
    let (mut q, o) = on_screen(1_000);
    let day = local_day(1_765_700_000_000, 60);
    let a = q.answer(Choice::Later, 2_000, true, 2_100, Some(day));
    assert_eq!(
        a,
        Some(Answered::Later(Out::Refused {
            id: 7,
            reason: Reason::Approval
        }))
    );
    assert_eq!(q.chosen(2_100), Some(Choice::Later));
    assert!(q.tick(3_100));
    assert_eq!(q.stage(), None, "Later's card goes after its check");
    // Offered again the same day (another id): answered at once, no question.
    let again = Offer { id: 9, ..o.clone() };
    assert_eq!(
        q.offered(&again, &asked(&again), 50_000, Some(day)),
        Offered::Answer(Out::Refused {
            id: 9,
            reason: Reason::Approval
        })
    );
    assert_eq!(q.stage(), None);
    // A newer image may ask at once.
    let newer = offer(10, 2);
    assert_eq!(
        q.offered(&newer, &asked(&newer), 50_000, Some(day)),
        Offered::Asking
    );
    // The next day the same image asks again.
    let mut q2 = q.clone();
    assert_eq!(
        q2.offered(&again, &asked(&again), 60_000, Some(day + 1)),
        Offered::Asking
    );
    // Without the clock: 24 h.
    let (mut q3, o3) = on_screen(1_000);
    q3.answer(Choice::Later, 2_000, false, 2_000, None);
    q3.tick(3_000);
    let o4 = Offer { id: 11, ..o3 };
    assert!(matches!(
        q3.offered(&o4, &asked(&o4), 2_000 + LATER_MS - 1, None),
        Offered::Answer(_)
    ));
    assert_eq!(
        q3.offered(&o4, &asked(&o4), 2_000 + LATER_MS, None),
        Offered::Asking
    );
}

#[test]
fn a_dropped_link_hides_it_until_the_hub_offers_again() {
    let (mut q, o) = on_screen(1_000);
    q.link_lost(5_000);
    assert_eq!(q.stage(), Some(Stage::Waiting), "closed unanswered");
    assert!(!q.may_open(10 * QUIET_MS, true, 0), "its hub is not there");
    assert_eq!(q.offered(&o, &asked(&o), 6_000, None), Offered::Again);
    assert!(q.may_open(6_000 + QUIET_MS, true, 0));
    // An Update given stays given across a dropped link, and starts only once offered again.
    let (mut q, o) = on_screen(1_000);
    q.answer(Choice::Update, 2_000, false, 2_000, None);
    q.tick(3_000);
    q.link_lost(4_000);
    assert!(q.due().is_none());
    assert_eq!(q.offered(&o, &asked(&o), 5_000, None), Offered::Again);
    assert!(q.due().is_some());
}

#[test]
fn update_cancel_drops_it() {
    let (mut q, _) = on_screen(1_000);
    assert!(!q.cancel(8));
    assert!(q.cancel(7));
    assert_eq!(q.stage(), None);
    assert!(!q.on_screen(2_000));
}

#[test]
fn the_versions_the_cards_name() {
    let m = |v: &'static str, seed: u8| Manifest {
        name: PROJECT,
        version: v,
        order: 1,
        min_order: 0,
        floor: 0,
        protocol: 3,
        chip: CHIP_C6,
        board: BOARD_C6,
        layout: LAYOUT,
        size: 4096,
        sha256: [seed; 32],
        key_id: [0; 8],
        signature: [0; 64],
    };
    let running = [0x5c; 32];
    assert_eq!(
        versions(Some("0.2.0"), &running, &m("0.3.0", 0x9a)),
        ("0.2.0".into(), "0.3.0".into())
    );
    // A cable image has no release: its short hash.
    assert_eq!(
        versions(None, &running, &m("0.3.0", 0x9a)),
        ("5c5c5c5".into(), "0.3.0".into())
    );
    // The same release both sides (a development build): the hashes.
    assert_eq!(
        versions(Some("0.3.0"), &running, &m("0.3.0", 0x9a)),
        ("5c5c5c5".into(), "9a9a9a9".into())
    );
    assert_eq!(version_of(&m("0.3.0-pre.4", 1)), "0.3.0-pre.4");
    assert_eq!(version_of(&m("", 0xab)), "abababa");
    assert_eq!(local_day(0, 0), 0);
    assert_eq!(local_day(DAY_MS - 1, 0), 0);
    assert_eq!(
        local_day(DAY_MS - 60_000, 1),
        1,
        "east of UTC the day starts earlier"
    );
}

#[test]
fn a_dark_panel_makes_it_unseen_and_its_first_showing_alone_is_fresh() {
    let (mut q, o) = on_screen(1_000);
    assert!(
        !q.fresh(),
        "shown once: later showings wait for a lit screen"
    );
    q.unseen();
    // The press that wakes the panel began before it was seen again: nothing.
    assert_eq!(q.answer(Choice::Update, 5_000, false, 5_900, None), None);
    q.seen(5_200);
    assert_eq!(q.answer(Choice::Update, 5_000, false, 5_900, None), None);
    assert_eq!(
        q.answer(Choice::Update, 5_200 + GUARD_MS, false, 6_500, None),
        Some(Answered::Update)
    );
    let mut fresh = Question::default();
    fresh.offered(&o, &asked(&o), 0, None);
    assert!(fresh.fresh());
}

/// The scene calm and untouched: what the question wants around it.
fn calm() -> Around {
    Around {
        scene: true,
        ..Around::default()
    }
}

#[test]
fn the_open_shelf_is_not_calm_and_closes_it() {
    // The shelf (ADR 0017) is the hub's scene, but someone is choosing on it: no "Update?" over
    // it, and one on screen when another device opens the shared shelf closes unanswered.
    let open = Around {
        shelf: true,
        ..calm()
    };
    assert!(calm().calm() && calm().quiet());
    assert!(!open.calm() && !open.quiet());
    let mut q = Question::default();
    let o = offer(7, 1);
    q.offered(&o, &asked(&o), 0, None);
    assert!(!q.may_open(10 * QUIET_MS, open.quiet(), 0));
    let (mut q, _) = on_screen(QUIET_MS);
    assert!(q.on_screen(QUIET_MS));
    if !open.calm() {
        q.close(QUIET_MS + 1_000);
    }
    assert_eq!(q.stage(), Some(Stage::Waiting), "closed, never a No");
    // The shelf closed again (chosen, or its own calm minute): the quiet minute counts from its
    // last press, not from when it closed.
    assert!(!q.may_open(QUIET_MS + 1_000 + QUIET_MS - 1, calm().quiet(), 0));
    assert!(q.may_open(QUIET_MS + 1_000 + QUIET_MS, calm().quiet(), 0));
}

#[test]
fn a_hold_of_left_or_an_edge_swipe_under_way_is_not_quiet() {
    // A hold of left towards the shelf (its mark, the ladder, the shelf at 0.8 s) or a finger on
    // the glass (the edge swipe): calm, so a question on screen stays, but none opens.
    let held = Around {
        held: true,
        ..calm()
    };
    let touched = Around {
        touched: true,
        ..calm()
    };
    for a in [held, touched] {
        assert!(a.calm(), "{a:?}: one on screen stays");
        assert!(!a.quiet(), "{a:?}: none opens");
    }
    let mut q = Question::default();
    let o = offer(7, 1);
    q.offered(&o, &asked(&o), 0, None);
    assert!(!q.may_open(2 * QUIET_MS, held.quiet(), 0));
    // Its release, the shelf's steps and the edge swipe are inputs: the minute starts again
    // from the last of them.
    let last = 2 * QUIET_MS + 1_600;
    assert!(!q.may_open(last + QUIET_MS - 1, calm().quiet(), last));
    assert!(q.may_open(last + QUIET_MS, calm().quiet(), last));
}

#[test]
fn while_updating_a_hold_of_left_only_says_buttons_pause() {
    use crate::buttons::Button;
    use crate::press::{Act, Presses, SHELF_MS, SIDE_MS, TILES_MS};
    // On the scene: the ladder opens the shelf at 1.6 s, the hold at 0.8 s where nothing is
    // looked at.
    for (hold, at) in [(Hold::Ladder, SHELF_MS), (Hold::Shelf, SIDE_MS)] {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Top, 0, left_hold(false, hold), false);
        assert_eq!(p.poll(at), Some(Act::Shelf));
    }
    // While an update runs: no mark, no put-away, no shelf; the release is a short press (the
    // firmware's "Buttons pause for now", as for every other input).
    for hold in [Hold::Release, Hold::Ladder, Hold::Shelf] {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Top, 0, left_hold(true, hold), false);
        for t in (0..=2 * SHELF_MS).step_by(5) {
            assert_eq!(p.poll(t), None, "{hold:?} at {t}");
            assert!(p.view(t).is_none_or(|v| v.mark.is_none() && !v.shelf));
        }
        assert_eq!(
            p.up(Button::Top, 2 * SHELF_MS),
            Some(Act::Short(Button::Top))
        );
    }
    // A hold that is not left's keeps what the caller gave it (an answer's `Hold::Now`).
    assert_eq!(left_hold(false, Hold::Now), Hold::Now);
}

/// Update given, past its check: approved and due.
fn approved() -> (Question, Offer) {
    let (mut q, o) = on_screen(1_000);
    q.answer(Choice::Update, 2_000, false, 2_000, None);
    q.tick(3_000);
    assert_eq!(q.stage(), Some(Stage::Approved));
    (q, o)
}

#[test]
fn the_yes_below_the_power_rule_reaches_the_hub_as_a_pull_of_no_chunks() {
    let (mut q, _) = approved();
    assert_eq!(
        q.waits_for_power(3_100),
        Out::Pull {
            id: 7,
            offset: 0,
            credit: 0
        },
        "said once: the person said Update, the shrimp waits for the cable"
    );
    assert_eq!(
        Out::Pull {
            id: 7,
            offset: 0,
            credit: 0
        }
        .to_json()
        .unwrap(),
        r#"{"t":"update-state","id":7,"state":"pull","offset":0,"credit":0}"#
    );
    // Not sent (the link did not allow it): said again at the next chance, until it went out.
    assert_eq!(
        q.waits_for_power(3_200),
        Out::Pull {
            id: 7,
            offset: 0,
            credit: 0
        }
    );
    assert!(
        q.plug(3_200) && !q.plug(3_100 + PLUG_MS),
        "the card counts from the first"
    );
    q.power_told();
    assert_eq!(q.waits_for_power(4_000), Out::None, "once it went out");
    q.woke(60_000);
    assert_eq!(
        q.waits_for_power(60_000),
        Out::None,
        "a wake says nothing more"
    );
    // A hub that has no such update answers it with `update-cancel`: the question goes.
    assert!(q.cancel(7));
    assert_eq!(q.stage(), None);
}

#[test]
fn only_a_welcome_from_the_own_hub_starts_the_wait_for_its_offer() {
    let (mut q, _) = approved();
    q.link_lost(4_000);
    // A guest hub, or a hub on the clear link: not the own hub back.
    q.welcomed(10_000, true, false);
    q.welcomed(10_000, false, true);
    assert!(
        !q.tick(10_000 + 10 * AGAIN_MS),
        "the question waits for its own hub"
    );
    assert_eq!(q.stage(), Some(Stage::Approved));
    // The own hub, over NK: it offers it again within AGAIN_MS, or it goes.
    q.welcomed(500_000, true, true);
    assert!(!q.tick(500_000 + AGAIN_MS - 1));
    assert!(q.tick(500_000 + AGAIN_MS));
    assert_eq!(q.stage(), None);
}

#[test]
fn a_hub_that_does_not_offer_it_again_has_forgotten_it() {
    // The hub restarted, or gave the update up while the shrimp was away.
    let (mut q, o) = approved();
    q.link_lost(4_000);
    assert!(!q.tick(5_000), "the link is down: it waits");
    q.link_back(10_000);
    assert!(!q.tick(10_000 + AGAIN_MS - 1));
    assert!(q.tick(10_000 + AGAIN_MS), "not offered again: it goes");
    assert_eq!(q.stage(), None);
    assert!(q.due().is_none());
    assert!(!q.on_screen(10_000 + AGAIN_MS));
    // Offered again in time: it goes on, and the clock is off.
    let (mut q, _) = approved();
    q.link_lost(4_000);
    q.link_back(10_000);
    assert_eq!(q.offered(&o, &asked(&o), 12_000, None), Offered::Again);
    assert!(!q.tick(10_000 + 10 * AGAIN_MS));
    assert!(q.due().is_some());
    // The offer came before the `welcome`: nothing to wait for.
    let (mut q, _) = approved();
    q.link_lost(4_000);
    q.offered(&o, &asked(&o), 9_000, None);
    q.link_back(10_000);
    assert!(!q.tick(10_000 + AGAIN_MS));
    assert!(q.due().is_some());
}

#[test]
fn after_the_yes_the_same_offer_again_goes_on_as_approved() {
    // The transfer failed `memory` or `gap` and the hub offers it again (the same id).
    let (mut q, o) = approved();
    q.started();
    assert_eq!(q.stage(), None);
    assert_eq!(
        q.offered(&o, &asked(&o), 10_000, None),
        Offered::Approved,
        "never asks again"
    );
    // Held approved: it starts as an Update given does (`Moment`), never at once under an open
    // screen, mid-listen or below the power rule ("Plug me in" then, and the hub hears it).
    assert_eq!(q.stage(), Some(Stage::Approved));
    assert!(!q.on_screen(10_000) && !q.shown(), "no question on screen");
    let due = q.due().expect("due");
    assert_eq!((due.id, due.origin), (7, Origin::Approved));
    assert!(matches!(
        q.waits_for_power(10_000),
        Out::Pull { credit: 0, .. }
    ));
    assert!(q.plug(10_000));
    q.started();
    // The same id with another image is another update: it asks.
    let other_image = offer(7, 2);
    assert_eq!(
        q.offered(&other_image, &asked(&other_image), 10_500, None),
        Offered::Asking,
        "the Yes is the image's, not the id's"
    );
    let (mut q, o) = approved();
    q.started();
    // Another id is another update: it asks.
    let other = Offer { id: 8, ..o.clone() };
    assert_eq!(
        q.offered(&other, &asked(&other), 11_000, None),
        Offered::Asking
    );
    assert_eq!(
        q.offered(&o, &asked(&o), 12_000, None),
        Offered::Asking,
        "the Yes went with the other question"
    );
    // A cancel takes the Yes with it.
    let (mut q, o) = approved();
    q.started();
    assert!(!q.cancel(7), "no question held");
    assert_eq!(q.offered(&o, &asked(&o), 10_000, None), Offered::Asking);
    // A question that started without a Yes (none) keeps none.
    let (mut q, o) = on_screen(1_000);
    q.started();
    assert_eq!(q.offered(&o, &asked(&o), 10_000, None), Offered::Asking);
}

#[test]
fn a_press_or_a_tap_on_plug_me_in_dismisses_it_and_the_yes_stays() {
    let (mut q, _) = approved();
    q.waits_for_power(3_100);
    assert!(q.plug(3_200));
    assert!(q.dismiss_plug(3_200));
    assert!(!q.plug(3_200) && !q.on_screen(3_200));
    assert!(!q.dismiss_plug(3_300), "nothing more to dismiss");
    assert!(q.due().is_some(), "the Yes stays given");
    q.woke(60_000);
    assert!(q.plug(60_000), "it shows again at the next wake");
}

#[test]
fn an_update_given_waits_for_an_open_screen_to_close() {
    let ready = Moment {
        power: true,
        live: true,
        idle: true,
        open: false,
    };
    assert_eq!(ready.start(), Start::Now);
    // The tiles (a preview, the power-off) open: it never starts underneath them.
    let tiles = Moment {
        open: true,
        ..ready
    };
    assert_eq!(tiles.start(), Start::Later);
    for m in [
        Moment {
            live: false,
            ..ready
        },
        Moment {
            idle: false,
            ..ready
        },
    ] {
        assert_eq!(m.start(), Start::Later, "{m:?}");
    }
    // Below the power rule "Plug me in" says so, the tiles open or not.
    assert_eq!(
        Moment {
            power: false,
            ..tiles
        }
        .start(),
        Start::Power
    );
}

/// The question's cases as the lab replays them (`ask-vectors.json`, checked by
/// `packages/lab/src/device/update.test.ts`): each step's call, what it returned, and the stage
/// after it. The lab has no power rule, no dark panel and no local day, so the cases leave those
/// out. After a deliberate change: `SHRIMP_ASK_WRITE=1 cargo test -p shrimp-core ask_vectors`.
#[test]
fn the_ask_vectors_are_the_cores() {
    use crate::sign_in::to_base64url;
    use serde_json::{json, Value};
    extern crate std;

    fn stage(q: &Question) -> &'static str {
        match q.stage() {
            None => "none",
            Some(Stage::Waiting) => "waiting",
            Some(Stage::Shown { seen: None }) => "shown",
            Some(Stage::Shown { seen: Some(_) }) => "seen",
            Some(Stage::Chosen {
                choice: Choice::Later,
                ..
            }) => "chosen-later",
            Some(Stage::Chosen {
                choice: Choice::Update,
                ..
            }) => "chosen-update",
            Some(Stage::Approved) => "approved",
        }
    }
    fn n(v: &Value) -> i64 {
        v.as_i64().unwrap()
    }
    fn choice(v: &Value) -> Choice {
        if v == "later" {
            Choice::Later
        } else {
            Choice::Update
        }
    }
    // One step: the call, run on `q`, gives its result.
    fn run(q: &mut Question, step: &[Value]) -> Value {
        let op = step[0].as_str().unwrap();
        match op {
            "offer" => {
                let mut o = offer(n(&step[1]) as u32, n(&step[2]) as u8);
                let mut assessed = asked(&o);
                if step[3] == "owner" {
                    o.origin = Origin::Owner;
                    if let Ok((_, d)) = assessed.as_mut() {
                        *d = Decision::Install;
                    }
                }
                json!(match q.offered(&o, &assessed, n(&step[4]), None) {
                    Offered::NotMine => "not-mine",
                    Offered::Asking => "asking",
                    Offered::Again => "again",
                    Offered::Answer(_) => "answer",
                    Offered::Approved => "approved",
                })
            }
            "mayOpen" => json!(q.may_open(n(&step[1]), step[2].as_bool().unwrap(), n(&step[3]))),
            "open" => json!(q.open()),
            "seen" => {
                q.seen(n(&step[1]));
                Value::Null
            }
            "unseen" => {
                q.unseen();
                Value::Null
            }
            "accepts" => json!(q.accepts(n(&step[1]))),
            "close" => {
                q.close(n(&step[1]));
                Value::Null
            }
            "answer" => {
                match q.answer(
                    choice(&step[1]),
                    n(&step[2]),
                    step[3] == "tap",
                    n(&step[4]),
                    None,
                ) {
                    None => Value::Null,
                    Some(Answered::Later(out)) => {
                        // Later goes out at once: `refused` `approval`.
                        assert_eq!(
                            out,
                            Out::Refused {
                                id: q.id().unwrap(),
                                reason: Reason::Approval
                            }
                        );
                        json!("later")
                    }
                    Some(Answered::Update) => json!("update"),
                }
            }
            "tick" => json!(q.tick(n(&step[1]))),
            "onScreen" => json!(q.on_screen(n(&step[1]))),
            "chosen" => json!(q.chosen(n(&step[1])).map(|c| c.name())),
            "due" => json!(q.due().map(|o| o.id)),
            "started" => {
                q.started();
                Value::Null
            }
            "linkLost" => {
                q.link_lost(n(&step[1]));
                Value::Null
            }
            "linkBack" => {
                q.link_back(n(&step[1]));
                Value::Null
            }
            "cancel" => json!(q.cancel(n(&step[1]) as u32)),
            _ => panic!("no such step: {op}"),
        }
    }

    let later_ms = LATER_MS;
    let scripts: Vec<(&str, Value)> = alloc::vec![
        (
            "it waits for calm and a quiet minute; stepping back counts as activity",
            json!([
                ["offer", 7, 1, "auto", 0],
                ["mayOpen", 59_999, true, 0],
                ["mayOpen", 60_000, false, 0],
                ["mayOpen", 60_000, true, 0],
                ["mayOpen", 65_000, true, 5_001],
                ["open"],
                ["open"],
                ["close", 70_000],
                ["mayOpen", 129_999, true, 0],
                ["mayOpen", 130_000, true, 0],
                ["open"],
                ["onScreen", 130_000]
            ]),
        ),
        (
            "the guard counts from when it was seen, not from when it opened",
            json!([
                ["offer", 7, 1, "auto", 0],
                ["open"],
                ["accepts", 10_000],
                ["answer", "update", 10_000, "hold", 10_000],
                ["seen", 1_000],
                ["seen", 5_000],
                ["accepts", 1_499],
                ["accepts", 1_500],
                ["answer", "update", 1_499, "hold", 2_000],
                ["answer", "update", 1_500, "tap", 2_000],
                ["chosen", 2_999],
                ["onScreen", 2_999],
                ["due"],
                ["tick", 2_999],
                ["tick", 3_000],
                ["onScreen", 3_000],
                ["due"],
                ["started"],
                ["due"]
            ]),
        ),
        (
            "Later goes out at once, wears its check, and holds for the image",
            json!([
                ["offer", 7, 1, "auto", 0],
                ["open"],
                ["seen", 0],
                ["answer", "later", 500, "tap", 600],
                ["answer", "update", 500, "tap", 700],
                ["chosen", 1_599],
                ["tick", 1_600],
                ["offer", 9, 1, "auto", 5_000],
                ["offer", 10, 2, "auto", 5_000],
                ["offer", 11, 1, "auto", later_ms + 599],
                ["offer", 12, 1, "auto", later_ms + 600]
            ]),
        ),
        (
            "the same offer is the same id and the same manifest",
            json!([
                ["offer", 7, 1, "auto", 0],
                ["open"],
                ["offer", 7, 1, "auto", 1_000],
                ["offer", 7, 2, "auto", 2_000],
                ["offer", 8, 2, "auto", 3_000]
            ]),
        ),
        (
            "an offer of another origin replaces the question",
            json!([
                ["offer", 7, 1, "auto", 0],
                ["open"],
                ["offer", 8, 1, "owner", 1_000],
                ["onScreen", 1_000]
            ]),
        ),
        (
            "a dropped link hides it; offered again it goes on, not offered within 30 s it goes",
            json!([
                ["offer", 7, 1, "auto", 0],
                ["open"],
                ["seen", 0],
                ["linkLost", 1_000],
                ["mayOpen", 100_000, true, 0],
                ["linkBack", 2_000],
                ["linkBack", 20_000],
                ["tick", 31_999],
                ["offer", 7, 1, "auto", 3_000],
                ["tick", 100_000],
                ["mayOpen", 61_000, true, 0],
                ["linkLost", 200_000],
                ["linkBack", 201_000],
                ["tick", 230_999],
                ["tick", 231_000]
            ]),
        ),
        (
            "an Update given waits for its hub; its Yes is kept for the same id and image",
            json!([
                ["offer", 7, 1, "auto", 0],
                ["open"],
                ["seen", 0],
                ["answer", "update", 500, "hold", 500],
                ["tick", 1_500],
                ["linkLost", 2_000],
                ["due"],
                ["offer", 7, 1, "auto", 3_000],
                ["due"],
                ["started"],
                ["offer", 7, 1, "auto", 4_000],
                ["due"],
                ["onScreen", 4_000],
                ["started"],
                ["offer", 7, 2, "auto", 4_500],
                ["cancel", 7],
                ["offer", 7, 1, "auto", 4_600],
                ["offer", 8, 1, "auto", 5_000],
                ["cancel", 8],
                ["offer", 7, 1, "auto", 6_000]
            ]),
        ),
        (
            "a cancel drops the question, and a Yes kept for the same offer",
            json!([
                ["offer", 7, 1, "auto", 0],
                ["cancel", 8],
                ["cancel", 7],
                ["offer", 7, 1, "auto", 1_000],
                ["open"],
                ["seen", 1_000],
                ["answer", "update", 2_000, "hold", 2_000],
                ["tick", 3_000],
                ["started"],
                ["cancel", 7],
                ["offer", 7, 1, "auto", 4_000]
            ]),
        ),
    ];
    let manifests: serde_json::Map<String, Value> = [1u8, 2]
        .iter()
        .map(|&seed| {
            (
                alloc::format!("{seed}"),
                json!(to_base64url(&manifest("0.3.0", seed))),
            )
        })
        .collect();
    let cases: Vec<Value> = scripts
        .into_iter()
        .map(|(name, steps)| {
            let mut q = Question::default();
            let steps: Vec<Value> = steps
                .as_array()
                .unwrap()
                .iter()
                .map(|s| {
                    let call = s.as_array().unwrap().clone();
                    let result = run(&mut q, &call);
                    json!({ "do": call, "is": result, "stage": stage(&q) })
                })
                .collect();
            json!({ "name": name, "steps": steps })
        })
        .collect();
    let now = json!({
        "_": "The question \"Update?\" (crates/shrimp-core/src/update/ask.rs, Question), case by case: each step's call, what it returned and the stage after it; offers are `offer` id, manifest seed (`manifests`), origin, now. Checked by the core and the lab (packages/lab/src/device/update.test.ts).",
        "quietMs": QUIET_MS,
        "gotItMs": GOT_IT_MS,
        "guardMs": GUARD_MS,
        "laterMs": LATER_MS,
        "againMs": AGAIN_MS,
        "manifests": manifests,
        "cases": cases,
    });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/update/ask-vectors.json");
    if std::env::var("SHRIMP_ASK_WRITE").is_ok() {
        std::fs::write(path, serde_json::to_string_pretty(&now).unwrap() + "\n").unwrap();
    }
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap())
        .expect("ask-vectors.json: SHRIMP_ASK_WRITE=1 writes it");
    assert_eq!(recorded, now);
}
