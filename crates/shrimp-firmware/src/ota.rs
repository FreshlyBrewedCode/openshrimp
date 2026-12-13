//! Firmware updates over the air (ADR 0015; epic #174's task 3): ESP-IDF's OTA API under the
//! core's state machines (`shrimp_core::update`: the offer's checks, the transfer, the proof, the
//! report; `shrimp_core::update::device`: what is kept in NVS, the running image's bytes, the
//! words). This module is the ESP-IDF calls and the order they run in.
//!
//! - **The offer** comes only over the encrypted link to the pinned hub (the main loop checks):
//!   the hub is the device's own ([`HubRole::Own`]). [`on_offer`] checks it against what runs,
//!   the floor, the power rule and the keys this firmware trusts ([`trusted`]), before a byte is
//!   written. One receiver at most; it is dropped as soon as it is over.
//! - **The slot** ([`Slot`]): the app partition the bootloader does not boot now (`ota_0` /
//!   `ota_1`, partitions.csv). `esp_ota_begin` with `OTA_WITH_SEQUENTIAL_WRITES` erases nothing
//!   up front; each `esp_ota_write` erases the one 4 KB sector it is about to fill, then writes.
//!   **How the link stays served while the slot is erased:** no call erases more than one sector
//!   (about 45 ms on this flash, the cache off meanwhile), never the slot's 7 MB in one go (more
//!   than a minute: the task watchdog, and a link that hears nothing). The device asks for 8
//!   chunks and again after every 4 written, so at most 8 writes wait in the main loop's channel;
//!   between two writes the higher-priority Wi-Fi, lwIP and WebSocket tasks run (the socket is
//!   read, pings answered), and the main loop gets back to its channel after each batch.
//!   `NUM|ota|progress` carries the slowest write (`max_write_us`) so a board run can see
//!   whether a long flash operation came before a dropped link.
//! - **The check:** the core hashes every byte as it is written and compares the SHA-256 with
//!   the manifest's before `esp_ota_end` (ESP-IDF's own check: segments, checksum, its appended
//!   hash) and before `esp_ota_set_boot_partition` choose the slot. What the next boot reports
//!   on is kept first ([`dev::trying`]).
//! - **`done`, then the restart:** the main loop sends `done`, draws "Restarting", closes the
//!   link cleanly (the hub's echo of the close says `done` arrived, `Net::close_clean`) and
//!   restarts.
//! - **Proving itself** ([`Proof`]): with `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` a new image
//!   boots once as `ESP_OTA_IMG_PENDING_VERIFY`; it is marked valid when it has drawn, is 60 s up
//!   (safe mode's healthy) and got a full `welcome` over `NK` from its pinned hub, within two
//!   minutes; otherwise it keeps why ([`dev::rolling_back`]) and restarts into the slot before.
//!   A crash or a reset before either does the same in the bootloader.
//! - **The report** ([`Report`]) goes to the hub after `welcome`, once the image that runs is
//!   not pending any more; then the try is forgotten ([`dev::reported`]).
//! - **The running image** ([`Running`]): its SHA-256 over the bytes its manifest's `sha256`
//!   covers ([`dev::hash_len`]), with the chip's SHA accelerator, once at boot; its order and
//!   release from the manifest kept for it (a cable image: order 0, shown by its hash).
//!
//! **Trust** ([`trusted`]): the release keys compiled in ([`RELEASE_KEYS`], minus [`REVOKED`])
//! and the pinned hub's firmware key from NVS (`h0_fwkey`, kept with the hub binding:
//! `shrimp_core::link::store::load_fw_key`), which the main loop keeps only after a Yes on the
//! panel (`shrimp_core::update::trust`, `keys::Keys::keep_fw_key`). There is no developer mode
//! and no unsigned image.
//!
//! The serial console's `firmware` command reports the state ([`command`]); it changes nothing.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use esp_idf_svc::nvs::{EspDefaultNvsPartition, EspNvs, NvsDefault};
use esp_idf_svc::sys;
use shrimp_core::link::store::{self as link_store, Pin};
use shrimp_core::splash::Card;
use shrimp_core::time::Ms;
use shrimp_core::update::device::{self as dev, ImageEnd, Kept};
use shrimp_core::update::{
    self, on_offer, Ctx, Flash, HubRole, KeyId, Manifest, Offer, Out, Proof, Reason, Receiver,
    Report, Running, TrustedKeys, Verdict, CHUNK_FRAME,
};

use crate::keys::Nvs;
use crate::now_us;

// ---------------------------------------------------------------------------------------------
// Trust

