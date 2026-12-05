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

/// The order a frame's pieces go to the panel (spike #22, follow-up 2).
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Order {
    /// Row bands, top to bottom.
    Rows,
    /// Narrow full-height (or zone-high) column strips, left to right.
    ColsLtr,
    /// The same, right to left.
    ColsRtl,
    /// Row bands, bottom to top.
    RowsUp,
}

/// How the edge writer (not the old `frame`) sends a frame. Edge contents: only the zone around the
/// edge's old and new place is rewritten, as pieces in `order`. Morph: the whole pane area, as pieces.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct EMode {
    pub order: Order,
    /// Ramp length (edge contents) in half steps of the edge's displacement per frame:
    /// 0 = hard edge, 2 = one step, 4 = two steps, 8 = four steps.
    pub ramp_x2: u32,
    /// Frames per second (30 or 60).
    pub fps: u32,
    /// Pieces are handed over at the speed of a scan of 480 px in this long (0 = as fast as possible).
    pub pace_us: u32,
    /// Morph: the rows around the two pane edges go 1 = first, 2 = last, 0 = in order with the rest.
    pub zone: u8,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Geo {
    /// A full-width wipe from black to warm white and back, written in this order over 40 ms.
    Wipe(Order),
    /// Static full white (to film the panel's own emission pattern).
    White,
    /// Static mid grey.
    Grey,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// The tearing group.
    Tear(Content),
    /// The scan geometry tests.
    Geo(Geo),
    /// Fast (700 ms) round trips, twice.
    Fast(Filter),
    /// Slow (4 s) round trip.
    Slow(Filter),
    Still,
}

pub struct Part {
    pub name: &'static str,
    /// Short unique tag for the log (T0, E1, E2r, ...).
    pub tag: &'static str,
    pub kind: Kind,
    pub ms: i64,
    pub mode: Mode,
    /// Tearing parts: what is drawn (caption line 2). Log tag = the name's first word.
    pub sub: &'static str,
    /// Some = drawn by the edge writer.
    pub e: Option<EMode>,
}

/// Frame period of a part in µs: 30 fps, except the paced morph, which the C6 can only render and
/// spread in time at 20 fps (exactly three panel refreshes), and the 60 fps edge modes.
pub fn frame_us(part: &Part) -> i64 {
    if let Some(e) = part.e {
        return if e.fps == 60 { 16_667 } else { 33_333 };
    }
    if matches!(part.kind, Kind::Tear(Content::Morph)) && part.mode.pace_us > 0 { 50_000 } else { 33_333 }
}

/// The length of one wipe in µs (the geometry tests).
pub const WIPE_US: i64 = 40_000;

/// The first N_TEAR parts are the edge group and the geometry tests; the original ten parts follow.
pub const N_TEAR: usize = 34;
/// The geometry tests are the last six of them.
pub const N_EDGE: usize = 28;

const M40: Mode = PLAIN;
const M80: Mode = Mode { mhz: 80, ..PLAIN };
const T5: Mode = Mode { mhz: 80, pace_us: 15800, ..PLAIN };
const SCAN_US: u32 = 16_700;

const fn em(order: Order, ramp_x2: u32, fps: u32, pace_us: u32, zone: u8) -> Option<EMode> {
    Some(EMode { order, ramp_x2, fps, pace_us, zone })
}
const E1: Option<EMode> = em(Order::Rows, 0, 30, 0, 0);
const E2: Option<EMode> = em(Order::ColsLtr, 0, 30, SCAN_US, 0);
const E2R: Option<EMode> = em(Order::ColsRtl, 0, 30, SCAN_US, 0);
const E3A: Option<EMode> = em(Order::Rows, 2, 30, 0, 0);
const E3B: Option<EMode> = em(Order::Rows, 4, 30, 0, 0);
const E3C: Option<EMode> = em(Order::Rows, 8, 30, 0, 0);
const E4: Option<EMode> = em(Order::Rows, 0, 60, 0, 0);
const E34: Option<EMode> = em(Order::Rows, 4, 60, 0, 0);
// The morph: it cannot keep up with a scan, so its column strips are not paced.
const M1F: Option<EMode> = em(Order::Rows, 0, 30, 0, 1);
const M1L: Option<EMode> = em(Order::Rows, 0, 30, 0, 2);
const M2: Option<EMode> = em(Order::ColsLtr, 0, 30, 0, 0);
const M2R: Option<EMode> = em(Order::ColsRtl, 0, 30, 0, 0);

