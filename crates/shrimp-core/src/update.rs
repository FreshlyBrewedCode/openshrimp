//! Firmware updates over the air, the device's side (ADR 0015; rebuilt from spike #155). Plain
//! state machines and pure functions, host-tested; the firmware supplies the flash ([`Flash`]:
//! ESP-IDF's `esp_ota_*` on the board) and the stores (NVS), and sends what they return. The
//! manifest is `crates/shrimp-manifest`; the wire format is `packages/protocol`.
//!
//! - **The offer** ([`Offer`], the hub's `update`: an id, the signed manifest, `origin`). Before
//!   a byte is written ([`Receiver::start`] → [`check_offer`]) the device finds who signed the
//!   manifest among the keys it trusts ([`TrustedKeys`]: the release keys compiled in, minus the
//!   revoked ids, and its own hub's firmware key), then checks the board, the chip, the layout,
//!   that what runs has proved itself, the floor, the size, and what the image may replace;
//!   then the policy ([`decide`]) says install, ask on the panel, or refuse.
//! - **The transfer** ([`Receiver`]): the device pulls ([`Out::Pull`], 8 chunks), writes each
//!   chunk in order, pulls again after every 4 written, and hashes as it writes. The first
//!   chunk's header must be a ShrimpOS image for this chip ([`check_header`]).
//! - **The end:** the SHA-256 of what was written must be the manifest's **before** the flash's
//!   own check and before the slot is chosen for the next boot ([`Out::Done`]).
//! - **Proving itself** ([`Proof`]): safe mode's [`crate::boot::proven`] (a frame drawn, 60 s
//!   up, **and** a full `welcome` over `NK` from the pinned hub) within
//!   [`crate::boot::PROOF_MS`]; never in safe mode. Otherwise the firmware rolls back.
//! - **The report** ([`report_at_boot`]) after the restart: `proven` or `rolled-back`.
//!
//! There is no unsigned image and no developer mode: nothing installs that a trusted key did not
//! sign (ADR 0015, section 2).

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;
use core::cmp::Ordering;
use sha2::{Digest, Sha256};
pub use shrimp_manifest::{self as manifest, KeyId, Manifest};

use crate::time::Ms;

/// The binary frame kind of an image chunk (hub → device, byte 0 inside the link's binary kind).
pub const CHUNK_FRAME: u8 = 0x02;
/// Bytes before a chunk's data: the kind, the offer's id (u32 LE), the offset (u32 LE).
pub const CHUNK_HEADER: usize = 9;
/// A chunk carries at most this many bytes of the image (one flash sector).
pub const CHUNK_MAX: u32 = 4096;
/// How many chunks one pull asks for (4 KB each: 32 KB of the heap at most).
pub const WINDOW: u32 = 8;
/// Pull again after this many chunks are written.
pub const PULL_EVERY: u32 = WINDOW / 2;
/// The power rule: an update starts on USB power, or on the battery **above** this charge.
///
/// ADR 0015, open point 11 (not decided): the recommendation, one rule for all (USB or above
/// 50 %), is followed; the owner's override at the desk is not built.
pub const BATTERY_ABOVE_PERCENT: u8 = 50;

/// The desk board and the partition layout its firmware expects (the manifest names both).
pub const BOARD_C6: &str = "c6-amoled-2.16";
pub const LAYOUT: &str = "ota-7m-v1";
/// ESP-IDF's chip ids (`esp_chip_id_t`).
pub const CHIP_C6: u16 = 13;
pub const CHIP_S3: u16 = 9;

/// The project name of ShrimpOS's images (the app description's, and the manifest's name).
pub const PROJECT: &str = shrimp_manifest::NAME;

/// NVS keys (namespace `shrimp`): the manifest of the image that runs (ADR 0015, 3: the device
/// knows its order and identity from it); the manifest of the image restarted into for an
/// update (removed after the report); why it rolled back, when the firmware did it; the floor.
pub const NVS_RUNNING: &str = "fw_manifest";
pub const NVS_TRIED: &str = "ota_try";
pub const NVS_WHY: &str = "ota_why";
pub const NVS_FLOOR: &str = "fw_floor";

