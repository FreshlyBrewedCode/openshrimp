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
/// Width of the morph's column strips in the edge group (see `Renderer::morph_frame`).
const MORPH_STRIP: i32 = 96;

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

/// The band memory: one DMA-capable block of NSLOTS slots of SLOT_ROWS rows. Plain (as fast as
/// possible) frames use bands of 60 rows = 3 slots; paced frames use bands of 20 rows = 1 slot and
/// render ahead into the ring (see `Renderer::frame`).
const SLOT_ROWS: i32 = 20;
const NSLOTS: usize = 12;
const SLOT_PX: usize = 480 * SLOT_ROWS as usize;
/// Dirty tracking: a hash per row and 32-px chunk of the last frame sent.
const NC: usize = 15;

struct Renderer {
    panel: Panel,
    bufs: [*mut u16; 2],
    flip: usize,
    big: *mut u16,
    hashes: Vec<u32>,
    hash_valid: bool,
    /// Paced frames: CPU µs per band in recent frames (decaying maximum) and the cost of one push.
    prof: Vec<i64>,
    push_avg_us: i64,
    /// Edge writer: where the edge was drawn last (1/256 px) and with what ramp length; the morph:
    /// the split position last drawn. None = the picture on the panel is not known (redraw fully).
    edge_prev: Option<(i32, i32)>,
    prev_s: Option<u32>,
}

/// What one tearing-group frame cost, all in µs (times are from the start of the frame).
#[derive(Default, Clone, Copy)]
struct FrameStat {
    render: i64,
    hash: i64,
    /// First pixel push started / the last one left the wire: the time the panel's frame memory was
    /// being changed.
    w_start: i64,
    w_end: i64,
    rows: i32,
    bytes: usize,
    /// Paced writes: bands that started more than 300 µs after their slot in the schedule, and the
    /// largest such delay.
    late_bands: i32,
    max_late: i64,
    /// CPU time spent in push calls.
    push: i64,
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

    /// Hash the rows of a rendered band against the last frame sent; returns the window (x, y, w, h)
    /// to send (even-aligned, 32-px columns) or None if nothing changed. `force`: send all of it.
    fn diff_band(&mut self, y: i32, h: i32, px: &[u16], force: bool) -> Option<(i32, i32, i32, i32)> {
        let words = unsafe { core::slice::from_raw_parts(px.as_ptr() as *const u32, px.len() / 2) };
        let (mut r0, mut r1, mut c0, mut c1) = (i32::MAX, -1i32, NC as i32, -1i32);
        for r in 0..h {
            let row = &words[(r * 240) as usize..((r + 1) * 240) as usize];
            let base = (y + r) as usize * NC;
            let mut changed = false;
            for c in 0..NC {
                let mut hh = 0x811C_9DC5u32;
                for &w in &row[c * 16..c * 16 + 16] {
                    hh = (hh.rotate_left(5) ^ w).wrapping_mul(0x9E37_79B1);
                }
                if self.hashes[base + c] != hh {
                    self.hashes[base + c] = hh;
                    c0 = c0.min(c as i32);
                    c1 = c1.max(c as i32);
                    changed = true;
                }
            }
            if changed {
                r0 = r0.min(r);
                r1 = r;
            }
        }
        if force {
            return Some((0, y, 480, h));
        }
        if r1 < 0 {
            return None;
        }
        let r0 = r0 & !1;
        let rows = ((r1 - r0 + 2) & !1).min(h - r0);
        Some((c0 * 32, y + r0, (c1 - c0 + 1) * 32, rows))
    }

