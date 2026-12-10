//! Firmware updates over the air, the device's side (spike #155, ADR 0015, proposed; the hub's
//! side is `packages/hub/src/update`, the wire format `packages/protocol` `update.ts`). Plain state
//! machines, host-tested; the firmware supplies the flash ([`Flash`]: ESP-IDF's `esp_ota_*` on the
//! board) and sends what they return.
//!
//! - **The offer** ([`Offer`], the hub's `update`) is checked before a byte is written
//!   ([`Receiver::start`]): nothing else under way, the running image proven, the version rule (not
//!   the same, not older unless the owner said so), the size, the battery.
//! - **The transfer** ([`Receiver`]): the device pulls ([`Out::Pull`]: the first byte it does not
//!   have and how many chunks may come), writes each chunk in order, pulls again every half window
//!   ([`PULL_EVERY`]), and hashes as it writes. A chunk it has already is skipped, a gap asks again
//!   from what it has. A dropped link keeps the receiver (the same boot): the hub's offer again
//!   resumes it. The first chunk's header is checked ([`check_header`]) before it is written.
//! - **The end:** the SHA-256 of what was written must be the offer's; then the flash's own check
//!   (`esp_ota_end`: ESP-IDF verifies the image) and the slot for the next boot; [`Out::Done`].
//! - **Proving itself** ([`Proof`]): a new image boots once as "pending". It is kept only when it
//!   has drawn its first frame and reached its pinned hub over the encrypted link (`welcome`),
//!   within [`PROOF_MS`]; otherwise the firmware marks it invalid and restarts into the slot
//!   before. A crash or a reset before that does the same through the bootloader.
//! - **The report** ([`report_at_boot`]): after the restart the device tells the hub what became
//!   of the update (`proven` or `rolled-back`), from two NVS keys it wrote before the restart.

use alloc::format;
use alloc::string::{String, ToString};
use sha2::{Digest, Sha256};

use crate::time::Ms;

/// The binary frame kind of an image chunk (hub → device, byte 0 inside the link's binary kind).
pub const CHUNK_FRAME: u8 = 0x02;
/// Bytes before a chunk's data: the kind, the offer's id (u32 LE), the offset (u32 LE).
pub const CHUNK_HEADER: usize = 9;
/// How many chunks may be outstanding (4 KB each: 32 KB of the heap at most, in the channel).
pub const WINDOW: u32 = 8;
/// Pull again after this many chunks are written.
pub const PULL_EVERY: u32 = WINDOW / 2;
/// Chunk sizes the device takes (the hub offers 4096, one flash sector).
pub const CHUNK_MIN: u32 = 512;
pub const CHUNK_MAX: u32 = 16384;
/// A new image must prove itself within this long after its boot.
pub const PROOF_MS: Ms = 120_000;
/// On the battery (no USB), an update starts only at or above this charge.
pub const BATTERY_MIN_PERCENT: u8 = 30;

/// NVS keys (namespace `shrimp`): the version the device restarted into for an update, written
/// before the restart and removed after the report; and why it rolled back, when the firmware
/// itself did it (a bootloader rollback leaves none: `reset`).
pub const NVS_TRIED: &str = "ota_try";
pub const NVS_WHY: &str = "ota_why";

/// The project name of ShrimpOS's images (the app description the firmware defines).
pub const PROJECT: &str = "shrimp-firmware";

/// The hub's offer (`update`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offer {
    pub id: u32,
    pub firmware: String,
    pub size: u32,
    pub sha256: [u8; 32],
    pub chunk: u32,
    /// The owner allowed an older version.
    pub downgrade: bool,
}

/// Why the device turns an offer down (`refused`) or a transfer ends (`failed`), as on the wire.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    Busy,
    Pending,
    Version,
    Same,
    Size,
    Battery,
    Slot,
    Header,
    Write,
    Hash,
    Image,
    Cancelled,
    Timeout,
    Reset,
}