/// Who asked for the image, in the hub's word (the offer's `origin`). A device believes its own
/// hub; an offer from a guest hub always counts as not approved.
///
/// ADR 0015 names the three cases of its table's columns; the wire names are this core's:
/// `owner` is the owner's own command for this image (the CLI, or the explicit Yes of a
/// question about this very image, such as "Your hub is older"); `approved` is the owner's Yes
/// to a system update (on any own shrimp or in the app); `auto` is the hub by itself, not yet
/// approved. Only `owner` may downgrade or install sideways (section 2, "Downgrades"; open 9).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    Owner,
    Approved,
    Auto,
}

impl Origin {
    pub fn name(self) -> &'static str {
        match self {
            Origin::Owner => "owner",
            Origin::Approved => "approved",
            Origin::Auto => "auto",
        }
    }

    pub fn from_name(s: &str) -> Option<Origin> {
        [Origin::Owner, Origin::Approved, Origin::Auto]
            .into_iter()
            .find(|o| o.name() == s)
    }
}

/// The hub that offers it, as the device sees it: its own (the hub it paired with) or a hub it
/// is a guest of (the reef, later).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HubRole {
    Own,
    Guest,
}

/// The hub's offer (`update`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offer {
    /// Names this offer; the same id offered again (after a dropped link) continues it.
    pub id: u32,
    /// The signed manifest (256 bytes, [`shrimp_manifest`]).
    pub manifest: Vec<u8>,
    pub origin: Origin,
}

macro_rules! reasons {
    ($($(#[$doc:meta])* $v:ident = $n:literal,)*) => {
        /// Why the device turns an offer down (`refused`), a transfer ends (`failed`), or an
        /// image went back (`rolled-back`), as on the wire.
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum Reason { $($(#[$doc])* $v,)* }

        /// Every reason with its wire name.
        pub const REASONS: &[(Reason, &str)] = &[$((Reason::$v, $n),)*];
    };
}

reasons! {
    /// Another update is under way.
    Busy = "busy",
    /// The image that runs has not proved itself yet.
    Pending = "pending",
    /// That image already runs (the same SHA-256).
    Same = "same",
    /// The image does not fit the slot, or a chunk is too large.
    Size = "size",
    /// On the battery at 50 % or below.
    Battery = "battery",
    /// No second slot (the factory layout): a USB flash first.
    Slot = "slot",
    /// The image's first bytes are not a ShrimpOS image for this chip.
    Header = "header",
    /// Not a manifest, or not one for ShrimpOS.
    Manifest = "manifest",
    /// No key this device trusts (from this hub) signed it, or the signature does not verify.
    Signature = "signature",
    /// For another board.
    Board = "board",
    /// For another chip.
    Chip = "chip",
    /// For another partition layout.
    Layout = "layout",
    /// Its order is below this device's floor.
    Floor = "floor",
    /// What runs is older than the lowest order the image may replace.
    Replaces = "replaces",
    /// A lower order: only by the owner's command.
    Downgrade = "downgrade",
    /// The same order, another image: only by the owner's command.
    Sideways = "sideways",
    /// It needs a Yes on the panel (the question is not built yet).
    Approval = "approval",
    /// Writing the flash failed.
    Write = "write",
    /// The bytes written are not the ones the manifest signed.
    Hash = "hash",
    /// The flash's own check of the image failed.
    Image = "image",
    /// The hub withdrew the offer.
    Cancelled = "cancelled",
    /// The new image did not prove itself within two minutes.
    Timeout = "timeout",
    /// The new image restarted before it proved itself (a crash, the watchdog, a power cut).
    Reset = "reset",
}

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
    /// Send `credit` chunks from `offset` (the first byte the device does not have).
    Pull {
        id: u32,
        offset: u32,
        credit: u32,
    },
    /// Every byte is in; the device checks them.
    Verifying {
        id: u32,
    },
    /// Written, checked, the slot chosen: restart now.
    Done {
        id: u32,
    },
    /// Not taken; nothing was written.
    Refused {
        id: u32,
        reason: Reason,
    },
    /// The transfer or the check failed; what runs keeps running.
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
// Keys and the policy

/// Who signed an image, among the keys the device trusts (the rows of ADR 0015's table).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Signer {
    /// A project release key (compiled into the firmware, not revoked).
    Release,
    /// Its own hub's firmware key (trusted at pairing, kept with the hub binding).
    Hub,
    /// Anyone else, or no signature at all.
    Untrusted,
}

/// The keys a device trusts: the release keys compiled into its firmware, the key ids a newer
/// firmware revoked, and its own hub's firmware key (none until the owner said Yes to it).
#[derive(Clone, Debug, Default)]
pub struct TrustedKeys<'a> {
    pub release: &'a [[u8; 32]],
    pub revoked: &'a [KeyId],
    pub hub: Option<[u8; 32]>,
}

impl TrustedKeys<'_> {
    /// Who signed `m`: a trusted key whose signature verifies strictly, or [`Signer::Untrusted`].
    pub fn signer(&self, m: &Manifest) -> Signer {
        if self.revoked.contains(&m.key_id) {
            return Signer::Untrusted;
        }
        if self.release.iter().any(|k| m.verify(k)) {
            return Signer::Release;
        }
        if self.hub.is_some_and(|k| m.verify(&k)) {
            return Signer::Hub;
        }
        Signer::Untrusted
    }
}

/// How the offered image stands to the one that runs, by order number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Newer,
    /// The same order, another image (a development build on the release it is based on).
    Sideways,
    Older,
}

/// What the device does with an offer that passed every check.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    /// Take it (once idle, and the power rule holds; the progress shows: never silent).
    Install,
    /// Ask on the panel first ("Update to 0.3.0?").
    Ask,
    Refuse(Reason),
}

