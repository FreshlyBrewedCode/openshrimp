//! Spike #22 demo content: two panes that resize (50/50 <-> 75/25) with label, value, shrimp, bar
//! and an extra line morphing between two layouts, and the script that cycles through the parts.
//! Pure logic (no ESP-IDF), so the host test crate can render the same frames to PNG.

use crate::font::{self, MEDIUM, SEMIBOLD, SHRIMP};
use crate::render::{heapless_str::Str, rgb, Cmd, Rect};
use crate::scaled::{Family, Filter};

pub const BG: u16 = rgb(0x000000);
pub const DIM: u16 = rgb(0x8A8580);
pub const INK: u16 = rgb(0xF4EFE8);
pub const TRACK: u16 = rgb(0x2A2826);
pub const BAR_TRACK: u16 = rgb(0x45413D);
pub const ORANGE: u16 = rgb(0xFF6A3D);
const DARK_DIM: u16 = rgb(0x6B665F);
const HINT: u16 = rgb(0x5A5754);

pub const TOP: i32 = 56;
pub const GAP: i32 = 8;
pub const PANE_X: i32 = 8;
pub const PANE_W: i32 = 464;
/// Height of the two panes together.
pub const PANES_H: i32 = 480 - TOP - GAP;
pub const PANES_AREA: Rect = Rect::new(0, TOP, 480, 480 - TOP);
pub const FULL: Rect = Rect::new(0, 0, 480, 480);

/// One element's place in a pane layout: px relative to the pane (y = baseline for text, top for
/// the icon and the bar), size in px (height for the bar), opacity 0..=256.
#[derive(Clone, Copy)]
pub struct Item {
    pub x: i32,
    pub y: i32,
    pub size: i32,
    pub alpha: i32,
}
const fn it(x: i32, y: i32, size: i32, alpha: i32) -> Item {
    Item { x, y, size, alpha }
}

#[derive(Clone, Copy)]
pub struct Layout {
    pub label: Item,
    pub value: Item,
    pub icon: Item,
    pub bar: Item,
    pub extra: Item,
}

pub struct PaneSpec {
    pub label: &'static str,
    pub value: &'static str,
    pub extra: &'static str,
    pub surface: u16,
    pub label_color: u16,
    pub value_color: u16,
    pub icon_color: u16,
    pub a: Layout,
    pub b: Layout,
}

/// Working: grows from 208 to 312 px tall.
pub static PANE_A: PaneSpec = PaneSpec {
    label: "fix-auth",
    value: "Working",
    extra: "",
    surface: TRACK,
    label_color: DIM,
    value_color: INK,
    icon_color: ORANGE,
    a: Layout {
        label: it(28, 40, 24, 256),
        value: it(26, 104, 56, 256),
        icon: it(388, 18, 48, 256),
        bar: it(28, 132, 6, 256),
        extra: it(28, 190, 24, 0),
    },
    b: Layout {
        label: it(28, 62, 32, 256),
        value: it(26, 190, 88, 256),
        icon: it(340, 24, 96, 256),
        bar: it(28, 226, 10, 256),
        extra: it(28, 292, 24, 256),
    },
};

/// A time that asks: shrinks from 208 to 104 px tall; its second line fades out.
pub static PANE_B: PaneSpec = PaneSpec {
    label: "docs",
    value: "12:39",
    extra: "needs you",
    surface: INK,
    label_color: DARK_DIM,
    value_color: BG,
    icon_color: ORANGE,
    a: Layout {
        label: it(28, 40, 24, 256),
        value: it(26, 104, 56, 256),
        icon: it(0, 0, 48, 0),
        bar: it(28, 0, 6, 0),
        extra: it(28, 180, 24, 256),
    },
    b: Layout {
        label: it(28, 28, 20, 256),
        value: it(26, 84, 40, 256),
        icon: it(0, 0, 48, 0),
        bar: it(28, 0, 6, 0),
        extra: it(28, 96, 24, 0),
    },
};

