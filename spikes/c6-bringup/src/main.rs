//! Spike #22 on top of #9: scaled glyphs in motion. Boots as before (panel, test pattern), runs the
//! scaled-blit benchmarks if built with OPENSHRIMP_BENCH=1, connects to the test server if the
//! OPENSHRIMP_* variables were baked in, then cycles the morph demo (`demo.rs`) for as long as the
//! board is on. Numbers are logged on lines starting with `NUM|` (grep them out of the serial log).

mod buttons;
mod demo;
mod font;
mod panel;
mod pmic;
mod render;
mod scaled;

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
use buttons::ButtonEvent;
use demo::{BG, FULL, ORANGE};
use render::{heapless_str::Str, rgb, Band, Cmd, Rect};
use scaled::{Family, Filter};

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

/// Width available to the received detail text (it is drawn at 24 px in a pane).
const DETAIL_W: i32 = 360;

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
        if next.len() > 32 || f.width(&next) > DETAIL_W {
            while !out.is_empty() && (out.len() + 3 > 32 || f.width(&out) + f.width("...") > DETAIL_W) {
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

const FILTERS: [(&str, Filter); 4] = [
    ("nn_larger", Filter::NnLarger),
    ("bilin_larger", Filter::BilinLarger),
    ("bilin_nearest", Filter::BilinNearest),
    ("blend", Filter::Blend),
];

fn bench_row(r: &mut Renderer, what: &str, filt: &str, list: &[Cmd], area: Rect, runs: i64) {
    let s = r.avg(list, area, MAX_BAND, false, runs);
    let p = r.avg(list, area, MAX_BAND, true, runs);
    log::info!(
        "NUM|scaled|{what}|{filt}|{}x{}|render_ms={}|serial_total_ms={}|pipelined_ms={}",
        area.w, area.h, ms(s.render), ms(s.total), ms(p.total)
    );
}

/// Scaled-blit costs: a text line, a big value, an 80-unit pane, four panes (the full screen) and the
/// demo's own frame; each crisp (at rest, baked sizes) against every filter mid-morph.
fn bench(r: &mut Renderer) {
    log::info!("NUM|qspi_clock_hz|{}", r.panel.pclk_hz);
    let mut total = 0;
    for (name, f) in [
        ("MEDIUM_20", &font::MEDIUM_20), ("MEDIUM_24", &font::MEDIUM_24), ("MEDIUM_32", &font::MEDIUM_32),
        ("SEMIBOLD_40", &font::SEMIBOLD_40), ("SEMIBOLD_56", &font::SEMIBOLD_56), ("SEMIBOLD_88", &font::SEMIBOLD_88),
    ] {
        log::info!("NUM|font_bytes|{name}|{}", f.bitmap.len());
        total += f.bitmap.len();
    }
    for (name, i) in [("SHRIMP_48", &font::SHRIMP_48), ("SHRIMP_96", &font::SHRIMP_96)] {
        log::info!("NUM|font_bytes|{name}|{}", i.bitmap.len());
        total += i.bitmap.len();
    }
    log::info!("NUM|font_bytes|total|{total}");

    // Text line, 360x44: "npm test · 14 calls", crisp 32 px against 27.3 px at a sub-pixel position
    // (and 32 px at a sub-pixel position, which isolates the cost of the scaled path itself).
    let line_area = Rect::new(60, 200, 360, 44);
    let txt = "npm test \u{00B7} 14 calls";
    let crisp = [Cmd::Text { x: 60, y: 232, font: &font::MEDIUM_32, color: demo::INK, text: Str::new(txt) }];
    bench_row(r, "line", "crisp", &crisp, line_area, 20);
    for (name, f) in FILTERS {
        for (tag, size16) in [("27.3px", 27 * 16 + 5), ("32px_subpixel", 32 * 16)] {
            let l = [Cmd::Run { x: (60 << 8) + 100, y: (232 << 8) + 77, size16, fam: Family::Text(&font::MEDIUM), filter: f, color: demo::INK, op: 256, text: Str::new(txt) }];
            bench_row(r, &format!("line_{tag}"), name, &l, line_area, 20);
        }
    }
    // Faded line (opacity 50 %), bilinear larger.
    let l = [Cmd::Run { x: (60 << 8) + 100, y: (232 << 8) + 77, size16: 27 * 16 + 5, fam: Family::Text(&font::MEDIUM), filter: Filter::BilinLarger, color: demo::INK, op: 128, text: Str::new(txt) }];
    bench_row(r, "line_27.3px_fade50", "bilin_larger", &l, line_area, 20);

    // Big value, 400x110: "Working" crisp 88 px against 72.4 px.
    let val_area = Rect::new(40, 80, 400, 110);
    let crisp = [Cmd::Text { x: 40, y: 170, font: &font::SEMIBOLD_88, color: demo::INK, text: Str::new("Working") }];
    bench_row(r, "value", "crisp", &crisp, val_area, 10);
    for (name, f) in FILTERS {
        let l = [Cmd::Run { x: (40 << 8) + 90, y: (170 << 8) + 50, size16: 72 * 16 + 6, fam: Family::Text(&font::SEMIBOLD), filter: f, color: demo::INK, op: 256, text: Str::new("Working") }];
        bench_row(r, "value_72.4px", name, &l, val_area, 10);
    }

    // Pane of 80 units (480x160): label, value, shrimp, bar, extra line, all morphing.
    let pane_area = Rect::new(0, 300, 480, 160);
    for (tag, t) in [("rest", 0u32), ("e0.5", 32768), ("e0.9", 58982)] {
        let mut l = Vec::new();
        demo::pane(&mut l, pane_area, &demo::BENCH_160, t, Filter::BilinLarger, "");
        if t == 0 {
            bench_row(r, "pane80", "crisp", &l, pane_area, 10);
            continue;
        }
        for (name, f) in FILTERS {
            let mut l = Vec::new();
            demo::pane(&mut l, pane_area, &demo::BENCH_160, t, f, "");
            bench_row(r, &format!("pane80_{tag}"), name, &l, pane_area, 10);
        }
    }
    // Four panes of 120 px, all morphing, the whole screen.
    for (tag, t) in [("rest", 0u32), ("e0.5", 32768), ("e0.9", 58982)] {
        for (name, f) in if t == 0 { &FILTERS[1..2] } else { &FILTERS[..] } {
            let mut l = Vec::new();
            for i in 0..4 {
                demo::pane(&mut l, Rect::new(0, i * 120, 480, 120), &demo::BENCH_120, t, *f, "");
            }
            bench_row(r, &format!("full4_{tag}"), if t == 0 { "crisp" } else { name }, &l, FULL, 5);
        }
    }
    // The demo's own frame (two panes + caption, 480x424 region), mid-move and at rest.
    for (tag, s) in [("rest", 0u32), ("s0.5", 32768), ("s0.9", 58982)] {
        for (name, f) in [("snap", Filter::Snap), ("nn_larger", Filter::NnLarger), ("bilin_larger", Filter::BilinLarger), ("bilin_nearest", Filter::BilinNearest), ("blend", Filter::Blend)] {
            if s == 0 && name != "snap" {
                continue;
            }
            let v = demo::View { filter: f, s, moving: s != 0 };
            let l = demo::screen(2, &v, false, "npm test");
            bench_row(r, &format!("demo_frame_{tag}"), name, &l, demo::PANES_AREA, 5);
        }
    }
    // Throughput check of the scaled path in isolation: shrimp 96 -> 70 px, as fast as it goes.
    for (name, f) in FILTERS {
        let l = [Cmd::Icon { x: 100 << 8, y: 100 << 8, size16: 70 * 16, fam: Family::Icon(&font::SHRIMP), filter: f, color: demo::ORANGE, op: 256 }];
        bench_row(r, "icon_70px", name, &l, Rect::new(90, 90, 100, 100), 20);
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
    buttons::spawn(move |e, t| drop(tx_key.send(WsEvent::Btn(e, t))));

    let t = r.region(&[], FULL, MAX_BAND, true);
    log::info!("NUM|clear_black_ms|{}", ms(t.total));
    // Test pattern for eyes on the board (full brightness): 2 s white, 2 s orange, then black.
    for (name, color) in [("white", rgb(0xFFFFFF)), ("orange", ORANGE)] {
        log::info!("testpattern: full screen {name}");
        r.region(&[Cmd::RoundRect { rect: FULL, r: 0, color }], FULL, MAX_BAND, true);
        FreeRtos::delay_ms(800);
    }
    r.region(&[], FULL, MAX_BAND, true);
    FreeRtos::delay_ms(300);

    if option_env!("OPENSHRIMP_BENCH").is_some() {
        bench(&mut r);
        log_heap("after_bench");
    }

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
    let mut t_wifi_up = None;
    // Without baked credentials the radio is never started: the demo does not need the link.
    if has_creds {
        wifi.set_configuration(&Configuration::Client(cc))?;
        let t = now_us();
        wifi.start()?;
        log::info!("NUM|wifi_start_ms|{}", (now_us() - t) / 1000);
        log_heap("wifi_started");
    }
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

    // The demo: cycles through demo::PARTS for as long as the board is on. KEY short = next part,
    // BOOT = pause / resume, KEY long = screen off / on. Frames are drawn only when the picture
    // changes (a move, a message, a button), at 30 fps while something moves.
    let mut detail: Option<String> = None;
    let mut part = 0usize;
    let mut part_t0 = now_us();
    let mut frozen_since: Option<i64> = None;
    let mut paused = false;
    let mut screen_on = true;
    let mut dirty_full = true;
    let mut dirty = true;
    let mut last_view: Option<demo::View> = None;
    let mut prev_moving_start: Option<i64> = None;
    let mut mstats = MorphStats::default();
    let mut t_log = now_us();
    let mut t_wifi_check = now_us();
    let mut t_disconnected: Option<i64> = None;
    let mut ws_state = "down";
    let mut first_connect = true;
    let mut msg_count = 0u32;
    let mut pending: Vec<(Option<u32>, i64, i64)> = Vec::new();
    let mut rx_to_drawn: Vec<i64> = Vec::new();
    let mut next_frame = now_us();
    let t_loop_start = now_us();
    log::info!("demo: part 1/{}: {}", demo::PARTS.len(), demo::PARTS[0].name);
    // Test aid (build with OPENSHRIMP_DEMO_SELFTEST=1): fake presses, so the button paths run without
    // anybody touching the board: pause at 40 s, resume at 46 s, next part at 50 s, screen off/on at 54/57 s.
    if option_env!("OPENSHRIMP_DEMO_SELFTEST").is_some() {
        std::thread::spawn(move || {
            for (wait, ev) in [(40, ButtonEvent::Boot), (6, ButtonEvent::Boot), (4, ButtonEvent::KeyShort), (4, ButtonEvent::KeyLong), (3, ButtonEvent::KeyLong)] {
                std::thread::sleep(Duration::from_secs(wait));
                log::info!("selftest: injecting a button event");
                drop(tx_test.send(WsEvent::Btn(ev, now_us())));
            }
        });
    }
    loop {
        // Wait for the next frame, but wake at once for a message or a button.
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
                WsEvent::Btn(b, t) => {
                    // A press during boot (test pattern, benchmarks, Wi-Fi) is stale by now.
                    if t < t_loop_start {
                        log::info!("buttons: pressed before the demo loop started, ignored");
                        continue;
                    }
                    match b {
                        ButtonEvent::KeyShort if screen_on => {
                            mstats.flush(demo::PARTS[part].name);
                            part = (part + 1) % demo::PARTS.len();
                            part_t0 = now_us();
                            if paused {
                                frozen_since = Some(part_t0);
                            }
                            last_view = None;
                            dirty_full = true;
                            log::info!("demo: part {}/{}: {}", part + 1, demo::PARTS.len(), demo::PARTS[part].name);
                        }
                        ButtonEvent::Boot if screen_on => {
                            paused = !paused;
                            dirty_full = true;
                            log::info!("demo: {}", if paused { "paused" } else { "resumed" });
                        }
                        ButtonEvent::KeyLong => {
                            let t0 = now_us();
                            if screen_on {
                                screen_on = false;
                                match r.panel.sleep() {
                                    Ok(()) => log::info!("screen: off in {} ms", (now_us() - t0) / 1000),
                                    Err(e) => log::warn!("screen: sleep failed: {e}"),
                                }
                            } else {
                                let v = demo::view(&demo::PARTS[part], (frozen_since.unwrap_or(t0) - part_t0) / 1000);
                                let text = detail.clone().unwrap_or_else(|| counter(14));
                                let res = r.panel.wake_begin().and_then(|_| {
                                    r.region(&demo::screen(part, &v, paused, &text), FULL, MAX_BAND, true);
                                    r.panel.wake_end()
                                });
                                screen_on = true;
                                last_view = Some(v);
                                next_frame = now_us();
                                match res {
                                    Ok(()) => log::info!("screen: on in {} ms", (now_us() - t0) / 1000),
                                    Err(e) => log::warn!("screen: wake failed: {e}"),
                                }
                            }
                        }
                        _ => {}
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
                    if let Some(d) = msg.detail.as_deref() {
                        detail = Some(fit_detail(d));
                        dirty = true;
                        pending.push((msg.seq, t_rx, now_us() - t_rx));
                    }
                }
            }
        }
        if now_us() < next_frame {
            continue;
        }
        let t0 = now_us();
        // Absolute schedule (the wait rounds up to whole milliseconds; a fixed offset from the wake-up
        // would drift to ~35 ms), resynchronised when a frame ran long.
        next_frame = (next_frame + FRAME_US).max(t0);

        // The demo clock: stopped while paused or while the screen is off.
        let frozen = paused || !screen_on;
        match (frozen, frozen_since) {
            (true, None) => frozen_since = Some(t0),
            (false, Some(f)) => {
                part_t0 += t0 - f;
                frozen_since = None;
            }
            _ => {}
        }
        let mut el_ms = (frozen_since.unwrap_or(t0) - part_t0) / 1000;
        if !frozen && el_ms >= demo::PARTS[part].ms {
            mstats.flush(demo::PARTS[part].name);
            part = (part + 1) % demo::PARTS.len();
            part_t0 = t0;
            el_ms = 0;
            dirty_full = true;
            log::info!("demo: part {}/{}: {}", part + 1, demo::PARTS.len(), demo::PARTS[part].name);
        }
        let v = demo::view(&demo::PARTS[part], el_ms);
        let mut redraw_us = 0;
        if screen_on && (dirty || dirty_full || last_view != Some(v)) {
            let text = detail.clone().unwrap_or_else(|| counter(14));
            let list = demo::screen(part, &v, paused, &text);
            let area = if dirty_full { FULL } else { demo::PANES_AREA };
            r.region(&list, area, MAX_BAND, true);
            let t1 = now_us();
            redraw_us = t1 - t0;
            if v.moving {
                if let Some(prev) = prev_moving_start {
                    mstats.frame(t0 - prev, redraw_us);
                }
                prev_moving_start = Some(t0);
            } else {
                prev_moving_start = None;
            }
            last_view = Some(v);
            dirty = false;
            dirty_full = false;
        }
        // One ack per message, after the redraw that shows it.
        if !pending.is_empty() {
            let t_drawn = now_us();
            let (free, min, _) = heap();
            for (seq, t_rx, parse_us) in pending.drain(..) {
                msg_count += 1;
                rx_to_drawn.push(t_drawn - t_rx);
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
                "NUM|steady|part={}|free={free}|min_free={min}|screen={}|paused={paused}|wifi={}|ws={ws_state}|msgs={msg_count}|{}",
                part + 1,
                if screen_on { "on" } else { "off" },
                if !has_creds { "off" } else if wifi.is_connected().unwrap_or(false) { "connected" } else { "down" },
                rx_summary(&mut rx_to_drawn),
            );
            t_log = now_us();
        }
    }
}

/// Frame intervals (start to start, target 33.3 ms) and busy times (render + wire) of the frames of
/// one part that were drawn while something moved. Logged raw at the end of the part (in chunks, so
/// the log lines stay short); percentiles are computed from them afterwards.
#[derive(Default)]
struct MorphStats {
    intervals: Vec<i64>,
    busy: Vec<i64>,
}

impl MorphStats {
    fn frame(&mut self, interval_us: i64, busy_us: i64) {
        self.intervals.push(interval_us);
        self.busy.push(busy_us);
    }
    fn flush(&mut self, name: &str) {
        for (tag, v) in [("iv", &self.intervals), ("busy", &self.busy)] {
            for chunk in v.chunks(24) {
                let s: Vec<String> = chunk.iter().map(|x| x.to_string()).collect();
                log::info!("NUM|morph_{tag}_us|{}|{}", name.split_whitespace().next().unwrap_or("?"), s.join(","));
            }
        }
        if !self.intervals.is_empty() {
            log::info!("NUM|morph_end|{}|frames={}", name.split_whitespace().next().unwrap_or("?"), self.intervals.len());
        }
        self.intervals.clear();
        self.busy.clear();
    }
}

const FRAME_US: i64 = 33_333;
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
    /// A button event (KEY short / long, BOOT) with its time.
    Btn(ButtonEvent, i64),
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

