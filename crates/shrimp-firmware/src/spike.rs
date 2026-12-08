//! Spike #88 (never merges): the microphones on the C6 (board half of the voice spike).
//!
//! Serial commands (one per line, run on their own thread):
//!
//! - `pmic-keys`: the AXP2101's power-key registers 22h, 25h, 27h (and 10h), read only.
//! - `i2c-scan`: every address on the shared bus (address byte, no data), then the codecs' ids.
//! - `mic <seconds> <mode> [gain_db] [slot]`: capture at 16 kHz from the ES7210 (MIC1 left, MIC2
//!   right, I2S Philips, 16 bit, the C6 the I2S master) for that long. Modes: `stats` (capture
//!   only), `adpcm` (capture and IMA ADPCM), `serial` / `serial-adpcm` (the frames as `AUD|` lines
//!   on the console), `tcp` / `tcp-adpcm` (a listener on 7971: the host connects, syncs clocks,
//!   then gets binary frames). `slot`: `l` (MIC1, default), `r`, `mix`. Logs `NUM|mic|…`: the
//!   level per slot, overruns, work per 20 ms block, CPU per task (FreeRTOS run-time stats),
//!   heap and the audio task's stack.
//! - `cpu <seconds>`: CPU per task over that long, nothing else (the baseline).
//! - `scene <name>`: inject a scene as if the hub sent it (`focus-a`, `split`, `focus-b`, `static`),
//!   for frame times while capturing without touching the hub. The board's next sign-in drops it.
//! - `spike-ping`: prints `PONG|<µs since boot>` at once (clock offset for the serial latency).

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Mutex, OnceLock};

use esp_idf_svc::sys;

use crate::Event;

const I2C: u32 = 0;
const PMIC: u8 = 0x34;
const ES7210: u8 = 0x40;
const ES8311: u8 = 0x18;
const RATE: u32 = 16_000;
/// One block: 20 ms, 320 frames of two 16-bit slots.
const FRAMES: usize = 320;
const STACK: usize = 6 * 1024;
const TCP_PORT: u16 = 7971;

static TX: OnceLock<Mutex<Sender<Event>>> = OnceLock::new();
static OVERRUNS: AtomicU32 = AtomicU32::new(0);
static BUSY: AtomicBool = AtomicBool::new(false);

/// The main loop's channel, for injected scenes.
pub fn set_sender(tx: Sender<Event>) {
    let _ = TX.set(Mutex::new(tx));
}

fn now() -> i64 {
    unsafe { sys::esp_timer_get_time() }
}

fn free() -> u32 {
    unsafe { sys::esp_get_free_heap_size() }
}

/// Takes a console line; true if it was a spike command.
pub fn handle(cmd: &str) -> bool {
    let mut w = cmd.split_whitespace();
    let job: Box<dyn FnOnce() + Send> = match w.next() {
        #[cfg(not(feature = "lean"))]
        Some("spike-ping") => {
            println!("PONG|{}", now());
            return true;
        }
        #[cfg(not(feature = "lean"))]
        Some("pmic-keys") => Box::new(pmic_keys),
        #[cfg(not(feature = "lean"))]
        Some("i2c-scan") => Box::new(i2c_scan),
        #[cfg(not(feature = "lean"))]
        Some("cpu") => {
            let s = w.next().and_then(|s| s.parse().ok()).unwrap_or(10u32);
            Box::new(move || {
                let a = Cpu::snap();
                std::thread::sleep(std::time::Duration::from_secs(s as u64));
                Cpu::snap().log_since(&a, "cpu");
            })
        }
        #[cfg(not(feature = "lean"))]
        Some("scene") => {
            let name = w.next().unwrap_or("").to_string();
            inject(&name);
            return true;
        }
        Some("mic") => {
            let secs = w.next().and_then(|s| s.parse().ok()).unwrap_or(5u32);
            let mode = w.next().unwrap_or("stats").to_string();
            let gain = w.next().and_then(|s| s.parse().ok()).unwrap_or(30.0f32);
            let slot = w.next().unwrap_or("l").to_string();
            Box::new(move || {
                if let Err(e) = mic(secs, &mode, gain, &slot) {
                    log::warn!("NUM|mic|error|{e}");
                }
            })
        }
        _ => return false,
    };
    if BUSY.swap(true, Ordering::AcqRel) {
        log::warn!("spike: a job is still running");
        return true;
    }
    let r = std::thread::Builder::new()
        .name("audio".into())
        .stack_size(STACK)
        .spawn(move || {
            job();
            let left = unsafe { sys::uxTaskGetStackHighWaterMark(core::ptr::null_mut()) } as usize;
            log::info!("NUM|spike|stack_used={}|stack={STACK}", STACK - left);
            BUSY.store(false, Ordering::Release);
        });
    if let Err(e) = r {
        log::warn!("spike: no thread: {e}");
        BUSY.store(false, Ordering::Release);
    }
    true
}

