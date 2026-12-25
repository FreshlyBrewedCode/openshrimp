//! Spoken replies on the S3's speaker (an experiment; the C6 build has none of this): the
//! ES8311 DAC and the NS4150B amplifier behind it. The frames, the bounded buffer and when it
//! plays are `shrimp_core::speaker`.
//!
//! - **One bus, one task:** the ES8311 shares MCLK, BCLK and LRCK with the microphones' ES7210,
//!   so the audio task (`super::task`) does either, never both: it closes the microphones before
//!   [`play`], and a capture asked for meanwhile ends the speech and closes the speaker first.
//! - **Memory:** the buffer (160 KB, kept once made) is over `SPIRAM_MALLOC_ALWAYSINTERNAL` and
//!   larger than all free internal RAM, so it is in PSRAM. Internal RAM holds the DMA ring
//!   ([`DMA_BLOCKS`] × 640 bytes) and only while it plays; the stack is the audio task's.
//! - **Who does what:** the main loop puts frames in ([`frame`]), cancels ([`cancel`]) and starts
//!   the player when something waits ([`super::Capture::speak`]); the task pulls 20 ms at a time,
//!   paced by the DMA ring, silence included.
//! - **The amplifier** (GPIO 46, high is on, 10 K to ground on the board) is on only while the
//!   DAC plays, and off before the DAC goes.
//!
//! The log: `NUM|speaker|open|…`, `NUM|speaker|end|…`; never what is said.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, TryRecvError};
use std::sync::Mutex;
use std::time::Duration;

use esp_idf_svc::sys;
use shrimp_core::protocol::Event as HubEvent;
use shrimp_core::speaker::{self as sp, Pull, Speech, Took, CHUNK_BYTES};

use super::{rd_at, wr_at, Cmd};
use crate::{board, now_us};

const ES8311: u8 = 0x18;
/// The DAC's volume register: 0.5 dB steps, 0xBF is 0 dB (0xFF is +32 dB). Speech that is
/// already near full scale clips above this; a louder voice is the hub's to make.
const VOLUME: u8 = 0xBF;
/// The DMA ring: 80 ms.
const DMA_BLOCKS: usize = 4;
/// Writes in a row that fail before the speaker gives up.
const MAX_MISSES: u32 = 25;

/// The codec answered at boot.
static READY: AtomicBool = AtomicBool::new(false);
/// Made at the first utterance, then kept.
static SPEECH: Mutex<Option<Speech>> = Mutex::new(None);

fn now_ms() -> i64 {
    now_us() / 1000
}

/// At boot: the amplifier off, and whether the codec answers. Without it `hello` does not
/// offer the speaker.
#[inline(never)]
pub fn probe() {
    let amp = unsafe {
        sys::gpio_set_level(board::SPEAKER_AMP, 0);
        sys::esp!(sys::gpio_set_direction(
            board::SPEAKER_AMP,
            sys::gpio_mode_t_GPIO_MODE_OUTPUT
        ))
    };
    let id = rd_at(ES8311, 0xFD).and_then(|a| rd_at(ES8311, 0xFE).map(|b| (a, b)));
    let ready = amp.is_ok() && id.is_ok();
    READY.store(ready, Ordering::Release);
    log::info!("NUM|speaker|probe|ready={ready}|id={id:02x?}");
}

/// Whether `hello` may offer the speaker.
pub fn ready() -> bool {
    READY.load(Ordering::Acquire)
}

/// A binary frame from the hub (opened). True if it is of the speaker's kind: then it is dealt
/// with (dropped before the link is `live`) and its buffer given back, as it may be one of an
/// update's.
#[inline(never)]
pub fn frame(frame: &mut Vec<u8>, live: bool) -> bool {
    if frame.first() != Some(&sp::SPEAKER_FRAME) {
        return false;
    }
    if live && ready() {
        take(frame);
    }
    crate::net::frames::give_back(std::mem::take(frame));
    true
}

/// The person said this to the hub: a listen and a dismissal silence the shrimp.
#[inline(never)]
pub fn said(e: &HubEvent) {
    if matches!(
        e,
        HubEvent::ListenStart { .. }
            | HubEvent::Talk {
                answer: "dismiss",
                ..
            }
    ) {
        cancel("user");
    }
}

fn take(frame: &[u8]) {
    let Some(f) = sp::parse(frame) else {
        return;
    };
    let mut speech = SPEECH.lock().unwrap();
    if speech.is_none() {
        *speech = Speech::new();
    }
    let Some(s) = speech.as_mut() else {
        if matches!(f, sp::Frame::Chunk(0, _)) {
            log::warn!("NUM|speaker|no_memory");
        }
        return;
    };
    match s.frame(f, now_ms()) {
        // The other chunks are counted, not logged.
        took @ (Took::Began | Took::Ended | Took::Stopped) => {
            log::info!("NUM|speaker|hub|{took:?}")
        }
        Took::Full if s.stats().dropped == 1 => log::warn!("NUM|speaker|full"),
        _ => {}
    }
}

