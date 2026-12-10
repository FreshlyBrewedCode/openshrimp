//! Firmware updates over the air, the device's side (spike #155, ADR 0015, proposed; the hub's
//! side is `packages/hub/src/update`, the wire format `packages/protocol` `update.ts`, the signed
//! manifest `crates/shrimp-manifest`). Plain state machines, host-tested; the firmware supplies
//! the flash ([`Flash`]: ESP-IDF's `esp_ota_*` on the board), the stores, and sends what they
//! return.
//!
//! - **The offer** ([`Offer`], the hub's `update`) carries the image's **signed manifest**. Before
//!   a byte is written ([`Receiver::start`] → [`check_offer`]) the device reads it, finds who
//!   signed it among the keys it trusts ([`TrustedKeys`]: the release keys compiled in, the
//!   owner's keys in NVS) and checks the signature, then the name, the board, the chip, the
//!   partition layout, the security epoch against its floor, the version rule and the version it
//!   may replace, and the slot's size; then the policy ([`decide`]: who signed it, who offers it,
//!   developer mode) says install, ask on the panel, or refuse.
//! - **The transfer** ([`Receiver`]): the device pulls ([`Out::Pull`]), writes each chunk in
//!   order, pulls again every half window, and hashes as it writes. The first chunk's header must
//!   name the manifest's version and this chip ([`check_header`]).
//! - **The end:** the SHA-256 of what was written must be the manifest's (the signature binds it)
//!   **before** the flash's own check and the slot for the next boot ([`Out::Done`]).
//! - **Proving itself** ([`Proof`]): `shrimp_core::boot::proven` (safe mode's healthy: a frame
//!   drawn and 60 s up, **and** `welcome` over `NK` from the pinned hub) within
//!   `boot::PROOF_MS`; never in safe mode. Otherwise the firmware rolls back.
//! - **The report** ([`report_at_boot`]) after the restart: `proven` or `rolled-back`.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use sha2::{Digest, Sha256};
use shrimp_manifest::Manifest;
pub use shrimp_manifest::{self as manifest, KeyId};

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
/// On the battery (no USB), an update starts only at or above this charge.
pub const BATTERY_MIN_PERCENT: u8 = 30;

/// This board and the partition layout its firmware expects (the manifest must name both).
pub const BOARD_C6: &str = "c6-amoled-2.16";
pub const LAYOUT: &str = "ota-7m-v1";
/// ESP-IDF's chip id of the ESP32-C6.
pub const CHIP_C6: u16 = 13;

/// NVS keys (namespace `shrimp`): the version restarted into for an update (removed after the
/// report); why it rolled back, when the firmware did it; the trusted owner keys; the security
/// floor; developer mode; the epoch of the image restarted into (raises the floor once proven).
pub const NVS_TRIED: &str = "ota_try";
pub const NVS_WHY: &str = "ota_why";
pub const NVS_KEYS: &str = "fw_keys";
pub const NVS_FLOOR: &str = "fw_floor";
pub const NVS_DEV: &str = "fw_dev";
pub const NVS_EPOCH: &str = "ota_epoch";

/// The project name of ShrimpOS's images.
pub const PROJECT: &str = shrimp_manifest::NAME;

/// Who offers the image (the offer's `origin`): the owner's command, or the hub by itself (an
/// automatic update from a release).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    Owner,
    Auto,
}

/// The hub that offers it, as the device sees it: its home (the hub it paired with, the owner's)
/// or a hub it is a guest of (the reef, later).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HubRole {
    Home,
    Guest,
}

/// The hub's offer (`update`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offer {
    pub id: u32,
    /// The signed manifest (256 bytes, [`shrimp_manifest`]).
    pub manifest: Vec<u8>,
    pub chunk: u32,
    pub origin: Origin,
    /// The owner allowed an older version (`--allow-downgrade`).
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
    Manifest,
    Signature,
    Unsigned,
    Board,
    Layout,
    Epoch,
    Replaces,
    Approval,
    Write,
    Hash,
    Image,
    Cancelled,
    Timeout,
    Reset,
}

