//! **The C6 estimate**: what a frame costs on the ESP32-C6, from the work the rasterizer does
//! (`raster::draw_counted`: pixels and texels by kind) weighted with costs measured on the
//! board, instead of the host's own timings (an x86 core with an FPU and wide stores ranks some
//! kinds of work very differently: scaled text, square roots, blends).
//!
//! A frame is drawn the way `crates/shrimp-firmware/src/screen.rs` does it: the screen's black
//! fill left out, 48-column strips right to left, a strip whose nearby commands did not change
//! skipped and one whose commands changed in place drawn only in the rows they reach (the same
//! rules, copied: [`changed_rows`]), two strip buffers (one renders while the other is on the
//! wire), each strip held until the panel's scan has passed it. Busy = compose + that.
//!
//! The weights ([`Weights::C6`]) and where each comes from are documented on the fields; the
//! model's error against the board's frames is in `docs/agents/core.md`. It ranks and sizes
//! changes; it does not replace a measurement on the board.

use crate::Step;
use shrimp_core::display::{Cmd, DisplayList, PxRect};
use shrimp_core::morph::{Morph, Options as MorphOptions};
use shrimp_core::raster::{draw_counted, Area, Options, Work};
use shrimp_core::tokens::Surface;

/// The firmware's strip width (`screen::STRIP_W`).
pub const STRIP_W: i32 = 48;
/// The panel's scan, ns a column (`screen::COLUMN_SCAN_NS`).
const COLUMN_SCAN_NS: f64 = 34_722.0;

/// Cost per unit of work on the C6 (160 MHz RV32IMAC, no FPU, release build), ns.
///
/// Where they come from: the board's `bench` of #35 (a working agent at full screen, catalog
/// version 1: clearing 1.2 ms, fills 10, text 12, the shrimp glyph scaled 10 bilinear and 7
/// nearest, each with the clear), its synthetic fills (an opaque full-screen fill 2.7 ms
/// without a clip, a 50 % one 46 ms; the corner table took 7 ms of square roots out of a
/// fill under the screen's corners) and spike #22's ratios (scaled text 1.1 to 1.3 times crisp
/// text nearest, 1.7 to 2.1 bilinear). Counted on the same scene with `main`'s core, the work
/// of each part fixes its weights; `docs/agents/core.md` has the derivation and the error.
#[derive(Clone, Copy, Debug)]
pub struct Weights {
    /// A pixel cleared to black (a memset): 1.2 ms for the screen.
    pub cleared: f64,
    /// A pixel of an opaque run: (2.7 − 1.2) ms for the screen.
    pub solid: f64,
    /// A pixel stored at full coverage by a blit or an edge.
    pub store: f64,
    /// A blended pixel: 46 ms for a 50 % fill of the screen.
    pub blend: f64,
    /// One coverage evaluation of a rounded edge (its square root counted apart).
    pub edge: f64,
    /// An integer square root: 7 ms for the 2,968 the corner table saved.
    pub sqrt: f64,
    /// A rounded rectangle's span on a row through its corners; and
    pub curve: f64,
    /// a row a fill or a stroke walks outside its solid block: both from the fills' 10 ms.
    pub row: f64,
    /// A texel read by the crisp blit (empty ones included): from the text's 12 ms. A pixel
    /// of the nearest-neighbour blit (one texel read, the same loop) is counted the same.
    pub texel: f64,
    /// A character of a text run looked at in a strip (its kerning and mask found by binary
    /// search in flash, its pen in 64-bit arithmetic): set so that scaled text costs what #22
    /// measured against crisp text (with `texel` it shares the text's 12 ms).
    pub char: f64,
    /// A column of the scaled blit's vertical pass, and a pixel of its horizontal pass,
    /// nearest neighbour: from the glyph's 7 ms;
    pub scaled_nearest: f64,
    /// the same bilinear (two texels a column, two taps a pixel): from its 10 ms.
    pub scaled_bilinear: f64,
    /// A command reaching a strip.
    pub cmd: f64,
    /// A pixel on the wire (40 MHz QSPI: 21.4 ms for 480 × 424, spike #22).
    pub wire: f64,
    /// Composing a frame's display list (#35: 1.6 to 2.5 ms a frame in a move).
    pub compose: f64,
}

impl Weights {
    /// See each field.
    pub const C6: Weights = Weights {
        cleared: 5.2,
        solid: 6.5,
        store: 20.0,
        blend: 200.0,
        edge: 300.0,
        sqrt: 2_400.0,
        curve: 1_370.0,
        row: 1_370.0,
        texel: 320.0,
        char: 12_000.0,
        scaled_nearest: 190.0,
        scaled_bilinear: 290.0,
        cmd: 2_000.0,
        wire: 105.0,
        compose: 2_000_000.0,
    };

