//! Voice capture (#123, epic #102): the ES7210 microphone ADC on the PMIC's I2C bus, I2S at
//! 16 kHz, and one audio task that reads 20 ms blocks and sends them as the protocol's binary
//! audio frames (`shrimp_core::audio`) while the shrimp overlay listens. Spike #88 did this once
//! (`spike/88-voice`): the register sequence, the pins and the numbers come from there.
//!
//! - **The bus:** the ES7210 (0x40) sits on I2C0 with the PMIC (0x34), whose driver `pmic.rs`
//!   owns (ESP-IDF's legacy I2C driver, installed once on port 0). This module talks to the
//!   codec through the same port with the legacy driver's own calls: the driver takes the port's
//!   lock per transaction, so the PMIC's reads (the battery, the power key) and the codec's
//!   writes interleave safely (spike #88 ran both together).
//! - **The codec:** slave (the MCU drives MCLK 4.096 MHz, BCLK, LRCK), MIC1 left and MIC2 right,
//!   16 bit, Philips; the gain is set while the codec is set up, **before** the stream starts
//!   (37.5 dB, the spoken test's choice; a gain change mid-stream clicks), and the first blocks
//!   after a fresh start are dropped while its filters settle ([`SETTLE_BLOCKS`]). MIC1 is sent.
//! - **The task:** started at the first listen ([`Capture::start`]), it captures until
//!   [`Capture::stop`], then keeps the codec and the I2S channel open for [`LINGER_MS`] (a
//!   conversation's next turn starts at once), then closes them and ends (the 8.6 KB DMA ring and
//!   its stack go back to the heap). It never busy-waits: it blocks on the I2S read. It runs
//!   above the main loop (the default pthread priority, 5, against the main task's 1).
//! - **The gate:** the frames of a listen go out only once the hub took the `listen-start`
//!   (its `ack`, [`Capture::go`]); a hub that refuses says `stop` (or an older hub `error`)
//!   before any `ack`, and the device cannot buffer an utterance, so until the `ack` it keeps
//!   only the last [`PREROLL`] blocks (sent first, numbered from 0).
//! - **The sinks:** the link (the WebSocket client's binary frames, `net::send_audio`), or for
//!   measuring without a hub that takes audio (the serial command `mic`): `null` (every frame
//!   built, counted and dropped) or `tcp` (a listener on [`TCP_PORT`]; the host connects and
//!   gets each frame with a 2-byte length in front).
//! - **The level:** every [`LEVEL_BLOCKS`] blocks a reading (RMS and peak, dBFS) goes to the main
//!   loop as [`Event::Level`]; the overlay's bars follow it (`shrimp_core::audio::level`).
//!
//! The log: `NUM|capture|open|…` (the heap the channel took, the codec's set-up time),
//! `NUM|capture|settle|…` (the RMS of the first blocks after a fresh start),
//! `NUM|capture|first_frame|…` (the first frame's header and size), `NUM|capture|end|…` (blocks,
//! frames sent, sequence numbers, gaps, overruns, failed sends, the read and send times, the level,
//! the task's stack and the lowest free heap) and `NUM|capture|close|…`.

#[cfg(esp32s3)]
pub mod speaker;

use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::Mutex;
use std::time::Duration;

use esp_idf_svc::sys;
use shrimp_core::audio::{self as au, Meter, BLOCK_SAMPLES};

use crate::{board, now_us, Event};

const I2C: sys::i2c_port_t = 0;
const ES7210: u8 = 0x40;
/// The gain of MIC1 and MIC2 (dB): the maximum, chosen in the spoken test (#88).
pub const GAIN_DB: f32 = 37.5;
/// After a fresh start, drop this many blocks (the codec's state machine and high-pass filter
/// settle). #123 measured 3 zero blocks, then the level within about 8 blocks (160 ms); 8 keeps
/// 140 ms more of the first word than the 15 spike #88 started with (#132).
pub const SETTLE_BLOCKS: usize = 8;
/// Blocks kept while the hub has not taken the listen yet (version 2 only; on the encrypted
/// link the audio streams at once). 500 ms: #134 saw one `ack` 1.5 s late (a TCP retransmission
/// on Wi-Fi), and the 100 ms kept before lost the start of what was said.
pub const PREROLL: usize = 25;
/// A level reading for the overlay every this many blocks (100 ms).
pub const LEVEL_BLOCKS: u32 = 5;
/// The codec and the channel stay open this long after a capture (ms).
pub const LINGER_MS: u64 = 30_000;
/// The audio task's stack (bytes).
pub const STACK: usize = 6 * 1024;
/// The bench's TCP listener (the host connects to the board).
pub const TCP_PORT: u16 = 7971;
/// A send on the link may block this long (ms) when the socket's buffer is full: as long as a
/// message's (`net::SEND_MS`). It was 50 ms until the playtest: ESP-IDF's client aborts the
/// connection when a write times out, so every Wi-Fi stall of a few hundred ms during a listen
/// ended the link. A stall now costs audio (the I2S ring overruns, counted), not the link.
const SEND_TIMEOUT_MS: u32 = crate::net::SEND_MS;
/// One block: 320 frames of two 16-bit slots.
const BLOCK_BYTES: usize = BLOCK_SAMPLES * 4;
/// Reads in a row that bring no block before a capture gives up (the device review): an I2S
/// channel that fails at once would otherwise spin this task, above the main loop's priority.
const MAX_MISSES: u32 = 25;