fn with<T>(f: impl FnOnce(&mut Speech) -> T) -> Option<T> {
    SPEECH.lock().unwrap().as_mut().map(f)
}

/// Silence now, and nothing more of this utterance.
pub(super) fn cancel(why: &str) {
    if with(|s| s.cancel()) == Some(true) {
        log::info!("NUM|speaker|cancel|why={why}");
    }
}

/// It plays (or pauses between two phrases).
#[inline(never)]
pub fn playing() -> bool {
    with(|s| s.playing()) == Some(true)
}

/// An utterance is under way.
fn active() -> bool {
    with(|s| s.active()) == Some(true)
}

/// Something waits for a player. `alive`: the audio task runs, so a player can have it.
pub(super) fn claim(alive: bool) -> bool {
    with(|s| {
        if !alive {
            s.release();
        }
        s.claim(now_ms())
    }) == Some(true)
}

/// Nobody plays (the player ended early, or could not start).
pub(super) fn release() {
    with(|s| s.release());
}

/// Plays what the hub says until it is over, cancelled or a command ends it. Returns the command
/// for the task (a capture to start, or to close).
pub(super) fn play(rx: &Receiver<Cmd>) -> Option<Cmd> {
    if !active() {
        release();
        return None;
    }
    let mut d = match Speaker::open() {
        Ok(d) => d,
        Err(e) => {
            log::warn!("NUM|speaker|error|{e}");
            cancel("error");
            release();
            return None;
        }
    };
    let t0 = now_us();
    let mut block = vec![0u8; CHUNK_BYTES];
    let mut misses = 0u32;
    // After the last chunk: silence until the DMA ring has played it.
    let mut tail: Option<usize> = None;
    let mut next = None;
    let why = loop {
        match rx.try_recv() {
            // The next utterance came during the tail.
            Ok(c @ Cmd::Play) if tail.is_some() => {
                next = Some(c);
                break "next";
            }
            Ok(Cmd::Play | Cmd::Go | Cmd::Stop(_)) | Err(TryRecvError::Empty) => {}
            Ok(c) => {
                next = Some(c);
                break "command";
            }
            Err(TryRecvError::Disconnected) => break "gone",
        }
        match tail.as_mut() {
            Some(0) => break "done",
            Some(n) => *n -= 1,
            None => match with(|s| s.pull(now_ms(), &mut block)).unwrap_or(Pull::Stopped) {
                Pull::Chunk => {}
                Pull::Silence => block.fill(0),
                Pull::Drained | Pull::Idle => {
                    block.fill(0);
                    tail = Some(DMA_BLOCKS);
                }
                Pull::Stopped => break "stopped",
            },
        }
        if d.write(&block) {
            misses = 0;
        } else {
            misses += 1;
            if misses >= MAX_MISSES {
                cancel("i2s");
                break "i2s";
            }
        }
    };
    let closed = d.close();
    if tail.is_none() {
        release();
    }
    let stats = with(|s| s.stats()).unwrap_or_default();
    log::info!(
        "NUM|speaker|end|why={why}|ms={}|{stats:?}|codec_ok={closed}|{}",
        (now_us() - t0) / 1000,
        internal()
    );
    super::log_stack("speaker");
    next
}

/// Internal RAM, for the log.
fn internal() -> String {
    let caps = sys::MALLOC_CAP_INTERNAL | sys::MALLOC_CAP_8BIT;
    unsafe {
        format!(
            "internal={}|largest={}",
            sys::heap_caps_get_free_size(caps),
            sys::heap_caps_get_largest_free_block(caps)
        )
    }
}

// ---- the ES8311 (esp_codec_dev's es8311.c sequence: slave, DAC, 16 bit, I2S, MCLK 256 × 16 kHz) ----

fn wr(reg: u8, v: u8) -> Result<(), i32> {
    wr_at(ES8311, reg, v)
}

fn upd(reg: u8, keep: u8, set: u8) -> Result<(), i32> {
    wr(reg, (rd_at(ES8311, reg)? & keep) | set)
}

fn all(regs: &[(u8, u8)]) -> Result<(), i32> {
    regs.iter().try_for_each(|&(r, v)| wr(r, v))
}

