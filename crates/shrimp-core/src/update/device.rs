//! What the firmware keeps and works out around the [`Receiver`](super::Receiver) (ADR 0015;
//! epic #174's task 3), as pure functions, so the board's `ota.rs` is the ESP-IDF calls alone:
//!
//! - **The running image's bytes** ([`image_end`], [`hash_len`]): where an app image ends in its
//!   slot, and how many bytes to hash so the SHA-256 is the one a manifest of this image binds
//!   (the whole file, as the hub's `image.ts` and the manifest's `sha256` count it).
//! - **What is kept in NVS** ([`Kept`], over the link's [`Store`]): the running image's manifest,
//!   the image tried by the last update and its offer, why it went back, the floor. The steps:
//!   [`trying`] before the slot is checked and chosen, [`untry`] when that fails, [`proved`]
//!   when the new image proved itself, [`rolling_back`] when its time ran out, [`reported`] once
//!   the hub heard the outcome.
//! - **The words** ([`short_hash`], [`firmware_text`], [`from_to`]): an image is shown by its
//!   short hash and the release its kept manifest names, never by anything inside the image (it
//!   carries no version: ADR 0015, 5.4).
//!
//! Every value is a blob (NVS keys typed otherwise are not read as these: the spike's typed keys
//! of the same names are removed by the firmware at boot).

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use super::{
    raised_floor, report_at_boot, Manifest, Reason, Report, Running, TrustedKeys, NVS_FLOOR,
    NVS_RUNNING, NVS_TRIED, NVS_TRIED_ID, NVS_WHY,
};
use crate::link::store::Store;
use crate::time::Ms;

// ---------------------------------------------------------------------------------------------
// The running image's bytes

/// An ESP-IDF app image's first byte.
pub const IMAGE_MAGIC: u8 = 0xE9;
const IMAGE_HEADER: u32 = 24;
const SEGMENT_HEADER: u32 = 8;
const MAX_SEGMENTS: u8 = 16;

/// Where an app image ends in its slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ImageEnd {
    /// The image's length: the header, the segments, the checksum padded to 16 bytes and, when
    /// the header says so, the SHA-256 ESP-IDF appends.
    pub len: u32,
    /// Where the appended SHA-256 starts (None: the image has none).
    pub appended: Option<u32>,
}

/// Walks an app image (ESP-IDF's "App Image Format", the same walk as the hub's `image.ts`):
/// the header, each segment's header and length, the checksum byte at the end of a 16-byte
/// padding, then the appended SHA-256. `read(offset, buf)` reads the slot from its start; `max`
/// is the slot's size. None: not an image, or one that runs past the slot.
pub fn image_end(mut read: impl FnMut(u32, &mut [u8]) -> bool, max: u32) -> Option<ImageEnd> {
    let mut h = [0u8; IMAGE_HEADER as usize];
    if max < IMAGE_HEADER
        || !read(0, &mut h)
        || h[0] != IMAGE_MAGIC
        || h[1] == 0
        || h[1] > MAX_SEGMENTS
    {
        return None;
    }
    let mut at = IMAGE_HEADER;
    for _ in 0..h[1] {
        let mut s = [0u8; SEGMENT_HEADER as usize];
        if at.checked_add(SEGMENT_HEADER)? > max || !read(at, &mut s) {
            return None;
        }
        let len = u32::from_le_bytes([s[4], s[5], s[6], s[7]]);
        at = at.checked_add(SEGMENT_HEADER)?.checked_add(len)?;
        if at > max {
            return None;
        }
    }
    // The checksum is the last byte of a padding to 16.
    at += 15 - (at % 16) + 1;
    let appended = (h[23] == 1).then_some(at);
    let len = at + if appended.is_some() { 32 } else { 0 };
    (len <= max).then_some(ImageEnd { len, appended })
}