/// Overruns of the DMA ring (counted in the driver's callback).
static OVERRUNS: AtomicU32 = AtomicU32::new(0);
/// The task runs and takes commands (false once it decided to end, under the lock).
static ALIVE: Mutex<bool> = Mutex::new(false);

/// Where the frames go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sink {
    /// The hub's link: the WebSocket client of this generation (`net`).
    Link(u32),
    /// Built, counted, dropped (measuring).
    Null,
    /// A TCP listener on [`TCP_PORT`] (measuring the Wi-Fi's cost without a hub).
    Tcp,
}

impl Sink {
    pub fn name(self) -> &'static str {
        match self {
            Sink::Link(_) => "link",
            Sink::Null => "null",
            Sink::Tcp => "tcp",
        }
    }
}

enum Cmd {
    /// Capture `id` into `sink`; stop by itself after `secs` (the bench) if given.
    Start {
        id: u32,
        sink: Sink,
        secs: Option<u32>,
    },
    /// The hub took the listen: frames go out.
    Go,
    Stop(&'static str),
    /// Close at once if nothing is captured (an update needs the room): no linger.
    Close,
    /// Play the hub's speech ([`speaker`]).
    #[cfg(esp32s3)]
    Play,
}

/// The main loop's handle on the audio task.
pub struct Capture {
    tx: Option<Sender<Cmd>>,
    events: Sender<Event>,
    /// What runs now and its id, as the main loop last said (the task may still be starting).
    sink: Option<(Sink, u32)>,
    /// The last capture's id.
    id: u32,
    /// No audio this boot (safe mode, or the codec did not answer at boot; #105): nothing starts.
    pub off: bool,
}

/// Whether the codec answers on I2C (the boot's audio stage, #105): a register read, nothing
/// written. A codec that does not answer is skipped (a log line, `status`'s `soft=audio`).
pub fn probe() -> bool {
    match rd(0x3D) {
        Ok(v) => {
            log::info!("audio: ES7210 answers (reg 0x3D = 0x{v:02x})");
            true
        }
        Err(e) => {
            log::warn!("audio: the ES7210 does not answer on I2C ({e}); no listening this boot");
            crate::boot::soft("audio");
            false
        }
    }
}

impl Capture {
    pub fn new(events: Sender<Event>) -> Capture {
        Capture {
            tx: None,
            events,
            sink: None,
            id: 0,
            off: false,
        }
    }

    /// The capture under way, if any.
    pub fn sink(&self) -> Option<Sink> {
        self.sink.map(|(k, _)| k)
    }

    /// Starts capturing into `sink` (the task starts if it is not running). False if no task
    /// could be started (then nothing is captured).
    pub fn start(&mut self, sink: Sink, secs: Option<u32>) -> bool {
        if self.off {
            log::warn!("capture: no audio this boot");
            return false;
        }
        match self.sink {
            // The warm capture of a first press becomes the listen in place (#102): no restart,
            // no settle block.
            Some((Sink::Null, _)) if matches!(sink, Sink::Link(_)) => self.sink = None,
            Some(_) => self.stop("restart"),
            None => {}
        }
        self.id = self.id.wrapping_add(1);
        let id = self.id;
        if !self.send(Cmd::Start { id, sink, secs })
            && !(self.spawn() && self.send(Cmd::Start { id, sink, secs }))
        {
            return false;
        }
        self.sink = Some((sink, id));
        true
    }

