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
//! - **The question "Update?"** (design round 10, moment 1; `shrimp_core::update::ask`): an offer
//!   the policy asks about (`origin` `auto` from its own hub) is held, not refused: the main loop
//!   opens the question when the shrimp is calm, and its answer is the transfer's first `pull`
//!   (Update) or `refused` `approval` (Later). Nothing of the transfer is reserved while it asks.
//! - **The update's screens** ([`Ota::refresh`]): the question, "Plug me in", the shrimp that
//!   fills, "Checking" (drawn before the check runs, [`Ota::verify`]) and "Restarting", built
//!   only when what they say changes (no allocation per frame), with their place in
//!   `shrimp_core::screen::Layer::ORDER` ([`Ota::layer`]).
//! - **After it** (design round 10, moments 3 and 4; `shrimp_core::update::after`): the splash
//!   of a boot that follows an update names the firmware ([`Ota::splash_version`]); once the
//!   new image proved itself the "Updated to 0.3.0" strip ([`Ota::strip`]); after a rollback
//!   "Went back", and "Stopped" for an update the person saw that ended before the restart
//!   ([`Ota::after_wants`]: the layer `after`, until a press).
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
use shrimp_core::screen::Layer;
use shrimp_core::splash::{Ask, Card, Choice, Progress, Under, PAUSED_MS};
use shrimp_core::time::Ms;
use shrimp_core::update::after::{self, Ended, Moments};
use shrimp_core::update::ask::{self, Answered, Offered, Question, Stage};
use shrimp_core::update::device::{self as dev, ImageEnd, Keeping, Kept};
use shrimp_core::update::{
    self, assess, no_room_to_check, on_offer, power_holds, Ctx, Flash, HubRole, KeyId, Manifest,
    Offer, Out, Proof, Reason, Receiver, Report, Running, TrustedKeys, Verdict, CHUNK_FRAME,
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

/// The stable primary release key (key id `dbe1f727cdf35d68`): signs every stable release; its
/// seed is in the `release` environment (docs/agents/releases.md, "Key setup with the owner").
/// The same key as `STABLE_PRIMARY_KEY` in `packages/hub/src/update/release-keys.ts`.
const STABLE_PRIMARY_KEY: [u8; 32] = [
    0x6f, 0x17, 0x41, 0x08, 0x09, 0x02, 0x90, 0xd6, 0xf7, 0x26, 0xf9, 0xae, 0xd5, 0xaf, 0x62, 0x35,
    0xc2, 0xc9, 0x0e, 0x4a, 0x0d, 0x49, 0x24, 0xf4, 0xe3, 0x22, 0x58, 0xc2, 0x55, 0x15, 0x94, 0xff,
];
/// The stable spare release key (key id `691c5b440f21e035`): kept offline by the owner, signs
/// only after a rotation. The same key as `STABLE_SPARE_KEY` in `release-keys.ts`.
const STABLE_SPARE_KEY: [u8; 32] = [
    0xb6, 0xe2, 0x64, 0x1e, 0x51, 0xb7, 0xe2, 0x06, 0x5a, 0xfa, 0x36, 0x64, 0x1c, 0xea, 0x4c, 0x5f,
    0xdc, 0x54, 0x4d, 0xe7, 0x1b, 0x12, 0x1d, 0x52, 0xa4, 0x59, 0xf3, 0x46, 0xce, 0x91, 0xc1, 0x45,
];

/// The project's release keys, compiled in (ADR 0015, section 2): the stable primary and spare,
/// and the TEST key only in a development build. Never a pre-release key: a shrimp does not
/// trust one (a hub signs a pre-release's firmware again with its own key).
#[cfg(feature = "insecure-test-release-key")]
pub static RELEASE_KEYS: &[[u8; 32]] = &[STABLE_PRIMARY_KEY, STABLE_SPARE_KEY, TEST_RELEASE_KEY];
#[cfg(not(feature = "insecure-test-release-key"))]
pub static RELEASE_KEYS: &[[u8; 32]] = &[STABLE_PRIMARY_KEY, STABLE_SPARE_KEY];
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
    /// "Update?" (round 10): an offer the policy asks about, held until the person answers.
    question: Question,
    /// From and to of the update under way or asked about, as its cards say them.
    from: String,
    to: String,
    /// Every byte is in: the check runs once "Checking" is drawn ([`Ota::verify`]).
    verify_due: bool,
    /// "Buttons pause for now" until then (a press or a tap on the progress card).
    paused_until: Ms,
    /// The update screen as last built ([`Ota::refresh`]), what it says, and a count that moves
    /// whenever it changes.
    view: Option<Card>,
    view_key: Option<ViewKey>,
    view_gen: u32,
    /// The first chunk of the transfer was written (the screen wakes once).
    started: bool,
    /// What the shrimp still says about its updates ("Updated", "Went back", "Stopped").
    after: Moments,
    /// The update the person saw (its progress showed, or they said Update): its end before
    /// the restart says "Stopped".
    watched: Option<u32>,
    /// The splash's version on this boot ("Connected · 0.3.0"): a boot that follows an update.
    splash_version: Option<String>,
    /// `done` went out: the main loop restarts once it has drawn "Restarting".
    restart: bool,
    t_start: i64,
    /// This boot's proof is still to be kept (`dev::Keeping`, #283): the report waits.
    keeping: Keeping,
}

