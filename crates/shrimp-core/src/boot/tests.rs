use super::*;

const IMG: u32 = 0x99cd_1320;

/// The record a boot leaves after reaching `stage` (and, if `Healthy`, after being healthy).
fn run(boot: &Boot, stage: Stage) -> Record {
    let mut r = boot.record;
    for s in Stage::ALL {
        if s > stage || !r.mode.on(s) && s.boot() {
            continue;
        }
        if s == Stage::Healthy {
            r.healthy();
        } else {
            r.enter(s);
        }
    }
    r
}

/// Boots that die at `stage` with `reset`, `n` times, from a fresh power-on.
fn fail_n(stage: Stage, reset: Reset, n: usize) -> Boot {
    let mut b = decide(None, Reset::PowerOn, IMG);
    for _ in 0..n {
        let left = run(&b, stage);
        b = decide(Some(left), reset, IMG);
    }
    b
}

#[test]
fn every_reset_reason_maps_and_only_faults_count() {
    for (code, r) in Reset::ALL.iter().enumerate() {
        assert_eq!(Reset::from_idf(code as u32), *r);
    }
    assert_eq!(Reset::from_idf(99), Reset::Unknown);
    let faults: Vec<Reset> = Reset::ALL.into_iter().filter(|r| r.fault()).collect();
    assert_eq!(
        faults,
        [
            Reset::Panic,
            Reset::IntWatchdog,
            Reset::TaskWatchdog,
            Reset::OtherWatchdog,
            Reset::CpuLockup
        ]
    );
    // Each reason after a boot that died in the network stage, once.
    for r in Reset::ALL {
        let mut left = decide(None, Reset::PowerOn, IMG).record;
        left.enter(Stage::Network);
        left.fails = 2;
        let b = decide(Some(left), r, IMG);
        match r {
            Reset::PowerOn => {
                assert_eq!(b.start, Start::PowerOn);
                assert_eq!(b.record.fails, 0);
                assert_eq!(b.mode(), Mode::Normal);
            }
            _ if r.fault() => {
                assert_eq!(b.start, Start::Counted, "{r:?}");
                assert_eq!(b.record.fails, 3);
                assert_eq!(
                    b.mode(),
                    Mode::Safe {
                        suspect: Some(Stage::Network)
                    }
                );
                assert_eq!(b.record.last, Some((Stage::Network, Cause::Reset(r))));
            }
            _ => {
                // A clean restart, a deep-sleep wake, a brownout, USB, unknown: neither counts
                // nor clears.
                assert_eq!(b.start, Start::Kept, "{r:?}");
                assert_eq!(b.record.fails, 2, "{r:?}");
                assert_eq!(b.mode(), Mode::Normal, "{r:?}");
            }
        }
    }
}

#[test]
fn a_healthy_boot_clears_the_counter_and_a_fault_after_it_does_not_count() {
    let b = fail_n(Stage::Touch, Reset::Panic, 2);
    assert_eq!(b.record.fails, 2);
    assert_eq!(b.mode(), Mode::Normal);
    let left = run(&b, Stage::Healthy);
    assert_eq!(left.fails, 0);
    assert_eq!(left.stage, Stage::Healthy);
    // The last failure stays for `status`.
    assert_eq!(left.last, Some((Stage::Touch, Cause::Reset(Reset::Panic))));
    // A crash an hour later is not a boot loop.
    let b = decide(Some(left), Reset::Panic, IMG);
    assert_eq!(b.start, Start::Kept);
    assert_eq!(b.record.fails, 0);
    assert_eq!(b.mode(), Mode::Normal);
}

#[test]
fn a_failure_at_each_stage_three_times_comes_up_in_safe_mode_or_halts() {
    for s in [
        Stage::Power,
        Stage::Panel,
        Stage::Splash,
        Stage::Storage,
        Stage::Network,
        Stage::Touch,
        Stage::Audio,
        Stage::Up,
    ] {
        let two = fail_n(s, Reset::TaskWatchdog, 2);
        assert_eq!(two.mode(), Mode::Normal, "{s:?}: two are bad luck");
        let b = fail_n(s, Reset::TaskWatchdog, 3);
        assert_eq!(b.record.fails, 3);
        assert_eq!(b.record.stage, Stage::Power, "a new boot starts at power");
        match s {
            Stage::Power | Stage::Panel => {
                assert_eq!(b.mode(), Mode::Halt { suspect: s });
                assert_eq!(b.record.halts, 1);
                assert_eq!(b.record.backoff_ms(), 60_000);
            }
            _ => assert_eq!(b.mode(), Mode::Safe { suspect: Some(s) }),
        }
    }
}

