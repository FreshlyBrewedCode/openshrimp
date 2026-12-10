//! Firmware updates over the air on the board (spike #155, ADR 0015, proposed): ESP-IDF's OTA
//! API (`esp_ota_*`, the app_update component) under the core's state machines
//! (`shrimp_core::update`: the offer's checks, the transfer, the "prove itself" rule, the report).
//!
//! - **The slot:** the partition the bootloader does not boot now (`ota_0` / `ota_1`,
//!   partitions.csv). Written with `OTA_WITH_SEQUENTIAL_WRITES` (each sector erased as the write
//!   reaches it, so no long erase at the start), checked by `esp_ota_end` (ESP-IDF verifies the
//!   image's segments, checksum and appended SHA-256) and chosen for the next boot.
//! - **Proving itself:** with `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` a new image boots once as
//!   `ESP_OTA_IMG_PENDING_VERIFY`. It is marked valid when it has drawn and reached its pinned
//!   hub; past [`update::PROOF_MS`] it marks itself invalid and restarts into the slot before. A
//!   crash or a reset before either does the same in the bootloader.
//! - **The report:** before the restart into a new image, `ota_try` (its version) goes into NVS;
//!   after the next boot the device says `proven` or `rolled-back` to the hub, then removes it.
//!
//! Nothing here runs without the hub's offer: a board with the factory table (no second slot)
//! refuses every offer (`slot`).

use esp_idf_svc::nvs::{EspDefaultNvsPartition, EspNvs, NvsDefault};
use esp_idf_svc::sys;
use shrimp_core::time::Ms;
use shrimp_core::update::{
    self, Ctx, Flash, HubRole, Offer, Out, Proof, Reason, Receiver, Report, TrustedKeys, Verdict,
    NVS_DEV, NVS_EPOCH, NVS_FLOOR, NVS_KEYS, NVS_TRIED, NVS_WHY,
};

use crate::now_us;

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
        // The factory table has no OTA slot: null. A slot that is the running one cannot be.
        if self.part.is_null() {
            return 0;
        }
        unsafe { (*self.part).size }
    }

    fn begin(&mut self, _size: u32) -> Result<(), Reason> {
        let t = now_us();
        let r = unsafe {
            sys::esp_ota_begin(
                self.part,
                sys::OTA_WITH_SEQUENTIAL_WRITES as usize,
                &mut self.handle,
            )
        };
        log::info!(
            "NUM|ota|begin|ok={}|err={r}|us={}|heap={}",
            r == sys::ESP_OK,
            now_us() - t,
            unsafe { sys::esp_get_free_heap_size() }
        );
        if r != sys::ESP_OK {
            // ESP_ERR_OTA_ROLLBACK_INVALID_STATE: the running image is still pending.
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
        let r = unsafe { sys::esp_ota_write(self.handle, data.as_ptr().cast(), data.len()) };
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

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The running slot's state, as the bootloader left it.
fn running_state() -> (String, Option<sys::esp_ota_img_states_t>) {
    unsafe {
        let p = sys::esp_ota_get_running_partition();
        if p.is_null() {
            return ("?".into(), None);
        }
        let label = core::ffi::CStr::from_ptr((*p).label.as_ptr())
            .to_string_lossy()
            .into_owned();
        let mut st: sys::esp_ota_img_states_t = 0;
        let ok = sys::esp_ota_get_state_partition(p, &mut st) == sys::ESP_OK;
        (label, ok.then_some(st))
    }
}

/// The project's release keys, compiled in (ADR 0015: an offline key signs a release). None
/// exists yet: the spike's images are signed with the owner's key.
static RELEASE_KEYS: [[u8; 32]; 0] = [];
/// Release key ids a newer firmware no longer trusts (a lost or leaked key).
static REVOKED: [update::KeyId; 0] = [];

/// The NVS partition, for the console's `firmware-key` and `dev-mode` (they run on its thread).
static NVS: std::sync::OnceLock<EspDefaultNvsPartition> = std::sync::OnceLock::new();

fn open_nvs() -> Option<EspNvs<NvsDefault>> {
    EspNvs::new(NVS.get()?.clone(), "shrimp", true).ok()
}

fn owner_keys(nvs: &EspNvs<NvsDefault>) -> Vec<[u8; 32]> {
    let mut buf = [0u8; 2 + 32 * update::OWNER_KEYS_MAX];
    match nvs.get_blob(NVS_KEYS, &mut buf) {
        Ok(Some(b)) => TrustedKeys::decode_owner(b),
        _ => Vec::new(),
    }
}

fn hex32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(s.get(2 * i..2 * i + 2)?, 16).ok()?;
    }
    Some(out)
}