    /// Render time of some work, ns.
    pub fn render(&self, w: &Work, nearest: bool) -> f64 {
        let scaled = if nearest {
            self.scaled_nearest
        } else {
            self.scaled_bilinear
        };
        w.cleared as f64 * self.cleared
            + w.solid as f64 * self.solid
            + w.stores as f64 * self.store
            + w.blends as f64 * self.blend
            + w.edges as f64 * self.edge
            + w.sqrts as f64 * self.sqrt
            + w.curves as f64 * self.curve
            + w.rows as f64 * self.row
            + (w.texels + w.nearest) as f64 * self.texel
            + (w.columns + w.scaled) as f64 * scaled
            + w.chars as f64 * self.char
            + w.cmds as f64 * self.cmd
    }
}

/// One frame on the C6, estimated.
#[derive(Clone, Copy, Debug, Default)]
pub struct Frame {
    /// The work of every strip drawn.
    pub work: Work,
    pub strips: u32,
    /// Rows drawn, summed over the strips.
    pub rows: u32,
    /// Rasterizing, ms.
    pub render_ms: f64,
    /// Compose + render + wire, as the firmware's `busy`, ms.
    pub busy_ms: f64,
}

/// How far (1/16 px) a command may draw past its bounds (`screen::reach`).
fn reach(c: &Cmd) -> i32 {
    match c {
        Cmd::Text(t) => t.size / 3 + 2 * 16,
        _ => 2 * 16,
    }
}

/// The commands that can change the pixels of `strip` (`screen::near`).
fn near<'a>(list: &'a DisplayList, strip: &'a PxRect) -> impl Iterator<Item = Option<&'a Cmd>> {
    let grown = |b: PxRect, m: i32| PxRect {
        x: b.x - m,
        y: b.y - m,
        w: b.w + 2 * m,
        h: b.h + 2 * m,
    };
    list.cmds.iter().filter_map(move |c| match c.bounds() {
        None => Some(Some(c)),
        Some(b) if matches!(c, Cmd::Clip { .. }) => {
            Some(grown(b, 16).intersects(strip).then_some(c))
        }
        Some(b) => grown(b, reach(c)).intersects(strip).then_some(Some(c)),
    })
}

/// The rows of `strip` that differ between two lists (`screen::changed_rows`, same rules).
pub fn changed_rows(
    old: &DisplayList,
    new: &DisplayList,
    strip: &PxRect,
) -> Option<Vec<(i32, i32)>> {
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
        for c in [*x, *y].into_iter().flatten() {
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
            Some(last) if y0 <= last.1 + 48 => last.1 = last.1.max(y1),
            _ => merged.push((y0, y1)),
        }
    }
    (!merged.is_empty()).then_some(merged)
}

/// The list as the firmware draws it: without the screen's black fill.
pub fn as_drawn(mut list: DisplayList) -> DisplayList {
    if let Some(Cmd::Fill {
        rect,
        color,
        alpha: 255,
        ..
    }) = list.cmds.get(1)
    {
        if *rect == PxRect::screen() && *color == Surface::Black.colors().background {
            list.cmds.remove(1);
        }
    }
    list
}

