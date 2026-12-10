use super::*;
use crate::link::store::tests::desk_board;
use crate::link::store::{self, Pin, KEYS};
use alloc::vec;

const HUB: &str = "ws://192.0.2.10:7979/device";

fn net() -> Net {
    Net::new("Home 5G", "correct horse", HUB).unwrap()
}

fn other() -> Net {
    Net::new(
        "Café ☕ =|",
        "another password",
        "ws://192.0.2.20:7979/device",
    )
    .unwrap()
}

// ---------------------------------------------------------------------------------------------
// The record and the NVS layout

#[test]
fn the_key_fits_nvs_and_is_none_of_the_others() {
    assert!(KEY.len() <= 15);
    assert_eq!(KEY, "setup");
    assert_eq!(KEYS.iter().filter(|k| **k == KEY).count(), 1);
    for k in [store::SEED, store::HUB_ID, store::SETTINGS, store::PIN_ID] {
        assert_ne!(k, KEY);
    }
}

#[test]
fn records_round_trip_and_odd_values_survive() {
    for n in [
        net(),
        other(),
        Net::new("x", "", "ws://h").unwrap(),
        Net::new(
            &"é".repeat(16),
            &"a".repeat(64),
            &format!("ws://{}", "h".repeat(HUB_MAX - 5)),
        )
        .unwrap(),
    ] {
        let b = n.encode();
        assert!(b.len() <= RECORD_MAX);
        assert_eq!(Net::decode(&b), Some(n));
    }
}

#[test]
fn damaged_records_do_not_read() {
    let good = net().encode();
    // Every cut, every extra byte, another version: none reads as a record.
    for cut in 0..good.len() {
        assert_eq!(Net::decode(&good[..cut]), None, "cut at {cut}");
    }
    let mut long = good.clone();
    long.push(0);
    assert_eq!(Net::decode(&long), None);
    let mut v2 = good.clone();
    v2[0] = 2;
    assert_eq!(Net::decode(&v2), None);
    // Values that would not pass a command's checks do not pass from NVS either.
    let bad = Net {
        ssid: "a".into(),
        pass: "short".into(),
        hub: HUB.into(),
    };
    assert_eq!(Net::decode(&bad.encode()), None);
}

#[test]
fn saving_and_clearing_touch_one_key_only() {
    let mut m = desk_board();
    store::save(
        &mut m,
        &Pin {
            hub_id: [1; 16],
            key: [9; 32],
            name: "studio".into(),
        },
    )
    .unwrap();
    let before = m.blobs.clone();
    save(&mut m, &net()).unwrap();
    assert_eq!(load(&m), Loaded::Some(net()));
    for (k, v) in &before {
        assert_eq!(m.blobs.get(k), Some(v), "{k} changed");
    }
    assert_eq!(m.blobs.len(), before.len() + 1);
    // Rewriting is one write of the same key.
    let writes = m.writes;
    save(&mut m, &other()).unwrap();
    assert_eq!(m.writes, writes + 1);
    assert_eq!(load(&m), Loaded::Some(other()));
    clear(&mut m).unwrap();
    assert_eq!(
        m.blobs, before,
        "clearing leaves the device key, the pin and the settings"
    );
    assert_eq!(load(&m), Loaded::None);
}

#[test]
fn a_power_cut_while_saving_keeps_the_old_record() {
    let mut m = desk_board();
    save(&mut m, &net()).unwrap();
    m.fail_after = Some(m.writes);
    assert!(save(&mut m, &other()).is_err());
    assert_eq!(load(&m), Loaded::Some(net()));
}

#[test]
fn what_nvs_holds_reads_as_one_of_four() {
    let mut m = desk_board();
    assert_eq!(load(&m), Loaded::None);
    m.blobs.insert(KEY.into(), vec![1, 3, b'a']);
    assert_eq!(load(&m), Loaded::Malformed);
    m.blobs.insert(KEY.into(), vec![]);
    assert_eq!(load(&m), Loaded::Malformed);
    // A later firmware's record (another version) is not ours to replace with a build's values.
    m.blobs.insert(KEY.into(), vec![2, 0, 0, 0]);
    assert_eq!(load(&m), Loaded::Unreadable);
    // Longer than any record: the store refuses the read.
    m.blobs.insert(KEY.into(), vec![1; RECORD_MAX + 1]);
    assert_eq!(load(&m), Loaded::Unreadable);
}

