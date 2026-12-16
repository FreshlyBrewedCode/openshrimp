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
        idle: true,
        room: true,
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
    // Its manifest says floor 20; a hub-signed build raises none.
    assert_eq!((r.accepted.order, r.accepted.floor), (31, 0));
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
    // Mid-listen or mid-talk: the update waits for idle.
    let talking = Ctx {
        idle: false,
        ..ctx(&k)
    };
    assert_eq!(refused(&o, &talking), Some(Reason::Busy));
    // The transfer's frame buffers could not be reserved: refused before anything is written.
    let short = Ctx {
        room: false,
        ..ctx(&k)
    };
    assert_eq!(refused(&o, &short), Some(Reason::Memory));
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
    // A chunk sent twice is ignored.
    assert_eq!(r.chunk(&frame(7, 0, &img[..4096]), CHIP_C6), Out::None);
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
    // The floor only rises, and only from a release.
    let img = image(6 * 4096);
    let k = keys();
    let by = |key: &SigningKey, floor| manifest(&img, M { floor, ..m() }, Some(key));
    assert_eq!(raised_floor(20, &by(&release_key(), 25), &k), 25);
    assert_eq!(raised_floor(20, &by(&release_key(), 0), &k), 20);
    assert_eq!(raised_floor(20, &by(&hub_key(), 31), &k), 20);
    assert_eq!(raised_floor(20, &by(&stranger_key(), 31), &k), 20);
    assert_eq!(raised_floor(20, b"junk", &k), 20);
}