/// How many bytes of the running slot to hash: the kept manifest's size when it is at least the
/// image's own end and fits the slot (an image tool may pad the file after the image's end, and
/// the manifest binds the whole file), else the image's end. When those bytes do not hash to the
/// kept manifest's SHA-256 (it names another image: a cable flash since), the firmware hashes
/// the image's end instead (`hash_len(end, None, slot)`), so a cable image is shown by the hash
/// of its own bytes.
pub fn hash_len(end: u32, kept_size: Option<u32>, slot: u32) -> u32 {
    match kept_size {
        Some(s) if s >= end && s <= slot => s,
        _ => end,
    }
}

// ---------------------------------------------------------------------------------------------
// What is kept in NVS

/// What the firmware keeps about updates (namespace `shrimp`, all blobs): the manifest of the
/// image that runs ([`NVS_RUNNING`], 256 bytes), the manifest and offer id of the image the last
/// update restarted into ([`NVS_TRIED`], [`NVS_TRIED_ID`]: u32 LE), why it went back when the
/// firmware rolled it back ([`NVS_WHY`], a [`Reason`]'s name), and the floor ([`NVS_FLOOR`], u32
/// LE). A value that does not read counts as none (the floor as 0).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Kept {
    pub running: Option<Vec<u8>>,
    pub tried: Option<Vec<u8>>,
    pub tried_id: Option<u32>,
    pub why: Option<String>,
    pub floor: u32,
}

fn blob<S: Store>(s: &S, key: &str, buf: &mut [u8]) -> Option<Vec<u8>> {
    let n = s.get(key, buf).ok()??;
    Some(buf[..n].to_vec())
}

fn u32_of<S: Store>(s: &S, key: &str) -> Option<u32> {
    let mut b = [0u8; 4];
    (s.get(key, &mut b).ok()?? == 4).then(|| u32::from_le_bytes(b))
}

impl Kept {
    pub fn load<S: Store>(s: &S) -> Kept {
        let mut m = [0u8; shrimp_manifest::BYTES];
        let mut why = [0u8; 16];
        Kept {
            running: blob(s, NVS_RUNNING, &mut m),
            tried: blob(s, NVS_TRIED, &mut m),
            tried_id: u32_of(s, NVS_TRIED_ID),
            why: blob(s, NVS_WHY, &mut why).and_then(|b| String::from_utf8(b).ok()),
            floor: u32_of(s, NVS_FLOOR).unwrap_or(0),
        }
    }

    /// The image that runs, as the offer's checks see it (`sha256`: its own, [`hash_len`]'s).
    pub fn running_image(&self, sha256: [u8; 32]) -> Running {
        Running::from_kept(self.running.as_deref(), sha256)
    }

    /// The release a kept manifest names for the image that runs: its own, or, while it is to
    /// prove itself, the manifest it was tried with. None: a cable image.
    pub fn release(&self, sha256: &[u8; 32]) -> Option<String> {
        [self.running.as_deref(), self.tried.as_deref()]
            .into_iter()
            .flatten()
            .filter_map(|b| Manifest::parse(b).ok())
            .find(|m| m.sha256 == *sha256)
            .map(|m| m.version.into())
    }

    /// Whether a proof of the image that runs may not have been kept in full: the tried manifest
    /// names this image and no reason says the firmware gave it up. The boot that proved it
    /// marked it valid with ESP-IDF first, then kept its manifest and floor ([`proved`]); a power
    /// cut in between would lose them for good. At a boot that is not pending the firmware runs
    /// [`proved`] again then (it writes only what is missing).
    pub fn proof_to_finish(&self, sha256: &[u8; 32]) -> bool {
        self.why.is_none()
            && self
                .tried
                .as_deref()
                .and_then(|b| Manifest::parse(b).ok())
                .is_some_and(|m| m.sha256 == *sha256)
    }

    /// The report this boot owes the hub, if the last update's outcome was not told yet.
    pub fn report(&self, sha256: [u8; 32]) -> Option<Report> {
        report_at_boot(
            sha256,
            self.tried.as_deref(),
            self.tried_id,
            self.why.as_deref(),
        )
    }
}