// ---------------------------------------------------------------------------------------------
// The migration

#[test]
fn a_build_with_values_writes_them_once_then_nvs_wins() {
    let mut m = desk_board();
    let before = m.blobs.clone();
    // The first boot of the migration build: NVS has none, the build's values go in.
    let b = boot(load(&m), Some(net()));
    assert_eq!(
        b,
        Boot {
            net: Some(net()),
            source: Source::Build,
            write: true
        }
    );
    save(&mut m, b.net.as_ref().unwrap()).unwrap();
    for (k, v) in &before {
        assert_eq!(m.blobs.get(k), Some(v), "{k} changed by the migration");
    }
    // Every later boot of the same build: NVS wins, nothing written.
    let b = boot(load(&m), Some(net()));
    assert_eq!((b.source, b.write), (Source::Nvs, false));
    // A secret-free build: the values from NVS.
    let b = boot(load(&m), None);
    assert_eq!(b.net, Some(net()));
    assert_eq!((b.source, b.write), (Source::Nvs, false));
    // A build with other values later: NVS still wins (setup over USB changes them).
    let b = boot(load(&m), Some(other()));
    assert_eq!(b.net, Some(net()));
    assert!(!b.write);
}

#[test]
fn a_build_without_values_and_nothing_in_nvs_asks_to_be_set_up() {
    let b = boot(load(&desk_board()), None);
    assert_eq!(
        b,
        Boot {
            net: None,
            source: Source::None,
            write: false
        }
    );
    assert!(Setup::new(&b, false).not_set_up());
}

#[test]
fn a_damaged_record_is_replaced_by_a_builds_values_an_unknown_one_is_not() {
    let mut m = desk_board();
    m.blobs.insert(KEY.into(), vec![1, 40]);
    let b = boot(load(&m), Some(net()));
    assert!(b.write && b.net == Some(net()));
    m.blobs.insert(KEY.into(), vec![9, 9, 9]);
    let b = boot(load(&m), Some(net()));
    assert_eq!(
        b.net,
        Some(net()),
        "the build's values still connect this boot"
    );
    assert!(
        !b.write,
        "but are not written over what a later firmware stored"
    );
}

#[test]
fn build_values_are_used_only_when_given_and_valid() {
    assert_eq!(Net::from_build(None, None, None), None);
    assert_eq!(Net::from_build(Some(""), Some("x"), Some(HUB)), None);
    assert_eq!(Net::from_build(Some("a"), Some("12345678"), Some("")), None);
    assert_eq!(
        Net::from_build(Some("Home 5G"), Some("correct horse"), Some(HUB)),
        Some(Ok(net()))
    );
    assert_eq!(
        Net::from_build(Some("open"), None, Some(HUB)),
        Some(Ok(Net::new("open", "", HUB).unwrap()))
    );
    assert_eq!(
        Net::from_build(Some("a"), Some("short"), Some(HUB)),
        Some(Err(Invalid::Pass))
    );
}

// ---------------------------------------------------------------------------------------------
// The commands

#[test]
fn lines_parse_into_commands() {
    assert_eq!(parse("setup-status"), Some(Ok(Command::Status)));
    assert_eq!(parse("  wifi-scan \r"), Some(Ok(Command::Scan)));
    assert_eq!(parse("setup-clear"), Some(Ok(Command::Clear)));
    assert_eq!(parse("status"), None);
    assert_eq!(parse("setupx"), None);
    assert_eq!(parse(""), None);
    let l = line(Some(("Café ☕ =|", "pass word =x")), Some(HUB));
    assert_eq!(
        parse(&l),
        Some(Ok(Command::Wifi {
            ssid: "Café ☕ =|".into(),
            pass: "pass word =x".into(),
            hub: Some(HUB.into())
        }))
    );
    assert_eq!(
        parse(&line(Some(("open net", "")), None)),
        Some(Ok(Command::Wifi {
            ssid: "open net".into(),
            pass: String::new(),
            hub: None
        }))
    );
    assert_eq!(
        parse(&line(None, Some(HUB))),
        Some(Ok(Command::Hub(HUB.into())))
    );
}