/// Bench panes: 160 px tall (80 units) and 120 px tall (four stacked), all elements morphing.
pub static BENCH_160: PaneSpec = PaneSpec {
    label: "fix-auth",
    value: "Working",
    extra: "3 of 12 tests",
    surface: TRACK,
    label_color: DIM,
    value_color: INK,
    icon_color: ORANGE,
    a: Layout {
        label: it(28, 36, 20, 256),
        value: it(26, 98, 40, 256),
        icon: it(388, 14, 48, 256),
        bar: it(28, 112, 6, 256),
        extra: it(28, 148, 24, 0),
    },
    b: Layout {
        label: it(28, 40, 24, 256),
        value: it(26, 118, 56, 256),
        icon: it(372, 12, 64, 256),
        bar: it(28, 128, 8, 256),
        extra: it(28, 152, 24, 256),
    },
};
pub static BENCH_120: PaneSpec = PaneSpec {
    label: "fix-auth",
    value: "Working",
    extra: "",
    surface: TRACK,
    label_color: DIM,
    value_color: INK,
    icon_color: ORANGE,
    a: Layout {
        label: it(28, 30, 20, 256),
        value: it(26, 86, 40, 256),
        icon: it(388, 10, 48, 256),
        bar: it(28, 100, 5, 256),
        extra: it(28, 110, 20, 0),
    },
    b: Layout {
        label: it(28, 32, 24, 256),
        value: it(26, 100, 56, 256),
        icon: it(372, 8, 64, 256),
        bar: it(28, 108, 6, 256),
        extra: it(28, 110, 20, 0),
    },
};

#[inline]
fn lerp256(a: i32, b: i32, t: u32) -> i32 {
    (a << 8) + (((b - a) as i64 * t as i64) >> 8) as i32
}
#[inline]
fn lerp(a: i32, b: i32, t: u32) -> i32 {
    a + (((b - a) as i64 * t as i64) >> 16) as i32
}

/// Draws one pane at morph position `t` (0 = layout a, 65536 = layout b; eased by the caller).
/// `Snap`: the content shows layout a until the middle, then layout b (the lab's current rule).
pub fn pane(cmds: &mut Vec<Cmd>, rect: Rect, spec: &PaneSpec, t: u32, filt: Filter, extra: &str) {
    cmds.push(Cmd::RoundRect { rect, r: 24, color: spec.surface });
    let (la, lb, t) = if filt == Filter::Snap {
        if t < 32768 { (&spec.a, &spec.a, 0) } else { (&spec.b, &spec.b, 0) }
    } else {
        (&spec.a, &spec.b, t)
    };
    let text = |cmds: &mut Vec<Cmd>, a: &Item, b: &Item, fam: Family, color: u16, s: &str| {
        let op = lerp(a.alpha, b.alpha, t);
        if op <= 0 || s.is_empty() {
            return;
        }
        cmds.push(Cmd::Run {
            x: (rect.x << 8) + lerp256(a.x, b.x, t),
            y: (rect.y << 8) + lerp256(a.y, b.y, t),
            size16: lerp(a.size << 4, b.size << 4, t),
            fam,
            filter: filt,
            color,
            op: op as u32,
            text: Str::new(s),
        });
    };
    let med = Family::Text(&MEDIUM);
    let semi = Family::Text(&SEMIBOLD);
    // Bar: integer rect edges (the cheap case), a fill of 40 %.
    let (a, b) = (&la.bar, &lb.bar);
    if lerp(a.alpha, b.alpha, t) > 0 {
        let y = rect.y + lerp(a.y, b.y, t);
        let h = lerp(a.size, b.size, t).max(2);
        let w = rect.w - 2 * 28;
        cmds.push(Cmd::RoundRect { rect: Rect::new(rect.x + 28, y, w, h), r: h / 2, color: BAR_TRACK });
        cmds.push(Cmd::RoundRect { rect: Rect::new(rect.x + 28, y, w * 2 / 5, h), r: h / 2, color: INK });
    }
    text(cmds, &la.label, &lb.label, med, spec.label_color, spec.label);
    text(cmds, &la.value, &lb.value, semi, spec.value_color, spec.value);
    text(cmds, &la.extra, &lb.extra, med, spec.label_color, if extra.is_empty() { spec.extra } else { extra });
    let (a, b) = (&la.icon, &lb.icon);
    let op = lerp(a.alpha, b.alpha, t);
    if op > 0 {
        cmds.push(Cmd::Icon {
            x: (rect.x << 8) + lerp256(a.x, b.x, t),
            y: (rect.y << 8) + lerp256(a.y, b.y, t),
            size16: lerp(a.size << 4, b.size << 4, t),
            fam: Family::Icon(&SHRIMP),
            filter: filt,
            color: spec.icon_color,
            op: op as u32,
        });
    }
}