#[test]
fn safe_mode_keeps_the_screen_and_the_network_and_drops_the_suspect_and_after() {
    let on = |s: Option<Stage>| {
        let m = Mode::Safe { suspect: s };
        [
            Stage::Power,
            Stage::Panel,
            Stage::Splash,
            Stage::Storage,
            Stage::Network,
            Stage::Touch,
            Stage::Audio,
        ]
        .map(|t| m.on(t))
    };
    //                                          pow   pan   spl   sto    net    tou    aud
    assert_eq!(
        on(Some(Stage::Splash)),
        [true, true, true, true, true, false, false]
    );
    assert_eq!(
        on(Some(Stage::Storage)),
        [true, true, true, false, false, false, false]
    );
    assert_eq!(
        on(Some(Stage::Network)),
        [true, true, true, true, false, false, false]
    );
    assert_eq!(
        on(Some(Stage::Touch)),
        [true, true, true, true, true, false, false]
    );
    assert_eq!(
        on(Some(Stage::Audio)),
        [true, true, true, true, true, true, false]
    );
    assert_eq!(
        on(Some(Stage::Up)),
        [true, true, true, true, true, false, false]
    );
    assert_eq!(on(None), [true, true, true, true, true, false, false]);
    assert_eq!(
        Mode::Safe {
            suspect: Some(Stage::Network)
        }
        .off(),
        "network,touch,audio"
    );
    assert_eq!(Mode::Normal.off(), "-");
    assert!(Stage::ALL.iter().filter(|s| s.boot()).all(|s| !Mode::Halt {
        suspect: Stage::Power
    }
    .on(*s)));
}

#[test]
fn safe_mode_never_loops() {
    // Three failures in the splash: safe mode. Its own splash dies too: a halt, not a fourth
    // safe boot.
    let b = fail_n(Stage::Splash, Reset::Panic, 3);
    assert_eq!(
        b.mode(),
        Mode::Safe {
            suspect: Some(Stage::Splash)
        }
    );
    let left = run(&b, Stage::Splash);
    let b = decide(Some(left), Reset::Panic, IMG);
    assert_eq!(
        b.mode(),
        Mode::Halt {
            suspect: Stage::Splash
        }
    );
    assert_eq!(b.record.halts, 1);
    // The halt's backoff ends with a clean restart (or a deep-sleep wake): one normal try.
    let mut halted = b.record;
    halted.stage = Stage::Splash;
    for wake in [Reset::Software, Reset::DeepSleep] {
        let b = decide(Some(halted), wake, IMG);
        assert_eq!(b.mode(), Mode::Normal, "{wake:?}");
        // It dies again: back to safe mode (the counter is past K), then halts longer.
        let b = decide(Some(run(&b, Stage::Splash)), Reset::Panic, IMG);
        assert_eq!(
            b.mode(),
            Mode::Safe {
                suspect: Some(Stage::Splash)
            }
        );
        let b = decide(Some(run(&b, Stage::Splash)), Reset::Panic, IMG);
        assert_eq!(
            b.mode(),
            Mode::Halt {
                suspect: Stage::Splash
            }
        );
        assert_eq!(b.record.halts, 2);
        assert_eq!(b.record.backoff_ms(), 300_000);
    }
    // A safe mode that was healthy and crashes later stays safe mode (no halt, no loop: a
    // minute at least between two).
    let b = fail_n(Stage::Touch, Reset::Panic, 3);
    let b = decide(Some(run(&b, Stage::Healthy)), Reset::Panic, IMG);
    assert_eq!(
        b.mode(),
        Mode::Safe {
            suspect: Some(Stage::Touch)
        }
    );
}

#[test]
fn the_backoff_grows_and_stops_at_an_hour() {
    assert_eq!(
        (1..=6).map(backoff_ms).collect::<Vec<_>>(),
        [60_000, 300_000, 900_000, 3_600_000, 3_600_000, 3_600_000]
    );
    assert_eq!(backoff_ms(0), 60_000);
}