/// The policy (ADR 0015, section 2): who signed it × who asked × which hub offers it, and a
/// downgrade or a sideways install.
///
/// | Signed by         | own hub, the owner asked | own hub, not yet approved | a guest hub     |
/// | ----------------- | ------------------------ | ------------------------- | --------------- |
/// | a release key     | install                  | ask on the panel          | ask on the panel |
/// | its own hub's key | install                  | ask on the panel          | refuse          |
/// | anyone else, none | refuse                   | refuse                    | refuse          |
///
/// "The owner asked" is `origin` [`Origin::Owner`] or [`Origin::Approved`] from its own hub. A
/// lower order (a downgrade) or the same order with another image (sideways) only by the
/// owner's command ([`Origin::Owner`]) from its own hub; never by itself, never from a guest
/// hub. The floor is checked before, for every image ([`check_offer`]), so a downgrade never
/// goes below it.
pub fn decide(signer: Signer, origin: Origin, hub: HubRole, direction: Direction) -> Decision {
    let refuse = Decision::Refuse;
    match (signer, hub) {
        (Signer::Untrusted, _) | (Signer::Hub, HubRole::Guest) => return refuse(Reason::Signature),
        _ => {}
    }
    let command = hub == HubRole::Own && origin == Origin::Owner;
    match direction {
        Direction::Older if !command => return refuse(Reason::Downgrade),
        Direction::Sideways if !command => return refuse(Reason::Sideways),
        _ => {}
    }
    match (hub, origin) {
        (HubRole::Own, Origin::Owner | Origin::Approved) => Decision::Install,
        (HubRole::Own, Origin::Auto) | (HubRole::Guest, _) => Decision::Ask,
    }
}

// ---------------------------------------------------------------------------------------------
// The image's header

/// Bytes [`check_header`] needs: the image header, the first segment's header, the app
/// description.
pub const HEADER_BYTES: usize = 24 + 8 + 256;

/// Checks the first bytes of the image before any is written (ESP-IDF's app image format): the
/// magic, the chip, the app description's magic and project. The image carries no version (ADR
/// 0015, 5.4): what it is, the manifest says.
pub fn check_header(first: &[u8], chip: u16) -> Result<(), Reason> {
    if first.len() < HEADER_BYTES || first[0] != 0xE9 {
        return Err(Reason::Header);
    }
    let image_chip = u16::from_le_bytes([first[12], first[13]]);
    let d = &first[32..32 + 256];
    let magic = u32::from_le_bytes([d[0], d[1], d[2], d[3]]);
    let project = &d[48..80];
    let end = project.iter().position(|&c| c == 0).unwrap_or(32);
    if image_chip != chip || magic != 0xABCD_5432 || &project[..end] != PROJECT.as_bytes() {
        return Err(Reason::Header);
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// The offer's checks

/// The image that runs, as the device knows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Running {
    /// Its order (from its manifest); 0 for an image flashed by cable.
    pub order: u32,
    /// Its SHA-256 (over the whole image, as the manifest's).
    pub sha256: [u8; 32],
}

impl Running {
    /// From the manifest kept in NVS ([`NVS_RUNNING`]) and the running image's own SHA-256. A
    /// kept manifest that does not read, or names another image (a cable flash since), counts
    /// for nothing: order 0 (ADR 0015, 3).
    pub fn from_kept(kept: Option<&[u8]>, sha256: [u8; 32]) -> Running {
        let order = kept
            .and_then(|b| Manifest::parse(b).ok())
            .filter(|m| m.sha256 == sha256)
            .map_or(0, |m| m.order);
        Running { order, sha256 }
    }
}

/// What the device knows about itself when an offer comes.
#[derive(Clone, Debug)]
pub struct Ctx<'a> {
    pub running: Running,
    /// The running image proved itself (not pending).
    pub proven: bool,
    pub chip: u16,
    pub board: &'a str,
    pub layout: &'a str,
    /// The floor (NVS, [`NVS_FLOOR`]): the highest floor of an image that proved itself here.
    pub floor: u32,
    /// On USB power.
    pub usb: bool,
    /// The fuel gauge, when known.
    pub battery_percent: Option<u8>,
    pub hub: HubRole,
    pub keys: &'a TrustedKeys<'a>,
}

