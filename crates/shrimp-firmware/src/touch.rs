//! The touch panel (#145): the board's Hynitron CST9220 (`shrimp_core::touch::cst92xx` has the
//! part, its report and the sources) on the PMIC's I2C bus, read on its interrupt.
//!
//! | Line   | GPIO | Use                                                             |
//! | ------ | ---- | --------------------------------------------------------------- |
//! | SDA/SCL | 8/7 | I2C0, shared with the PMIC (0x34), the codecs, the RTC, the IMU |
//! | INT    | 5    | low edge when a report is ready (Waveshare's `TP_INT_GPIO`)     |
//! | RST    | 11   | low resets the controller (`TP_RST_GPIO`)                       |
//!
//! - **The bus:** the controller (0x5A) is read through the legacy I2C driver's calls on port
//!   0, as the audio task talks to its codec (`audio.rs`): the driver `pmic.rs` installed takes
//!   the port's lock per transaction, so the PMIC's reads, the codec's writes and these
//!   interleave safely. A report is 2 bytes written and 10 read (about 1.3 ms at 100 kHz).
//! - **The task:** sleeps on the interrupt (a FreeRTOS notification from the pin's ISR), reads
//!   the report, maps it onto the screen and feeds the core's recogniser
//!   (`shrimp_core::touch::Recogniser`); only what it says (a contact down, a gesture, a cancel)
//!   reaches the main loop, as [`Event::Touch`]. Nothing is read per frame. While a finger is on
//!   the glass and no interrupt comes for [`STALE_MS`], it reads once more (a lift whose report
//!   was missed must not leave a contact down).
//! - **Sleep:** the control centre's Sleep tile puts the controller to sleep ([`Cmd::Sleep`]:
//!   the command mode, then sleep; only a button wakes that screen); [`Cmd::Wake`] resets it.
//!   A screen that dimmed or went dark by itself keeps touch on, for the wake.
//! - **The log:** `touch: CST9220 …` at start (the chip, its resolution, its check code);
//!   `NUM|touch|down|…` for every contact (x, y in units, the raw report), the counters in
//!   `status` ([`counters`]); `tune touch_log=on` logs every report.
//!
//! **To verify on the board** (the night window's list in `docs/agents/firmware.md`): the chip
//! answers and says 0x9217; reports come on the interrupt and stop at rest; a lift always
//! reports (else [`STALE_MS`] ends the contact); the orientation (`tune touch_map=`); whether
//! the acknowledge write after a read is wanted (`tune touch_ack=`).

use std::num::NonZeroU32;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Duration;

use esp_idf_svc::hal::delay::{FreeRtos, TickType};
use esp_idf_svc::hal::gpio::{Gpio11, Gpio5, InterruptType, PinDriver, Pull};
use esp_idf_svc::hal::task::notification::Notification;
use esp_idf_svc::sys;
use shrimp_core::touch::cst92xx::{self, Map, Report, ADDR, REPORT_LEN};
use shrimp_core::touch::{Recogniser, Sample};

use crate::{now_us, Event};

const I2C: sys::i2c_port_t = 0;
/// I2C transaction time-out (ticks).
const BUS_TICKS: u32 = 20;
/// With a finger down and no interrupt for this long, read once more.
pub const STALE_MS: u64 = 80;
/// At rest the task wakes this often anyway (for commands).
const IDLE_MS: u64 = 500;

/// What the main loop asks of the task.
#[derive(Clone, Copy, Debug)]
pub enum Cmd {
    /// The Sleep tile: the controller sleeps; touches are not read.
    Sleep,
    /// Awake again (a reset).
    Wake,
    /// `tune touch_map=<0…7>`: the axes (bits: 1 swap, 2 mirror x, 4 mirror y).
    Map(Map),
    /// `tune touch_ack=on|off`: write the acknowledge after a read.
    Ack(bool),
    /// `tune touch_log=on|off`: log every report.
    Log(bool),
}

static REPORTS: AtomicU32 = AtomicU32::new(0);
static DOWNS: AtomicU32 = AtomicU32::new(0);
static ERRORS: AtomicU32 = AtomicU32::new(0);
static STALE: AtomicU32 = AtomicU32::new(0);
static INTERRUPTS: AtomicU32 = AtomicU32::new(0);
/// The task's stack never used so far (bytes; 0 until measured), for `status` (the device
/// review: 4 KB, never measured on the board).
static STACK_LEFT: AtomicU32 = AtomicU32::new(0);
/// The task's stack (bytes).
const STACK: usize = 4096;