/// The split at position `s` (0..=65536): both panes and the gap between.
pub fn split(cmds: &mut Vec<Cmd>, s: u32, filt: Filter, extra: &str) {
    let ha = 208 + ((104 * s as i32) >> 16);
    let hb = PANES_H - ha;
    pane(cmds, Rect::new(PANE_X, TOP, PANE_W, ha), &PANE_A, s, filt, extra);
    pane(cmds, Rect::new(PANE_X, TOP + ha + GAP, PANE_W, hb), &PANE_B, s, filt, "");
}

// ---- the script -------------------------------------------------------------------------------

/// How a frame is written to the panel (spike #22, tearing). `mhz`: QSPI clock; `up`: bands are
/// written bottom to top; `dirty`: only the part of each band that differs from the last frame is
/// sent; `pace_us`: if not 0, the write of a 480-row frame is spread over this long (rows are handed
/// to the panel at the speed the scan beam would read them; needs 80 MHz); `sweep`: pace_us is swept
/// by the script (and shown in the caption).
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Mode {
    pub mhz: u32,
    pub up: bool,
    pub dirty: bool,
    pub pace_us: u32,
    pub sweep: bool,
}
pub const PLAIN: Mode = Mode { mhz: 40, up: false, dirty: false, pace_us: 0, sweep: false };

/// What the tearing parts draw: an edge sweeping at constant speed (20 px per 30 fps frame), or
/// the real two-pane morph without rests.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Content {
    /// Warm white on the left, black on the right; the edge moves left and right.
    VEdge,
    /// Warm white above, black below; the edge moves up and down.
    EdgeWhite,
    /// The same in orange.
    EdgeOrange,
    Morph,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// The tearing group.
    Tear(Content),
    /// Fast (700 ms) round trips, twice.
    Fast(Filter),
    /// Slow (4 s) round trip.
    Slow(Filter),
    Still,
}

pub struct Part {
    pub name: &'static str,
    pub kind: Kind,
    pub ms: i64,
    pub mode: Mode,
    /// Tearing parts: what is drawn (caption line 2). Log tag = the name's first word.
    pub sub: &'static str,
}

/// Frame period of a part in µs: 30 fps, except the paced morph, which the C6 can only render and
/// spread in time at 20 fps (exactly three panel refreshes).
pub fn frame_us(part: &Part) -> i64 {
    if matches!(part.kind, Kind::Tear(Content::Morph)) && part.mode.pace_us > 0 { 50_000 } else { 33_333 }
}

/// The first N_TEAR parts are the tearing group; the original ten parts follow.
pub const N_TEAR: usize = 28;