const REASONS: [(Reason, &str); 22] = [
    (Reason::Busy, "busy"),
    (Reason::Pending, "pending"),
    (Reason::Version, "version"),
    (Reason::Same, "same"),
    (Reason::Size, "size"),
    (Reason::Battery, "battery"),
    (Reason::Slot, "slot"),
    (Reason::Header, "header"),
    (Reason::Manifest, "manifest"),
    (Reason::Signature, "signature"),
    (Reason::Unsigned, "unsigned"),
    (Reason::Board, "board"),
    (Reason::Layout, "layout"),
    (Reason::Epoch, "epoch"),
    (Reason::Replaces, "replaces"),
    (Reason::Approval, "approval"),
    (Reason::Write, "write"),
    (Reason::Hash, "hash"),
    (Reason::Image, "image"),
    (Reason::Cancelled, "cancelled"),
    (Reason::Timeout, "timeout"),
    (Reason::Reset, "reset"),
];

impl Reason {
    pub fn name(self) -> &'static str {
        REASONS
            .iter()
            .find(|(r, _)| *r == self)
            .map_or("?", |(_, n)| n)
    }

    pub fn from_name(s: &str) -> Option<Reason> {
        REASONS.iter().find(|(_, n)| *n == s).map(|(r, _)| *r)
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

/// Whether `offered` is older than `running` (by the core); a running version that is no version
/// (`dev`) is older than anything.
pub fn older(running: &str, offered: &str) -> bool {
    matches!((version_core(offered), version_core(running)), (Some(new), Some(old)) if new < old)
}

// ---------------------------------------------------------------------------------------------
// Keys and the policy

/// Who signed an image, among the keys the device trusts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Signer {
    /// A project release key (compiled into the firmware).
    Release,
    /// One of the owner's keys (in NVS: added over USB, or from the home hub with a yes on the
    /// panel).
    Owner,
    /// No signature (taken only in developer mode).
    Unsigned,
}

/// The keys a device trusts: the release keys compiled into its firmware, the release key ids a
/// newer firmware revoked, and the owner's keys from NVS ([`NVS_KEYS`]).
#[derive(Clone, Debug, Default)]
pub struct TrustedKeys<'a> {
    pub release: &'a [[u8; 32]],
    pub revoked: &'a [KeyId],
    pub owner: Vec<[u8; 32]>,
}

/// At most this many owner keys (a rotation keeps the old one until the new one is in).
pub const OWNER_KEYS_MAX: usize = 4;

impl TrustedKeys<'_> {
    /// Who signed `m`: a trusted key whose signature verifies, or unsigned. A signature by a key
    /// the device does not trust, or one that does not verify, is [`Reason::Signature`].
    pub fn signer(&self, m: &Manifest) -> Result<Signer, Reason> {
        if m.unsigned() {
            return Ok(Signer::Unsigned);
        }
        if self.revoked.contains(&m.key_id) {
            return Err(Reason::Signature);
        }
        if self.release.iter().any(|k| m.verify(k)) {
            return Ok(Signer::Release);
        }
        if self.owner.iter().any(|k| m.verify(k)) {
            return Ok(Signer::Owner);
        }
        Err(Reason::Signature)
    }

    /// The NVS record of the owner's keys: a version byte (1), a count, then the keys.
    pub fn encode_owner(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(2 + 32 * self.owner.len());
        b.push(1);
        b.push(self.owner.len() as u8);
        for k in &self.owner {
            b.extend_from_slice(k);
        }
        b
    }

    /// Reads the record; a record that does not read is no keys (the owner adds them again over
    /// USB; the release keys still work).
    pub fn decode_owner(b: &[u8]) -> Vec<[u8; 32]> {
        if b.len() < 2 || b[0] != 1 {
            return Vec::new();
        }
        let n = b[1] as usize;
        if n > OWNER_KEYS_MAX || b.len() != 2 + 32 * n {
            return Vec::new();
        }
        b[2..].as_chunks::<32>().0.to_vec()
    }

    /// Adds an owner key (no duplicates; false when full).
    pub fn add_owner(&mut self, k: [u8; 32]) -> bool {
        if self.owner.contains(&k) {
            return true;
        }
        if self.owner.len() >= OWNER_KEYS_MAX {
            return false;
        }
        self.owner.push(k);
        true
    }

    pub fn remove_owner(&mut self, id: &KeyId) -> bool {
        let before = self.owner.len();
        self.owner.retain(|k| shrimp_manifest::key_id(k) != *id);
        self.owner.len() != before
    }
}