/// The same vector as the CLI's test (`packages/hub/src/device-setup.test.ts`): its encoder and
/// this parser agree byte for byte.
#[test]
fn the_cli_line_is_the_reference() {
    let l = line(Some(("Café ☕ =|", "pass word =x")), Some(HUB));
    assert_eq!(
        l,
        "setup ssid=436166c3a920e29895203d7c pass=7061737320776f7264203d78 hub=77733a2f2f3139322e302e322e31303a373937392f646576696365 crc=27503fc2"
    );
    assert!(matches!(parse(&l), Some(Ok(Command::Wifi { .. }))));
    // Upper-case hex reads the same (the CRC is over the line as sent).
    let up = format!(
        "setup ssid=4142 pass= crc={:08X}",
        crate::preview::crc32(b"setup ssid=4142 pass=")
    );
    assert!(matches!(parse(&up), Some(Ok(Command::Wifi { .. }))));
}

#[test]
fn bad_lines_get_a_code_and_never_echo_a_value() {
    let crc = |body: &str| format!("{body} crc={:08x}", crate::preview::crc32(body.as_bytes()));
    let cases: &[(String, ParseError)] = &[
        ("setup-status now".into(), ParseError::BadLine),
        ("setup".into(), ParseError::BadLine),
        (crc("setup"), ParseError::BadLine),
        (crc("setup ssid=61"), ParseError::BadLine),
        (crc("setup pass=6161616161616161"), ParseError::BadLine),
        (crc("setup ssid=61 ssid=61 pass="), ParseError::BadLine),
        (crc("setup ssid=61 pass= colour=red"), ParseError::BadLine),
        (crc("setup ssid=61 pass= word"), ParseError::BadLine),
        (crc("setup ssid=6 pass="), ParseError::BadHex),
        (crc("setup ssid=zz pass="), ParseError::BadHex),
        (crc("setup ssid=ff pass="), ParseError::BadHex), // not UTF-8
        (crc("setup ssid= pass="), ParseError::Invalid(Invalid::Ssid)),
        (
            crc("setup ssid=00 pass="),
            ParseError::Invalid(Invalid::Ssid),
        ),
        (
            crc("setup ssid=61 pass=61"),
            ParseError::Invalid(Invalid::Pass),
        ),
        (
            crc(&format!("setup hub={}", hex(b"http://h/device"))),
            ParseError::Invalid(Invalid::Hub),
        ),
        (
            crc(&format!("setup hub={}", hex(b"ws://h a/device"))),
            ParseError::Invalid(Invalid::Hub),
        ),
        (
            crc(&format!("setup hub={}", hex(b"ws://h|x"))),
            ParseError::Invalid(Invalid::Hub),
        ),
        (
            "setup ssid=61 pass= crc=00000000".into(),
            ParseError::BadCrc,
        ),
        ("setup ssid=61 pass= crc=0".into(), ParseError::BadLine),
    ];
    for (l, want) in cases {
        let got = parse(l).unwrap();
        assert_eq!(got, Err(*want), "{l}");
        // The code is all a reply carries.
        assert!(want
            .code()
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b == b'-'));
    }
    // Debug never shows a value.
    let c = parse(&line(Some(("Home 5G", "correct horse")), Some(HUB)))
        .unwrap()
        .unwrap();
    let d = format!("{c:?}");
    assert!(!d.contains("correct") && !d.contains("Home") && !d.contains("192"));
    let d = format!("{:?}", net());
    assert!(!d.contains("correct") && !d.contains("Home") && !d.contains("192"));
}