pub static PARTS: [Part; 38] = [
    Part { name: "T0 plain, 40 MHz (as today)", kind: Kind::Tear(Content::VEdge), ms: 6000, mode: PLAIN, sub: "white edge left-right" },
    Part { name: "T0r plain, written bottom to top", kind: Kind::Tear(Content::VEdge), ms: 6000, mode: Mode { up: true, ..PLAIN }, sub: "white edge left-right" },
    Part { name: "T2 changed parts only, 40 MHz", kind: Kind::Tear(Content::VEdge), ms: 6000, mode: Mode { dirty: true, ..PLAIN }, sub: "white edge left-right" },
    Part { name: "T3 80 MHz, whole frame", kind: Kind::Tear(Content::VEdge), ms: 6000, mode: Mode { mhz: 80, ..PLAIN }, sub: "white edge left-right" },
    Part { name: "T4 80 MHz, changed parts only", kind: Kind::Tear(Content::VEdge), ms: 6000, mode: Mode { mhz: 80, dirty: true, ..PLAIN }, sub: "white edge left-right" },
    Part { name: "T5 80 MHz, paced to 15.8 ms", kind: Kind::Tear(Content::VEdge), ms: 6000, mode: Mode { mhz: 80, pace_us: 15800, ..PLAIN }, sub: "white edge left-right" },
    Part { name: "T6 paced sweep", kind: Kind::Tear(Content::VEdge), ms: 17000, mode: Mode { mhz: 80, pace_us: 16000, sweep: true, ..PLAIN }, sub: "white edge left-right" },
    Part { name: "T0 plain, 40 MHz (as today)", kind: Kind::Tear(Content::EdgeWhite), ms: 6000, mode: PLAIN, sub: "white edge up-down" },
    Part { name: "T0r plain, written bottom to top", kind: Kind::Tear(Content::EdgeWhite), ms: 6000, mode: Mode { up: true, ..PLAIN }, sub: "white edge up-down" },
    Part { name: "T2 changed parts only, 40 MHz", kind: Kind::Tear(Content::EdgeWhite), ms: 6000, mode: Mode { dirty: true, ..PLAIN }, sub: "white edge up-down" },
    Part { name: "T3 80 MHz, whole frame", kind: Kind::Tear(Content::EdgeWhite), ms: 6000, mode: Mode { mhz: 80, ..PLAIN }, sub: "white edge up-down" },
    Part { name: "T4 80 MHz, changed parts only", kind: Kind::Tear(Content::EdgeWhite), ms: 6000, mode: Mode { mhz: 80, dirty: true, ..PLAIN }, sub: "white edge up-down" },
    Part { name: "T5 80 MHz, paced to 15.8 ms", kind: Kind::Tear(Content::EdgeWhite), ms: 6000, mode: Mode { mhz: 80, pace_us: 15800, ..PLAIN }, sub: "white edge up-down" },
    Part { name: "T6 paced sweep", kind: Kind::Tear(Content::EdgeWhite), ms: 17000, mode: Mode { mhz: 80, pace_us: 16000, sweep: true, ..PLAIN }, sub: "white edge up-down" },
    Part { name: "T0 plain, 40 MHz (as today)", kind: Kind::Tear(Content::EdgeOrange), ms: 6000, mode: PLAIN, sub: "orange edge up-down" },
    Part { name: "T0r plain, written bottom to top", kind: Kind::Tear(Content::EdgeOrange), ms: 6000, mode: Mode { up: true, ..PLAIN }, sub: "orange edge up-down" },
    Part { name: "T2 changed parts only, 40 MHz", kind: Kind::Tear(Content::EdgeOrange), ms: 6000, mode: Mode { dirty: true, ..PLAIN }, sub: "orange edge up-down" },
    Part { name: "T3 80 MHz, whole frame", kind: Kind::Tear(Content::EdgeOrange), ms: 6000, mode: Mode { mhz: 80, ..PLAIN }, sub: "orange edge up-down" },
    Part { name: "T4 80 MHz, changed parts only", kind: Kind::Tear(Content::EdgeOrange), ms: 6000, mode: Mode { mhz: 80, dirty: true, ..PLAIN }, sub: "orange edge up-down" },
    Part { name: "T5 80 MHz, paced to 15.8 ms", kind: Kind::Tear(Content::EdgeOrange), ms: 6000, mode: Mode { mhz: 80, pace_us: 15800, ..PLAIN }, sub: "orange edge up-down" },
    Part { name: "T6 paced sweep", kind: Kind::Tear(Content::EdgeOrange), ms: 17000, mode: Mode { mhz: 80, pace_us: 16000, sweep: true, ..PLAIN }, sub: "orange edge up-down" },
    Part { name: "T0 plain, 40 MHz (as today)", kind: Kind::Tear(Content::Morph), ms: 6000, mode: PLAIN, sub: "the real morph (A3)" },
    Part { name: "T0r plain, written bottom to top", kind: Kind::Tear(Content::Morph), ms: 6000, mode: Mode { up: true, ..PLAIN }, sub: "the real morph (A3)" },
    Part { name: "T2 changed parts only, 40 MHz", kind: Kind::Tear(Content::Morph), ms: 6000, mode: Mode { dirty: true, ..PLAIN }, sub: "the real morph (A3)" },
    Part { name: "T3 80 MHz, whole frame", kind: Kind::Tear(Content::Morph), ms: 6000, mode: Mode { mhz: 80, ..PLAIN }, sub: "the real morph (A3)" },
    Part { name: "T4 80 MHz, changed parts only", kind: Kind::Tear(Content::Morph), ms: 6000, mode: Mode { mhz: 80, dirty: true, ..PLAIN }, sub: "the real morph (A3)" },
    Part { name: "T5 80 MHz, paced to 15.8 ms", kind: Kind::Tear(Content::Morph), ms: 6000, mode: Mode { mhz: 80, pace_us: 15800, ..PLAIN }, sub: "real morph (A3), 20 fps" },
    Part { name: "T6 paced sweep", kind: Kind::Tear(Content::Morph), ms: 17000, mode: Mode { mhz: 80, pace_us: 16000, sweep: true, ..PLAIN }, sub: "real morph (A3), 20 fps" },
    Part { name: "A1 snap (content jumps once)", kind: Kind::Fast(Filter::Snap), ms: 6000, mode: PLAIN, sub: "" },
    Part { name: "A2 morph: NN from larger", kind: Kind::Fast(Filter::NnLarger), ms: 6000, mode: PLAIN, sub: "" },
    Part { name: "A3 morph: bilinear, larger", kind: Kind::Fast(Filter::BilinLarger), ms: 6000, mode: PLAIN, sub: "" },
    Part { name: "A4 morph: bilinear, nearest", kind: Kind::Fast(Filter::BilinNearest), ms: 6000, mode: PLAIN, sub: "" },
    Part { name: "A5 morph: blend of 2 sizes", kind: Kind::Fast(Filter::Blend), ms: 6000, mode: PLAIN, sub: "" },
    Part { name: "B1 slow 4 s: bilinear, larger", kind: Kind::Slow(Filter::BilinLarger), ms: 11000, mode: PLAIN, sub: "" },
    Part { name: "B2 slow 4 s: bilinear, nearest", kind: Kind::Slow(Filter::BilinNearest), ms: 11000, mode: PLAIN, sub: "" },
    Part { name: "B3 slow 4 s: blend of 2 sizes", kind: Kind::Slow(Filter::Blend), ms: 11000, mode: PLAIN, sub: "" },
    Part { name: "B4 slow 4 s: NN from larger", kind: Kind::Slow(Filter::NnLarger), ms: 11000, mode: PLAIN, sub: "" },
    Part { name: "C still: 72 px vs baked 56/88", kind: Kind::Still, ms: 8000, mode: PLAIN, sub: "" },
];

