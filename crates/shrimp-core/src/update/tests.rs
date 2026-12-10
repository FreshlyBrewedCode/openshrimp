use super::*;
use alloc::vec;
use ed25519_dalek::SigningKey;
use shrimp_manifest::Manifest;

/// The slot as a byte vector. `finish` checks what ESP-IDF's `esp_ota_end` checks last: the
/// image's appended SHA-256 over everything before it (a truncated image fails there).
#[derive(Default)]
struct FakeFlash {
    slot: u32,
    data: Vec<u8>,
    begun: Option<u32>,
    finished: bool,
    aborted: bool,
    fail_write_at: Option<usize>,
}

impl Flash for &mut FakeFlash {
    fn slot_size(&self) -> u32 {
        self.slot
    }
    fn begin(&mut self, size: u32) -> Result<(), Reason> {
        self.begun = Some(size);
        self.data.clear();
        Ok(())
    }
    fn write(&mut self, data: &[u8]) -> Result<(), Reason> {
        if self.fail_write_at.is_some_and(|at| self.data.len() >= at) {
            return Err(Reason::Write);
        }
        self.data.extend_from_slice(data);
        Ok(())
    }
    fn finish(&mut self) -> Result<(), Reason> {
        let n = self.data.len();
        if n < 32 || Sha256::digest(&self.data[..n - 32]).as_slice() != &self.data[n - 32..] {
            return Err(Reason::Image);
        }
        self.finished = true;
        Ok(())
    }
    fn abort(&mut self) {
        self.aborted = true;
    }
}

fn flash() -> FakeFlash {
    FakeFlash {
        slot: 0x700000,
        ..Default::default()
    }
}

/// An image for `version`, `len` bytes, its last 32 the SHA-256 of the rest (as ESP-IDF's).
fn image(version: &str, len: usize) -> Vec<u8> {
    let mut b: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
    b[0] = 0xE9;
    b[12..14].copy_from_slice(&CHIP_C6.to_le_bytes());
    let d = &mut b[32..32 + 256];
    d.fill(0);
    d[0..4].copy_from_slice(&0xABCD_5432u32.to_le_bytes());
    d[16..16 + version.len()].copy_from_slice(version.as_bytes());
    d[48..48 + PROJECT.len()].copy_from_slice(PROJECT.as_bytes());
    let h = Sha256::digest(&b[..len - 32]);
    b[len - 32..].copy_from_slice(&h);
    b
}

fn release_key() -> SigningKey {
    SigningKey::from_bytes(&[0x40; 32])
}
fn owner_key() -> SigningKey {
    SigningKey::from_bytes(&[0x60; 32])
}
fn stranger_key() -> SigningKey {
    SigningKey::from_bytes(&[0x66; 32])
}

struct M<'a> {
    version: &'a str,
    replaces: &'a str,
    board: &'a str,
    layout: &'a str,
    chip: u16,
    epoch: u16,
}

fn m(version: &str) -> M<'_> {
    M {
        version,
        replaces: "",
        board: BOARD_C6,
        layout: LAYOUT,
        chip: CHIP_C6,
        epoch: 1,
    }
}

/// The manifest of `img` with `fields`, signed by `key` (None: unsigned).
fn manifest(img: &[u8], f: &M, key: Option<&SigningKey>) -> Vec<u8> {
    let mut man = Manifest {
        name: PROJECT,
        version: f.version,
        replaces: f.replaces,
        board: f.board,
        layout: f.layout,
        chip: f.chip,
        epoch: f.epoch,
        size: img.len() as u32,
        sha256: Sha256::digest(img).into(),
        key_id: [0; 8],
        signature: [0; 64],
    };
    match key {
        Some(k) => man.sign(k).unwrap().to_vec(),
        None => man.encode().unwrap().to_vec(),
    }
}

fn offer(manifest: Vec<u8>) -> Offer {
    Offer {
        id: 7,
        manifest,
        chunk: 4096,
        origin: Origin::Owner,
        downgrade: false,
    }
}

