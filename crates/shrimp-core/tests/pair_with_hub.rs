//! The device's side (`shrimp_core::link`, what the firmware runs) against the hub's real link
//! and pairing core (`packages/hub/src/device-peer.ts`: `HubLinkSession`, `Pairing`, `Hub`)
//! over an in-memory transport: lines of JSON on a pipe, frames as base64url. Needs `bun` (the
//! dev shell has it) and `bun install` (the gate runs it first).
//!
//! The desk board's migration end to end: paired by hand (version 2), a window opens, it pairs
//! by its code and keeps its name, pins the hub, then connects with `NK` and a `hello` signed
//! over `h`. Then a wrong code, and a hub with another key.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;

use serde_json::{json, Value};
use shrimp_core::link::shrimp_link::{Kind, Link};
use shrimp_core::link::store::{self, Pin, Store};
use shrimp_core::link::{Attempt, Connect, Ending, Pair, PairShow, Plan};
use shrimp_core::protocol::{Hello, HubIntro, HubMessage};
use shrimp_core::sign_in::{decode_exact, from_base64url, to_base64url, Identity};

const SEED: [u8; 32] = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
    27, 28, 29, 30, 31, 32,
];

struct Peer {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<Value>,
    log: Vec<String>,
    events: Vec<Value>,
}

