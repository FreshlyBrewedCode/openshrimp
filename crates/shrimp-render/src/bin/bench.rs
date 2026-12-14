//! `cargo run --release -p shrimp-render --bin bench`: what drawing costs, on the host, as
//! **relative numbers** to compare with the board later (the C6 is a 160 MHz RISC-V without FPU;
//! the host is not, so only ratios between rows carry over).
//!
//! - Time per frame for a two-pane and a four-pane scene, drawn in column strips (16, 32, 96
//!   wide, right to left), in 32-line bands and in one piece; at rest (text at baked sizes:
//!   crisp blits) and "in motion" (every text and glyph at an in-between size and a sub-pixel
//!   position: the bilinear path a morph takes), bilinear and nearest neighbour.
//! - The content morph (#57): a two-pane and a four-pane move half-way, in 48-column strips
//!   (the firmware's), against the same frames snapping; preparing a move, composing a frame,
//!   the heap a prepared move holds and the allocations per frame.
//! - Heap: allocations made while drawing (a counting allocator), which must be none.
//! - Stack: the peak of one `draw` call, measured by painting the stack (x86-64; RISC-V frames
//!   are smaller, pointers are half as wide).
//! - Flash: the baked bitmaps per size.
//! - **The C6 estimate** (first, and alone with `-- c6`): the board's moves (#78) frame by
//!   frame as the firmware draws them, costed with the work the rasterizer counts and the C6's
//!   measured cost per unit (`shrimp_render::c6`), next to what the board measured. Then the
//!   position dots (#81): each frame of their brief ending, an ask's dot arriving, and what they
//!   add to a whole frame.

use shrimp_core::display::{Cmd, DisplayList};
use shrimp_core::raster::{baked, draw, Area, Filter, Memo, Options, STACK_BYTES};
use shrimp_render::*;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

struct Counting;

static ALLOCS: AtomicUsize = AtomicUsize::new(0);
/// Bytes allocated and not yet freed.
static LIVE: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
        LIVE.fetch_add(l.size(), Ordering::Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
        unsafe { System.dealloc(p, l) }
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
        LIVE.fetch_add(new, Ordering::Relaxed);
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
        unsafe { System.realloc(p, l, new) }
    }
}

#[global_allocator]
static A: Counting = Counting;

/// Every text and glyph at 15/16 of its size and a sub-pixel offset: the scaled path.
fn in_motion(list: &DisplayList) -> DisplayList {
    let mut out = list.clone();
    for c in &mut out.cmds {
        match c {
            Cmd::Text(t) => {
                t.size = t.size * 15 / 16;
                t.x += 6;
                t.y += 5;
            }
            Cmd::Glyph { rect, .. } => {
                rect.w = rect.w * 15 / 16;
                rect.h = rect.h * 15 / 16;
                rect.x += 6;
            }
            _ => {}
        }
    }
    out
}

