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
