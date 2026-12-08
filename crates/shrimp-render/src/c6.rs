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
use shrimp_core::raster::{draw_counted, Area, Memo, Options, Work};
use shrimp_core::tokens::Surface;

/// The firmware's strip width (`screen::STRIP_W`).
pub const STRIP_W: i32 = 48;
/// The panel's scan, ns a column (`screen::COLUMN_SCAN_NS`).
const COLUMN_SCAN_NS: f64 = 34_722.0;

/// Cost per unit of work on the C6 (160 MHz RV32IMAC, no FPU, release build), ns.
///
/// Fitted to the board's own numbers in three rounds (`docs/agents/core.md` has the derivation
/// and the error): #35's `bench` of catalog 1 (clear 1.2 ms, an opaque full-screen fill 2.7,
/// the corner table's saving of 7 ms for 2,968 square roots, the scaled shrimp 10 bilinear
/// and 7 nearest), then #79's `bench` of this core (the split at rest: render 32.2 = fills
/// 17.3 + text 12.4 + glyphs 2.9; an agent at full screen 24.4 = 8.6 + 13.8 + 1.9; a 50 % fill
/// 44.6; fills under the screen's corners 6.3 to 8.5) and #79's frames in motion, then #79's
/// second board run (`ac0226b`: the 50 % fill 21.8 ms with blends reused; each move's mean
/// compose and render a frame, from its `NUM|move` lines).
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
    /// From `bench`'s 50 % fill with reuse (21.8 ms on `ac0226b`, 218,028 of its pixels
    /// reused; the rows and curves of its corners at their own weights).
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
    /// blit (one texel read, the same loop) is counted the same. **In a frame the firmware
    /// draws** (after composing it): fitted to the render time of #79's second board run, the
    /// four moves' mean render a frame within 2 % (full-screen move 33.4 against 33.0 ms, the
    /// split 42.9 / 43.5, accordion of six 17.4 / 17.6, the ask leaving 40.2 / 39.5).
    pub texel: f64,
    /// The same texel in `bench`, which draws the list on screen again and again (the masks
    /// in the flash cache, the guess): from the two scenes' text of #79's first `bench`, with
    /// `char`. A frame's texel costs about 2.5 times that; nothing else differed.
    pub texel_bench: f64,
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
    /// Composing a frame's display list, the morph's frame included (#79's second run: 3.0 ms
    /// a frame on the full-screen move, the split and the ask leaving; 5.9 on the accordion).
    pub compose: f64,
    /// What a frame in a move takes beyond compose and render: the last strip on the wire,
    /// waiting for it, the lists compared strip by strip. #79's second run: busy − compose −
    /// render is 6.0 ms a frame on the split, 7.7 on the full-screen move, 7.5 on the ask
    /// leaving, 4.9 on the accordion.
    pub frame: f64,
}

impl Weights {
    /// See each field.
    pub const C6: Weights = Weights {
        cleared: 5.2,
        solid: 6.5,
        store: 20.0,
        blend: 185.0,
        reused: 70.0,
        edge: 300.0,
        sqrt: 2_400.0,
        curve: 650.0,
        row: 4_700.0,
        texel: 480.0,
        texel_bench: 195.0,
        char: 11_500.0,
        scaled_nearest: 190.0,
        scaled_bilinear: 290.0,
        cmd: 2_000.0,
        wire: 105.0,
        compose: 3_000_000.0,
        frame: 6_500_000.0,
    };

    /// The weights for `bench`'s re-render of what is on screen ([`whole`], [`by_kind`]).
    pub fn bench(&self) -> Weights {
        Weights {
            texel: self.texel_bench,
            ..*self
        }
    }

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

/// One frame drawn after `old` (None: everything), as the firmware's `Screen::show`, on its
/// own (no corner insets remembered from frames before).
pub fn frame(old: Option<&DisplayList>, list: &DisplayList, opts: &Options, w: &Weights) -> Frame {
    frame_drawn(old, list, opts, false, None, w)
}

/// The areas a frame draws after `old` (None: everything), as `screen.rs` cuts them: per strip
/// (its index from the right), the rows that changed.
pub fn areas(old: Option<&DisplayList>, list: &DisplayList) -> Vec<(usize, Area)> {
    let mut out = Vec::new();
    for (i, strip) in Area::screen().columns(STRIP_W).enumerate() {
        match old {
            None => out.push((i, strip)),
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
                out.extend(rows.into_iter().map(|(y0, y1)| {
                    (
                        i,
                        Area {
                            y: y0,
                            h: y1 - y0,
                            ..strip
                        },
                    )
                }));
            }
        }
    }
    out
}

