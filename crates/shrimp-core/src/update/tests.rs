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

/// An image of `len` bytes (`seed` makes different images), its last 32 the SHA-256 of the rest
/// (as ESP-IDF's). The app description names the project and no version.
fn image_of(seed: u8, len: usize, chip: u16) -> Vec<u8> {
    let mut b: Vec<u8> = (0..len)
        .map(|i| ((i % 251) as u8).wrapping_add(seed))
        .collect();
    b[0] = 0xE9;
    b[12..14].copy_from_slice(&chip.to_le_bytes());
    let d = &mut b[32..32 + 256];
    d.fill(0);
    d[0..4].copy_from_slice(&0xABCD_5432u32.to_le_bytes());
    d[48..48 + PROJECT.len()].copy_from_slice(PROJECT.as_bytes());
    let h = Sha256::digest(&b[..len - 32]);
    b[len - 32..].copy_from_slice(&h);
    b
}

fn image(len: usize) -> Vec<u8> {
    image_of(0, len, CHIP_C6)
}

fn release_key() -> SigningKey {
    SigningKey::from_bytes(&[0x40; 32])
}
fn hub_key() -> SigningKey {
    SigningKey::from_bytes(&[0x60; 32])
}
fn stranger_key() -> SigningKey {
    SigningKey::from_bytes(&[0x66; 32])
}

/// The manifest's fields a test changes.
#[derive(Clone, Copy)]
struct M<'a> {
    order: u32,
    min_order: u32,
    floor: u32,
    board: &'a str,
    layout: &'a str,
    chip: u16,
}

/// Newer than what runs ([`ctx`]: order 30, floor 20).
fn m() -> M<'static> {
    M {
        order: 31,
        min_order: 0,
        floor: 20,
        board: BOARD_C6,
        layout: LAYOUT,
        chip: CHIP_C6,
    }
}

/// The manifest of `img` with `f`, signed by `key` (None: a draft, zeros for the signature).
fn manifest(img: &[u8], f: M, key: Option<&SigningKey>) -> Vec<u8> {
    let mut man = Manifest {
        name: PROJECT,
        version: "0.3.1",
        order: f.order,
        min_order: f.min_order,
        floor: f.floor,
        protocol: 3,
        chip: f.chip,
        board: f.board,
        layout: f.layout,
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
        origin: Origin::Owner,
    }
}

fn keys() -> TrustedKeys<'static> {
    // The "release key" of the tests is compiled in here the way the firmware compiles its own.
    static KEYS: std::sync::OnceLock<[[u8; 32]; 1]> = std::sync::OnceLock::new();
    let release = KEYS.get_or_init(|| [*release_key().verifying_key().as_bytes()]);
    TrustedKeys {
        release,
        revoked: &[],
        hub: Some(*hub_key().verifying_key().as_bytes()),
    }
}

