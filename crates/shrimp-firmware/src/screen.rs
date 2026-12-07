//! The screen: a display list drawn by the core's rasterizer in column strips, right to left
//! (the panel scans along x from right to left, spike #22), two strip buffers so one renders
//! while the other is on the wire. No frame buffer: a strip is drawn from the list each time.
//!
//! Partial redraw: a strip whose commands are the same as last time (the list's commands that
//! touch it, compared one by one) has the same pixels, so it is skipped. A clock that ticks
//! redraws only the strips its text touches.

#[cfg(not(feature = "raster"))]
use crate::raster_stub::{self as raster, Area, Options};
use esp_idf_svc::sys;
use shrimp_core::display::{DisplayList, PxRect};
#[cfg(feature = "raster")]
use shrimp_core::raster::{self, Area, Options};

use crate::panel::{Panel, H};

/// Strip width in pixels: 10 strips across the screen, 46 KB per buffer. Narrower strips cost
/// more render time (a glyph is drawn once per strip it touches), wider ones more RAM.
pub const STRIP_W: i32 = 48;
const STRIP_PX: usize = (STRIP_W * H) as usize;
/// How far (px) the rasterizer's anti-aliasing may reach past a command's bounds; a strip's
/// commands are compared over the strip grown by this much.
const BLEED: i32 = 2;

pub struct Screen {
    panel: Panel,
    bufs: [*mut u16; 2],
    /// What the panel shows now (None: unknown, draw everything).
    shown: Option<DisplayList>,
}

/// What one redraw cost.
#[derive(Default, Debug, Clone, Copy)]
pub struct Drawn {
    /// Strips drawn (of `Area::screen().columns(STRIP_W)`).
    pub strips: u32,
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
        for area in Area::screen().columns(STRIP_W) {
            if let Some(old) = &self.shown {
                let near = PxRect {
                    x: (area.x - BLEED) * 16,
                    y: (area.y - BLEED) * 16,
                    w: (area.w + 2 * BLEED) * 16,
                    h: (area.h + 2 * BLEED) * 16,
                };
                if old.touching(&near).eq(list.touching(&near)) {
                    continue;
                }
            }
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
        }
        self.panel.wait_idle();
        d.total_us = now_us() - t0;
        self.shown = Some(list);
        Ok(d)
    }
}