/// An accordion of six (no shared scenario has one): an open ask of 80 over five strips of 30,
/// agents working and a timer. `main`'s bench runs the same panes with version-1 widgets.
fn six() -> Step {
    use shrimp_core::protocol::{HubMessage, Scene};
    let since = "{\"$elapsed\":\"2026-12-04T17:57:46Z\"}";
    let agent = |id: &str, name: &str, headline: &str| {
        format!(
            r#"{{"t":"define","id":"{id}","rev":0,"status":"working","kind":"agent","since":{since},"elements":[
            {{"key":"headline","type":"Headline","props":{{"text":"{headline}"}}}},
            {{"key":"name","type":"Label","props":{{"text":"{name}"}}}}]}}"#
        )
    };
    let defines = [
        r#"{"t":"define","id":"ask","rev":0,"status":"needs-you","kind":"agent","since":"1m","elements":[
            {"key":"question","type":"Headline","props":{"text":"Run the migration on staging?"}},
            {"key":"name","type":"Label","props":{"text":"api"}},
            {"key":"choice","type":"Choice","props":{"options":[{"label":"No","value":"no"},{"label":"Yes","value":"yes"}]}}]}"#.to_string(),
        agent("a", "openshrimp", "Fixing the login redirect"),
        agent("b", "docs", "Writing the guide"),
        agent("c", "web", "Running the e2e tests"),
        agent("d", "infra", "Updating the flake"),
        r#"{"t":"define","id":"t","rev":0,"status":"calm","kind":"timer","elements":[
            {"key":"value","type":"Value","props":{"text":{"$countdown":"2026-12-04T18:12:40Z"}}},
            {"key":"label","type":"Label","props":{"text":"Pasta"}}]}"#.to_string(),
    ];
    let widgets = defines
        .iter()
        .map(|d| match HubMessage::parse(d).unwrap() {
            HubMessage::Define(w) => (w.id.clone(), w),
            m => panic!("{m:?}"),
        })
        .collect();
    let pane = |id: &str, size: &str, length: u32, surface: &str| {
        format!(r#"{{"widget":"{id}","size":"{size}","length":{length},"surface":"{surface}"}}"#)
    };
    let panes = [
        pane("ask", "third", 80, "orange"),
        pane("a", "strip", 30, "grey"),
        pane("b", "strip", 30, "calm2"),
        pane("c", "strip", 30, "grey"),
        pane("d", "strip", 30, "calm2"),
        pane("t", "strip", 30, "black"),
    ];
    let scene = format!(
        r#"{{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{}]}}"#,
        panes.join(",")
    );
    Step {
        at: 0,
        now: shrimp_core::time::parse_timestamp("2026-12-04T18:00:00Z").unwrap(),
        frame: shrimp_core::frame::frame_of(&Scene::parse(&scene).unwrap()),
        widgets,
        answers: Default::default(),
        dots: None,
    }
}

/// The first scene of a scenario with `n` panes.
fn by_panes(steps: &[Step], n: usize) -> &Step {
    steps
        .iter()
        .find(|s| s.frame.panes.len() == n)
        .unwrap_or_else(|| panic!("no scene with {n} panes"))
}