// ---- I2C on the bus the PMIC owns (the legacy driver locks the port per transaction) ----

fn rd(addr: u8, reg: u8) -> Result<u8, i32> {
    let mut b = [0u8];
    let e =
        unsafe { sys::i2c_master_write_read_device(I2C, addr, &reg, 1, b.as_mut_ptr(), 1, 100) };
    if e == 0 {
        Ok(b[0])
    } else {
        Err(e)
    }
}

fn wr(addr: u8, reg: u8, v: u8) -> Result<(), i32> {
    let b = [reg, v];
    let e = unsafe { sys::i2c_master_write_to_device(I2C, addr, b.as_ptr(), 2, 100) };
    if e == 0 {
        Ok(())
    } else {
        Err(e)
    }
}

#[cfg(not(feature = "lean"))]
fn probe(addr: u8) -> bool {
    unsafe {
        let cmd = sys::i2c_cmd_link_create();
        sys::i2c_master_start(cmd);
        sys::i2c_master_write_byte(cmd, addr << 1, true);
        sys::i2c_master_stop(cmd);
        let e = sys::i2c_master_cmd_begin(I2C, cmd, 50);
        sys::i2c_cmd_link_delete(cmd);
        e == 0
    }
}

#[cfg(not(feature = "lean"))]
fn hex(r: Result<u8, i32>) -> String {
    match r {
        Ok(v) => format!("0x{v:02x}"),
        Err(e) => format!("err{e}"),
    }
}

#[cfg(not(feature = "lean"))]
fn pmic_keys() {
    log::info!(
        "NUM|pmic_keys|reg10={}|reg22={}|reg25={}|reg27={}",
        hex(rd(PMIC, 0x10)),
        hex(rd(PMIC, 0x22)),
        hex(rd(PMIC, 0x25)),
        hex(rd(PMIC, 0x27))
    );
}

#[cfg(not(feature = "lean"))]
fn i2c_scan() {
    let t = now();
    let found: Vec<String> = (0x08u8..0x78)
        .filter(|&a| probe(a))
        .map(|a| format!("0x{a:02x}"))
        .collect();
    log::info!("NUM|i2c_scan|us={}|found={}", now() - t, found.join(","));
    // ES8311: chip id 0xFD/0xFE (0x83 0x11), version 0xFF. ES7210: 0x3D/0x3E (0x72 0x10?), 0x3F.
    log::info!(
        "NUM|codec_ids|es8311_fd={}|fe={}|ff={}|es7210_3d={}|3e={}|3f={}|pmic_id={}",
        hex(rd(ES8311, 0xFD)),
        hex(rd(ES8311, 0xFE)),
        hex(rd(ES8311, 0xFF)),
        hex(rd(ES7210, 0x3D)),
        hex(rd(ES7210, 0x3E)),
        hex(rd(ES7210, 0x3F)),
        hex(rd(PMIC, 0x03))
    );
}

// ---- CPU per task (FreeRTOS run-time stats, µs of esp_timer) ----

#[cfg(not(feature = "lean"))]
struct Cpu {
    total: u32,
    /// (number, name, run time, is the calling task)
    tasks: Vec<(u32, String, u32, bool)>,
}

