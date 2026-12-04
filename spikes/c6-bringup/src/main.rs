//! Spike #9: ESP32-C6 bring-up. Powers the panel, inits the CO5300 over QSPI, draws a widget-like
//! Ember screen with our own band renderer, measures, then keeps animating. Numbers are logged on
//! lines starting with `NUM|` (grep them out of the serial log).

mod buttons;
mod font;
mod panel;
mod pmic;
mod render;

use esp_idf_svc::{
    eventloop::EspSystemEventLoop,
    hal::{delay::FreeRtos, i2c, peripherals::Peripherals, units::Hertz},
    nvs::EspDefaultNvsPartition,
    sys,
    io::EspIOError,
    wifi::{BlockingWifi, ClientConfiguration, Configuration, EspWifi, WifiEvent},
    ws::client::{EspWebSocketClient, EspWebSocketClientConfig, FrameType, WebSocketEvent, WebSocketEventType},
};
use std::{sync::mpsc, time::Duration};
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
const NOTICE: Rect = Rect::new(PAD, 262, W - 2 * PAD, 56);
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
fn scene(progress_permille: i32, detail: &str) -> Vec<Cmd> {
    scene_p(progress_permille, detail, "docs")
}

/// The same screen with a custom label in the orange pane (the server can change it).
fn scene_p(progress_permille: i32, detail: &str, pane: &str) -> Vec<Cmd> {
    let f32_ = &font::MEDIUM_32;
    let f88 = &font::SEMIBOLD_88;
    let fill_w = (BAR.w * progress_permille / 1000).max(BAR.h);
    let pane_text_y = PANE.y + PANE.h / 2 + 11;
    vec![
        Cmd::Text { x: PAD, y: 84, font: f32_, color: DIM, text: Str::new("fix-auth") },
        Cmd::Text { x: PAD - 3, y: 160, font: f88, color: INK, text: Str::new("Working") },
        Cmd::RoundRect { rect: BAR, r: BAR.h / 2, color: TRACK },
        Cmd::RoundRect { rect: Rect::new(BAR.x, BAR.y, fill_w, BAR.h), r: BAR.h / 2, color: INK },
        Cmd::Text { x: PAD, y: 232, font: f32_, color: DIM, text: Str::new(detail) },
        // Warm-white "notice" strip with black text: checks dark-on-light anti-aliasing next to the
        // orange one (photo: black on orange looked maroon; the blend is exact, see VERDICT.md).
        Cmd::RoundRect { rect: NOTICE, r: 20, color: INK },
        Cmd::Text { x: NOTICE.x + 24, y: NOTICE.y + NOTICE.h / 2 + 11, font: f32_, color: BG, text: Str::new("notice") },
        Cmd::Text {
            x: NOTICE.x + NOTICE.w - 24 - f32_.width("reply"),
            y: NOTICE.y + NOTICE.h / 2 + 11,
            font: f32_,
            color: BG,
            text: Str::new("reply"),
        },
        Cmd::RoundRect { rect: PANE, r: 24, color: ORANGE },
        Cmd::Text { x: PANE.x + 24, y: pane_text_y, font: f32_, color: BG, text: Str::new(pane) },
        Cmd::Text {
            x: PANE.x + PANE.w - 24 - f32_.width("asks"),
            y: pane_text_y,
            font: f32_,
            color: BG,
            text: Str::new("asks"),
        },
    ]
}

/// The phase-1 detail line: a call counter.
fn counter(calls: u32) -> String {
    format!("npm test \u{00B7} {calls} calls")
}