/// Median ms per frame over `n` frames, and the allocations made while drawing.
fn time(list: &DisplayList, cut: Cut, opts: &Options, n: usize) -> (f64, usize) {
    let areas: Vec<Area> = cut.areas().collect();
    let mut buf = vec![0u16; cut.buffer_pixels()];
    let mut times = Vec::with_capacity(n);
    let before = ALLOCS.load(Ordering::Relaxed);
    for _ in 0..n {
        let t = Instant::now();
        for a in &areas {
            draw(list, *a, &mut buf, opts);
        }
        std::hint::black_box(&buf);
        times.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    let allocs = ALLOCS.load(Ordering::Relaxed) - before;
    times.sort_by(|a, b| a.partial_cmp(b).unwrap());
    (times[n / 2], allocs)
}

const PAINT: usize = 256 * 1024;

#[inline(never)]
fn paint() -> usize {
    let mut buf = [0xA5u8; PAINT];
    std::hint::black_box(&mut buf);
    buf.as_ptr() as usize
}

/// Peak stack of `f`, by painting the stack below the caller and finding how deep `f` wrote.
#[inline(never)]
fn stack_peak(f: &dyn Fn()) -> usize {
    let top = {
        let x = 0u8;
        std::hint::black_box(&x) as *const u8 as usize
    };
    let low = paint();
    f();
    // The lowest byte that is no longer paint.
    let mut deepest = top;
    for a in low..top {
        // SAFETY: the stack below this frame was just written by `paint` and is mapped; it is
        // only read here.
        if unsafe { std::ptr::read_volatile(a as *const u8) } != 0xA5 {
            deepest = a;
            break;
        }
    }
    top - deepest
}

fn main() {
    c6_estimate();
    c6_grid();
    c6_dots();
    if std::env::args().any(|a| a == "c6") {
        return;
    }
    let agents = scenario("agents-and-timer");
    let ladder = scenario("ladder-agent");
    let accordion = six();
    let grid = scenario("entities-counts");
    let scenes = [
        ("full-screen agent", by_panes(&ladder, 1)),
        ("the grid of 25 (17 icons and +8)", grid.last().unwrap()),
        ("two panes", by_panes(&agents, 2)),
        ("four panes", by_panes(&agents, 4)),
        ("accordion of six", &accordion),
    ];
    let cuts = [
        ("columns 16", Cut::Columns(16)),
        ("columns 32", Cut::Columns(32)),
        ("columns 96", Cut::Columns(96)),
        ("bands 32", Cut::Bands(32)),
        ("whole frame", Cut::Bands(480)),
    ];
    let bil = Options::default();
    let nn = Options {
        filter: Filter::Nearest,
    };
    println!("Time per frame, ms (median of 200 frames; host, release; relative numbers)\n");
    println!("| Scene | Cut | Strip buffer | At rest | In motion, bilinear | In motion, nearest |");
    println!("|---|---|---|---|---|---|");
    let mut heap = 0;
    for (name, step) in &scenes {
        let rest = step.list();
        let moving = in_motion(&rest);
        for (cname, cut) in cuts {
            let (a, h1) = time(&rest, cut, &bil, 200);
            let (b, h2) = time(&moving, cut, &bil, 200);
            let (c, h3) = time(&moving, cut, &nn, 200);
            heap += h1 + h2 + h3;
            println!(
                "| {name} ({} commands) | {cname} | {} KB | {a:.3} | {b:.3} | {c:.3} |",
                rest.cmds.len(),
                cut.buffer_pixels() * 2 / 1024
            );
        }
    }
    // Where the time goes: the four-pane scene and the accordion of six at rest, one kind of
    // command at a time.
    for (what, i) in [("Four panes", 3), ("The accordion of six", 4)] {
        let full = scenes[i].1.list();
        let only = |f: &dyn Fn(&Cmd) -> bool| DisplayList {
            cmds: full
                .cmds
                .iter()
                .filter(|c| matches!(c, Cmd::Clip { .. } | Cmd::Unclip) || f(c))
                .cloned()
                .collect(),
        };
        println!("\n{what} at rest by kind of command, ms per frame\n");
        println!("| Commands | Columns 16 | Columns 32 | Bands 32 |");
        println!("|---|---|---|---|");
        for (name, list) in [
            (
                "fills (rounded rectangles)",
                only(&|c| matches!(c, Cmd::Fill { .. })),
            ),
            ("strokes", only(&|c| matches!(c, Cmd::Stroke { .. }))),
            ("glyphs", only(&|c| matches!(c, Cmd::Glyph { .. }))),
            ("text", only(&|c| matches!(c, Cmd::Text(_)))),
        ] {
            let t: Vec<String> = [Cut::Columns(16), Cut::Columns(32), Cut::Bands(32)]
                .iter()
                .map(|c| format!("{:.3}", time(&list, *c, &bil, 200).0))
                .collect();
            println!("| {name} ({}) | {} |", list.cmds.len(), t.join(" | "));
        }
    }
    println!("\nHeap allocations while drawing: {heap}");

    morph_bench(&mut heap);

    // Stack: in a thread of its own, so the painted region is fresh.
    let four = in_motion(&scenes[3].1.list());
    let peak = std::thread::Builder::new()
        .stack_size(2 * 1024 * 1024)
        .spawn(move || {
            let mut buf = vec![0u16; Cut::Columns(32).buffer_pixels()];
            let strip = Area::screen().columns(32).nth(10).unwrap();
            let p = std::cell::RefCell::new(&mut buf);
            stack_peak(&|| draw(&four, strip, &mut p.borrow_mut(), &Options::default()))
        })
        .unwrap()
        .join()
        .unwrap();
    println!(
        "Peak stack of one draw (four panes in motion, a 32-column strip): {peak} bytes (x86-64; the core's own estimate, STACK_BYTES: {STACK_BYTES})"
    );

    println!("\nFlash of the baked bitmaps (4-bit coverage, tables included)\n");
    println!("| Weight | Size px (units) | Characters | KB |");
    println!("|---|---|---|---|");
    let mut total = 0;
    for (f, bytes) in baked::flash_cost() {
        total += bytes;
        println!(
            "| {} | {} ({}) | {}{} | {:.1} |",
            f.weight,
            f.px,
            f.px / 2,
            f.chars.len(),
            if f.reduced { " (time and numbers)" } else { "" },
            bytes as f64 / 1024.0
        );
    }
    let icons = baked::icon_flash_cost();
    println!(
        "| glyphs.json | {} bitmaps | | {:.1} |",
        baked::ICONS.len(),
        icons as f64 / 1024.0
    );
    println!(
        "\nTotal: {:.0} KB (text {:.0} KB, glyphs {:.0} KB)",
        (total + icons) as f64 / 1024.0,
        total as f64 / 1024.0,
        icons as f64 / 1024.0
    );
}

/// Median µs of `f` over `n` runs.
fn micros(n: usize, mut f: impl FnMut()) -> f64 {
    let mut times: Vec<f64> = (0..n)
        .map(|_| {
            let t = Instant::now();
            f();
            t.elapsed().as_secs_f64() * 1e6
        })
        .collect();
    times.sort_by(|a, b| a.partial_cmp(b).unwrap());
    times[n / 2]
}

/// The content morph: two moves half-way (and at a quarter and three quarters), drawn in the
/// firmware's 48-column strips, against the same frames snapping (`between`, the firmware's
/// current way: content at one end size), bilinear and nearest neighbour, and with the cheaper
/// `Crisp` scope (no text scales); then what preparing and composing cost and what a prepared move holds.
fn morph_bench(heap: &mut usize) {
    use shrimp_core::morph::{Options as MorphOptions, Scope};
    let moves = [
        (
            "two panes: a peek settles into a split",
            "split-in-motion",
            1,
        ),
        (
            "four panes: a stack folds into an accordion",
            "accordion-in-motion",
            4,
        ),
    ];
    let cut = Cut::Columns(48);
    let bil = Options::default();
    let nn = Options {
        filter: Filter::Nearest,
    };
    let all = MorphOptions { scope: Scope::All };
    let crisp = MorphOptions {
        scope: Scope::Crisp,
    };
    println!(
        "\nContent morph (#57): ms per frame in 48-column strips (median of 200; host, release)\n"
    );
    println!("| Move | t | Commands snap / morph | Snap, bilinear | Snap, nearest | Morph, bilinear | Morph, nearest | Crisp, bilinear | Crisp, nearest |");
    println!("|---|---|---|---|---|---|---|---|---|");
    for (name, id, i) in moves {
        let steps = scenario(id);
        let (a, b) = (&steps[i], &steps[i + 1]);
        let mut m = morph(a, b, all);
        let mut mc = morph(a, b, crisp);
        for t in [0.25f32, 0.5, 0.75] {
            let snap = between(a, b, t);
            let full = morph_at(&mut m, a, b, t);
            let cheapest = morph_at(&mut mc, a, b, t);
            let row: Vec<String> = [
                (&snap, &bil),
                (&snap, &nn),
                (&full, &bil),
                (&full, &nn),
                (&cheapest, &bil),
                (&cheapest, &nn),
            ]
            .iter()
            .map(|(l, o)| {
                let (ms, h) = time(l, cut, o, 200);
                *heap += h;
                format!("{ms:.3}")
            })
            .collect();
            println!(
                "| {name} | {t} | {} / {} | {} |",
                snap.cmds.len(),
                full.cmds.len(),
                row.join(" | ")
            );
        }
        let (rest_a, _) = time(&a.list(), cut, &bil, 200);
        let (rest_b, _) = time(&b.list(), cut, &bil, 200);
        println!("| {name} | at rest before / after | | {rest_a:.3} / {rest_b:.3} | | | | | |");
    }

    // Where the time goes: each move half-way, one kind of command at a time.
    println!("\nHalf-way by kind of command, ms per frame in 48-column strips (bilinear)\n");
    println!("| Move | Frame | Fills and strokes | Opaque text | Text with alpha | Glyphs |");
    println!("|---|---|---|---|---|---|");
    for (name, id, i) in moves {
        let steps = scenario(id);
        let (a, b) = (&steps[i], &steps[i + 1]);
        let mut m = morph(a, b, all);
        let mut mc = morph(a, b, crisp);
        for (what, list) in [
            ("snap", between(a, b, 0.5)),
            ("morph", morph_at(&mut m, a, b, 0.5)),
            ("crisp", morph_at(&mut mc, a, b, 0.5)),
        ] {
            let only = |f: &dyn Fn(&Cmd) -> bool| DisplayList {
                cmds: list
                    .cmds
                    .iter()
                    .filter(|c| matches!(c, Cmd::Clip { .. } | Cmd::Unclip) || f(c))
                    .cloned()
                    .collect(),
            };
            let cells: Vec<String> = [
                only(&|c| matches!(c, Cmd::Fill { .. } | Cmd::Stroke { .. })),
                only(&|c| matches!(c, Cmd::Text(t) if t.alpha == 255)),
                only(&|c| matches!(c, Cmd::Text(t) if t.alpha < 255)),
                only(&|c| matches!(c, Cmd::Glyph { .. })),
            ]
            .iter()
            .map(|l| format!("{:.3}", time(l, cut, &bil, 200).0))
            .collect();
            println!("| {name} | {what} | {} |", cells.join(" | "));
        }
    }

    println!("\nPreparing a move and composing its frames (host, release; µs, median of 200)\n");
    println!("| Move | Prepare (`Morph::new`) | Compose a frame (`compose_into`; `frame_at` not counted) | Snapping frame (`interpolate` + `compose_cached`) | Allocations per morph frame | Heap held by the prepared move |");
    println!("|---|---|---|---|---|---|");
    for (name, id, i) in moves {
        let steps = scenario(id);
        let (a, b) = (&steps[i], &steps[i + 1]);
        let prepare = micros(200, || {
            std::hint::black_box(morph(a, b, all));
        });
        let live0 = LIVE.load(Ordering::Relaxed);
        let mut m = morph(a, b, all);
        let held = LIVE.load(Ordering::Relaxed) - live0;
        let frame = m.frame_at(0.5);
        let mut list = shrimp_core::display::DisplayList::default();
        let mut cache = shrimp_core::display::LayoutCache::default();
        let measure = shrimp_core::font::FontMeasure;
        let mut compose = |m: &mut shrimp_core::morph::Morph, list: &mut _| {
            m.compose_into(list, &frame, 0.5, b.now, a, b, &measure, &mut cache);
        };
        compose(&mut m, &mut list);
        let n0 = ALLOCS.load(Ordering::Relaxed);
        compose(&mut m, &mut list);
        let allocs = ALLOCS.load(Ordering::Relaxed) - n0;
        let per_frame = micros(200, || compose(&mut m, &mut list));
        let mut snap_cache = shrimp_core::display::LayoutCache::default();
        let snap = micros(200, || {
            let f = shrimp_core::frame::interpolate(&a.frame, &b.frame, 0.5, m.ms);
            std::hint::black_box(shrimp_core::display::compose_cached(
                &f,
                &|w| b.widgets.get(w).or(a.widgets.get(w)),
                &|w| b.answers.get(w).copied(),
                b.now,
                &measure,
                &mut snap_cache,
            ));
        });
        println!(
            "| {name} | {prepare:.0} | {per_frame:.1} | {snap:.1} | {allocs} | {held} bytes measured ({} by `heap_bytes`) |",
            m.heap_bytes()
        );
    }
}

/// What the board measured on #79's second run (`ac0226b`, straight to crisp; `speed=2`,
/// `nearest=1`, `morph=all`, 12 runs each): fps, busy p50 / max ms, then the frames of one
/// typical run (* crisp).
const BOARD: [(&str, &str); 5] = [
    (
        "21.5 fps, 44 / 52",
        "47, 42, 43, 46, 46, 47, 43, 44, 43, 38, 42",
    ),
    (
        "18.7 fps, 51 / 74",
        "49, 49, 48, 47, 71, 52*, 53*, 48*, 52*, 54*",
    ),
    (
        "26.0 fps, 25 / 49",
        "35, 25, 47, 22, 25, 23, 46, 38, 24, 22, 23, 25, 20, 23",
    ),
    (
        "19.2 fps, 49 / 71",
        "59, 56, 57*, 53*, 63*, 45*, 48*, 44*, 33*, 39*",
    ),
    (
        "≈30 fps, 17 / 47",
        "46, 16, 16, 16, 16, 23, 17, 17, 17, 17, 17, 17, 17, 17, 1",
    ),
];

/// A short name of a command, for the by-command table.
fn label(c: &Cmd) -> String {
    match c {
        Cmd::Text(t) => format!(
            "text \"{}\" {:.0} px, alpha {}",
            t.text,
            t.size as f32 / 16.0,
            t.alpha
        ),
        Cmd::Fill { rect, alpha, .. } => {
            format!("fill {}×{}, alpha {alpha}", rect.w / 16, rect.h / 16)
        }
        Cmd::Stroke { rect, alpha, .. } => {
            format!("stroke {}×{}, alpha {alpha}", rect.w / 16, rect.h / 16)
        }
        Cmd::Glyph { glyph, alpha, .. } => format!("glyph {glyph:?}, alpha {alpha}"),
        Cmd::Arc { alpha, .. } => format!("arc, alpha {alpha}"),
        Cmd::Bits { n, alpha, .. } => format!("bits {n}×{n}, alpha {alpha}"),
        Cmd::Quad { alpha, .. } => format!("quad, alpha {alpha}"),
        Cmd::Clip { .. } | Cmd::Unclip => "clip".into(),
    }
}

/// The C6 estimate: busy ms per frame of the board's moves (`c6::board_moves`) on the
/// firmware's schedule, each frame drawn after the one before, nearest neighbour while moving.
fn c6_estimate() {
    use shrimp_core::morph::{Options as MorphOptions, Scope};
    use shrimp_render::c6::{self, Run, Weights};
    let w = Weights::C6;
    let runs = [
        (
            "firmware now (`budget=55`): `draw_moving`, then crisp",
            Run::BOARD,
        ),
        ("`budget=50` (`8e03d13`)", Run::BUDGET_50),
        ("`tune floor=off`: straight to crisp", Run::CRISP_ONLY),
        ("`ac0226b` (no memo, straight to crisp)", Run::AC0226B),
        ("morph, no step down", Run::NO_FALLBACK),
        (
            "`crisp` throughout",
            Run {
                scope: MorphOptions {
                    scope: Scope::Crisp,
                },
                ..Run::NO_FALLBACK
            },
        ),
        (
            "`draw_moving` throughout",
            Run {
                floor: true,
                ..Run::NO_FALLBACK
            },
        ),
    ];
    println!("C6 estimate: frames a second, busy ms per frame (compose + render + wire) p50 / max over a move's frames on the firmware's schedule (speed 2, nearest while moving); ~ = from that frame `draw_moving`, * = crisp\n");
    let head: Vec<&str> = runs.iter().map(|r| r.0).collect();
    println!("| Move | {} | Board `ac0226b` |", head.join(" | "));
    println!("|{}", "---|".repeat(runs.len() + 2));
    let moves = c6::board_moves();
    let steps = |f: &[c6::MoveFrame]| {
        let at = |p: &dyn Fn(&c6::MoveFrame) -> bool, s: &str| {
            f.iter()
                .position(p)
                .map_or(String::new(), |i| format!(" {s}{}", i + 1))
        };
        format!("{}{}", at(&|f| f.moving, "~"), at(&|f| f.crisp, "*"))
    };
    for ((name, a, b), board) in moves.iter().zip(BOARD) {
        let cells: Vec<String> = runs
            .iter()
            .map(|(_, run)| {
                let f = c6::move_frames(a, b, *run, &w);
                let (p50, max) = c6::busy_p50_max(&f);
                let s = if run.floor { String::new() } else { steps(&f) };
                format!("{:.1} fps, {p50:.1} / {max:.1}{s}", c6::fps(&f))
            })
            .collect();
        println!("| {name} | {} | {} |", cells.join(" | "), board.0);
    }
    for (what, run) in [
        ("`ac0226b`, against the board", Run::AC0226B),
        ("`budget=50`", Run::BUDGET_50),
        ("firmware now (`budget=55`)", Run::BOARD),
    ] {
        println!("\nFrame by frame, {what} (t: busy ms; ~ `draw_moving`, * crisp)\n");
        for ((name, a, b), board) in moves.iter().zip(BOARD) {
            let f = c6::move_frames(a, b, run, &w);
            let cells: Vec<String> = f
                .iter()
                .map(|f| {
                    format!(
                        "{:.2}: {:.0}{}{}",
                        f.t,
                        f.frame.busy_ms,
                        if f.moving { "~" } else { "" },
                        if f.crisp { "*" } else { "" }
                    )
                })
                .collect();
            println!("- {name}: {}", cells.join(", "));
            if !run.memo {
                println!("  - board: {}", board.1);
            }
        }
    }
    let nn = Options {
        filter: Filter::Nearest,
    };
    println!("\nWhere the time goes, half-way through each move (morph `all`, nearest), ms of render for the whole screen\n");
    println!("| Move | Fills and strokes | Opaque text | Text with alpha | Glyphs | All (with the clear) |");
    println!("|---|---|---|---|---|---|");
    for (name, a, b) in &moves {
        let mut m = morph(a, b, MorphOptions { scope: Scope::All });
        let list = morph_at(&mut m, a, b, 0.5);
        let cells: Vec<String> = c6::by_kind(&list, &nn, &w)
            .iter()
            .map(|(_, f)| format!("{:.1}", f.render_ms))
            .collect();
        println!("| {name} | {} |", cells.join(" | "));
    }
    // The heaviest frame of the split, command by command, drawn after the frame before it.
    let (name, a, b) = &moves[1];
    let frames = c6::move_frames(a, b, Run::NO_FALLBACK, &w);
    let k = (0..frames.len() - 1)
        .max_by(|&i, &j| frames[i].frame.busy_ms.total_cmp(&frames[j].frame.busy_ms))
        .unwrap();
    let mut m = morph(a, b, MorphOptions { scope: Scope::All });
    let old = c6::as_drawn(morph_at(&mut m, a, b, frames[k - 1].t));
    let list = c6::as_drawn(morph_at(&mut m, a, b, frames[k].t));
    println!(
        "\nThe heaviest frame of {name} (frame {}, t {:.2}), ms of render by command, `draw` / `draw_moving` (render {:.1} / {:.1})\n",
        k + 1,
        frames[k].t,
        c6::frame_drawn(Some(&old), &list, &nn, false, Some(&Memo::default()), &w).render_ms,
        c6::frame_drawn(Some(&old), &list, &nn, true, Some(&Memo::default()), &w).render_ms,
    );
    println!("| Command | `draw` | `draw_moving` |");
    println!("|---|---|---|");
    let moving: std::collections::BTreeMap<usize, f64> =
        c6::by_command(Some(&old), &list, &nn, true, &Memo::default(), &w)
            .into_iter()
            .collect();
    for (i, ms) in c6::by_command(Some(&old), &list, &nn, false, &Memo::default(), &w) {
        if ms >= 0.3 {
            println!(
                "| {} | {ms:.1} | {:.1} |",
                label(&list.cmds[i]),
                moving.get(&i).copied().unwrap_or(0.0)
            );
        }
    }
    println!();
}

/// The multi-entity grid (#215) on the C6, next to the board's full-screen move: a full-screen
/// move to the grid of 25 (17 icons, "+8"), the pointer stepping right (a content morph in
/// place: the hero changes, the bar slides), and the roster re-sorting as it grows (18 to 25:
/// every place changes, a cut by place).
fn c6_grid() {
    use shrimp_core::widget::Kind;
    use shrimp_render::c6::{self, Run, Weights};
    let w = Weights::C6;
    let board = c6::board_moves();
    let steps = scenario("entities-counts");
    let g25 = steps.last().unwrap();
    let g18 = &steps[steps.len() - 2];
    let mut stepped = g25.clone();
    for wd in stepped.widgets.values_mut() {
        for e in &mut wd.elements {
            if let Kind::Entities { pointer, .. } = &mut e.kind {
                *pointer = 1;
            }
        }
    }
    let to_grid = c6::board_moves().swap_remove(0).1;
    let moves: [(&str, &Step, &Step); 4] = [
        (
            "full-screen move, widget to widget (the board's)",
            &board[0].1,
            &board[0].2,
        ),
        ("full-screen move to the grid of 25", &to_grid, g25),
        ("the pointer steps right (25)", g25, &stepped),
        ("the roster grows and re-sorts (18 → 25)", g18, g25),
    ];
    println!("C6 estimate, the grid (#215): frames a second, busy ms p50 / max, as the firmware draws it now (`budget=55`)\n");
    println!("| Move | Frames | fps | busy p50 / max |");
    println!("|---|---|---|---|");
    for (name, a, b) in moves {
        let f = c6::move_frames(a, b, Run::BOARD, &w);
        let (p50, max) = c6::busy_p50_max(&f);
        println!(
            "| {name} | {} | {:.1} | {p50:.1} / {max:.1} |",
            f.len(),
            c6::fps(&f)
        );
    }
    let rest = c6::whole(&g25.list(), &Options::default(), &w);
    println!(
        "\nThe grid of 25 at rest, a whole frame: {:.1} ms busy ({} commands)\n",
        rest.busy_ms,
        g25.list().cmds.len()
    );
}

/// The position dots (#81) on the C6, after the board's full-screen agent (grey, five dots, the
/// ask third): each frame of the brief ending (all → only the ask, `dots::LEAVE_MS` at the
/// firmware's 33 ms a frame) drawn after the one before, as `screen.rs` draws it (only the rows
/// that changed, in the strips they reach); an ask's dot arriving at rest; and what the dots add
/// to a whole frame (a move's frame redraws everything anyway).
fn c6_dots() {
    use shrimp_core::dots::{self, Dots, BRIEF_MS, LEAVE_FRAME_MS, LEAVE_MS};
    use shrimp_core::protocol::{Scene, SceneDots};
    use shrimp_core::tokens::Status;
    use shrimp_render::c6::{self, Weights};
    let w = Weights::C6;
    let opts = Options::default();
    let moves = c6::board_moves();
    let step = &moves[0].1;
    let statuses = vec![
        Status::Working,
        Status::Notice,
        Status::NeedsYou,
        Status::Calm,
        Status::Calm,
    ];
    let d = SceneDots { at: 0, statuses };
    let scene = Scene::parse(
        r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"a","size":"full","length":240,"surface":"grey"}],"dots":{"at":0,"statuses":["working","notice","needs-you","calm","calm"]}}"#,
    )
    .unwrap();
    let mut clock = Dots::default();
    clock.scene(Some(&scene), 0);
    let surface = dots::surface_under(&step.frame);
    let at = |d: &SceneDots, t: i64| {
        let mut l = step.list();
        clock.push(&mut l, d, surface, dots::DotsMode::Brief, t);
        c6::as_drawn(l)
    };
    println!("The position dots (#81) on the C6: a full-screen agent, five dots\n");
    println!("| Frame | Strips | Rows | Render ms | Busy ms |");
    println!("|---|---|---|---|---|");
    let whole = c6::frame(None, &at(&d, 0), &opts, &w);
    println!(
        "| the whole screen with all the dots (a move's frame, for scale) | {} | {} | {:.1} | {:.1} |",
        whole.strips, whole.rows, whole.render_ms, whole.busy_ms
    );
    let mut ts: Vec<i64> = Vec::new();
    let mut t = BRIEF_MS;
    while t < BRIEF_MS + LEAVE_MS {
        ts.push(t);
        t += LEAVE_FRAME_MS;
    }
    ts.push(BRIEF_MS + LEAVE_MS);
    let mut prev = at(&d, BRIEF_MS - 1);
    for t in ts {
        let list = at(&d, t);
        let f = c6::frame(Some(&prev), &list, &opts, &w);
        println!(
            "| shrinking, {} ms after the move | {} | {} | {:.2} | {:.2} |",
            t, f.strips, f.rows, f.render_ms, f.busy_ms
        );
        prev = list;
    }
    // An ask's dot arriving at rest: the same widget in view, its status in the dots changes.
    let calm = SceneDots {
        at: 0,
        statuses: vec![
            Status::Working,
            Status::Notice,
            Status::Calm,
            Status::Calm,
            Status::Calm,
        ],
    };
    let late = BRIEF_MS + LEAVE_MS + 1000;
    let f = c6::frame(Some(&at(&calm, late)), &at(&d, late), &opts, &w);
    println!(
        "| an ask's dot arrives at rest | {} | {} | {:.2} | {:.2} |",
        f.strips, f.rows, f.render_ms, f.busy_ms
    );
    // What the dots cost inside a whole frame: the frame without them, subtracted.
    let bare = c6::frame(None, &c6::as_drawn(step.list()), &opts, &w);
    println!(
        "\nIn a whole frame (a move): the dots add {:.2} ms of render ({:.1} with, {:.1} without).\n",
        whole.render_ms - bare.render_ms,
        whole.render_ms,
        bare.render_ms
    );
}
