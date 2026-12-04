//! Spike #9: ESP32-C6 bring-up. Powers the panel, inits the CO5300 over QSPI, draws a widget-like
//! Ember screen with our own band renderer, measures, then keeps animating. Numbers are logged on
//! lines starting with `NUM|` (grep them out of the serial log).

mod font;
mod panel;
mod pmic;
mod render;

use esp_idf_svc::{
    eventloop::EspSystemEventLoop,
    hal::{delay::FreeRtos, i2c, peripherals::Peripherals, units::Hertz},
    nvs::EspDefaultNvsPartition,
    sys,
    wifi::{BlockingWifi, ClientConfiguration, Configuration, EspWifi},
};
use panel::{Panel, H, W};
use render::{heapless_str::Str, rgb, Band, Cmd, Rect};

// Ember tokens (docs/design/README.md).
const BG: u16 = rgb(0x000000);
const DIM: u16 = rgb(0x8A8580);
const INK: u16 = rgb(0xF4EFE8);
const TRACK: u16 = rgb(0x2A2826);
const ORANGE: u16 = rgb(0xFF6A3D);

/// QSPI clock: Waveshare's demo value. The pins go through the GPIO matrix (not the IOMUX pins).
/// Override at build time with OPENSHRIMP_PCLK_MHZ (timing experiments only).
const PCLK_HZ: u32 = match option_env!("OPENSHRIMP_PCLK_MHZ") {
    Some(s) => parse_u32(s) * 1_000_000,
    None => 40_000_000,
};

const fn parse_u32(s: &str) -> u32 {
    let b = s.as_bytes();
    let mut i = 0;
    let mut v = 0;
    while i < b.len() {
        v = v * 10 + (b[i] - b'0') as u32;
        i += 1;
    }
    v
}
const MAX_BAND: i32 = 60;

// Layout at 2x design units: 30u content padding = 60 px.
const PAD: i32 = 60;
const BAR: Rect = Rect::new(PAD, 184, W - 2 * PAD, 8);
const DETAIL: Rect = Rect::new(PAD, 200, W - 2 * PAD, 44);
const PANE: Rect = Rect::new(PAD, 336, W - 2 * PAD, 80);
const PANE_80U: Rect = Rect::new(0, 300, W, 160);
const FULL: Rect = Rect::new(0, 0, W, H);

fn now_us() -> i64 {
    unsafe { sys::esp_timer_get_time() }
}

fn heap() -> (u32, u32, usize) {
    unsafe {
        (
            sys::esp_get_free_heap_size(),
            sys::esp_get_minimum_free_heap_size(),
            sys::heap_caps_get_largest_free_block(sys::MALLOC_CAP_DMA | sys::MALLOC_CAP_INTERNAL),
        )
    }
}

fn log_heap(tag: &str) {
    let (free, min, largest) = heap();
    log::info!("NUM|heap|{tag}|free={free}|min_free={min}|largest_dma_block={largest}");
}

/// The widget-like screen: label, value, progress bar, a detail counter and an orange strip.
fn scene(progress_permille: i32, calls: u32) -> Vec<Cmd> {
    let f32_ = &font::MEDIUM_32;
    let f88 = &font::SEMIBOLD_88;
    let fill_w = (BAR.w * progress_permille / 1000).max(BAR.h);
    let mut s = String::new();
    use std::fmt::Write;
    let _ = write!(s, "npm test \u{00B7} {calls} calls");
    let pane_text_y = PANE.y + PANE.h / 2 + 11;
    vec![
        Cmd::Text { x: PAD, y: 84, font: f32_, color: DIM, text: Str::new("fix-auth") },
        Cmd::Text { x: PAD - 3, y: 160, font: f88, color: INK, text: Str::new("Working") },
        Cmd::RoundRect { rect: BAR, r: BAR.h / 2, color: TRACK },
        Cmd::RoundRect { rect: Rect::new(BAR.x, BAR.y, fill_w, BAR.h), r: BAR.h / 2, color: INK },
        Cmd::Text { x: PAD, y: 232, font: f32_, color: DIM, text: Str::new(&s) },
        Cmd::RoundRect { rect: PANE, r: 24, color: ORANGE },
        Cmd::Text { x: PANE.x + 24, y: pane_text_y, font: f32_, color: BG, text: Str::new("docs") },
        Cmd::Text {
            x: PANE.x + PANE.w - 24 - f32_.width("asks"),
            y: pane_text_y,
            font: f32_,
            color: BG,
            text: Str::new("asks"),
        },
    ]
}

#[derive(Default, Clone, Copy)]
struct Timing {
    render: i64,
    xfer: i64,
    total: i64,
}

struct Renderer {
    panel: Panel,
    bufs: [*mut u16; 2],
    flip: usize,
}