/// **TEST KEY, NOT A RELEASE KEY (#186).** The public half of an Ed25519 key made for the first
/// board run of the receiver (key id `5bb8534e5eeee865`). Its private half is not in this
/// repository: it lives on the machine that made it. Trusted only with the cargo feature
/// `insecure-test-release-key` (a default feature for now: development builds); a release build
/// (`SHRIMP_RELEASE=1`) refuses to build with it (`build.rs`) and `image.sh` refuses an image
/// that carries it under the same flag. The project's release keys (a primary and an offline
/// spare) and the revoked list come with release CI (epic #174's task 9), which drops this key
/// here and in the hub (`packages/hub/src/update/manifest.ts`, `TRUST_TEST_RELEASE_KEY`; a hub
/// test keeps the two the same).
#[allow(dead_code)]
const TEST_RELEASE_KEY: [u8; 32] = [
    0x34, 0x35, 0x78, 0x0a, 0x4b, 0xf3, 0xe5, 0xa9, 0x4a, 0x13, 0xfc, 0xca, 0x2a, 0x30, 0xe9, 0xaf,
    0x77, 0x80, 0x7e, 0x8a, 0xf2, 0xf4, 0x08, 0xc3, 0x05, 0xb1, 0x0c, 0x11, 0x3a, 0x1c, 0xc0, 0x61,
];

/// The project's release keys, compiled in (ADR 0015, section 2). None yet but the TEST key, and
/// that one only in a development build.
#[cfg(feature = "insecure-test-release-key")]
pub static RELEASE_KEYS: &[[u8; 32]] = &[TEST_RELEASE_KEY];
#[cfg(not(feature = "insecure-test-release-key"))]
pub static RELEASE_KEYS: &[[u8; 32]] = &[];
/// Release key ids this firmware no longer trusts (a lost or leaked key).
pub static REVOKED: [KeyId; 0] = [];

/// The keys this device trusts now: the release keys and, when one is kept for the pinned hub,
/// that hub's firmware key.
fn trusted(nvs: Option<&EspNvs<NvsDefault>>, pin: Option<&Pin>) -> TrustedKeys<'static> {
    let hub = match (nvs, pin) {
        (Some(n), Some(p)) => link_store::load_fw_key(&Nvs(n), p),
        _ => None,
    };
    TrustedKeys {
        release: RELEASE_KEYS,
        revoked: &REVOKED,
        hub,
    }
}

// ---------------------------------------------------------------------------------------------
// The slots

fn running_part() -> *const sys::esp_partition_t {
    unsafe { sys::esp_ota_get_running_partition() }
}

fn label(p: *const sys::esp_partition_t) -> String {
    if p.is_null() {
        return "none".into();
    }
    unsafe { core::ffi::CStr::from_ptr((*p).label.as_ptr()) }
        .to_string_lossy()
        .into_owned()
}

/// Reads `buf.len()` bytes at `offset` of partition `p` (SPI reads: no mapping).
fn read(p: *const sys::esp_partition_t, offset: u32, buf: &mut [u8]) -> bool {
    !p.is_null()
        && unsafe {
            sys::esp_partition_read(p, offset as usize, buf.as_mut_ptr().cast(), buf.len())
        } == sys::ESP_OK
}

/// Where the image in partition `p` ends.
fn image_end_of(p: *const sys::esp_partition_t) -> Option<ImageEnd> {
    if p.is_null() {
        return None;
    }
    dev::image_end(|at, buf| read(p, at, buf), unsafe { (*p).size })
}

/// The SHA-256 ESP-IDF appended to the running image (no hashing: read from the slot). Safe
/// mode's record names the image by it (`boot.rs`): it changes with every image.
pub fn appended_sha() -> Option<[u8; 32]> {
    let p = running_part();
    let at = image_end_of(p)?.appended?;
    let mut sha = [0u8; 32];
    read(p, at, &mut sha).then_some(sha)
}

// ESP-IDF's SHA-256 over the chip's accelerator (bootloader_support's `bootloader_sha.c`; in an
// app it runs on mbedTLS, which drives the SHA peripheral). Not in esp-idf-sys's bindings.
extern "C" {
    fn bootloader_sha256_start() -> *mut core::ffi::c_void;
    fn bootloader_sha256_data(
        h: *mut core::ffi::c_void,
        data: *const core::ffi::c_void,
        len: usize,
    );
    fn bootloader_sha256_finish(h: *mut core::ffi::c_void, digest: *mut u8);
}

/// The SHA-256 of the first `len` bytes of partition `p`.
fn sha256_of(p: *const sys::esp_partition_t, len: u32) -> Option<[u8; 32]> {
    let h = unsafe { bootloader_sha256_start() };
    if h.is_null() {
        return None;
    }
    let mut buf = vec![0u8; 4096];
    let mut at = 0u32;
    let mut ok = true;
    while at < len {
        let n = (len - at).min(buf.len() as u32) as usize;
        if !read(p, at, &mut buf[..n]) {
            ok = false;
            break;
        }
        unsafe { bootloader_sha256_data(h, buf.as_ptr().cast(), n) };
        at += n as u32;
    }
    let mut sha = [0u8; 32];
    // Finishing also frees the context.
    unsafe { bootloader_sha256_finish(h, sha.as_mut_ptr()) };
    ok.then_some(sha)
}