/// What the device does with an offer that passed every check.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    /// Take it now (the card shows; never silent).
    Install,
    /// Ask on the panel first ("Update to 0.2.0?"); not built in the spike: refused `approval`.
    Ask,
    Refuse(Reason),
}

/// The policy (ADR 0015, "The policy"): who signed it × who offers it × developer mode, and a
/// downgrade.
///
/// | Signed by \ offered by | the home hub, the owner's command | the home hub by itself | a guest hub (the reef) |
/// | ---------------------- | --------------------------------- | ---------------------- | ---------------------- |
/// | a release key          | install                           | ask                    | ask                    |
/// | an owner key           | install                           | ask                    | ask                    |
/// | nobody (unsigned)      | developer mode: install; else refuse | refuse              | refuse                 |
///
/// A downgrade (an older version) only by the owner's command on the home hub with
/// `--allow-downgrade`; never by itself, never from a guest hub. The security floor (the epoch)
/// is checked before, for every image.
pub fn decide(
    signer: Signer,
    origin: Origin,
    hub: HubRole,
    dev_mode: bool,
    downgrade: bool,
) -> Decision {
    let by_owner = origin == Origin::Owner && hub == HubRole::Home;
    if downgrade && !by_owner {
        return Decision::Refuse(Reason::Version);
    }
    match signer {
        Signer::Unsigned if by_owner && dev_mode => Decision::Install,
        Signer::Unsigned => Decision::Refuse(Reason::Unsigned),
        Signer::Release | Signer::Owner if by_owner => Decision::Install,
        Signer::Release | Signer::Owner => Decision::Ask,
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

/// Checks the first bytes of the image before any is written: the magic, the chip, the app
/// description's magic and project, and the manifest's version.
pub fn check_header(first: &[u8], chip_id: u16, version: &str) -> Result<AppInfo, Reason> {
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
    if chip != chip_id || magic != 0xABCD_5432 || info.project != PROJECT || info.version != version
    {
        return Err(Reason::Header);
    }
    Ok(info)
}

// ---------------------------------------------------------------------------------------------
// The offer's checks

/// What the device knows about itself when an offer comes.
#[derive(Clone, Debug)]
pub struct Ctx<'a> {
    pub running: &'a str,
    /// The running image proved itself (not pending).
    pub proven: bool,
    pub chip_id: u16,
    pub board: &'a str,
    pub layout: &'a str,
    /// On USB power.
    pub usb: bool,
    /// The fuel gauge, when known.
    pub battery_percent: Option<u8>,
    /// The security floor (the highest epoch of an image that proved itself here).
    pub floor: u16,
    pub dev_mode: bool,
    pub hub: HubRole,
    pub keys: &'a TrustedKeys<'a>,
}

/// What the device takes from a manifest that passed: what it needs while writing and after.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Accepted {
    pub version: String,
    pub size: u32,
    pub sha256: [u8; 32],
    pub epoch: u16,
    pub signer: Signer,
}