/// Muted until the amplifier is up.
fn es8311_init() -> Result<(), i32> {
    all(&[
        (0x0D, 0xFA),
        // Noise immunity of its I2C; written twice, as the first write may be lost.
        (0x44, 0x08),
        (0x44, 0x08),
        (0x01, 0x30),
        (0x02, 0x00),
        (0x03, 0x10),
        (0x16, 0x24),
        (0x04, 0x10),
        (0x05, 0x00),
        (0x0B, 0x00),
        (0x0C, 0x00),
        (0x10, 0x1F),
        (0x11, 0x7F),
        (0x00, 0x80), // slave
        (0x01, 0x3F), // the clock from the MCLK pin
    ])?;
    upd(0x06, !0x20, 0)?;
    all(&[(0x13, 0x10), (0x1B, 0x0A), (0x1C, 0x6A), (0x44, 0x08)])?;
    upd(0x31, 0x9F, 0x60)?;
    // 16 bit, I2S (Philips), the left slot.
    wr(0x09, 0x0C)?;
    upd(0x0A, !0x03, 0x0C)?;
    // The dividers for MCLK 4.096 MHz at 16 kHz.
    upd(0x02, 0x07, 0x00)?;
    wr(0x05, 0x00)?;
    upd(0x03, 0x80, 0x10)?;
    upd(0x04, 0x80, 0x20)?;
    upd(0x07, 0xC0, 0x00)?;
    wr(0x08, 0xFF)?;
    upd(0x06, 0xE0, 0x03)?;
    // Start.
    all(&[
        (0x17, 0xBF),
        (0x0E, 0x02),
        (0x12, 0x00),
        (0x14, 0x1A),
        (0x0D, 0x01),
        (0x15, 0x40),
        (0x37, 0x08),
        (0x45, 0x00),
        (0x32, VOLUME),
    ])
}

fn mute(on: bool) -> Result<(), i32> {
    upd(0x31, 0x9F, if on { 0x60 } else { 0 })
}

fn es8311_stop() -> Result<(), i32> {
    all(&[
        (0x32, 0x00),
        (0x17, 0x00),
        (0x0E, 0xFF),
        (0x12, 0x02),
        (0x14, 0x00),
        (0x0D, 0xFA),
        (0x15, 0x00),
        (0x02, 0x10),
        (0x00, 0x00),
        (0x00, 0x1F),
        (0x01, 0x30),
        (0x01, 0x00),
        (0x45, 0x00),
        (0x0D, 0xFC),
        (0x02, 0x00),
    ])
}

fn amplifier(on: bool) {
    unsafe { sys::gpio_set_level(board::SPEAKER_AMP, on as u32) };
}

/// The I2S channel, the DAC and the amplifier, running.
struct Speaker {
    tx: sys::i2s_chan_handle_t,
}

impl Speaker {
    fn open() -> Result<Speaker, String> {
        let t0 = now_us();
        let before = internal();
        let mut tx: sys::i2s_chan_handle_t = core::ptr::null_mut();
        let mut cc: sys::i2s_chan_config_t = unsafe { core::mem::zeroed() };
        cc.id = sys::i2s_port_t_I2S_NUM_0;
        cc.role = sys::i2s_role_t_I2S_ROLE_MASTER;
        cc.dma_desc_num = DMA_BLOCKS as u32;
        cc.dma_frame_num = (CHUNK_BYTES / 2) as u32;
        // A late write is silence, never the last block again.
        cc.__bindgen_anon_1.auto_clear = true;
        unsafe { sys::esp!(sys::i2s_new_channel(&cc, &mut tx, core::ptr::null_mut())) }
            .map_err(|e| format!("i2s channel {e}"))?;
        let d = Speaker { tx };
        match d.start() {
            Ok(()) => {
                log::info!(
                    "NUM|speaker|open|us={}|before:{before}|now:{}",
                    now_us() - t0,
                    internal()
                );
                Ok(d)
            }
            Err(e) => {
                d.close();
                Err(e)
            }
        }
    }

    fn start(&self) -> Result<(), String> {
        // Mono in memory: the S3 sends each sample in both slots.
        let sc = super::i2s_config(
            sys::i2s_slot_mode_t_I2S_SLOT_MODE_MONO,
            board::SPEAKER_DOUT,
            -1,
        );
        unsafe {
            sys::esp!(sys::i2s_channel_init_std_mode(self.tx, &sc))
                .map_err(|e| format!("i2s std mode {e}"))?;
            // MCLK runs from here: the codec needs it to take its set-up.
            sys::esp!(sys::i2s_channel_enable(self.tx)).map_err(|e| format!("i2s enable {e}"))?;
        }
        es8311_init().map_err(|e| format!("es8311 set-up failed (i2c {e})"))?;
        amplifier(true);
        mute(false).map_err(|e| format!("es8311 unmute failed (i2c {e})"))
    }

    /// One block, once the ring has room (at most 200 ms). A failure takes a block's time, so a
    /// broken channel never spins the task.
    fn write(&mut self, block: &[u8]) -> bool {
        let mut done = 0usize;
        let e = unsafe {
            sys::i2s_channel_write(self.tx, block.as_ptr().cast(), block.len(), &mut done, 200)
        };
        let ok = e == sys::ESP_OK && done == block.len();
        if !ok && e != sys::ESP_ERR_TIMEOUT as sys::esp_err_t {
            std::thread::sleep(Duration::from_millis(20));
        }
        ok
    }

    /// Cuts the sound first, then gives everything back.
    fn close(self) -> bool {
        amplifier(false);
        let codec = mute(true).and_then(|()| es8311_stop());
        unsafe {
            sys::i2s_channel_disable(self.tx);
            sys::i2s_del_channel(self.tx);
        }
        codec.is_ok()
    }
}