    /// Starts the audio task (none is alive).
    fn spawn(&mut self) -> bool {
        let (tx, rx) = mpsc::channel();
        let events = self.events.clone();
        *ALIVE.lock().unwrap() = true;
        let r = std::thread::Builder::new()
            .name("audio".into())
            .stack_size(STACK)
            .spawn(move || task(rx, events));
        if let Err(e) = r {
            *ALIVE.lock().unwrap() = false;
            log::warn!("capture: no audio task ({e})");
            return false;
        }
        self.tx = Some(tx);
        true
    }

    /// The hub's speech, every loop: it ends with the link (`live`), for a listen and for an
    /// update; else what waits plays, once nothing is captured (microphones that linger close
    /// first). Returns whether it plays. Out of line: `main` is as large as Xtensa's compiler
    /// takes.
    #[cfg(esp32s3)]
    #[inline(never)]
    pub fn speak(&mut self, live: bool, updating: bool) -> bool {
        if !live {
            speaker::cancel("link");
        } else if matches!(self.sink, Some((Sink::Link(_), _))) {
            speaker::cancel("listen");
        } else if updating {
            speaker::cancel("update");
        }
        if self.sink.is_none()
            && speaker::claim(alive())
            && !self.send(Cmd::Play)
            && !(self.spawn() && self.send(Cmd::Play))
        {
            speaker::cancel("no task");
            speaker::release();
        }
        speaker::playing()
    }

    /// The hub took the listen: the frames kept so far, then every block, go out.
    pub fn go(&mut self) {
        self.send(Cmd::Go);
    }

    /// Stops capturing (the codec stays open for [`LINGER_MS`]).
    pub fn stop(&mut self, why: &'static str) {
        if self.sink.take().is_some() {
            self.send(Cmd::Stop(why));
        }
    }

    /// A capture that lingers after a listen closes now (the codec, the I2S channel's DMA ring,
    /// the task and its stack go back to the heap): an update offer needs the room. False if no
    /// task runs, or it captures.
    pub fn release(&mut self) -> bool {
        self.sink.is_none() && self.send(Cmd::Close)
    }

    /// Capture `id` ended (by itself, or it could not start; a stopped one too).
    pub fn ended(&mut self, id: u32) {
        if self.sink.is_some_and(|(_, i)| i == id) {
            self.sink = None;
        }
    }