#[cfg(not(feature = "lean"))]
impl Cpu {
    fn snap() -> Cpu {
        unsafe {
            let n = sys::uxTaskGetNumberOfTasks() as usize + 4;
            let mut v: Vec<sys::TaskStatus_t> = Vec::with_capacity(n);
            let mut total = 0u32;
            let got = sys::uxTaskGetSystemState(v.as_mut_ptr(), n as u32, &mut total) as usize;
            v.set_len(got);
            let me = sys::xTaskGetCurrentTaskHandle();
            let tasks = v
                .iter()
                .map(|t| {
                    let name = core::ffi::CStr::from_ptr(t.pcTaskName)
                        .to_string_lossy()
                        .into_owned();
                    (t.xTaskNumber, name, t.ulRunTimeCounter, t.xHandle == me)
                })
                .collect();
            Cpu { total, tasks }
        }
    }

    /// Logs each task's share of the CPU since `a` (permille), busiest first.
    fn log_since(&self, a: &Cpu, tag: &str) -> u32 {
        let dt = self.total.wrapping_sub(a.total).max(1);
        let mut rows: Vec<(String, u32)> = self
            .tasks
            .iter()
            .map(|(k, n, c, me)| {
                let before = a.tasks.iter().find(|x| x.0 == *k).map_or(0, |x| x.2);
                let name = if *me {
                    format!("{n}#{k}(self)")
                } else {
                    format!("{n}#{k}")
                };
                (name, c.wrapping_sub(before))
            })
            .collect();
        rows.sort_by(|x, y| y.1.cmp(&x.1));
        let idle = rows
            .iter()
            .filter(|(n, _)| n.starts_with("IDLE"))
            .map(|x| x.1)
            .sum::<u32>();
        let busy_pm = 1000 - (idle as u64 * 1000 / dt as u64) as u32;
        let list: Vec<String> = rows
            .iter()
            .filter(|(_, c)| *c > 0)
            .map(|(n, c)| format!("{n}:{}", *c as u64 * 1000 / dt as u64))
            .collect();
        log::info!(
            "NUM|{tag}|cpu|window_ms={}|busy_permille={busy_pm}|tasks={}",
            dt / 1000,
            list.join(",")
        );
        busy_pm
    }
}

// ---- the ES7210 (esp_codec_dev's es7210.c sequence: slave, MIC1+MIC2, 16 bit, I2S) ----

fn gain_code(db: f32) -> u8 {
    // 0..33 dB in 3 dB steps (0x0..0xB), then 34.5, 36, 37.5 dB (0xC..0xE).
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

fn upd(reg: u8, mask: u8, val: u8) -> Result<(), i32> {
    let v = rd(ES7210, reg)?;
    wr(ES7210, reg, (v & !mask) | (val & mask))
}

fn es7210_mics(gain: u8) -> Result<(), i32> {
    for r in 0x43..=0x46 {
        upd(r, 0x10, 0x00)?;
    }
    wr(ES7210, 0x4B, 0xff)?;
    wr(ES7210, 0x4C, 0xff)?;
    // MIC1 and MIC2.
    upd(0x01, 0x0b, 0x00)?;
    wr(ES7210, 0x4B, 0x00)?;
    for r in [0x43, 0x44] {
        upd(r, 0x10, 0x10)?;
        upd(r, 0x0f, gain)?;
    }
    wr(ES7210, 0x12, 0x00) // not TDM: two slots, MIC1 left, MIC2 right
}

fn es7210_init(gain_db: f32) -> Result<(), i32> {
    let g = gain_code(gain_db);
    // open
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
        wr(ES7210, r, v)?;
    }
    upd(0x08, 0x01, 0x00)?; // slave: the C6 drives MCLK, BCLK and LRCK
    for (r, v) in [
        (0x40, 0x43),
        (0x41, 0x70),
        (0x42, 0x70),
        (0x07, 0x20),
        (0x02, 0xc1),
    ] {
        wr(ES7210, r, v)?;
    }
    es7210_mics(g)?;
    let off_reg = rd(ES7210, 0x01)?;
    // set_fs: 16 bit, I2S (Philips)
    let v = rd(ES7210, 0x11)?;
    wr(ES7210, 0x11, (v & 0x1f) | 0x60)?;
    let v = rd(ES7210, 0x11)?;
    wr(ES7210, 0x11, v & 0xfc)?;
    // start
    for (r, v) in [
        (0x01, off_reg),
        (0x06, 0x00),
        (0x40, 0x43),
        (0x47, 0x08),
        (0x48, 0x08),
        (0x49, 0x08),
        (0x4A, 0x08),
    ] {
        wr(ES7210, r, v)?;
    }
    es7210_mics(g)?;
    for (r, v) in [(0x40, 0x43), (0x00, 0x71), (0x00, 0x41)] {
        wr(ES7210, r, v)?;
    }
    log::info!(
        "NUM|es7210|init|gain_db={gain_db}|code=0x{g:02x}|reg01=0x{:02x}|reg11=0x{:02x}|reg43=0x{:02x}|reg44=0x{:02x}",
        rd(ES7210, 0x01).unwrap_or(0),
        rd(ES7210, 0x11).unwrap_or(0),
        rd(ES7210, 0x43).unwrap_or(0),
        rd(ES7210, 0x44).unwrap_or(0)
    );
    Ok(())
}