/// The running image as a manifest counts it: its SHA-256 over a kept manifest's size (the
/// running one's, then the tried one's: an image that is to prove itself) when that hashes to
/// the manifest's SHA-256, else over the image's own end. The hub refuses an image file with
/// bytes after the image's end (`packages/hub/src/update/image.ts`), so a manifest's size is the
/// image's end and the two agree; the sizes are tried for a manifest made elsewhere.
fn running_sha(kept: &Kept) -> Option<[u8; 32]> {
    let p = running_part();
    let end = image_end_of(p)?.len;
    let slot = unsafe { (*p).size };
    for m in [kept.running.as_deref(), kept.tried.as_deref()]
        .into_iter()
        .flatten()
        .filter_map(|b| Manifest::parse(b).ok())
    {
        let n = dev::hash_len(end, Some(m.size), slot);
        if n != end {
            if let Some(sha) = sha256_of(p, n).filter(|s| *s == m.sha256) {
                return Some(sha);
            }
        }
    }
    sha256_of(p, dev::hash_len(end, None, slot))
}

/// Makes the running image the one `otadata` names, valid (ADR 0015 §1, review of #191). A
/// cable flash erases `otadata`, and the bootloader then boots `ota_0` with no entry for it; the
/// first update would write the only entry, and its rollback would find no slot to go back to.
/// Adopted at boot, both entries are sane before any update: the update writes the other
/// sector, and the rollback goes back to this image. Also for an image the bootloader booted
/// with nothing valid in `otadata` (its entry `aborted` or `invalid`: the fallback after a
/// failed proof, see [`Ota::decide`]): it is what runs.
///
/// A power cut between the two calls leaves this image's entry `new`: the next boot runs it
/// pending, and it proves itself like an update (or, failing, the bootloader starts it again
/// with nothing valid, and this adopts it then). A cut while the sector is rewritten leaves it
/// erased: as after a cable flash. Should either call fail, the image runs unadopted (logged);
/// its first update's rollback then takes [`Ota::decide`]'s restart and the bootloader's
/// fallback to `ota_0`.
fn adopt(p: *const sys::esp_partition_t, state: Option<sys::esp_ota_img_states_t>) -> bool {
    let t = now_us();
    let set = unsafe { sys::esp_ota_set_boot_partition(p) };
    let valid = if set == sys::ESP_OK {
        unsafe { sys::esp_ota_mark_app_valid_cancel_rollback() }
    } else {
        set
    };
    log::info!(
        "NUM|ota|adopt|slot={}|was={}|set={set}|valid={valid}|ms={}",
        label(p),
        state_name(state),
        (now_us() - t) / 1000
    );
    set == sys::ESP_OK && valid == sys::ESP_OK
}

fn state_name(state: Option<sys::esp_ota_img_states_t>) -> &'static str {
    match state {
        None => "none",
        Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_NEW) => "new",
        Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_PENDING_VERIFY) => "pending",
        Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_VALID) => "valid",
        Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_INVALID) => "invalid",
        Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_ABORTED) => "aborted",
        Some(_) => "undefined",
    }
}

fn state_of(p: *const sys::esp_partition_t) -> Option<sys::esp_ota_img_states_t> {
    let mut st: sys::esp_ota_img_states_t = 0;
    (!p.is_null() && unsafe { sys::esp_ota_get_state_partition(p, &mut st) } == sys::ESP_OK)
        .then_some(st)
}

/// The free app slot, written through `esp_ota_*`.
pub struct Slot {
    part: *const sys::esp_partition_t,
    handle: sys::esp_ota_handle_t,
    open: bool,
}

// The partition pointer is ESP-IDF's static table entry; the handle is a number.
unsafe impl Send for Slot {}

impl Slot {
    fn next() -> Slot {
        Slot {
            part: unsafe { sys::esp_ota_get_next_update_partition(core::ptr::null()) },
            handle: 0,
            open: false,
        }
    }
}

impl Flash for Slot {
    fn slot_size(&self) -> u32 {
        // The factory layout has no update slot: null.
        if self.part.is_null() {
            return 0;
        }
        unsafe { (*self.part).size }
    }

    fn begin(&mut self, _size: u32) -> Result<(), Reason> {
        let t = now_us();
        // Sequential: nothing is erased here; each write erases the sector it fills.
        let r = unsafe {
            sys::esp_ota_begin(
                self.part,
                sys::OTA_WITH_SEQUENTIAL_WRITES as usize,
                &mut self.handle,
            )
        };
        log::info!(
            "NUM|ota|begin|slot={}|ok={}|err={r}|us={}|heap={}",
            label(self.part),
            r == sys::ESP_OK,
            now_us() - t,
            unsafe { sys::esp_get_free_heap_size() }
        );
        if r != sys::ESP_OK {
            // The running image still pending (the core checks it first; ESP-IDF again).
            return Err(if r == sys::ESP_ERR_OTA_ROLLBACK_INVALID_STATE {
                Reason::Pending
            } else {
                Reason::Write
            });
        }
        self.open = true;
        Ok(())
    }

