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
/// Fitted to the board's own numbers in two rounds (`docs/agents/core.md` has the derivation
/// and the error): #35's `bench` of catalog 1 (clear 1.2 ms, an opaque full-screen fill 2.7,
/// the corner table's saving of 7 ms for 2,968 square roots, the scaled shrimp 10 bilinear
/// and 7 nearest), then #79's `bench` of this core (the split at rest: render 32.2 = fills
/// 17.3 + text 12.4 + glyphs 2.9; an agent at full screen 24.4 = 8.6 + 13.8 + 1.9; a 50 % fill
/// 44.6; fills under the screen's corners 6.3 to 8.5) and #79's frames in motion.
#[derive(Clone, Copy, Debug)]
pub struct Weights {
    /// A pixel cleared to black (a memset): 1.2 ms for the screen.
    pub cleared: f64,
    /// A pixel of an opaque run: (2.7 − 1.2) ms for the screen.
    pub solid: f64,
    /// A pixel stored at full coverage by a blit or an edge.
    pub store: f64,
    /// A blended pixel: 44.6 ms for a 50 % fill of the screen.
    pub blend: f64,
    /// A pixel blended like the one before it (the result reused): a compare and a store.
    /// **An estimate**, not yet measured: the 50 % fill of `bench` on the board will tell.
    pub reused: f64,
    /// One coverage evaluation of a rounded edge (its square root counted apart).
    pub edge: f64,
    /// An integer square root: 7 ms for the 2,968 the corner table saved.
    pub sqrt: f64,
    /// A rounded rectangle's span on a row through its corners; and
    pub curve: f64,
    /// a row a fill or a stroke walks outside its solid block: both fitted (least squares) to
    /// the four synthetic fills and the two scenes' fills of #79's `bench` (within 20 %).
    pub row: f64,
    /// A texel read by the crisp blit (empty ones included); a pixel of the nearest-neighbour
    /// blit (one texel read, the same loop) is counted the same. With `char`: from the two
    /// scenes' text of #79's `bench`.
    pub texel: f64,
    /// A character of a text run looked at in a strip (its kerning and mask found by binary
    /// search in flash).
    pub char: f64,
    /// A column of the scaled blit's vertical pass, and a pixel of its horizontal pass,
    /// nearest neighbour (before #79: the firmware no longer takes this path): from #35's
    /// glyph, 7 ms;
    pub scaled_nearest: f64,
    /// the same bilinear (two texels a column, two taps a pixel): from its 10 ms.
    pub scaled_bilinear: f64,
    /// A command reaching a strip.
    pub cmd: f64,
    /// A pixel on the wire (40 MHz QSPI: 21.4 ms for 480 × 424, spike #22).
    pub wire: f64,
    /// Composing a frame's display list (#35: 1.6 to 2.5 ms a frame in a move).
    pub compose: f64,
    /// What a frame in a move takes beyond compose and render: the last strip on the wire,
    /// waiting for it, the lists compared strip by strip, the morph's frame. #35's snapping
    /// frames had 7 ms; #79's morph frames (full-screen move, split, the ask leaving) 11 to 14.
    pub frame: f64,
}