/// What is on screen `t_ms` into a part. `s` is the eased split position (0..=65536), `moving`
/// is true inside a transition.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct View {
    pub filter: Filter,
    pub s: u32,
    pub moving: bool,
    /// Tearing parts: the paced write time for a 480-row frame in µs (0 = not paced).
    pub pace_us: u32,
}

fn ease(p_num: i64, p_den: i64) -> u32 {
    // p in 0..1 as a fraction; the 257-entry table interpolated linearly.
    let x = (p_num.clamp(0, p_den) * 256 * 256) / p_den; // 0..=65536 in 1/256 steps of 1/256
    let i = (x >> 8) as usize;
    let f = (x & 255) as u32;
    let (a, b) = (font::EASE[i.min(256)], font::EASE[(i + 1).min(256)]);
    (a as i64 + ((b as i64 - a as i64) * f as i64 >> 8)) as u32
}

/// 0..=65536..0 at constant speed over `period_ms`.
fn tri(t_ms: i64, period_ms: i64) -> u32 {
    let t = t_ms % period_ms;
    let h = period_ms / 2;
    let x = if t < h { t } else { period_ms - t };
    ((x * 65536) / h) as u32
}

pub fn view(part: &Part, t_ms: i64) -> View {
    match part.kind {
        Kind::Tear(c) => {
            // Edges: 400 px in 667 ms = 20 px per 30 fps frame. The morph: 700 ms each way, no rests.
            let s = match c {
                Content::Morph => {
                    let t = t_ms % 1400;
                    if t < 700 { ease(t, 700) } else { 65536 - ease(t - 700, 700) }
                }
                _ => tri(t_ms, 1334),
            };
            let pace_us = if part.mode.sweep { 14000 + (6000 * tri(t_ms, 16000) as u64 / 65536) as u32 } else { part.mode.pace_us };
            View { filter: Filter::BilinLarger, s, moving: true, pace_us }
        }
        Kind::Still => View { filter: Filter::Snap, s: 0, moving: false, pace_us: 0 },
        Kind::Fast(f) => {
            let t = t_ms % 3000;
            let (s, moving) = match t {
                0..=499 => (0, false),
                500..=1199 => (ease(t - 500, 700), true),
                1200..=1799 => (65536, false),
                1800..=2499 => (65536 - ease(t - 1800, 700), true),
                _ => (0, false),
            };
            View { filter: f, s, moving, pace_us: 0 }
        }
        Kind::Slow(f) => {
            let (s, moving) = match t_ms {
                0..=999 => (0, false),
                1000..=4999 => (ease(t_ms - 1000, 4000), true),
                5000..=5999 => (65536, false),
                6000..=9999 => (65536 - ease(t_ms - 6000, 4000), true),
                _ => (0, false),
            };
            View { filter: f, s, moving, pace_us: 0 }
        }
    }
}