#[test]
fn an_error_at_power_or_panel_halts_at_once() {
    let mut r = decide(None, Reset::PowerOn, IMG).record;
    r.enter(Stage::Power);
    assert_eq!(
        r.failed(Stage::Power),
        Mode::Halt {
            suspect: Stage::Power
        }
    );
    assert_eq!(r.last, Some((Stage::Power, Cause::Error)));
    // Retry after the backoff: normal; the same error again halts longer.
    let b = decide(Some(r), Reset::Software, IMG);
    assert_eq!(b.mode(), Mode::Normal);
    let mut r = b.record;
    r.enter(Stage::Power);
    r.failed(Stage::Power);
    assert_eq!(r.halts, 2);
    assert_eq!(r.backoff_ms(), 300_000);
    // The PMIC answers again: healthy, all forgotten but the last failure.
    let b = decide(Some(r), Reset::Software, IMG);
    let r = run(&b, Stage::Healthy);
    assert_eq!((r.fails, r.halts), (0, 0));
}

#[test]
fn leaving_safe_mode_tries_one_normal_boot() {
    let b = fail_n(Stage::Network, Reset::Panic, 3);
    let mut r = run(&b, Stage::Healthy);
    assert_eq!(r.fails, 3, "safe mode's health does not clear the counter");
    assert_eq!(r.command(Command::Reboot), "restarting: one normal try");
    let b = decide(Some(r), Reset::Software, IMG);
    assert_eq!(b.mode(), Mode::Normal);
    assert_eq!(b.record.ask, Ask::None, "the wish is used once");
    // It fails again: straight back to safe mode, no three more tries.
    let back = decide(Some(run(&b, Stage::Network)), Reset::Panic, IMG);
    assert_eq!(
        back.mode(),
        Mode::Safe {
            suspect: Some(Stage::Network)
        }
    );
    // It works: healthy clears it all.
    let r = run(&b, Stage::Healthy);
    assert_eq!(r.fails, 0);
    let b = decide(Some(r), Reset::Software, IMG);
    assert_eq!(b.mode(), Mode::Normal);
    // A plain reboot in normal mode asks for nothing.
    let mut r = b.record;
    assert_eq!(r.command(Command::Reboot), "restarting");
    assert_eq!(r.ask, Ask::None);
}

#[test]
fn a_new_image_or_a_power_cycle_clears_everything() {
    let b = fail_n(Stage::Touch, Reset::Panic, 3);
    let left = run(&b, Stage::Healthy);
    let b = decide(Some(left), Reset::Software, IMG + 1);
    assert_eq!(b.start, Start::NewImage);
    assert_eq!(b.record.fails, 0);
    assert_eq!(b.record.last, None);
    assert_eq!(b.mode(), Mode::Normal);
    assert_eq!(b.record.image, IMG + 1);
    // An update that crashed: the bootloader rolled back, the old image finds the new image's
    // record and starts from zero (the rollback was the fix).
    let mut tried = decide(None, Reset::PowerOn, IMG + 1).record;
    tried.enter(Stage::Network);
    tried.fails = 2;
    let b = decide(Some(tried), Reset::Panic, IMG);
    assert_eq!(b.start, Start::NewImage);
    assert_eq!(b.mode(), Mode::Normal);
    let b = decide(Some(left), Reset::PowerOn, IMG);
    assert_eq!(b.start, Start::PowerOn);
    assert_eq!(b.mode(), Mode::Normal);
}

#[test]
fn a_corrupted_record_starts_from_zero() {
    let b = fail_n(Stage::Touch, Reset::Panic, 2);
    let bytes = b.record.encode();
    assert_eq!(Record::decode(&bytes), Some(b.record));
    for i in 0..BYTES {
        for bit in [0x01u8, 0x80] {
            let mut bad = bytes;
            bad[i] ^= bit;
            assert_eq!(Record::decode(&bad), None, "byte {i} bit {bit:#x}");
        }
    }
    assert_eq!(Record::decode(&[0; BYTES]), None);
    assert_eq!(Record::decode(&[0xff; BYTES]), None);
    // A valid CRC over values that are not a record.
    let mut odd = bytes;
    odd[9] = 42;
    let crc = crc32(&odd[..20]);
    odd[20..].copy_from_slice(&crc.to_le_bytes());
    assert_eq!(Record::decode(&odd), None);
    let b = decide(None, Reset::Panic, IMG);
    assert_eq!(b.start, Start::Lost);
    assert_eq!(b.record.fails, 0);
    assert_eq!(b.mode(), Mode::Normal);
}