fn keys() -> TrustedKeys<'static> {
    // The "release key" of the tests is compiled in here the way the firmware compiles its own.
    static KEYS: std::sync::OnceLock<[[u8; 32]; 1]> = std::sync::OnceLock::new();
    let release = KEYS.get_or_init(|| [*release_key().verifying_key().as_bytes()]);
    TrustedKeys {
        release,
        revoked: &[],
        owner: vec![*owner_key().verifying_key().as_bytes()],
    }
}

fn ctx<'a>(keys: &'a TrustedKeys<'a>) -> Ctx<'a> {
    Ctx {
        running: "0.1.0+aaaaaaa",
        proven: true,
        chip_id: CHIP_C6,
        board: BOARD_C6,
        layout: LAYOUT,
        usb: true,
        battery_percent: Some(100),
        floor: 1,
        dev_mode: false,
        hub: HubRole::Home,
        keys,
    }
}

fn frame(id: u32, offset: u32, data: &[u8]) -> Vec<u8> {
    let mut f = vec![CHUNK_FRAME];
    f.extend_from_slice(&id.to_le_bytes());
    f.extend_from_slice(&offset.to_le_bytes());
    f.extend_from_slice(data);
    f
}

/// Plays the hub: answers each pull with what it asks for.
fn serve(r: &mut Receiver<&mut FakeFlash>, img: &[u8], first: Out) -> Out {
    let mut out = first;
    let mut sent = 0u32;
    loop {
        match out {
            Out::Pull { offset, credit, .. } => {
                let end = (offset + credit * 4096).min(img.len() as u32);
                let mut at = sent.max(offset);
                let mut last = Out::None;
                while at < end {
                    let n = 4096.min(img.len() as u32 - at);
                    let o = r.chunk(&frame(7, at, &img[at as usize..(at + n) as usize]), CHIP_C6);
                    at += n;
                    if o != Out::None {
                        last = o;
                    }
                }
                sent = sent.max(at);
                if last == Out::None {
                    return Out::None; // nothing more to send: the image ran out
                }
                out = last;
            }
            Out::Verifying { .. } => return r.verify(),
            other => return other,
        }
    }
}

fn refused(o: &Offer, c: &Ctx) -> Option<Reason> {
    let mut f = flash();
    match Receiver::start(o, c, &mut f) {
        Err(Out::Refused { reason, .. }) => {
            assert!(f.begun.is_none(), "nothing written for a refusal");
            Some(reason)
        }
        _ => None,
    }
}

#[test]
fn an_owner_signed_image_is_pulled_written_hashed_and_made_bootable() {
    let img = image("0.1.1+bbbbbbb", 20 * 4096 + 123);
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key())));
    let k = keys();
    let mut f = flash();
    let (mut r, first) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    assert_eq!(r.accepted.signer, Signer::Owner);
    assert_eq!(serve(&mut r, &img, first), Out::Done { id: 7 });
    drop(r);
    assert_eq!(f.data, img);
    assert!(f.finished && !f.aborted);
}

#[test]
fn a_release_signed_image_installs_by_the_owners_command() {
    let img = image("0.1.1+bbbbbbb", 6 * 4096);
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&release_key())));
    let k = keys();
    let mut f = flash();
    let (r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    assert_eq!(r.accepted.signer, Signer::Release);
}

#[test]
fn a_signature_by_a_key_it_does_not_trust_or_a_changed_manifest_is_refused() {
    let img = image("0.1.1+bbbbbbb", 6 * 4096);
    let k = keys();
    let c = ctx(&k);
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&stranger_key())));
    assert_eq!(refused(&o, &c), Some(Reason::Signature));
    let mut changed = manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key()));
    changed[150] ^= 1; // the size
    assert_eq!(refused(&offer(changed), &c), Some(Reason::Signature));
    let mut not_one = manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key()));
    not_one[0] = b'X';
    assert_eq!(refused(&offer(not_one), &c), Some(Reason::Manifest));
    assert_eq!(refused(&offer(vec![0; 10]), &c), Some(Reason::Manifest));
    // A revoked release key, even with a good signature.
    let revoked = [shrimp_manifest::key_id(
        release_key().verifying_key().as_bytes(),
    )];
    let k2 = TrustedKeys {
        revoked: &revoked,
        ..keys()
    };
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&release_key())));
    assert_eq!(refused(&o, &ctx(&k2)), Some(Reason::Signature));
}