/// Fits received text to the detail line: only baked glyphs (ASCII and the middle dot, anything else
/// becomes '?'), at most 32 bytes (`Str`), and cut with "..." to the line's width.
fn fit_detail(text: &str) -> String {
    let f = &font::MEDIUM_32;
    let mut out = String::new();
    for c in text.chars() {
        let c = if matches!(c, ' '..='~' | '\u{00B7}') { c } else { '?' };
        let mut next = out.clone();
        next.push(c);
        if next.len() > 32 || f.width(&next) > DETAIL.w {
            while !out.is_empty() && (out.len() + 3 > 32 || f.width(&out) + f.width("...") > DETAIL.w) {
                out.pop();
            }
            out.push_str("...");
            break;
        }
        out = next;
    }
    out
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
    let list = scene(420, &counter(14));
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
            let l = scene((frames as i32 * 7) % 1000, &counter(frames as u32));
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

    // Buttons: every press is logged from the start; KEY presses reach the render loop below
    // through the same channel as the WebSocket events.
    let (tx, rx) = mpsc::channel::<WsEvent>();
    let tx_key = tx.clone();
    let tx_test = tx.clone();
    buttons::spawn(move |t| drop(tx_key.send(WsEvent::Key(t))));

    let t = r.region(&[], FULL, MAX_BAND, true);
    log::info!("NUM|clear_black_ms|{}", ms(t.total));
    // Test pattern for eyes on the board (full brightness): 2 s white, 2 s orange, then black.
    for (name, color) in [("white", rgb(0xFFFFFF)), ("orange", ORANGE)] {
        log::info!("testpattern: full screen {name}");
        r.region(&[Cmd::RoundRect { rect: FULL, r: 0, color }], FULL, MAX_BAND, true);
        FreeRtos::delay_ms(2000);
    }
    r.region(&[], FULL, MAX_BAND, true);
    FreeRtos::delay_ms(300);

    bench(&mut r);
    log_heap("after_bench");

    // Wi-Fi and the test server: credentials and the server URL are baked from the environment at
    // build time (OPENSHRIMP_WIFI_SSID / OPENSHRIMP_WIFI_PASS / OPENSHRIMP_WS_URL), kept out of the
    // repo and never logged. Without them we only start the station and scan.
    // Why does a connect attempt end? (reason codes: ESP-IDF's wifi_err_reason_t)
    let _wifi_sub = sysloop.subscribe::<WifiEvent, _>(|e| {
        if let WifiEvent::StaDisconnected(d) = e {
            log::info!("NUM|wifi_disconnected|reason={}|rssi={}", d.reason(), d.rssi());
            // The station does not rejoin by itself: ask again at once (standard ESP-IDF pattern).
            unsafe { sys::esp_wifi_connect() };
        }
    })?;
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
    // With credentials baked in the scans only diagnosed a missing network (phase 2): skip them, they
    // cost 5 s of boot. Without credentials, scan and report.
    match if has_creds { Ok(Vec::new()) } else { wifi.scan() } {
        Ok(aps) if has_creds && aps.is_empty() => {}
        Ok(aps) => {
            log::info!("NUM|wifi_scan|aps={}|ms={}", aps.len(), (now_us() - t) / 1000);
            // Never log the SSID itself: only whether ours is visible and how.
            let ours = option_env!("OPENSHRIMP_WIFI_SSID").unwrap_or("");
            match aps.iter().find(|a| a.ssid.as_str() == ours) {
                Some(a) => log::info!(
                    "wifi: configured network visible: channel {} rssi {} auth {:?}",
                    a.channel, a.signal_strength, a.auth_method
                ),
                None if has_creds => log::warn!("wifi: configured network NOT in the scan (2.4 GHz only on the C6)"),
                None => {}
            }
            if has_creds {
                // Targeted active scan for our SSID (all channels, hidden too).
                let sc = esp_idf_svc::wifi::config::ScanConfig {
                    ssid: ours.try_into().ok(),
                    show_hidden: true,
                    ..Default::default()
                };
                let found = wifi.wifi_mut().start_scan(&sc, true).and_then(|_| wifi.wifi_mut().get_scan_result());
                match found {
                    Ok(v) => {
                        log::info!("wifi: targeted scan: {} BSS with our SSID", v.len());
                        for a in &v {
                            log::info!("wifi:   channel {} rssi {} auth {:?}", a.channel, a.signal_strength, a.auth_method);
                        }
                    }
                    Err(e) => log::warn!("wifi: targeted scan failed: {e}"),
                }
            }
        }
        Err(e) => log::warn!("wifi scan failed: {e}"),
    }
    log_heap("wifi_after_scan");
    let mut t_wifi_up = None;
    if has_creds {
        // Own connect loop instead of BlockingWifi::connect (which waits 10 s per attempt): ask for the
        // association, poll every 50 ms, and ask again if nothing has happened after RETRY_US.
        let t = now_us();
        let _ = wifi.wifi_mut().connect();
        let mut t_assoc = None;
        let mut last_try = t;
        let mut tries = 1;
        loop {
            let now = now_us();
            if t_assoc.is_none() && wifi.is_connected().unwrap_or(false) {
                t_assoc = Some(now);
                log::info!("NUM|wifi_associated_ms|{}|tries={tries}", (now - t) / 1000);
            }
            if t_assoc.is_some() && wifi.is_up().unwrap_or(false) {
                t_wifi_up = Some(now);
                log::info!("NUM|wifi_connect_ms|{}|tries={tries}", (now - t) / 1000);
                break;
            }
            if now - t > 60_000_000 {
                log::warn!("wifi connect failed: no link after 60 s");
                break;
            }
            if t_assoc.is_none() && now - last_try >= WIFI_RETRY_US {
                last_try = now;
                tries += 1;
                let _ = wifi.wifi_mut().connect();
            }
            FreeRtos::delay_ms(50);
        }
        let mut ps = sys::wifi_ps_type_t_WIFI_PS_NONE;
        unsafe { sys::esp_wifi_get_ps(&mut ps) };
        log::info!("NUM|wifi_power_save|{}", ps_name(ps));
        log_heap("wifi_connected");
    }

    // WebSocket client (esp-idf-svc over the esp_websocket_client component). Its callback runs on
    // the client's own task; events reach the render loop over a channel, stamped on arrival.
    let ws_url = option_env!("OPENSHRIMP_WS_URL").filter(|_| has_creds);
    let mut ws = None;
    if let Some(url) = ws_url {
        let cfg = EspWebSocketClientConfig {
            reconnect_timeout_ms: Duration::from_millis(WS_RECONNECT_MS),
            network_timeout_ms: Duration::from_secs(5),
            ..Default::default()
        };
        let mut partial = Vec::new();
        let cb = move |ev: &Result<WebSocketEvent, EspIOError>| {
            let t = now_us();
            match ev.as_ref().map(|e| &e.event_type) {
                Ok(WebSocketEventType::Connected) => drop(tx.send(WsEvent::Connected(t))),
                Ok(WebSocketEventType::Disconnected) | Ok(WebSocketEventType::Closed) => {
                    drop(tx.send(WsEvent::Disconnected(t)))
                }
                Ok(WebSocketEventType::Text(m)) => {
                    if m.is_first() {
                        partial.clear();
                    }
                    partial.extend_from_slice(m.data());
                    if m.is_last() {
                        let s = String::from_utf8_lossy(&partial).into_owned();
                        drop(tx.send(WsEvent::Text(t, s)));
                    }
                }
                Ok(_) => {}
                Err(e) => log::warn!("ws: error event {e}"),
            }
        };
        match EspWebSocketClient::new(url, &cfg, Duration::from_secs(5), cb) {
            Ok(c) => ws = Some(c),
            Err(e) => log::warn!("ws: client start failed: {e}"),
        }
    } else {
        log::info!("ws: no OPENSHRIMP_WS_URL (or no Wi-Fi credentials) baked in, skipping");
    }

    // Steady state: the bar advances every frame (~30 fps target). The detail line shows the call
    // counter until the first message from the server, then the last received `detail` text.
    let mut detail: Option<String> = None;
    let mut calls = 14u32;
    let full = scene(0, &counter(calls));
    r.region(&full, FULL, MAX_BAND, true);
    let mut progress = 0i32;
    let mut stats = FrameStats::default();
    let mut t_count = now_us();
    let mut t_log = now_us();
    let mut t_wifi_check = now_us();
    let mut t_disconnected: Option<i64> = None;
    let mut ws_state = "down";
    let mut phase = String::from("idle");
    let mut pane_label = String::from("docs");
    let mut first_connect = true;
    let mut msg_count = 0u32;
    let mut pending: Vec<(Option<u32>, i64, i64)> = Vec::new();
    let mut dirty_detail = false;
    let mut dirty_pane = false;
    let mut rx_to_drawn: Vec<i64> = Vec::new();
    let mut next_frame = now_us();
    let mut last_frame_start = now_us();
    let t_loop_start = now_us();
    let mut screen_on = true;
    // Test aid (build with OPENSHRIMP_SCREEN_SELFTEST=1): fake two KEY presses 3 s and 6 s after the
    // loop starts, so the screen goes dark for 3 s without anybody touching the board.
    if option_env!("OPENSHRIMP_SCREEN_SELFTEST").is_some() {
        std::thread::spawn(move || {
            for _ in 0..2 {
                std::thread::sleep(Duration::from_secs(3));
                log::info!("selftest: injecting a KEY press");
                drop(tx_test.send(WsEvent::Key(now_us())));
            }
        });
    }
    loop {
        // Wait for the next frame, but wake at once for a message from the server.
        let wait = (next_frame - now_us()).max(0) as u64;
        let mut events = Vec::new();
        if let Ok(e) = rx.recv_timeout(Duration::from_micros(wait)) {
            events.push(e);
            while let Ok(e) = rx.try_recv() {
                events.push(e);
            }
        }
        for e in events {
            match e {
                WsEvent::Connected(t) => {
                    ws_state = "open";
                    match t_disconnected.take() {
                        Some(td) => log::info!("NUM|ws_reconnect_ms|{}", (t - td) / 1000),
                        None if first_connect => log::info!(
                            "NUM|ws_first_connect_ms|since_wifi_up={}",
                            t_wifi_up.map_or(-1, |u| (t - u) / 1000)
                        ),
                        None => log::info!("ws: connected"),
                    }
                    first_connect = false;
                    log_heap("ws_open");
                    if let Some(c) = ws.as_mut() {
                        if let Err(e) = c.send(FrameType::Text(false), HELLO.as_bytes()) {
                            log::warn!("ws: hello send failed: {e}");
                        }
                    }
                }
                WsEvent::Disconnected(t) => {
                    if ws_state == "open" {
                        log::info!("ws: disconnected, client reconnects every {WS_RECONNECT_MS} ms");
                        t_disconnected = Some(t);
                    }
                    ws_state = "down";
                }
                WsEvent::Key(t) => {
                    // A press during boot (test pattern, benchmarks, Wi-Fi) is stale by now.
                    if t < t_loop_start {
                        log::info!("screen: KEY pressed before the demo loop started, ignored");
                        continue;
                    }
                    let t0 = now_us();
                    if screen_on {
                        screen_on = false;
                        match r.panel.sleep() {
                            Ok(()) => log::info!("screen: off (brightness 0, display off, sleep in) in {} ms", (now_us() - t0) / 1000),
                            Err(e) => log::warn!("screen: sleep failed: {e}"),
                        }
                    } else {
                        let text = detail.clone().unwrap_or_else(|| counter(calls));
                        let res = r.panel.wake_begin().and_then(|_| {
                            // Redraw while the display is still off, then show it: no stale frame.
                            r.region(&scene(progress.min(1000), &text), FULL, MAX_BAND, true);
                            r.panel.wake_end()
                        });
                        screen_on = true;
                        next_frame = now_us();
                        match res {
                            Ok(()) => log::info!("screen: on (sleep out, redraw, display on, brightness) in {} ms", (now_us() - t0) / 1000),
                            Err(e) => log::warn!("screen: wake failed: {e}"),
                        }
                    }
                }
                WsEvent::Text(t_rx, text) => {
                    let msg: Incoming = match serde_json::from_str(&text) {
                        Ok(m) => m,
                        Err(e) => {
                            log::warn!("ws: bad message ({e})");
                            continue;
                        }
                    };
                    if let Some(ps) = msg.ps.as_deref() {
                        let mode = match ps {
                            "none" => sys::wifi_ps_type_t_WIFI_PS_NONE,
                            "max" => sys::wifi_ps_type_t_WIFI_PS_MAX_MODEM,
                            _ => sys::wifi_ps_type_t_WIFI_PS_MIN_MODEM,
                        };
                        let err = unsafe { sys::esp_wifi_set_ps(mode) };
                        log::info!("NUM|wifi_power_save_set|{}|err={err}", ps_name(mode));
                    }
                    if let Some(ph) = msg.phase {
                        if ph != phase {
                            log::info!("NUM|phase_end|{phase}|{}|{}", stats.summary(), rx_summary(&mut rx_to_drawn));
                            stats = FrameStats::default();
                            phase = ph;
                        }
                    }
                    let pane_msg = msg.pane.is_some();
                    if let Some(p) = msg.pane {
                        pane_label = fit_detail(&p).chars().take(10).collect();
                        dirty_pane = true;
                    }
                    if let Some(d) = msg.detail.as_deref() {
                        detail = Some(fit_detail(d));
                        dirty_detail = true;
                    }
                    if msg.detail.is_some() || pane_msg {
                        pending.push((msg.seq, t_rx, now_us() - t_rx));
                    }
                }
            }
        }
        // One redraw for everything that arrived since the last pass (a burst of N messages costs one
        // redraw, not N), then one ack per message. Screen off: the state is kept, nothing is drawn.
        if !pending.is_empty() {
            let mut redraw_us = 0;
            if screen_on {
                let shown = detail.clone().unwrap_or_else(|| counter(calls));
                let list = scene_p(progress.min(1000), &shown, &pane_label);
                if dirty_detail {
                    redraw_us += r.region(&list, DETAIL, MAX_BAND, true).total;
                }
                if dirty_pane {
                    redraw_us += r.region(&list, PANE_80U, MAX_BAND, true).total;
                }
            }
            dirty_detail = false;
            dirty_pane = false;
            let t_drawn = now_us();
            let (free, min, _) = heap();
            for (seq, t_rx, parse_us) in pending.drain(..) {
                msg_count += 1;
                rx_to_drawn.push(t_drawn - t_rx);
                // Per-message lines would flood the log at 5/s for minutes: keep every 10th.
                if msg_count % 10 == 1 {
                    log::info!(
                        "NUM|ws_msg|seq={}|rx_to_drawn_us={}|queue_and_parse_us={parse_us}|redraw_us={redraw_us}",
                        seq.unwrap_or(0),
                        t_drawn - t_rx
                    );
                }
                if let (Some(c), Some(seq)) = (ws.as_mut(), seq) {
                    let ack = format!(
                        "{{\"type\":\"event\",\"kind\":\"drawn\",\"seq\":{seq},\"rx_to_drawn_us\":{},\"redraw_us\":{redraw_us},\"free\":{free},\"min_free\":{min}}}",
                        t_drawn - t_rx
                    );
                    let _ = c.send(FrameType::Text(false), ack.as_bytes());
                }
            }
        }
        if now_us() < next_frame {
            continue;
        }

        let t0 = now_us();
        stats.interval(t0 - last_frame_start);
        last_frame_start = t0;
        // Screen off: no drawing (the panel is asleep), just a slow tick for Wi-Fi and the logs.
        next_frame = t0 + if screen_on { FRAME_US } else { OFF_TICK_US };
        if screen_on {
            progress = (progress + 4) % 1004;
            let text = detail.clone().unwrap_or_else(|| counter(calls));
            r.region(&scene(progress.min(1000), &text), BAR, MAX_BAND, true);
            if detail.is_none() && now_us() - t_count >= 1_000_000 {
                t_count = now_us();
                calls += 1;
                r.region(&scene(progress.min(1000), &counter(calls)), DETAIL, MAX_BAND, true);
            }
        }
        stats.busy(now_us() - t0);

        if has_creds && now_us() - t_wifi_check >= 5_000_000 {
            t_wifi_check = now_us();
            if !wifi.is_connected().unwrap_or(false) {
                log::warn!("wifi: link down, reconnecting");
                let _ = wifi.wifi_mut().connect();
            }
        }
        if now_us() - t_log >= 10_000_000 {
            let (free, min, _) = heap();
            log::info!(
                "NUM|steady|phase={phase}|{}|free={free}|min_free={min}|screen={}|wifi={}|ws={ws_state}|msgs={msg_count}|{}",
                stats.summary(),
                if screen_on { "on" } else { "off" },
                if !has_creds { "started" } else if wifi.is_connected().unwrap_or(false) { "connected" } else { "down" },
                rx_summary(&mut rx_to_drawn),
            );
            t_log = now_us();
            stats = FrameStats::default();
        }
    }
}