#[test]
fn every_mode_and_field_survives_the_round_trip() {
    let mut r = Record::new(IMG);
    for mode in [
        Mode::Normal,
        Mode::Safe { suspect: None },
        Mode::Safe {
            suspect: Some(Stage::Audio),
        },
        Mode::Halt {
            suspect: Stage::Panel,
        },
    ] {
        r.mode = mode;
        r.last = Some((Stage::Panel, Cause::Error));
        r.inject = Some((Stage::Touch, 3));
        r.ask = Ask::Normal;
        r.halts = 4;
        r.boots = 513;
        assert_eq!(Record::decode(&r.encode()), Some(r));
    }
}

#[test]
fn the_owner_asks_for_safe_mode_and_clears_it() {
    let mut r = run(&decide(None, Reset::PowerOn, IMG), Stage::Healthy);
    r.command(Command::Next);
    let b = decide(Some(r), Reset::Software, IMG);
    assert_eq!(b.mode(), Mode::Safe { suspect: None });
    assert_eq!(b.mode().off(), "touch,audio");
    // Healthy in safe mode, then the owner's reboot: normal.
    let mut r = run(&b, Stage::Healthy);
    r.command(Command::Reboot);
    assert_eq!(decide(Some(r), Reset::Software, IMG).mode(), Mode::Normal);
    // `clear` in safe mode: the next plain restart is normal too.
    let mut r = run(&fail_n(Stage::Audio, Reset::Panic, 3), Stage::Healthy);
    r.command(Command::Clear);
    assert_eq!((r.fails, r.last, r.inject), (0, None, None));
    assert_eq!(decide(Some(r), Reset::Software, IMG).mode(), Mode::Normal);
}

#[test]
fn a_test_failure_fails_the_next_normal_boots_at_its_stage() {
    let mut r = run(&decide(None, Reset::PowerOn, IMG), Stage::Healthy);
    r.command(Command::Fail(Stage::Network, 3));
    let mut b = decide(Some(r), Reset::Software, IMG);
    for i in 0..3 {
        assert_eq!(b.mode(), Mode::Normal, "boot {i}");
        let mut r = b.record;
        for s in [Stage::Power, Stage::Panel, Stage::Splash, Stage::Storage] {
            assert!(!r.enter(s));
        }
        assert!(r.enter(Stage::Network), "boot {i} fails at the network");
        b = decide(Some(r), Reset::Panic, IMG);
    }
    assert_eq!(
        b.mode(),
        Mode::Safe {
            suspect: Some(Stage::Network)
        }
    );
    assert_eq!(b.record.inject, None);
    assert_eq!(
        b.record.fields(),
        "mode=safe|suspect=network|fails=3|stage=power|last=network:panic|ask=-|test=-|halts=0|boots=5|off=network,touch,audio"
    );
    // Safe mode never runs the test failure (it is a normal boot's).
    let mut r = b.record;
    r.inject = Some((Stage::Splash, 1));
    assert!(!r.enter(Stage::Splash));
}

#[test]
fn the_serial_commands_parse() {
    use Command::*;
    for (line, want) in [
        ("reboot", Some(Reboot)),
        ("safe-mode", Some(Show)),
        ("safe-mode next", Some(Next)),
        ("safe-mode clear", Some(Clear)),
        ("safe-mode fail network", Some(Fail(Stage::Network, 3))),
        ("safe-mode fail touch 1", Some(Fail(Stage::Touch, 1))),
        ("safe-mode fail off", Some(FailOff)),
        ("safe-mode fail healthy", None),
        ("safe-mode fail up", None),
        ("safe-mode fail power 0", None),
        ("safe-mode fail power 10", None),
        ("safe-mode next now", None),
        ("reboot now", None),
        ("safe-mode on", None),
        ("status", None),
        ("", None),
    ] {
        assert_eq!(parse_command(line), want, "{line:?}");
    }
}

#[test]
fn healthy_is_frames_and_time_not_the_hub() {
    assert!(!healthy(0, 600_000), "no frame from the loop");
    assert!(!healthy(5, 59_999));
    assert!(healthy(1, 60_000));
    // An update proves itself only with the hub, and only after it is healthy.
    assert!(!proven(10, 30_000, true));
    assert!(proven(10, 60_000, true));
    assert!(!proven(10, 90_000, false));
    assert!(!proof_lost(10, 119_999, false));
    assert!(proof_lost(10, 120_000, false));
    assert!(!proof_lost(10, 120_000, true));
    // Healthy comes before the proof's time is up.
    const { assert!(HEALTHY_MS < PROOF_MS) };
}