/// Every check on an offer, in order, before anything is written. `slot`: the free slot's size
/// (0: no second slot).
pub fn check_offer(offer: &Offer, ctx: &Ctx, slot: u32) -> Result<Accepted, Reason> {
    let m = Manifest::parse(&offer.manifest).map_err(|_| Reason::Manifest)?;
    // Who signed it first: nothing else in an unverified manifest is worth reading.
    let signer = ctx.keys.signer(&m)?;
    if m.name != PROJECT {
        return Err(Reason::Manifest);
    }
    if m.board != ctx.board || m.chip != ctx.chip_id {
        return Err(Reason::Board);
    }
    if m.layout != ctx.layout || slot == 0 {
        return Err(if slot == 0 {
            Reason::Slot
        } else {
            Reason::Layout
        });
    }
    if !ctx.proven {
        return Err(Reason::Pending);
    }
    if m.epoch < ctx.floor {
        return Err(Reason::Epoch);
    }
    if m.version == ctx.running {
        return Err(Reason::Same);
    }
    if version_core(m.version).is_none() {
        return Err(Reason::Manifest);
    }
    if !m.replaces.is_empty() && older(m.replaces, ctx.running) {
        return Err(Reason::Replaces);
    }
    let downgrade = older(ctx.running, m.version);
    if downgrade && !offer.downgrade {
        return Err(Reason::Version);
    }
    if m.size as usize <= HEADER_BYTES
        || m.size > slot
        || !(CHUNK_MIN..=CHUNK_MAX).contains(&offer.chunk)
    {
        return Err(Reason::Size);
    }
    if !ctx.usb && ctx.battery_percent.is_some_and(|p| p < BATTERY_MIN_PERCENT) {
        return Err(Reason::Battery);
    }
    match decide(signer, offer.origin, ctx.hub, ctx.dev_mode, downgrade) {
        Decision::Install => Ok(Accepted {
            version: m.version.to_string(),
            size: m.size,
            sha256: m.sha256,
            epoch: m.epoch,
            signer,
        }),
        // The question on the panel is the next task; until then an offer that needs it waits.
        Decision::Ask => Err(Reason::Approval),
        Decision::Refuse(r) => Err(r),
    }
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Receiving,
    Over,
}

/// One update under way (one offer, one boot).
pub struct Receiver<F: Flash> {
    pub id: u32,
    pub accepted: Accepted,
    chunk: u32,
    flash: F,
    written: u32,
    since_pull: u32,
    hasher: Sha256,
    phase: Phase,
    begun: bool,
}

impl<F: Flash> Receiver<F> {
    /// Takes an offer, or says why not (nothing is written then).
    pub fn start(offer: &Offer, ctx: &Ctx, flash: F) -> Result<(Self, Out), Out> {
        let accepted =
            check_offer(offer, ctx, flash.slot_size()).map_err(|reason| Out::Refused {
                id: offer.id,
                reason,
            })?;
        let r = Receiver {
            id: offer.id,
            accepted,
            chunk: offer.chunk,
            flash,
            written: 0,
            since_pull: 0,
            hasher: Sha256::new(),
            phase: Phase::Receiving,
            begun: false,
        };
        let id = offer.id;
        Ok((
            r,
            Out::Pull {
                id,
                offset: 0,
                credit: WINDOW,
            },
        ))
    }

    pub fn written(&self) -> u32 {
        self.written
    }

    pub fn percent(&self) -> u8 {
        ((self.written as u64 * 100) / self.accepted.size.max(1) as u64) as u8
    }

    pub fn over(&self) -> bool {
        self.phase == Phase::Over
    }

    /// The hub offered again (back after a dropped link): the same offer and manifest resume
    /// from what was written; another one while this one runs is `busy`.
    pub fn offered_again(&mut self, offer: &Offer) -> Out {
        let same = Manifest::parse(&offer.manifest)
            .is_ok_and(|m| m.sha256 == self.accepted.sha256 && m.size == self.accepted.size);
        if offer.id != self.id || !same {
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
            id: self.id,
            offset: self.written,
            credit: WINDOW,
        }
    }