#[test]
fn a_line_cut_short_or_run_together_is_refused() {
    let l = line(Some(("Home 5G", "correct horse")), Some(HUB));
    // The host's newline after a half-sent line executes it: every cut is refused.
    for cut in 0..l.len() {
        let r = parse(&l[..cut]);
        assert!(
            !matches!(r, Some(Ok(Command::Wifi { .. } | Command::Hub(_)))),
            "cut at {cut} was taken"
        );
    }
    // A half-typed line before the command (no newline between): refused.
    let joined = format!("setup ssid=41{l}");
    assert!(matches!(parse(&joined), Some(Err(_))));
    let joined = format!("statu{l}");
    assert_eq!(parse(&joined), None);
}

/// A small deterministic generator (xorshift), so the fuzz runs the same everywhere.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

#[test]
fn fuzz_odd_lines_never_panic_and_only_valid_values_get_in() {
    let pieces = [
        "setup",
        " ",
        "  ",
        "ssid=",
        "pass=",
        "hub=",
        "crc=",
        "=",
        "0",
        "1",
        "a",
        "f",
        "F",
        "g",
        "é",
        "\t",
        "|",
        "\u{0}",
        "ff",
        "00",
        "7773",
        "3a2f2f",
        "setup-status",
        "wifi-scan",
        "setup-clear",
        "\r",
        "crc=00000000",
        "6869",
    ];
    let mut rng = Rng(0x5eed_1234_abcd_ef01);
    for _ in 0..20_000 {
        let mut l = String::new();
        for _ in 0..rng.below(14) {
            l.push_str(pieces[rng.below(pieces.len())]);
        }
        check_parsed(&l);
    }
    // Valid lines with one byte changed, dropped or doubled.
    for _ in 0..5_000 {
        let ssid: String = (0..1 + rng.below(20))
            .map(|_| char::from(b' ' + rng.below(95) as u8))
            .collect();
        let pass: String = (0..8 + rng.below(50))
            .map(|_| char::from(b' ' + rng.below(95) as u8))
            .collect();
        let l = line(Some((&ssid, &pass)), Some(HUB));
        match parse(&l) {
            Some(Ok(Command::Wifi {
                ssid: s,
                pass: p,
                hub,
            })) => {
                assert_eq!(
                    (s, p, hub.as_deref()),
                    (ssid.clone(), pass.clone(), Some(HUB))
                )
            }
            other => panic!("a valid line did not parse: {other:?}"),
        }
        let mut b = l.into_bytes();
        let i = rng.below(b.len());
        match rng.below(3) {
            0 => b[i] = b' ' + rng.below(95) as u8,
            1 => {
                b.remove(i);
            }
            _ => b.insert(i, b[i]),
        }
        let l = String::from_utf8(b).unwrap();
        if let Some(Ok(Command::Wifi {
            ssid: s, pass: p, ..
        })) = parse(&l)
        {
            // Only a change the CRC cannot see (none here: the CRC covers every byte but its
            // own digits, and those must match).
            assert_eq!((s, p), (ssid, pass), "a damaged line got in: {l}");
        }
    }
}

fn check_parsed(l: &str) {
    match parse(l) {
        Some(Ok(Command::Wifi { ssid, pass, hub })) => {
            assert!(check_ssid(&ssid).is_ok() && check_pass(&pass).is_ok());
            assert!(hub.as_deref().is_none_or(|h| check_hub(h).is_ok()));
        }
        Some(Ok(Command::Hub(h))) => assert!(check_hub(&h).is_ok()),
        _ => {}
    }
}

#[test]
fn is_setup_knows_its_lines() {
    assert!(is_setup(b"setup ssid=1"));
    assert!(is_setup(b"setup-status"));
    assert!(is_setup(b"wifi-scan"));
    assert!(!is_setup(b"status"));
    assert!(!is_setup(b"setupx"));
    assert!(!is_setup(b""));
}