#[test]
fn leave_needs_both_sides_for_three_seconds_and_fires_on_release() {
    use Button::*;
    let run = |edges: &[(Button, bool, Ms)]| {
        let mut l = Leave::default();
        edges
            .iter()
            .map(|&(b, d, t)| l.edge(b, d, t))
            .collect::<Vec<_>>()
    };
    // Held 3.1 s together, let go: fires on the last release.
    assert_eq!(
        run(&[
            (Top, true, 0),
            (Bottom, true, 100),
            (Top, false, 3200),
            (Bottom, false, 3300)
        ]),
        [false, false, false, true]
    );
    // Too short.
    assert_eq!(
        run(&[
            (Top, true, 0),
            (Bottom, true, 100),
            (Bottom, false, 2000),
            (Top, false, 2100)
        ]),
        [false; 4]
    );
    // Stuck (a weight): longer than 15 s.
    assert_eq!(
        run(&[
            (Top, true, 0),
            (Bottom, true, 0),
            (Top, false, 16_000),
            (Bottom, false, 16_000)
        ]),
        [false; 4]
    );
    // The middle (the power key) touched: spoiled until everything is up.
    assert_eq!(
        run(&[
            (Top, true, 0),
            (Bottom, true, 0),
            (Middle, true, 1000),
            (Middle, false, 1100),
            (Top, false, 3500),
            (Bottom, false, 3600)
        ]),
        [false; 6]
    );
    // One side alone, held long: nothing.
    assert_eq!(run(&[(Top, true, 0), (Top, false, 5000)]), [false; 2]);
    // After a spoiled try a clean one works.
    let mut l = Leave::default();
    for (b, d, t) in [(Middle, true, 0), (Middle, false, 10)] {
        assert!(!l.edge(b, d, t));
    }
    for (b, d, t) in [(Top, true, 100), (Bottom, true, 100)] {
        assert!(!l.edge(b, d, t));
    }
    assert!(l.held(3100));
    assert!(!l.edge(Top, false, 3200));
    assert!(l.edge(Bottom, false, 3200));
}

/// Setup over USB × safe mode (#168 × #169): a shrimp with no setup record, or whose stored
/// Wi-Fi password no longer joins, comes up normally. The network stage completes (the screen says
/// "Set me up over USB" or "Joining Wi-Fi"), the main loop draws, and the boot is healthy at 60 s
/// without the hub, so the counter clears. Restarts in that state never lead to safe mode.
#[test]
fn no_setup_record_and_a_wrong_password_are_not_boot_failures() {
    use crate::setup::{self, Loaded, Setup};
    let net = setup::Net::new("Home 5G", "correct horse", "ws://192.0.2.10:7979/device").unwrap();
    // A secret-free build and an empty record: not set up, nothing to fail on.
    let empty = setup::boot(Loaded::None, None);
    assert!(empty.net.is_none() && !empty.write);
    assert!(Setup::new(&empty, false).not_set_up());
    // A record whose password the router no longer takes: set up, it just does not join (the
    // station's disconnects outside a trial are nobody's business: no action, no panic).
    let stale = setup::boot(Loaded::Some(net), None);
    let mut s = Setup::new(&stale, false);
    assert!(!s.not_set_up());
    for _ in 0..10 {
        assert!(s.disconnected(15).is_empty());
    }
    // A wrong password typed over USB on a device with nothing set: back to "Set me up".
    let mut fresh = Setup::new(&empty, false);
    fresh.command(
        setup::Command::Wifi {
            ssid: "Home 5G".into(),
            pass: "wrong password".into(),
            hub: Some("ws://192.0.2.10:7979/device".into()),
        },
        0,
    );
    for _ in 0..3 {
        fresh.disconnected(204);
    }
    assert!(fresh.not_set_up());
    // The boot: none of that is a fault. Every boot runs all its stages, is healthy without the
    // hub, and stays in normal mode, also over restarts (clean ones, or the owner's power cycle).
    assert!(healthy(HEALTHY_FRAMES, HEALTHY_MS));
    let mut b = decide(None, Reset::PowerOn, IMG);
    for reset in [
        Reset::Software,
        Reset::Software,
        Reset::PowerOn,
        Reset::Software,
    ] {
        assert_eq!(b.mode(), Mode::Normal);
        assert!(Stage::ALL.iter().all(|s| b.mode().on(*s)));
        let left = run(&b, Stage::Healthy);
        assert_eq!(left.fails, 0);
        b = decide(Some(left), reset, IMG);
    }
    assert_eq!(b.mode(), Mode::Normal);
    assert_eq!(b.record.fails, 0);
}