    /// One frame of the tearing group. Bands (60 rows, or 20 when paced) are rendered into the slot
    /// ring and pushed in the mode's order; `dirty` pushes only the window that differs from the
    /// last frame; `pace_us` > 0 hands rows to the panel at the speed one scan would read 480 rows
    /// in that time: band k is pushed at t_w0 + (rows before it) * pace_us / 480. t_w0 is chosen
    /// from the CPU time the previous frames needed per band (render, diff, pushes) so that the
    /// schedule is never ahead of what the CPU can deliver.
    fn frame(&mut self, list: &[Cmd], area: Rect, m: &demo::Mode, pace_us: u32, force: bool) -> FrameStat {
        let t_start = now_us();
        let mut st = FrameStat { w_start: -1, ..Default::default() };
        let tracked = m.dirty && area.x == 0 && area.w == 480;
        let force = force || (tracked && !self.hash_valid);
        self.hash_valid = tracked;
        let paced = pace_us > 0 && !m.up;
        let (bh, spb) = if paced { (SLOT_ROWS, 1usize) } else { (MAX_BAND, 3usize) };
        let ring = NSLOTS / spb;
        let n = ((area.h + bh - 1) / bh) as usize;
        let geom = |k: usize| {
            let i = (if m.up { n - 1 - k } else { k }) as i32;
            let y = area.y + i * bh;
            (y, bh.min(area.y + area.h - y))
        };
        let rho_ns = pace_us as i64 * 1000 / 480;
        if self.prof.len() != n {
            self.prof = vec![0; n];
        }
        let lead = if paced {
            let (mut cum, mut need) = (0i64, 0i64);
            for k in 0..n {
                cum += self.prof[k];
                need = need.max(cum + self.push_avg_us * k as i64 - rho_ns * (k as i64 * bh as i64) / 1000);
            }
            // The ring holds `ring` bands: rendering cannot run further ahead of the pushes than
            // that, so a longer lead would only stall the CPU (the frame is then late instead).
            let cap: i64 = self.prof.iter().take(ring - 1).sum();
            need.min(cap) + 400
        } else {
            0
        };
        let t_w0 = t_start + lead;
        // Paced whole-area frames: one window for the area, then every band is a continuous write.
        let cont = paced && !tracked;
        let mut seq = vec![0u32; n];
        // Window to push per band (x, y, w, h) and where its pixels start in the slot.
        let mut rect: Vec<Option<(i32, i32, i32, i32, usize)>> = vec![None; n];
        let mut cur = vec![0i64; n];
        let (mut kr, mut kp) = (0usize, 0usize);
        let mut pushes = 0i64;
        while kp < n {
            let now = now_us();
            let due = if paced { t_w0 + rho_ns * (kp as i64 * bh as i64) / 1000 } else { 0 };
            if kp < kr && now >= due {
                if let Some((x, y, w, h, off)) = rect[kp] {
                    let ptr = unsafe { self.big.add((kp % ring) * spb * SLOT_PX + off) };
                    if st.w_start < 0 {
                        st.w_start = now - t_start;
                    }
                    if paced && now - due > 300 {
                        st.late_bands += 1;
                    }
                    if paced {
                        st.max_late = st.max_late.max(now - due);
                    }
                    let px = unsafe { core::slice::from_raw_parts(ptr, (w * h) as usize) };
                    if cont {
                        if pushes == 0 {
                            self.panel.window(area.x, area.y, area.w, area.h).expect("window");
                        }
                        self.panel.color(if pushes == 0 { 0x2C } else { 0x3C }, px).expect("push");
                    } else {
                        self.panel.push(x, y, w, h, px).expect("push");
                    }
                    seq[kp] = self.panel.queued_count();
                    st.rows += h;
                    st.bytes += (w * h * 2) as usize;
                    let d = now_us() - now;
                    st.push += d;
                    pushes += 1;
                }
                kp += 1;
                continue;
            }
            if kr < n && (kr < ring || (kp > kr - ring && self.panel.done_count() >= seq[kr - ring])) {
                let (y, h) = geom(kr);
                let ptr = unsafe { self.big.add((kr % ring) * spb * SLOT_PX) };
                let px = unsafe { core::slice::from_raw_parts_mut(ptr, (area.w * h) as usize) };
                let t0 = now_us();
                let mut band = Band { area: Rect::new(area.x, y, area.w, h), px };
                band.clear(BG);
                band.draw(list);
                let t1 = now_us();
                st.render += t1 - t0;
                rect[kr] = if tracked {
                    let r = self.diff_band(y, h, band.px, force);
                    r.map(|(x, y0, w, hh)| {
                        // A wide window goes out at full width straight from the slot; only a
                        // narrow one is repacked (rows moved to the start of the slot).
                        if w >= 320 {
                            (0, y0, 480, hh, ((y0 - y) * 480) as usize)
                        } else {
                            let src = ((y0 - y) * 480 + x) as usize;
                            for row in 0..hh as usize {
                                unsafe { core::ptr::copy(ptr.add(src + row * 480), ptr.add(row * w as usize), w as usize) };
                            }
                            (x, y0, w, hh, 0)
                        }
                    })
                } else {
                    Some((area.x, y, area.w, h, 0))
                };
                let t2 = now_us();
                if tracked {
                    st.hash += t2 - t1;
                }
                cur[kr] = t2 - t0;
                kr += 1;
                continue;
            }
            core::hint::spin_loop();
        }
        self.panel.wait_idle();
        st.w_end = now_us() - t_start;
        if st.w_start < 0 {
            st.w_start = st.w_end;
        }
        // Remember the per-band CPU cost (decaying maximum, so one cheap frame does not hide an
        // expensive one) and what a push costs.
        for k in 0..n {
            self.prof[k] = cur[k].max(self.prof[k] - self.prof[k] / 16);
        }
        if pushes > 0 {
            self.push_avg_us = (self.push_avg_us * 7 + st.push / pushes) / 8;
        }
        st
    }