#[test]
fn values_are_checked_like_wifi_checks_them() {
    assert!(check_pass("").is_ok());
    assert!(check_pass("1234567").is_err());
    assert!(check_pass("12345678").is_ok());
    assert!(check_pass(&"x".repeat(63)).is_ok());
    assert!(
        check_pass(&"x".repeat(64)).is_err(),
        "64 characters are a key: hex only"
    );
    assert!(check_pass(&"aB3".repeat(21)).is_ok());
    assert!(check_pass(&"0aF9".repeat(16)).is_ok());
    assert!(check_pass(&"0".repeat(65)).is_err());
    assert!(check_pass("tab\tinside").is_err());
    assert!(check_pass("pässword").is_err());
    assert!(check_ssid(&"x".repeat(32)).is_ok());
    assert!(check_ssid(&"x".repeat(33)).is_err());
    assert!(
        check_ssid(&"é".repeat(17)).is_err(),
        "32 bytes, not characters"
    );
    assert!(check_hub("ws://h").is_ok());
    assert!(check_hub("ws://").is_err());
    assert!(check_hub("ws://:7979/device").is_err());
    assert!(check_hub("wss://h/device").is_err());
    assert!(check_hub(&format!("ws://{}", "h".repeat(HUB_MAX))).is_err());
}

// ---------------------------------------------------------------------------------------------
// The trial

fn set_up(n: Option<Net>) -> Setup {
    let b = boot(Loaded::None, n);
    Setup::new(&b, false)
}

fn wifi(ssid: &str, pass: &str) -> Command {
    Command::Wifi {
        ssid: ssid.into(),
        pass: pass.into(),
        hub: Some(HUB.into()),
    }
}