#[test]
fn the_wrong_hash_is_caught_before_the_slot_becomes_bootable() {
    let img = image("0.1.1+bbbbbbb", 6 * 4096);
    let mut other = img.clone();
    other[5000] ^= 1;
    // Signed for `img`, but the hub sends `other`.
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key())));
    let k = keys();
    let mut f = flash();
    let (mut r, first) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    assert_eq!(
        serve(&mut r, &other, first),
        Out::Failed {
            id: 7,
            reason: Reason::Hash
        }
    );
    drop(r);
    assert!(f.aborted && !f.finished);
}

#[test]
fn a_truncated_image_never_becomes_bootable() {
    let img = image("0.1.1+bbbbbbb", 6 * 4096);
    let k = keys();
    // The manifest promises the whole image; the hub has only part of it: no `done`.
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key())));
    let mut f = flash();
    let (mut r, first) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    assert_eq!(serve(&mut r, &img[..5 * 4096], first), Out::None);
    assert!(!r.over());
    drop(r);
    assert!(!f.finished);
    // Signed as truncated (the hash matches): ESP-IDF's own check refuses it.
    let cut = &img[..5 * 4096];
    let o = offer(manifest(cut, &m("0.1.1+bbbbbbb"), Some(&owner_key())));
    let mut g = flash();
    let (mut r, first) = Receiver::start(&o, &ctx(&k), &mut g).unwrap();
    assert_eq!(
        serve(&mut r, cut, first),
        Out::Failed {
            id: 7,
            reason: Reason::Image
        }
    );
    drop(r);
    assert!(!g.finished);
}

#[test]
fn a_manifest_for_another_board_chip_or_layout_is_refused() {
    let img = image("0.1.1+bbbbbbb", 6 * 4096);
    let k = keys();
    let c = ctx(&k);
    let sign = |f: M| offer(manifest(&img, &f, Some(&owner_key())));
    assert_eq!(
        refused(
            &sign(M {
                board: "s3-amoled-2.16",
                ..m("0.1.1+bbbbbbb")
            }),
            &c
        ),
        Some(Reason::Board)
    );
    assert_eq!(
        refused(
            &sign(M {
                chip: 9,
                ..m("0.1.1+bbbbbbb")
            }),
            &c
        ),
        Some(Reason::Board)
    );
    assert_eq!(
        refused(
            &sign(M {
                layout: "ota-5m-v2",
                ..m("0.1.1+bbbbbbb")
            }),
            &c
        ),
        Some(Reason::Layout)
    );
    // The factory table: no second slot.
    let mut f = flash();
    f.slot = 0;
    let o = sign(m("0.1.1+bbbbbbb"));
    assert!(matches!(
        Receiver::start(&o, &c, &mut f),
        Err(Out::Refused {
            reason: Reason::Slot,
            ..
        })
    ));
}