/// Every byte is in and hashed ([`super::Out::Verifying`]): before the slot is checked and
/// chosen, keep what the next boot reports on (the manifest, the offer's id); a reason left by
/// an earlier rollback goes. Written **before** the slot is chosen, so a power cut between the
/// two leaves a report the hub can read ("went back"), never a new image nobody reports on.
pub fn trying<S: Store>(s: &mut S, manifest: &[u8], id: u32) -> Result<(), S::Error> {
    s.remove(NVS_WHY)?;
    s.set(NVS_TRIED_ID, &id.to_le_bytes())?;
    s.set(NVS_TRIED, manifest)
}

/// The check failed (nothing was chosen for the next boot): nothing to report.
pub fn untry<S: Store>(s: &mut S) -> Result<(), S::Error> {
    s.remove(NVS_TRIED)?;
    s.remove(NVS_TRIED_ID)
}

/// This boot's image proved itself. When it is the image tried (its manifest names this
/// image's SHA-256), that manifest becomes the running one and the floor rises, only from a
/// release ([`raised_floor`], checked again against the keys this firmware trusts). Returns the
/// floor now. The try stays until [`reported`]. Writes only what changes, so running it again
/// ([`Kept::proof_to_finish`]) costs nothing.
pub fn proved<S: Store>(
    s: &mut S,
    kept: &Kept,
    sha256: &[u8; 32],
    keys: &TrustedKeys,
) -> Result<u32, S::Error> {
    let Some(tried) = kept.tried.as_deref() else {
        return Ok(kept.floor);
    };
    match Manifest::parse(tried) {
        Ok(m) if m.sha256 == *sha256 => {}
        _ => return Ok(kept.floor),
    }
    if kept.running.as_deref() != Some(tried) {
        s.set(NVS_RUNNING, tried)?;
    }
    let floor = raised_floor(kept.floor, tried, keys);
    if floor != kept.floor {
        s.set(NVS_FLOOR, &floor.to_le_bytes())?;
    }
    Ok(floor)
}

/// The new image did not prove itself in time: the reason, for the report the image before
/// sends after the restart.
pub fn rolling_back<S: Store>(s: &mut S, reason: Reason) -> Result<(), S::Error> {
    s.set(NVS_WHY, reason.name().as_bytes())
}

/// The hub heard the outcome (`proven` or `rolled-back` went out): the try is forgotten.
pub fn reported<S: Store>(s: &mut S) -> Result<(), S::Error> {
    s.remove(NVS_TRIED)?;
    s.remove(NVS_TRIED_ID)?;
    s.remove(NVS_WHY)
}

/// How long the firmware waits before it tries to keep a proof again ([`Keeping`]).
pub const KEEP_RETRY_MS: Ms = 10_000;

/// Keeping this boot's proof (#283). An image that proved itself is marked valid with ESP-IDF
/// first; then [`proved`] keeps its manifest as the running one and raises the floor. Until that
/// has held, the hub does not hear the outcome: telling it means [`reported`], which forgets the
/// try, and with the try gone no later boot could finish the proof ([`Kept::proof_to_finish`]):
/// the device would judge offers by the image before's manifest and keep its floor. So while a
/// keep is owed the report waits ([`Keeping::holds_report`]) and the firmware tries again every
/// [`KEEP_RETRY_MS`] ([`Keeping::due`]); a write that fails, or no memory for the check's stack,
/// is one more try later, never a report.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Keeping {
    owed: bool,
    next_at: Ms,
}

impl Keeping {
    /// The image is valid (marked this boot, or found valid with [`Kept::proof_to_finish`]): a
    /// keep is owed, due at once.
    pub fn owe(&mut self) {
        *self = Keeping {
            owed: true,
            next_at: Ms::MIN,
        };
    }

    /// Whether to run [`proved`] now.
    pub fn due(&self, now: Ms) -> bool {
        self.owed && now >= self.next_at
    }

    /// What the try did: `kept` when [`proved`] ran and every write held.
    pub fn tried(&mut self, kept: bool, now: Ms) {
        if kept {
            *self = Keeping::default();
        } else {
            self.next_at = now.saturating_add(KEEP_RETRY_MS);
        }
    }