/// The console's trust commands (USB: the cable is the owner's proof). Handled on the console's
/// thread, like safe mode's. True when the line was one of them.
///
/// - `firmware-key` / `firmware-key list`: `FWKEY|release=<ids>|owner=<ids>|dev=on|off|floor=<n>`
/// - `firmware-key add <public key, 64 hex>`: trust an owner key (at most four)
/// - `firmware-key remove <key id, 16 hex>`
/// - `dev-mode on|off`: unsigned images from the home hub's command (the card says so)
pub fn command(line: &str) -> bool {
    let mut w = line.split_whitespace();
    let (Some(cmd), arg, val) = (w.next(), w.next(), w.next()) else {
        return false;
    };
    if cmd != "firmware-key" && cmd != "dev-mode" {
        return false;
    }
    let Some(mut nvs) = open_nvs() else {
        log::warn!("FWKEY|error|no storage");
        return true;
    };
    let mut keys = TrustedKeys {
        release: &RELEASE_KEYS,
        revoked: &REVOKED,
        owner: owner_keys(&nvs),
    };
    let saved = |nvs: &mut EspNvs<NvsDefault>, k: &TrustedKeys| {
        nvs.set_blob(NVS_KEYS, &k.encode_owner()).is_ok()
    };
    match (cmd, arg, val) {
        ("firmware-key", Some("add"), Some(h)) => match hex32(h) {
            Some(k) if keys.add_owner(k) => log::info!(
                "FWKEY|added|id={}|saved={}",
                hex(&update::manifest::key_id(&k)),
                saved(&mut nvs, &keys)
            ),
            Some(_) => log::warn!("FWKEY|full|remove one first"),
            None => log::warn!("FWKEY|error|a public key is 64 hex digits"),
        },
        ("firmware-key", Some("remove"), Some(id)) => {
            let mut k = [0u8; 8];
            let ok = id.len() == 16
                && (0..8).all(|i| match u8::from_str_radix(&id[2 * i..2 * i + 2], 16) {
                    Ok(b) => {
                        k[i] = b;
                        true
                    }
                    Err(_) => false,
                });
            if ok && keys.remove_owner(&k) {
                log::info!("FWKEY|removed|id={id}|saved={}", saved(&mut nvs, &keys));
            } else {
                log::warn!("FWKEY|error|no owner key {id}");
            }
        }
        ("dev-mode", Some(v @ ("on" | "off")), None) => {
            let ok = nvs.set_u8(NVS_DEV, (v == "on") as u8).is_ok();
            log::info!("DEVMODE|{v}|saved={ok}");
        }
        ("firmware-key", None | Some("list"), None) | ("dev-mode", None, None) => {}
        _ => {
            log::warn!("FWKEY|usage|firmware-key [list|add <hex>|remove <id>], dev-mode on|off");
            return true;
        }
    }
    let ids = |l: &[[u8; 32]]| {
        l.iter()
            .map(|k| hex(&update::manifest::key_id(k)))
            .collect::<Vec<_>>()
            .join(",")
    };
    log::info!(
        "FWKEY|release={}|owner={}|dev={}|floor={}",
        ids(&RELEASE_KEYS),
        ids(&owner_keys(&nvs)),
        if nvs.get_u8(NVS_DEV).ok().flatten() == Some(1) {
            "on"
        } else {
            "off"
        },
        nvs.get_u16(NVS_FLOOR).ok().flatten().unwrap_or(0)
    );
    true
}

/// One update at a time, the proof of this boot's image, the report for the hub.
pub struct Ota {
    nvs: Option<EspNvs<NvsDefault>>,
    running: String,
    proof: Proof,
    /// What to tell the hub after `welcome` (once).
    report: Option<Report>,
    rx: Option<Receiver<Slot>>,
    /// Restart into the new image at this time (µs; after `done` went out).
    restart_at: Option<i64>,
    t_start: i64,
}