const FRAME_US: i64 = 33_333;
/// Loop tick while the screen is off.
const OFF_TICK_US: i64 = 250_000;
const WS_RECONNECT_MS: u64 = 1000;
/// Ask Wi-Fi for the association again if nothing happened after this long.
const WIFI_RETRY_US: i64 = 4_000_000;

fn ps_name(ps: sys::wifi_ps_type_t) -> &'static str {
    match ps {
        sys::wifi_ps_type_t_WIFI_PS_NONE => "none",
        sys::wifi_ps_type_t_WIFI_PS_MIN_MODEM => "min",
        sys::wifi_ps_type_t_WIFI_PS_MAX_MODEM => "max",
        _ => "?",
    }
}

/// `hello`, shaped like the planned device protocol (docs/architecture.md): a placeholder device
/// id, the form-factor profile, catalog version and what this firmware can do (nothing yet).
const HELLO: &str = r#"{"type":"hello","device":"spike-0000","profile":"square-240","catalog":"0","firmware":"spike-9","capabilities":{"touch":false,"audio":false,"buttons":true}}"#;

enum WsEvent {
    Connected(i64),
    Disconnected(i64),
    Text(i64, String),
    /// A debounced KEY (GPIO 10) press, with its time: toggles the screen.
    Key(i64),
}