    /// Edge contents (spike #22, follow-up 2): only the zone around the edge's old and new place is
    /// rewritten. The zone is cut into pieces in `e.order` (row bands, or column strips), all drawn
    /// into the band memory first (a hard or ramped edge is a fill per row or column), then pushed;
    /// with `e.pace_us` the pieces are handed over at the speed of a scan of 480 px in that time,
    /// counted from the first piece. A zone of up to 120 rows is one push (the "burst").
    fn edge_frame(&mut self, c: demo::Content, e: &demo::EMode, s: u32, period_us: i64) -> FrameStat {
        let t_start = now_us();
        let mut st = FrameStat { w_start: -1, ..Default::default() };
        let vert = c == demo::Content::VEdge;
        let len = demo::disp256(c, period_us) * e.ramp_x2 as i32 / 2;
        let mut p = demo::edge_pos256(c, s);
        if len == 0 {
            p &= !0xFF;
        }
        let (pp, plen) = self.edge_prev.unwrap_or((p, 0));
        let lo = ((p - len / 2).min(pp - plen / 2) >> 8) - 2;
        let hi = (((p + len / 2).max(pp + plen / 2) + 255) >> 8) + 2;
        let (amin, amax) = if vert { (0, 480) } else { (demo::TOP, 480) };
        let (lo, hi) = (lo.max(amin) & !1, (hi.min(amax) + 1) & !1);
        let zone = if vert { Rect::new(lo, demo::TOP, hi - lo, 480 - demo::TOP) } else { Rect::new(0, lo, 480, hi - lo) };
        let fg = if c == demo::Content::EdgeOrange { ORANGE } else { demo::INK };

        let mut pieces: Vec<Rect> = Vec::with_capacity(16);
        match e.order {
            demo::Order::Rows | demo::Order::RowsUp => {
                let step = if vert { 60 } else { 120 };
                let mut y = zone.y;
                while y < zone.y + zone.h {
                    let h = step.min(zone.y + zone.h - y);
                    pieces.push(Rect::new(zone.x, y, zone.w, h));
                    y += h;
                }
                if e.order == demo::Order::RowsUp {
                    pieces.reverse();
                }
            }
            demo::Order::ColsLtr | demo::Order::ColsRtl => {
                let step = if vert { 8 } else { 32 };
                let mut x = zone.x;
                while x < zone.x + zone.w {
                    let w = step.min(zone.x + zone.w - x);
                    pieces.push(Rect::new(x, zone.y, w, zone.h));
                    x += w;
                }
                if e.order == demo::Order::ColsRtl {
                    pieces.reverse();
                }
            }
        }
        // Draw every piece into the band memory, one after the other.
        let mut offs = Vec::with_capacity(pieces.len());
        let mut at = 0usize;
        for r in &pieces {
            let n = (r.w * r.h) as usize;
            let px = unsafe { core::slice::from_raw_parts_mut(self.big.add(at), n) };
            fill_edge(px, *r, vert, p, len, fg);
            offs.push(at);
            at += n;
        }
        st.render = now_us() - t_start;
        let t_w0 = now_us();
        for (k, r) in pieces.iter().enumerate() {
            if e.pace_us > 0 {
                let off = match e.order {
                    demo::Order::ColsLtr | demo::Order::ColsRtl => (r.x - pieces[0].x).abs(),
                    _ => (r.y - pieces[0].y).abs(),
                } as i64;
                let due = t_w0 + e.pace_us as i64 * off / 480;
                while now_us() < due {
                    core::hint::spin_loop();
                }
                st.max_late = st.max_late.max(now_us() - due);
                if now_us() - due > 300 {
                    st.late_bands += 1;
                }
            }
            let now = now_us();
            if st.w_start < 0 {
                st.w_start = now - t_start;
            }
            let px = unsafe { core::slice::from_raw_parts(self.big.add(offs[k]), (r.w * r.h) as usize) };
            self.panel.push(r.x, r.y, r.w, r.h, px).expect("push");
            st.rows += r.h;
            st.bytes += (r.w * r.h * 2) as usize;
            st.push += now_us() - now;
        }
        self.panel.wait_idle();
        st.w_end = now_us() - t_start;
        self.edge_prev = Some((p, len));
        st
    }