    /// While a keep is owed the report waits.
    pub fn holds_report(&self) -> bool {
        self.owed
    }
}

// ---------------------------------------------------------------------------------------------
// The words

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// An image's short hash, as people see it ("firmware 5c25cc2", ADR 0015, 5.5; the hub's
/// `shortHash`): the first 7 hex digits of its SHA-256.
pub fn short_hash(sha256: &[u8; 32]) -> String {
    let mut h = hex(&sha256[..4]);
    h.truncate(7);
    h
}

/// What `hello`, pairing and the tiles say the firmware is (at most 32 bytes, `hello`'s
/// limit): `0.3.0+5c25cc2`, the release its kept manifest names and its short hash; a cable
/// image (no manifest for it) only its short hash.
pub fn firmware_text(release: Option<&str>, sha256: &[u8; 32]) -> String {
    let short = short_hash(sha256);
    match release.filter(|r| !r.is_empty()) {
        Some(r) => {
            let mut end = r.len().min(24);
            while !r.is_char_boundary(end) {
                end -= 1;
            }
            format!("{}+{short}", &r[..end])
        }
        None => short,
    }
}

/// The update screen's second line: from the release that runs to the one coming
/// (`0.2.4 to 0.3.0`). Where they would read the same, or the running image has no release
/// (a cable image), the short hashes say it (`5c25cc2 to 0.3.0`, `5c25cc2 to 9a1b2c3`).
pub fn from_to(release: Option<&str>, running: &[u8; 32], to: &Manifest) -> String {
    let from = release.filter(|r| !r.is_empty());
    let next = Some(to.version).filter(|v| !v.is_empty());
    match (from, next) {
        (Some(a), Some(b)) if a == b => {
            format!("{} to {}", short_hash(running), short_hash(&to.sha256))
        }
        (a, b) => format!(
            "{} to {}",
            a.map_or_else(|| short_hash(running), String::from),
            b.map_or_else(|| short_hash(&to.sha256), String::from)
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::link::store::tests::{desk_board, Map};
    use crate::link::store::KEYS;
    use crate::update::{Signer, BOARD_C6, CHIP_C6, LAYOUT, PROJECT};
    use alloc::vec;
    use ed25519_dalek::SigningKey;
    use sha2::{Digest, Sha256};

    /// An image of `segments` (their data lengths) as ESP-IDF lays it out, with the appended hash
    /// when `hashed`, and `pad` bytes of padding after it (as an image tool may add).
    fn image(segments: &[u32], hashed: bool, pad: usize) -> Vec<u8> {
        let mut b = vec![0u8; 24];
        b[0] = IMAGE_MAGIC;
        b[1] = segments.len() as u8;
        b[12..14].copy_from_slice(&CHIP_C6.to_le_bytes());
        b[23] = hashed as u8;
        let mut checksum = 0xEFu8;
        for (i, &len) in segments.iter().enumerate() {
            b.extend_from_slice(&0x4200_0000u32.to_le_bytes());
            b.extend_from_slice(&len.to_le_bytes());
            for j in 0..len {
                let v = (i as u32 * 7 + j) as u8;
                checksum ^= v;
                b.push(v);
            }
        }
        while b.len() % 16 != 15 {
            b.push(0);
        }
        b.push(checksum);
        if hashed {
            let h = Sha256::digest(&b);
            b.extend_from_slice(&h);
        }
        b.extend(core::iter::repeat_n(0xFF, pad));
        b
    }

    fn reader(b: &[u8]) -> impl FnMut(u32, &mut [u8]) -> bool + '_ {
        move |at, buf| {
            let (at, n) = (at as usize, buf.len());
            if at + n > b.len() {
                return false;
            }
            buf.copy_from_slice(&b[at..at + n]);
            true
        }
    }

    #[test]
    fn the_image_ends_where_esp_idf_says() {
        // Lengths that land on, before and past the 16-byte padding.
        for segs in [vec![256], vec![256, 13], vec![255, 1, 4096], vec![9; 16]] {
            for hashed in [true, false] {
                let img = image(&segs, hashed, 0);
                let mut slot = img.clone();
                slot.extend(core::iter::repeat_n(0xFF, 5000)); // the rest of the slot, erased
                let end = image_end(reader(&slot), slot.len() as u32).unwrap();
                assert_eq!(end.len as usize, img.len(), "{segs:?} hashed={hashed}");
                let appended = end.appended.map(|a| a as usize);
                assert_eq!(appended, hashed.then(|| img.len() - 32));
                if let Some(a) = appended {
                    assert_eq!(&img[a..], Sha256::digest(&img[..a]).as_slice());
                }
            }
        }
    }

    #[test]
    fn what_is_not_an_image_or_runs_past_the_slot_has_no_end() {
        let img = image(&[300], true, 0);
        let n = img.len() as u32;
        assert!(image_end(reader(&img), n).is_some());
        assert_eq!(image_end(reader(&img), n - 1), None, "past the slot");
        let mut bad = img.clone();
        bad[0] = 0xFF; // an erased slot
        assert_eq!(image_end(reader(&bad), n), None);
        let mut bad = img.clone();
        bad[1] = 0;
        assert_eq!(image_end(reader(&bad), n), None, "no segments");
        let mut bad = img.clone();
        bad[1] = 17;
        assert_eq!(image_end(reader(&bad), n), None, "too many segments");
        let mut bad = img.clone();
        bad[28..32].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(
            image_end(reader(&bad), n),
            None,
            "a segment as long as the address space"
        );
        assert_eq!(image_end(|_, _| false, n), None, "a read that fails");
        assert_eq!(image_end(reader(&img[..10]), 10), None);
    }

    #[test]
    fn the_hash_covers_the_bytes_the_manifest_signed() {
        // The file a manifest signed may carry padding after the image's end: hashing that many
        // bytes of the slot gives the file's SHA-256.
        let file = image(&[400, 20], true, 48);
        let end = image_end(reader(&file), file.len() as u32).unwrap().len;
        assert_eq!(end as usize, file.len() - 48);
        let n = hash_len(end, Some(file.len() as u32), 0x70_0000);
        assert_eq!(n as usize, file.len());
        // No kept manifest, or one smaller than the image or larger than the slot: the image's end.
        assert_eq!(hash_len(end, None, 0x70_0000), end);
        assert_eq!(hash_len(end, Some(end - 1), 0x70_0000), end);
        assert_eq!(hash_len(end, Some(0x70_0001), 0x70_0000), end);
    }

    fn key(b: u8) -> SigningKey {
        SigningKey::from_bytes(&[b; 32])
    }

    fn manifest(sha: [u8; 32], order: u32, floor: u32, version: &str, k: &SigningKey) -> Vec<u8> {
        let mut m = Manifest {
            name: PROJECT,
            version,
            order,
            min_order: 0,
            floor,
            protocol: 3,
            chip: CHIP_C6,
            board: BOARD_C6,
            layout: LAYOUT,
            size: 5_000_000,
            sha256: sha,
            key_id: [0; 8],
            signature: [0; 64],
        };
        m.sign(k).unwrap().to_vec()
    }

    #[test]
    fn a_proof_not_kept_holds_the_report_and_is_tried_again() {
        let mut k = Keeping::default();
        assert!(!k.due(0) && !k.holds_report());
        k.owe();
        assert!(k.due(-5) && k.holds_report());
        // No memory for the check's stack, or a write that failed: later, and no report.
        k.tried(false, 1_000);
        assert!(!k.due(1_000) && !k.due(1_000 + KEEP_RETRY_MS - 1));
        assert!(k.holds_report());
        assert!(k.due(1_000 + KEEP_RETRY_MS));
        k.tried(false, 1_000 + KEEP_RETRY_MS);
        assert!(k.holds_report() && !k.due(1_000 + KEEP_RETRY_MS));
        // Kept: the report may go, nothing more is due.
        k.tried(true, 30_000);
        assert!(!k.holds_report() && !k.due(i64::MAX));
    }

    #[test]
    fn a_proof_not_kept_stays_to_finish_until_reported() {
        // What the report must wait for: the try is what lets a later boot finish the proof.
        let mut s = Map::default();
        trying(&mut s, &manifest(NEW, 1, 0, "0.4.0", &key(0x40)), 7).unwrap();
        let k = Kept::load(&s);
        assert!(k.proof_to_finish(&NEW));
        reported(&mut s).unwrap();
        assert!(!Kept::load(&s).proof_to_finish(&NEW));
    }

    /// `proved` with what is kept now.
    fn proved_now(s: &mut Map, sha: &[u8; 32], keys: &TrustedKeys) -> Result<u32, &'static str> {
        let k = Kept::load(s);
        proved(s, &k, sha, keys)
    }

    const OLD: [u8; 32] = [0x11; 32];
    const NEW: [u8; 32] = [0x22; 32];

    fn trusted<'a>(release: &'a [[u8; 32]]) -> TrustedKeys<'a> {
        TrustedKeys {
            release,
            revoked: &[],
            hub: Some(*key(0x60).verifying_key().as_bytes()),
        }
    }

    #[test]
    fn an_update_that_proves_itself_is_kept_and_reported_once() {
        let release = [*key(0x40).verifying_key().as_bytes()];
        let keys = trusted(&release);
        let mut s = desk_board();
        let before = s.blobs.clone();
        // A cable image runs: nothing kept, order 0, no report.
        let k = Kept::load(&s);
        assert_eq!(k, Kept::default());
        assert_eq!(k.running_image(OLD).order, 0);
        assert_eq!(k.report(OLD), None);
        // A release (order 40, floor 30) is written and checked: the try is kept first.
        let m = manifest(NEW, 40, 30, "0.3.0", &key(0x40));
        rolling_back(&mut s, Reason::Timeout).unwrap(); // a reason left from before
        trying(&mut s, &m, 9).unwrap();
        // After the restart into it: pending, the report waits for the proof.
        let k = Kept::load(&s);
        assert_eq!(
            k.why, None,
            "an earlier rollback's reason went with the new try"
        );
        assert_eq!((k.tried.as_deref(), k.tried_id), (Some(&m[..]), Some(9)));
        assert_eq!(k.running_image(NEW).order, 0, "not its own until proven");
        assert_eq!(
            k.release(&NEW).as_deref(),
            Some("0.3.0"),
            "named while it proves itself"
        );
        assert_eq!(k.release(&OLD), None);
        assert_eq!(
            proved(&mut s, &k, &NEW, &keys).unwrap(),
            30,
            "a release raises the floor"
        );
        let k = Kept::load(&s);
        assert_eq!(k.running_image(NEW).order, 40);
        assert_eq!(k.release(&NEW).as_deref(), Some("0.3.0"));
        assert_eq!(k.floor, 30);
        assert_eq!(
            k.report(NEW),
            Some(Report::Proven {
                id: Some(9),
                order: 40,
                image: NEW
            })
        );
        // A restart before the report went out reports it then; once it went, nothing more.
        reported(&mut s).unwrap();
        let k = Kept::load(&s);
        assert_eq!(k.report(NEW), None);
        assert_eq!(k.running_image(NEW).order, 40);
        // Only update keys were added; nothing the board had changed.
        for (key, v) in &before {
            assert_eq!(s.blobs.get(key), Some(v), "{key} changed");
        }
        let mut added: Vec<_> = s
            .blobs
            .keys()
            .filter(|k| !before.contains_key(*k))
            .collect();
        added.sort();
        assert_eq!(added, ["fw_floor", "fw_manifest"]);
    }

    #[test]
    fn a_proof_cut_short_by_power_is_finished_at_the_next_boot() {
        // Review of #191: ESP-IDF marked the image valid, then the power went before `proved`
        // kept its manifest and floor (or between the two).
        let release = [*key(0x40).verifying_key().as_bytes()];
        let keys = trusted(&release);
        let m = manifest(NEW, 40, 30, "0.3.0", &key(0x40));
        for cut in 0..2 {
            let mut s = Map::default();
            trying(&mut s, &m, 9).unwrap();
            s.fail_after = Some(s.writes + cut);
            assert!(proved_now(&mut s, &NEW, &keys).is_err(), "cut {cut}");
            s.fail_after = None;
            // The next boot: not pending (the mark held), the try names the image that runs.
            let k = Kept::load(&s);
            assert!(k.proof_to_finish(&NEW));
            assert!(
                !k.proof_to_finish(&OLD),
                "another image runs: nothing to finish"
            );
            assert_eq!(proved(&mut s, &k, &NEW, &keys).unwrap(), 30);
            let k = Kept::load(&s);
            assert_eq!((k.running_image(NEW).order, k.floor), (40, 30));
            // Again: nothing is written.
            let writes = s.writes;
            assert_eq!(proved(&mut s, &k, &NEW, &keys).unwrap(), 30);
            assert_eq!(s.writes, writes);
        }
        // An image the firmware gave up has nothing to finish, even if it runs again.
        let mut s = Map::default();
        trying(&mut s, &m, 9).unwrap();
        rolling_back(&mut s, Reason::Timeout).unwrap();
        assert!(!Kept::load(&s).proof_to_finish(&NEW));
    }

    #[test]
    fn only_a_release_raises_the_floor_and_it_never_falls() {
        let release = [*key(0x40).verifying_key().as_bytes()];
        let keys = trusted(&release);
        let mut s = Map::default();
        // A hub-signed build with floor 50: proven, kept as running, the floor stays 0.
        let m = manifest(NEW, 41, 50, "0.3.0", &key(0x60));
        assert_eq!(keys.signer(&Manifest::parse(&m).unwrap()), Signer::Hub);
        trying(&mut s, &m, 1).unwrap();
        assert_eq!(proved_now(&mut s, &NEW, &keys).unwrap(), 0);
        assert_eq!(Kept::load(&s).running_image(NEW).order, 41);
        assert!(!s.blobs.contains_key(NVS_FLOOR));
        // A release with a lower floor than kept: the floor stays.
        s.set(NVS_FLOOR, &60u32.to_le_bytes()).unwrap();
        let m = manifest(OLD, 42, 30, "0.3.1", &key(0x40));
        trying(&mut s, &m, 2).unwrap();
        assert_eq!(proved_now(&mut s, &OLD, &keys).unwrap(), 60);
        // A release key revoked since: its floor counts for nothing (and nothing installs).
        let revoked = [shrimp_manifest::key_id(&release[0])];
        let keys2 = TrustedKeys {
            revoked: &revoked,
            ..trusted(&release)
        };
        let m = manifest(NEW, 43, 90, "0.3.2", &key(0x40));
        s.set(NVS_FLOOR, &0u32.to_le_bytes()).unwrap();
        trying(&mut s, &m, 3).unwrap();
        assert_eq!(proved_now(&mut s, &NEW, &keys2).unwrap(), 0);
    }

    #[test]
    fn an_image_that_went_back_is_reported_with_its_reason() {
        let release: [[u8; 32]; 0] = [];
        let keys = trusted(&release);
        let mut s = Map::default();
        let m = manifest(NEW, 5, 0, "0.3.0", &key(0x60));
        // The 2-minute rule: the firmware keeps why, then the bootloader boots the slot before.
        trying(&mut s, &m, 4).unwrap();
        rolling_back(&mut s, Reason::Timeout).unwrap();
        let k = Kept::load(&s);
        // The old image runs (it is not pending: no proof, so `proved` is never called).
        assert_eq!(
            k.report(OLD),
            Some(Report::RolledBack {
                id: Some(4),
                order: 5,
                image: NEW,
                reason: Reason::Timeout
            })
        );
        assert_eq!(
            k.running_image(OLD).order,
            0,
            "the kept manifest did not change"
        );
        // A crash, the watchdog or a power cut before the proof: no reason kept, `reset`.
        let mut s = Map::default();
        trying(&mut s, &m, 4).unwrap();
        assert!(matches!(
            Kept::load(&s).report(OLD),
            Some(Report::RolledBack {
                reason: Reason::Reset,
                ..
            })
        ));
        // `proved` on an image that is not the one tried keeps nothing.
        assert_eq!(proved_now(&mut s, &OLD, &keys).unwrap(), 0);
        assert!(!s.blobs.contains_key(NVS_RUNNING));
        // The slot's check failed: nothing chosen, nothing to report.
        untry(&mut s).unwrap();
        assert_eq!(Kept::load(&s).report(OLD), None);
    }

    #[test]
    fn a_cable_flash_since_counts_for_nothing() {
        let release = [*key(0x40).verifying_key().as_bytes()];
        let keys = trusted(&release);
        let mut s = Map::default();
        let m = manifest(NEW, 40, 30, "0.3.0", &key(0x40));
        trying(&mut s, &m, 1).unwrap();
        proved_now(&mut s, &NEW, &keys).unwrap();
        reported(&mut s).unwrap();
        // Another image flashed by cable: order 0, no release, shown by its hash; the floor stays.
        let k = Kept::load(&s);
        assert_eq!(k.running_image(OLD).order, 0);
        assert_eq!(k.release(&OLD), None);
        assert_eq!(firmware_text(k.release(&OLD).as_deref(), &OLD), "1111111");
        assert_eq!(k.floor, 30);
    }

    #[test]
    fn values_that_do_not_read_count_as_none() {
        let mut s = Map::default();
        s.set(NVS_FLOOR, &[1, 0]).unwrap(); // the spike's u16, had it been a blob
        s.set(NVS_TRIED_ID, &[1, 2, 3]).unwrap();
        s.set(NVS_WHY, &[0xFF, 0xFE]).unwrap();
        s.set(NVS_RUNNING, &[0u8; 300]).unwrap(); // longer than a manifest: a read error
        let k = Kept::load(&s);
        assert_eq!(k, Kept::default());
        assert_eq!(k.report(OLD), None);
    }

    #[test]
    fn the_update_keys_fit_nvs_and_are_their_own() {
        for k in [NVS_RUNNING, NVS_TRIED, NVS_TRIED_ID, NVS_WHY, NVS_FLOOR] {
            assert!(k.len() <= 15, "{k}");
            assert!(!KEYS.contains(&k), "{k} is the link store's");
        }
    }

    #[test]
    fn the_words() {
        let sha = {
            let mut s = [0u8; 32];
            s[..4].copy_from_slice(&[0x5c, 0x25, 0xcc, 0x2f]);
            s
        };
        assert_eq!(short_hash(&sha), "5c25cc2");
        assert_eq!(firmware_text(Some("0.3.0"), &sha), "0.3.0+5c25cc2");
        assert_eq!(firmware_text(None, &sha), "5c25cc2");
        assert_eq!(firmware_text(Some(""), &sha), "5c25cc2");
        // At most 32 bytes (hello's limit), however long the release.
        let long = "0.3.0-pre.20261212.1234567890abcdef";
        let t = firmware_text(Some(long), &sha);
        assert!(t.len() <= 32 && t.ends_with("+5c25cc2"), "{t}");
        let t = firmware_text(Some("ééééééééééééééééééééé"), &sha);
        assert!(t.len() <= 32, "{t}");

        let k = key(0x60);
        let to = manifest(NEW, 2, 0, "0.3.0", &k);
        let to = Manifest::parse(&to).unwrap();
        assert_eq!(from_to(Some("0.2.4"), &OLD, &to), "0.2.4 to 0.3.0");
        assert_eq!(from_to(None, &OLD, &to), "1111111 to 0.3.0");
        // The same release on both sides (a development build): the hashes.
        assert_eq!(from_to(Some("0.3.0"), &OLD, &to), "1111111 to 2222222");
        let blank = manifest(NEW, 2, 0, "", &k);
        let blank = Manifest::parse(&blank).unwrap();
        assert_eq!(from_to(Some("0.2.4"), &OLD, &blank), "0.2.4 to 2222222");
        assert_eq!(from_to(None, &OLD, &blank), "1111111 to 2222222");
    }
}