/// What the device takes from a manifest that passed: what it needs while writing and after.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Accepted {
    /// The manifest's 256 bytes: kept as [`NVS_TRIED`] before the restart, and as
    /// [`NVS_RUNNING`] once the image proved itself.
    pub manifest: Vec<u8>,
    pub order: u32,
    pub floor: u32,
    pub size: u32,
    pub sha256: [u8; 32],
    pub signer: Signer,
}

/// Every check on an offer, in order, before anything is written. `slot`: the free slot's size
/// (0: no second slot).
///
/// ADR 0015's order: the signature, the board, the chip, the layout, the floor, the size, a
/// running image that is proven; then the policy.
pub fn check_offer(offer: &Offer, ctx: &Ctx, slot: u32) -> Result<Accepted, Reason> {
    let m = Manifest::parse(&offer.manifest).map_err(|_| Reason::Manifest)?;
    // Who signed it first: nothing else in a manifest nobody trusted is worth reading.
    let signer = ctx.keys.signer(&m);
    if signer == Signer::Untrusted {
        return Err(Reason::Signature);
    }
    if m.name != PROJECT || m.floor > m.order {
        return Err(Reason::Manifest);
    }
    if m.board != ctx.board {
        return Err(Reason::Board);
    }
    if m.chip != ctx.chip {
        return Err(Reason::Chip);
    }
    if slot == 0 {
        return Err(Reason::Slot);
    }
    if m.layout != ctx.layout {
        return Err(Reason::Layout);
    }
    if m.order < ctx.floor {
        return Err(Reason::Floor);
    }
    if m.size as usize <= HEADER_BYTES || m.size > slot {
        return Err(Reason::Size);
    }
    if !ctx.proven {
        return Err(Reason::Pending);
    }
    if m.sha256 == ctx.running.sha256 {
        return Err(Reason::Same);
    }
    if ctx.running.order < m.min_order {
        return Err(Reason::Replaces);
    }
    if !ctx.usb
        && ctx
            .battery_percent
            .is_some_and(|p| p <= BATTERY_ABOVE_PERCENT)
    {
        return Err(Reason::Battery);
    }
    let direction = match m.order.cmp(&ctx.running.order) {
        Ordering::Greater => Direction::Newer,
        Ordering::Equal => Direction::Sideways,
        Ordering::Less => Direction::Older,
    };
    match decide(signer, offer.origin, ctx.hub, direction) {
        Decision::Install => Ok(Accepted {
            manifest: offer.manifest.clone(),
            order: m.order,
            floor: m.floor,
            size: m.size,
            sha256: m.sha256,
            signer,
        }),
        // The question on the panel is a later task (ADR 0015, 6; epic #174's tasks 6 and 7):
        // until it exists, an offer that needs it is refused `approval`.
        Decision::Ask => Err(Reason::Approval),
        Decision::Refuse(r) => Err(r),
    }
}

// ---------------------------------------------------------------------------------------------
// The transfer