impl Weights {
    /// See each field.
    pub const C6: Weights = Weights {
        cleared: 5.2,
        solid: 6.5,
        store: 20.0,
        blend: 185.0,
        reused: 30.0,
        edge: 300.0,
        sqrt: 2_400.0,
        curve: 650.0,
        row: 4_700.0,
        texel: 195.0,
        char: 11_500.0,
        scaled_nearest: 190.0,
        scaled_bilinear: 290.0,
        cmd: 2_000.0,
        wire: 105.0,
        compose: 2_000_000.0,
        frame: 12_000_000.0,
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
            + w.reused as f64 * self.reused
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
    frame_drawn(old, list, opts, false, w)
}

/// [`frame`], drawn with `raster::draw_moving` when `moving`.
pub fn frame_drawn(
    old: Option<&DisplayList>,
    list: &DisplayList,
    opts: &Options,
    moving: bool,
    w: &Weights,
) -> Frame {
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
            let work = draw_counted(list, area, &mut buf, opts, moving);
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
    f.busy_ms = wire_free
        .max(t)
        .max(w.compose + f.render_ms * 1e6 + w.frame)
        / 1e6;
    f
}

/// A whole frame drawn from scratch (no partial redraw), as the firmware's `bench` times it.
pub fn whole(list: &DisplayList, opts: &Options, w: &Weights) -> Frame {
    frame(None, &as_drawn(list.clone()), opts, w)
}

/// One frame of a move as the board would draw it.
#[derive(Clone, Copy, Debug)]
pub struct MoveFrame {
    /// The move's linear progress the frame shows (1: the rest frame).
    pub t: f32,
    pub frame: Frame,
    /// Drawn with `Scope::Crisp` (after the fallback).
    pub crisp: bool,
}

/// How a simulated move draws.
#[derive(Clone, Copy, Debug)]
pub struct Run {
    pub scope: MorphOptions,
    /// The filter while moving (the firmware: nearest).
    pub opts: Options,
    /// Frames in motion through `raster::draw_moving` (the fade floor).
    pub floor: bool,
    /// The firmware's fallback (`motion.rs`): two frames in a row over 50 ms, once at 20 fps,
    /// switch the rest of the move to `Scope::Crisp`.
    pub fallback: bool,
}

impl Run {
    /// What the firmware does today: the morph, nearest while moving, the crisp fallback.
    pub const BOARD: Run = Run {
        scope: MorphOptions {
            scope: shrimp_core::morph::Scope::All,
        },
        opts: Options {
            filter: shrimp_core::raster::Filter::Nearest,
        },
        floor: false,
        fallback: true,
    };
}

/// The frames of the move from `a` to `b` as the board draws them: the firmware's schedule
/// (`pace::Timeline`: 30 fps, 20 fps after two frames in a row over 33 ms, the frame shows its
/// slot's moment), speed 2 and the tokens' easing, each frame after the one before (partial
/// redraw), the last one the rest frame (bilinear). Busy times come from the estimate, so
/// the slots a slow frame skips are skipped here too. The first frame's `Morph::new` (13 to
/// 20 ms on the board) is not counted.
pub fn move_frames(a: &Step, b: &Step, run: Run, w: &Weights) -> Vec<MoveFrame> {
    use shrimp_core::morph::Scope;
    let mut m: Morph = crate::morph(a, b, run.scope);
    let start = run.scope.scope;
    frames_of(
        a,
        b,
        &mut |t, crisp| {
            m.options.scope = if crisp { Scope::Crisp } else { start };
            crate::morph_at(&mut m, a, b, t)
        },
        run,
        w,
    )
}

/// [`move_frames`] with the frames from `list_at(t, crisp)`: a morph, or the snapping frames
/// of `crate::between`.
pub fn frames_of(
    a: &Step,
    b: &Step,
    list_at: &mut dyn FnMut(f32, bool) -> DisplayList,
    run: Run,
    w: &Weights,
) -> Vec<MoveFrame> {
    use shrimp_core::pace::{Step as Slot, Timeline};
    let ms = crate::move_ms(a, b) / 2;
    let mut old = as_drawn(a.list());
    let mut out = Vec::new();
    let Some(mut tl) = Timeline::new(0, ms, 30, 20) else {
        return out;
    };
    let (mut now, mut over, mut crisp) = (0i64, 0, false);
    loop {
        now = now.max(tl.next_at());
        let (t, list, o, moving) = match tl.step(now) {
            Slot::Rest => (1.0, as_drawn(b.list()), Options::default(), false),
            Slot::At(t) => (t, as_drawn(list_at(t, crisp)), run.opts, run.floor),
        };
        let f = frame_drawn(Some(&old), &list, &o, moving, w);
        out.push(MoveFrame { t, frame: f, crisp });
        old = list;
        if t >= 1.0 {
            return out;
        }
        let busy = (f.busy_ms * 1000.0) as i64;
        tl.drawn(busy);
        over = if tl.slowed && busy > tl.period() {
            over + 1
        } else {
            0
        };
        if run.fallback && over >= 2 {
            crisp = true;
        }
        now += busy;
    }
}

/// p50 and max of the frames' busy times, ms (the rest frame not counted, as it is drawn on
/// the rest path and often shorter).
pub fn busy_p50_max(frames: &[MoveFrame]) -> (f64, f64) {
    let mut b: Vec<f64> = frames[..frames.len().saturating_sub(1).max(1)]
        .iter()
        .map(|f| f.frame.busy_ms)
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
/// stack of two, the ask in a half), an accordion of six opening the next pane, the ask
/// leaving (the stack of two back to one pane), a peek rising.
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
            "the ask leaves (two → one)",
            board_step(&scene(
                "stack",
                &[
                    pane("a", "half", 119, "grey", false),
                    pane("ask", "half", 119, "orange", false),
                ],
                None,
            )),
            board_step(&full("a", "grey")),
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