// Every method is `#[inline(never)]` (#283): `main` calls them, and inlined their locals would
// sit in `main`'s frame, on the main task's stack, for as long as the device runs.
impl Ota {
    /// At boot, once storage is up (`nvs`: None in safe mode without storage; nothing is kept
    /// or reported then, and the proof still runs).
    #[inline(never)]
    pub fn boot(nvs: Option<EspDefaultNvsPartition>) -> Box<Ota> {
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
        let mut keeping = Keeping::default();
        match state {
            // Proven at an earlier boot: finish keeping that proof if a power cut cut it short
            // (the mark held, the manifest or floor may not have).
            Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_VALID) => {
                if let (true, Some(s)) = (nvs.is_some(), sha.as_ref()) {
                    if kept.proof_to_finish(s) {
                        // Kept below, once the state is built (`keep_proof`); the report
                        // waits for it.
                        log::info!("NUM|ota|proof_to_finish");
                        keeping.owe();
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
        // What this boot says about the update before it (round 10): the splash names what
        // runs; after a rollback, "Went back" with the reason, until a press.
        let still = after::name(release.as_deref(), &sha);
        let splash_version = after::splash_version(report.as_ref(), &still);
        let mut moments = Moments::default();
        if let Some(Report::RolledBack { reason, .. }) = &report {
            let tried = kept
                .tried
                .as_deref()
                .and_then(|b| Manifest::parse(b).ok())
                .map_or_else(String::new, |m| ask::version_of(&m));
            if moments.went_back(*reason, &tried, &still) {
                log::info!("NUM|ota|after|went_back|reason={}", reason.name());
                // Kept until the press: the report that clears the rollback goes out at the
                // first `welcome`, and a restart before the press must not lose the card. Only
                // this key of the update keys' namespace is written (never the pairing keys).
                if let (Some(n), Some(t)) = (nvs.as_ref(), moments.card(0)) {
                    if after::load_unsaid(&Nvs(n)).as_ref() != Some(t) {
                        if let Err(e) = after::keep_unsaid(&mut Nvs(n), t) {
                            log::warn!("ota: keeping the went back card failed: {e}");
                        }
                    }
                }
            }
        } else if let Some(t) = nvs.as_ref().and_then(|n| after::load_unsaid(&Nvs(n))) {
            // A "Went back" an earlier boot found and nobody dismissed: it shows again.
            log::info!("NUM|ota|after|went_back|unsaid");
            moments.restore(t);
        }
        // Built in its box here (#283): returned by value it would take its size in `main`'s
        // frame.
        let mut o = Box::new(Ota {
            nvs,
            kept,
            running,
            release,
            slot: label(p),
            state,
            proof: Proof::new(pending),
            report,
            rx: None,
            question: Question::default(),
            from: String::new(),
            to: String::new(),
            verify_due: false,
            paused_until: 0,
            view: None,
            view_key: None,
            view_gen: 0,
            started: false,
            after: moments,
            watched: None,
            splash_version,
            restart: false,
            t_start: 0,
            keeping,
        });
        o.keep_proof(None, now_us() / 1000);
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
    #[inline(never)]
    pub fn firmware(&self) -> String {
        dev::firmware_text(self.release.as_deref(), &self.running.sha256)
    }

    /// The image that runs (its SHA-256, zeros when it could not be read, and order).
    #[inline(never)]
    pub fn running(&self) -> Running {
        self.running
    }

    /// The release its kept manifest names (None: a cable image).
    #[inline(never)]
    pub fn release(&self) -> Option<&str> {
        self.release.as_deref()
    }

    /// The floor this device never goes below.
    #[inline(never)]
    pub fn floor(&self) -> u32 {
        self.kept.floor
    }

    #[inline(never)]
    fn state_name(&self) -> &'static str {
        state_name(self.state)
    }

    /// Writes the console's line (after anything that changes it). `pin`: for the hub's key.
    #[inline(never)]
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

    /// What the update's screen says now ([`Ota::refresh`] builds it only when this changes).
    #[inline(never)]
    fn key(&self, now: Ms, s: &Around) -> Option<ViewKey> {
        let under = || {
            if now < self.paused_until {
                UnderKey::Paused
            } else if !s.live {
                UnderKey::Waiting
            } else if s.usb {
                UnderKey::Plugged
            } else {
                UnderKey::Battery
            }
        };
        if self.restart {
            return Some(ViewKey::Restarting);
        }
        if self.verify_due {
            return Some(ViewKey::Checking { under: under() });
        }
        if let Some(r) = self.rx.as_ref().filter(|r| !r.done() && r.written() > 0) {
            // Its progress shows: its end before the restart says "Stopped".
            return Some(ViewKey::Progress {
                percent: r.percent().min(99),
                under: under(),
            });
        }
        if self.after.shown() {
            return Some(ViewKey::Told);
        }
        if self.question.plug(now) {
            return Some(ViewKey::Plug { percent: s.battery });
        }
        if self.question.on_screen(now) {
            let chosen = self.question.chosen(now);
            let fill = s
                .fill
                .filter(|_| chosen.is_none() && self.question.shown())
                .map(|(c, p)| (c, (p.clamp(0.0, 1.0) * 100.0) as u8));
            return Some(ViewKey::Question {
                fill,
                chosen,
                plugged: !power_holds(s.usb, s.battery),
            });
        }
        None
    }

    /// Builds the update's screen when what it says changed: true then (the caller redraws).
    /// Cheap when nothing changed: a key compared, nothing allocated.
    #[inline(never)]
    pub fn refresh(&mut self, now: Ms, s: &Around) -> bool {
        let key = self.key(now, s);
        if key == self.view_key {
            return false;
        }
        let progress = |percent: u8, under: UnderKey, from: &str, to: &str| Progress {
            percent,
            from: from.into(),
            to: to.into(),
            under: match under {
                UnderKey::Plugged => Under::Plugged,
                UnderKey::Battery => Under::Battery,
                UnderKey::Paused => Under::Paused,
                UnderKey::Waiting => Under::Waiting(crate::screens::name_of(s.hub)),
            },
        };
        self.view = key.map(|k| match k {
            ViewKey::Restarting => Card::Restarting {
                from: self.from.clone(),
                to: self.to.clone(),
            },
            ViewKey::Checking { under } => {
                Card::Checking(progress(100, under, &self.from, &self.to))
            }
            ViewKey::Progress { percent, under } => {
                Card::Updating(progress(percent, under, &self.from, &self.to))
            }
            ViewKey::Told => match self.after.card(now) {
                Some(t) => Card::Told(t.clone()),
                None => Card::Restarting {
                    from: String::new(),
                    to: String::new(),
                },
            },
            ViewKey::Plug { percent } => Card::PlugIn {
                to: self.to.clone(),
                percent,
            },
            ViewKey::Question {
                fill,
                chosen,
                plugged,
            } => Card::Question(Ask {
                version: self.question.version().unwrap_or_default().into(),
                covers: if plugged {
                    "starts once plugged in"
                } else {
                    "this shrimp"
                }
                .into(),
                fill,
                chosen,
            }),
        });
        if matches!(
            key,
            Some(ViewKey::Progress { .. } | ViewKey::Checking { .. })
        ) {
            self.watched = self.rx.as_ref().map(|r| r.id);
        }
        self.view_key = key;
        self.view_gen = self.view_gen.wrapping_add(1);
        true
    }

    /// The update's screen as last built, and its count (it moves whenever the screen changes).
    #[inline(never)]
    pub fn view(&self) -> Option<(&Card, u32)> {
        self.view.as_ref().map(|c| (c, self.view_gen))
    }

    /// Its place in the order of who holds the screen: an update under way (progress,
    /// "Checking", "Restarting") above everything but safe mode; the question and "Plug me in"
    /// over the widgets only.
    #[inline(never)]
    pub fn layer(&self) -> Option<Layer> {
        self.view_key.map(|k| match k {
            ViewKey::Question { .. } | ViewKey::Plug { .. } => Layer::Question,
            ViewKey::Told => Layer::After,
            _ => Layer::Updating,
        })
    }

    /// An update under way shows (progress, "Checking", "Restarting"): presses and taps only
    /// say "Buttons pause for now" ([`Ota::pressed`]).
    #[inline(never)]
    pub fn updating(&self) -> bool {
        self.layer() == Some(Layer::Updating)
    }

    /// A press or a tap while an update runs: the progress card says "Buttons pause for now"
    /// for [`PAUSED_MS`].
    #[inline(never)]
    pub fn pressed(&mut self, now: Ms) {
        if self.updating() {
            self.paused_until = now + PAUSED_MS;
        }
    }

    /// True once, when a transfer's first chunk is written: the screen wakes.
    #[inline(never)]
    pub fn take_started(&mut self) -> bool {
        let s = self.started && self.rx.as_ref().is_some_and(|r| r.written() > 0);
        if s {
            self.started = false;
        }
        s
    }

    /// `done` went out: restart now (after drawing "Restarting" and closing the link).
    #[inline(never)]
    pub fn restart_due(&self) -> bool {
        self.restart
    }

    /// The hub's offer (over the encrypted link to the pinned hub). Returns the messages to send.
    /// `room`: reserves the transfer's frame buffers (`net::frames`), true if it could; called
    /// only when the offer goes to a transfer now (never for one the question holds), and they
    /// are released again unless a transfer is under way afterwards.
    ///
    /// `now`: uptime ms; `day`: the local day when the device knows its clock and zone (for
    /// "Later", `shrimp_core::update::ask::local_day`).
    #[allow(clippy::too_many_arguments)]
    #[inline(never)]
    pub fn offer(
        &mut self,
        offer: Offer,
        pin: Option<&Pin>,
        usb: bool,
        battery: Option<u8>,
        idle: bool,
        room: impl FnOnce() -> bool,
        now: Ms,
        day: Option<i64>,
    ) -> Vec<String> {
        log::info!(
            "NUM|ota|offer|id={}|manifest_bytes={}|origin={}|usb={usb}|battery={battery:?}|idle={idle}",
            offer.id,
            offer.manifest.len(),
            offer.origin.name()
        );
        // The hub offers it again (its retry after `gap`): a "Stopped" about it goes unsaid.
        self.after.offered(offer.id);
        let keys = trusted(self.nvs.as_ref(), pin);
        // Always the own hub: the firmware takes offers from its pinned hub only (a guest hub's
        // `Ask` is not the question's, `ask::Question::offered`).
        let mut ctx = Ctx {
            running: self.running,
            proven: !self.proof.pending(),
            chip: crate::board::CHIP,
            board: crate::board::BOARD,
            layout: update::LAYOUT,
            floor: self.kept.floor,
            usb,
            battery_percent: battery,
            hub: HubRole::Own,
            keys: &keys,
            idle,
            room: false,
        };
        // The question's (round 10): an offer the policy asks about, while no transfer runs, or
        // one that takes the place of a transfer paused by a dropped link (the hub gave that one
        // up: it never keeps two). Held until the person answers; nothing goes to the hub
        // meanwhile.
        if self
            .rx
            .as_ref()
            .is_none_or(|r| r.over() || r.replaceable_by(&offer, HubRole::Own))
        {
            // The manifest's signature: on a stack of its own (#283).
            let Some(assessed) =
                crate::stack::deep("offer", || assess(&offer, &ctx, Slot::next().slot_size()))
            else {
                return self.no_deep_stack(offer.id, pin);
            };
            let o = self.question.offered(&offer, &assessed, now, day);
            if matches!(o, Offered::Asking | Offered::Answer(_) | Offered::Approved) {
                if let Some(r) = self.rx.take() {
                    log::info!("NUM|ota|gives_way|id={}|to={}", r.id, offer.id);
                    drop(r.give_up());
                }
            }
            match o {
                Offered::NotMine => {}
                // The same offer the person said Update to (the hub's retry after `memory` or
                // `gap`; the same id and image): held approved, never asked again. It starts as
                // an Update given does (the main loop's `update_ask::Moment`): not below the
                // power rule ("Plug me in"), mid-listen or under an open screen.
                Offered::Approved => {
                    if let Ok(m) = Manifest::parse(&offer.manifest) {
                        (self.from, self.to) =
                            ask::versions(self.release.as_deref(), &self.running.sha256, &m);
                    }
                    log::info!("NUM|ota|question|again_approved|id={}", offer.id);
                    self.drop_over();
                    self.publish(pin);
                    return Vec::new();
                }
                Offered::Asking => {
                    if let Ok(m) = Manifest::parse(&offer.manifest) {
                        (self.from, self.to) =
                            ask::versions(self.release.as_deref(), &self.running.sha256, &m);
                    }
                    log::info!("NUM|ota|asks|id={}|{} -> {}", offer.id, self.from, self.to);
                    self.drop_over();
                    self.publish(pin);
                    return Vec::new();
                }
                Offered::Again => {
                    log::info!(
                        "NUM|ota|asks_again|id={}|stage={:?}",
                        offer.id,
                        self.question.stage()
                    );
                    self.drop_over();
                    return Vec::new();
                }
                Offered::Answer(out) => {
                    log::info!(
                        "NUM|ota|refused|id={}|reason=approval|later_today=true",
                        offer.id
                    );
                    self.drop_over();
                    return out.to_json().into_iter().collect();
                }
            }
        }
        // Reserved only now: an offer the question holds never takes the memory (nor ends a
        // lingering capture for it). Not idle: refused `busy` without reserving.
        ctx.room = ctx.idle && room();
        let was = self.rx.as_ref().map(|r| r.id);
        let rx = &mut self.rx;
        let out = crate::stack::deep("offer", || on_offer(rx, &offer, &ctx, Slot::next));
        let Some(out) = out else {
            return self.no_deep_stack(offer.id, pin);
        };
        match (&out, self.rx.as_ref()) {
            (Out::Pull { offset: 0, .. }, Some(r)) if was != Some(r.id) || r.written() == 0 => {
                if let Ok(m) = Manifest::parse(&r.accepted.manifest) {
                    (self.from, self.to) =
                        ask::versions(self.release.as_deref(), &self.running.sha256, &m);
                }
                let (free, largest, min) = crate::net::heap();
                log::info!(
                    "NUM|ota|accepted|id={}|signer={:?}|order={}|size={}|image={}|{} -> {}|free={free}|largest={largest}|min_free={min}",
                    r.id,
                    r.accepted.signer,
                    r.accepted.order,
                    r.accepted.size,
                    hex(&r.accepted.sha256),
                    self.from,
                    self.to
                );
                self.started = true;
                self.after.started();
                self.t_start = now_us();
            }
            (Out::Pull { offset, .. }, _) => log::info!("NUM|ota|continue|offset={offset}"),
            (Out::Refused { reason, .. }, _) => {
                log::info!("NUM|ota|refused|id={}|reason={}", offer.id, reason.name())
            }
            _ => {}
        }
        self.ended(&out, now);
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
    #[inline(never)]
    pub fn chunk(&mut self, frame: &[u8], pin: Option<&Pin>) -> Vec<String> {
        if frame.first() != Some(&CHUNK_FRAME) {
            return Vec::new();
        }
        let Some(rx) = self.rx.as_mut() else {
            return Vec::new();
        };
        let before = rx.percent();
        let out = rx.chunk(frame, crate::board::CHIP);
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
        let msgs: Vec<String> = out.to_json().into_iter().collect();
        match out {
            Out::Verifying { .. } => {
                // Every byte is in: "Checking" is drawn first, then the check runs
                // ([`Ota::verify`], the main loop's next round).
                self.verify_due = true;
            }
            Out::Failed { reason, .. } => log::warn!("NUM|ota|failed|reason={}", reason.name()),
            _ => {}
        }
        self.ended(&out, now_us() / 1000);
        self.drop_over();
        if step || matches!(out, Out::Verifying { .. } | Out::Failed { .. }) {
            self.publish(pin);
        }
        msgs
    }

    /// Every byte is in and "Checking" had its round to be drawn: the check (the SHA-256 the
    /// manifest signed, then ESP-IDF's own, about a second or two of flash reads) and the slot.
    /// Returns the messages to send; after `done` the restart is due ([`Ota::restart_due`]).
    #[inline(never)]
    pub fn verify(&mut self, pin: Option<&Pin>) -> Vec<String> {
        if !std::mem::take(&mut self.verify_due) {
            return Vec::new();
        }
        // Cancelled or failed since the last byte came in: nothing to check.
        let Some(rx) = self
            .rx
            .as_mut()
            .filter(|r| !r.over() && !r.done() && r.written() == r.accepted.size)
        else {
            return Vec::new();
        };
        let id = rx.id;
        // What the next boot reports on, kept before the slot is chosen. Not kept (an NVS write
        // failed, or no storage): the update ends `write` and the slot is never chosen; one the
        // next boot could not report on does not happen.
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
        if let Out::Failed { reason, .. } = done {
            log::warn!("NUM|ota|failed|reason={}", reason.name());
        }
        self.ended(&done, now_us() / 1000);
        let msgs = done.to_json().into_iter().collect();
        self.drop_over();
        self.publish(pin);
        msgs
    }

    /// A frame was lost for want of memory (`net`): a transfer under way ends `failed`,
    /// `memory` (the old image keeps running; the hub may offer again). Returns the messages.
    #[inline(never)]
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

    /// No heap for the stack the offer's check runs on (#283): offer `id` is answered all the
    /// same (`update::no_room_to_check`: its own transfer ends `failed`, `memory`; otherwise it
    /// is refused `memory`, and a transfer of another offer goes on).
    #[inline(never)]
    fn no_deep_stack(&mut self, id: u32, pin: Option<&Pin>) -> Vec<String> {
        let out = no_room_to_check(&mut self.rx, id);
        log::warn!("NUM|ota|no_stack_for_check|id={id}|out={out:?}");
        self.ended(&out, now_us() / 1000);
        self.drop_over();
        self.publish(pin);
        out.to_json().into_iter().collect()
    }

    /// The hub withdrew offer `id` (a question about it goes, unanswered).
    #[inline(never)]
    pub fn cancel(&mut self, id: u32, pin: Option<&Pin>) -> Vec<String> {
        if self.question.cancel(id) {
            log::info!("NUM|ota|question_cancelled|id={id}");
        }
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
    #[inline(never)]
    pub fn link_lost(&mut self) {
        if let Some(r) = self.rx.as_mut() {
            r.link_lost();
        }
        // The question waits, hidden, for the hub to offer it again.
        self.question.link_lost(now_us() / 1000);
    }

    // ---- the question "Update?" (round 10; `shrimp_core::update::ask`) ----

    /// The question's card wants the screen now (asking, wearing its check, "Plug me in").
    #[inline(never)]
    pub fn question_on_screen(&self, now: Ms) -> bool {
        self.question.on_screen(now)
    }

    /// The question is due to open: `calm`, and nothing pressed or touched since `quiet_since`
    /// for `shrimp_core::update::ask::QUIET_MS`.
    #[inline(never)]
    pub fn question_may_open(&self, now: Ms, calm: bool, quiet_since: Ms) -> bool {
        self.question.may_open(now, calm, quiet_since)
    }

    /// Not shown yet: its first showing may wake a dark screen.
    #[inline(never)]
    pub fn question_fresh(&self) -> bool {
        self.question.fresh()
    }

    /// The panel went dark under it: seen again once it is lit (a waking press never answers).
    #[inline(never)]
    pub fn question_unseen(&mut self) {
        self.question.unseen();
    }

    /// Anything of an update about (a transfer, a question, its screen): the battery is read
    /// once a second meanwhile.
    #[inline(never)]
    pub fn active(&self) -> bool {
        self.rx.is_some() || self.question.stage().is_some() || self.view_key.is_some()
    }

    /// It opens (the caller checked it is its turn). True on its first showing: the screen
    /// wakes, as for an ask.
    #[inline(never)]
    pub fn question_open(&mut self) -> bool {
        let first = self.question.open();
        log::info!(
            "NUM|ota|question|shows|id={:?}|first={first}",
            self.question.id()
        );
        first
    }

    /// Something else takes the screen: it closes unanswered and comes back later.
    #[inline(never)]
    pub fn question_close(&mut self, now: Ms, why: &str) {
        if self.question.shown() {
            log::info!("NUM|ota|question|steps_back|why={why}");
            self.question.close(now);
        }
    }

    /// The question is up to be answered.
    #[inline(never)]
    pub fn question_shown(&self) -> bool {
        self.question.shown()
    }

    /// The question's card is on a lit panel from `at`: its guard counts from there.
    #[inline(never)]
    pub fn question_seen(&mut self, at: Ms) {
        if matches!(self.question.stage(), Some(Stage::Shown { seen: None })) {
            log::info!("NUM|ota|question|seen_at={at}");
        }
        self.question.seen(at);
    }

    /// The person answers (a hold, or a tap with `tap`) with a press or touch begun at
    /// `began`. Returns the messages to send (Later: `refused` `approval`); nothing if the
    /// guard refuses it.
    #[inline(never)]
    pub fn question_answer(
        &mut self,
        choice: Choice,
        began: Ms,
        tap: bool,
        now: Ms,
        day: Option<i64>,
    ) -> Option<Vec<String>> {
        let a = self.question.answer(choice, began, tap, now, day);
        log::info!(
            "NUM|ota|question|answer={}|tap={tap}|began={began}|taken={}",
            choice.name(),
            a.is_some()
        );
        Some(match a? {
            Answered::Later(out) => out.to_json().into_iter().collect(),
            Answered::Update => Vec::new(),
        })
    }

    /// Every loop: the question's check ends (Later's card goes; Update's waits to start), and
    /// one its hub did not offer again after the link came back goes.
    #[inline(never)]
    pub fn question_tick(&mut self, now: Ms) {
        let held = self.question.id();
        if self.question.tick(now) && self.question.stage().is_none() && held.is_some() {
            log::info!("NUM|ota|question|ends|id={held:?}");
        }
    }

    /// Update was chosen and its hub is there: the start waits for the power rule and idle.
    #[inline(never)]
    pub fn question_due(&self) -> bool {
        self.question.due().is_some()
    }

    /// Update was chosen below the power rule: "Plug me in" (once after the Yes). Returns what
    /// to send until it went out ([`Ota::question_power_told`]): a `pull` of no chunks (the hub
    /// hears the Yes waits for the cable; a hub that has no such update answers
    /// `update-cancel`).
    #[inline(never)]
    pub fn question_waits_for_power(&mut self, now: Ms) -> Option<String> {
        self.question.waits_for_power(now).to_json()
    }

    /// The `pull` of no chunks went out: said once.
    #[inline(never)]
    pub fn question_power_told(&mut self) {
        log::info!(
            "NUM|ota|question|waits_for_power|id={:?}",
            self.question.id()
        );
        self.question.power_told();
    }

    /// A press or a tap on "Plug me in": the card goes (the Yes stays; it shows again at the
    /// next wake). True if it was showing (the press does nothing else).
    #[inline(never)]
    pub fn question_dismiss_plug(&mut self, now: Ms) -> bool {
        let d = self.question.dismiss_plug(now);
        if d {
            log::info!("NUM|ota|question|plug_dismissed");
        }
        d
    }

    /// The screen woke: "Plug me in" again while the update waits for the cable.
    #[inline(never)]
    pub fn question_woke(&mut self, now: Ms) {
        self.question.woke(now);
    }

    /// Starts the update the person said Yes to (`origin` `approved`: the owner's Yes on the
    /// panel), with every check again: the power rule, idle, the memory (`room`, reserved by the
    /// caller). Returns the messages to send: the first `pull`, or why not.
    #[inline(never)]
    pub fn question_start(
        &mut self,
        pin: Option<&Pin>,
        usb: bool,
        battery: Option<u8>,
        idle: bool,
        room: impl FnOnce() -> bool,
    ) -> Vec<String> {
        let Some(offer) = self.question.due() else {
            return Vec::new();
        };
        self.question.started();
        // The person said Update: a refusal now, or the transfer's end, says "Stopped".
        self.watched = Some(offer.id);
        log::info!("NUM|ota|question|starts|id={}", offer.id);
        let now = now_us() / 1000;
        self.offer(offer, pin, usb, battery, idle, room, now, None)
    }

    /// `welcome` came over `NK` from the pinned hub (`encrypted`, `pinned`): the proof's last
    /// part. A full `welcome`: the hub has no lifeline-only answer yet (epic #174's task 5 adds
    /// it, and with it a `welcome` that does not count).
    #[inline(never)]
    pub fn welcomed(&mut self, encrypted: bool, pinned: bool) {
        self.proof.welcomed(encrypted, pinned, true);
        // A question hidden by the dropped link: its own hub offers it again now, or has
        // forgotten it (`ask::AGAIN_MS`). Only the pinned hub over `NK` is its own.
        self.question.welcomed(now_us() / 1000, encrypted, pinned);
    }

    /// Every loop: a transfer the hub left (`idle`), the proof. `frames`: frames drawn since
    /// boot; `safe`: safe mode. Returns the messages to send.
    #[inline(never)]
    pub fn tick(&mut self, frames: u32, safe: bool, pin: Option<&Pin>) -> Vec<String> {
        let now: Ms = now_us() / 1000;
        let mut msgs = Vec::new();
        if let Some(r) = self.rx.as_mut() {
            let out = r.tick(now);
            if let Out::Failed { reason, .. } = out {
                log::warn!("NUM|ota|failed|reason={}", reason.name());
                self.ended(&out, now);
                msgs.extend(out.to_json());
                self.drop_over();
                self.publish(pin);
            }
        }
        if let Some(v) = self.proof.check(frames, now, safe) {
            self.decide(v, pin);
        }
        self.keep_proof(pin, now);
        msgs
    }

    /// Keeps the proof of the image that runs (`dev::proved`: its manifest as the running one,
    /// the floor) when a keep is owed and due (`dev::Keeping`, #283). The manifest's signature
    /// is checked on a stack of its own; no memory for it, or a write that fails, is tried again
    /// later, and the report to the hub (which forgets the try) waits until it held.
    #[inline(never)]
    fn keep_proof(&mut self, pin: Option<&Pin>, now: Ms) {
        if !self.keeping.due(now) {
            return;
        }
        // Without storage nothing is kept, and there is nothing to report either.
        let Some(n) = self.nvs.as_ref() else {
            self.keeping.tried(true, now);
            return;
        };
        let keys = trusted(Some(n), pin);
        let (kept, sha) = (&self.kept, &self.running.sha256);
        let r = crate::stack::deep("proof", || dev::proved(&mut Nvs(n), kept, sha, &keys));
        match &r {
            Some(Ok(floor)) => log::info!("NUM|ota|proof_kept|floor={floor}"),
            Some(Err(e)) => log::warn!(
                "NUM|ota|proof_not_kept|why=write|err={e}|retry_ms={}",
                dev::KEEP_RETRY_MS
            ),
            None => log::warn!(
                "NUM|ota|proof_not_kept|why=memory|retry_ms={}",
                dev::KEEP_RETRY_MS
            ),
        }
        self.keeping.tried(matches!(r, Some(Ok(_))), now);
        self.kept = Kept::load(&Nvs(n));
        self.running = self.kept.running_image(self.running.sha256);
        self.release = self.kept.release(&self.running.sha256);
    }

    /// The report the hub is owed, once the image that runs is not pending and the encrypted
    /// link to the pinned hub is up (`live`). The main loop sends it, then [`Ota::reported`].
    #[inline(never)]
    pub fn report_due(&self, live: bool) -> Option<String> {
        if !live || self.proof.pending() || self.keeping.holds_report() {
            return None;
        }
        self.report.as_ref().map(Report::to_json)
    }

    /// The report went out: the try is forgotten (a send that failed keeps it for the next
    /// `welcome`).
    #[inline(never)]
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

    #[inline(never)]
    fn decide(&mut self, v: Verdict, pin: Option<&Pin>) {
        let since_boot_ms = now_us() / 1000;
        match v {
            Verdict::Valid => {
                // "Back on" when the image that proved itself is older than the one it replaced
                // (the way back from "Your hub is older"), "Updated to" when newer: the orders
                // of the two kept manifests. With no kept manifest of the one it replaced (a
                // cable image) the way is not known: "Now on".
                let order =
                    |b: Option<&[u8]>| b.and_then(|b| Manifest::parse(b).ok()).map(|m| m.order);
                let back = after::way(
                    order(self.kept.tried.as_deref()),
                    order(self.kept.running.as_deref()),
                );
                let r = unsafe { sys::esp_ota_mark_app_valid_cancel_rollback() };
                if r != sys::ESP_OK {
                    // Not marked: the bootloader would abort it at the next boot anyway. It
                    // counts as failed; its manifest is never kept, the rollback follows.
                    log::warn!("NUM|ota|mark_valid_failed|err={r}");
                    self.proof.failed(Reason::Write);
                    return self.decide(Verdict::Invalid(Reason::Write), pin);
                }
                // Its manifest and floor kept now, or tried again from `tick` until they are;
                // the report waits for that (`dev::Keeping`, #283).
                self.keeping.owe();
                self.keep_proof(pin, since_boot_ms);
                let floor = self.kept.floor;
                self.state = Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_VALID);
                // Only an image tried by an update says so (not one the proof ran for after a
                // cable flash: `report` names it).
                if matches!(self.report, Some(Report::Proven { .. })) {
                    let v = after::name(self.release.as_deref(), &self.running.sha256);
                    log::info!("NUM|ota|after|strip|back={back:?}|version={v}");
                    self.after.proven(back, &v);
                }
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

    /// A transfer or a start ended with `out`: an update the person saw says "Stopped" (what
    /// the hub sorts out by itself says nothing: `after::line`).
    #[inline(never)]
    fn ended(&mut self, out: &Out, now: Ms) {
        let (id, ended, reason) = match *out {
            Out::Refused { id, reason } => (id, Ended::Refused, reason),
            Out::Failed { id, reason } => (id, Ended::Failed, reason),
            _ => return,
        };
        if self.watched != Some(id) {
            return;
        }
        self.watched = None;
        let still = after::name(self.release.as_deref(), &self.running.sha256);
        if self.after.stopped(id, ended, reason, &self.to, &still, now) {
            log::info!("NUM|ota|after|stopped|id={id}|reason={}", reason.name());
        }
    }

    // ---- after an update (round 10, moments 3 and 4; `shrimp_core::update::after`) ----

    /// The splash's version on this boot ("Connected · 0.3.0"), when it follows an update.
    #[inline(never)]
    pub fn splash_version(&self) -> Option<&str> {
        self.splash_version.as_deref()
    }

    /// "Went back" or "Stopped" wants the screen: on it, or due and `calm` (a lit panel, the
    /// hub's scene with nothing of the device's own over it, the shelf closed, no button down,
    /// no finger on the glass).
    #[inline(never)]
    pub fn after_wants(&self, now: Ms, calm: bool) -> bool {
        self.after.shown() || self.after.may_open(now, calm)
    }

    /// On screen.
    #[inline(never)]
    pub fn after_shown(&self) -> bool {
        self.after.shown()
    }

    /// It is its turn (`after_wants` said so and the layer is first): it opens.
    #[inline(never)]
    pub fn after_open(&mut self) {
        if !self.after.shown() {
            log::info!("NUM|ota|after|shows");
            self.after.open();
        }
    }

    /// Something higher up takes the screen: it goes, unanswered, and shows again after.
    #[inline(never)]
    pub fn after_close(&mut self) {
        if self.after.shown() {
            log::info!("NUM|ota|after|steps_back");
            self.after.close();
        }
    }

    /// Its card is on a lit panel from `at`: its guard counts from there.
    #[inline(never)]
    pub fn after_seen(&mut self, at: Ms) {
        self.after.seen(at);
    }

    /// The panel went dark: seen again once lit (a waking press never dismisses it).
    #[inline(never)]
    pub fn after_unseen(&mut self) {
        self.after.unseen();
    }

    /// A press or a tap begun at `began` on the card: true if it went (never shown again).
    #[inline(never)]
    pub fn after_press(&mut self, began: Ms) -> bool {
        let went_back = self.after.holds_went_back();
        let gone = self.after.press(began);
        log::info!("NUM|ota|after|press|began={began}|gone={gone}");
        if gone && went_back {
            if let Some(n) = self.nvs.as_ref() {
                if let Err(e) = after::said(&mut Nvs(n)) {
                    log::warn!("ota: forgetting the went back card failed: {e}");
                }
            }
        }
        gone
    }

    /// The strip's words ("Updated to 0.3.0", "Back on 0.2.0", "Now on 0.3.0") while it is to
    /// be shown.
    #[inline(never)]
    pub fn strip(&self, now: Ms) -> Option<(Option<bool>, &str)> {
        self.after.strip(now)
    }

    /// The strip is on a lit panel from `at`: its six seconds run from there.
    #[inline(never)]
    pub fn strip_seen(&mut self, at: Ms) {
        self.after.strip_seen(at);
    }

    /// Every round: true when the strip's time just ended (the caller redraws).
    #[inline(never)]
    pub fn after_tick(&mut self, now: Ms) -> bool {
        self.after.tick(now)
    }

    /// Drops a transfer that is over; with none under way, its frame buffers go back to the
    /// heap (`net::frames`, reserved at the offer).
    #[inline(never)]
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

/// What the update's screen says, compared to know when to build it again ([`Ota::refresh`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ViewKey {
    Question {
        fill: Option<(Choice, u8)>,
        chosen: Option<Choice>,
        plugged: bool,
    },
    Plug {
        percent: Option<u8>,
    },
    Progress {
        percent: u8,
        under: UnderKey,
    },
    Checking {
        under: UnderKey,
    },
    Restarting,
    /// "Went back" or "Stopped" (what it says does not change while it shows).
    Told,
}

/// The progress card's second line, as a key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UnderKey {
    Plugged,
    Battery,
    Paused,
    Waiting,
}

/// What the update's screen depends on besides the update ([`Ota::refresh`]).
pub struct Around<'a> {
    /// On USB power, and the battery's percent (when known).
    pub usb: bool,
    pub battery: Option<u8>,
    /// The encrypted link to the pinned hub is up.
    pub live: bool,
    /// The pinned hub's name as kept ("Waiting for <hub>").
    pub hub: &'a str,
    /// A hold on the question under way: the pill it picks and how far it has filled (0…1).
    pub fill: Option<(Choice, f32)>,
}