impl Reason {
    pub fn name(self) -> &'static str {
        match self {
            Reason::Busy => "busy",
            Reason::Pending => "pending",
            Reason::Version => "version",
            Reason::Same => "same",
            Reason::Size => "size",
            Reason::Battery => "battery",
            Reason::Slot => "slot",
            Reason::Header => "header",
            Reason::Write => "write",
            Reason::Hash => "hash",
            Reason::Image => "image",
            Reason::Cancelled => "cancelled",
            Reason::Timeout => "timeout",
            Reason::Reset => "reset",
        }
    }

    pub fn from_name(s: &str) -> Option<Reason> {
        Some(match s {
            "busy" => Reason::Busy,
            "pending" => Reason::Pending,
            "version" => Reason::Version,
            "same" => Reason::Same,
            "size" => Reason::Size,
            "battery" => Reason::Battery,
            "slot" => Reason::Slot,
            "header" => Reason::Header,
            "write" => Reason::Write,
            "hash" => Reason::Hash,
            "image" => Reason::Image,
            "cancelled" => Reason::Cancelled,
            "timeout" => Reason::Timeout,
            "reset" => Reason::Reset,
            _ => return None,
        })
    }
}

/// What the device says next (`update-state`), or nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Out {
    None,
    Pull {
        id: u32,
        offset: u32,
        credit: u32,
    },
    Verifying {
        id: u32,
    },
    /// Written, checked, the slot chosen: restart now.
    Done {
        id: u32,
    },
    Refused {
        id: u32,
        reason: Reason,
    },
    Failed {
        id: u32,
        reason: Reason,
    },
}