fn es7210_gain(gain_db: f32) -> Result<(), i32> {
    let g = gain_code(gain_db);
    upd(0x43, 0x0f, g)?;
    upd(0x44, 0x0f, g)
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
        wr(ES7210, r, v)?;
    }
    Ok(())
}

// ---- I2S RX on I2S0 (MCLK 19, BCLK 20, LRCK 22, DIN 21) ----

struct Chan(sys::i2s_chan_handle_t);
unsafe impl Send for Chan {}
static CHAN: Mutex<Option<Chan>> = Mutex::new(None);

unsafe extern "C" fn on_ovf(
    _h: sys::i2s_chan_handle_t,
    _e: *mut sys::i2s_event_data_t,
    _c: *mut core::ffi::c_void,
) -> bool {
    OVERRUNS.fetch_add(1, Ordering::Relaxed);
    false
}

/// Creates and enables the RX channel once (MCLK runs from then on); returns the heap it took.
fn i2s_open() -> Result<sys::i2s_chan_handle_t, String> {
    let mut g = CHAN.lock().unwrap();
    if let Some(c) = g.as_ref() {
        return Ok(c.0);
    }
    let before = free();
    unsafe {
        let mut cc: sys::i2s_chan_config_t = core::mem::zeroed();
        cc.id = sys::i2s_port_t_I2S_NUM_0;
        cc.role = sys::i2s_role_t_I2S_ROLE_MASTER;
        // 6 × 20 ms = 120 ms of DMA ring (1280 B each).
        cc.dma_desc_num = 6;
        cc.dma_frame_num = FRAMES as u32;
        let mut rx: sys::i2s_chan_handle_t = core::ptr::null_mut();
        sys::esp!(sys::i2s_new_channel(&cc, core::ptr::null_mut(), &mut rx))
            .map_err(|e| format!("new_channel {e}"))?;
        let mut sc: sys::i2s_std_config_t = core::mem::zeroed();
        sc.clk_cfg.sample_rate_hz = RATE;
        sc.clk_cfg.clk_src = sys::soc_periph_i2s_clk_src_t_I2S_CLK_SRC_DEFAULT;
        sc.clk_cfg.mclk_multiple = sys::i2s_mclk_multiple_t_I2S_MCLK_MULTIPLE_256;
        sc.slot_cfg.data_bit_width = sys::i2s_data_bit_width_t_I2S_DATA_BIT_WIDTH_16BIT;
        sc.slot_cfg.slot_bit_width = sys::i2s_slot_bit_width_t_I2S_SLOT_BIT_WIDTH_AUTO;
        sc.slot_cfg.slot_mode = sys::i2s_slot_mode_t_I2S_SLOT_MODE_STEREO;
        sc.slot_cfg.slot_mask = sys::i2s_std_slot_mask_t_I2S_STD_SLOT_BOTH;
        sc.slot_cfg.ws_width = 16;
        sc.slot_cfg.ws_pol = false;
        sc.slot_cfg.bit_shift = true;
        sc.slot_cfg.left_align = true;
        sc.gpio_cfg.mclk = 19;
        sc.gpio_cfg.bclk = 20;
        sc.gpio_cfg.ws = 22;
        sc.gpio_cfg.dout = -1;
        sc.gpio_cfg.din = 21;
        sys::esp!(sys::i2s_channel_init_std_mode(rx, &sc)).map_err(|e| format!("init_std {e}"))?;
        let cbs = sys::i2s_event_callbacks_t {
            on_recv: None,
            on_recv_q_ovf: Some(on_ovf),
            on_sent: None,
            on_send_q_ovf: None,
        };
        sys::esp!(sys::i2s_channel_register_event_callback(
            rx,
            &cbs,
            core::ptr::null_mut()
        ))
        .map_err(|e| format!("callbacks {e}"))?;
        sys::esp!(sys::i2s_channel_enable(rx)).map_err(|e| format!("enable {e}"))?;
        log::info!("NUM|i2s|open|heap_taken={}", before as i64 - free() as i64);
        *g = Some(Chan(rx));
        Ok(rx)
    }
}