#[test]
fn versions_the_floor_and_what_it_may_replace() {
    let k = keys();
    let c = ctx(&k);
    let img = |v: &str| image(v, 6 * 4096);
    let signed = |v: &str, f: M| {
        let i = img(v);
        offer(manifest(&i, &f, Some(&owner_key())))
    };
    // The same version.
    assert_eq!(
        refused(&signed("0.1.0+aaaaaaa", m("0.1.0+aaaaaaa")), &c),
        Some(Reason::Same)
    );
    // Older: only with the owner's --allow-downgrade, by command, from the home hub.
    let old = signed("0.0.9+0000000", m("0.0.9+0000000"));
    assert_eq!(refused(&old, &c), Some(Reason::Version));
    let allowed = Offer {
        downgrade: true,
        ..old.clone()
    };
    assert_eq!(refused(&allowed, &c), None);
    let auto = Offer {
        origin: Origin::Auto,
        ..allowed.clone()
    };
    assert_eq!(refused(&auto, &c), Some(Reason::Version));
    // Below the floor: never, not even with --allow-downgrade.
    let low = Offer {
        downgrade: true,
        ..signed(
            "0.0.9+0000000",
            M {
                epoch: 0,
                ..m("0.0.9+0000000")
            },
        )
    };
    assert_eq!(refused(&low, &c), Some(Reason::Epoch));
    // It may replace 0.2.0 and later only (it needs what 0.2.0 brought).
    let needs = signed(
        "0.3.0+ccccccc",
        M {
            replaces: "0.2.0",
            ..m("0.3.0+ccccccc")
        },
    );
    assert_eq!(refused(&needs, &c), Some(Reason::Replaces));
    let newer = Ctx {
        running: "0.2.1+ddddddd",
        ..ctx(&k)
    };
    assert_eq!(refused(&needs, &newer), None);
}

#[test]
fn unsigned_only_in_developer_mode_by_the_owners_command() {
    let img = image("0.1.1+bbbbbbb", 6 * 4096);
    let k = keys();
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), None));
    assert_eq!(refused(&o, &ctx(&k)), Some(Reason::Unsigned));
    let dev = Ctx {
        dev_mode: true,
        ..ctx(&k)
    };
    assert_eq!(refused(&o, &dev), None);
    let auto = Offer {
        origin: Origin::Auto,
        ..o.clone()
    };
    assert_eq!(refused(&auto, &dev), Some(Reason::Unsigned));
}

#[test]
fn the_rest_of_the_offers_checks() {
    let img = image("0.1.1+bbbbbbb", 6 * 4096);
    let k = keys();
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key())));
    let pending = Ctx {
        proven: false,
        ..ctx(&k)
    };
    assert_eq!(refused(&o, &pending), Some(Reason::Pending));
    let low = Ctx {
        usb: false,
        battery_percent: Some(12),
        ..ctx(&k)
    };
    assert_eq!(refused(&o, &low), Some(Reason::Battery));
    let guest = Ctx {
        hub: HubRole::Guest,
        ..ctx(&k)
    };
    assert_eq!(refused(&o, &guest), Some(Reason::Approval));
    let mut f = flash();
    f.slot = 4096;
    assert!(matches!(
        Receiver::start(&o, &ctx(&k), &mut f),
        Err(Out::Refused {
            reason: Reason::Size,
            ..
        })
    ));
}

#[test]
fn the_header_must_name_the_manifests_version() {
    // The manifest says 0.1.1, the image inside says 0.1.2: never written.
    let img = image("0.1.2+bbbbbbb", 6 * 4096);
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key())));
    let k = keys();
    let mut f = flash();
    let (mut r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    assert_eq!(
        r.chunk(&frame(7, 0, &img[..4096]), CHIP_C6),
        Out::Failed {
            id: 7,
            reason: Reason::Header
        }
    );
    drop(r);
    assert!(f.begun.is_none());
}

#[test]
fn a_dropped_link_resumes_another_offer_is_busy_cancel_aborts() {
    let img = image("0.1.1+bbbbbbb", 10 * 4096);
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key())));
    let k = keys();
    let mut f = flash();
    let (mut r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    for i in 0..3u32 {
        r.chunk(
            &frame(
                7,
                i * 4096,
                &img[(i * 4096) as usize..((i + 1) * 4096) as usize],
            ),
            CHIP_C6,
        );
    }
    let again = r.offered_again(&o);
    assert_eq!(
        again,
        Out::Pull {
            id: 7,
            offset: 3 * 4096,
            credit: WINDOW
        }
    );
    let other = Offer { id: 8, ..o.clone() };
    assert_eq!(
        r.offered_again(&other),
        Out::Refused {
            id: 8,
            reason: Reason::Busy
        }
    );
    assert_eq!(r.chunk(&frame(7, 0, &img[..4096]), CHIP_C6), Out::None);
    assert_eq!(serve(&mut r, &img, again), Out::Done { id: 7 });
    let img2 = image("0.1.1+bbbbbbb", 6 * 4096);
    let o2 = offer(manifest(&img2, &m("0.1.1+bbbbbbb"), Some(&owner_key())));
    let mut g = flash();
    let (mut r2, _) = Receiver::start(&o2, &ctx(&k), &mut g).unwrap();
    r2.chunk(&frame(7, 0, &img2[..4096]), CHIP_C6);
    assert_eq!(
        r2.cancel(7),
        Out::Failed {
            id: 7,
            reason: Reason::Cancelled
        }
    );
    drop(r2);
    assert!(g.aborted);
}