impl Out {
    /// The `update-state` message, as JSON; None for [`Out::None`].
    pub fn to_json(&self) -> Option<String> {
        Some(match self {
            Out::None => return None,
            Out::Pull { id, offset, credit } => format!(
                r#"{{"t":"update-state","id":{id},"state":"pull","offset":{offset},"credit":{credit}}}"#
            ),
            Out::Verifying { id } => {
                format!(r#"{{"t":"update-state","id":{id},"state":"verifying"}}"#)
            }
            Out::Done { id } => format!(r#"{{"t":"update-state","id":{id},"state":"done"}}"#),
            Out::Refused { id, reason } => format!(
                r#"{{"t":"update-state","id":{id},"state":"refused","reason":"{}"}}"#,
                reason.name()
            ),
            Out::Failed { id, reason } => format!(
                r#"{{"t":"update-state","id":{id},"state":"failed","reason":"{}"}}"#,
                reason.name()
            ),
        })
    }
}

// ---------------------------------------------------------------------------------------------
// Versions

/// A firmware version: `major.minor.patch`, then `+` and the build (a commit). Only the core
/// orders: the build is a commit and orders nothing.
pub fn version_core(v: &str) -> Option<[u16; 3]> {
    let core = v.split('+').next()?;
    let mut it = core.split('.');
    let mut out = [0u16; 3];
    for o in out.iter_mut() {
        let p = it.next()?;
        if p.is_empty() || p.len() > 4 || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *o = p.parse().ok()?;
    }
    it.next().is_none().then_some(out)
}

/// The version rule: not the version running, not an older core unless the owner allowed it.
/// A running version that is no version (`dev`) takes anything newer than nothing.
pub fn version_ok(running: &str, offered: &str, downgrade: bool) -> Result<(), Reason> {
    if running == offered {
        return Err(Reason::Same);
    }
    let Some(new) = version_core(offered) else {
        return Err(Reason::Header);
    };
    match version_core(running) {
        Some(old) if new < old && !downgrade => Err(Reason::Version),
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------------------------------------
// The image's header

/// What the device reads from an image's first bytes (ESP-IDF's app image format).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppInfo {
    pub chip_id: u16,
    pub version: String,
    pub project: String,
}

/// Bytes [`check_header`] needs: the image header, the first segment's header, the app
/// description.
pub const HEADER_BYTES: usize = 24 + 8 + 256;

fn cstr(b: &[u8]) -> String {
    let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
    String::from_utf8_lossy(&b[..end]).into_owned()
}

/// Checks the first bytes of an offered image before any is written: the magic, this chip, the
/// app description's magic, ShrimpOS's project name, and the offer's version.
pub fn check_header(first: &[u8], chip_id: u16, offer: &Offer) -> Result<AppInfo, Reason> {
    if first.len() < HEADER_BYTES || first[0] != 0xE9 {
        return Err(Reason::Header);
    }
    let chip = u16::from_le_bytes([first[12], first[13]]);
    let d = &first[32..32 + 256];
    let magic = u32::from_le_bytes([d[0], d[1], d[2], d[3]]);
    let info = AppInfo {
        chip_id: chip,
        version: cstr(&d[16..48]),
        project: cstr(&d[48..80]),
    };
    if chip != chip_id || magic != 0xABCD_5432 || info.project != PROJECT {
        return Err(Reason::Header);
    }
    if info.version != offer.firmware {
        return Err(Reason::Header);
    }
    Ok(info)
}

// ---------------------------------------------------------------------------------------------
// The transfer

/// The free app slot, as the device writes it: begin (erase as it goes), write in order, then
/// finish (the flash's own check of the image, and the slot chosen for the next boot).
pub trait Flash {
    /// The slot's size in bytes; 0: there is no second slot (the factory table).
    fn slot_size(&self) -> u32;
    fn begin(&mut self, size: u32) -> Result<(), Reason>;
    fn write(&mut self, data: &[u8]) -> Result<(), Reason>;
    /// Check the whole image and make it the next boot.
    fn finish(&mut self) -> Result<(), Reason>;
    /// Give up what was written (the slot stays as it is; nothing boots it).
    fn abort(&mut self);
}

/// What the device knows about itself when an offer comes.
#[derive(Clone, Debug)]
pub struct Ctx<'a> {
    pub running: &'a str,
    /// The running image proved itself (not pending).
    pub proven: bool,
    pub chip_id: u16,
    /// On USB power.
    pub usb: bool,
    /// The fuel gauge, when known.
    pub battery_percent: Option<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    /// Taking chunks.
    Receiving,
    /// Finished: done, or failed (the receiver is dropped after its last [`Out`]).
    Over,
}

/// One update under way (one offer, one boot).
pub struct Receiver<F: Flash> {
    pub offer: Offer,
    flash: F,
    written: u32,
    /// Chunks written since the last pull.
    since_pull: u32,
    hasher: Sha256,
    phase: Phase,
    begun: bool,
}

impl<F: Flash> Receiver<F> {
    /// Takes an offer, or says why not (nothing is written then).
    pub fn start(offer: Offer, ctx: &Ctx, flash: F) -> Result<(Self, Out), Out> {
        let refuse = |reason| Out::Refused {
            id: offer.id,
            reason,
        };
        if !ctx.proven {
            return Err(refuse(Reason::Pending));
        }
        if let Err(r) = version_ok(ctx.running, &offer.firmware, offer.downgrade) {
            return Err(refuse(r));
        }
        if flash.slot_size() == 0 {
            return Err(refuse(Reason::Slot));
        }
        if offer.size as usize <= HEADER_BYTES
            || offer.size > flash.slot_size()
            || !(CHUNK_MIN..=CHUNK_MAX).contains(&offer.chunk)
        {
            return Err(refuse(Reason::Size));
        }
        if !ctx.usb && ctx.battery_percent.is_some_and(|p| p < BATTERY_MIN_PERCENT) {
            return Err(refuse(Reason::Battery));
        }
        let id = offer.id;
        let r = Receiver {
            offer,
            flash,
            written: 0,
            since_pull: 0,
            hasher: Sha256::new(),
            phase: Phase::Receiving,
            begun: false,
        };
        Ok((
            r,
            Out::Pull {
                id,
                offset: 0,
                credit: WINDOW,
            },
        ))
    }

    /// Bytes written so far.
    pub fn written(&self) -> u32 {
        self.written
    }

    /// Progress in whole percent.
    pub fn percent(&self) -> u8 {
        ((self.written as u64 * 100) / self.offer.size.max(1) as u64) as u8
    }

    pub fn over(&self) -> bool {
        self.phase == Phase::Over
    }

    /// The hub offered again (it came back after a dropped link): the same offer resumes from
    /// what was written; another one while this one runs is refused (`busy`).
    pub fn offered_again(&mut self, offer: &Offer) -> Out {
        if offer.id != self.offer.id || offer.sha256 != self.offer.sha256 {
            return Out::Refused {
                id: offer.id,
                reason: Reason::Busy,
            };
        }
        if self.phase != Phase::Receiving {
            return Out::None;
        }
        self.since_pull = 0;
        Out::Pull {
            id: self.offer.id,
            offset: self.written,
            credit: WINDOW,
        }
    }

    /// One chunk frame (the link's binary kind, its first byte [`CHUNK_FRAME`]).
    pub fn chunk(&mut self, frame: &[u8], ctx: &Ctx) -> Out {
        let Some((id, offset, data)) = parse_chunk(frame) else {
            return Out::None;
        };
        if id != self.offer.id || self.phase != Phase::Receiving {
            return Out::None;
        }
        if offset < self.written {
            // Already written (sent again after a resume): skip it.
            return Out::None;
        }
        if offset > self.written {
            // A gap (cannot happen on the ordered link; a hub's bug): ask again from what we have.
            self.since_pull = 0;
            return Out::Pull {
                id,
                offset: self.written,
                credit: WINDOW,
            };
        }
        let end = self.written as u64 + data.len() as u64;
        if data.is_empty() || data.len() as u32 > self.offer.chunk || end > self.offer.size as u64 {
            return self.fail(Reason::Size);
        }
        if !self.begun {
            if data.len() < HEADER_BYTES {
                return self.fail(Reason::Header);
            }
            if let Err(r) = check_header(data, ctx.chip_id, &self.offer) {
                return self.fail(r);
            }
            if let Err(r) = self.flash.begin(self.offer.size) {
                return self.fail(r);
            }
            self.begun = true;
        }
        if let Err(r) = self.flash.write(data) {
            return self.fail(r);
        }
        self.hasher.update(data);
        self.written = end as u32;
        if self.written == self.offer.size {
            return Out::Verifying { id };
        }
        self.since_pull += 1;
        if self.since_pull >= PULL_EVERY {
            self.since_pull = 0;
            return Out::Pull {
                id,
                offset: self.written,
                credit: WINDOW,
            };
        }
        Out::None
    }

    /// After [`Out::Verifying`] went out: the hash, then the flash's own check and the slot.
    pub fn verify(&mut self) -> Out {
        let id = self.offer.id;
        if self.phase != Phase::Receiving || self.written != self.offer.size {
            return Out::None;
        }
        let sum: [u8; 32] = core::mem::take(&mut self.hasher).finalize().into();
        if sum != self.offer.sha256 {
            return self.fail(Reason::Hash);
        }
        if let Err(r) = self.flash.finish() {
            self.phase = Phase::Over;
            return Out::Failed { id, reason: r };
        }
        self.phase = Phase::Over;
        Out::Done { id }
    }

    /// The hub withdrew the offer.
    pub fn cancel(&mut self, id: u32) -> Out {
        if id != self.offer.id || self.phase != Phase::Receiving {
            return Out::None;
        }
        self.fail(Reason::Cancelled)
    }

    fn fail(&mut self, reason: Reason) -> Out {
        if self.begun {
            self.flash.abort();
        }
        self.phase = Phase::Over;
        Out::Failed {
            id: self.offer.id,
            reason,
        }
    }
}

/// A chunk frame's parts: the offer's id, the offset, the data.
pub fn parse_chunk(frame: &[u8]) -> Option<(u32, u32, &[u8])> {
    if frame.len() < CHUNK_HEADER || frame[0] != CHUNK_FRAME {
        return None;
    }
    let id = u32::from_le_bytes([frame[1], frame[2], frame[3], frame[4]]);
    let offset = u32::from_le_bytes([frame[5], frame[6], frame[7], frame[8]]);
    Some((id, offset, &frame[CHUNK_HEADER..]))
}

/// Parses a 64-character lowercase hex SHA-256.
pub fn parse_sha256(hex: &str) -> Option<[u8; 32]> {
    let b = hex.as_bytes();
    if b.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, o) in out.iter_mut().enumerate() {
        let n = |c: u8| match c {
            b'0'..=b'9' => Some(c - b'0'),
            b'a'..=b'f' => Some(c - b'a' + 10),
            _ => None,
        };
        *o = n(b[2 * i])? << 4 | n(b[2 * i + 1])?;
    }
    Some(out)
}

// ---------------------------------------------------------------------------------------------
// Proving itself

/// What the firmware does about a new image.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Keep it: mark the running slot valid (`esp_ota_mark_app_valid_cancel_rollback`).
    Valid,
    /// Give it up: mark it invalid and restart into the slot before.
    Invalid(Reason),
}