#[test]
fn a_proof_after_two_minutes_does_not_count() {
    // A main loop stuck past 120 s that then recovers: it saw everything, but too late.
    use crate::boot::PROOF_MS;
    let mut p = Proof::new(true);
    p.welcomed(true, true, true);
    assert_eq!(
        p.check(1, PROOF_MS + 30_000, false),
        Some(Verdict::Invalid(Reason::Timeout))
    );
    let mut q = Proof::new(true);
    q.welcomed(true, true, true);
    assert_eq!(q.check(1, PROOF_MS - 1, false), Some(Verdict::Valid));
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
    assert_eq!(report_at_boot(sha, None, Some(7), None), None);
    let proven = report_at_boot(sha, Some(&tried), Some(7), None).unwrap();
    assert_eq!(
        proven,
        Report::Proven {
            id: Some(7),
            order: 31,
            image: sha
        }
    );
    assert_eq!(
        proven.to_json(),
        format!(
            r#"{{"t":"update-state","id":7,"state":"proven","order":31,"image":"{}"}}"#,
            hex(&sha)
        )
    );
    let before = [0x11; 32];
    let back = report_at_boot(before, Some(&tried), None, Some("timeout")).unwrap();
    assert_eq!(
        back,
        Report::RolledBack {
            id: None,
            order: 31,
            image: sha,
            reason: Reason::Timeout
        }
    );
    assert!(back
        .to_json()
        .starts_with(r#"{"t":"update-state","state":"rolled-back","order":31,"image":""#));
    assert!(back.to_json().ends_with(r#"","reason":"timeout"}"#));
    // No reason kept (the bootloader went back after a crash): `reset`.
    assert_eq!(
        report_at_boot(before, Some(&tried), Some(7), None),
        Some(Report::RolledBack {
            id: Some(7),
            order: 31,
            image: sha,
            reason: Reason::Reset
        })
    );
    assert_eq!(report_at_boot(sha, Some(b"junk"), None, None), None);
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
    // Always answered (a lifeline message grows additively): a manifest that is not base64url
    // reads as none (refused `manifest`); an origin this core does not know, or none, as `auto`
    // (never more than a hub by itself: refused `approval` until the panel asks); a field it
    // does not know is ignored.
    let k = keys();
    let answer = |json: &str| match HubMessage::parse(json).unwrap() {
        HubMessage::Update(o) => refused(&o, &ctx(&k)),
        other => panic!("{other:?}"),
    };
    let bad = r#"{"t":"update","id":1,"manifest":"***","origin":"owner"}"#;
    assert_eq!(answer(bad), Some(Reason::Manifest));
    let later = format!(r#"{{"t":"update","id":1,"manifest":"{b64}","origin":"later","x":1}}"#);
    assert_eq!(answer(&later), Some(Reason::Approval));
    let none = format!(r#"{{"t":"update","id":1,"manifest":"{b64}"}}"#);
    assert_eq!(answer(&none), Some(Reason::Approval));
    assert_eq!(Origin::from_wire("later"), Origin::Auto);
}

/// A gap: the link keeps order and the hub sends each chunk once per connection, so a chunk past
/// the first byte missing means one was dropped on the device. The transfer ends (`gap`); the
/// hub starts it again (it never guesses what to resend).
#[test]
fn a_gap_ends_the_transfer() {
    let img = image(10 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let k = keys();
    let mut f = flash();
    let (mut r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    r.chunk(&frame(7, 0, &img[..4096]), CHIP_C6);
    assert_eq!(
        r.chunk(&frame(7, 2 * 4096, &img[2 * 4096..3 * 4096]), CHIP_C6),
        Out::Failed {
            id: 7,
            reason: Reason::Gap
        }
    );
    assert!(r.over());
    drop(r);
    assert!(f.aborted && !f.finished);
}

/// The hub went away mid-transfer and never comes back with this offer (it restarted, or the
/// owner cancelled while the device was offline): the device is never `busy` for good.
#[test]
fn a_transfer_whose_hub_went_away_gives_way() {
    let img = image(10 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let next = Offer { id: 8, ..o.clone() };
    let k = keys();
    let c = ctx(&k);

    // A: the link dropped; its own hub, back, offers another id: that one starts, the old one
    // is given up (what it wrote is abandoned).
    let mut f = flash();
    let mut g = flash();
    let mut current = None;
    let fresh = || -> &mut FakeFlash { unreachable!() };
    assert_eq!(
        on_offer(&mut current, &o, &c, || &mut f),
        Out::Pull {
            id: 7,
            offset: 0,
            credit: WINDOW
        }
    );
    let r = current.as_mut().unwrap();
    r.chunk(&frame(7, 0, &img[..4096]), CHIP_C6);
    // Still on the same link: another offer is `busy`.
    assert_eq!(
        on_offer(&mut current, &next, &c, fresh),
        Out::Refused {
            id: 8,
            reason: Reason::Busy
        }
    );
    // From a guest hub, even after the link dropped: `busy`.
    current.as_mut().unwrap().link_lost();
    let guest = Ctx {
        hub: HubRole::Guest,
        ..ctx(&k)
    };
    assert_eq!(
        on_offer(&mut current, &next, &guest, fresh),
        Out::Refused {
            id: 8,
            reason: Reason::Busy
        }
    );
    // The same offer again continues (and the link counts as back).
    assert_eq!(
        on_offer(&mut current, &o, &c, fresh),
        Out::Pull {
            id: 7,
            offset: 4096,
            credit: WINDOW
        }
    );
    current.as_mut().unwrap().link_lost();
    assert_eq!(
        on_offer(&mut current, &next, &c, || &mut g),
        Out::Pull {
            id: 8,
            offset: 0,
            credit: WINDOW
        }
    );
    assert_eq!(current.as_ref().unwrap().id, 8);
    drop(current);
    assert!(f.aborted && !f.finished);

    // B: nothing of the offer for IDLE_MS (the loop ticks): given up, `idle`; the next offer
    // starts afresh.
    let mut h = flash();
    let (mut r, _) = Receiver::start(&o, &c, &mut h).unwrap();
    assert_eq!(r.tick(1_000), Out::None);
    r.chunk(&frame(7, 0, &img[..4096]), CHIP_C6);
    assert_eq!(
        r.tick(2_000),
        Out::None,
        "a chunk came: the quiet starts again"
    );
    assert_eq!(r.tick(2_000 + IDLE_MS - 1), Out::None);
    assert_eq!(
        r.tick(2_000 + IDLE_MS),
        Out::Failed {
            id: 7,
            reason: Reason::Idle
        }
    );
    assert!(r.over());
    let mut current = Some(r);
    let mut i = flash();
    assert_eq!(
        on_offer(&mut current, &next, &c, || &mut i),
        Out::Pull {
            id: 8,
            offset: 0,
            credit: WINDOW
        }
    );
    drop(current);
    assert!(h.aborted);
}

/// Written and checked: `done` goes out and the restart comes; an offer meanwhile changes nothing.
#[test]
fn after_done_an_offer_changes_nothing() {
    let img = image(6 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let k = keys();
    let c = ctx(&k);
    let mut f = flash();
    let mut current = None;
    let first = on_offer(&mut current, &o, &c, || &mut f);
    let r = current.as_mut().unwrap();
    assert_eq!(serve(r, &img, first), Out::Done { id: 7 });
    assert!(r.done() && !r.over());
    r.link_lost();
    let next = Offer { id: 8, ..o.clone() };
    assert_eq!(
        on_offer(&mut current, &next, &c, || unreachable!()),
        Out::None
    );
    assert_eq!(on_offer(&mut current, &o, &c, || unreachable!()), Out::None);
}

/// The floor is the releases' anti-rollback. A hub-signed build (`--order 4294967295 --floor
/// 4294967295`, a typo or a test) installs, but raises no floor: once it proved itself, the
/// releases still install (NVS, where the floor lives, survives a USB flash).
#[test]
fn a_hub_signed_build_cannot_lock_out_every_release() {
    let img = image(6 * 4096);
    let f = M {
        order: u32::MAX,
        floor: u32::MAX,
        ..m()
    };
    let o = offer(manifest(&img, f, Some(&hub_key())));
    let k = keys();
    let a = check_offer(&o, &ctx(&k), 0x700000).unwrap();
    assert_eq!(a.signer, Signer::Hub);
    assert_eq!(
        a.floor, 0,
        "a hub-signed image raised the floor to {}",
        a.floor
    );
    assert_eq!(raised_floor(20, &a.manifest, &k), 20);
    // A release's floor counts.
    let r = offer(manifest(&img, M { floor: 31, ..m() }, Some(&release_key())));
    assert_eq!(check_offer(&r, &ctx(&k), 0x700000).unwrap().floor, 31);
}

/// A text field that fills its place (no NUL) is not a manifest: refused when read, as the hub
/// refuses it (the vectors have the case), not only when re-encoded for the signature check.
#[test]
fn a_text_field_without_nul_is_refused_when_read() {
    let mut b = shrimp_manifest::Manifest {
        name: PROJECT,
        version: "0.3.1",
        order: 1,
        min_order: 0,
        floor: 0,
        protocol: 3,
        chip: CHIP_C6,
        board: BOARD_C6,
        layout: LAYOUT,
        size: 1000,
        sha256: [0; 32],
        key_id: [0; 8],
        signature: [0; 64],
    }
    .encode()
    .unwrap();
    b[96..112].copy_from_slice(b"c6-amoled-2.16xx");
    assert!(
        Manifest::parse(&b).is_err(),
        "parsed a board of 16 bytes with no NUL"
    );
}

/// One scripted exchange (`exchange.json`), recorded from this receiver: the hub's offers,
/// chunks, cancels, a dropped link and the clock, and what the device says to each. The hub's
/// test double of the receiver (`packages/hub/src/update/fake-receiver.ts`) plays the same script
/// and must say the same, so the hub's end-to-end tests run against what the board does. After a
/// deliberate change: `SHRIMP_UPDATE_WRITE_EXCHANGE=1 cargo test -p shrimp-core exchange`.
#[test]
fn the_scripted_exchange_is_what_the_receiver_says() {
    use serde_json::{json, Value};
    let img = image(3 * 4096 + 500);
    let man = manifest(&img, m(), Some(&hub_key()));
    let k = keys();
    let c = ctx(&k);
    let chunk = |id: u32, at: u32| json!({ "do": "chunk", "id": id, "at": at });
    let offer = |id: u32, origin: &str| json!({ "do": "offer", "id": id, "origin": origin });
    let mut steps = vec![
        offer(7, "owner"),
        chunk(7, 0),
        chunk(7, 4096),
        chunk(7, 4096), // sent twice: ignored
        json!({ "do": "link-lost" }),
        offer(7, "owner"),  // back: continues
        offer(8, "owner"),  // the same link: busy
        chunk(7, 3 * 4096), // a gap: ends it
        offer(8, "owner"),  // over: starts afresh
        chunk(8, 0),
        json!({ "do": "link-lost" }),
        offer(9, "owner"), // its hub came back with another offer: takes the place
        json!({ "do": "cancel", "id": 8 }), // the old one's: nothing
        json!({ "do": "cancel", "id": 9 }),
        offer(10, "later"), // an origin it does not know: `auto`
        offer(11, "approved"),
        json!({ "do": "tick", "ms": 0 }),
        chunk(11, 0),
        json!({ "do": "tick", "ms": 1_000 }),
        json!({ "do": "tick", "ms": 1_000 + IDLE_MS }), // quiet too long: idle
        offer(12, "owner"),
    ];
    for at in [0, 4096, 2 * 4096, 3 * 4096] {
        steps.push(chunk(12, at));
    }
    steps.push(offer(13, "owner")); // done: the restart comes, nothing else
                                    // Each new transfer gets a slot of its own (leaked: a test's few bytes).
    let mut current: Option<Receiver<&'static mut FakeFlash>> = None;
    let fresh = || alloc::boxed::Box::leak(alloc::boxed::Box::new(flash()));
    for step in steps.iter_mut() {
        let id = step["id"].as_u64().map(|i| i as u32);
        let mut outs = Vec::new();
        let out = match step["do"].as_str().unwrap() {
            "offer" => {
                let o = Offer {
                    id: id.unwrap(),
                    manifest: man.clone(),
                    origin: Origin::from_wire(step["origin"].as_str().unwrap()),
                };
                on_offer(&mut current, &o, &c, fresh)
            }
            "chunk" => {
                let at = step["at"].as_u64().unwrap() as usize;
                let end = (at + 4096).min(img.len());
                match current.as_mut() {
                    Some(r) => r.chunk(&frame(id.unwrap(), at as u32, &img[at..end]), CHIP_C6),
                    None => Out::None,
                }
            }
            "cancel" => current
                .as_mut()
                .map_or(Out::None, |r| r.cancel(id.unwrap())),
            "link-lost" => {
                if let Some(r) = current.as_mut() {
                    r.link_lost();
                }
                Out::None
            }
            "tick" => {
                let now = step["ms"].as_i64().unwrap();
                current.as_mut().map_or(Out::None, |r| r.tick(now))
            }
            other => panic!("{other}"),
        };
        if let Some(j) = out.to_json() {
            outs.push(j);
        }
        if let (Out::Verifying { .. }, Some(r)) = (&out, current.as_mut()) {
            outs.extend(r.verify().to_json());
        }
        step["says"] = Value::from(
            outs.iter()
                .map(|j| serde_json::from_str::<Value>(j).unwrap())
                .collect::<Vec<_>>(),
        );
    }
    let now = json!({
        "device": {
            "hubKey": hex(hub_key().verifying_key().as_bytes()),
            "running": { "order": c.running.order, "sha256": hex(&c.running.sha256) },
            "floor": c.floor,
        },
        "image": hex(&img),
        "manifest": hex(&man),
        "steps": steps,
    });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/update/exchange.json");
    if std::env::var("SHRIMP_UPDATE_WRITE_EXCHANGE").is_ok() {
        std::fs::write(path, serde_json::to_string_pretty(&now).unwrap() + "\n").unwrap();
    }
    let kept: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(kept, now);
}

#[test]
fn an_image_that_failed_its_proof_never_counts_as_proven() {
    // Review of #191: ESP-IDF refuses the rollback when the slot before has no `otadata` entry
    // (the first update after a USB flash, which erases `otadata`:
    // `esp_ota_check_rollback_is_possible` is false), and the firmware then goes on running the
    // image. It must not take it for proven: no `proven` report (`Ota::report_due`), no offer
    // accepted as if from a proven image (`Ctx::proven`).
    use crate::boot::PROOF_MS;
    let mut p = Proof::new(true);
    assert_eq!(
        p.check(1, PROOF_MS, false),
        Some(Verdict::Invalid(Reason::Timeout))
    );
    assert!(
        p.pending(),
        "an image that failed its proof is still unproven, whatever the restart did"
    );
    // The verdict is given once: the firmware does not try the rollback on every loop.
    assert_eq!(p.check(1, PROOF_MS + 1_000, false), None);
}

#[test]
fn a_valid_verdict_the_firmware_could_not_mark_counts_as_failed() {
    use crate::boot::HEALTHY_MS;
    let mut p = Proof::new(true);
    p.welcomed(true, true, true);
    assert_eq!(p.check(1, HEALTHY_MS, false), Some(Verdict::Valid));
    p.failed(Reason::Write);
    assert!(p.pending());
    assert_eq!(p.check(1, HEALTHY_MS + 1, false), None);
    // Not pending at all: nothing to fail.
    let mut n = Proof::new(false);
    n.failed(Reason::Write);
    assert!(!n.pending());
}

#[test]
fn a_tried_image_that_was_given_up_is_reported_rolled_back_even_when_it_runs() {
    // The bootloader starts the tried image again when nothing else is bootable (it was the
    // only valid entry): it runs, but it failed its proof.
    let img = image(6 * 4096);
    let tried = manifest(&img, m(), Some(&hub_key()));
    let sha: [u8; 32] = Sha256::digest(&img).into();
    assert!(matches!(
        report_at_boot(sha, Some(&tried), Some(4), None),
        Some(Report::Proven { id: Some(4), .. })
    ));
    assert!(matches!(
        report_at_boot(sha, Some(&tried), Some(4), Some("timeout")),
        Some(Report::RolledBack {
            reason: Reason::Timeout,
            ..
        })
    ));
}

#[test]
fn a_transfer_whose_try_could_not_be_kept_fails_write_and_the_slot_is_never_chosen() {
    // Review of #191: when the firmware cannot keep the tried manifest (an NVS write fails), the
    // next boot could not report on the update: it ends `failed`, `write`, before the slot is
    // checked and chosen.
    let img = image(3 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let k = keys();
    let mut f = flash();
    {
        let (mut r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
        let mut last = Out::None;
        for at in (0..img.len()).step_by(CHUNK_MAX as usize) {
            let end = (at + CHUNK_MAX as usize).min(img.len());
            last = r.chunk(&frame(7, at as u32, &img[at..end]), CHIP_C6);
        }
        assert_eq!(last, Out::Verifying { id: 7 });
        assert_eq!(
            r.abandon(Reason::Write),
            Out::Failed {
                id: 7,
                reason: Reason::Write
            }
        );
        assert!(r.over());
        assert_eq!(
            r.verify(),
            Out::None,
            "nothing to verify after it was abandoned"
        );
        assert_eq!(r.abandon(Reason::Write), Out::None);
    }
    assert!(
        f.aborted && !f.finished,
        "the slot is aborted, never chosen"
    );
}

/// One scripted lifeline exchange (`lifeline-exchange.json`), recorded from the device core: the
/// hub's `lifeline`, the panel's inputs on the "Older hub" card (which stands; its pill opens the
/// question: `press` with `yes` is a short right, without it a short middle; a `tap` with `yes` is
/// on the pill or Go back, without it on Cancel) and on the question (with the question's guard:
/// inputs begun before it, a tap's Yes; Cancel brings the card back), the Yes that sends `update-request`,
/// the hub's offer of its firmware (as the owner's command, a downgrade) and its chunks up to the
/// install, then a second Yes the hub turns down in words, and a question left unanswered until it
/// lapses (`lapse`: [`GO_BACK_MS`](crate::control::GO_BACK_MS), `goBackMs`, from the last press).
/// After each step: what is on the screen
/// and what the device says. The lab's simulator (`packages/lab/src/device/lifeline.ts`) and the
/// hub's test double (`packages/hub/src/update/fake-receiver.ts`) play the same script and must end
/// each step the same. After a deliberate change:
/// `SHRIMP_LIFELINE_WRITE=1 cargo test -p shrimp-core lifeline_exchange`.
#[test]
fn the_scripted_lifeline_exchange_is_what_the_device_does() {
    use crate::buttons::Button;
    use crate::control::{Control, Effect, Link, Page, Status};
    use crate::protocol::{HubMessage, MESSAGES_VERSION};
    use crate::update::lifeline::{older, request_json, OlderState};
    use serde_json::{json, Value};
    let st = Status {
        percent: Some(80),
        charging: false,
        bright: 3,
        shown: 0,
        clearable: 0,
        link: Link::Hub,
        bars: 3,
        key: "0000-0000-0000".into(),
        version: "0.3.0+1111111".into(),
        time: None,
        name: None,
        hub: Some("Den".into()),
    };
    let img = image_of(5, 2 * 4096 + 300, CHIP_C6);
    // The hub's firmware: older than what runs (order 30), above the floor (20), its key.
    let man = manifest(&img, M { order: 25, ..m() }, Some(&hub_key()));
    let sha = hex(&Sha256::digest(&img));
    let k = keys();
    let c = ctx(&k);
    let release = "0.3.0";
    let spoken = MESSAGES_VERSION;
    let lifeline_of = |at: i64, firmware: Value| {
        json!({ "do": "lifeline", "at": at, "message": {
            "t": "lifeline", "v": 1, "oldest": 0, "hub": "0.2.0+abc", "firmware": firmware,
        }})
    };
    let lifeline = |at: i64| {
        lifeline_of(
            at,
            json!([
                { "board": "s3-box", "version": "0.2.0", "order": 25, "image": "22".repeat(32) },
                { "board": BOARD_C6, "version": "0.2.0", "order": 25, "image": sha },
            ]),
        )
    };
    // Another image of the hub's, as after it was given a newer build of its own.
    let other =
        json!([{ "board": BOARD_C6, "version": "0.2.1", "order": 24, "image": "33".repeat(32) }]);
    let input = |by: &str, yes: bool, began: i64, at: i64| json!({ "do": "input", "by": by, "yes": yes, "began": began, "at": at });
    let chunk = |at: u32| json!({ "do": "chunk", "id": 7, "at": at });
    let mut steps = vec![
        lifeline(0),
        input("hold", false, 100, 800), // the left on the card: nothing, the card stands
        input("press", false, 850, 850), // a short middle on the card: nothing
        input("press", true, 900, 900), // a short right (the pill): the question, seen at 900
        input("tap", true, 1_000, 1_100), // a tap never says Yes
        input("hold", true, 500, 1_700), // begun before it appeared (+ the guard): nothing
        input("press", true, 1_500, 1_600), // a short right on the question: nothing
        input("leave", false, 1_200, 1_900), // begun too early: not even a Cancel
        input("hold", true, 1_400, 2_200), // a whole hold, begun after the guard: Yes
        json!({ "do": "offer", "id": 7, "origin": "owner" }),
        chunk(0),
        chunk(4096),
        chunk(2 * 4096),
        // Later, on another link: the hub turns a second Yes down, and the card says why.
        lifeline(10_000),
        input("tap", true, 10_100, 10_200), // a tap on the pill: the question
        input("hold", true, 10_800, 11_600),
        json!({ "do": "refused", "at": 11_700, "words": "Hub's key not trusted" }),
        input("tap", true, 12_000, 12_100), // the card again, no pill: nothing to ask
        // A new `lifeline` while the card shows (#197's re-check): first nothing to go back to
        // (before the shrimp trusted the hub's key), then the hub's image arrives meanwhile.
        lifeline_of(20_000, json!([])),
        lifeline(20_500),                     // replaces the card on screen
        input("tap", true, 21_000, 21_000),   // the pill: the question, seen at 21 000
        lifeline(21_200),                     // the same again: nothing changes, the guard runs on
        lifeline_of(21_400, other.clone()),   // another image: the card again
        input("press", true, 21_900, 21_900), // the pill: the question, seen at 21 900
        input("hold", true, 21_500, 22_300),  // begun before that: nothing
        input("hold", false, 22_400, 23_200), // Cancel: the card again
        input("press", true, 23_400, 23_400), // the pill again: the question, seen at 23 400
        input("hold", true, 23_900, 24_700),  // Yes: the image the question names (0.2.1)
        // The question unanswered: 20 s (`GO_BACK_MS`) from the last press, not from when it
        // opened, and then the card again (never an answer).
        lifeline(30_000),
        input("press", true, 30_100, 30_100), // the pill: the question
        input("press", true, 45_000, 45_000), // a short right on it: nothing, the count restarts
        json!({ "do": "lapse", "at": 50_100 }), // 20 s since it opened, 5.1 s since the press
        json!({ "do": "lapse", "at": 64_999 }),
        json!({ "do": "lapse", "at": 65_000 }), // 20 s since the press: the card again
    ];
    let mut cc = Control::default();
    let mut state = OlderState::default();
    let mut current: Option<Receiver<&'static mut FakeFlash>> = None;
    let fresh = || alloc::boxed::Box::leak(alloc::boxed::Box::new(flash()));
    for step in steps.iter_mut() {
        let at = |k: &str| step[k].as_i64().unwrap_or(0);
        let (began, now) = (at("began"), at("at"));
        let mut says: Vec<String> = Vec::new();
        match step["do"].as_str().unwrap() {
            "lifeline" => {
                let text = serde_json::to_string(&step["message"]).unwrap();
                let Ok(HubMessage::Lifeline(l)) = HubMessage::parse(&text) else {
                    panic!("{text}")
                };
                let o = older(&l, spoken, BOARD_C6, &c.running, Some(release), c.floor);
                // A different screen closes the open one unanswered and shows from the start.
                if state.heard(o.clone()) {
                    cc.ask_older(o, now);
                }
            }
            "input" => {
                let yes = step["yes"].as_bool().unwrap();
                let e = match step["by"].as_str().unwrap() {
                    "press" if yes => cc.press(Button::Bottom, now, &st),
                    "press" => cc.press(Button::Middle, now, &st),
                    "hold" => cc.answer_from(yes as u8, began, now, &st),
                    "tap" => cc.tap(yes as u8, began, now, &st),
                    "leave" => cc.leave(began, now),
                    other => panic!("{other}"),
                };
                let shown = cc.older.clone();
                if let Effect::GoBack(true) = e {
                    let image = state.yes(shown.as_ref()).expect("a way back");
                    says.push(request_json(&image.image));
                }
                // Drawn at `now`: the question's guard counts from there.
                if cc.guarded() {
                    cc.question_seen(now);
                }
            }
            "lapse" => {
                cc.lapse(now);
            }
            "refused" => {
                if state.refused(step["words"].as_str().unwrap()) {
                    cc.ask_older(state.newest.clone().unwrap(), now);
                }
            }
            "offer" => {
                let o = Offer {
                    id: 7,
                    manifest: man.clone(),
                    origin: Origin::from_wire(step["origin"].as_str().unwrap()),
                };
                state.offered();
                says.extend(on_offer(&mut current, &o, &c, fresh).to_json());
            }
            "chunk" => {
                let off = step["at"].as_u64().unwrap() as usize;
                let end = (off + 4096).min(img.len());
                if let Some(r) = current.as_mut() {
                    let out = r.chunk(&frame(7, off as u32, &img[off..end]), CHIP_C6);
                    let verifying = matches!(out, Out::Verifying { .. });
                    says.extend(out.to_json());
                    if verifying {
                        says.extend(r.verify().to_json());
                    }
                }
            }
            other => panic!("{other}"),
        }
        step["says"] = Value::from(
            says.iter()
                .map(|j| serde_json::from_str::<Value>(j).unwrap())
                .collect::<Vec<_>>(),
        );
        step["screen"] = match (&cc.older, cc.older_open()) {
            (Some(o), true) if cc.page == Page::Older => json!({
                "page": "older", "headline": o.headline(), "detail": o.detail(),
                "word": o.word(), "versions": o.versions(),
                "back": o.back.as_ref().map(|b| hex(&b.image)),
            }),
            (Some(o), true) => json!({
                "page": "go-back", "question": o.question(),
                "back": o.back.as_ref().map(|b| hex(&b.image)),
            }),
            _ => Value::Null,
        };
    }
    let now = json!({
        "device": {
            "board": BOARD_C6,
            "hubKey": hex(hub_key().verifying_key().as_bytes()),
            "running": { "order": c.running.order, "sha256": hex(&c.running.sha256) },
            "release": release,
            "floor": c.floor,
            "spoken": spoken,
        },
        "image": hex(&img),
        "goBackMs": crate::control::GO_BACK_MS,
        "manifest": hex(&man),
        "steps": steps,
    });
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/update/lifeline-exchange.json"
    );
    if std::env::var("SHRIMP_LIFELINE_WRITE").is_ok() {
        std::fs::write(path, serde_json::to_string_pretty(&now).unwrap() + "\n").unwrap();
    }
    let kept: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(kept, now);
}

#[test]
fn a_transfer_that_runs_out_of_memory_ends_failed_memory_and_the_slot_is_never_chosen() {
    // The board run of #191: a frame the device could not find memory for aborted the firmware.
    // Now the firmware ends the transfer instead: `failed`, `memory`, the slot given up.
    let img = image(4 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let k = keys();
    let mut f = flash();
    {
        let (mut r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
        r.chunk(&frame(7, 0, &img[..4096]), CHIP_C6);
        assert_eq!(
            r.abandon(Reason::Memory),
            Out::Failed {
                id: 7,
                reason: Reason::Memory
            }
        );
        assert!(r.over());
        assert_eq!(
            r.chunk(&frame(7, 4096, &img[4096..8192]), CHIP_C6),
            Out::None,
            "nothing more is written after it ended"
        );
    }
    assert!(
        f.aborted && !f.finished,
        "the slot is aborted, never chosen"
    );
    assert_eq!(Reason::from_name("memory"), Some(Reason::Memory));
}

/// Design round 10's moment 5 (#267, ADR 0015 section 2): nothing `auto` may downgrade. An `auto`
/// offer of an older image is refused `downgrade` before anything asks ("Update?" never shows for
/// it), and so is the Yes on "Update?" (`approved`) for one; the only way back is the owner's
/// command, which the panel gives only as the whole hold of right on "Downgrade to <version>?"
/// (a tap, a short press or a hold begun before it was seen never does).
#[test]
fn nothing_auto_may_downgrade_only_the_owners_whole_hold_goes_back() {
    use crate::buttons::Button;
    use crate::control::{Control, Effect, Link, Status};
    use crate::update::ask::{Offered, Question};
    use crate::update::lifeline::{older, HubImage, Lifeline};
    let k = keys();
    let c = ctx(&k);
    let older_offer = |origin: Origin| Offer {
        origin,
        ..offer(manifest(
            &image_of(1, 6 * 4096, CHIP_C6),
            M { order: 25, ..m() },
            Some(&hub_key()),
        ))
    };
    // `auto` (the hub's own rhythm) and `approved` (the Yes on "Update?"): refused, never asked.
    for origin in [Origin::Auto, Origin::Approved] {
        let o = older_offer(origin);
        let assessed = assess(&o, &c, 0x700000);
        assert_eq!(
            assessed.as_ref().err(),
            Some(&Reason::Downgrade),
            "{origin:?}"
        );
        let mut q = Question::default();
        assert_eq!(q.offered(&o, &assessed, 0, None), Offered::NotMine);
        assert_eq!(refused(&o, &c), Some(Reason::Downgrade));
    }
    // The owner's command (what the hub sends after `update-request`): accepted.
    assert_eq!(refused(&older_offer(Origin::Owner), &c), None);
    // And the panel says `update-request` only for the whole hold of right on the question.
    let st = Status {
        percent: Some(80),
        charging: false,
        bright: 3,
        shown: 0,
        clearable: 0,
        link: Link::Hub,
        bars: 3,
        key: "0000-0000-0000".into(),
        version: "0.3.0".into(),
        time: None,
        name: None,
        hub: None,
    };
    let l = Lifeline {
        v: 1,
        oldest: 0,
        hub: "0.2.0".into(),
        images: vec![HubImage {
            board: BOARD_C6.into(),
            version: "0.2.0".into(),
            order: 25,
            image: [1; 32],
        }],
    };
    let mut cc = Control::default();
    cc.ask_older(
        older(&l, 3, BOARD_C6, &c.running, Some("0.3.0"), c.floor),
        0,
    );
    assert_eq!(cc.press(Button::Bottom, 100, &st), Effect::None);
    cc.question_seen(100);
    assert_eq!(cc.tap(1, 700, 800, &st), Effect::None);
    assert_eq!(cc.press(Button::Bottom, 900, &st), Effect::None);
    assert_eq!(cc.answer_from(1, 99, 900, &st), Effect::None);
    assert_eq!(cc.answer_from(1, 600, 1400, &st), Effect::GoBack(true));
}

#[test]
fn no_memory_to_check_an_offer_answers_it_and_spares_another_transfer() {
    // #283: the device checks an offer's signature on a stack of its own; without the memory
    // for it the offer is still answered, and only its own transfer ends.
    let img = image(4 * 4096);
    let o = offer(manifest(&img, m(), Some(&hub_key())));
    let k = keys();
    let mut f = flash();
    let mut none: Option<Receiver<&mut FakeFlash>> = None;
    assert_eq!(
        no_room_to_check(&mut none, 9),
        Out::Refused {
            id: 9,
            reason: Reason::Memory
        }
    );
    let (r, _) = Receiver::start(&o, &ctx(&k), &mut f).unwrap();
    let mut current = Some(r);
    // Another offer while transfer 7 runs: refused, and 7 goes on.
    assert_eq!(
        no_room_to_check(&mut current, 8),
        Out::Refused {
            id: 8,
            reason: Reason::Memory
        }
    );
    assert!(!current.as_ref().unwrap().over());
    // Offer 7 again (after a dropped link): its own transfer ends `failed`, `memory`.
    assert_eq!(
        no_room_to_check(&mut current, 7),
        Out::Failed {
            id: 7,
            reason: Reason::Memory
        }
    );
    assert!(current.as_ref().unwrap().over());
}