/// One frame drawn after `old` (None: everything), as the firmware's `Screen::show`.
pub fn frame(old: Option<&DisplayList>, list: &DisplayList, opts: &Options, w: &Weights) -> Frame {
    let nearest = opts.filter == shrimp_core::raster::Filter::Nearest;
    let mut buf = vec![0u16; (STRIP_W * Area::screen().h) as usize];
    let mut f = Frame::default();
    let pace = STRIP_W as f64 * COLUMN_SCAN_NS;
    // ns: the CPU's clock after compose, and when the wire is free.
    let (mut t, mut wire_free) = (w.compose, 0.0f64);
    for (i, strip) in Area::screen().columns(STRIP_W).enumerate() {
        let areas: Vec<Area> = match old {
            None => vec![strip],
            Some(old) => {
                let px = PxRect {
                    x: strip.x * 16,
                    y: strip.y * 16,
                    w: strip.w * 16,
                    h: strip.h * 16,
                };
                let Some(rows) = changed_rows(old, list, &px) else {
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
            let work = draw_counted(list, area, &mut buf, opts);
            let r = w.render(&work, nearest);
            f.work.add(&work);
            f.render_ms += r / 1e6;
            f.strips += 1;
            f.rows += area.h as u32;
            t += r;
            // Held until the scan has passed (`paced`), and until the other buffer has left.
            let start = t.max(w.compose + i as f64 * pace).max(wire_free);
            wire_free = start + area.pixels() as f64 * w.wire;
            t = start;
        }
    }
    f.busy_ms = wire_free.max(t) / 1e6;
    f
}

/// A whole frame drawn from scratch (no partial redraw), as the firmware's `bench` times it.
pub fn whole(list: &DisplayList, opts: &Options, w: &Weights) -> Frame {
    frame(None, &as_drawn(list.clone()), opts, w)
}

/// The frames of a move on the board: 20 fps at speed 2 (the token's duration halved), the
/// tokens' easing; each frame drawn after the one before (partial redraw), the last one the
/// rest frame (bilinear, the firmware's rest path). Starts from `a`'s rest frame on screen.
pub fn move_frames(
    a: &Step,
    b: &Step,
    scope: MorphOptions,
    opts: &Options,
    w: &Weights,
) -> Vec<Frame> {
    let mut m: Morph = crate::morph(a, b, scope);
    frames_of(a, b, &mut |t| crate::morph_at(&mut m, a, b, t), opts, w)
}

/// [`move_frames`] with the frames from `list_at(t)` (t linear, 0…1): a morph, or the
/// snapping frames of `crate::between`.
pub fn frames_of(
    a: &Step,
    b: &Step,
    list_at: &mut dyn FnMut(f32) -> DisplayList,
    opts: &Options,
    w: &Weights,
) -> Vec<Frame> {
    let ms = crate::move_ms(a, b) as f64 / 2.0;
    let n = (ms / 50.0).ceil() as usize;
    let mut old = as_drawn(a.list());
    let mut out = Vec::new();
    for i in 1..=n {
        let t = (i as f64 * 50.0 / ms).min(1.0) as f32;
        let (list, o) = if t >= 1.0 {
            (as_drawn(b.list()), Options::default())
        } else {
            (as_drawn(list_at(t)), *opts)
        };
        out.push(frame(Some(&old), &list, &o, w));
        old = list;
    }
    out
}

/// p50 and max of the frames' busy times, ms (the rest frame not counted, as it is drawn on
/// the rest path and often shorter).
pub fn busy_p50_max(frames: &[Frame]) -> (f64, f64) {
    let mut b: Vec<f64> = frames[..frames.len().saturating_sub(1).max(1)]
        .iter()
        .map(|f| f.busy_ms)
        .collect();
    b.sort_by(|x, y| x.partial_cmp(y).unwrap());
    (b[b.len() / 2], *b.last().unwrap())
}

/// An agent as the hub's agents API makes it (`packages/hub/src/agents.ts`): headline, name,
/// detail, the kind icon and the time since it started; asking: the question and two choices.
fn agent(id: &str, status: &str, name: &str, headline: &str, detail: &str) -> String {
    let since = r#"{"$elapsed":"2026-12-04T17:57:46Z"}"#;
    let ask = status == "needs-you";
    let mark = match status {
        "notice" => r#""mark":"check","#,
        _ => "",
    };
    let choice = if ask {
        r#"{"key":"choice","type":"Choice","props":{"options":[{"label":"No","value":"0"},{"label":"Yes","value":"1"}]}},"#
    } else {
        ""
    };
    let detail = if detail.is_empty() {
        String::new()
    } else {
        format!(r#",{{"key":"detail","type":"Detail","props":{{"text":"{detail}"}}}}"#)
    };
    format!(
        r#"{{"t":"define","id":"{id}","rev":0,"status":"{status}","kind":"agent",{mark}"since":{since},"elements":[
        {{"key":"headline","type":"Headline","props":{{"text":"{headline}"}}}},{choice}
        {{"key":"name","type":"Label","props":{{"text":"{name}"}}}}{detail}]}}"#
    )
}

/// The agents of the board's measurements (#78): the hub's demo agents, six of them.
fn agents() -> Vec<String> {
    vec![
        agent(
            "a",
            "working",
            "openshrimp",
            "Fixing the login redirect",
            "Edit auth.ts",
        ),
        agent(
            "ask",
            "needs-you",
            "api",
            "Run the migration on staging?",
            "",
        ),
        agent(
            "b",
            "working",
            "docs",
            "Writing the setup guide",
            "Write guide.md",
        ),
        agent("c", "notice", "web", "All e2e tests pass", "42 passed"),
        agent(
            "d",
            "working",
            "infra",
            "Updating the flake inputs",
            "nix flake update",
        ),
        agent(
            "e",
            "working",
            "lab",
            "Porting the morph to the lab",
            "Edit morph.ts",
        ),
    ]
}

