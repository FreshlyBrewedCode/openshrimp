//! Safe mode on the board (#105): the boot record in RTC memory, the boot's stages, the halt,
//! and the serial commands about them. The decisions are the core's (`shrimp_core::boot`,
//! host-tested); this module keeps the record and does what they say.
//!
//! - **Where the record lives:** 24 bytes (`boot::BYTES`, a CRC-32 at the end) in the C6's LP
//!   SRAM, ESP-IDF's `.rtc_noinit` section (`RTC_NOINIT_ATTR`): nothing initialises it, so it
//!   survives a software restart, a panic, the watchdogs and a deep sleep (the C6 keeps its LP
//!   SRAM powered in deep sleep; ESP-IDF has no option to cut it), and is garbage after a
//!   power-on (the CRC catches it, the counter starts at zero). No NVS: no flash wear, and no
//!   existing key is ever rewritten.
//! - **Stages:** [`enter`] writes the stage before it starts (and feeds the watchdog, which
//!   watches the main task from the first line of `main`). A test failure set with
//!   `safe-mode fail <stage>` panics there.
//! - **Healthy:** [`mark_healthy`], once, from the main loop (`shrimp_core::boot::healthy`).
//! - **Halt:** [`halt`]: the console stays (the owner reads why and can `reboot`), the main task
//!   feeds the watchdog and logs every 30 s; with a USB host it waits awake for the backoff, on
//!   its own it stays awake a minute and then sleeps deeply for the rest; then one normal try.
//! - **Commands** ([`command`], called by the console thread before its own table, so they work
//!   in a halt and when the main loop is stuck): `safe-mode`, `safe-mode next`,
//!   `safe-mode clear`, `safe-mode fail <stage> [boots]`, `safe-mode fail off`, `reboot`.

use std::sync::Mutex;
use std::time::Duration;

use esp_idf_svc::sys;
use shrimp_core::boot::{self as core_boot, Boot, Command, Record, Reset, Stage, BYTES};

use crate::now_us;

/// The record's bytes, word-aligned, in RTC memory that a reset leaves alone.
#[repr(C, align(4))]
struct Rtc([u8; BYTES]);

#[link_section = ".rtc_noinit.shrimp_boot"]
static mut RTC: Rtc = Rtc([0; BYTES]);

/// The record of this boot (the RTC copy is written after every change).
static RECORD: Mutex<Option<Record>> = Mutex::new(None);
/// Why the chip reset (for `status`).
static RESET: Mutex<Option<Reset>> = Mutex::new(None);
/// Subsystems that failed soft this boot (`status`'s `soft=`).
static SOFT: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());

/// In a halt without a USB host: awake this long (the owner can plug in and read), then sleep.
const HALT_AWAKE_MS: i64 = 60_000;
/// A halt logs why this often.
const HALT_LOG_MS: i64 = 30_000;

fn read() -> [u8; BYTES] {
    // SAFETY: a plain read of 24 bytes; only this module touches them, under `RECORD`'s lock
    // after `start`.
    unsafe { core::ptr::read_volatile(core::ptr::addr_of!(RTC.0)) }
}

fn write(r: &Record) {
    let b = r.encode();
    // SAFETY: as in `read`.
    unsafe { core::ptr::write_volatile(core::ptr::addr_of_mut!(RTC.0), b) };
}

/// The running image: the first four bytes of the SHA-256 ESP-IDF appends to it, read from its
/// slot (a flash or an update changes it). Not the app description's ELF hash: espflash leaves
/// that all zeros, so every image looked the same and a new one never restarted the count
/// (found by spike #155).
fn image() -> u32 {
    crate::ota::appended_sha().map_or(0, |h| u32::from_le_bytes([h[0], h[1], h[2], h[3]]))
}