/// The "prove itself, then mark valid" rule for an image that boots pending: it must draw its
/// first frame and reach its pinned hub over the encrypted link (`welcome` on `NK`) within
/// [`PROOF_MS`] of its boot. Not pending: nothing to prove.
#[derive(Clone, Debug)]
pub struct Proof {
    pending: bool,
    deadline: Ms,
    drew: bool,
    reached: bool,
    verdict: Option<Verdict>,
}

impl Proof {
    pub fn new(pending: bool, boot: Ms) -> Self {
        Proof {
            pending,
            deadline: boot + PROOF_MS,
            drew: false,
            reached: false,
            verdict: None,
        }
    }

    /// Still to prove itself.
    pub fn pending(&self) -> bool {
        self.pending && self.verdict.is_none()
    }

    /// The first frame is on the panel.
    pub fn drew(&mut self) -> Option<Verdict> {
        self.drew = true;
        self.check()
    }

    /// `welcome` came. Only the encrypted link to the pinned hub counts: the clear-text one
    /// proves nothing about the hub, and a device that lost its pin could not be updated again.
    pub fn welcomed(&mut self, encrypted: bool, pinned: bool) -> Option<Verdict> {
        if encrypted && pinned {
            self.reached = true;
        }
        self.check()
    }

    /// The clock moved: past the deadline, the image failed.
    pub fn tick(&mut self, now: Ms) -> Option<Verdict> {
        if self.pending() && now >= self.deadline {
            self.verdict = Some(Verdict::Invalid(Reason::Timeout));
            return self.verdict;
        }
        None
    }

