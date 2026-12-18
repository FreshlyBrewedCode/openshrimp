//! The touch panel (#145): the board's Hynitron CST9220 (`shrimp_core::touch::cst92xx` has the
//! part, its report and the sources) on the PMIC's I2C bus, read on its interrupt.
//!
//! - **The bus:** the controller (0x5A) is read through the legacy I2C driver's calls on port
//!   0, as the audio task talks to its codec (`audio.rs`): the driver `pmic.rs` installed takes
//!   the port's lock per transaction, so the PMIC's reads, the codec's writes and these
//!   interleave safely. A report is 2 bytes written and 10 read (about 1.3 ms at 100 kHz).
//! - **The task:** sleeps on the interrupt (a FreeRTOS notification from the pin's ISR), reads
//!   the report, maps it onto the screen and feeds the core's recogniser
//!   (`shrimp_core::touch::Recogniser`). [`Event::Touch`] carries its decision and every
//!   intermediate sample while the contact could still become a tap. Nothing is read per frame.
//!   While a finger is on the glass and no interrupt comes for [`STALE_MS`], it reads once more
//!   (a lift whose report was missed must not leave a contact down).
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
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::OnceLock;
use std::time::Duration;

use esp_idf_svc::hal::delay::{FreeRtos, TickType};
use esp_idf_svc::hal::gpio::{AnyIOPin, InterruptType, PinDriver, Pull};
use esp_idf_svc::hal::task::notification::Notification;
use esp_idf_svc::sys;
use shrimp_core::touch::cst92xx::{self, Map, Report, ADDR, REPORT_LEN};
use shrimp_core::touch::{Recogniser, Sample};

use crate::checklist::{Input, STALE_MS};
use crate::{now_us, Event};

const I2C: sys::i2c_port_t = 0;
/// I2C transaction time-out (ticks).
const BUS_TICKS: u32 = 20;
// A fast Wi-Fi join can beat the two controller resets. Only the link
// worker waits for this result, and only if the task was actually started.
static READY: OnceLock<AtomicBool> = OnceLock::new();
static INTERRUPT_AT: AtomicU32 = AtomicU32::new(0);
static MOVES: AtomicU32 = AtomicU32::new(0);

pub fn ready() -> bool {
    READY.wait().load(Ordering::Acquire)
}

pub fn took_move() {
    MOVES.fetch_sub(1, Ordering::Relaxed);
}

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
use crate::board::TOUCH_STACK as STACK;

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
    int: AnyIOPin<'static>,
    rst: AnyIOPin<'static>,
    tx: Sender<Event>,
) -> anyhow::Result<Sender<Cmd>> {
    let (ctx, crx) = mpsc::channel::<Cmd>();
    std::thread::Builder::new()
        .name("touch".into())
        .stack_size(STACK)
        .spawn(move || {
            let _mark = crate::stack::register("touch");
            if let Err(e) = run(int, rst, tx, crx) {
                READY
                    .get_or_init(|| AtomicBool::new(false))
                    .store(false, Ordering::Release);
                log::warn!("touch: stopped ({e})");
            }
        })?;
    Ok(ctx)
}