/// [`frame`], drawn with `raster::draw_moving` when `moving`, remembering corner insets in
/// `memo` (`raster::draw_in`: the firmware's `Screen` keeps one for every strip and frame;
/// None: each strip on its own, as `raster::draw` and the firmware's `bench`).
pub fn frame_drawn(
    old: Option<&DisplayList>,
    list: &DisplayList,
    opts: &Options,
    moving: bool,
    memo: Option<&Memo>,
    w: &Weights,
) -> Frame {
    let nearest = opts.filter == shrimp_core::raster::Filter::Nearest;
    let mut buf = vec![0u16; (STRIP_W * Area::screen().h) as usize];
    let mut f = Frame::default();
    let pace = STRIP_W as f64 * COLUMN_SCAN_NS;
    // ns: the CPU's clock after compose, and when the wire is free.
    let (mut t, mut wire_free) = (w.compose, 0.0f64);
    for (i, area) in areas(old, list) {
        let work = draw_counted(list, area, &mut buf, opts, moving, memo);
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
    f.busy_ms = wire_free
        .max(t)
        .max(w.compose + f.render_ms * 1e6 + w.frame)
        / 1e6;
    f
}

/// What each drawing command of a frame costs on the C6, ms: the frame's render over the
/// areas it draws after `old`, less the same without that command (clips stay). By command
/// index into `list`, most expensive first. Each render starts from a copy of `memo`.
pub fn by_command(
    old: Option<&DisplayList>,
    list: &DisplayList,
    opts: &Options,
    moving: bool,
    memo: &Memo,
    w: &Weights,
) -> Vec<(usize, f64)> {
    let nearest = opts.filter == shrimp_core::raster::Filter::Nearest;
    let cut = areas(old, list);
    let mut buf = vec![0u16; (STRIP_W * Area::screen().h) as usize];
    let mut render = |l: &DisplayList| -> f64 {
        let memo = memo.clone();
        cut.iter()
            .map(|(_, a)| {
                let work = draw_counted(l, *a, &mut buf, opts, moving, Some(&memo));
                w.render(&work, nearest)
            })
            .sum::<f64>()
            / 1e6
    };
    let all = render(list);
    let mut out: Vec<(usize, f64)> = list
        .cmds
        .iter()
        .enumerate()
        .filter(|(_, c)| !matches!(c, Cmd::Clip { .. } | Cmd::Unclip))
        .map(|(i, _)| {
            let mut less = list.clone();
            less.cmds.remove(i);
            (i, all - render(&less))
        })
        .collect();
    out.sort_by(|a, b| b.1.total_cmp(&a.1));
    out
}

/// A whole frame drawn from scratch (no partial redraw), as the firmware's `bench` times it
/// (with [`Weights::bench`]).
pub fn whole(list: &DisplayList, opts: &Options, w: &Weights) -> Frame {
    frame(None, &as_drawn(list.clone()), opts, &w.bench())
}

/// One frame of a move as the board would draw it.
#[derive(Clone, Copy, Debug)]
pub struct MoveFrame {
    /// The move's linear progress the frame shows (1: the rest frame).
    pub t: f32,
    /// When it starts, ms from the move's start.
    pub at_ms: f64,
    pub frame: Frame,
    /// Drawn with `Scope::Crisp` (after the fallback).
    pub crisp: bool,
    /// Drawn with `raster::draw_moving`.
    pub moving: bool,
}

/// How a simulated move draws.
#[derive(Clone, Copy, Debug)]
pub struct Run {
    pub scope: MorphOptions,
    /// The filter while moving (the firmware: nearest).
    pub opts: Options,
    /// Every frame in motion through `raster::draw_moving` (the fade floor).
    pub floor: bool,
    /// The firmware's steps down (`motion.rs`): two frames in a row over `budget_ms`, once at
    /// 20 fps, switch the rest of the move to `raster::draw_moving` (with `floor_step`), then
    /// two more to `Scope::Crisp` (without `floor_step`: straight to crisp).
    pub fallback: bool,
    /// `tune floor=on`: the first step down is `draw_moving`.
    pub floor_step: bool,
    /// `tune budget`: a frame over this (ms) at 20 fps counts towards a step down (the
    /// firmware's default `settings::BUDGET_DEFAULT`; 50 before it was a setting).
    pub budget_ms: u32,
    /// Corner insets remembered across the move's strips and frames (`raster::draw_in` with
    /// the screen's `Memo`); without, every strip on its own (`raster::draw`, `ac0226b`).
    pub memo: bool,
}

impl Run {
    /// What the firmware does now: the morph, nearest while moving, the steps down to
    /// `draw_moving` and then crisp.
    pub const BOARD: Run = Run {
        scope: MorphOptions {
            scope: shrimp_core::morph::Scope::All,
        },
        opts: Options {
            filter: shrimp_core::raster::Filter::Nearest,
        },
        floor: false,
        fallback: true,
        floor_step: true,
        budget_ms: shrimp_core::settings::BUDGET_DEFAULT,
        memo: true,
    };

    /// `tune budget=50`: the firmware at `8e03d13` (steps down past the 20 fps period).
    pub const BUDGET_50: Run = Run {
        budget_ms: 50,
        ..Run::BOARD
    };

    /// `tune floor=off`: straight to crisp.
    pub const CRISP_ONLY: Run = Run {
        floor_step: false,
        ..Run::BOARD
    };

    /// The firmware the board ran on #79's second run (`ac0226b`): straight to crisp, no memo,
    /// over budget at 50 ms.
    pub const AC0226B: Run = Run {
        floor_step: false,
        budget_ms: 50,
        memo: false,
        ..Run::BOARD
    };

    /// No step down at all: what each frame costs as the morph draws it.
    pub const NO_FALLBACK: Run = Run {
        fallback: false,
        ..Run::BOARD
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
    let (mut now, mut over, mut crisp, mut stepped) = (0i64, 0, false, false);
    // The firmware's: one for the whole move (and before it; not modelled).
    let memo = run.memo.then(Memo::default);
    loop {
        now = now.max(tl.next_at());
        let (t, list, o, moving) = match tl.step(now) {
            Slot::Rest => (1.0, as_drawn(b.list()), Options::default(), false),
            Slot::At(t) => (
                t,
                as_drawn(list_at(t, crisp)),
                run.opts,
                run.floor || stepped,
            ),
        };
        let f = frame_drawn(Some(&old), &list, &o, moving, memo.as_ref(), w);
        out.push(MoveFrame {
            t,
            at_ms: now as f64 / 1000.0,
            frame: f,
            crisp,
            moving,
        });
        old = list;
        if t >= 1.0 {
            return out;
        }
        let busy = (f.busy_ms * 1000.0) as i64;
        tl.drawn(busy);
        over = if tl.slowed && busy > run.budget_ms as i64 * 1000 {
            over + 1
        } else {
            0
        };
        if run.fallback && over >= 2 {
            if run.floor_step && !stepped {
                stepped = true;
                over = 0;
            } else {
                crisp = true;
            }
        }
        now += busy;
    }
}

/// Frames a second as the board's log gives it: 1000 over the mean interval between frame
/// starts.
pub fn fps(frames: &[MoveFrame]) -> f64 {
    let n = frames.len();
    if n < 2 {
        return 0.0;
    }
    1000.0 * (n - 1) as f64 / (frames[n - 1].at_ms - frames[0].at_ms)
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

/// The widgets of the board's measurements (#79's second run, `ac0226b`): agents as the hub's
/// agents API makes them (project, headline, detail) and an ask through MCP `ask` (question,
/// No / Yes, label "api"). `t0` to `t5` are the accordion's six.
fn agents() -> Vec<String> {
    const HEAD: [(&str, &str); 6] = [
        ("openshrimp", "Fix the login redirect"),
        ("api", "Tidy the redirect handler"),
        ("web", "Speed up the checkout page"),
        ("infra", "Move the DNS records"),
        ("docs", "Write the setup guide"),
        ("cli", "Cut the next release"),
    ];
    let mut out = vec![
        agent(
            "a",
            "working",
            "openshrimp",
            "Fix the login redirect",
            "Bash · bun test",
        ),
        agent("b", "notice", "api", "Tidy the redirect handler", ""),
        agent(
            "ask",
            "needs-you",
            "api",
            "Deploy the redirect fix on staging?",
            "",
        ),
    ];
    for (i, (name, head)) in HEAD.iter().enumerate() {
        out.push(agent(&format!("t{i}"), "working", name, head, "Bash"));
    }
    out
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
        dots: None,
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

/// The moves the board measured on #79 (second run, `ac0226b`), with its widgets: a
/// full-screen move from widget to widget, a split settling (the peek becomes a stack of two,
/// the ask in a half), an accordion of six opening the next pane, the ask leaving (the stack of
/// two back to one pane), a peek rising.
pub fn board_moves() -> Vec<(&'static str, Step, Step)> {
    let full =
        |id: &str, surface: &str| scene("focus", &[pane(id, "full", 240, surface, false)], None);
    let peek = r#"{"widget":"ask","edge":"bottom","size":"strip","length":34,"surface":"orange"}"#
        .to_string();
    // Six grey panes: strips of 34, the open one a quarter (60).
    let six = |open: usize| {
        let panes: Vec<String> = (0..6)
            .map(|i| {
                let id = format!("t{i}");
                if i == open {
                    pane(&id, "quarter", 60, "grey", true)
                } else {
                    pane(&id, "strip", 34, "grey", false)
                }
            })
            .collect();
        scene("accordion", &panes, None)
    };
    let split = scene(
        "stack",
        &[
            pane("a", "half", 119, "grey", false),
            pane("ask", "half", 119, "orange", false),
        ],
        None,
    );
    vec![
        (
            "full-screen move, widget to widget",
            board_step(&full("a", "grey")),
            board_step(&full("b", "white")),
        ),
        (
            "a split settling (peek → two)",
            board_step(&scene(
                "focus",
                &[pane("a", "full", 240, "grey", false)],
                Some(peek.clone()),
            )),
            board_step(&split),
        ),
        (
            "accordion of six, the next pane opens",
            board_step(&six(4)),
            board_step(&six(3)),
        ),
        (
            "the ask leaves (two → one)",
            board_step(&split),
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