fn i2s_read(rx: sys::i2s_chan_handle_t, buf: &mut [u8]) -> usize {
    let mut got = 0usize;
    let e = unsafe { sys::i2s_channel_read(rx, buf.as_mut_ptr().cast(), buf.len(), &mut got, 200) };
    if e != 0 {
        0
    } else {
        got
    }
}

// ---- IMA ADPCM (4 bit, one block = a 4-byte header with the state, then 2 samples a byte) ----

const STEPS: [i16; 89] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const INDEX: [i8; 8] = [-1, -1, -1, -1, 2, 4, 6, 8];

struct Adpcm {
    pred: i32,
    idx: i32,
}

impl Adpcm {
    fn nibble(&mut self, s: i16) -> u8 {
        let step = STEPS[self.idx as usize] as i32;
        let mut diff = s as i32 - self.pred;
        let mut code = 0u8;
        if diff < 0 {
            code = 8;
            diff = -diff;
        }
        let mut delta = step >> 3;
        if diff >= step {
            code |= 4;
            diff -= step;
            delta += step;
        }
        if diff >= step >> 1 {
            code |= 2;
            diff -= step >> 1;
            delta += step >> 1;
        }
        if diff >= step >> 2 {
            code |= 1;
            delta += step >> 2;
        }
        self.pred = if code & 8 != 0 {
            self.pred - delta
        } else {
            self.pred + delta
        }
        .clamp(-32768, 32767);
        self.idx = (self.idx + INDEX[(code & 7) as usize] as i32).clamp(0, 88);
        code
    }

    /// One block: header (predictor LE, index, 0), then the samples, low nibble first.
    fn block(&mut self, pcm: &[i16], out: &mut Vec<u8>) {
        out.clear();
        out.extend_from_slice(&(self.pred as i16).to_le_bytes());
        out.push(self.idx as u8);
        out.push(0);
        for pair in pcm.chunks(2) {
            let lo = self.nibble(pair[0]);
            let hi = if pair.len() > 1 {
                self.nibble(pair[1])
            } else {
                0
            };
            out.push(lo | (hi << 4));
        }
    }
}

// ---- base64 for the console frames ----