impl Renderer {
    /// Draws `area` of the display list band by band. Serial: render, push, wait (gives the
    /// render/transfer split). Pipelined: render band n+1 while band n is on the wire.
    fn region(&mut self, list: &[Cmd], area: Rect, band_h: i32, pipelined: bool) -> Timing {
        let t_start = now_us();
        let mut t = Timing::default();
        let mut y = area.y;
        while y < area.y + area.h {
            let h = band_h.min(area.y + area.h - y);
            let n = (area.w * h) as usize;
            // Safety: buffer `flip` was last handed to DMA two pushes ago; the previous push's window
            // command already waited for that transfer to finish.
            let px = unsafe { core::slice::from_raw_parts_mut(self.bufs[self.flip], n) };
            self.flip ^= 1;
            let t0 = now_us();
            let mut band = Band { area: Rect::new(area.x, y, area.w, h), px };
            band.clear(BG);
            band.draw(list);
            let t1 = now_us();
            t.render += t1 - t0;
            self.panel.push(area.x, y, area.w, h, band.px).expect("push");
            if !pipelined {
                self.panel.wait_idle();
            }
            t.xfer += now_us() - t1;
            y += h;
        }
        self.panel.wait_idle();
        t.total = now_us() - t_start;
        t
    }

    fn avg(&mut self, list: &[Cmd], area: Rect, band_h: i32, pipelined: bool, runs: i64) -> Timing {
        let mut s = Timing::default();
        for _ in 0..runs {
            let t = self.region(list, area, band_h, pipelined);
            s.render += t.render;
            s.xfer += t.xfer;
            s.total += t.total;
        }
        Timing { render: s.render / runs, xfer: s.xfer / runs, total: s.total / runs }
    }
}

fn ms(us: i64) -> String {
    format!("{}.{:02}", us / 1000, (us % 1000) / 10)
}

fn bench(r: &mut Renderer) {
    let list = scene(420, 14);
    log::info!("NUM|qspi_clock_hz|{}", r.panel.pclk_hz);
    log::info!("NUM|full|band_h|band_buf_bytes_x2|serial_render_ms|serial_xfer_ms|serial_total_ms|pipelined_total_ms|pipelined_fps");
    for band_h in [8, 16, 32, 48, 60] {
        let s = r.avg(&list, FULL, band_h, false, 3);
        let p = r.avg(&list, FULL, band_h, true, 3);
        log::info!(
            "NUM|full|{band_h}|{}|{}|{}|{}|{}|{}",
            2 * W * band_h * 2,
            ms(s.render),
            ms(s.xfer),
            ms(s.total),
            ms(p.total),
            1_000_000 / p.total.max(1)
        );
    }
    log::info!("NUM|partial|region|w|h|serial_render_ms|serial_xfer_ms|serial_total_ms|pipelined_total_ms");
    for (name, area) in [("pane_80u_fullwidth", PANE_80U), ("pane_strip", PANE), ("detail_text", DETAIL), ("bar", BAR)] {
        let s = r.avg(&list, area, MAX_BAND, false, 5);
        let p = r.avg(&list, area, MAX_BAND, true, 5);
        log::info!("NUM|partial|{name}|{}|{}|{}|{}|{}|{}", area.w, area.h, ms(s.render), ms(s.xfer), ms(s.total), ms(p.total));
    }
    // Animated small region: the progress bar, as fast as it goes for 2 s.
    for (name, area) in [("bar", BAR), ("detail_text", DETAIL)] {
        let t0 = now_us();
        let mut frames = 0i64;
        while now_us() - t0 < 2_000_000 {
            let l = scene((frames as i32 * 7) % 1000, frames as u32);
            r.region(&l, area, MAX_BAND, true);
            frames += 1;
        }
        let dt = now_us() - t0;
        log::info!("NUM|anim|{name}|frames={frames}|fps={}|us_per_frame={}", frames * 1_000_000 / dt, dt / frames);
    }
}