/// Reads the record the last boot left, decides this boot's mode and writes it back.
pub fn start() -> Boot {
    let reset = Reset::from_idf(unsafe { sys::esp_reset_reason() } as u32);
    let image = image();
    let prev = Record::decode(&read());
    let boot = core_boot::decide(prev, reset, image);
    write(&boot.record);
    *lock(&RECORD) = Some(boot.record);
    *lock(&RESET) = Some(reset);
    log::info!(
        "NUM|boot|reset={}|start={:?}|image={image:08x}|{}",
        reset.name(),
        boot.start,
        boot.record.fields()
    );
    match boot.mode() {
        core_boot::Mode::Normal => {}
        m => log::warn!(
            "boot: {} (the {} stage {}; off: {}). `reboot` or left + right held 3 s tries a normal boot",
            if matches!(m, core_boot::Mode::Halt { .. }) {
                "HALT"
            } else {
                "SAFE MODE"
            },
            m.suspect().map_or("-", Stage::name),
            match boot.record.last {
                Some((_, c)) => c.name(),
                None => "was asked for",
            },
            m.off()
        ),
    }
    boot
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Changes the record and writes it to RTC memory.
fn with<R>(f: impl FnOnce(&mut Record) -> R) -> Option<R> {
    let mut g = lock(&RECORD);
    let r = g.as_mut()?;
    let out = f(r);
    write(r);
    Some(out)
}

/// The boot enters `stage` (written before it starts, so a boot that dies there blames it).
pub fn enter(stage: Stage) {
    unsafe { sys::esp_task_wdt_reset() };
    let fail = with(|r| r.enter(stage)).unwrap_or(false);
    log::info!("NUM|boot|stage|{}|t_ms={}", stage.name(), now_us() / 1000);
    if fail {
        log::warn!(
            "boot: the {} stage fails now (a test failure: `safe-mode fail`)",
            stage.name()
        );
        panic!("safe-mode test: the {} stage fails", stage.name());
    }
}

/// The boot is healthy (`shrimp_core::boot::healthy`): in normal mode the counter goes.
pub fn mark_healthy(frames: u32) {
    with(|r| r.healthy());
    log::info!(
        "NUM|boot|healthy|uptime_ms={}|frames={frames}|{}",
        now_us() / 1000,
        fields()
    );
}

/// A subsystem failed soft (skipped, the boot goes on): for `status`.
pub fn soft(what: &'static str) {
    let mut s = lock(&SOFT);
    if !s.contains(&what) {
        s.push(what);
    }
}

/// Anything but a normal boot: what is optional stays off.
#[cfg(esp32s3)]
pub fn safe() -> bool {
    lock(&RECORD).is_none_or(|r| r.mode != core_boot::Mode::Normal)
}

/// `reset=panic|mode=safe|…|soft=touch` for `status`.
pub fn fields() -> String {
    let reset = lock(&RESET).map_or("?", |r| r.name());
    let soft = lock(&SOFT);
    let soft = if soft.is_empty() {
        "-".to_string()
    } else {
        soft.join(",")
    };
    let rec = lock(&RECORD).map_or("record=none".to_string(), |r| r.fields());
    format!("reset={reset}|{rec}|soft={soft}")
}

/// `stage` failed with an error nothing can be shown without (the PMIC, the panel): a halt.
pub fn failed(stage: Stage, e: &dyn core::fmt::Display) -> ! {
    log::error!("boot: the {} stage failed: {e}", stage.name());
    with(|r| r.failed(stage));
    halt()
}

/// The console handles a line: true if it was one of the boot's commands.
pub fn command(line: &str) -> bool {
    let Some(c) = core_boot::parse_command(line) else {
        return false;
    };
    let said = with(|r| r.command(c)).unwrap_or("no record");
    log::info!("NUM|boot|cmd|{line}|{said}|{}", fields());
    if c == Command::Reboot {
        restart();
    }
    true
}

/// Safe mode's gesture (left + right): one normal try.
pub fn leave() -> ! {
    let said = with(|r| r.command(Command::Reboot)).unwrap_or("no record");
    log::info!("NUM|boot|leave|buttons|{said}");
    restart()
}

/// A clean restart (the log gets a moment to drain).
pub fn restart() -> ! {
    std::thread::sleep(Duration::from_millis(100));
    unsafe { sys::esp_restart() }
}

/// Nothing can be shown: keep the console, log why, wait the backoff, then one normal try.
/// Never returns.
pub fn halt() -> ! {
    let (suspect, backoff_ms) =
        with(|r| (r.mode.suspect(), r.backoff_ms())).unwrap_or((None, core_boot::BACKOFF_MS[0]));
    let backoff_ms = backoff_ms as i64;
    let t0 = now_us();
    let mut said: Option<i64> = None;
    loop {
        unsafe { sys::esp_task_wdt_reset() };
        let now = now_us();
        let el = (now - t0) / 1000;
        if said.is_none_or(|t| now - t >= HALT_LOG_MS * 1000) {
            said = Some(now);
            log::error!(
                "NUM|halt|suspect={}|retry_in_s={}|usb={}|{}",
                suspect.map_or("-", Stage::name),
                (backoff_ms - el).max(0) / 1000,
                usb(),
                fields()
            );
        }
        if el >= backoff_ms {
            log::warn!("halt: the backoff is over; one normal try");
            restart();
        }
        if !usb() && el >= HALT_AWAKE_MS {
            let rest = (backoff_ms - el).max(1000);
            log::warn!(
                "halt: no USB host; deep sleep for {} s, then one normal try",
                rest / 1000
            );
            std::thread::sleep(Duration::from_millis(100));
            unsafe {
                // The C6 has no power-down option for its LP SRAM (ESP-IDF 5.5 offers none
                // for that domain there): the record stays through the deep sleep.
                sys::esp_sleep_enable_timer_wakeup(rest as u64 * 1000);
                sys::esp_deep_sleep_start();
            }
        }
        std::thread::sleep(Duration::from_millis(1000));
    }
}

/// A USB host is there (it sends start-of-frame packets; a charger alone does not).
fn usb() -> bool {
    unsafe { sys::usb_serial_jtag_is_connected() }
}