#[test]
fn a_write_that_fails_ends_it() {
    let img = image("0.1.1+bbbbbbb", 6 * 4096);
    let o = offer(manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key())));
    let k = keys();
    let mut f = flash();
    f.fail_write_at = Some(2 * 4096);
    let (mut r, first) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    assert_eq!(
        serve(&mut r, &img, first),
        Out::Failed {
            id: 7,
            reason: Reason::Write
        }
    );
}

#[test]
fn the_policy_table() {
    use Decision::*;
    use HubRole::*;
    use Signer::*;
    // (signer, origin, hub, developer mode, downgrade) → decision: ADR 0015's matrix.
    let rows: &[(Signer, Origin, HubRole, bool, bool, Decision)] = &[
        (Release, Origin::Owner, Home, false, false, Install),
        (Release, Origin::Auto, Home, false, false, Ask),
        (Release, Origin::Owner, Guest, false, false, Ask),
        (Release, Origin::Auto, Guest, false, false, Ask),
        (Signer::Owner, Origin::Owner, Home, false, false, Install),
        (Signer::Owner, Origin::Auto, Home, false, false, Ask),
        (Signer::Owner, Origin::Owner, Guest, false, false, Ask),
        (
            Unsigned,
            Origin::Owner,
            Home,
            false,
            false,
            Refuse(Reason::Unsigned),
        ),
        (Unsigned, Origin::Owner, Home, true, false, Install),
        (
            Unsigned,
            Origin::Auto,
            Home,
            true,
            false,
            Refuse(Reason::Unsigned),
        ),
        (
            Unsigned,
            Origin::Owner,
            Guest,
            true,
            false,
            Refuse(Reason::Unsigned),
        ),
        // Downgrades: the owner's command on the home hub only.
        (Release, Origin::Owner, Home, false, true, Install),
        (
            Release,
            Origin::Auto,
            Home,
            false,
            true,
            Refuse(Reason::Version),
        ),
        (
            Signer::Owner,
            Origin::Owner,
            Guest,
            false,
            true,
            Refuse(Reason::Version),
        ),
        (Unsigned, Origin::Owner, Home, true, true, Install),
    ];
    for &(s, o, h, dev, down, want) in rows {
        assert_eq!(
            decide(s, o, h, dev, down),
            want,
            "{s:?} {o:?} {h:?} dev={dev} down={down}"
        );
    }
}

#[test]
fn the_owner_keys_record() {
    let mut k = TrustedKeys::default();
    assert!(k.add_owner([1; 32]));
    assert!(k.add_owner([2; 32]));
    assert!(k.add_owner([2; 32])); // already there
    let b = k.encode_owner();
    assert_eq!(b.len(), 2 + 64);
    assert_eq!(TrustedKeys::decode_owner(&b), vec![[1; 32], [2; 32]]);
    // A record that does not read is no keys (never half of one).
    assert!(TrustedKeys::decode_owner(&b[..b.len() - 1]).is_empty());
    assert!(TrustedKeys::decode_owner(&[2, 0]).is_empty());
    assert!(k.add_owner([3; 32]) && k.add_owner([4; 32]));
    assert!(!k.add_owner([5; 32]), "four at most");
    assert!(k.remove_owner(&shrimp_manifest::key_id(&[1; 32])));
    assert!(!k.remove_owner(&shrimp_manifest::key_id(&[1; 32])));
    assert_eq!(k.owner.len(), 3);
}