/// The free app slot, as the device writes it: begin (erase as it goes), write in order, then
/// finish (the flash's own check of the image, and the slot chosen for the next boot).
pub trait Flash {
    /// The slot's size in bytes; 0: there is no second slot (the factory layout).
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

/// One update under way (one offer, one boot: a restart starts again at 0).
pub struct Receiver<F: Flash> {
    pub id: u32,
    pub accepted: Accepted,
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
        let id = offer.id;
        let r = Receiver {
            id,
            accepted,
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

    pub fn written(&self) -> u32 {
        self.written
    }

    pub fn percent(&self) -> u8 {
        ((self.written as u64 * 100) / self.accepted.size.max(1) as u64) as u8
    }

    pub fn over(&self) -> bool {
        self.phase == Phase::Over
    }

    /// The hub offered again (back after a dropped link): the same id and manifest continue
    /// from what was written; another offer while this one runs is `busy`.
    pub fn offered_again(&mut self, offer: &Offer) -> Out {
        if offer.id != self.id || offer.manifest != self.accepted.manifest {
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
    pub fn chunk(&mut self, frame: &[u8], chip: u16) -> Out {
        let Some((id, offset, data)) = parse_chunk(frame) else {
            return Out::None;
        };
        if id != self.id || self.phase != Phase::Receiving || offset < self.written {
            // Another offer's, after the end, or a chunk already written (sent twice).
            return Out::None;
        }
        if offset > self.written {
            // A gap (a chunk lost): ask again from the first byte missing.
            self.since_pull = 0;
            return Out::Pull {
                id,
                offset: self.written,
                credit: WINDOW,
            };
        }
        let end = self.written as u64 + data.len() as u64;
        if data.is_empty() || data.len() as u32 > CHUNK_MAX || end > self.accepted.size as u64 {
            return self.fail(Reason::Size);
        }
        if !self.begun {
            if data.len() < HEADER_BYTES {
                return self.fail(Reason::Header);
            }
            if let Err(r) = check_header(data, chip) {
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

    /// The hub withdrew the offer (`update-cancel`).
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
    /// Keep it: mark the running slot valid, keep its manifest, raise the floor.
    Valid,
    /// Give it up: mark it invalid and restart into the slot before.
    Invalid(Reason),
}

/// The "prove itself, then mark valid" rule for an image that boots pending (ADR 0015, 4), on
/// safe mode's functions (`crate::boot`): [`crate::boot::proven`] within
/// [`crate::boot::PROOF_MS`]. Only a full `welcome` over `NK` from the pinned hub counts (a hub
/// that would serve this image only on the lifeline does not prove it); safe mode never marks
/// an image valid.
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

    /// `welcome` came: only over the encrypted link, from the pinned hub, and a full one.
    pub fn welcomed(&mut self, encrypted: bool, pinned: bool, full: bool) {
        if encrypted && pinned && full {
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

/// The floor after an image proved itself: never lower than it was.
pub fn raised_floor(floor: u32, proven_manifest_floor: u32) -> u32 {
    floor.max(proven_manifest_floor)
}

/// What the device tells the hub after a boot that followed an update.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Report {
    /// The tried image runs and proved itself.
    Proven { image: [u8; 32] },
    /// The tried image did not prove itself; the one before runs.
    RolledBack { image: [u8; 32], reason: Reason },
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

impl Report {
    /// The `update-state` message; `image` is the SHA-256 of the image tried, hex.
    pub fn to_json(&self) -> String {
        match self {
            Report::Proven { image } => format!(
                r#"{{"t":"update-state","state":"proven","image":"{}"}}"#,
                hex(image)
            ),
            Report::RolledBack { image, reason } => format!(
                r#"{{"t":"update-state","state":"rolled-back","image":"{}","reason":"{}"}}"#,
                hex(image),
                reason.name()
            ),
        }
    }
}

/// From NVS ([`NVS_TRIED`]: the tried image's manifest; [`NVS_WHY`]) and the SHA-256 of what
/// runs: the report to send once this boot's image is proven (or at once, after a rollback).
/// A kept manifest that does not read is dropped (no report).
pub fn report_at_boot(
    running: [u8; 32],
    tried: Option<&[u8]>,
    why: Option<&str>,
) -> Option<Report> {
    let tried = Manifest::parse(tried?).ok()?.sha256;
    if tried == running {
        return Some(Report::Proven { image: tried });
    }
    Some(Report::RolledBack {
        image: tried,
        reason: why.and_then(Reason::from_name).unwrap_or(Reason::Reset),
    })
}

#[cfg(test)]
mod tests;
