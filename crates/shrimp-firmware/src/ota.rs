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
    self, Ctx, Flash, Offer, Out, Proof, Reason, Receiver, Report, Verdict, NVS_TRIED, NVS_WHY,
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

/// One update at a time, the proof of this boot's image, the report for the hub.
pub struct Ota {
    nvs: EspNvs<NvsDefault>,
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
    /// At boot: is this image pending (to prove itself), and is there an update to report?
    pub fn boot(nvs: EspDefaultNvsPartition, running: &str, boot_ms: Ms) -> anyhow::Result<Ota> {
        let nvs = EspNvs::new(nvs, "shrimp", true)?;
        let (slot, state) = running_state();
        let pending = state == Some(sys::esp_ota_img_states_t_ESP_OTA_IMG_PENDING_VERIFY);
        let mut tried = [0u8; 40];
        let mut why = [0u8; 16];
        let tried = nvs.get_str(NVS_TRIED, &mut tried).ok().flatten();
        let why = nvs.get_str(NVS_WHY, &mut why).ok().flatten();
        let report = update::report_at_boot(running, tried, why);
        log::info!(
            "NUM|ota|boot|slot={slot}|state={state:?}|pending={pending}|next_slot_bytes={}|report={report:?}",
            Slot::next().slot_size()
        );
        Ok(Ota {
            nvs,
            running: running.into(),
            proof: Proof::new(pending, boot_ms),
            report,
            rx: None,
            restart_at: None,
            t_start: 0,
        })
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

    fn ctx<'a>(&'a self, usb: bool, battery_percent: Option<u8>) -> Ctx<'a> {
        Ctx {
            running: &self.running,
            proven: !self.proof.pending(),
            chip_id: 13, // ESP32-C6 (esp_chip_id_t)
            usb,
            battery_percent,
        }
    }

    /// The hub's offer. Returns the messages to send.
    pub fn offer(&mut self, offer: Offer, usb: bool, battery: Option<u8>) -> Vec<String> {
        log::info!(
            "NUM|ota|offer|id={}|firmware={}|size={}|chunk={}",
            offer.id,
            offer.firmware,
            offer.size,
            offer.chunk
        );
        if let Some(rx) = self.rx.as_mut().filter(|r| !r.over()) {
            return rx.offered_again(&offer).to_json().into_iter().collect();
        }
        let ctx = self.ctx(usb, battery);
        match Receiver::start(offer, &ctx, Slot::next()) {
            Ok((rx, out)) => {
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
        self.rx = self.rx.take().filter(|r| !r.over());
    }

    /// One chunk frame (the link's binary kind). Returns the messages to send; after `done` the
    /// restart is due.
    pub fn chunk(&mut self, frame: &[u8], usb: bool, battery: Option<u8>) -> Vec<String> {
        let ctx = Ctx {
            running: "",
            proven: true,
            chip_id: 13,
            usb,
            battery_percent: battery,
        };
        let Some(rx) = self.rx.as_mut() else {
            return Vec::new();
        };
        let before = rx.percent();
        let out = rx.chunk(frame, &ctx);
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
                // The report after the restart: the version tried, no reason yet.
                let tried = rx.offer.firmware.clone();
                let _ = self.nvs.remove(NVS_WHY);
                if let Err(e) = self.nvs.set_str(NVS_TRIED, &tried) {
                    log::warn!("ota: storing the version tried failed: {e}");
                }
                // Long enough for `done` to leave and the "Restarting" card to show.
                self.restart_at = Some(now_us() + 1_500_000);
            }
            msgs.extend(done.to_json());
        }
        if let Out::Failed { .. } = out {
            log::warn!("NUM|ota|failed|{out:?}");
        }
        self.rx = self
            .rx
            .take()
            .filter(|r| !r.over() || self.restart_at.is_some());
        msgs
    }

    /// The first frame is on the panel.
    pub fn drew(&mut self) {
        if self.proof.pending() {
            if let Some(v) = self.proof.drew() {
                self.decide(v);
            }
        }
    }

    /// `welcome` came: maybe the proof is complete; the report goes out now (if it may).
    pub fn welcomed(&mut self, encrypted: bool, pinned: bool) -> Vec<String> {
        if self.proof.pending() {
            if let Some(v) = self.proof.welcomed(encrypted, pinned) {
                self.decide(v);
            }
        }
        // A report waits while the image still has to prove itself; it goes on the encrypted
        // link only (a hub that does not know `update-state` answers `invalid`, harmless).
        if self.proof.pending() || !encrypted {
            return Vec::new();
        }
        let Some(r) = self.report.take() else {
            return Vec::new();
        };
        let _ = self.nvs.remove(NVS_TRIED);
        let _ = self.nvs.remove(NVS_WHY);
        log::info!("NUM|ota|report|{r:?}");
        vec![r.to_json()]
    }

    /// Every loop: the proof's deadline, the restart after `done`. When to run next (µs).
    pub fn tick(&mut self, now_ms: Ms) -> Option<i64> {
        if let Some(v) = self.proof.tick(now_ms) {
            self.decide(v);
        }
        if let Some(at) = self.restart_at {
            if now_us() >= at {
                log::info!("NUM|ota|restart|into the new image");
                unsafe { sys::esp_restart() };
            }
            return Some(at);
        }
        self.proof.next_at().map(|ms| ms * 1000)
    }

    fn decide(&mut self, v: Verdict) {
        match v {
            Verdict::Valid => {
                let r = unsafe { sys::esp_ota_mark_app_valid_cancel_rollback() };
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
                let _ = self.nvs.set_str(NVS_WHY, reason.name());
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