    /// One chunk frame (the link's binary kind, its first byte [`CHUNK_FRAME`]).
    pub fn chunk(&mut self, frame: &[u8], chip_id: u16) -> Out {
        let Some((id, offset, data)) = parse_chunk(frame) else {
            return Out::None;
        };
        if id != self.id || self.phase != Phase::Receiving {
            return Out::None;
        }
        if offset < self.written {
            return Out::None;
        }
        if offset > self.written {
            self.since_pull = 0;
            return Out::Pull {
                id,
                offset: self.written,
                credit: WINDOW,
            };
        }
        let end = self.written as u64 + data.len() as u64;
        if data.is_empty() || data.len() as u32 > self.chunk || end > self.accepted.size as u64 {
            return self.fail(Reason::Size);
        }
        if !self.begun {
            if data.len() < HEADER_BYTES {
                return self.fail(Reason::Header);
            }
            if let Err(r) = check_header(data, chip_id, &self.accepted.version) {
                return self.fail(r);
            }
            if let Err(r) = self.flash.begin(self.accepted.size) {
                return self.fail(r);
            }
            self.begun = true;
        }
        if let Err(r) = self.flash.write(data) {
            return self.fail(r);
        }
        self.hasher.update(data);
        self.written = end as u32;
        if self.written == self.accepted.size {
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

    /// After [`Out::Verifying`]: the SHA-256 the signature binds, **then** the flash's own check
    /// and the slot. A slot whose bytes are not the signed ones never becomes bootable.
    pub fn verify(&mut self) -> Out {
        let id = self.id;
        if self.phase != Phase::Receiving || self.written != self.accepted.size {
            return Out::None;
        }
        let sum: [u8; 32] = core::mem::take(&mut self.hasher).finalize().into();
        if sum != self.accepted.sha256 {
            return self.fail(Reason::Hash);
        }
        self.phase = Phase::Over;
        if let Err(r) = self.flash.finish() {
            return Out::Failed { id, reason: r };
        }
        Out::Done { id }
    }

    pub fn cancel(&mut self, id: u32) -> Out {
        if id != self.id || self.phase != Phase::Receiving {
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
            id: self.id,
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

// ---------------------------------------------------------------------------------------------
// Proving itself

/// What the firmware does about a new image.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Keep it: mark the running slot valid.
    Valid,
    /// Give it up: mark it invalid and restart into the slot before.
    Invalid(Reason),
}

/// The "prove itself, then mark valid" rule for an image that boots pending, on safe mode's
/// functions (#105, `crate::boot`): [`crate::boot::proven`] (healthy, and `welcome` over `NK`
/// from the pinned hub) within [`crate::boot::PROOF_MS`]. Safe mode never marks an image valid.
#[derive(Clone, Debug)]
pub struct Proof {
    pending: bool,
    welcomed: bool,
    verdict: Option<Verdict>,
}

impl Proof {
    pub fn new(pending: bool) -> Self {
        Proof {
            pending,
            welcomed: false,
            verdict: None,
        }
    }

    /// Still to prove itself.
    pub fn pending(&self) -> bool {
        self.pending && self.verdict.is_none()
    }

    /// `welcome` came: only the encrypted link to the pinned hub counts.
    pub fn welcomed(&mut self, encrypted: bool, pinned: bool) {
        if encrypted && pinned {
            self.welcomed = true;
        }
    }

    /// Every loop: the frames drawn and the time since boot; `safe`: running in safe mode.
    pub fn check(&mut self, frames: u32, uptime_ms: Ms, safe: bool) -> Option<Verdict> {
        if !self.pending() {
            return None;
        }
        if !safe && crate::boot::proven(frames, uptime_ms, self.welcomed) {
            self.verdict = Some(Verdict::Valid);
        } else if uptime_ms >= crate::boot::PROOF_MS {
            self.verdict = Some(Verdict::Invalid(Reason::Timeout));
        }
        self.verdict
    }
}

/// What the device tells the hub after a boot that followed an update.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Report {
    Proven { firmware: String },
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

/// From NVS ([`NVS_TRIED`], [`NVS_WHY`]) and what runs: the report to send once this boot's
/// image is proven (or at once, after a rollback). A value that is not a version is dropped.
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
mod tests;