#[cfg(not(feature = "lean"))]
fn b64(data: &[u8], out: &mut String) {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    out.clear();
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16
            | (*c.get(1).unwrap_or(&0) as u32) << 8
            | *c.get(2).unwrap_or(&0) as u32;
        out.push(A[(n >> 18) as usize & 63] as char);
        out.push(A[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 {
            A[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if c.len() > 2 {
            A[n as usize & 63] as char
        } else {
            '='
        });
    }
}

// ---- a capture run ----

/// Times in 50 µs bins up to 25 ms (1 KB, allocated once: the run's own heap stays flat).
struct Hist {
    bins: Vec<u16>,
    max: i32,
    n: u32,
}

impl Hist {
    fn new() -> Hist {
        Hist {
            bins: vec![0; 500],
            max: 0,
            n: 0,
        }
    }
    fn push(&mut self, us: i32) {
        let i = ((us.max(0) / 50) as usize).min(499);
        self.bins[i] = self.bins[i].saturating_add(1);
        self.max = self.max.max(us);
        self.n += 1;
    }
    fn pct(&self, p: u32) -> i32 {
        if self.n == 0 {
            return -1;
        }
        if p >= 100 {
            return self.max;
        }
        let want = (self.n - 1) * p / 100;
        let mut acc = 0u32;
        for (i, &c) in self.bins.iter().enumerate() {
            acc += c as u32;
            if acc > want {
                return i as i32 * 50 + 25;
            }
        }
        self.max
    }
}

#[derive(Default)]
struct Level {
    n: u64,
    sum: i64,
    sq: i64,
    peak: i32,
}

impl Level {
    fn add(&mut self, s: i16) {
        self.n += 1;
        self.sum += s as i64;
        self.sq += (s as i32 * s as i32) as i64;
        self.peak = self.peak.max((s as i32).abs());
    }
    fn fields(&self) -> String {
        let n = self.n.max(1) as f64;
        let mean = self.sum as f64 / n;
        let rms = (self.sq as f64 / n - mean * mean).max(0.0).sqrt();
        let db = |v: f64| {
            if v > 0.0 {
                20.0 * (v / 32768.0).log10()
            } else {
                -999.0
            }
        };
        format!(
            "mean={:.1}|rms={:.1}|rms_dbfs={:.1}|peak={}|peak_dbfs={:.1}",
            mean,
            rms,
            db(rms),
            self.peak,
            db(self.peak as f64)
        )
    }
}

enum Sink {
    None,
    #[cfg(not(feature = "lean"))]
    Serial,
    /// The same lines through the USB-Serial-JTAG driver's ring (interrupt-driven, blocks).
    #[cfg(not(feature = "lean"))]
    Usj,
    #[cfg(not(feature = "lean"))]
    Tcp(TcpStream),
}

#[cfg(not(feature = "lean"))]
fn tcp_accept() -> Result<TcpStream, String> {
    let l = TcpListener::bind(("0.0.0.0", TCP_PORT)).map_err(|e| format!("bind {e}"))?;
    l.set_nonblocking(true).map_err(|e| e.to_string())?;
    log::info!("NUM|mic|tcp|listening|port={TCP_PORT}");
    let t0 = now();
    let (mut s, _) = loop {
        match l.accept() {
            Ok(x) => break x,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if now() - t0 > 60_000_000 {
                    return Err("no peer within 60 s".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Err(e) => return Err(format!("accept {e}")),
        }
    };
    s.set_nonblocking(false).map_err(|e| e.to_string())?;
    s.set_nodelay(true).map_err(|e| e.to_string())?;
    // Clock sync: the host sends 8 bytes per round ('S' + 7 of its own), the board answers with
    // its time; a 'G' ends it.
    let mut b = [0u8; 8];
    loop {
        s.read_exact(&mut b).map_err(|e| format!("sync {e}"))?;
        if b[0] == b'G' {
            break;
        }
        s.write_all(&now().to_le_bytes())
            .map_err(|e| format!("sync {e}"))?;
    }
    Ok(s)
}

fn mic(secs: u32, mode: &str, gain_db: f32, slot: &str) -> Result<(), String> {
    let adpcm = mode.ends_with("adpcm");
    let heap0 = free();
    let first = CHAN.lock().unwrap().is_none();
    let rx = i2s_open()?;
    if first {
        es7210_init(gain_db).map_err(|e| format!("es7210 {e}"))?;
        // The ES7210's state machine and the high-pass filter settle: drop 300 ms.
        let mut junk = vec![0u8; FRAMES * 4];
        for _ in 0..15 {
            i2s_read(rx, &mut junk);
        }
    } else {
        es7210_gain(gain_db).map_err(|e| format!("gain {e}"))?;
    }
    let mut sink = match mode {
        #[cfg(not(feature = "lean"))]
        "serial" | "serial-adpcm" => Sink::Serial,
        #[cfg(not(feature = "lean"))]
        "usj" | "usj-adpcm" => Sink::Usj,
        #[cfg(not(feature = "lean"))]
        "tcp" | "tcp-adpcm" => Sink::Tcp(tcp_accept()?),
        _ => Sink::None,
    };
    let mut buf = vec![0u8; FRAMES * 4];
    let mut mono = vec![0i16; FRAMES];
    let mut enc = Adpcm { pred: 0, idx: 0 };
    let mut packed: Vec<u8> = Vec::with_capacity(FRAMES * 2 + 16);
    let mut line = String::with_capacity(FRAMES * 3 + 64);
    let mut frame: Vec<u8> = Vec::with_capacity(FRAMES * 2 + 32);
    let (mut l, mut r) = (Level::default(), Level::default());
    let blocks = secs as usize * (RATE as usize / FRAMES);
    let mut work = Hist::new();
    let mut enc_us = 0i64;
    let mut send_us = Hist::new();
    let mut short = 0u32;
    let mut send_fail = 0u32;
    // Drain what waited in the DMA ring, then start counting.
    unsafe { sys::i2s_channel_disable(rx) };
    unsafe { sys::i2s_channel_enable(rx) };
    OVERRUNS.store(0, Ordering::Relaxed);
    unsafe { sys::heap_caps_monitor_local_minimum_free_size_start() };
    let heap_start = free();
    #[cfg(not(feature = "lean"))]
    let cpu0 = Cpu::snap();
    let t0 = now();
    for seq in 0..blocks {
        let got = i2s_read(rx, &mut buf);
        let t_read = now();
        if got != buf.len() {
            short += 1;
        }
        for i in 0..FRAMES {
            let a = i16::from_le_bytes([buf[4 * i], buf[4 * i + 1]]);
            let b = i16::from_le_bytes([buf[4 * i + 2], buf[4 * i + 3]]);
            l.add(a);
            r.add(b);
            mono[i] = match slot {
                "r" => b,
                "mix" => ((a as i32 + b as i32) / 2) as i16,
                _ => a,
            };
        }
        let payload: &[u8] = if slot == "st" {
            &buf[..]
        } else if adpcm {
            let t = now();
            enc.block(&mono, &mut packed);
            enc_us += now() - t;
            &packed
        } else {
            packed.clear();
            for s in &mono {
                packed.extend_from_slice(&s.to_le_bytes());
            }
            &packed
        };
        let ts = t_read - (FRAMES as i64 * 1_000_000 / RATE as i64);
        let t_send = now();
        match &mut sink {
            Sink::None => {}
            #[cfg(not(feature = "lean"))]
            Sink::Serial => {
                b64(payload, &mut line);
                let sum: u32 = payload.iter().map(|&x| x as u32).sum::<u32>() & 0xffff;
                println!(
                    "AUD|{seq}|{ts}|{}|{}|{sum}|{line}",
                    if adpcm { "a" } else { "p" },
                    payload.len()
                );
            }
            #[cfg(not(feature = "lean"))]
            Sink::Usj => {
                b64(payload, &mut line);
                let sum: u32 = payload.iter().map(|&x| x as u32).sum::<u32>() & 0xffff;
                let l = format!(
                    "AUD|{seq}|{ts}|{}|{}|{sum}|{line}\n",
                    if adpcm { "a" } else { "p" },
                    payload.len()
                );
                let n =
                    unsafe { sys::usb_serial_jtag_write_bytes(l.as_ptr().cast(), l.len(), 100) };
                if n as usize != l.len() {
                    send_fail += 1;
                }
            }
            #[cfg(not(feature = "lean"))]
            Sink::Tcp(s) => {
                frame.clear();
                frame.extend_from_slice(&((payload.len() + 11) as u16).to_le_bytes());
                frame.push(if adpcm { b'a' } else { b'p' });
                frame.extend_from_slice(&(seq as u16).to_le_bytes());
                frame.extend_from_slice(&ts.to_le_bytes());
                frame.extend_from_slice(payload);
                if s.write_all(&frame).is_err() {
                    send_fail += 1;
                }
            }
        }
        if !matches!(sink, Sink::None) {
            send_us.push((now() - t_send) as i32);
        }
        work.push((now() - t_read) as i32);
    }
    let wall = now() - t0;
    #[cfg(not(feature = "lean"))]
    let cpu = Cpu::snap().log_since(&cpu0, "mic");
    #[cfg(feature = "lean")]
    let cpu = 0;
    let heap_min = unsafe { sys::heap_caps_get_minimum_free_size(sys::MALLOC_CAP_8BIT) };
    unsafe { sys::heap_caps_monitor_local_minimum_free_size_stop() };
    #[cfg(not(feature = "lean"))]
    if let Sink::Tcp(s) = &mut sink {
        let _ = s.write_all(&[0, 0]);
        let _ = s.flush();
    }
    drop(sink);
    let pct = |h: &mut Hist, p: u32| h.pct(p);
    log::info!(
        "NUM|mic|{mode}|secs={secs}|gain_db={gain_db}|slot={slot}|blocks={blocks}|wall_ms={}|overruns={}|short={short}|send_fail={send_fail}|work_p50_us={}|work_p99_us={}|work_max_us={}|adpcm_us_per_block={}|send_p50_us={}|send_p99_us={}|send_max_us={}|cpu_busy_permille={cpu}|heap_before_run={heap0}|heap_start={heap_start}|heap_min_during={heap_min}|heap_end={}",
        wall / 1000,
        OVERRUNS.load(Ordering::Relaxed),
        pct(&mut work, 50),
        pct(&mut work, 99),
        pct(&mut work, 100),
        if adpcm { enc_us / blocks.max(1) as i64 } else { -1 },
        pct(&mut send_us, 50),
        pct(&mut send_us, 99),
        pct(&mut send_us, 100),
        free()
    );
    log::info!("NUM|mic|level|mic1|{}", l.fields());
    log::info!("NUM|mic|level|mic2|{}", r.fields());
    Ok(())
}

/// Stops the ES7210 and frees the I2S channel (`mic-off`, not wired: the restore reboots).
#[allow(dead_code)]
fn mic_off() {
    let _ = es7210_stop();
    if let Some(c) = CHAN.lock().unwrap().take() {
        unsafe {
            sys::i2s_channel_disable(c.0);
            sys::i2s_del_channel(c.0);
        }
    }
}

// ---- injected scenes (as the hub would send them; the hub never sees them) ----

#[cfg(not(feature = "lean"))]
const DEFINES: [&str; 2] = [
    r#"{"t":"define","id":"spike-a","rev":1,"status":"working","kind":"agent","since":{"$elapsed":"2026-12-08T22:00:00Z"},"elements":[{"key":"headline","type":"Headline","props":{"text":"Fixing the login redirect"}},{"key":"name","type":"Label","props":{"text":"api"}},{"key":"detail","type":"Detail","props":{"text":["cargo test",{"$elapsed":"2026-12-08T22:00:00Z"}]}}]}"#,
    r#"{"t":"define","id":"spike-b","rev":1,"status":"working","kind":"agent","since":{"$elapsed":"2026-12-08T21:30:00Z"},"elements":[{"key":"headline","type":"Headline","props":{"text":"Writing the release notes"}},{"key":"name","type":"Label","props":{"text":"docs"}},{"key":"detail","type":"Detail","props":{"text":["reading the changelog",{"$elapsed":"2026-12-08T21:30:00Z"}]}}]}"#,
];

#[cfg(not(feature = "lean"))]
fn inject(name: &str) {
    let scene = match name {
        "defs" => {
            if let Some(tx) = TX.get() {
                let tx = tx.lock().unwrap();
                for d in DEFINES {
                    let _ = tx.send(Event::Text(u32::MAX, now(), d.to_string()));
                }
            }
            return;
        }
        "focus-a" | "static" => {
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"spike-a","size":"full","length":240,"surface":"grey"}]}}"#
        }
        "focus-b" => {
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"spike-b","size":"full","length":240,"surface":"grey"}]}}"#
        }
        "split" => {
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{"widget":"spike-a","size":"half","length":119,"surface":"grey"},{"widget":"spike-b","size":"half","length":119,"surface":"grey"}]}}"#
        }
        _ => {
            log::warn!("spike: scene focus-a|split|focus-b|static");
            return;
        }
    };
    let Some(tx) = TX.get() else { return };
    let tx = tx.lock().unwrap();
    // Defined once; `scene defs` defines them again (after a sign-in dropped them).
    static DEFINED: AtomicBool = AtomicBool::new(false);
    if !DEFINED.swap(true, Ordering::AcqRel) {
        for d in DEFINES {
            let _ = tx.send(Event::Text(u32::MAX, now(), d.to_string()));
        }
    }
    let _ = tx.send(Event::Text(u32::MAX, now(), scene.to_string()));
    log::info!("NUM|spike|scene|{name}");
}