impl Peer {
    fn start() -> Peer {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
        let mut child = Command::new("bun")
            .arg("packages/hub/src/device-peer.ts")
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("bun: run the tests inside `nix develop` (the dev shell has bun)");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, lines) = channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        Peer {
            child,
            stdin,
            lines,
            log: Vec::new(),
            events: Vec::new(),
        }
    }

    fn send(&mut self, v: Value) {
        writeln!(self.stdin, "{v}").unwrap();
        self.stdin.flush().unwrap();
    }

    fn frame(&mut self, bytes: &[u8]) {
        self.send(json!({ "frame": to_base64url(bytes) }));
    }

    /// The next frame from the hub, or None when the hub closed the socket (or 5 s passed).
    fn next(&mut self) -> Option<Vec<u8>> {
        loop {
            let v = self.lines.recv_timeout(Duration::from_secs(5)).ok()?;
            if let Some(f) = v["frame"].as_str() {
                return from_base64url(f);
            }
            if v["closed"].as_bool() == Some(true) {
                return None;
            }
            self.note(v);
        }
    }

    /// Waits for the flow's report `kind` (the CLI's view).
    fn event(&mut self, kind: &str) -> Value {
        if let Some(e) = self.events.iter().find(|e| e["event"] == kind) {
            return e.clone();
        }
        loop {
            let v = self
                .lines
                .recv_timeout(Duration::from_secs(5))
                .unwrap_or_else(|_| panic!("no {kind} event; log: {:?}", self.log));
            let hit = v["event"] == kind;
            self.note(v.clone());
            if hit {
                return v;
            }
        }
    }

    fn note(&mut self, v: Value) {
        if let Some(l) = v["log"].as_str() {
            self.log.push(l.into());
        } else if v.get("event").is_some() {
            self.events.push(v);
        }
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// NVS as a map, holding what the desk board holds before #132.
#[derive(Default)]
struct Nvs(BTreeMap<String, Vec<u8>>);

impl Store for Nvs {
    type Error = ();
    fn get(&self, key: &str, buf: &mut [u8]) -> Result<Option<usize>, ()> {
        Ok(self.0.get(key).map(|v| {
            buf[..v.len()].copy_from_slice(v);
            v.len()
        }))
    }
    fn set(&mut self, key: &str, value: &[u8]) -> Result<(), ()> {
        self.0.insert(key.into(), value.to_vec());
        Ok(())
    }
    fn remove(&mut self, key: &str) -> Result<(), ()> {
        self.0.remove(key);
        Ok(())
    }
}

fn open_text(link: &mut Link, frame: &[u8]) -> String {
    let mut body = Vec::new();
    assert_eq!(link.open(frame, &mut body).unwrap(), Kind::Text);
    String::from_utf8(body).unwrap()
}

/// One pairing attempt: frame 1, the code shown, typed as `typed` (or right), to the outcome.
fn pair(peer: &mut Peer, typed: Option<&str>) -> (Ending, Option<Pin>) {
    peer.send(json!({ "open": true }));
    let (mut dev, f1) = Pair::start("shrimp-c6", "0.1.0+test").unwrap();
    peer.frame(&f1);
    let Some(f2) = peer.next() else {
        return (dev.closed(), None);
    };
    let step = dev.frame(&f2, &SEED);
    let Some(PairShow::Code { code, hub, .. }) = step.show else {
        panic!("no code: {step:?}")
    };
    assert_eq!(hub, "Test hub");
    peer.event("asking");
    let code = std::str::from_utf8(&code).unwrap().to_string();
    peer.send(json!({ "code": typed.unwrap_or(&code) }));
    loop {
        let Some(f) = peer.next() else {
            return (dev.closed(), None);
        };
        let step = dev.frame(&f, &SEED);
        if let Some(send) = step.send {
            peer.frame(&send);
        }
        if let Some(end) = step.end {
            return (end, step.pin);
        }
    }
}

/// The firmware's `hello`: the version the hub's `hub` message asks for, and (to a hub that
/// announced the lifeline) the running image's hash and order.
fn hello(key: &str, sig: &str, intro: &HubIntro) -> String {
    let mut h = Hello::new("shrimp-c6", "0.1.0+test");
    h.v = shrimp_core::protocol::hello_version(intro.v);
    h.touch = false;
    h.key = Some(key);
    h.sig = Some(sig);
    if intro.lifeline.is_some() {
        h.image = Some("5c".repeat(32));
        h.order = Some(0);
    }
    h.to_json()
}

/// `NK` with the pin; Ok(the first message after `hello`) or the ending.
fn connect(peer: &mut Peer, pin: &Pin) -> Result<HubMessage, Ending> {
    peer.send(json!({ "open": true }));
    let (c, f1) = Connect::start(pin).unwrap();
    peer.frame(&f1);
    let f2 = peer.next().ok_or(Ending::CantVerify)?;
    let mut done = c.finish(&f2, &SEED, hello)?;
    assert_eq!(done.hub_name, "Test hub");
    // This hub serves N and N−1 and keeps the lifeline: it reads `image` and `order`.
    assert!(done.lifeline);
    assert_eq!(shrimp_core::protocol::hello_version(done.hub_v), 3);
    peer.frame(&done.hello);
    let f = peer.next().ok_or(Ending::Lost)?;
    Ok(HubMessage::parse(&open_text(&mut done.link, &f)).unwrap())
}

#[test]
fn the_desk_board_pairs_by_its_code_keeps_its_name_and_connects_encrypted() {
    let mut peer = Peer::start();
    let ready = peer
        .lines
        .recv_timeout(Duration::from_secs(20))
        .expect("the peer started");
    let hub_id: [u8; 16] = decode_exact(ready["ready"]["hubId"].as_str().unwrap()).unwrap();
    let hub_key: [u8; 32] = decode_exact(ready["ready"]["hubKey"].as_str().unwrap()).unwrap();
    let me = Identity::from_seed(&SEED).unwrap();

    // Before: paired by hand (version 2), no pin in NVS.
    peer.send(json!({ "add": { "name": "desk", "key": me.public_base64url() } }));
    let mut nvs = Nvs::default();
    nvs.set(store::SEED, &SEED).unwrap();
    nvs.set(store::HUB_ID, &hub_id).unwrap();
    assert_eq!(store::load(&nvs), None);
    let mut plan = Plan::new(false);
    assert_eq!(plan.next(), Some(Attempt::Plain));

    // No window yet: a pair-mode link gets no answer.
    let (end, _) = pair(&mut peer, None);
    assert_eq!(end, Ending::NoWindow);

    // `device pair`: the window opens, the hub tells version 2 devices, the board asks to pair.
    peer.send(json!({ "window": true }));
    assert!(plan.notice(true, 0));
    assert_eq!(plan.next(), Some(Attempt::Pair));

    // A wrong code first: pake-fail, nothing pinned, the identity never sent.
    let (end, pin) = pair(&mut peer, Some("000000"));
    assert_eq!((end, pin), (Ending::Failed, None));
    let wrong = peer.event("wrong-code");
    assert_eq!(wrong["failures"], 1);
    assert!(peer.events.iter().all(|e| e["event"] != "matched"));
    plan.ended(Attempt::Pair, Ending::Failed, 0);
    assert_eq!(plan.next(), Some(Attempt::Pair));

    // The right code: paired under its old name, the hub's key pinned.
    let (end, pin) = pair(&mut peer, None);
    assert_eq!(end, Ending::Paired);
    let pin = pin.unwrap();
    assert_eq!(
        (pin.hub_id, pin.key, pin.name.as_str()),
        (hub_id, hub_key, "Test hub")
    );
    assert_eq!(peer.event("paired")["name"], "desk");
    store::save(&mut nvs, &pin).unwrap();
    assert_eq!(
        nvs.0.get(store::HUB_ID).map(Vec::as_slice),
        Some(&hub_id[..]),
        "the old binding stays"
    );
    assert_eq!(
        plan.ended(Attempt::Pair, Ending::Paired, 0).attempt,
        Some(Attempt::Connect)
    );

    // From now on: NK to the pinned hub, hello signed over h, welcome inside the channel.
    let pin = store::load(&nvs).unwrap();
    let first = connect(&mut peer, &pin).unwrap();
    assert!(
        matches!(first, HubMessage::Welcome { v: 3, .. }),
        "{first:?}"
    );
    assert!(
        peer.log
            .iter()
            .any(|l| l.contains("device desk (") && l.contains("encrypted)")),
        "{:?}",
        peer.log
    );
}

#[test]
fn a_hub_with_another_key_cannot_be_verified() {
    let mut peer = Peer::start();
    let ready = peer
        .lines
        .recv_timeout(Duration::from_secs(20))
        .expect("the peer started");
    let hub_id: [u8; 16] = decode_exact(ready["ready"]["hubId"].as_str().unwrap()).unwrap();
    let me = Identity::from_seed(&SEED).unwrap();
    peer.send(json!({ "add": { "name": "desk", "key": me.public_base64url() } }));
    // A pin with the right id and another key (the hub's config dir was replaced, or someone
    // in the middle): no frame 2, the hub closes. "Can't verify the hub", never version 2.
    let pin = Pin {
        hub_id,
        key: [42; 32],
        name: "Test hub".into(),
    };
    assert_eq!(connect(&mut peer, &pin).unwrap_err(), Ending::CantVerify);
    let mut plan = Plan::new(true);
    let next = plan.ended(Attempt::Connect, Ending::CantVerify, 0);
    assert_eq!(next.attempt, Some(Attempt::Connect));
}
