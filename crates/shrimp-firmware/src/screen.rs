//! The screen: a display list drawn by the core's rasterizer in column strips, right to left
//! (the panel scans along x from right to left, spike #22), two strip buffers so one renders
//! while the other is on the wire. No frame buffer: a strip is drawn from the list each time.
//!
//! Partial redraw: a strip whose commands are the same as last time (the list's commands that
//! can reach it, compared one by one) has the same pixels, so it is skipped. Where the commands
//! differ only in place (same count, no clip changed), only the rows the changed commands reach
//! are drawn: a clock that ticks redraws its line, in the strips its text reaches.

use esp_idf_svc::sys;
use shrimp_core::display::{Cmd, DisplayList, PxRect};
use shrimp_core::raster::{self, Area, Options};

use crate::panel::{Panel, H};

/// Strip width in pixels: 10 strips across the screen, 46 KB per buffer. Narrower strips cost
/// more render time (a glyph is drawn once per strip it touches), wider ones more RAM.
pub const STRIP_W: i32 = 48;
const STRIP_PX: usize = (STRIP_W * H) as usize;
/// How far (1/16 px) a command may draw past its bounds, as the rasterizer culls: anti-aliased
/// edges 2 px, glyph ink up to a third of the font size plus 2 px (`raster::draw`).
fn reach(c: &Cmd) -> i32 {
    match c {
        Cmd::Text(t) => t.size / 3 + 2 * 16,
        _ => 2 * 16,
    }
}

/// The commands that can change the pixels of `strip` (1/16 px), clip markers included.
fn near<'a>(list: &'a DisplayList, strip: &'a PxRect) -> impl Iterator<Item = &'a Cmd> + 'a {
    list.cmds.iter().filter(move |c| match c.bounds() {
        None => true, // Unclip
        Some(_) if matches!(c, Cmd::Clip { .. }) => true,
        Some(b) => {
            let m = reach(c);
            let grown = PxRect {
                x: b.x - m,
                y: b.y - m,
                w: b.w + 2 * m,
                h: b.h + 2 * m,
            };
            grown.intersects(strip)
        }
    })
}

/// The rows of `strip` (device px, `[y0, y1)`, even, as the panel wants) that differ between
/// `old` and `new`; None when nothing differs.
fn changed_rows(old: &DisplayList, new: &DisplayList, strip: &PxRect) -> Option<(i32, i32)> {
    let a: Vec<&Cmd> = near(old, strip).collect();
    let b: Vec<&Cmd> = near(new, strip).collect();
    if a == b {
        return None;
    }
    let full = Some((strip.y >> 4, (strip.y + strip.h) >> 4));
    if a.len() != b.len() {
        return full;
    }
    let (mut y0, mut y1) = (i32::MAX, i32::MIN);
    for (x, y) in a.iter().zip(&b).filter(|(x, y)| x != y) {
        for c in [*x, *y] {
            let Some(r) = c.bounds().filter(|_| !matches!(c, Cmd::Clip { .. })) else {
                return full; // a clip changed: everything under it may have
            };
            let m = reach(c);
            y0 = y0.min((r.y - m) >> 4);
            y1 = y1.max((r.y + r.h + m + 15) >> 4);
        }
    }
    let (top, bottom) = full?;
    let y0 = y0.max(top) & !1;
    let y1 = ((y1.min(bottom) + 1) & !1).min(bottom);
    (y1 > y0).then_some((y0, y1))
}

pub struct Screen {
    panel: Panel,
    bufs: [*mut u16; 2],
    /// What the panel shows now (None: unknown, draw everything).
    shown: Option<DisplayList>,
}

/// What one redraw cost.
#[derive(Default, Debug, Clone, Copy)]
pub struct Drawn {
    /// Strips drawn (of `Area::screen().columns(STRIP_W)`), whole or in part.
    pub strips: u32,
    /// Rows drawn, summed over the strips (480 per whole strip).
    pub rows: u32,
    /// CPU time rendering, µs.
    pub render_us: i64,
    /// From the start to the last pixel on the wire, µs.
    pub total_us: i64,
}

fn now_us() -> i64 {
    unsafe { sys::esp_timer_get_time() }
}

impl Screen {
    pub fn new(panel: Panel) -> anyhow::Result<Self> {
        // Both strips in one DMA-capable block of internal RAM.
        let big = unsafe {
            sys::heap_caps_malloc(
                2 * STRIP_PX * 2,
                sys::MALLOC_CAP_DMA | sys::MALLOC_CAP_INTERNAL,
            ) as *mut u16
        };
        anyhow::ensure!(!big.is_null(), "screen: no RAM for the strip buffers");
        Ok(Self {
            panel,
            bufs: [big, unsafe { big.add(STRIP_PX) }],
            shown: None,
        })
    }

    /// Draws `list`, only the strips that changed. Returns when the last pixel is on the wire.
    pub fn show(&mut self, list: DisplayList) -> anyhow::Result<Drawn> {
        let t0 = now_us();
        let mut d = Drawn::default();
        let opts = Options::default();
        let mut flip = 0;
        for strip in Area::screen().columns(STRIP_W) {
            let area = match &self.shown {
                None => strip,
                Some(old) => {
                    let px = PxRect {
                        x: strip.x * 16,
                        y: strip.y * 16,
                        w: strip.w * 16,
                        h: strip.h * 16,
                    };
                    let Some((y0, y1)) = changed_rows(old, &list, &px) else {
                        continue;
                    };
                    Area {
                        y: y0,
                        h: y1 - y0,
                        ..strip
                    }
                }
            };
            // This buffer's last push was two strips ago; `push` below waits for the one before
            // to leave the wire, so the buffer is free by now.
            let buf = unsafe { core::slice::from_raw_parts_mut(self.bufs[flip], STRIP_PX) };
            let t = now_us();
            raster::draw(&list, area, buf, &opts);
            d.render_us += now_us() - t;
            self.panel
                .push(area.x, area.y, area.w, area.h, &buf[..area.pixels()])?;
            flip ^= 1;
            d.strips += 1;
            d.rows += area.h as u32;
        }
        self.panel.wait_idle();
        d.total_us = now_us() - t0;
        self.shown = Some(list);
        Ok(d)
    }
}