    /// Sends a command if the task is alive (under its lock, so it cannot end in between).
    fn send(&mut self, c: Cmd) -> bool {
        let alive = ALIVE.lock().unwrap();
        *alive && self.tx.as_ref().is_some_and(|tx| tx.send(c).is_ok())
    }
}

/// The audio task runs (capturing, or lingering after a capture).
pub fn alive() -> bool {
    *ALIVE.lock().unwrap()
}

// ---- the task ----

fn task(rx: Receiver<Cmd>, events: Sender<Event>) {
    let mut dev: Option<Device> = None;
    let mut next: Option<Cmd> = None;
    loop {
        let cmd = match next.take() {
            Some(c) => c,
            None => match rx.recv_timeout(Duration::from_millis(LINGER_MS)) {
                Ok(c) => c,
                Err(RecvTimeoutError::Timeout) | Err(RecvTimeoutError::Disconnected) => {
                    // Nobody listened for a while: close, unless a command came meanwhile.
                    let mut alive = ALIVE.lock().unwrap();
                    match rx.try_recv() {
                        Ok(c) => {
                            next = Some(c);
                            continue;
                        }
                        Err(_) => {
                            *alive = false;
                            drop(alive);
                            if let Some(d) = dev.take() {
                                d.close();
                            }
                            log_stack("idle");
                            return;
                        }
                    }
                }
            },
        };
        if matches!(cmd, Cmd::Close) {
            let mut alive = ALIVE.lock().unwrap();
            // A listen asked for after the release wins.
            if let Ok(c) = rx.try_recv() {
                next = Some(c);
                continue;
            }
            *alive = false;
            drop(alive);
            if let Some(d) = dev.take() {
                d.close();
            }
            log::info!("NUM|capture|released");
            log_stack("released");
            return;
        }
        #[cfg(esp32s3)]
        if matches!(cmd, Cmd::Play) {
            if let Some(d) = dev.take() {
                d.close();
            }
            next = speaker::play(&rx);
            continue;
        }
        let Cmd::Start { id, sink, secs } = cmd else {
            continue; // a Go or Stop for a capture that already ended
        };
        let fresh = dev.is_none();
        if dev.is_none() {
            match Device::open() {
                Ok(d) => dev = Some(d),
                Err(e) => {
                    log::warn!("NUM|capture|error|{e}");
                    let _ = events.send(Event::CaptureEnded(id));
                    continue;
                }
            }
        }
        let d = dev.as_mut().unwrap();
        let mut id = id;
        next = run(d, sink, secs, fresh, &rx, &events, &mut id);
        let _ = events.send(Event::CaptureEnded(id));
    }
}

fn log_stack(when: &str) {
    let left = unsafe { sys::uxTaskGetStackHighWaterMark(core::ptr::null_mut()) } as usize;
    log::info!(
        "NUM|capture|stack|{when}|used={}|stack={STACK}",
        STACK - left
    );
}

/// Times in `bin` µs bins (the last one takes the rest), allocated once per capture.
struct Hist {
    bins: Vec<u16>,
    bin: i64,
    max: i64,
    n: u32,
}

impl Hist {
    fn new(bin: i64, n: usize) -> Hist {
        Hist {
            bins: vec![0; n],
            bin,
            max: 0,
            n: 0,
        }
    }
    fn push(&mut self, us: i64) {
        let i = ((us.max(0) / self.bin) as usize).min(self.bins.len() - 1);
        self.bins[i] = self.bins[i].saturating_add(1);
        self.max = self.max.max(us);
        self.n += 1;
    }
    fn pct(&self, p: u32) -> i64 {
        if self.n == 0 {
            return -1;
        }
        let want = (self.n - 1) * p / 100;
        let mut acc = 0u32;
        for (i, &c) in self.bins.iter().enumerate() {
            acc += c as u32;
            if acc > want {
                return i as i64 * self.bin + self.bin / 2;
            }
        }
        self.max
    }
}

/// Where the frames go, opened.
enum Out {
    Link(u32),
    Null,
    Tcp(TcpStream),
}

impl Out {
    fn send(&mut self, frame: &[u8]) -> bool {
        match self {
            Out::Link(g) => crate::net::send_audio(*g, frame, SEND_TIMEOUT_MS),
            Out::Null => true,
            Out::Tcp(s) => {
                let len = (frame.len() as u16).to_le_bytes();
                s.write_all(&len).is_ok() && s.write_all(frame).is_ok()
            }
        }
    }
}

fn tcp_accept() -> Result<TcpStream, String> {
    let l = TcpListener::bind(("0.0.0.0", TCP_PORT)).map_err(|e| format!("bind {e}"))?;
    l.set_nonblocking(true).map_err(|e| e.to_string())?;
    log::info!("NUM|capture|tcp|listening|port={TCP_PORT}");
    let t0 = now_us();
    loop {
        match l.accept() {
            Ok((s, _)) => {
                s.set_nonblocking(false).map_err(|e| e.to_string())?;
                s.set_nodelay(true).map_err(|e| e.to_string())?;
                return Ok(s);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if now_us() - t0 > 60_000_000 {
                    return Err("no peer within 60 s".into());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(format!("accept {e}")),
        }
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// One capture: until Stop (or `secs`). Returns a command that arrived for the next one.
fn run(
    d: &mut Device,
    sink: Sink,
    secs: Option<u32>,
    fresh: bool,
    rx: &Receiver<Cmd>,
    events: &Sender<Event>,
    id: &mut u32,
) -> Option<Cmd> {
    let mut sink = sink;
    let heap0 = unsafe { sys::esp_get_free_heap_size() };
    let mut out = match sink {
        Sink::Link(g) => Out::Link(g),
        Sink::Null => Out::Null,
        Sink::Tcp => match tcp_accept() {
            Ok(s) => Out::Tcp(s),
            Err(e) => {
                log::warn!("NUM|capture|error|tcp {e}");
                return None;
            }
        },
    };
    // The bench sends at once; the link waits for the hub's `ack`.
    let mut going = !matches!(sink, Sink::Link(_));
    let mut buf = vec![0u8; BLOCK_BYTES];
    let mut mono = vec![0i16; BLOCK_SAMPLES];
    let mut frame: Vec<u8> = Vec::with_capacity(au::BLOCK_FRAME_BYTES);
    let mut kept: std::collections::VecDeque<Vec<i16>> =
        std::collections::VecDeque::with_capacity(PREROLL);
    // Read-to-sent and send times in 100 µs bins up to 25 ms, the gaps between reads in
    // 500 µs bins up to 100 ms (1.4 KB in all).
    let (mut work, mut send_us) = (Hist::new(100, 250), Hist::new(100, 250));
    let mut gap = Hist::new(500, 200);
    let mut meter = Meter::default();
    let mut all = Meter::default();
    let (mut blocks, mut sent, mut fails, mut short, mut dropped) = (0u32, 0u32, 0u32, 0u32, 0u32);
    let mut seq = 0u32;
    let mut first_logged = false;
    let mut next: Option<Cmd> = None;
    let mut why = "secs";

    // Drain what waited in the DMA ring, then settle (a fresh start) or drop one block.
    d.restart();
    let settle = if fresh { SETTLE_BLOCKS } else { 1 };
    let mut settle_db = Vec::with_capacity(settle);
    for _ in 0..settle {
        if d.read(&mut buf) == BLOCK_BYTES {
            let mut m = Meter::default();
            to_mono(&buf, &mut mono);
            m.add(&mono);
            settle_db.push(format!("{:.0}", m.take().rms_dbfs));
        }
    }
    log::info!(
        "NUM|capture|settle|fresh={fresh}|blocks={settle}|rms_dbfs={}",
        settle_db.join(",")
    );
    OVERRUNS.store(0, Ordering::Relaxed);
    unsafe { sys::heap_caps_monitor_local_minimum_free_size_start() };
    let mut t0 = now_us();
    let mut last_read = t0;
    let mut end = secs.map(|s| t0 + s as i64 * 1_000_000);
    let mut misses = 0u32;
    loop {
        match rx.try_recv() {
            Ok(Cmd::Go) if !going => {
                going = true;
                log::info!(
                    "NUM|capture|go|after_ms={}|kept={}",
                    (now_us() - t0) / 1000,
                    kept.len()
                );
                for pcm in kept.drain(..) {
                    au::encode_frame(seq, &pcm, &mut frame);
                    let t = now_us();
                    if out.send(&frame) {
                        sent += 1;
                    } else {
                        fails += 1;
                    }
                    send_us.push(now_us() - t);
                    seq = seq.wrapping_add(1);
                }
            }
            Ok(Cmd::Go) | Ok(Cmd::Close) => {}
            // Asked for just before this capture: the main loop asks again after it.
            #[cfg(esp32s3)]
            Ok(Cmd::Play) => speaker::release(),
            // A first press's warm capture (the null sink) becomes the listen: the codec is
            // settled, so the next block is the listen's first (#102).
            Ok(Cmd::Start {
                id: nid,
                sink: s @ Sink::Link(g),
                secs: ns,
            }) if matches!(out, Out::Null) => {
                log::info!(
                    "NUM|capture|switch|warm_ms={}|warm_blocks={blocks}",
                    (now_us() - t0) / 1000
                );
                *id = nid;
                sink = s;
                out = Out::Link(g);
                going = false;
                kept.clear();
                (blocks, sent, fails, short, dropped, seq) = (0, 0, 0, 0, 0, 0);
                first_logged = false;
                t0 = now_us();
                end = ns.map(|x| t0 + x as i64 * 1_000_000);
                continue;
            }
            Ok(Cmd::Stop(w)) => {
                why = w;
                break;
            }
            Ok(c @ Cmd::Start { .. }) => {
                next = Some(c);
                why = "next";
                break;
            }
            Err(TryRecvError::Empty) => {}
            Err(TryRecvError::Disconnected) => {
                why = "gone";
                break;
            }
        }
        if end.is_some_and(|e| now_us() >= e) {
            break;
        }
        let got = d.read(&mut buf);
        let t_read = now_us();
        gap.push(t_read - last_read);
        last_read = t_read;
        if got != BLOCK_BYTES {
            short += 1;
            misses += 1;
            if misses >= MAX_MISSES {
                log::warn!("NUM|capture|error|{MAX_MISSES} reads in a row brought no block; the capture ends");
                why = "i2s";
                break;
            }
            continue;
        }
        misses = 0;
        blocks += 1;
        to_mono(&buf, &mut mono);
        meter.add(&mono);
        all.add(&mono);
        if blocks % LEVEL_BLOCKS == 0 {
            let r = meter.take();
            let _ = events.send(Event::Level(r.rms_dbfs, r.peak_dbfs));
        }
        if !going {
            if kept.len() == PREROLL {
                kept.pop_front();
                dropped += 1;
            }
            kept.push_back(mono.clone());
            work.push(now_us() - t_read);
            continue;
        }
        au::encode_frame(seq, &mono, &mut frame);
        if !first_logged {
            first_logged = true;
            let (kind, s, n) = au::frame_header(&frame).unwrap_or((0, 0, 0));
            log::info!(
                "NUM|capture|first_frame|sink={}|bytes={}|kind=0x{kind:02x}|seq={s}|audio_bytes={n}|head={}",
                sink.name(),
                frame.len(),
                hex(&frame[..frame.len().min(13)])
            );
        }
        let t = now_us();
        if out.send(&frame) {
            sent += 1;
        } else {
            fails += 1;
            if fails == 1 {
                log::warn!(
                    "NUM|capture|send_fail|seq={seq}|us={}|sent_before={sent}",
                    now_us() - t
                );
            }
        }
        let took = now_us() - t;
        send_us.push(took);
        // A send that waited for the socket (a stall): worth a line of its own.
        if took > 200_000 {
            log::warn!(
                "NUM|capture|send_slow|seq={seq}|ms={}|overruns={}",
                took / 1000,
                OVERRUNS.load(Ordering::Relaxed)
            );
        }
        seq = seq.wrapping_add(1);
        work.push(now_us() - t_read);
    }
    let wall = now_us() - t0;
    let heap_min = unsafe { sys::heap_caps_get_minimum_free_size(sys::MALLOC_CAP_8BIT) };
    unsafe { sys::heap_caps_monitor_local_minimum_free_size_stop() };
    let level = all.take();
    let left = unsafe { sys::uxTaskGetStackHighWaterMark(core::ptr::null_mut()) } as usize;
    log::info!(
        "NUM|capture|end|sink={}|why={why}|wall_ms={}|blocks={blocks}|sent={sent}|seq_last={}|send_fail={fails}|preroll_dropped={dropped}|unsent={}|overruns={}|short={short}|gap_p50_us={}|gap_p99_us={}|gap_max_us={}|work_p50_us={}|work_p99_us={}|work_max_us={}|send_p50_us={}|send_p99_us={}|send_max_us={}|rms_dbfs={:.1}|peak_dbfs={:.1}|stack_used={}|heap_before={heap0}|heap_min_during={heap_min}|heap_end={}",
        sink.name(),
        wall / 1000,
        seq as i64 - 1,
        kept.len(),
        OVERRUNS.load(Ordering::Relaxed),
        gap.pct(50),
        gap.pct(99),
        gap.max,
        work.pct(50),
        work.pct(99),
        work.max,
        send_us.pct(50),
        send_us.pct(99),
        send_us.max,
        level.rms_dbfs,
        level.peak_dbfs,
        STACK - left,
        unsafe { sys::esp_get_free_heap_size() }
    );
    let (free, largest, min) = crate::net::heap();
    log::info!("NUM|heap|capture_end|free={free}|largest={largest}|min_free={min}");
    next
}

/// MIC1 (the left slot) of a stereo block.
fn to_mono(buf: &[u8], mono: &mut [i16]) {
    for (i, s) in mono.iter_mut().enumerate() {
        *s = i16::from_le_bytes([buf[4 * i], buf[4 * i + 1]]);
    }
}

// ---- I2C on the PMIC's bus ----

fn rd(reg: u8) -> Result<u8, i32> {
    rd_at(ES7210, reg)
}

fn wr(reg: u8, v: u8) -> Result<(), i32> {
    wr_at(ES7210, reg, v)
}

fn rd_at(addr: u8, reg: u8) -> Result<u8, i32> {
    let mut b = [0u8];
    let e =
        unsafe { sys::i2c_master_write_read_device(I2C, addr, &reg, 1, b.as_mut_ptr(), 1, 100) };
    if e == 0 {
        Ok(b[0])
    } else {
        Err(e)
    }
}

fn wr_at(addr: u8, reg: u8, v: u8) -> Result<(), i32> {
    let b = [reg, v];
    let e = unsafe { sys::i2c_master_write_to_device(I2C, addr, b.as_ptr(), 2, 100) };
    if e == 0 {
        Ok(())
    } else {
        Err(e)
    }
}

fn upd(reg: u8, mask: u8, val: u8) -> Result<(), i32> {
    let v = rd(reg)?;
    wr(reg, (v & !mask) | (val & mask))
}

// ---- the ES7210 (esp_codec_dev's es7210.c sequence: slave, MIC1 + MIC2, 16 bit, I2S) ----

/// The PGA code for a gain: 0 to 33 dB in 3 dB steps (0x0 to 0xB), then 34.5, 36, 37.5 dB
/// (0xC to 0xE).
fn gain_code(db: f32) -> u8 {
    let db = db + 0.5;
    if db < 33.0 {
        (if db < 3.0 { 0.0 } else { db / 3.0 }) as u8
    } else if db < 34.5 {
        10
    } else if db < 36.0 {
        12
    } else if db < 37.0 {
        13
    } else {
        14
    }
}

fn es7210_mics(gain: u8) -> Result<(), i32> {
    for r in 0x43..=0x46 {
        upd(r, 0x10, 0x00)?;
    }
    wr(0x4B, 0xff)?;
    wr(0x4C, 0xff)?;
    upd(0x01, 0x0b, 0x00)?;
    wr(0x4B, 0x00)?;
    for r in [0x43, 0x44] {
        upd(r, 0x10, 0x10)?;
        upd(r, 0x0f, gain)?;
    }
    wr(0x12, 0x00) // not TDM: two slots, MIC1 left, MIC2 right
}

fn es7210_init(gain_db: f32) -> Result<(), i32> {
    let g = gain_code(gain_db);
    for (r, v) in [
        (0x00, 0xff),
        (0x00, 0x41),
        (0x01, 0x3f),
        (0x09, 0x30),
        (0x0A, 0x30),
        (0x23, 0x2a),
        (0x22, 0x0a),
        (0x20, 0x0a),
        (0x21, 0x2a),
    ] {
        wr(r, v)?;
    }
    upd(0x08, 0x01, 0x00)?; // slave: the MCU drives MCLK, BCLK and LRCK
    for (r, v) in [
        (0x40, 0x43),
        (0x41, 0x70),
        (0x42, 0x70),
        (0x07, 0x20),
        (0x02, 0xc1),
    ] {
        wr(r, v)?;
    }
    es7210_mics(g)?;
    let off_reg = rd(0x01)?;
    // 16 bit, I2S (Philips)
    let v = rd(0x11)?;
    wr(0x11, (v & 0x1f) | 0x60)?;
    let v = rd(0x11)?;
    wr(0x11, v & 0xfc)?;
    for (r, v) in [
        (0x01, off_reg),
        (0x06, 0x00),
        (0x40, 0x43),
        (0x47, 0x08),
        (0x48, 0x08),
        (0x49, 0x08),
        (0x4A, 0x08),
    ] {
        wr(r, v)?;
    }
    es7210_mics(g)?;
    for (r, v) in [(0x40, 0x43), (0x00, 0x71), (0x00, 0x41)] {
        wr(r, v)?;
    }
    Ok(())
}

fn es7210_stop() -> Result<(), i32> {
    for (r, v) in [
        (0x47, 0xff),
        (0x48, 0xff),
        (0x49, 0xff),
        (0x4A, 0xff),
        (0x4B, 0xff),
        (0x4C, 0xff),
        (0x40, 0xc0),
        (0x01, 0x7f),
        (0x06, 0x07),
    ] {
        wr(r, v)?;
    }
    Ok(())
}

// ---- I2S RX on I2S0 ----

unsafe extern "C" fn on_ovf(
    _h: sys::i2s_chan_handle_t,
    _e: *mut sys::i2s_event_data_t,
    _c: *mut core::ffi::c_void,
) -> bool {
    OVERRUNS.fetch_add(1, Ordering::Relaxed);
    false
}

/// The codecs' bus: 16 kHz, 16 bit, Philips, MCLK 4.096 MHz (`-1`: no data that way).
fn i2s_config(mode: sys::i2s_slot_mode_t, dout: i32, din: i32) -> sys::i2s_std_config_t {
    let mut sc: sys::i2s_std_config_t = unsafe { core::mem::zeroed() };
    sc.clk_cfg.sample_rate_hz = au::RATE;
    sc.clk_cfg.clk_src = sys::soc_periph_i2s_clk_src_t_I2S_CLK_SRC_DEFAULT;
    sc.clk_cfg.mclk_multiple = sys::i2s_mclk_multiple_t_I2S_MCLK_MULTIPLE_256;
    sc.slot_cfg.data_bit_width = sys::i2s_data_bit_width_t_I2S_DATA_BIT_WIDTH_16BIT;
    sc.slot_cfg.slot_bit_width = sys::i2s_slot_bit_width_t_I2S_SLOT_BIT_WIDTH_AUTO;
    sc.slot_cfg.slot_mode = mode;
    sc.slot_cfg.slot_mask = sys::i2s_std_slot_mask_t_I2S_STD_SLOT_BOTH;
    sc.slot_cfg.ws_width = 16;
    sc.slot_cfg.ws_pol = false;
    sc.slot_cfg.bit_shift = true;
    sc.slot_cfg.left_align = true;
    sc.gpio_cfg.mclk = board::MCLK;
    sc.gpio_cfg.bclk = board::BCLK;
    sc.gpio_cfg.ws = board::LRCK;
    sc.gpio_cfg.dout = dout;
    sc.gpio_cfg.din = din;
    sc
}

/// The I2S channel and the codec, running.
struct Device {
    rx: sys::i2s_chan_handle_t,
}

impl Device {
    /// The channel (6 × 20 ms of DMA ring) and the codec at [`GAIN_DB`].
    fn open() -> Result<Device, String> {
        let before = unsafe { sys::esp_get_free_heap_size() };
        let t0 = now_us();
        let mut rx: sys::i2s_chan_handle_t = core::ptr::null_mut();
        unsafe {
            let mut cc: sys::i2s_chan_config_t = core::mem::zeroed();
            cc.id = sys::i2s_port_t_I2S_NUM_0;
            cc.role = sys::i2s_role_t_I2S_ROLE_MASTER;
            cc.dma_desc_num = 6;
            cc.dma_frame_num = BLOCK_SAMPLES as u32;
            sys::esp!(sys::i2s_new_channel(&cc, core::ptr::null_mut(), &mut rx))
                .map_err(|e| format!("i2s channel {e}"))?;
            let sc = i2s_config(sys::i2s_slot_mode_t_I2S_SLOT_MODE_STEREO, -1, board::DIN);
            let d = Device { rx };
            // From here a failure deletes the channel again.
            let fail = |d: Device, what: String| -> Result<Device, String> {
                d.close();
                Err(what)
            };
            if let Err(e) = sys::esp!(sys::i2s_channel_init_std_mode(rx, &sc)) {
                return fail(d, format!("i2s std mode {e}"));
            }
            let cbs = sys::i2s_event_callbacks_t {
                on_recv: None,
                on_recv_q_ovf: Some(on_ovf),
                on_sent: None,
                on_send_q_ovf: None,
            };
            if let Err(e) = sys::esp!(sys::i2s_channel_register_event_callback(
                rx,
                &cbs,
                core::ptr::null_mut()
            )) {
                return fail(d, format!("i2s callbacks {e}"));
            }
            // MCLK runs from here: the codec needs it to take its set-up.
            if let Err(e) = sys::esp!(sys::i2s_channel_enable(rx)) {
                return fail(d, format!("i2s enable {e}"));
            }
            let t1 = now_us();
            if let Err(e) = es7210_init(GAIN_DB) {
                return fail(d, format!("es7210 set-up failed (i2c {e})"));
            }
            log::info!(
                "NUM|capture|open|i2s_heap={}|i2s_us={}|codec_us={}|gain_db={GAIN_DB}|code=0x{:02x}|reg43=0x{:02x}|reg44=0x{:02x}",
                before as i64 - sys::esp_get_free_heap_size() as i64,
                t1 - t0,
                now_us() - t1,
                gain_code(GAIN_DB),
                rd(0x43).unwrap_or(0),
                rd(0x44).unwrap_or(0)
            );
            Ok(d)
        }
    }

    /// Empties the DMA ring (what waited since the last capture is old).
    fn restart(&mut self) {
        unsafe {
            sys::i2s_channel_disable(self.rx);
            sys::i2s_channel_enable(self.rx);
        }
    }

    /// One block (blocks until it is there, at most 200 ms); the bytes read. A read that fails
    /// at once (not a time-out) waits a block's time, so a broken channel never spins the task.
    fn read(&mut self, buf: &mut [u8]) -> usize {
        let mut got = 0usize;
        let e = unsafe {
            sys::i2s_channel_read(self.rx, buf.as_mut_ptr().cast(), buf.len(), &mut got, 200)
        };
        if e == sys::ESP_ERR_TIMEOUT as sys::esp_err_t {
            0
        } else if e != 0 {
            std::thread::sleep(Duration::from_millis(20));
            0
        } else {
            got
        }
    }

    /// The codec powered down, the channel deleted (its DMA ring back on the heap).
    fn close(self) {
        let before = unsafe { sys::esp_get_free_heap_size() };
        let codec = es7210_stop();
        unsafe {
            sys::i2s_channel_disable(self.rx);
            sys::i2s_del_channel(self.rx);
        }
        let (free, largest, min) = crate::net::heap();
        log::info!(
            "NUM|capture|close|codec_ok={}|heap_back={}|free={free}|largest={largest}|min_free={min}",
            codec.is_ok(),
            free as i64 - before as i64
        );
    }
}