fn main() -> anyhow::Result<()> {
    sys::link_patches();
    esp_idf_svc::log::EspLogger::initialize_default();
    log::info!("c6-bringup: spike #9, ESP-IDF {}", unsafe {
        core::ffi::CStr::from_ptr(sys::esp_get_idf_version()).to_str().unwrap_or("?")
    });
    log_heap("boot");

    let p = Peripherals::take()?;
    let sysloop = EspSystemEventLoop::take()?;
    let nvs = EspDefaultNvsPartition::take()?;

    let i2c_cfg = i2c::I2cConfig::new().baudrate(Hertz(100_000));
    let mut pmic = pmic::Pmic::new(i2c::I2cDriver::new(p.i2c0, p.pins.gpio8, p.pins.gpio7, &i2c_cfg)?);
    pmic.init()?;

    let max_bytes = (W * MAX_BAND * 2) as usize;
    let mut panel = Panel::new(PCLK_HZ, max_bytes)?;
    pmic.panel_power_cycle()?;
    // Read-back check: the power-mode register should go from "sleep in" (0x08) after the power
    // cycle to 0x9C (booster on, sleep out, normal mode, display on) after the init sequence.
    let regs = [(0x0Au8, "RDDPM"), (0x0C, "RDDCOLMOD"), (0x0B, "RDDMADCTL"), (0xDA, "RDID1"), (0xDB, "RDID2"), (0xDC, "RDID3")];
    let mut read_all = |panel: &mut Panel, when: &str, sio: bool| {
        if panel.reopen(sio, 5_000_000).is_err() {
            return;
        }
        for (cmd, name) in regs {
            let mut b = [0u8; 1];
            match panel.read(cmd, &mut b) {
                Ok(()) => log::info!("NUM|panel_read|{when}|{}|0x{cmd:02X}|{name}|0x{:02X}", if sio { "d0" } else { "d1" }, b[0]),
                Err(e) => log::warn!("panel: read 0x{cmd:02X} ({name}) failed: {e}"),
            }
        }
        let _ = panel.reopen(false, PCLK_HZ);
    };
    read_all(&mut panel, "before_init", true);
    read_all(&mut panel, "before_init", false);
    let t = now_us();
    panel.init()?;
    log::info!("panel: init sequence sent in {} ms", (now_us() - t) / 1000);
    read_all(&mut panel, "after_init", true);
    read_all(&mut panel, "after_init", false);

    let bufs = [0, 1].map(|_| unsafe {
        sys::heap_caps_malloc(max_bytes, sys::MALLOC_CAP_DMA | sys::MALLOC_CAP_INTERNAL) as *mut u16
    });
    assert!(!bufs[0].is_null() && !bufs[1].is_null(), "band buffers");
    log_heap("after_band_buffers");
    let mut r = Renderer { panel, bufs, flip: 0 };

    let t = r.region(&[], FULL, MAX_BAND, true);
    log::info!("NUM|clear_black_ms|{}", ms(t.total));
    FreeRtos::delay_ms(300);

    bench(&mut r);
    log_heap("after_bench");

    // Wi-Fi: phase 2 connects with credentials baked from the environment at build time
    // (OPENSHRIMP_WIFI_SSID / OPENSHRIMP_WIFI_PASS, kept out of the repo). Without them we only
    // start the station and scan, to see the heap with the radio up.
    let mut wifi = BlockingWifi::wrap(EspWifi::new(p.modem, sysloop.clone(), Some(nvs))?, sysloop)?;
    let mut cc = ClientConfiguration::default();
    if let (Some(ssid), Some(pass)) = (option_env!("OPENSHRIMP_WIFI_SSID"), option_env!("OPENSHRIMP_WIFI_PASS")) {
        cc.ssid = ssid.try_into().unwrap_or_default();
        cc.password = pass.try_into().unwrap_or_default();
    }
    let has_creds = !cc.ssid.is_empty();
    wifi.set_configuration(&Configuration::Client(cc))?;
    let t = now_us();
    wifi.start()?;
    log::info!("NUM|wifi_start_ms|{}", (now_us() - t) / 1000);
    log_heap("wifi_started");
    let t = now_us();
    match wifi.scan() {
        Ok(aps) => log::info!("NUM|wifi_scan|aps={}|ms={}", aps.len(), (now_us() - t) / 1000),
        Err(e) => log::warn!("wifi scan failed: {e}"),
    }
    log_heap("wifi_after_scan");
    if has_creds {
        let t = now_us();
        match wifi.connect().and_then(|_| wifi.wait_netif_up()) {
            Ok(()) => log::info!("NUM|wifi_connect_ms|{}", (now_us() - t) / 1000),
            Err(e) => log::warn!("wifi connect failed: {e}"),
        }
        log_heap("wifi_connected");
    }

    // Steady state: the bar advances every frame (~30 fps target), the call counter once a second.
    let full = scene(0, 0);
    r.region(&full, FULL, MAX_BAND, true);
    let (mut progress, mut calls) = (0i32, 14u32);
    let (mut frames, mut busy_us) = (0i64, 0i64);
    let mut t_count = now_us();
    let mut t_log = now_us();
    loop {
        let t0 = now_us();
        progress = (progress + 4) % 1004;
        let mut list = scene(progress.min(1000), calls);
        r.region(&list, BAR, MAX_BAND, true);
        if now_us() - t_count >= 1_000_000 {
            t_count = now_us();
            calls += 1;
            list = scene(progress.min(1000), calls);
            r.region(&list, DETAIL, MAX_BAND, true);
        }
        frames += 1;
        busy_us += now_us() - t0;
        if now_us() - t_log >= 10_000_000 {
            let (free, min, _) = heap();
            log::info!(
                "NUM|steady|frames={frames}|avg_frame_busy_us={}|free={free}|min_free={min}|wifi={}",
                busy_us / frames.max(1),
                if has_creds { "connected" } else { "started" }
            );
            t_log = now_us();
            frames = 0;
            busy_us = 0;
        }
        let spent = ((now_us() - t0) / 1000) as u32;
        FreeRtos::delay_ms(33u32.saturating_sub(spent).max(1));
    }
}