    fn write(&mut self, data: &[u8]) -> Result<(), Reason> {
        let t = now_us();
        let r = unsafe { sys::esp_ota_write(self.handle, data.as_ptr().cast(), data.len()) };
        MAX_WRITE_US.fetch_max(
            (now_us() - t).clamp(0, u32::MAX as i64) as u32,
            Ordering::Relaxed,
        );
        if r != sys::ESP_OK {
            log::warn!("NUM|ota|write_fail|err={r}");
            return Err(Reason::Write);
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<(), Reason> {
        let t = now_us();
        self.open = false;
        let r = unsafe { sys::esp_ota_end(self.handle) };
        let end_us = now_us() - t;
        if r != sys::ESP_OK {
            log::warn!("NUM|ota|end_fail|err={r}|us={end_us}");
            return Err(Reason::Image);
        }
        let r = unsafe { sys::esp_ota_set_boot_partition(self.part) };
        log::info!(
            "NUM|ota|end|verify_us={end_us}|set_boot_ok={}",
            r == sys::ESP_OK
        );
        if r != sys::ESP_OK {
            return Err(Reason::Image);
        }
        Ok(())
    }

    fn abort(&mut self) {
        if std::mem::take(&mut self.open) {
            unsafe { sys::esp_ota_abort(self.handle) };
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.abort();
    }
}

// ---------------------------------------------------------------------------------------------
// The spike's keys

/// Keys the spike (#155) wrote that this firmware does not use (its owner keys, its developer
/// mode, the epoch of the image it tried), or wrote with another type under a name it now uses
/// for a blob (`ota_try`, `ota_why` as strings, `fw_floor` as a u16: an epoch, not an order):
/// removed at boot.
const SPIKE_KEYS: [&str; 3] = ["fw_keys", "fw_dev", "ota_epoch"];
const BLOB_KEYS: [&str; 5] = [
    update::NVS_RUNNING,
    update::NVS_TRIED,
    update::NVS_TRIED_ID,
    update::NVS_WHY,
    update::NVS_FLOOR,
];

fn tidy_spike_keys() {
    let mut h: sys::nvs_handle_t = 0;
    let ns = c"shrimp";
    if unsafe { sys::nvs_open(ns.as_ptr(), sys::nvs_open_mode_t_NVS_READWRITE, &mut h) }
        != sys::ESP_OK
    {
        return;
    }
    let mut removed = Vec::new();
    for key in SPIKE_KEYS.iter().chain(BLOB_KEYS.iter()) {
        let c = std::ffi::CString::new(*key).unwrap();
        // One name may be there twice (two types): until none is left that should go.
        for _ in 0..4 {
            let mut t: sys::nvs_type_t = 0;
            if unsafe { sys::nvs_find_key(h, c.as_ptr(), &mut t) } != sys::ESP_OK {
                break;
            }
            let spike = SPIKE_KEYS.contains(key) || t != sys::nvs_type_t_NVS_TYPE_BLOB;
            if !spike || unsafe { sys::nvs_erase_key(h, c.as_ptr()) } != sys::ESP_OK {
                break;
            }
            removed.push(*key);
        }
    }
    if !removed.is_empty() {
        unsafe { sys::nvs_commit(h) };
        log::info!("NUM|ota|tidy|removed={}", removed.join(","));
    }
    unsafe { sys::nvs_close(h) };
}

// ---------------------------------------------------------------------------------------------
// The state, for the console

/// The last state the main loop saw, one line: what `firmware` on the console prints.
static STATE: Mutex<String> = Mutex::new(String::new());

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The console's `firmware` (on the console's thread): the update state, read only.
pub fn command(line: &str) -> bool {
    if line.trim() != "firmware" {
        return false;
    }
    let s = STATE.lock().unwrap().clone();
    log::info!(
        "FW|{}",
        if s.is_empty() {
            "no state yet (the boot has not got that far)"
        } else {
            &s
        }
    );
    true
}

// ---------------------------------------------------------------------------------------------
// The updates of this boot

/// One update at a time, the proof of this boot's image, the report for the hub.
pub struct Ota {
    nvs: Option<EspNvs<NvsDefault>>,
    kept: Kept,
    /// The image that runs: its SHA-256 (zeros when it could not be read) and order.
    running: Running,
    release: Option<String>,
    /// The running slot's label and state (`ESP_OTA_IMG_*`, None: not in `otadata`).
    slot: String,
    state: Option<sys::esp_ota_img_states_t>,
    proof: Proof,
    /// What to tell the hub once the image is not pending and the link is up.
    report: Option<Report>,
    rx: Option<Receiver<Slot>>,
    /// The update screen's second line, for the transfer under way.
    from_to: String,
    /// The first chunk of the transfer was written (the screen wakes once).
    started: bool,
    /// `done` went out: the main loop restarts once it has drawn "Restarting".
    restart: bool,
    t_start: i64,
}

impl Ota {
    /// At boot, once storage is up (`nvs`: None in safe mode without storage; nothing is kept
    /// or reported then, and the proof still runs).
    pub fn boot(nvs: Option<EspDefaultNvsPartition>) -> Ota {
        if nvs.is_some() {
            tidy_spike_keys();
        }
        let nvs = nvs.and_then(|n| EspNvs::new(n, link_store::NAMESPACE, true).ok());
        let kept = nvs
            .as_ref()
            .map(|n| Kept::load(&Nvs(n)))
            .unwrap_or_default();
        let t = now_us();
        let sha = running_sha(&kept);
        let hash_ms = (now_us() - t) / 1000;
        if sha.is_none() {
            // Nothing to compare with: no report (it could only guess), order 0.
            log::warn!("ota: the running image could not be hashed; it counts as unknown");
        }
        let report = sha.and_then(|s| kept.report(s));
        let p = running_part();
        let mut state = state_of(p);
        let pending = state == Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_PENDING_VERIFY);
        let mut kept = kept;
        match state {
            // Proven at an earlier boot: finish keeping that proof if a power cut cut it short
            // (the mark held, the manifest or floor may not have).
            Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_VALID) => {
                if let (Some(n), Some(s)) = (nvs.as_ref(), sha.as_ref()) {
                    if kept.proof_to_finish(s) {
                        let keys = trusted(Some(n), None);
                        match dev::proved(&mut Nvs(n), &kept, s, &keys) {
                            Ok(floor) => log::info!("NUM|ota|proof_finished|floor={floor}"),
                            Err(e) => log::warn!("ota: finishing the last proof failed: {e}"),
                        }
                        kept = Kept::load(&Nvs(n));
                    }
                }
            }
            Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_PENDING_VERIFY) => {}
            // A cable image, or one the bootloader fell back to with nothing valid: adopt it.
            _ if !p.is_null() => {
                adopt(p, state);
                state = state_of(p);
            }
            _ => {}
        }
        let sha = sha.unwrap_or([0; 32]);
        let running = kept.running_image(sha);
        let release = kept.release(&sha);
        let o = Ota {
            nvs,
            kept,
            running,
            release,
            slot: label(p),
            state,
            proof: Proof::new(pending),
            report,
            rx: None,
            from_to: String::new(),
            started: false,
            restart: false,
            t_start: 0,
        };
        log::info!(
            "NUM|ota|boot|slot={}|state={}|pending={pending}|image={}|order={}|floor={}|hash_ms={hash_ms}|next_slot_bytes={}|report={:?}",
            o.slot,
            o.state_name(),
            hex(&sha),
            running.order,
            o.kept.floor,
            Slot::next().slot_size(),
            o.report
        );
        o
    }

    /// What `hello`, pairing and the tiles say the firmware is: `0.3.0+5c25cc2`, or the short
    /// hash alone for a cable image.
    pub fn firmware(&self) -> String {
        dev::firmware_text(self.release.as_deref(), &self.running.sha256)
    }

    /// The image that runs (its SHA-256, zeros when it could not be read, and order).
    pub fn running(&self) -> Running {
        self.running
    }

    /// The release its kept manifest names (None: a cable image).
    pub fn release(&self) -> Option<&str> {
        self.release.as_deref()
    }

    /// The floor this device never goes below.
    pub fn floor(&self) -> u32 {
        self.kept.floor
    }

    fn state_name(&self) -> &'static str {
        state_name(self.state)
    }

    /// Writes the console's line (after anything that changes it). `pin`: for the hub's key.
    pub fn publish(&self, pin: Option<&Pin>) {
        let keys = trusted(self.nvs.as_ref(), pin);
        let ids = |l: &[[u8; 32]]| {
            l.iter()
                .map(|k| hex(&update::manifest::key_id(k)))
                .collect::<Vec<_>>()
                .join(",")
        };
        let kept = self
            .kept
            .running
            .as_deref()
            .and_then(|b| Manifest::parse(b).ok());
        let next = Slot::next();
        let line = format!(
            "slot={}|state={}|proof={}|next={}|next_bytes={}|image={}|firmware={}|order={}|floor={}|kept={}|kept_order={}|tried={}|why={}|release_keys={}{}|revoked={}|hub_key={}|transfer={}|report={}",
            self.slot,
            self.state_name(),
            if self.proof.pending() { "pending" } else { "done" },
            label(next.part),
            next.slot_size(),
            hex(&self.running.sha256),
            self.firmware(),
            self.running.order,
            self.kept.floor,
            kept.as_ref().map_or("none".into(), |m| hex(&m.sha256)),
            kept.as_ref().map_or(0, |m| m.order),
            self.kept.tried_id.map_or("none".into(), |i| i.to_string()),
            self.kept.why.as_deref().unwrap_or("none"),
            ids(RELEASE_KEYS),
            if cfg!(feature = "insecure-test-release-key") {
                " (TEST)"
            } else {
                ""
            },
            REVOKED.len(),
            keys.hub.map_or("none".into(), |k| hex(&update::manifest::key_id(&k))),
            self.rx
                .as_ref()
                .map_or("none".into(), |r| format!("{}:{}%", r.id, r.percent())),
            if self.report.is_some() { "due" } else { "none" }
        );
        *STATE.lock().unwrap() = line;
    }

    /// The update screen, while a transfer runs (from its first chunk) and while it restarts.
    pub fn card(&self) -> Option<Card> {
        if self.restart {
            return Some(Card::Restarting {
                from_to: self.from_to.clone(),
            });
        }
        let r = self.rx.as_ref().filter(|r| !r.done() && r.written() > 0)?;
        Some(Card::Updating {
            percent: r.percent().min(99),
            from_to: self.from_to.clone(),
        })
    }

    /// True once, when a transfer's first chunk is written: the screen wakes.
    pub fn take_started(&mut self) -> bool {
        let s = self.started && self.rx.as_ref().is_some_and(|r| r.written() > 0);
        if s {
            self.started = false;
        }
        s
    }

    /// `done` went out: restart now (after drawing "Restarting" and closing the link).
    pub fn restart_due(&self) -> bool {
        self.restart
    }

    /// The hub's offer (over the encrypted link to the pinned hub). Returns the messages to send.
    /// `room`: the transfer's frame buffers are reserved (`net::frames`); they are released
    /// again unless a transfer is under way afterwards.
    pub fn offer(
        &mut self,
        offer: Offer,
        pin: Option<&Pin>,
        usb: bool,
        battery: Option<u8>,
        idle: bool,
        room: bool,
    ) -> Vec<String> {
        log::info!(
            "NUM|ota|offer|id={}|manifest_bytes={}|origin={}|usb={usb}|battery={battery:?}|idle={idle}",
            offer.id,
            offer.manifest.len(),
            offer.origin.name()
        );
        let keys = trusted(self.nvs.as_ref(), pin);
        let ctx = Ctx {
            running: self.running,
            proven: !self.proof.pending(),
            chip: update::CHIP_C6,
            board: update::BOARD_C6,
            layout: update::LAYOUT,
            floor: self.kept.floor,
            usb,
            battery_percent: battery,
            hub: HubRole::Own,
            keys: &keys,
            idle,
            room,
        };
        let was = self.rx.as_ref().map(|r| r.id);
        let out = on_offer(&mut self.rx, &offer, &ctx, Slot::next);
        match (&out, self.rx.as_ref()) {
            (Out::Pull { offset: 0, .. }, Some(r)) if was != Some(r.id) || r.written() == 0 => {
                let to = Manifest::parse(&r.accepted.manifest).ok();
                self.from_to = to.map_or_else(String::new, |m| {
                    dev::from_to(self.release.as_deref(), &self.running.sha256, &m)
                });
                let (free, largest, min) = crate::net::heap();
                log::info!(
                    "NUM|ota|accepted|id={}|signer={:?}|order={}|size={}|image={}|{}|free={free}|largest={largest}|min_free={min}",
                    r.id,
                    r.accepted.signer,
                    r.accepted.order,
                    r.accepted.size,
                    hex(&r.accepted.sha256),
                    self.from_to
                );
                self.started = true;
                self.t_start = now_us();
            }
            (Out::Pull { offset, .. }, _) => log::info!("NUM|ota|continue|offset={offset}"),
            (Out::Refused { reason, .. }, _) => {
                log::info!("NUM|ota|refused|id={}|reason={}", offer.id, reason.name())
            }
            _ => {}
        }
        self.drop_over();
        self.publish(pin);
        out.to_json().into_iter().collect()
    }

    /// One binary frame of the link: an image chunk, or another kind (ignored). Returns the
    /// messages to send; after `done` the restart is due ([`Ota::restart_due`]).
    ///
    /// A chunk is matched to the transfer by its offer id, not by the connection it came on:
    /// after a dropped link a chunk of the old connection could only land at its offset, and the
    /// SHA-256 over every byte (checked against the signed manifest before the slot is chosen)
    /// fails a transfer that took a wrong one. Harmless, so not tracked.
    pub fn chunk(&mut self, frame: &[u8], pin: Option<&Pin>) -> Vec<String> {
        if frame.first() != Some(&CHUNK_FRAME) {
            return Vec::new();
        }
        let Some(rx) = self.rx.as_mut() else {
            return Vec::new();
        };
        let before = rx.percent();
        let out = rx.chunk(frame, update::CHIP_C6);
        let step = rx.percent() / 10 != before / 10;
        if step {
            let (free, largest, min) = crate::net::heap();
            log::info!(
                "NUM|ota|progress|percent={}|bytes={}|ms={}|max_write_us={}|heap={free}|largest={largest}|min_heap={min}",
                rx.percent(),
                rx.written(),
                (now_us() - self.t_start) / 1000,
                take_max_write(),
            );
        }
        let mut msgs: Vec<String> = out.to_json().into_iter().collect();
        match out {
            Out::Verifying { id } => {
                // What the next boot reports on, kept before the slot is chosen. Not kept (an
                // NVS write failed, or no storage): the update ends `write` and the slot is never
                // chosen; one the next boot could not report on does not happen.
                let kept = match self.nvs.as_ref() {
                    Some(n) => dev::trying(&mut Nvs(n), &rx.accepted.manifest, id).is_ok(),
                    None => false,
                };
                let done = if kept {
                    rx.verify()
                } else {
                    log::warn!("ota: the try could not be kept in NVS; the update ends");
                    rx.abandon(Reason::Write)
                };
                log::info!(
                    "NUM|ota|transfer|bytes={}|ms={}|kept={kept}|outcome={done:?}",
                    rx.written(),
                    (now_us() - self.t_start) / 1000
                );
                match done {
                    Out::Done { .. } => self.restart = true,
                    _ if kept => {
                        if let Some(n) = self.nvs.as_ref() {
                            let _ = dev::untry(&mut Nvs(n));
                        }
                    }
                    _ => {}
                }
                msgs.extend(done.to_json());
            }
            Out::Failed { reason, .. } => log::warn!("NUM|ota|failed|reason={}", reason.name()),
            _ => {}
        }
        self.drop_over();
        if step || matches!(out, Out::Verifying { .. } | Out::Failed { .. }) {
            self.publish(pin);
        }
        msgs
    }

    /// A frame was lost for want of memory (`net`): a transfer under way ends `failed`,
    /// `memory` (the old image keeps running; the hub may offer again). Returns the messages.
    pub fn out_of_memory(&mut self, pin: Option<&Pin>) -> Vec<String> {
        let out = self
            .rx
            .as_mut()
            .map_or(Out::None, |r| r.abandon(Reason::Memory));
        if out != Out::None {
            log::warn!("NUM|ota|failed|reason=memory");
        }
        self.drop_over();
        self.publish(pin);
        out.to_json().into_iter().collect()
    }

    /// The hub withdrew offer `id`.
    pub fn cancel(&mut self, id: u32, pin: Option<&Pin>) -> Vec<String> {
        let out = self.rx.as_mut().map_or(Out::None, |r| r.cancel(id));
        if out != Out::None {
            log::info!("NUM|ota|cancelled|id={id}");
        }
        self.drop_over();
        self.publish(pin);
        out.to_json().into_iter().collect()
    }

    /// The link dropped: the transfer waits for its offer again (another offer from the hub may
    /// take its place).
    pub fn link_lost(&mut self) {
        if let Some(r) = self.rx.as_mut() {
            r.link_lost();
        }
    }

    /// `welcome` came over `NK` from the pinned hub (`encrypted`, `pinned`): the proof's last
    /// part. A full `welcome`: the hub has no lifeline-only answer yet (epic #174's task 5 adds
    /// it, and with it a `welcome` that does not count).
    pub fn welcomed(&mut self, encrypted: bool, pinned: bool) {
        self.proof.welcomed(encrypted, pinned, true);
    }

    /// Every loop: a transfer the hub left (`idle`), the proof. `frames`: frames drawn since
    /// boot; `safe`: safe mode. Returns the messages to send.
    pub fn tick(&mut self, frames: u32, safe: bool, pin: Option<&Pin>) -> Vec<String> {
        let now: Ms = now_us() / 1000;
        let mut msgs = Vec::new();
        if let Some(r) = self.rx.as_mut() {
            let out = r.tick(now);
            if let Out::Failed { reason, .. } = out {
                log::warn!("NUM|ota|failed|reason={}", reason.name());
                msgs.extend(out.to_json());
                self.drop_over();
                self.publish(pin);
            }
        }
        if let Some(v) = self.proof.check(frames, now, safe) {
            self.decide(v, pin);
        }
        msgs
    }

    /// The report the hub is owed, once the image that runs is not pending and the encrypted
    /// link to the pinned hub is up (`live`). The main loop sends it, then [`Ota::reported`].
    pub fn report_due(&self, live: bool) -> Option<String> {
        if !live || self.proof.pending() {
            return None;
        }
        self.report.as_ref().map(Report::to_json)
    }

    /// The report went out: the try is forgotten (a send that failed keeps it for the next
    /// `welcome`).
    pub fn reported(&mut self, pin: Option<&Pin>) {
        let Some(r) = self.report.take() else { return };
        log::info!("NUM|ota|report|{r:?}");
        if let Some(n) = self.nvs.as_ref() {
            if let Err(e) = dev::reported(&mut Nvs(n)) {
                log::warn!("ota: forgetting the reported update failed: {e}");
            }
        }
        self.kept.tried = None;
        self.kept.tried_id = None;
        self.kept.why = None;
        self.publish(pin);
    }

    fn decide(&mut self, v: Verdict, pin: Option<&Pin>) {
        let since_boot_ms = now_us() / 1000;
        match v {
            Verdict::Valid => {
                let r = unsafe { sys::esp_ota_mark_app_valid_cancel_rollback() };
                if r != sys::ESP_OK {
                    // Not marked: the bootloader would abort it at the next boot anyway. It
                    // counts as failed; its manifest is never kept, the rollback follows.
                    log::warn!("NUM|ota|mark_valid_failed|err={r}");
                    self.proof.failed(Reason::Write);
                    return self.decide(Verdict::Invalid(Reason::Write), pin);
                }
                let keys = trusted(self.nvs.as_ref(), pin);
                let floor = match self.nvs.as_ref() {
                    Some(n) => dev::proved(&mut Nvs(n), &self.kept, &self.running.sha256, &keys)
                        .unwrap_or(self.kept.floor),
                    None => self.kept.floor,
                };
                if let Some(n) = self.nvs.as_ref() {
                    self.kept = Kept::load(&Nvs(n));
                }
                self.running = self.kept.running_image(self.running.sha256);
                self.release = self.kept.release(&self.running.sha256);
                self.state = Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_VALID);
                log::info!(
                    "NUM|ota|proven|since_boot_ms={since_boot_ms}|order={}|floor={floor}|firmware={}",
                    self.running.order,
                    self.firmware()
                );
                self.publish(pin);
            }
            Verdict::Invalid(reason) => {
                log::warn!(
                    "NUM|ota|rollback|reason={}|since_boot_ms={since_boot_ms}",
                    reason.name()
                );
                if let Some(n) = self.nvs.as_ref() {
                    if let Err(e) = dev::rolling_back(&mut Nvs(n), reason) {
                        log::warn!("ota: keeping why failed ({e}); the report will say `reset`");
                    }
                }
                // Marks this image invalid and restarts into the slot before. It returns only
                // when ESP-IDF sees no valid entry to go back to (`ESP_ERR_OTA_ROLLBACK_FAILED`:
                // an `otadata` with only this image's entry, e.g. a board flashed by cable and
                // not adopted). The image failed all the same ([`Proof::pending`] stays true:
                // no `proven`, no offer): restart anyway. The bootloader then marks the pending
                // entry `aborted` and, with no valid entry left, boots `ota_0` (ESP-IDF 5.5.2,
                // `bootloader_support/src/bootloader_utility.c`,
                // `bootloader_utility_get_selected_boot_partition`: the PENDING_VERIFY → ABORTED
                // loop, then "No factory image, trying OTA 0"; `bootloader_utility_load_boot_image`
                // tries the other slots if that one does not load). That image boots unadopted
                // and is adopted then ([`adopt`]); its report says `rolled-back`.
                let r = unsafe { sys::esp_ota_mark_app_invalid_rollback_and_reboot() };
                log::warn!("NUM|ota|rollback_refused|err={r}|restarting_anyway=true");
                unsafe { sys::esp_restart() };
            }
        }
    }

    /// Drops a transfer that is over; with none under way, its frame buffers go back to the
    /// heap (`net::frames`, reserved at the offer).
    fn drop_over(&mut self) {
        if self.rx.as_ref().is_some_and(|r| r.over()) {
            self.rx = None;
        }
        if self.rx.is_none() && crate::net::frames::reserved() {
            crate::net::frames::release();
            let (free, largest, min) = crate::net::heap();
            log::info!("NUM|heap|released|free={free}|largest={largest}|min_free={min}");
        }
    }
}