impl Ota {
    /// At boot: is this image pending (to prove itself), and is there an update to report? With
    /// no storage (safe mode's suspect, a partition that did not open) nothing is kept or
    /// reported, and the proof still runs.
    pub fn boot(nvs: Option<EspDefaultNvsPartition>, running: &str) -> Ota {
        if let Some(n) = nvs.as_ref() {
            let _ = NVS.set(n.clone());
        }
        let nvs = nvs.and_then(|n| EspNvs::new(n, "shrimp", true).ok());
        let (slot, state) = running_state();
        let pending = state == Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_PENDING_VERIFY);
        let mut tried = [0u8; 40];
        let mut why = [0u8; 16];
        let (tried, why) = match nvs.as_ref() {
            Some(n) => (
                n.get_str(NVS_TRIED, &mut tried).ok().flatten(),
                n.get_str(NVS_WHY, &mut why).ok().flatten(),
            ),
            None => (None, None),
        };
        let report = update::report_at_boot(running, tried, why);
        log::info!(
            "NUM|ota|boot|slot={slot}|state={state:?}|pending={pending}|next_slot_bytes={}|report={report:?}",
            Slot::next().slot_size()
        );
        Ota {
            nvs,
            running: running.into(),
            proof: Proof::new(pending),
            report,
            rx: None,
            restart_at: None,
            t_start: 0,
        }
    }

    /// The card to show while an update runs: its percent (100: restarting).
    pub fn showing(&self) -> Option<u8> {
        if self.restart_at.is_some() {
            return Some(100);
        }
        self.rx
            .as_ref()
            .filter(|r| !r.over() && r.written() > 0)
            .map(|r| r.percent().min(99))
    }

    /// The hub's offer. Returns the messages to send.
    pub fn offer(&mut self, offer: Offer, usb: bool, battery: Option<u8>) -> Vec<String> {
        log::info!(
            "NUM|ota|offer|id={}|manifest_bytes={}|chunk={}|origin={:?}",
            offer.id,
            offer.manifest.len(),
            offer.chunk,
            offer.origin
        );
        if let Some(rx) = self.rx.as_mut().filter(|r| !r.over()) {
            return rx.offered_again(&offer).to_json().into_iter().collect();
        }
        let (owner, floor, dev) = match self.nvs.as_ref() {
            Some(n) => (
                owner_keys(n),
                n.get_u16(NVS_FLOOR).ok().flatten().unwrap_or(0),
                n.get_u8(NVS_DEV).ok().flatten() == Some(1),
            ),
            None => (Vec::new(), 0, false),
        };
        let keys = TrustedKeys {
            release: &RELEASE_KEYS,
            revoked: &REVOKED,
            owner,
        };
        let ctx = Ctx {
            running: &self.running,
            proven: !self.proof.pending(),
            chip_id: update::CHIP_C6,
            board: update::BOARD_C6,
            layout: update::LAYOUT,
            usb,
            battery_percent: battery,
            floor,
            dev_mode: dev,
            hub: HubRole::Home,
            keys: &keys,
        };
        match Receiver::start(&offer, &ctx, Slot::next()) {
            Ok((rx, out)) => {
                log::info!(
                    "NUM|ota|accepted|version={}|signer={:?}|epoch={}|size={}",
                    rx.accepted.version,
                    rx.accepted.signer,
                    rx.accepted.epoch,
                    rx.accepted.size
                );
                self.rx = Some(rx);
                self.t_start = now_us();
                out.to_json().into_iter().collect()
            }
            Err(out) => {
                log::info!("NUM|ota|refused|{out:?}");
                out.to_json().into_iter().collect()
            }
        }
    }

    pub fn cancel(&mut self, id: u32) -> Vec<String> {
        let out = self.rx.as_mut().map_or(Out::None, |r| r.cancel(id));
        self.rx = self.rx.take().filter(|r| !r.over());
        out.to_json().into_iter().collect()
    }

    /// The link dropped: a receiver whose writing ended is forgotten; one under way waits for
    /// the hub's offer again (the same boot resumes).
    pub fn link_lost(&mut self) {
        if self.restart_at.is_none() {
            self.rx = self.rx.take().filter(|r| !r.over());
        }
    }

    /// One chunk frame (the link's binary kind). Returns the messages to send; after `done` the
    /// restart is due.
    pub fn chunk(&mut self, frame: &[u8], _usb: bool, _battery: Option<u8>) -> Vec<String> {
        let Some(rx) = self.rx.as_mut() else {
            return Vec::new();
        };
        let before = rx.percent();
        let out = rx.chunk(frame, update::CHIP_C6);
        if rx.percent() / 10 != before / 10 {
            log::info!(
                "NUM|ota|progress|percent={}|bytes={}|ms={}|heap={}|min_heap={}",
                rx.percent(),
                rx.written(),
                (now_us() - self.t_start) / 1000,
                unsafe { sys::esp_get_free_heap_size() },
                unsafe { sys::esp_get_minimum_free_heap_size() }
            );
        }
        let mut msgs: Vec<String> = out.to_json().into_iter().collect();
        if let Out::Verifying { .. } = out {
            let done = rx.verify();
            log::info!(
                "NUM|ota|transfer|bytes={}|ms={}|outcome={done:?}",
                rx.written(),
                (now_us() - self.t_start) / 1000
            );
            if let Out::Done { .. } = done {
                // The report after the restart, and the epoch that raises the floor once proven.
                if let Some(n) = self.nvs.as_mut() {
                    let _ = n.remove(NVS_WHY);
                    if let Err(e) = n.set_str(NVS_TRIED, &rx.accepted.version) {
                        log::warn!("ota: storing the version tried failed: {e}");
                    }
                    let signed = rx.accepted.signer != update::Signer::Unsigned;
                    let _ = n.set_u16(NVS_EPOCH, if signed { rx.accepted.epoch } else { 0 });
                }
                // Long enough for `done` to leave and the "Restarting" card to show.
                self.restart_at = Some(now_us() + 1_500_000);
            }
            msgs.extend(done.to_json());
        }
        if let Out::Failed { .. } = out {
            log::warn!("NUM|ota|failed|{out:?}");
        }
        if self.restart_at.is_none() {
            self.rx = self.rx.take().filter(|r| !r.over());
        }
        msgs
    }

    /// `welcome` came: half the proof; the report goes out now (if it may).
    pub fn welcomed(&mut self, encrypted: bool, pinned: bool) -> Vec<String> {
        self.proof.welcomed(encrypted, pinned);
        self.report_now(encrypted)
    }

    fn report_now(&mut self, encrypted: bool) -> Vec<String> {
        // A report waits while the image still has to prove itself; it goes on the encrypted
        // link only.
        if self.proof.pending() || !encrypted {
            return Vec::new();
        }
        let Some(r) = self.report.take() else {
            return Vec::new();
        };
        if let Some(n) = self.nvs.as_mut() {
            let _ = n.remove(NVS_TRIED);
            let _ = n.remove(NVS_WHY);
        }
        log::info!("NUM|ota|report|{r:?}");
        vec![r.to_json()]
    }

    /// Every loop: the proof (frames drawn, time since boot, safe mode), the restart after
    /// `done`. Returns the messages to send (the report once proven) and when to run next (µs).
    pub fn tick(&mut self, now_ms: Ms, frames: u32, safe: bool) -> Option<i64> {
        if let Some(v) = self.proof.check(frames, now_ms, safe) {
            self.decide(v);
        }
        if let Some(at) = self.restart_at {
            if now_us() >= at {
                log::info!("NUM|ota|restart|into the new image");
                unsafe { sys::esp_restart() };
            }
            return Some(at);
        }
        // The proof is checked every loop (the loop wakes at least once a second).
        None
    }

    /// The report once the proof landed after `welcome` (the main loop sends it on its link).
    pub fn report_due(&mut self, encrypted: bool) -> Vec<String> {
        self.report_now(encrypted)
    }

    fn decide(&mut self, v: Verdict) {
        match v {
            Verdict::Valid => {
                let r = unsafe { sys::esp_ota_mark_app_valid_cancel_rollback() };
                // The floor rises to a signed image's epoch once it proved itself.
                if let Some(n) = self.nvs.as_mut() {
                    // A reason left by an image that rolled back before is stale once this one
                    // proved itself (round 3: the run left `ota_why=timeout` behind).
                    if self.report.is_none() {
                        let _ = n.remove(NVS_WHY);
                    }
                    let e = n.get_u16(NVS_EPOCH).ok().flatten().unwrap_or(0);
                    let f = n.get_u16(NVS_FLOOR).ok().flatten().unwrap_or(0);
                    if e > f {
                        let _ = n.set_u16(NVS_FLOOR, e);
                    }
                    let _ = n.remove(NVS_EPOCH);
                }
                log::info!(
                    "NUM|ota|proven|since_boot_ms={}|ok={}",
                    now_us() / 1000,
                    r == sys::ESP_OK
                );
            }
            Verdict::Invalid(reason) => {
                log::warn!(
                    "NUM|ota|rollback|reason={}|since_boot_ms={}",
                    reason.name(),
                    now_us() / 1000
                );
                if let Some(n) = self.nvs.as_mut() {
                    let _ = n.set_str(NVS_WHY, reason.name());
                }
                // Restarts into the slot before; returns only when there is none.
                let r = unsafe { sys::esp_ota_mark_app_invalid_rollback_and_reboot() };
                log::warn!("ota: no slot to roll back to ({r}); this image stays");
            }
        }
    }
}

// The image's app description (`esp_app_desc_t`, at the start of the image's first data
// segment): what the bootloader, `esp_ota_get_partition_description` and the hub read. ESP-IDF's
// own is weak and names the build's CMake project (`libespidf`) and a stale version; this one
// names ShrimpOS and the version `hello` sends.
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

#[no_mangle]
#[used]
#[link_section = ".rodata_desc"]
#[allow(non_upper_case_globals)]
pub static esp_app_desc: sys::esp_app_desc_t = sys::esp_app_desc_t {
    magic_word: sys::ESP_APP_DESC_MAGIC_WORD,
    secure_version: 0,
    reserv1: [0; 2],
    version: cstr(crate::FIRMWARE),
    project_name: cstr("shrimp-firmware"),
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