/// What the spike understands from the server: `{"detail": "...", "seq": n}`.
#[derive(serde::Deserialize)]
struct Incoming {
    detail: Option<String>,
    seq: Option<u32>,
    /// Label of the test phase this message belongs to; frame stats are cut at every change.
    phase: Option<String>,
    /// Text for the orange pane: redraws the 80-unit pane (full width) instead of the detail line.
    pane: Option<String>,
    /// Wi-Fi power save: "none", "min" or "max".
    ps: Option<String>,
}

/// Message receipt to redrawn-and-flushed, p50 / p95 / max over the window (and clears it).
fn rx_summary(v: &mut Vec<i64>) -> String {
    if v.is_empty() {
        return "rx_n=0".into();
    }
    v.sort_unstable();
    let out = format!("rx_n={}|rx_to_drawn_us_p50={}|p95={}|max={}", v.len(), v[(v.len() - 1) / 2], v[(v.len() - 1) * 95 / 100], v[v.len() - 1]);
    v.clear();
    out
}

/// Frame interval (start to start, target 33.3 ms) and busy time per frame, over a log period.
#[derive(Default)]
struct FrameStats {
    intervals: Vec<i64>,
    busy_sum: i64,
    busy_max: i64,
}

impl FrameStats {
    fn interval(&mut self, us: i64) {
        self.intervals.push(us);
    }
    fn busy(&mut self, us: i64) {
        self.busy_sum += us;
        self.busy_max = self.busy_max.max(us);
    }
    fn summary(&mut self) -> String {
        let v = &mut self.intervals;
        if v.is_empty() {
            return "frames=0".into();
        }
        v.sort_unstable();
        let pct = |p: usize| v[(v.len() - 1) * p / 100];
        let late = v.iter().filter(|&&x| x > FRAME_US + 5_000).count();
        format!(
            "frames={}|interval_us_p50={}|p95={}|p99={}|max={}|late_over_38ms={late}|busy_avg_us={}|busy_max_us={}",
            v.len(),
            pct(50),
            pct(95),
            pct(99),
            v[v.len() - 1],
            self.busy_sum / v.len() as i64,
            self.busy_max
        )
    }
}