/// The slowest write (an erase and a write) since the last progress line, µs.
static MAX_WRITE_US: AtomicU32 = AtomicU32::new(0);

fn take_max_write() -> u32 {
    MAX_WRITE_US.swap(0, Ordering::Relaxed)
}

// ---------------------------------------------------------------------------------------------
// The image's app description

const fn cstr<const N: usize>(s: &str) -> [core::ffi::c_char; N] {
    let b = s.as_bytes();
    assert!(b.len() < N);
    let mut out = [0 as core::ffi::c_char; N];
    let mut i = 0;
    while i < b.len() {
        out[i] = b[i] as core::ffi::c_char;
        i += 1;
    }
    out
}

/// The image's app description (`esp_app_desc_t`, at the start of its first data segment): what
/// the bootloader, `esp_ota_get_partition_description`, the hub's image check and the core's
/// [`update::check_header`] read. ESP-IDF's own is weak; this one replaces it and names
/// ShrimpOS's project (`shrimp-firmware`), with **no version, no commit and no build time**
/// (ADR 0015, 5.4: an unchanged firmware must hash the same; what an image is, its manifest
/// says). `idf_ver` names the ESP-IDF it is built on, which is part of what it is: written by
/// hand, so the build fails when esp-idf-sys's ESP-IDF is another (the check below).
const _: () = assert!(
    sys::ESP_IDF_VERSION_MAJOR == 5
        && sys::ESP_IDF_VERSION_MINOR == 5
        && sys::ESP_IDF_VERSION_PATCH == 2,
    "the app description's idf_ver says v5.5.2: change it with ESP-IDF"
);
#[no_mangle]
#[used]
#[link_section = ".rodata_desc"]
#[allow(non_upper_case_globals)]
pub static esp_app_desc: sys::esp_app_desc_t = sys::esp_app_desc_t {
    magic_word: sys::ESP_APP_DESC_MAGIC_WORD,
    secure_version: 0,
    reserv1: [0; 2],
    version: [0; 32],
    project_name: cstr(update::PROJECT),
    time: [0; 16],
    date: [0; 16],
    idf_ver: cstr("v5.5.2"),
    app_elf_sha256: [0; 32],
    min_efuse_blk_rev_full: sys::CONFIG_ESP_EFUSE_BLOCK_REV_MIN_FULL as _,
    max_efuse_blk_rev_full: sys::CONFIG_ESP_EFUSE_BLOCK_REV_MAX_FULL as _,
    mmu_page_size: 0,
    reserv3: [0; 3],
    reserv2: [0; 18],
};
