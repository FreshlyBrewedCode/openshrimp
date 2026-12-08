//! The screen: a display list drawn by the core's rasterizer in column strips, right to left
//! (the panel scans along x from right to left, spike #22), two strip buffers so one renders
//! while the other is on the wire. No frame buffer: a strip is drawn from the list each time.
//!
//! Partial redraw: a strip whose commands are the same as last time (the list's commands that
//! can reach it, compared one by one) has the same pixels, so it is skipped. Where the commands
//! differ only in place (same count, no clip changed), only the rows the changed commands reach
//! are drawn: a clock that ticks redraws its line, in the strips its text reaches.
//!
//! The panel preview writes an image that arrives over USB through the same two strip
//! buffers: its bytes come in the panel's strip order (`shrimp_core::preview`), each full strip
//! is one push, and nothing else is held.

use esp_idf_svc::sys;
use shrimp_core::display::{Cmd, DisplayList, PxRect};
use shrimp_core::preview::{self, Cursor};
use shrimp_core::raster::{self, Area, Filter, Options};
use shrimp_core::tokens::Surface;

use crate::panel::{Panel, H};

/// Strip width in pixels: 10 strips across the screen, 46 KB per buffer. Narrower strips cost
/// more render time (a glyph is drawn once per strip it touches), wider ones more RAM.
pub const STRIP_W: i32 = 48;
/// The strip buffers hold strips up to this wide (`tune strip=` can make them narrower; 80
/// columns drew no faster than 48 on the board and cost 61 KB more).
pub const STRIP_MAX: i32 = STRIP_W;
/// The panel scans one column in about 34.7 µs (60 Hz, 480 columns, right to left: spike #22).
/// While a frame moves, strip `i` (counted from the right) is not put on the wire before
/// `i` × its width × this after the frame's start, so the write never runs ahead of the scan.
pub const COLUMN_SCAN_NS: i64 = 34_722;
const STRIP_PX: usize = (STRIP_MAX * H) as usize;
// A preview strip fits a strip buffer.
const _: () = assert!(preview::STRIP_W * preview::SIDE <= STRIP_PX && preview::SIDE == H as usize);
/// How far (1/16 px) a command may draw past its bounds, as the rasterizer culls: anti-aliased
/// edges 2 px, glyph ink up to a third of the font size plus 2 px (`raster::draw`).
fn reach(c: &Cmd) -> i32 {
    match c {
        Cmd::Text(t) => t.size / 3 + 2 * 16,
        _ => 2 * 16,
    }
}

/// The commands that can change the pixels of `strip` (1/16 px), clip markers included. A clip
/// that does not reach the strip hides everything inside it there, so where its rectangle is
/// does not matter for this strip: it stands as `None` (a clip that moves elsewhere on screen,
/// such as an option's fill while a button is held, leaves the other strips alone).
fn near<'a>(
    list: &'a DisplayList,
    strip: &'a PxRect,
) -> impl Iterator<Item = Option<&'a Cmd>> + 'a {
    let grown = |b: PxRect, m: i32| PxRect {
        x: b.x - m,
        y: b.y - m,
        w: b.w + 2 * m,
        h: b.h + 2 * m,
    };
    list.cmds.iter().filter_map(move |c| match c.bounds() {
        None => Some(Some(c)), // Unclip
        Some(b) if matches!(c, Cmd::Clip { .. }) => {
            Some(grown(b, 16).intersects(strip).then_some(c))
        }
        Some(b) => grown(b, reach(c)).intersects(strip).then_some(Some(c)),
    })
}

/// Row ranges of a strip closer than this (device px) are drawn as one.
const ROW_GAP: i32 = 48;