    /// The morph in pieces of the pane area (`demo::PANES_AREA`): row bands with the rows around the
    /// two pane edges first, last or in order, or column strips left to right / right to left. Render
    /// of piece n+1 overlaps the wire time of piece n.
    fn morph_frame(&mut self, list: &[Cmd], e: &demo::EMode, s: u32) -> FrameStat {
        let t_start = now_us();
        let mut st = FrameStat { w_start: -1, ..Default::default() };
        let area = demo::PANES_AREA;
        let bands = |y0: i32, y1: i32| -> Vec<Rect> {
            let mut v = Vec::new();
            let mut y = y0;
            while y < y1 {
                let h = MAX_BAND.min(y1 - y);
                v.push(Rect::new(0, y, 480, h));
                y += h;
            }
            v
        };
        let mut pieces: Vec<Rect> = Vec::new();
        match e.order {
            demo::Order::Rows | demo::Order::RowsUp => {
                let (zlo, zhi) = demo::morph_zone(self.prev_s.unwrap_or(s), s);
                let (zlo, zhi) = (zlo.max(area.y), zhi.min(area.y + area.h));
                let (zone, above, below) = (bands(zlo, zhi), bands(area.y, zlo), bands(zhi, area.y + area.h));
                match e.zone {
                    1 => [zone, above, below].concat(),
                    2 => [above, below, zone].concat(),
                    _ => [above, zone, below].concat(),
                }
                .into_iter()
                .for_each(|r| pieces.push(r));
            }
            demo::Order::ColsLtr | demo::Order::ColsRtl => {
                // Wide strips: a glyph is rendered once per strip it touches, so narrow strips cost
                // more render time than the C6 has (32 px: 55 ms a frame, measured).
                let mut x = 0;
                while x < 480 {
                    pieces.push(Rect::new(x, area.y, MORPH_STRIP, area.h));
                    x += MORPH_STRIP;
                }
                if e.order == demo::Order::ColsRtl {
                    pieces.reverse();
                }
            }
        }
        // Two buffers of 57,600 px (a 96 x 424 strip is 40,700 px) in the band memory.
        let halves = [self.big, unsafe { self.big.add(57_600) }];
        for r in pieces {
            let n = (r.w * r.h) as usize;
            let px = unsafe { core::slice::from_raw_parts_mut(halves[self.flip], n) };
            self.flip ^= 1;
            let t0 = now_us();
            let mut band = Band { area: r, px };
            band.clear(BG);
            band.draw(list);
            st.render += now_us() - t0;
            let now = now_us();
            if st.w_start < 0 {
                st.w_start = now - t_start;
            }
            self.panel.push(r.x, r.y, r.w, r.h, band.px).expect("push");
            st.rows += r.h;
            st.bytes += n * 2;
            st.push += now_us() - now;
        }
        self.panel.wait_idle();
        st.w_end = now_us() - t_start;
        self.prev_s = Some(s);
        st
    }