fn run(
    int: AnyIOPin<'static>,
    rst: AnyIOPin<'static>,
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
            INTERRUPT_AT.store(now_us() as u32, Ordering::Release);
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
        "touch: on the interrupt (GPIO {}), reset GPIO {}, map bits {} (chip {:?})",
        int.pin(),
        rst.pin(),
        Map::BOARD.bits(),
        chip.map(|c| format!("{c:04x}"))
    );
    int.enable_interrupt()?;

    let _ = READY.set(AtomicBool::new(matches!(
        chip,
        Some(cst92xx::CHIP_CST9220 | cst92xx::CHIP_CST9217)
    )));
    let mut rec = Recogniser::default();
    let mut reports = Reports::default();
    let mut map = Map::BOARD;
    let (mut ack, mut verbose, mut asleep) = (true, false, false);
    let mut buf = [0u8; REPORT_LEN];
    loop {
        let wait = if rec.down() && !reports.recovering {
            STALE_MS as u64
        } else {
            IDLE_MS
        };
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
                    if rec.down() {
                        reports.cancel(now_us(), &tx);
                    }
                    rec = Recogniser::default();
                }
                Cmd::Wake if asleep => {
                    asleep = false;
                    reset(&mut rst);
                    log::info!("touch: awake (reset)");
                }
                Cmd::Map(m) => {
                    reports.unreliable |= rec.down();
                    map = m;
                    log::info!("touch: map bits {}", m.bits());
                }
                Cmd::Ack(on) => ack = on,
                Cmd::Log(on) => verbose = on,
                _ => {}
            }
        }
        // Stamp down at the interrupt, before a slow bus or a busy main loop.
        let now = now_us();
        let age = (now as u32).wrapping_sub(INTERRUPT_AT.load(Ordering::Acquire));
        let t = if woke { now - i64::from(age) } else { now };
        let ms = t / 1000;
        if asleep {
            int.enable_interrupt()?;
            continue;
        }
        if woke || rec.down() {
            if !woke {
                STALE.fetch_add(1, Ordering::Relaxed);
            }
            reports.unreliable |= !woke;
            let report = match read(cst92xx::REG_REPORT, &mut buf) {
                Ok(()) => {
                    if ack
                        && write(&[cst92xx::REG_REPORT[0], cst92xx::REG_REPORT[1], cst92xx::ACK])
                            .is_err()
                    {
                        reports.unreliable = true;
                    }
                    cst92xx::parse(&buf)
                }
                Err(e) => {
                    ERRORS.fetch_add(1, Ordering::Relaxed);
                    if verbose {
                        log::warn!("touch: read failed ({e})");
                    }
                    None
                }
            };
            if let Some(r) = report {
                REPORTS.fetch_add(1, Ordering::Relaxed);
                reports.feed(&mut rec, map, &r, t, verbose, &tx);
            } else {
                // Let go of a held reply once, but never turn a remaining
                // finger into a new press, even on an ordinary Choice.
                reports.unreliable = true;
                if let Some(cancel) = rec.lost_report() {
                    reports.send(Sample::up(), Some(cancel), t, &tx);
                }
                if !reports.recovering {
                    reports.recovering = true;
                    let _ = tx.send(Event::TouchLift(t));
                }
            }
        }
        if let Some(out) = rec.poll(ms) {
            reports.send(Sample::up(), Some(out), t, &tx);
        }
        if !rec.down() {
            // ESP-IDF counts the high-water mark in bytes.
            let left = unsafe { sys::uxTaskGetStackHighWaterMark(core::ptr::null_mut()) };
            STACK_LEFT.store(left, Ordering::Relaxed);
        }
        int.enable_interrupt()?;
    }
}

#[derive(Default)]
struct Reports {
    sequence: u32,
    unreliable: bool,
    recovering: bool,
}

impl Reports {
    fn send(
        &mut self,
        sample: Sample,
        touch: Option<shrimp_core::touch::Touch>,
        at: i64,
        tx: &Sender<Event>,
    ) {
        self.sequence = self.sequence.wrapping_add(1);
        // Keep the extra queue space bounded. Even a gap wholly inside a
        // contact that returns to the same point cancels its edit.
        if touch.is_none() {
            if MOVES.load(Ordering::Relaxed) >= 8 {
                self.unreliable = true;
                return;
            }
            MOVES.fetch_add(1, Ordering::Relaxed);
        }
        let _ = tx.send(Event::Touch(Input {
            sample,
            touch,
            at,
            sequence: self.sequence,
            reliable: !self.unreliable,
        }));
    }

    fn cancel(&mut self, at: i64, tx: &Sender<Event>) {
        self.send(
            Sample::up(),
            Some(shrimp_core::touch::Touch::Cancel),
            at,
            tx,
        );
        let _ = tx.send(Event::TouchLift(at));
    }

    fn feed(
        &mut self,
        rec: &mut Recogniser,
        map: Map,
        r: &Report,
        t: i64,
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
        let decision = rec.feed(s, t / 1000);
        if decision.is_some() || rec.next_at().is_some() {
            if let Some(shrimp_core::touch::Touch::Down { x, y }) = decision {
                DOWNS.fetch_add(1, Ordering::Relaxed);
                log::info!(
                    "NUM|touch|down|x={x:.1}|y={y:.1}|raw={},{}|t_us={t}",
                    r.x,
                    r.y
                );
            }
            self.send(s, decision, t, tx);
        }
        if s.contacts == 0 {
            self.unreliable = false;
            self.recovering = false;
        }
        // The last finger left (after its gesture): a reply it held goes on (design round 8).
        if was_down && !rec.down() {
            let _ = tx.send(Event::TouchLift(t));
        }
    }
}