#[test]
fn a_new_image_proves_itself_with_safe_modes_functions() {
    use crate::boot::{HEALTHY_MS, PROOF_MS};
    let mut p = Proof::new(true);
    assert_eq!(p.check(1, 5_000, false), None);
    p.welcomed(false, true); // clear text proves nothing
    assert_eq!(p.check(1, HEALTHY_MS, false), None);
    p.welcomed(true, true);
    // Healthy needs a frame and 60 s: the proof lands between 60 and 120 s.
    assert_eq!(p.check(0, HEALTHY_MS, false), None);
    assert_eq!(p.check(1, HEALTHY_MS - 1, false), None);
    assert_eq!(p.check(1, HEALTHY_MS, false), Some(Verdict::Valid));
    assert!(!p.pending());
    assert_eq!(p.check(1, PROOF_MS, false), None);
    // Never reached: rolled back at 120 s.
    let mut q = Proof::new(true);
    assert_eq!(q.check(5, PROOF_MS - 1, false), None);
    assert_eq!(
        q.check(5, PROOF_MS, false),
        Some(Verdict::Invalid(Reason::Timeout))
    );
    // Safe mode never marks an image valid.
    let mut s = Proof::new(true);
    s.welcomed(true, true);
    assert_eq!(s.check(9, HEALTHY_MS, true), None);
    assert_eq!(
        s.check(9, PROOF_MS, true),
        Some(Verdict::Invalid(Reason::Timeout))
    );
    // Not pending: nothing to prove.
    let mut n = Proof::new(false);
    assert_eq!(n.check(9, PROOF_MS * 2, false), None);
}

#[test]
fn the_messages_and_the_report() {
    assert_eq!(
        Out::Refused {
            id: 7,
            reason: Reason::Signature
        }
        .to_json()
        .unwrap(),
        r#"{"t":"update-state","id":7,"state":"refused","reason":"signature"}"#
    );
    for (r, n) in REASONS {
        assert_eq!(Reason::from_name(n), Some(r));
    }
    assert_eq!(report_at_boot("0.1.0+a", None, None), None);
    assert_eq!(
        report_at_boot("0.1.1+b", Some("0.1.1+b"), None),
        Some(Report::Proven {
            firmware: "0.1.1+b".into()
        })
    );
    assert_eq!(
        report_at_boot("0.1.0+a", Some("0.1.1+b"), None),
        Some(Report::RolledBack {
            tried: "0.1.1+b".into(),
            reason: Reason::Reset
        })
    );
    assert_eq!(report_at_boot("0.1.0+a", Some("\"}junk"), None), None);
}

#[test]
fn the_offer_parses_as_the_protocol_writes_it() {
    use crate::protocol::HubMessage;
    let img = image("0.1.1+bbbbbbb", 6 * 4096);
    let man = manifest(&img, &m("0.1.1+bbbbbbb"), Some(&owner_key()));
    let b64 = crate::sign_in::to_base64url(&man);
    let json = format!(
        r#"{{"t":"update","id":4294967295,"manifest":"{b64}","chunk":4096,"origin":"auto","downgrade":true}}"#
    );
    assert_eq!(
        HubMessage::parse(&json).unwrap(),
        HubMessage::Update(Offer {
            id: u32::MAX,
            manifest: man,
            chunk: 4096,
            origin: Origin::Auto,
            downgrade: true,
        })
    );
    assert_eq!(
        HubMessage::parse(r#"{"t":"update-cancel","id":7}"#).unwrap(),
        HubMessage::UpdateCancel { id: 7 }
    );
    // Not base64url, or an origin this core does not know: an unknown message.
    let bad = r#"{"t":"update","id":1,"manifest":"***","chunk":4096,"origin":"owner"}"#;
    assert_eq!(HubMessage::parse(bad).unwrap(), HubMessage::Unknown);
    let other = r#"{"t":"update","id":1,"manifest":"AAAA","chunk":4096,"origin":"later"}"#;
    assert_eq!(HubMessage::parse(other).unwrap(), HubMessage::Unknown);
}