    /// Geometry test: the pane area changes to one flat colour as a wipe in `order` that takes
    /// `demo::WIPE_US` from the first piece to the last (row bands of 20 rows, column strips of 16).
    fn wipe(&mut self, order: demo::Order, white: bool) -> FrameStat {
        let t_start = now_us();
        let mut st = FrameStat { w_start: -1, ..Default::default() };
        let color = if white { demo::INK } else { BG };
        let area = demo::PANES_AREA;
        let buf = unsafe { core::slice::from_raw_parts_mut(self.bufs[0], 480 * 20) };
        buf.fill(color.to_be());
        let mut pieces: Vec<Rect> = Vec::new();
        let cols = matches!(order, demo::Order::ColsLtr | demo::Order::ColsRtl);
        if cols {
            for i in 0..30 {
                pieces.push(Rect::new(i * 16, area.y, 16, area.h));
            }
        } else {
            let mut y = area.y;
            while y < area.y + area.h {
                let h = 20.min(area.y + area.h - y);
                pieces.push(Rect::new(0, y, 480, h));
                y += h;
            }
        }
        if matches!(order, demo::Order::ColsRtl | demo::Order::RowsUp) {
            pieces.reverse();
        }
        st.render = now_us() - t_start;
        let extent = if cols { 480 } else { area.h } as i64;
        let t_w0 = now_us();
        let mut acc = 0i64;
        for r in &pieces {
            let off = acc;
            acc += if cols { r.w } else { r.h } as i64;
            let due = t_w0 + demo::WIPE_US * off / extent;
            while now_us() < due {
                core::hint::spin_loop();
            }
            let now = now_us();
            if st.w_start < 0 {
                st.w_start = now - t_start;
            }
            let px = unsafe { core::slice::from_raw_parts(self.bufs[0], (r.w * r.h) as usize) };
            self.panel.push(r.x, r.y, r.w, r.h, px).expect("push");
            st.rows += r.h;
            st.bytes += (r.w * r.h * 2) as usize;
        }
        self.panel.wait_idle();
        st.w_end = now_us() - t_start;
        st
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

/// Fills a piece of the edge zone: each row (up-down edges) or each column (left-right edge) gets
/// the colour for its coverage, which is a hard edge at `p` or a ramp of `len` (1/256 px).
fn fill_edge(px: &mut [u16], r: Rect, vert: bool, p: i32, len: i32, fg: u16) {
    let bg_be = BG.to_be();
    let mix = |cov: u32| -> u16 {
        if cov >= 256 {
            fg.to_be()
        } else if cov == 0 {
            bg_be
        } else {
            render::blend(bg_be, fg, cov)
        }
    };
    let w = r.w as usize;
    if vert {
        let (first, rest) = px.split_at_mut(w);
        for (i, v) in first.iter_mut().enumerate() {
            *v = mix(demo::coverage(r.x + i as i32, p, len));
        }
        for row in rest.chunks_mut(w) {
            row.copy_from_slice(first);
        }
    } else {
        for (j, row) in px.chunks_mut(w).enumerate() {
            row.fill(mix(demo::coverage(r.y + j as i32, p, len)));
        }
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
            let v = demo::View { filter: f, s, moving: s != 0, pace_us: 0 };
            let l = demo::screen(demo::N_TEAR + 2, &v, false, "npm test");
            bench_row(r, &format!("demo_frame_{tag}"), name, &l, demo::PANES_AREA, 5);
        }
    }
    // Throughput check of the scaled path in isolation: shrimp 96 -> 70 px, as fast as it goes.
    for (name, f) in FILTERS {
        let l = [Cmd::Icon { x: 100 << 8, y: 100 << 8, size16: 70 * 16, fam: Family::Icon(&font::SHRIMP), filter: f, color: demo::ORANGE, op: 256 }];
        bench_row(r, "icon_70px", name, &l, Rect::new(90, 90, 100, 100), 20);
    }
}

/// Spike #22: can the panel's registers be read at all (the scan line, 0x45, would give the scan
/// phase without the TE pin)? Sweeps the number of dummy clocks on registers whose value we know.
fn read_probe(panel: &mut Panel) {
    for (reg, name) in [(0x0Cu8, "RDDCOLMOD(want 55)"), (0x0E, "RDDSM(TE on: want 80)"), (0x0A, "RDDPM"), (0x04, "RDDID"), (0xDA, "RDID1"), (0x45, "GSL")] {
        for hz in [2_000_000, 5_000_000] {
            for dummy in 0..=16u8 {
                let mut b = [0u8; 4];
                match panel.raw_read(reg, dummy, hz, &mut b) {
                    Ok(()) => log::info!("NUM|readprobe|{name}|hz={hz}|dummy={dummy}|{:02X} {:02X} {:02X} {:02X}", b[0], b[1], b[2], b[3]),
                    Err(e) => log::warn!("readprobe: {name} dummy {dummy}: {e}"),
                }
            }
        }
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

    let max_bytes = (W * 120 * 2) as usize; // the edge writer sends up to 120 rows in one push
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

    if option_env!("OPENSHRIMP_READPROBE").is_some() {
        read_probe(&mut panel);
    }

    // One block for all band memory: 12 slots of 20 rows (230 KB). The plain 60-row bands use slots
    // 0-2 and 3-5; the paced frames use the whole ring.
    let big = unsafe {
        sys::heap_caps_malloc(NSLOTS * SLOT_PX * 2, sys::MALLOC_CAP_DMA | sys::MALLOC_CAP_INTERNAL) as *mut u16
    };
    assert!(!big.is_null(), "band memory");
    let bufs = [big, unsafe { big.add(3 * SLOT_PX) }];
    log_heap("after_band_buffers");
    let mut r = Renderer { panel, bufs, flip: 0, big, hashes: vec![0u32; 480 * NC], hash_valid: false, prof: Vec::new(), push_avg_us: 150, edge_prev: None, prev_s: None };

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
    // The Wi-Fi driver (about 70 KB of heap) is only created when credentials are baked in: the
    // tearing demo needs the heap for its band ring.
    let mut cc = ClientConfiguration::default();
    if let (Some(ssid), Some(pass)) = (option_env!("OPENSHRIMP_WIFI_SSID"), option_env!("OPENSHRIMP_WIFI_PASS")) {
        cc.ssid = ssid.try_into().unwrap_or_default();
        cc.password = pass.try_into().unwrap_or_default();
    }
    let has_creds = !cc.ssid.is_empty();
    let mut wifi: Option<BlockingWifi<EspWifi<'static>>> = if has_creds {
        Some(BlockingWifi::wrap(EspWifi::new(p.modem, sysloop.clone(), Some(nvs))?, sysloop)?)
    } else {
        None
    };
    let mut t_wifi_up = None;
    // Without baked credentials the radio is never started: the demo does not need the link.
    if has_creds {
        wifi.as_mut().unwrap().set_configuration(&Configuration::Client(cc))?;
        let t = now_us();
        wifi.as_mut().unwrap().start()?;
        log::info!("NUM|wifi_start_ms|{}", (now_us() - t) / 1000);
        log_heap("wifi_started");
    }
    if has_creds {
        // Own connect loop instead of BlockingWifi::connect (which waits 10 s per attempt): ask for the
        // association, poll every 50 ms, and ask again if nothing has happened after RETRY_US.
        let t = now_us();
        let _ = wifi.as_mut().unwrap().wifi_mut().connect();
        let mut t_assoc = None;
        let mut last_try = t;
        let mut tries = 1;
        loop {
            let now = now_us();
            if t_assoc.is_none() && wifi.as_mut().unwrap().is_connected().unwrap_or(false) {
                t_assoc = Some(now);
                log::info!("NUM|wifi_associated_ms|{}|tries={tries}", (now - t) / 1000);
            }
            if t_assoc.is_some() && wifi.as_mut().unwrap().is_up().unwrap_or(false) {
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
                let _ = wifi.as_mut().unwrap().wifi_mut().connect();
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
    // OPENSHRIMP_START_PART=n (build time): begin the cycle at part n (0-based), for quick reruns.
    let mut part = match option_env!("OPENSHRIMP_START_PART") { Some(s) => parse_u32(s) as usize, None => 0 };
    let mut part_t0 = now_us();
    let mut frozen_since: Option<i64> = None;
    let mut paused = false;
    let mut screen_on = true;
    let mut dirty_full = true;
    let mut dirty = true;
    let mut last_view: Option<demo::View> = None;
    let mut prev_moving_start: Option<i64> = None;
    let mut mstats = MorphStats::default();
    let mut tstats = TearStats::new();
    // HOLD (BOOT in the tearing group): the part keeps running but does not advance.
    let mut held = false;
    // Build with OPENSHRIMP_TEARBENCH=1: every tearing part runs for 1,050 frames, then a summary line.
    let tear_bench = option_env!("OPENSHRIMP_TEARBENCH").is_some();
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
    log::info!("demo: part {}/{}: {}", part + 1, demo::PARTS.len(), demo::PARTS[part].name);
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
                            end_part(part, &mut mstats, &mut tstats);
                            held = false;
                            prev_moving_start = None;
                            part = (part + 1) % demo::PARTS.len();
                            part_t0 = now_us();
                            if paused {
                                frozen_since = Some(part_t0);
                            }
                            last_view = None;
                            dirty_full = true;
                            log::info!("demo: part {}/{}: {}", part + 1, demo::PARTS.len(), demo::PARTS[part].name);
                        }
                        ButtonEvent::Boot if screen_on && part < demo::N_TEAR => {
                            held = !held;
                            dirty_full = true;
                            log::info!("demo: {}", if held { "hold" } else { "cycling again" });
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
                                r.edge_prev = None;
                                r.prev_s = None;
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
        next_frame = (next_frame + demo::frame_us(&demo::PARTS[part])).max(t0);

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
        let is_geo = matches!(demo::PARTS[part].kind, demo::Kind::Geo(_));
        let over = if tear_bench && part < demo::N_TEAR && !is_geo { tstats.n() >= 1050 } else { el_ms >= demo::PARTS[part].ms };
        if !frozen && !held && over {
            end_part(part, &mut mstats, &mut tstats);
            if tear_bench && part + 1 == demo::N_TEAR {
                log::info!("NUM|tear_bench_done");
            }
            prev_moving_start = None;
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
            let list = demo::screen(part, &v, paused || held, &text);
            let tear = part < demo::N_TEAR;
            let pm = demo::PARTS[part].mode;
            let want_hz = pm.mhz * 1_000_000;
            if r.panel.pclk_hz != want_hz {
                match r.panel.set_clock(want_hz) {
                    Ok(()) => log::info!("panel: QSPI clock now {} MHz", pm.mhz),
                    Err(e) => log::warn!("panel: clock change failed: {e}"),
                }
                dirty_full = true;
            }
            let mut fst = FrameStat::default();
            if tear {
                let pp = &demo::PARTS[part];
                let full = dirty_full || (pm.dirty && !r.hash_valid) || (pp.e.is_some() && r.edge_prev.is_none() && r.prev_s.is_none());
                match (pp.kind, pp.e) {
                    (demo::Kind::Tear(demo::Content::Morph), Some(e)) if !full => fst = r.morph_frame(&list, &e, v.s),
                    (demo::Kind::Tear(c), Some(e)) if !full => fst = r.edge_frame(c, &e, v.s, demo::frame_us(pp)),
                    (demo::Kind::Geo(demo::Geo::Wipe(o)), _) if !full => fst = r.wipe(o, v.s == 0),
                    _ => {
                        fst = r.frame(&list, if full { FULL } else { demo::PANES_AREA }, &pm, v.pace_us, full);
                        // What is on the panel now: the plain picture of this view.
                        r.edge_prev = match pp.kind {
                            demo::Kind::Tear(c) if c != demo::Content::Morph => Some((demo::edge_pos256(c, v.s) & !0xFF, 0)),
                            _ => None,
                        };
                        r.prev_s = Some(v.s);
                    }
                }
            } else {
                r.edge_prev = None;
                r.prev_s = None;
                r.hash_valid = false;
                let area = if dirty_full { FULL } else { demo::PANES_AREA };
                r.region(&list, area, MAX_BAND, true);
            }
            let t1 = now_us();
            redraw_us = t1 - t0;
            if v.moving {
                if let Some(prev) = prev_moving_start {
                    if tear {
                        tstats.frame(t0 - prev, redraw_us, &fst);
                    } else {
                        mstats.frame(t0 - prev, redraw_us);
                    }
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
            if !wifi.as_mut().unwrap().is_connected().unwrap_or(false) {
                log::warn!("wifi: link down, reconnecting");
                let _ = wifi.as_mut().unwrap().wifi_mut().connect();
            }
        }
        if now_us() - t_log >= 10_000_000 {
            let (free, min, _) = heap();
            log::info!(
                "NUM|steady|part={}|free={free}|min_free={min}|screen={}|paused={paused}|wifi={}|ws={ws_state}|msgs={msg_count}|{}",
                part + 1,
                if screen_on { "on" } else { "off" },
                if !has_creds { "off" } else if wifi.as_mut().unwrap().is_connected().unwrap_or(false) { "connected" } else { "down" },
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

/// Per-frame numbers of one tearing-group part; `summary` logs one line of percentiles (computed
/// here, no raw lists) at the end of the part.
struct TearStats {
    iv: Vec<i32>,
    busy: Vec<i32>,
    render: Vec<i32>,
    hash: Vec<i32>,
    w_start: Vec<i32>,
    w_end: Vec<i32>,
    rows: Vec<i32>,
    kb: Vec<i32>,
    late_bands: i64,
    max_late: i64,
    push: Vec<i32>,
}

fn pcts(v: &mut Vec<i32>) -> String {
    if v.is_empty() {
        return "-".into();
    }
    v.sort_unstable();
    let p = |q: usize| v[(v.len() - 1) * q / 100];
    format!("{}/{}/{}", p(50), p(99), v[v.len() - 1])
}

impl TearStats {
    /// Room for 1,100 frames of every list up front (the heap is small and must not fragment).
    fn new() -> Self {
        let v = || Vec::with_capacity(1100);
        Self { iv: v(), busy: v(), render: v(), hash: v(), w_start: v(), w_end: v(), rows: v(), kb: v(), late_bands: 0, max_late: 0, push: v() }
    }
    fn n(&self) -> usize {
        self.iv.len()
    }
    fn frame(&mut self, iv: i64, busy: i64, st: &FrameStat) {
        if self.n() >= 1100 {
            return;
        }
        self.iv.push(iv as i32);
        self.busy.push(busy as i32);
        self.render.push(st.render as i32);
        self.hash.push(st.hash as i32);
        self.w_start.push(st.w_start as i32);
        self.w_end.push(st.w_end as i32);
        self.rows.push(st.rows);
        self.kb.push(st.bytes as i32 / 1024);
        self.late_bands += st.late_bands as i64;
        self.max_late = self.max_late.max(st.max_late);
        self.push.push(st.push as i32);
    }
    /// Intervals, busy time and so on as p50/p99/max in µs; late = interval more than 5 ms over 33.3 ms.
    fn summary(&mut self, tag: &str, period_us: i64) {
        if self.n() == 0 {
            return;
        }
        let late = self.iv.iter().filter(|&&x| x as i64 > period_us + 5000).count();
        let avg = |v: &Vec<i32>| v.iter().map(|&x| x as i64).sum::<i64>() / v.len() as i64;
        let mut span: Vec<i32> = self.w_end.iter().zip(&self.w_start).map(|(e, s)| e - s).collect();
        log::info!(
            "NUM|tear|{tag}|frames={}|iv_us={}|late5_pct={:.2}|busy_us={}|render_us={}|hash_us={}|push_us={}|wstart_us={}|wend_us={}|span_us={}|rows_avg={}|kb_avg={}|late_bands={}|max_late_us={}",
            self.n(),
            pcts(&mut self.iv),
            100.0 * late as f64 / self.n() as f64,
            pcts(&mut self.busy),
            pcts(&mut self.render),
            pcts(&mut self.hash),
            pcts(&mut self.push),
            pcts(&mut self.w_start),
            pcts(&mut self.w_end),
            pcts(&mut span),
            avg(&self.rows),
            avg(&self.kb),
            self.late_bands,
            self.max_late,
        );
        *self = TearStats::new();
    }
}

/// Ends a part's statistics: tearing parts log one summary line, the original parts their raw lists.
fn end_part(part: usize, mstats: &mut MorphStats, tstats: &mut TearStats) {
    if part < demo::N_TEAR {
        let p = &demo::PARTS[part];
        let c = match p.kind {
            demo::Kind::Tear(demo::Content::VEdge) => "vedge",
            demo::Kind::Tear(demo::Content::EdgeWhite) => "edge-white",
            demo::Kind::Tear(demo::Content::EdgeOrange) => "edge-orange",
            demo::Kind::Geo(_) => "geo",
            _ => "morph",
        };
        tstats.summary(&format!("{c}|{}", p.tag), demo::frame_us(p));
    } else {
        mstats.flush(demo::PARTS[part].name);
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