    /// When [`Proof::tick`] must run next.
    pub fn next_at(&self) -> Option<Ms> {
        self.pending().then_some(self.deadline)
    }

    fn check(&mut self) -> Option<Verdict> {
        if self.pending() && self.drew && self.reached {
            self.verdict = Some(Verdict::Valid);
            return self.verdict;
        }
        None
    }
}

/// What the device tells the hub after a boot that followed an update.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Report {
    /// The image it restarted into runs and proved itself.
    Proven { firmware: String },
    /// It runs the slot before: `tried` did not prove itself.
    RolledBack { tried: String, reason: Reason },
}

impl Report {
    pub fn to_json(&self) -> String {
        match self {
            Report::Proven { firmware } => {
                format!(r#"{{"t":"update-state","state":"proven","firmware":"{firmware}"}}"#)
            }
            Report::RolledBack { tried, reason } => format!(
                r#"{{"t":"update-state","state":"rolled-back","firmware":"{tried}","reason":"{}"}}"#,
                reason.name()
            ),
        }
    }
}

/// From what NVS says (`tried`: [`NVS_TRIED`], `why`: [`NVS_WHY`]) and what runs: the report to
/// send once this boot's image is proven (or at once, after a rollback). None: no update to
/// report. A version in NVS that is not a version is dropped (it never goes into JSON).
pub fn report_at_boot(running: &str, tried: Option<&str>, why: Option<&str>) -> Option<Report> {
    let tried = tried.filter(|t| version_core(t).is_some() && t.len() <= 31)?;
    if tried == running {
        return Some(Report::Proven {
            firmware: tried.to_string(),
        });
    }
    Some(Report::RolledBack {
        tried: tried.to_string(),
        reason: why.and_then(Reason::from_name).unwrap_or(Reason::Reset),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;
    use alloc::vec::Vec;

    /// The slot as a byte vector, with failures on demand.
    #[derive(Default)]
    struct FakeFlash {
        slot: u32,
        data: Vec<u8>,
        begun: Option<u32>,
        finished: bool,
        aborted: bool,
        fail_write_at: Option<usize>,
        fail_finish: bool,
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
            if self.fail_finish {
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

    /// An image with a valid header for `version` and `len` bytes in all.
    fn image(version: &str, len: usize) -> Vec<u8> {
        let mut b = vec![0x5au8; len];
        b[0] = 0xE9;
        b[12..14].copy_from_slice(&13u16.to_le_bytes());
        let d = &mut b[32..32 + 256];
        d.fill(0);
        d[0..4].copy_from_slice(&0xABCD_5432u32.to_le_bytes());
        d[16..16 + version.len()].copy_from_slice(version.as_bytes());
        d[48..48 + PROJECT.len()].copy_from_slice(PROJECT.as_bytes());
        b
    }

    fn offer_for(img: &[u8], version: &str) -> Offer {
        Offer {
            id: 7,
            firmware: version.into(),
            size: img.len() as u32,
            sha256: Sha256::digest(img).into(),
            chunk: 4096,
            downgrade: false,
        }
    }

    fn ctx() -> Ctx<'static> {
        Ctx {
            running: "0.1.0+aaaaaaa",
            proven: true,
            chip_id: 13,
            usb: true,
            battery_percent: Some(100),
        }
    }

    fn frame(id: u32, offset: u32, data: &[u8]) -> Vec<u8> {
        let mut f = vec![CHUNK_FRAME];
        f.extend_from_slice(&id.to_le_bytes());
        f.extend_from_slice(&offset.to_le_bytes());
        f.extend_from_slice(data);
        f
    }

    /// Plays the hub: answers each pull with what it asks for (from `sent` on).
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
                        let o =
                            r.chunk(&frame(7, at, &img[at as usize..(at + n) as usize]), &ctx());
                        at += n;
                        if o != Out::None {
                            last = o;
                        }
                    }
                    sent = sent.max(at);
                    out = last;
                }
                Out::Verifying { .. } => return r.verify(),
                other => return other,
            }
        }
    }

    #[test]
    fn a_whole_image_pulled_in_windows_written_verified_done() {
        let img = image("0.1.1+bbbbbbb", 20 * 4096 + 123);
        let mut f = flash();
        let (mut r, first) =
            Receiver::start(offer_for(&img, "0.1.1+bbbbbbb"), &ctx(), &mut f).unwrap();
        assert_eq!(
            first,
            Out::Pull {
                id: 7,
                offset: 0,
                credit: WINDOW
            }
        );
        assert_eq!(serve(&mut r, &img, first), Out::Done { id: 7 });
        assert_eq!(r.percent(), 100);
        drop(r);
        assert_eq!(f.data, img);
        assert_eq!(f.begun, Some(img.len() as u32));
        assert!(f.finished && !f.aborted);
    }

    #[test]
    fn the_offer_is_refused_before_anything_is_written() {
        let img = image("0.1.1+bbbbbbb", 8192);
        let o = offer_for(&img, "0.1.1+bbbbbbb");
        let refused = |c: Ctx, o: Offer, slot: u32| {
            let mut f = flash();
            f.slot = slot;
            match Receiver::start(o, &c, &mut f) {
                Err(Out::Refused { reason, .. }) => {
                    assert!(f.begun.is_none());
                    Some(reason)
                }
                _ => None,
            }
        };
        let pending = Ctx {
            proven: false,
            ..ctx()
        };
        assert_eq!(refused(pending, o.clone(), 0x700000), Some(Reason::Pending));
        let same = Ctx {
            running: "0.1.1+bbbbbbb",
            ..ctx()
        };
        assert_eq!(refused(same, o.clone(), 0x700000), Some(Reason::Same));
        let newer = Ctx {
            running: "0.2.0+ccccccc",
            ..ctx()
        };
        assert_eq!(
            refused(newer.clone(), o.clone(), 0x700000),
            Some(Reason::Version)
        );
        let allowed = Offer {
            downgrade: true,
            ..o.clone()
        };
        assert_eq!(refused(newer, allowed, 0x700000), None);
        assert_eq!(refused(ctx(), o.clone(), 0), Some(Reason::Slot));
        assert_eq!(refused(ctx(), o.clone(), 4096), Some(Reason::Size));
        let low = Ctx {
            usb: false,
            battery_percent: Some(12),
            ..ctx()
        };
        assert_eq!(refused(low, o.clone(), 0x700000), Some(Reason::Battery));
        let low_on_usb = Ctx {
            battery_percent: Some(12),
            ..ctx()
        };
        assert_eq!(refused(low_on_usb, o, 0x700000), None);
    }

    #[test]
    fn a_header_for_another_chip_or_project_or_version_is_never_written() {
        for (bad, chip) in [
            (image("0.1.1+bbbbbbb", 8192), 9u16),
            (image("0.1.2+bbbbbbb", 8192), 13),
            (
                {
                    let mut i = image("0.1.1+bbbbbbb", 8192);
                    i[32 + 48] = b'X';
                    i
                },
                13,
            ),
        ] {
            let mut f = flash();
            let o = offer_for(&bad, "0.1.1+bbbbbbb");
            let c = Ctx {
                chip_id: chip,
                ..ctx()
            };
            let (mut r, _) = Receiver::start(o, &c, &mut f).unwrap();
            assert_eq!(
                r.chunk(&frame(7, 0, &bad[..4096]), &c),
                Out::Failed {
                    id: 7,
                    reason: Reason::Header
                }
            );
            drop(r);
            assert!(f.begun.is_none() && f.data.is_empty());
        }
    }

    #[test]
    fn a_dropped_link_resumes_where_it_was_and_skips_what_it_has() {
        let img = image("0.1.1+bbbbbbb", 10 * 4096);
        let mut f = flash();
        let o = offer_for(&img, "0.1.1+bbbbbbb");
        let (mut r, _) = Receiver::start(o.clone(), &ctx(), &mut f).unwrap();
        for i in 0..3u32 {
            r.chunk(
                &frame(
                    7,
                    i * 4096,
                    &img[(i * 4096) as usize..((i + 1) * 4096) as usize],
                ),
                &ctx(),
            );
        }
        // The link drops; the hub offers again.
        let again = r.offered_again(&o);
        assert_eq!(
            again,
            Out::Pull {
                id: 7,
                offset: 3 * 4096,
                credit: WINDOW
            }
        );
        // A chunk it has is skipped, a gap asks again.
        assert_eq!(r.chunk(&frame(7, 0, &img[..4096]), &ctx()), Out::None);
        assert_eq!(
            r.chunk(&frame(7, 5 * 4096, &img[5 * 4096..6 * 4096]), &ctx()),
            Out::Pull {
                id: 7,
                offset: 3 * 4096,
                credit: WINDOW
            }
        );
        assert_eq!(serve(&mut r, &img, again), Out::Done { id: 7 });
        drop(r);
        assert_eq!(f.data, img);
    }

    #[test]
    fn another_offer_while_one_runs_is_busy() {
        let img = image("0.1.1+bbbbbbb", 8192);
        let mut f = flash();
        let (mut r, _) = Receiver::start(offer_for(&img, "0.1.1+bbbbbbb"), &ctx(), &mut f).unwrap();
        let other = Offer {
            id: 8,
            ..offer_for(&img, "0.1.1+bbbbbbb")
        };
        assert_eq!(
            r.offered_again(&other),
            Out::Refused {
                id: 8,
                reason: Reason::Busy
            }
        );
    }

    #[test]
    fn a_damaged_image_fails_on_the_hash_and_never_becomes_the_boot_slot() {
        let img = image("0.1.1+bbbbbbb", 6 * 4096);
        let mut f = flash();
        let mut o = offer_for(&img, "0.1.1+bbbbbbb");
        o.sha256[0] ^= 1;
        let (mut r, first) = Receiver::start(o, &ctx(), &mut f).unwrap();
        assert_eq!(
            serve(&mut r, &img, first),
            Out::Failed {
                id: 7,
                reason: Reason::Hash
            }
        );
        drop(r);
        assert!(f.aborted && !f.finished);
    }

    #[test]
    fn a_write_or_the_flash_check_that_fails_ends_it() {
        let img = image("0.1.1+bbbbbbb", 6 * 4096);
        let mut f = flash();
        f.fail_write_at = Some(2 * 4096);
        let (mut r, first) =
            Receiver::start(offer_for(&img, "0.1.1+bbbbbbb"), &ctx(), &mut f).unwrap();
        assert_eq!(
            serve(&mut r, &img, first),
            Out::Failed {
                id: 7,
                reason: Reason::Write
            }
        );
        drop(r);
        assert!(f.aborted);
        let mut g = flash();
        g.fail_finish = true;
        let (mut r, first) =
            Receiver::start(offer_for(&img, "0.1.1+bbbbbbb"), &ctx(), &mut g).unwrap();
        assert_eq!(
            serve(&mut r, &img, first),
            Out::Failed {
                id: 7,
                reason: Reason::Image
            }
        );
    }

    #[test]
    fn cancel_aborts() {
        let img = image("0.1.1+bbbbbbb", 6 * 4096);
        let mut f = flash();
        let (mut r, _) = Receiver::start(offer_for(&img, "0.1.1+bbbbbbb"), &ctx(), &mut f).unwrap();
        r.chunk(&frame(7, 0, &img[..4096]), &ctx());
        assert_eq!(
            r.cancel(7),
            Out::Failed {
                id: 7,
                reason: Reason::Cancelled
            }
        );
        assert!(r.over());
        drop(r);
        assert!(f.aborted);
    }

    #[test]
    fn the_messages_are_the_protocols() {
        assert_eq!(
            Out::Pull {
                id: 7,
                offset: 4096,
                credit: 8
            }
            .to_json()
            .unwrap(),
            r#"{"t":"update-state","id":7,"state":"pull","offset":4096,"credit":8}"#
        );
        assert_eq!(
            Out::Refused {
                id: 7,
                reason: Reason::Battery
            }
            .to_json()
            .unwrap(),
            r#"{"t":"update-state","id":7,"state":"refused","reason":"battery"}"#
        );
        assert_eq!(
            Report::RolledBack {
                tried: "0.1.2+c".into(),
                reason: Reason::Timeout
            }
            .to_json(),
            r#"{"t":"update-state","state":"rolled-back","firmware":"0.1.2+c","reason":"timeout"}"#
        );
    }

    #[test]
    fn the_hubs_offer_and_cancel_parse_as_the_protocol_writes_them() {
        use crate::protocol::HubMessage;
        // As packages/protocol's UpdateOffer encodes it (JSON.stringify, the hub's order).
        let json = format!(
            r#"{{"t":"update","id":4294967295,"firmware":"0.1.1+bbbbbbb","size":5238000,"sha256":"{}","chunk":4096,"downgrade":true}}"#,
            "0f".repeat(32)
        );
        assert_eq!(
            HubMessage::parse(&json).unwrap(),
            HubMessage::Update(Offer {
                id: u32::MAX,
                firmware: "0.1.1+bbbbbbb".into(),
                size: 5_238_000,
                sha256: [0x0f; 32],
                chunk: 4096,
                downgrade: true,
            })
        );
        assert_eq!(
            HubMessage::parse(r#"{"t":"update-cancel","id":7}"#).unwrap(),
            HubMessage::UpdateCancel { id: 7 }
        );
        // A hash that is not one: ignored like an unknown message, never half an offer.
        let bad =
            r#"{"t":"update","id":1,"firmware":"0.1.1","size":9,"sha256":"XYZ","chunk":4096}"#;
        assert_eq!(HubMessage::parse(bad).unwrap(), HubMessage::Unknown);
    }

    #[test]
    fn versions() {
        assert_eq!(version_core("0.1.0+99cd132"), Some([0, 1, 0]));
        assert_eq!(version_core("0.10.2"), Some([0, 10, 2]));
        assert_eq!(version_core("931eac4-dirty"), None);
        assert_eq!(version_ok("0.1.0+a", "0.1.0+b", false), Ok(()));
        assert_eq!(
            version_ok("0.1.0+a", "0.0.9+b", false),
            Err(Reason::Version)
        );
        assert_eq!(version_ok("dev", "0.0.1", false), Ok(()));
        assert_eq!(parse_sha256(&"ab".repeat(32)), Some([0xab; 32]));
        assert_eq!(parse_sha256("AB"), None);
    }

    #[test]
    fn a_new_image_proves_itself_by_drawing_and_reaching_its_hub() {
        let mut p = Proof::new(true, 1_000);
        assert!(p.pending());
        assert_eq!(p.drew(), None);
        // The clear-text link, or no pin, proves nothing.
        assert_eq!(p.welcomed(false, true), None);
        assert_eq!(p.welcomed(true, false), None);
        assert_eq!(p.welcomed(true, true), Some(Verdict::Valid));
        assert!(!p.pending());
        assert_eq!(p.tick(1_000 + PROOF_MS), None);
    }

    #[test]
    fn an_image_that_never_reaches_its_hub_is_given_up_after_the_proof_time() {
        let mut p = Proof::new(true, 1_000);
        p.drew();
        assert_eq!(p.next_at(), Some(1_000 + PROOF_MS));
        assert_eq!(p.tick(PROOF_MS), None);
        assert_eq!(
            p.tick(1_000 + PROOF_MS),
            Some(Verdict::Invalid(Reason::Timeout))
        );
        assert_eq!(p.welcomed(true, true), None);
    }

    #[test]
    fn an_image_that_is_not_pending_has_nothing_to_prove() {
        let mut p = Proof::new(false, 0);
        assert_eq!(p.drew(), None);
        assert_eq!(p.welcomed(true, true), None);
        assert_eq!(p.tick(10 * PROOF_MS), None);
        assert_eq!(p.next_at(), None);
    }

    #[test]
    fn the_report_after_a_boot() {
        assert_eq!(report_at_boot("0.1.0+a", None, None), None);
        assert_eq!(
            report_at_boot("0.1.1+b", Some("0.1.1+b"), None),
            Some(Report::Proven {
                firmware: "0.1.1+b".into()
            })
        );
        assert_eq!(
            report_at_boot("0.1.0+a", Some("0.1.1+b"), Some("timeout")),
            Some(Report::RolledBack {
                tried: "0.1.1+b".into(),
                reason: Reason::Timeout
            })
        );
        // The bootloader rolled back (a crash, a reset): no reason was written.
        assert_eq!(
            report_at_boot("0.1.0+a", Some("0.1.1+b"), None),
            Some(Report::RolledBack {
                tried: "0.1.1+b".into(),
                reason: Reason::Reset
            })
        );
        assert_eq!(report_at_boot("0.1.0+a", Some("\"}junk"), None), None);
    }
}