/// `reports=… downs=… errors=… stale=… interrupts=…` for `status`.
pub fn counters() -> String {
    format!(
        "touch_reports={}|touch_downs={}|touch_errors={}|touch_stale={}|touch_ints={}|touch_stack_used={}|touch_stack={STACK}",
        REPORTS.load(Ordering::Relaxed),
        DOWNS.load(Ordering::Relaxed),
        ERRORS.load(Ordering::Relaxed),
        STALE.load(Ordering::Relaxed),
        INTERRUPTS.load(Ordering::Relaxed),
        match STACK_LEFT.load(Ordering::Relaxed) {
            0 => "-".to_string(),
            left => (STACK as u32 - left).to_string(),
        }
    )
}

fn ticks(ms: u64) -> u32 {
    TickType::from(Duration::from_millis(ms)).0
}

fn write(bytes: &[u8]) -> Result<(), i32> {
    let e = unsafe {
        sys::i2c_master_write_to_device(I2C, ADDR, bytes.as_ptr(), bytes.len(), BUS_TICKS)
    };
    if e == 0 {
        Ok(())
    } else {
        Err(e)
    }
}

fn read(reg: [u8; 2], buf: &mut [u8]) -> Result<(), i32> {
    let e = unsafe {
        sys::i2c_master_write_read_device(
            I2C,
            ADDR,
            reg.as_ptr(),
            2,
            buf.as_mut_ptr(),
            buf.len(),
            BUS_TICKS,
        )
    };
    if e == 0 {
        Ok(())
    } else {
        Err(e)
    }
}

/// Reset low 20 ms, then 100 ms for the controller's own start (Waveshare: 10 / 50 ms; SensorLib
/// waits 30 ms more before the command mode).
fn reset(rst: &mut PinDriver<'_, esp_idf_svc::hal::gpio::Output>) {
    let _ = rst.set_low();
    FreeRtos::delay_ms(20);
    let _ = rst.set_high();
    FreeRtos::delay_ms(100);
}

/// The chip, its resolution and check code (the command mode), logged; a reset leaves the
/// command mode again.
fn identify(rst: &mut PinDriver<'_, esp_idf_svc::hal::gpio::Output>) -> Option<u16> {
    let mut chip = None;
    if write(&cst92xx::CMD_MODE).is_ok() {
        FreeRtos::delay_ms(10);
        let (mut check, mut res, mut project) = ([0u8; 4], [0u8; 4], [0u8; 4]);
        let ok = read(cst92xx::REG_CHECKCODE, &mut check).is_ok()
            && read(cst92xx::REG_RESOLUTION, &mut res).is_ok()
            && read(cst92xx::REG_PROJECT, &mut project).is_ok();
        if ok {
            let c = cst92xx::chip(&project);
            log::info!(
                "touch: CST{:04X} at 0x{ADDR:02x}: resolution {}×{}, check code 0x{:08x}, project 0x{:04x}",
                c,
                u16::from_le_bytes([res[0], res[1]]),
                u16::from_le_bytes([res[2], res[3]]),
                u32::from_le_bytes(check),
                u16::from_le_bytes([project[0], project[1]]),
            );
            chip = Some(c);
        }
    }
    if chip.is_none() {
        log::warn!("touch: no answer at 0x{ADDR:02x} in the command mode (it may still report)");
    }
    reset(rst);
    chip
}

/// Starts the task; its gestures reach the main loop as [`Event::Touch`]. Returns the way to
/// give it [`Cmd`]s.
pub fn start(
    int: Gpio5<'static>,
    rst: Gpio11<'static>,
    tx: Sender<Event>,
) -> anyhow::Result<Sender<Cmd>> {
    let (ctx, crx) = mpsc::channel::<Cmd>();
    std::thread::Builder::new()
        .name("touch".into())
        .stack_size(STACK)
        .spawn(move || {
            let _mark = crate::stack::register("touch");
            if let Err(e) = run(int, rst, tx, crx) {
                log::warn!("touch: stopped ({e})");
            }
        })?;
    Ok(ctx)
}