/// The rows of `strip` (device px, `[y0, y1)`, even, as the panel wants) that differ between
/// `old` and `new`, as ranges top to bottom (changes far apart, such as the hold mark at the top
/// edge and an option filling lower down, are separate ranges); None when nothing differs.
fn changed_rows(old: &DisplayList, new: &DisplayList, strip: &PxRect) -> Option<Vec<(i32, i32)>> {
    let a: Vec<Option<&Cmd>> = near(old, strip).collect();
    let b: Vec<Option<&Cmd>> = near(new, strip).collect();
    if a == b {
        return None;
    }
    let (top, bottom) = (strip.y >> 4, (strip.y + strip.h) >> 4);
    let full = Some(vec![(top, bottom)]);
    if a.len() != b.len() {
        return full;
    }
    let mut ranges: Vec<(i32, i32)> = Vec::new();
    for (x, y) in a.iter().zip(&b).filter(|(x, y)| x != y) {
        // A clip that reaches the strip on one side only: its rows there.
        for c in [*x, *y].into_iter().flatten() {
            // A clip that moved changes what shows inside its old and its new rectangle (the
            // commands under it draw only there): those rows. Clips always pair up in place.
            let Some(r) = c.bounds() else {
                return full;
            };
            let m = if matches!(c, Cmd::Clip { .. }) {
                16
            } else {
                reach(c)
            };
            let y0 = ((r.y - m) >> 4).max(top) & !1;
            let y1 = ((((r.y + r.h + m + 15) >> 4).min(bottom) + 1) & !1).min(bottom);
            if y1 > y0 {
                ranges.push((y0, y1));
            }
        }
    }
    ranges.sort_unstable();
    let mut merged: Vec<(i32, i32)> = Vec::new();
    for (y0, y1) in ranges {
        match merged.last_mut() {
            Some(last) if y0 <= last.1 + ROW_GAP => last.1 = last.1.max(y1),
            _ => merged.push((y0, y1)),
        }
    }
    (!merged.is_empty()).then_some(merged)
}