fn ctx<'a>(keys: &'a TrustedKeys<'a>) -> Ctx<'a> {
    Ctx {
        running: Running {
            order: 30,
            sha256: [0x11; 32],
        },
        proven: true,
        chip: CHIP_C6,
        board: BOARD_C6,
        layout: LAYOUT,
        floor: 20,
        usb: true,
        battery_percent: Some(100),
        hub: HubRole::Own,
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

/// Plays the hub: answers each pull with what it asks for (4096-byte chunks), each chunk once.
fn serve(r: &mut Receiver<&mut FakeFlash>, img: &[u8], first: Out) -> Out {
    let mut out = first;
    let mut sent = 0u32;
    loop {
        match out {
            Out::Pull { offset, credit, .. } => {
                let end = (offset + credit * CHUNK_MAX).min(img.len() as u32);
                let mut at = sent.max(offset);
                let mut last = Out::None;
                while at < end {
                    let n = CHUNK_MAX.min(img.len() as u32 - at);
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
    refused_with(o, c, flash())
}

fn refused_with(o: &Offer, c: &Ctx, mut f: FakeFlash) -> Option<Reason> {
    match Receiver::start(o, c, &mut f) {
        Err(Out::Refused { reason, id }) => {
            assert_eq!(id, o.id);
            assert!(f.begun.is_none(), "nothing written for a refusal");
            Some(reason)
        }
        _ => None,
    }
}

#[test]
fn a_hub_signed_image_is_pulled_written_hashed_and_made_bootable() {
    let img = image(20 * 4096 + 123);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let k = keys();
    let mut f = flash();
    let (mut r, first) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    assert_eq!(
        first,
        Out::Pull {
            id: 7,
            offset: 0,
            credit: WINDOW
        }
    );
    assert_eq!(r.accepted.signer, Signer::Hub);
    assert_eq!(r.accepted.manifest, o.manifest);
    assert_eq!((r.accepted.order, r.accepted.floor), (31, 20));
    assert_eq!(serve(&mut r, &img, first), Out::Done { id: 7 });
    assert_eq!(r.percent(), 100);
    drop(r);
    assert_eq!(f.data, img);
    assert!(f.finished && !f.aborted);
}

#[test]
fn the_device_pulls_eight_and_asks_again_after_every_four() {
    let img = image(20 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let k = keys();
    let mut f = flash();
    let (mut r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    let mut outs = Vec::new();
    for i in 0..8u32 {
        let at = (i * 4096) as usize;
        outs.push(r.chunk(&frame(7, i * 4096, &img[at..at + 4096]), CHIP_C6));
    }
    let pull = |offset| Out::Pull {
        id: 7,
        offset,
        credit: WINDOW,
    };
    assert_eq!(outs[3], pull(4 * 4096));
    assert_eq!(outs[7], pull(8 * 4096));
    assert!(outs
        .iter()
        .enumerate()
        .all(|(i, o)| i == 3 || i == 7 || *o == Out::None));
    // A chunk larger than 4096 bytes ends it.
    let big = &img[8 * 4096..8 * 4096 + 4097];
    assert_eq!(
        r.chunk(&frame(7, 8 * 4096, big), CHIP_C6),
        Out::Failed {
            id: 7,
            reason: Reason::Size
        }
    );
}

#[test]
fn a_release_signed_image_installs_when_the_owner_asked() {
    let img = image(6 * 4096);
    let k = keys();
    for origin in [Origin::Owner, Origin::Approved] {
        let o = Offer {
            origin,
            ..offer(manifest(&img, m(), Some(&release_key())))
        };
        let mut f = flash();
        let (r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
        assert_eq!(r.accepted.signer, Signer::Release);
    }
}

#[test]
fn nothing_unsigned_and_nothing_a_key_it_does_not_trust_signed() {
    let img = image(6 * 4096);
    let k = keys();
    let c = ctx(&k);
    // No signature: refused, also by the owner's command. There is no developer mode.
    let draft = offer(manifest(&img, m(), None));
    assert_eq!(refused(&draft, &c), Some(Reason::Signature));
    // Someone else's key.
    let o = offer(manifest(&img, m(), Some(&stranger_key())));
    assert_eq!(refused(&o, &c), Some(Reason::Signature));
    // A byte changed after signing.
    let mut changed = manifest(&img, m(), Some(&hub_key()));
    changed[128] ^= 1; // the size
    assert_eq!(refused(&offer(changed), &c), Some(Reason::Signature));
    // Not a manifest.
    let mut not_one = manifest(&img, m(), Some(&hub_key()));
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
    let o = offer(manifest(&img, m(), Some(&release_key())));
    assert_eq!(refused(&o, &ctx(&k2)), Some(Reason::Signature));
    // A device that trusts no hub key yet: the hub's signature counts for nothing.
    let k3 = TrustedKeys {
        hub: None,
        ..keys()
    };
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    assert_eq!(refused(&o, &ctx(&k3)), Some(Reason::Signature));
    // A manifest that is not ShrimpOS's, or whose floor is above its own order.
    let wrong_floor = offer(manifest(&img, M { floor: 32, ..m() }, Some(&hub_key())));
    assert_eq!(refused(&wrong_floor, &c), Some(Reason::Manifest));
}

#[test]
fn the_wrong_hash_is_caught_before_the_slot_becomes_bootable() {
    let img = image(6 * 4096);
    let mut other = img.clone();
    other[5000] ^= 1;
    // Signed for `img`, but the hub sends `other`.
    let o = offer(manifest(&img, m(), Some(&hub_key())));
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
    let img = image(6 * 4096);
    let k = keys();
    // The manifest promises the whole image; the hub has only part of it: no `done`.
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let mut f = flash();
    let (mut r, first) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    assert_eq!(serve(&mut r, &img[..5 * 4096], first), Out::None);
    assert!(!r.over());
    drop(r);
    assert!(!f.finished);
    // Signed as truncated (the hash matches): the flash's own check refuses it.
    let cut = &img[..5 * 4096];
    let o = offer(manifest(cut, m(), Some(&hub_key())));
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
    let img = image(6 * 4096);
    let k = keys();
    let c = ctx(&k);
    let sign = |f: M| offer(manifest(&img, f, Some(&hub_key())));
    let board = sign(M {
        board: "s3-amoled-2.16",
        ..m()
    });
    assert_eq!(refused(&board, &c), Some(Reason::Board));
    let chip = sign(M {
        chip: CHIP_S3,
        ..m()
    });
    assert_eq!(refused(&chip, &c), Some(Reason::Chip));
    let layout = sign(M {
        layout: "ota-5m-v2",
        ..m()
    });
    assert_eq!(refused(&layout, &c), Some(Reason::Layout));
    // The factory layout: no second slot.
    let f = FakeFlash { slot: 0, ..flash() };
    assert_eq!(refused_with(&sign(m()), &c, f), Some(Reason::Slot));
}

#[test]
fn the_header_must_be_shrimpos_for_this_chip() {
    // Signed and hashed, but the image inside is for the S3: never written.
    let img = image_of(0, 6 * 4096, CHIP_S3);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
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
    // Another project's image.
    let mut other = image(6 * 4096);
    other[32 + 48..32 + 48 + 7].copy_from_slice(b"libespi");
    assert_eq!(check_header(&other, CHIP_C6), Err(Reason::Header));
    assert_eq!(check_header(&image(6 * 4096), CHIP_C6), Ok(()));
    assert_eq!(
        check_header(&image(6 * 4096)[..100], CHIP_C6),
        Err(Reason::Header)
    );
}

#[test]
fn orders_the_floor_and_what_it_may_replace() {
    let k = keys();
    let c = ctx(&k);
    let signed = |seed: u8, f: M, origin: Origin| Offer {
        origin,
        ..offer(manifest(
            &image_of(seed, 6 * 4096, CHIP_C6),
            f,
            Some(&hub_key()),
        ))
    };
    // The image that runs: the same SHA-256 is not installed again.
    let img = image(6 * 4096);
    let same = Ctx {
        running: Running {
            order: 30,
            sha256: Sha256::digest(&img).into(),
        },
        ..ctx(&k)
    };
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    assert_eq!(refused(&o, &same), Some(Reason::Same));
    // Older (a downgrade): only by the owner's command, from its own hub.
    let older = M { order: 25, ..m() };
    assert_eq!(refused(&signed(1, older, Origin::Owner), &c), None);
    for origin in [Origin::Approved, Origin::Auto] {
        assert_eq!(
            refused(&signed(1, older, origin), &c),
            Some(Reason::Downgrade)
        );
    }
    let guest = Ctx {
        hub: HubRole::Guest,
        ..ctx(&k)
    };
    let older_release = Offer {
        manifest: manifest(&image_of(1, 6 * 4096, CHIP_C6), older, Some(&release_key())),
        ..signed(1, older, Origin::Owner)
    };
    assert_eq!(refused(&older_release, &guest), Some(Reason::Downgrade));
    // Sideways (the same order, another image: a development build): the owner's command only.
    let sideways = M { order: 30, ..m() };
    assert_eq!(refused(&signed(2, sideways, Origin::Owner), &c), None);
    assert_eq!(
        refused(&signed(2, sideways, Origin::Approved), &c),
        Some(Reason::Sideways)
    );
    // Below the floor: never, not even by the owner's command.
    let below = M {
        order: 19,
        floor: 0,
        ..m()
    };
    assert_eq!(
        refused(&signed(3, below, Origin::Owner), &c),
        Some(Reason::Floor)
    );
    let at_floor = M {
        order: 20,
        floor: 0,
        ..m()
    };
    assert_eq!(refused(&signed(3, at_floor, Origin::Owner), &c), None);
    // It may replace order 30 and later only (it needs what 30 brought).
    let needs = M {
        order: 40,
        min_order: 31,
        ..m()
    };
    assert_eq!(
        refused(&signed(4, needs, Origin::Owner), &c),
        Some(Reason::Replaces)
    );
    let newer = Ctx {
        running: Running {
            order: 31,
            sha256: [0x22; 32],
        },
        ..ctx(&k)
    };
    assert_eq!(refused(&signed(4, needs, Origin::Owner), &newer), None);
}

#[test]
fn the_rest_of_the_offers_checks() {
    let img = image(6 * 4096);
    let k = keys();
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let pending = Ctx {
        proven: false,
        ..ctx(&k)
    };
    assert_eq!(refused(&o, &pending), Some(Reason::Pending));
    // The power rule: USB, or the battery above 50 %.
    let on = |usb, battery_percent| Ctx {
        usb,
        battery_percent,
        ..ctx(&k)
    };
    assert_eq!(refused(&o, &on(false, Some(50))), Some(Reason::Battery));
    assert_eq!(refused(&o, &on(false, Some(51))), None);
    assert_eq!(refused(&o, &on(true, Some(5))), None);
    // Too large for the slot, or too small to be an image.
    let f = FakeFlash {
        slot: 4096,
        ..flash()
    };
    assert_eq!(refused_with(&o, &ctx(&k), f), Some(Reason::Size));
    let tiny = image(HEADER_BYTES);
    let t = offer(manifest(&tiny, m(), Some(&hub_key())));
    assert_eq!(refused(&t, &ctx(&k)), Some(Reason::Size));
    // Not approved yet, or from a guest hub: the panel's question (refused `approval` until it
    // exists).
    let auto = Offer {
        origin: Origin::Auto,
        ..o.clone()
    };
    assert_eq!(refused(&auto, &ctx(&k)), Some(Reason::Approval));
    let guest = Ctx {
        hub: HubRole::Guest,
        ..ctx(&k)
    };
    let release = offer(manifest(&img, m(), Some(&release_key())));
    assert_eq!(refused(&release, &guest), Some(Reason::Approval));
    // A guest hub sending an image signed with this device's own hub's key: refused.
    assert_eq!(refused(&o, &guest), Some(Reason::Signature));
}

#[test]
fn a_dropped_link_continues_another_offer_is_busy_cancel_aborts() {
    let img = image(10 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let k = keys();
    let mut f = flash();
    let (mut r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    for i in 0..3u32 {
        let at = (i * 4096) as usize;
        r.chunk(&frame(7, i * 4096, &img[at..at + 4096]), CHIP_C6);
    }
    // The link dropped; the hub offers again with the same id: continue where it stopped.
    let again = r.offered_again(&o);
    assert_eq!(
        again,
        Out::Pull {
            id: 7,
            offset: 3 * 4096,
            credit: WINDOW
        }
    );
    // Another offer (another id, or the same id with another manifest) while this one runs.
    let other = Offer { id: 8, ..o.clone() };
    assert_eq!(
        r.offered_again(&other),
        Out::Refused {
            id: 8,
            reason: Reason::Busy
        }
    );
    let changed = Offer {
        manifest: manifest(&image_of(9, 10 * 4096, CHIP_C6), m(), Some(&hub_key())),
        ..o.clone()
    };
    assert_eq!(
        r.offered_again(&changed),
        Out::Refused {
            id: 7,
            reason: Reason::Busy
        }
    );
    // A chunk sent twice is ignored; a gap asks again from the first byte missing.
    assert_eq!(r.chunk(&frame(7, 0, &img[..4096]), CHIP_C6), Out::None);
    assert_eq!(
        r.chunk(&frame(7, 5 * 4096, &img[5 * 4096..6 * 4096]), CHIP_C6),
        Out::Pull {
            id: 7,
            offset: 3 * 4096,
            credit: WINDOW
        }
    );
    // Another offer's chunk: ignored.
    assert_eq!(
        r.chunk(&frame(8, 3 * 4096, &img[3 * 4096..4 * 4096]), CHIP_C6),
        Out::None
    );
    assert_eq!(serve(&mut r, &img, again), Out::Done { id: 7 });
    drop(r);
    assert_eq!(f.data, img);

    // Cancelled half way: what was written is given up.
    let img2 = image(6 * 4096);
    let o2 = offer(manifest(&img2, m(), Some(&hub_key())));
    let mut g = flash();
    let (mut r2, _) = Receiver::start(&o2, &ctx(&k), &mut g).unwrap();
    r2.chunk(&frame(7, 0, &img2[..4096]), CHIP_C6);
    assert_eq!(r2.cancel(8), Out::None, "another offer's cancel");
    assert_eq!(
        r2.cancel(7),
        Out::Failed {
            id: 7,
            reason: Reason::Cancelled
        }
    );
    assert!(r2.over());
    assert_eq!(r2.offered_again(&o2), Out::None);
    drop(r2);
    assert!(g.aborted && !g.finished);
}

#[test]
fn after_a_restart_mid_transfer_it_starts_again_at_zero() {
    // A restart loses the receiver (it lives in memory): the same offer, taken again by the new
    // boot, pulls from 0.
    let img = image(6 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let k = keys();
    let mut f = flash();
    let (mut r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    r.chunk(&frame(7, 0, &img[..4096]), CHIP_C6);
    drop(r);
    let mut g = flash();
    let (_, first) = Receiver::start(&o, &ctx(&k), &mut g).unwrap();
    assert_eq!(
        first,
        Out::Pull {
            id: 7,
            offset: 0,
            credit: WINDOW
        }
    );
}

#[test]
fn a_write_that_fails_ends_it() {
    let img = image(6 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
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
    drop(r);
    assert!(f.aborted);
}

/// ADR 0015's table, cell by cell, for an image newer than what runs; then the downgrade and
/// sideways rule over every cell.
#[test]
fn the_policy_table() {
    use Decision::{Ask, Install, Refuse};
    use Signer::{Hub, Release, Untrusted};
    // The table's columns: who asked, and which hub offers it.
    let asked = [
        (Origin::Owner, HubRole::Own),
        (Origin::Approved, HubRole::Own),
    ];
    let not_approved = [(Origin::Auto, HubRole::Own)];
    let guest = [
        (Origin::Owner, HubRole::Guest),
        (Origin::Approved, HubRole::Guest),
        (Origin::Auto, HubRole::Guest),
    ];
    let sig = Refuse(Reason::Signature);
    let table: [(Signer, [Decision; 3]); 3] = [
        (Release, [Install, Ask, Ask]),
        (Hub, [Install, Ask, sig]),
        (Untrusted, [sig, sig, sig]),
    ];
    for (signer, row) in table {
        for (col, cells) in [&asked[..], &not_approved[..], &guest[..]]
            .into_iter()
            .enumerate()
        {
            for &(origin, hub) in cells {
                assert_eq!(
                    decide(signer, origin, hub, Direction::Newer),
                    row[col],
                    "{signer:?} {origin:?} {hub:?}"
                );
            }
        }
    }
    // Older or sideways: only the owner's command on its own hub, and then as the table says;
    // everything else is refused (a signature refusal first).
    for signer in [Release, Hub, Untrusted] {
        for origin in [Origin::Owner, Origin::Approved, Origin::Auto] {
            for hub in [HubRole::Own, HubRole::Guest] {
                for (direction, reason) in [
                    (Direction::Older, Reason::Downgrade),
                    (Direction::Sideways, Reason::Sideways),
                ] {
                    let newer = decide(signer, origin, hub, Direction::Newer);
                    let want = match newer {
                        Refuse(r) => Refuse(r),
                        _ if origin == Origin::Owner && hub == HubRole::Own => newer,
                        _ => Refuse(reason),
                    };
                    assert_eq!(
                        decide(signer, origin, hub, direction),
                        want,
                        "{signer:?} {origin:?} {hub:?} {direction:?}"
                    );
                }
            }
        }
    }
    assert_eq!(
        decide(Release, Origin::Owner, HubRole::Own, Direction::Older),
        Install
    );
    assert_eq!(
        decide(Hub, Origin::Auto, HubRole::Own, Direction::Older),
        Refuse(Reason::Downgrade)
    );
}

#[test]
fn a_new_image_proves_itself_with_safe_modes_functions() {
    use crate::boot::{HEALTHY_MS, PROOF_MS};
    let mut p = Proof::new(true);
    assert_eq!(p.check(1, 5_000, false), None);
    p.welcomed(false, true, true); // clear text proves nothing
    p.welcomed(true, false, true); // another hub proves nothing
    p.welcomed(true, true, false); // the lifeline only proves nothing
    assert_eq!(p.check(1, HEALTHY_MS, false), None);
    p.welcomed(true, true, true);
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
    s.welcomed(true, true, true);
    assert_eq!(s.check(9, HEALTHY_MS, true), None);
    assert_eq!(
        s.check(9, PROOF_MS, true),
        Some(Verdict::Invalid(Reason::Timeout))
    );
    // Not pending: nothing to prove.
    let mut n = Proof::new(false);
    assert_eq!(n.check(9, PROOF_MS * 2, false), None);
    // The floor only rises.
    assert_eq!(raised_floor(20, 25), 25);
    assert_eq!(raised_floor(20, 0), 20);
}

#[test]
fn the_running_image_is_known_by_its_kept_manifest() {
    let img = image(6 * 4096);
    let sha: [u8; 32] = Sha256::digest(&img).into();
    let kept = manifest(&img, m(), Some(&hub_key()));
    assert_eq!(Running::from_kept(Some(&kept), sha).order, 31);
    // Flashed by cable since (the kept manifest names another image), or nothing kept: order 0.
    assert_eq!(Running::from_kept(Some(&kept), [0; 32]).order, 0);
    assert_eq!(Running::from_kept(None, sha).order, 0);
    assert_eq!(Running::from_kept(Some(&[1, 2, 3]), sha).order, 0);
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
    assert_eq!(
        Out::Pull {
            id: 7,
            offset: 8192,
            credit: 8
        }
        .to_json()
        .unwrap(),
        r#"{"t":"update-state","id":7,"state":"pull","offset":8192,"credit":8}"#
    );
    assert_eq!(Out::None.to_json(), None);
    for &(r, n) in REASONS {
        assert_eq!(Reason::from_name(n), Some(r));
        assert_eq!(r.name(), n);
    }
    for o in [Origin::Owner, Origin::Approved, Origin::Auto] {
        assert_eq!(Origin::from_name(o.name()), Some(o));
    }
    let img = image(6 * 4096);
    let sha: [u8; 32] = Sha256::digest(&img).into();
    let tried = manifest(&img, m(), Some(&hub_key()));
    assert_eq!(report_at_boot(sha, None, None), None);
    assert_eq!(
        report_at_boot(sha, Some(&tried), None),
        Some(Report::Proven { image: sha })
    );
    let before = [0x11; 32];
    let back = report_at_boot(before, Some(&tried), Some("timeout")).unwrap();
    assert_eq!(
        back,
        Report::RolledBack {
            image: sha,
            reason: Reason::Timeout
        }
    );
    assert!(back
        .to_json()
        .starts_with(r#"{"t":"update-state","state":"rolled-back","image":""#));
    assert!(back.to_json().ends_with(r#"","reason":"timeout"}"#));
    // No reason kept (the bootloader went back after a crash): `reset`.
    assert_eq!(
        report_at_boot(before, Some(&tried), None),
        Some(Report::RolledBack {
            image: sha,
            reason: Reason::Reset
        })
    );
    assert_eq!(report_at_boot(sha, Some(b"junk"), None), None);
}

#[test]
fn the_offer_parses_as_the_protocol_writes_it() {
    use crate::protocol::HubMessage;
    let img = image(6 * 4096);
    let man = manifest(&img, m(), Some(&hub_key()));
    let b64 = crate::sign_in::to_base64url(&man);
    for origin in [Origin::Owner, Origin::Approved, Origin::Auto] {
        let json = format!(
            r#"{{"t":"update","id":4294967295,"manifest":"{b64}","origin":"{}"}}"#,
            origin.name()
        );
        assert_eq!(
            HubMessage::parse(&json).unwrap(),
            HubMessage::Update(Offer {
                id: u32::MAX,
                manifest: man.clone(),
                origin,
            })
        );
    }
    assert_eq!(
        HubMessage::parse(r#"{"t":"update-cancel","id":7}"#).unwrap(),
        HubMessage::UpdateCancel { id: 7 }
    );
    // Not base64url, or an origin this core does not know: an unknown message.
    let bad = r#"{"t":"update","id":1,"manifest":"***","origin":"owner"}"#;
    assert_eq!(HubMessage::parse(bad).unwrap(), HubMessage::Unknown);
    let other = format!(r#"{{"t":"update","id":1,"manifest":"{b64}","origin":"later"}}"#);
    assert_eq!(HubMessage::parse(&other).unwrap(), HubMessage::Unknown);
}