fn run(
    int: Gpio5<'static>,
    rst: Gpio11<'static>,
    tx: Sender<Event>,
    cmds: Receiver<Cmd>,
) -> anyhow::Result<()> {
    let mut rst = PinDriver::output(rst)?;
    let mut int = PinDriver::input(int, Pull::Up)?;
    int.set_interrupt_type(InterruptType::NegEdge)?;
    let notification = Notification::new();
    let notifier = notification.notifier();
    // SAFETY: the ISR only notifies this task, which outlives the subscription (it never ends
    // while the pin driver lives).
    unsafe {
        int.subscribe(move || {
            notifier.notify_and_yield(NonZeroU32::new(1).unwrap());
        })?;
    }
    reset(&mut rst);
    let chip = identify(&mut rst);
    if chip.is_none() {
        // Fails soft (#105): the task stays (a late controller still reports), `status` says so.
        crate::boot::soft("touch");
    }
    log::info!(
        "touch: on the interrupt (GPIO 5), reset GPIO 11, map bits {} (chip {:?})",
        Map::BOARD.bits(),
        chip.map(|c| format!("{c:04x}"))
    );
    int.enable_interrupt()?;

    let mut rec = Recogniser::default();
    let mut map = Map::BOARD;
    let (mut ack, mut verbose, mut asleep) = (true, false, false);
    let mut buf = [0u8; REPORT_LEN];
    loop {
        let wait = if rec.down() { STALE_MS } else { IDLE_MS };
        let woke = notification.wait(ticks(wait)).is_some();
        if woke {
            INTERRUPTS.fetch_add(1, Ordering::Relaxed);
        }
        for c in cmds.try_iter() {
            match c {
                Cmd::Sleep if !asleep => {
                    asleep = true;
                    let r = write(&cst92xx::CMD_MODE).and_then(|_| {
                        FreeRtos::delay_ms(10);
                        write(&cst92xx::CMD_SLEEP)
                    });
                    log::info!("touch: asleep (the Sleep tile; {r:?})");
                    rec = Recogniser::default();
                }
                Cmd::Wake if asleep => {
                    asleep = false;
                    reset(&mut rst);
                    log::info!("touch: awake (reset)");
                }
                Cmd::Map(m) => {
                    map = m;
                    log::info!("touch: map bits {}", m.bits());
                }
                Cmd::Ack(on) => ack = on,
                Cmd::Log(on) => verbose = on,
                _ => {}
            }
        }
        let t = now_us();
        let ms = t / 1000;
        if asleep {
            let _ = int.enable_interrupt();
            continue;
        }
        if woke || rec.down() {
            if !woke {
                STALE.fetch_add(1, Ordering::Relaxed);
            }
            match read(cst92xx::REG_REPORT, &mut buf) {
                Ok(()) => {
                    if ack {
                        let _ =
                            write(&[cst92xx::REG_REPORT[0], cst92xx::REG_REPORT[1], cst92xx::ACK]);
                    }
                    if let Some(r) = cst92xx::parse(&buf) {
                        REPORTS.fetch_add(1, Ordering::Relaxed);
                        feed(&mut rec, map, &r, t, ms, verbose, &tx);
                    } else if verbose {
                        log::info!("touch: not a report {buf:02x?}");
                    }
                }
                Err(e) => {
                    ERRORS.fetch_add(1, Ordering::Relaxed);
                    if verbose {
                        log::warn!("touch: read failed ({e})");
                    }
                    // Nothing to read while a finger seemed down: count it as lifted.
                    if !woke && rec.down() {
                        feed(
                            &mut rec,
                            map,
                            &Report {
                                contacts: 0,
                                x: 0,
                                y: 0,
                            },
                            t,
                            ms,
                            verbose,
                            &tx,
                        );
                    }
                }
            }
        }
        if let Some(out) = rec.poll(ms) {
            let _ = tx.send(Event::Touch(out, t));
        }
        if !rec.down() {
            // ESP-IDF counts the high-water mark in bytes.
            let left = unsafe { sys::uxTaskGetStackHighWaterMark(core::ptr::null_mut()) };
            STACK_LEFT.store(left, Ordering::Relaxed);
        }
        let _ = int.enable_interrupt();
    }
}

fn feed(
    rec: &mut Recogniser,
    map: Map,
    r: &Report,
    t: i64,
    ms: i64,
    verbose: bool,
    tx: &Sender<Event>,
) {
    let s: Sample = map.sample(r);
    if verbose {
        log::info!(
            "touch: report contacts={} raw=({}, {}) at ({:.1}, {:.1})",
            r.contacts,
            r.x,
            r.y,
            s.x,
            s.y
        );
    }
    let was_down = rec.down();
    if let Some(out) = rec.feed(s, ms) {
        if let shrimp_core::touch::Touch::Down { x, y } = out {
            DOWNS.fetch_add(1, Ordering::Relaxed);
            log::info!(
                "NUM|touch|down|x={x:.1}|y={y:.1}|raw={},{}|t_us={t}",
                r.x,
                r.y
            );
        }
        let _ = tx.send(Event::Touch(out, t));
    }
    // The last finger left (after its gesture): a reply it held goes on (design round 8).
    if was_down && !rec.down() {
        let _ = tx.send(Event::TouchLift(t));
    }
}