pub struct Screen {
    panel: Panel,
    bufs: [*mut u16; 2],
    /// What the panel shows now (None: unknown, draw everything).
    shown: Option<DisplayList>,
    /// The list shown before, emptied: its capacity is reused by the next frame of a morph.
    spare: Option<DisplayList>,
    /// Strip width (≤ [`STRIP_MAX`]).
    pub strip_w: i32,
    /// Leave out the screen's black fill.
    pub skip_fill: bool,
    /// Where a preview's next byte goes, and the buffer it fills.
    preview: Cursor,
    preview_buf: usize,
    /// Corner insets remembered across strips and frames (`raster::draw_in`: the same pixels,
    /// fewer square roots; 3 KB).
    memo: Box<raster::Memo>,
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
            spare: None,
            strip_w: STRIP_W,
            skip_fill: true,
            preview: Cursor::default(),
            preview_buf: 0,
            memo: Box::default(),
        })
    }

    /// An empty display list to compose the next frame into (the one shown before last, its
    /// capacity kept), so a morph's frames do not grow a new list each time.
    pub fn spare(&mut self) -> DisplayList {
        self.spare.take().unwrap_or_default()
    }

    /// The panel's brightness (0…255).
    pub fn brightness(&mut self, v: u8) -> anyhow::Result<()> {
        self.panel.wait_idle();
        Ok(self.panel.brightness(v)?)
    }

    /// The panel off (dark, display off, asleep). Nothing is drawn until [`Screen::wake`].
    pub fn sleep(&mut self) -> anyhow::Result<()> {
        self.panel.wait_idle();
        Ok(self.panel.sleep()?)
    }

    /// Out of sleep, display still off and dark: the next [`Screen::show`] draws everything,
    /// then [`Screen::display_on`] shows it.
    pub fn wake(&mut self) -> anyhow::Result<()> {
        self.panel.sleep_out()?;
        self.shown = None;
        Ok(())
    }

    pub fn display_on(&mut self) -> anyhow::Result<()> {
        self.panel.wait_idle();
        Ok(self.panel.display_on()?)
    }

    /// A preview image starts (or replaces the one shown): its bytes go to the panel from the
    /// rightmost strip on. What the panel shows is unknown from now on.
    pub fn preview_begin(&mut self) {
        self.panel.wait_idle();
        self.shown = None;
        self.preview = Cursor::default();
        self.preview_buf = 0;
    }

    /// The next bytes of the preview image: copied into the strip buffer; a full strip goes to
    /// the panel (queued, as a drawn strip). Bytes past the image are ignored.
    pub fn preview_write(&mut self, mut data: &[u8]) -> anyhow::Result<()> {
        while !data.is_empty() {
            let Cursor { strip, at } = self.preview;
            let (n, full) = self.preview.take(data);
            if n == 0 {
                break;
            }
            // The buffer's last push was two strips ago; the push after it waited for that one
            // to leave the wire (`Panel::push`), so the buffer is free.
            let buf = self.bufs[self.preview_buf];
            let bytes =
                unsafe { core::slice::from_raw_parts_mut(buf.cast::<u8>(), preview::STRIP_BYTES) };
            bytes[at..at + n].copy_from_slice(&data[..n]);
            data = &data[n..];
            if full {
                let (x, y, w, h) = preview::strip_area(strip);
                let px = unsafe { core::slice::from_raw_parts(buf, w * h) };
                self.panel
                    .push(x as i32, y as i32, w as i32, h as i32, px)?;
                self.preview_buf ^= 1;
            }
        }
        Ok(())
    }

    /// The preview is over: wait for its last strip; the next [`Screen::show`] draws
    /// everything.
    pub fn preview_end(&mut self) {
        self.panel.wait_idle();
        self.shown = None;
    }

    /// Draws `list`, only the strips that changed. Returns when the last pixel is on the wire.
    /// `filter`: how scaled text is drawn (nearest while moving); `paced`: hold each strip until
    /// the scan has passed it ([`COLUMN_SCAN_NS`] per column); `moving`: a frame of a move over
    /// its budget, drawn with `raster::draw_moving` (faint draws left out; never at rest).
    pub fn show(
        &mut self,
        mut list: DisplayList,
        filter: Filter,
        paced: bool,
        moving: bool,
    ) -> anyhow::Result<Drawn> {
        let t0 = now_us();
        let mut d = Drawn::default();
        let opts = Options { filter };
        let mut flip = 0;
        // The screen's black fill (the second command, under the screen's clip) paints what the
        // rasterizer already cleared to black: leave it out.
        if let Some(Cmd::Fill {
            rect,
            color,
            alpha: 255,
            ..
        }) = list.cmds.get(1)
        {
            if self.skip_fill
                && *rect == PxRect::screen()
                && *color == Surface::Black.colors().background
            {
                list.cmds.remove(1);
            }
        }
        let pace = self.strip_w as i64 * COLUMN_SCAN_NS / 1000;
        for (i, strip) in Area::screen().columns(self.strip_w).enumerate() {
            let areas: Vec<Area> = match &self.shown {
                None => vec![strip],
                Some(old) => {
                    let px = PxRect {
                        x: strip.x * 16,
                        y: strip.y * 16,
                        w: strip.w * 16,
                        h: strip.h * 16,
                    };
                    let Some(rows) = changed_rows(old, &list, &px) else {
                        continue;
                    };
                    rows.into_iter()
                        .map(|(y0, y1)| Area {
                            y: y0,
                            h: y1 - y0,
                            ..strip
                        })
                        .collect()
                }
            };
            for area in areas {
                // This buffer's last push was two strips ago; `push` below waits for the one before
                // to leave the wire, so the buffer is free by now.
                let buf = unsafe { core::slice::from_raw_parts_mut(self.bufs[flip], STRIP_PX) };
                let t = now_us();
                raster::draw_in(&list, area, buf, &opts, moving, &self.memo);
                d.render_us += now_us() - t;
                if paced {
                    let at = t0 + i as i64 * pace;
                    while now_us() < at {
                        core::hint::spin_loop();
                    }
                }
                self.panel
                    .push(area.x, area.y, area.w, area.h, &buf[..area.pixels()])?;
                flip ^= 1;
                d.strips += 1;
                d.rows += area.h as u32;
            }
        }
        self.panel.wait_idle();
        d.total_us = now_us() - t0;
        self.spare = self.shown.replace(list).map(|mut old| {
            old.cmds.clear();
            old
        });
        Ok(d)
    }
}