fn replies(a: &[Action]) -> Vec<String> {
    a.iter()
        .filter_map(|a| match a {
            Action::Reply(r) => Some(r.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn new_values_are_kept_only_once_they_join() {
    let mut s = set_up(None);
    assert!(s.not_set_up());
    let a = s.command(wifi("Home 5G", "correct horse"), 1_000);
    assert_eq!(a[0], Action::Join(net()));
    assert_eq!(replies(&a), ["SETUP|accepted|trying"]);
    assert!(s.trying() && !s.not_set_up());
    assert_eq!(s.kept(), None, "nothing kept while trying");
    // A disconnect that says nothing about the password does not end it.
    assert!(s.disconnected(8).is_empty());
    let a = s.wifi_up();
    assert_eq!(
        a,
        vec![
            Action::Save(net()),
            Action::WatchHub,
            Action::Reply("SETUP|joined".into())
        ]
    );
    assert_eq!(s.kept(), Some(&net()));
    assert!(!s.trying());
    // Later drops are not a trial's business.
    assert!(s.disconnected(15).is_empty());
    assert!(s.wifi_up().is_empty());
}

#[test]
fn a_wrong_password_puts_the_old_values_back() {
    let mut s = set_up(Some(net()));
    s.command(wifi("Home 5G", "wrong password"), 0);
    assert!(s.disconnected(15).is_empty());
    assert!(s.disconnected(202).is_empty());
    let a = s.disconnected(15);
    assert_eq!(
        a,
        vec![
            Action::Reply("SETUP|fail|wrong-password|reason=15".into()),
            Action::Join(net()),
            Action::Reply("SETUP|kept|old".into()),
        ]
    );
    assert_eq!(s.kept(), Some(&net()));
    assert!(!s.trying());
    assert!(s.status(Live::default()).contains("|last=wrong-password"));
}

#[test]
fn a_wrong_password_on_a_new_device_goes_back_to_set_me_up() {
    let mut s = set_up(None);
    s.command(wifi("Home 5G", "wrong password"), 0);
    s.disconnected(204);
    s.disconnected(204);
    let a = s.disconnected(204);
    assert_eq!(a[1], Action::Leave);
    assert_eq!(a[2], Action::Reply("SETUP|kept|none".into()));
    assert!(s.not_set_up());
    // And it is still recoverable over USB: the next try joins.
    s.command(wifi("Home 5G", "correct horse"), 10_000);
    s.wifi_up();
    assert_eq!(s.kept(), Some(&net()));
}

#[test]
fn a_network_that_is_not_there_and_a_join_that_never_comes() {
    let mut s = set_up(Some(net()));
    s.command(wifi("Elsewhere", "whatever123"), 0);
    s.disconnected(201);
    s.disconnected(210);
    let a = s.disconnected(201);
    assert_eq!(replies(&a)[0], "SETUP|fail|no-network|reason=201");
    s.command(wifi("Slow", "whatever123"), 5_000);
    assert_eq!(s.deadline(), Some(5_000 + TRIAL_MS));
    assert!(s.tick(5_000 + TRIAL_MS - 1).is_empty());
    s.disconnected(8);
    let a = s.tick(5_000 + TRIAL_MS);
    assert_eq!(replies(&a)[0], "SETUP|fail|timeout|reason=8");
    assert_eq!(s.joining(), Some(&net()));
}

#[test]
fn a_new_command_replaces_a_trial_under_way() {
    let mut s = set_up(None);
    s.command(wifi("First", "first-pass"), 0);
    s.disconnected(15);
    s.disconnected(15);
    s.command(wifi("Home 5G", "correct horse"), 100);
    // The counts start over with the new values.
    assert!(s.disconnected(15).is_empty());
    s.wifi_up();
    assert_eq!(s.kept(), Some(&net()));
}

#[test]
fn the_hub_alone_is_kept_at_once_and_needs_wifi() {
    let mut s = set_up(None);
    assert_eq!(
        replies(&s.command(Command::Hub(HUB.into()), 0)),
        ["SETUP|error|no-wifi"]
    );
    let mut s = set_up(Some(net()));
    let moved = "ws://192.0.2.99:7979/device";
    let a = s.command(Command::Hub(moved.into()), 0);
    let want = Net {
        hub: moved.into(),
        ..net()
    };
    assert_eq!(a[0], Action::Save(want.clone()));
    assert_eq!(a[1], Action::Join(want.clone()));
    assert_eq!(s.kept(), Some(&want));
    // Wi-Fi without a hub keeps the hub it has; none at all is refused.
    let a = s.command(
        Command::Wifi {
            ssid: "Home 5G".into(),
            pass: "correct horse".into(),
            hub: None,
        },
        0,
    );
    assert_eq!(a[0], Action::Join(want));
    let mut s = set_up(None);
    let a = s.command(
        Command::Wifi {
            ssid: "a".into(),
            pass: String::new(),
            hub: None,
        },
        0,
    );
    assert_eq!(replies(&a), ["SETUP|error|no-hub"]);
}

#[test]
fn clearing_forgets_the_values_only() {
    let mut s = set_up(Some(net()));
    let a = s.command(Command::Clear, 0);
    assert_eq!(a[0], Action::Clear);
    assert_eq!(a[1], Action::Leave);
    assert!(s.not_set_up());
}

#[test]
fn the_status_line_says_what_is_set_never_the_password() {
    let s = set_up(None);
    assert_eq!(
        s.status(Live::default()),
        "SETUP|status|state=not-set-up|ssid=|pass=none|hub=|source=none|baked=no|wifi=down|link=down|paired=no|last=none"
    );
    let b = boot(Loaded::None, Some(net()));
    let s = Setup::new(&b, true);
    let line = s.status(Live {
        wifi_up: true,
        link_open: true,
        paired: true,
    });
    assert_eq!(
        line,
        format!(
            "SETUP|status|state=joined|ssid={}|pass=set|hub={HUB}|source=build|baked=yes|wifi=up|link=open|paired=yes|last=none",
            hex(b"Home 5G")
        )
    );
    assert!(!line.contains("correct"));
    assert!(!line.contains(&hex(b"correct horse")));
    let mut open = set_up(Some(Net::new("Cafe", "", HUB).unwrap()));
    assert!(open.status(Live::default()).contains("|pass=open|"));
    open.command(wifi("x", "12345678"), 0);
    assert!(open.status(Live::default()).contains("state=trying"));
}

#[test]
fn scanned_networks_are_lines_with_the_name_in_hex() {
    assert_eq!(
        ap_line("a|b", -60, false),
        "SETUP|ap|ssid=617c62|rssi=-60|auth=password"
    );
    assert_eq!(
        ap_line("x", -90, true),
        "SETUP|ap|ssid=78|rssi=-90|auth=open"
    );
    assert_eq!(unhex("617c62").unwrap(), "a|b");
    assert_eq!(hex("é".as_bytes()), "c3a9");
}