/// Still comparison: the same word at 72 px by each filter, next to the baked 56 and 88.
fn compare(cmds: &mut Vec<Cmd>) {
    let semi = Family::Text(&SEMIBOLD);
    let cells: [(&str, i32, Filter); 6] = [
        ("baked 56", 56, Filter::Snap),
        ("baked 88", 88, Filter::Snap),
        ("72: NN from larger", 72, Filter::NnLarger),
        ("72: bilinear, larger", 72, Filter::BilinLarger),
        ("72: bilinear, nearest", 72, Filter::BilinNearest),
        ("72: blend of 2 sizes", 72, Filter::Blend),
    ];
    cmds.push(Cmd::RoundRect { rect: Rect::new(239, TOP, 2, 480 - TOP), r: 0, color: TRACK });
    for row in 0..3 {
        cmds.push(Cmd::RoundRect { rect: Rect::new(0, TOP + row * 140, 480, 2), r: 0, color: TRACK });
    }
    for (i, (name, size, filt)) in cells.iter().enumerate() {
        let (cx, cy) = ((i as i32 % 2) * 240, TOP + 2 + (i as i32 / 2) * 140);
        cmds.push(Cmd::Text { x: cx + 12, y: cy + 22, font: &font::MEDIUM_20, color: ORANGE, text: Str::new(name) });
        cmds.push(Cmd::Run {
            x: (cx + 12) << 8,
            y: (cy + 122) << 8,
            size16: size * 16,
            fam: semi,
            filter: *filt,
            color: INK,
            op: 256,
            text: Str::new("Done"),
        });
    }
}

pub fn caption(cmds: &mut Vec<Cmd>, idx: usize, paused: bool, pace_us: u32) {
    cmds.push(Cmd::RoundRect { rect: Rect::new(0, 0, 480, TOP), r: 0, color: BG });
    if let Kind::Tear(_) = PARTS[idx].kind {
        let p = &PARTS[idx];
        let name = if p.mode.sweep { format!("T6 paced: {}.{} ms", pace_us / 1000, (pace_us % 1000) / 100) } else { p.name.to_string() };
        cmds.push(Cmd::Text { x: 12, y: 26, font: &font::MEDIUM_24, color: INK, text: Str::new(&name) });
        cmds.push(Cmd::Text { x: 12, y: 48, font: &font::MEDIUM_20, color: ORANGE, text: Str::new(p.sub) });
        if paused {
            cmds.push(Cmd::Text { x: 412, y: 48, font: &font::MEDIUM_20, color: INK, text: Str::new("HOLD") });
        }
        return;
    }
    cmds.push(Cmd::Text { x: 12, y: 26, font: &font::MEDIUM_24, color: INK, text: Str::new(PARTS[idx].name) });
    cmds.push(Cmd::Text {
        x: 12,
        y: 48,
        font: &font::MEDIUM_20,
        color: HINT,
        text: Str::new("KEY next  BOOT pause  hold: off"),
    });
    if paused {
        cmds.push(Cmd::Text { x: 392, y: 48, font: &font::MEDIUM_20, color: ORANGE, text: Str::new("PAUSED") });
    }
}

/// The whole screen for a part at a view (caption included).
pub fn screen(idx: usize, v: &View, paused: bool, extra: &str) -> Vec<Cmd> {
    let mut cmds = Vec::new();
    caption(&mut cmds, idx, paused, v.pace_us);
    match PARTS[idx].kind {
        Kind::Still => compare(&mut cmds),
        Kind::Tear(Content::Morph) => split(&mut cmds, v.s, v.filter, extra),
        Kind::Tear(Content::VEdge) => {
            let x = 40 + ((400 * v.s as i32) >> 16);
            cmds.push(Cmd::RoundRect { rect: Rect::new(0, TOP, x, 480 - TOP), r: 0, color: INK });
        }
        Kind::Tear(c) => {
            let y = TOP + 40 + (((480 - TOP - 80) * v.s as i32) >> 16);
            let color = if c == Content::EdgeOrange { ORANGE } else { INK };
            cmds.push(Cmd::RoundRect { rect: Rect::new(0, TOP, 480, y - TOP), r: 0, color });
        }
        _ => split(&mut cmds, v.s, v.filter, extra),
    }
    cmds
}