macro_rules! tp {
    ($name:expr, $tag:expr, $c:expr, $mode:expr, $sub:expr, $e:expr) => {
        Part { name: $name, tag: $tag, kind: Kind::Tear($c), ms: 6000, mode: $mode, sub: $sub, e: $e }
    };
}
macro_rules! gp {
    ($name:expr, $tag:expr, $g:expr, $sub:expr) => {
        Part { name: $name, tag: $tag, kind: Kind::Geo($g), ms: 8000, mode: M40, sub: $sub, e: None }
    };
}
macro_rules! op {
    ($name:expr, $kind:expr, $ms:expr) => {
        Part { name: $name, tag: "", kind: $kind, ms: $ms, mode: PLAIN, sub: "", e: None }
    };
}

use Content::{EdgeOrange as CO, EdgeWhite as CW, Morph as CM, VEdge as CV};

pub static PARTS: [Part; 44] = [
    // ---- the edge group: white edge moving up and down (the same set of modes on four contents)
    tp!("T0 as today: whole frame, 40 MHz", "T0", CW, M40, "white edge up-down", None),
    tp!("T5 rows paced to the scan, 80 MHz", "T5", CW, T5, "white edge up-down", None),
    tp!("E1 burst: changed rows in one go", "E1", CW, M40, "white edge up-down", E1),
    tp!("E1 burst, 80 MHz (over spec)", "E1h", CW, M80, "white edge up-down", E1),
    tp!("E2 columns left to right, paced", "E2", CW, M40, "white edge up-down", E2),
    tp!("E2 columns right to left, paced", "E2r", CW, M40, "white edge up-down", E2R),
    tp!("E3 soft edge: ramp = 1 step", "E3a", CW, M40, "white edge up-down", E3A),
    tp!("E3 soft edge: ramp = 2 steps", "E3b", CW, M40, "white edge up-down", E3B),
    tp!("E3 soft edge: ramp = 4 steps", "E3c", CW, M40, "white edge up-down", E3C),
    tp!("E4 burst at 60 fps (half steps)", "E4", CW, M40, "white edge up-down", E4),
    tp!("E3+E4 60 fps, ramp = 2 steps", "E34", CW, M40, "white edge up-down", E34),
    // ---- orange edge
    tp!("T0 as today: whole frame, 40 MHz", "T0", CO, M40, "orange edge up-down", None),
    tp!("E1 burst: changed rows in one go", "E1", CO, M40, "orange edge up-down", E1),
    tp!("E2 columns left to right, paced", "E2", CO, M40, "orange edge up-down", E2),
    tp!("E2 columns right to left, paced", "E2r", CO, M40, "orange edge up-down", E2R),
    tp!("E3 soft edge: ramp = 2 steps", "E3b", CO, M40, "orange edge up-down", E3B),
    tp!("E4 burst at 60 fps (half steps)", "E4", CO, M40, "orange edge up-down", E4),
    // ---- white edge moving left and right
    tp!("T0 as today: whole frame, 40 MHz", "T0", CV, M40, "white edge left-right", None),
    tp!("E1 burst: changed columns in one go", "E1", CV, M40, "white edge left-right", E1),
    tp!("E2 columns left to right, paced", "E2", CV, M40, "white edge left-right", E2),
    tp!("E2 columns right to left, paced", "E2r", CV, M40, "white edge left-right", E2R),
    tp!("E3 soft edge: ramp = 2 steps", "E3b", CV, M40, "white edge left-right", E3B),
    // ---- the real morph
    tp!("T0 as today: whole frame, 40 MHz", "T0", CM, M40, "the real morph (A3)", None),
    tp!("T5 rows paced to the scan, 80 MHz", "T5", CM, T5, "real morph (A3), 20 fps", None),
    tp!("E1 edge rows first, then the rest", "E1f", CM, M40, "the real morph (A3)", M1F),
    tp!("E1 edge rows last, after the rest", "E1l", CM, M40, "the real morph (A3)", M1L),
    tp!("E2 columns left to right", "E2", CM, M40, "the real morph (A3)", M2),
    tp!("E2 columns right to left", "E2r", CM, M40, "the real morph (A3)", M2R),
    // ---- scan geometry: look at the boundary of each wipe (film it in slow motion)
    gp!("G1 wipe top to bottom, 40 ms", "G1", Geo::Wipe(Order::Rows), "level or tilted? (see README)"),
    gp!("G2 wipe bottom to top, 40 ms", "G2", Geo::Wipe(Order::RowsUp), "level or tilted? (see README)"),
    gp!("G3 wipe left to right, 40 ms", "G3", Geo::Wipe(Order::ColsLtr), "upright or tilted? (see README)"),
    gp!("G4 wipe right to left, 40 ms", "G4", Geo::Wipe(Order::ColsRtl), "upright or tilted? (see README)"),
    gp!("G5 static white (film 240 fps)", "G5", Geo::White, "emission bands: which way?"),
    gp!("G6 static grey (film 240 fps)", "G6", Geo::Grey, "emission bands: which way?"),
    op!("A1 snap (content jumps once)", Kind::Fast(Filter::Snap), 6000),
    op!("A2 morph: NN from larger", Kind::Fast(Filter::NnLarger), 6000),
    op!("A3 morph: bilinear, larger", Kind::Fast(Filter::BilinLarger), 6000),
    op!("A4 morph: bilinear, nearest", Kind::Fast(Filter::BilinNearest), 6000),
    op!("A5 morph: blend of 2 sizes", Kind::Fast(Filter::Blend), 6000),
    op!("B1 slow 4 s: bilinear, larger", Kind::Slow(Filter::BilinLarger), 11000),
    op!("B2 slow 4 s: bilinear, nearest", Kind::Slow(Filter::BilinNearest), 11000),
    op!("B3 slow 4 s: blend of 2 sizes", Kind::Slow(Filter::Blend), 11000),
    op!("B4 slow 4 s: NN from larger", Kind::Slow(Filter::NnLarger), 11000),
    op!("C still: 72 px vs baked 56/88", Kind::Still, 8000),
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
        Kind::Geo(g) => {
            // Wipes: warm white for 800 ms, black for 800 ms (1.25 changes a second, well under the
            // 3 Hz flash limit); the static parts never change.
            let s = match g {
                Geo::Wipe(_) => if t_ms % 1600 < 800 { 0 } else { 65536 },
                _ => 0,
            };
            View { filter: Filter::Snap, s, moving: matches!(g, Geo::Wipe(_)), pace_us: WIPE_US as u32 }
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


// ---- edges for the edge writer ------------------------------------------------------------------

/// The edge's place in 1/256 px (rows for the up-down edges, columns for the left-right one), the
/// same place `screen` draws it at when rounded down.
pub fn edge_pos256(c: Content, s: u32) -> i32 {
    match c {
        Content::VEdge => (40 << 8) + ((400i64 * 256 * s as i64) >> 16) as i32,
        _ => ((TOP + 40) << 8) + (((480 - TOP - 80) as i64 * 256 * s as i64) >> 16) as i32,
    }
}

/// How far the edge moves in one frame of `period_us`, in 1/256 px (the sweep takes 667 ms one way).
pub fn disp256(c: Content, period_us: i64) -> i32 {
    let span = match c {
        Content::VEdge => 400i64,
        _ => (480 - TOP - 80) as i64,
    };
    (span * 256 * period_us / 667_000) as i32
}

/// How much of pixel `i` (centre at i + 0.5) is warm white / orange, 0..=256, when everything before
/// the edge is the colour: a hard edge at `p` or, with `len` > 0, a linear ramp of that length
/// centred on `p` (all in 1/256 px).
pub fn coverage(i: i32, p: i32, len: i32) -> u32 {
    let centre = (i << 8) + 128;
    if len <= 0 {
        return if centre < p { 256 } else { 0 };
    }
    let (lo, hi) = (p - len / 2, p + len / 2);
    if centre <= lo {
        256
    } else if centre >= hi {
        0
    } else {
        (((hi - centre) as i64 * 256) / len as i64) as u32
    }
}

/// The rows around the two pane edges of the morph at positions `s0` and `s1`: (first, one past
/// the last), including the gap between the panes and a little margin for the rounded corners.
pub fn morph_zone(s0: u32, s1: u32) -> (i32, i32) {
    let h = |s: u32| 208 + ((104 * s as i32) >> 16);
    let (a, b) = (h(s0).min(h(s1)), h(s0).max(h(s1)));
    ((TOP + a - 2) & !1, (TOP + b + GAP + 2 + 1) & !1)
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
    if matches!(PARTS[idx].kind, Kind::Tear(_) | Kind::Geo(_)) {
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
        Kind::Geo(g) => {
            let color = match g {
                Geo::Grey => rgb(0x808080),
                _ => INK,
            };
            // Wipes: s = 0 is the warm-white state, s = 65536 the black one.
            if !matches!(g, Geo::Wipe(_)) || v.s == 0 {
                cmds.push(Cmd::RoundRect { rect: PANES_AREA, r: 0, color });
            }
        }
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