impl Screen {
    /// The serial command `bench`: renders what is on screen again (into the strip buffer, not
    /// to the panel), whole and by kind of command, and logs the times.
    pub fn bench(&mut self) {
        let Some(list) = self.shown.clone() else {
            return;
        };
        let buf = unsafe { core::slice::from_raw_parts_mut(self.bufs[0], STRIP_PX) };
        let keep = |f: &dyn Fn(&Cmd) -> bool| DisplayList {
            cmds: list
                .cmds
                .iter()
                .filter(|c| matches!(c, Cmd::Clip { .. } | Cmd::Unclip) || f(c))
                .cloned()
                .collect(),
        };
        let parts = [
            ("all", list.clone()),
            ("clear", keep(&|_| false)),
            (
                "fills",
                keep(&|c| matches!(c, Cmd::Fill { .. } | Cmd::Stroke { .. })),
            ),
            ("text", keep(&|c| matches!(c, Cmd::Text(_)))),
            ("glyphs", keep(&|c| matches!(c, Cmd::Glyph { .. }))),
        ];
        // The primitive under every opaque fill: a run of one RGB565 value (black_box keeps
        // the repeated stores).
        use core::hint::black_box;
        let time = |f: &mut dyn FnMut()| {
            let t = now_us();
            for _ in 0..10 {
                f();
            }
            now_us() - t
        };
        let zero = time(&mut || {
            black_box(&mut *buf).fill(0);
            black_box(&*buf);
        });
        let u16_fill = time(&mut || {
            black_box(&mut *buf).fill(black_box(0x1084));
            black_box(&*buf);
        });
        let u32_fill = time(&mut || {
            let (_, mid, _) = unsafe { black_box(&mut *buf).align_to_mut::<u32>() };
            mid.fill(black_box(0x1084_1084));
            black_box(&*buf);
        });
        let u32_x8 = time(&mut || {
            let (_, mid, _) = unsafe { black_box(&mut *buf).align_to_mut::<u32>() };
            let v = black_box(0x1084_1084u32);
            for c in mid.as_chunks_mut::<8>().0 {
                *c = [v; 8];
            }
            black_box(&*buf);
        });
        log::info!(
            "NUM|bench|primitives|px={}|zero_us={zero}|u16_fill_us={u16_fill}|u32_fill_us={u32_fill}|u32_x8_us={u32_x8}",
            10 * STRIP_PX
        );
        // Synthetic fills: which path of an opaque fill costs what.
        let scr = PxRect::screen();
        let r46 = 46 * 32;
        let clip = Cmd::Clip {
            rect: scr,
            radii: [r46; 4],
        };
        let fill = |rect: PxRect, radii, alpha| Cmd::Fill {
            rect,
            radii,
            color: shrimp_core::tokens::Color(0x404040),
            alpha,
        };
        let synth = [
            ("s_empty", vec![clip.clone(), Cmd::Unclip]),
            (
                "s_square",
                vec![clip.clone(), fill(scr, [0; 4], 255), Cmd::Unclip],
            ),
            (
                "s_rounded",
                vec![clip.clone(), fill(scr, [r46; 4], 255), Cmd::Unclip],
            ),
            (
                "s_pane",
                vec![
                    clip.clone(),
                    clip.clone(),
                    fill(scr, [r46; 4], 255),
                    Cmd::Unclip,
                    Cmd::Unclip,
                ],
            ),
            ("s_noclip", vec![fill(scr, [0; 4], 255)]),
            (
                "s_half_alpha",
                vec![clip.clone(), fill(scr, [0; 4], 128), Cmd::Unclip],
            ),
        ];
        for (name, cmds) in synth {
            let l = DisplayList { cmds };
            let t = now_us();
            for strip in Area::screen().columns(self.strip_w) {
                raster::draw(&l, strip, buf, &Options::default());
            }
            log::info!("NUM|bench|{name}|render_us={}", now_us() - t);
        }
        for (name, l) in parts {
            for filter in [Filter::Bilinear, Filter::Nearest] {
                let t = now_us();
                for strip in Area::screen().columns(self.strip_w) {
                    raster::draw(&l, strip, buf, &Options { filter });
                }
                log::info!(
                    "NUM|bench|{name}|{filter:?}|strip={}|cmds={}|render_us={}",
                    self.strip_w,
                    l.cmds.len(),
                    now_us() - t
                );
            }
        }
    }
}