/// A step of the board's moves: `scene` with the agents of [`agents`].
fn board_step(scene: &str) -> Step {
    use shrimp_core::protocol::{HubMessage, Scene};
    let widgets = agents()
        .iter()
        .map(|d| match HubMessage::parse(d).unwrap() {
            HubMessage::Define(w) => (w.id.clone(), w),
            m => panic!("{m:?}"),
        })
        .collect();
    Step {
        at: 0,
        now: shrimp_core::time::parse_timestamp("2026-12-04T18:00:00Z").unwrap(),
        frame: shrimp_core::frame::frame_of(&Scene::parse(scene).unwrap()),
        widgets,
        answers: Default::default(),
    }
}

fn pane(id: &str, size: &str, length: u32, surface: &str, open: bool) -> String {
    format!(
        r#"{{"widget":"{id}","size":"{size}","length":{length},"surface":"{surface}"{}}}"#,
        if open { r#","open":true"# } else { "" }
    )
}

fn scene(layout: &str, panes: &[String], peek: Option<String>) -> String {
    format!(
        r#"{{"profile":"square-240","layout":"{layout}","direction":"vertical","panes":[{}]{}}}"#,
        panes.join(","),
        peek.map_or(String::new(), |p| format!(r#","peek":{p}"#))
    )
}

/// The moves the board measured on #68 (#78's pacing table), with the hub's agents: a
/// full-screen move from widget to widget, a peek rising, a split settling (the peek becomes a
/// stack of two, the ask in a half), an accordion of six opening the next pane.
pub fn board_moves() -> Vec<(&'static str, Step, Step)> {
    let full =
        |id: &str, surface: &str| scene("focus", &[pane(id, "full", 240, surface, false)], None);
    let peek = r#"{"widget":"ask","edge":"bottom","size":"strip","length":34,"surface":"orange"}"#
        .to_string();
    let six = |open: usize| {
        let ids = [
            ("ask", "orange"),
            ("a", "grey"),
            ("b", "calm2"),
            ("c", "white"),
            ("d", "grey"),
            ("e", "calm2"),
        ];
        let panes: Vec<String> = ids
            .iter()
            .enumerate()
            .map(|(i, (id, s))| {
                if i == open {
                    pane(id, "third", 80, s, true)
                } else {
                    pane(id, "strip", 30, s, false)
                }
            })
            .collect();
        scene("accordion", &panes, None)
    };
    vec![
        (
            "full-screen move, widget to widget",
            board_step(&full("a", "grey")),
            board_step(&full("b", "calm2")),
        ),
        (
            "a split settling (peek → two)",
            board_step(&scene(
                "focus",
                &[pane("a", "full", 240, "grey", false)],
                Some(peek.clone()),
            )),
            board_step(&scene(
                "stack",
                &[
                    pane("a", "half", 119, "grey", false),
                    pane("ask", "half", 119, "orange", false),
                ],
                None,
            )),
        ),
        (
            "accordion of six, the next pane opens",
            board_step(&six(0)),
            board_step(&six(1)),
        ),
        (
            "a peek rises",
            board_step(&full("a", "grey")),
            board_step(&scene(
                "focus",
                &[pane("a", "full", 240, "grey", false)],
                Some(peek),
            )),
        ),
    ]
}

/// A whole frame by kind of command, each drawn alone (with the clips): fills and strokes,
/// opaque text, text with alpha, glyphs; then everything.
pub fn by_kind(list: &DisplayList, opts: &Options, w: &Weights) -> Vec<(&'static str, Frame)> {
    let list = as_drawn(list.clone());
    let only = |f: &dyn Fn(&Cmd) -> bool| DisplayList {
        cmds: list
            .cmds
            .iter()
            .filter(|c| matches!(c, Cmd::Clip { .. } | Cmd::Unclip) || f(c))
            .cloned()
            .collect(),
    };
    let clear = frame(None, &only(&|_| false), opts, w);
    let less = |mut f: Frame| {
        f.render_ms -= clear.render_ms;
        f
    };
    vec![
        (
            "fills",
            less(frame(
                None,
                &only(&|c| matches!(c, Cmd::Fill { .. } | Cmd::Stroke { .. } | Cmd::Arc { .. })),
                opts,
                w,
            )),
        ),
        (
            "text",
            less(frame(
                None,
                &only(&|c| matches!(c, Cmd::Text(t) if t.alpha == 255)),
                opts,
                w,
            )),
        ),
        (
            "text α",
            less(frame(
                None,
                &only(&|c| matches!(c, Cmd::Text(t) if t.alpha < 255)),
                opts,
                w,
            )),
        ),
        (
            "glyphs",
            less(frame(
                None,
                &only(&|c| matches!(c, Cmd::Glyph { .. })),
                opts,
                w,
            )),
        ),
        ("all", frame(None, &list, opts, w)),
    ]
}
