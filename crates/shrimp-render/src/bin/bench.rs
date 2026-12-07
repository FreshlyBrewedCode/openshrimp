//! `cargo run --release -p shrimp-render --bin bench`: what drawing costs, on the host, as
//! **relative numbers** to compare with the board later (the C6 is a 160 MHz RISC-V without FPU;
//! the host is not, so only ratios between rows carry over).
//!
//! - Time per frame for a two-pane and a four-pane scene, drawn in column strips (16, 32, 96
//!   wide, right to left), in 32-line bands and in one piece; at rest (text at baked sizes:
//!   crisp blits) and "in motion" (every text and glyph at an in-between size and a sub-pixel
//!   position: the bilinear path a morph takes), bilinear and nearest neighbour.
//! - Heap: allocations made while drawing (a counting allocator), which must be none.
//! - Stack: the peak of one `draw` call, measured by painting the stack (x86-64; RISC-V frames
//!   are smaller, pointers are half as wide).
//! - Flash: the baked bitmaps per size.

use shrimp_core::display::{Cmd, DisplayList};
use shrimp_core::raster::{baked, draw, Area, Filter, Options, STACK_BYTES};
use shrimp_render::*;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

struct Counting;

static ALLOCS: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) }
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
    let steps = scenario("agents-and-timer");
    let by_panes = |n: usize| {
        steps
            .iter()
            .find(|s| s.frame.panes.len() == n)
            .unwrap_or_else(|| panic!("no scene with {n} panes"))
    };
    let scenes = [("two panes", by_panes(2)), ("four panes", by_panes(4))];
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
    // Where the time goes: the four-pane scene at rest with one kind of command at a time.
    let full = scenes[1].1.list();
    let only = |f: &dyn Fn(&Cmd) -> bool| DisplayList {
        cmds: full
            .cmds
            .iter()
            .filter(|c| matches!(c, Cmd::Clip { .. } | Cmd::Unclip) || f(c))
            .cloned()
            .collect(),
    };
    println!("\nFour panes at rest by kind of command, ms per frame\n");
    println!("| Commands | Columns 16 | Columns 32 | Bands 32 |");
    println!("|---|---|---|---|");
    for (name, list) in [
        (
            "fills (rounded rectangles)",
            only(&|c| matches!(c, Cmd::Fill { .. })),
        ),
        (
            "strokes and glyphs",
            only(&|c| matches!(c, Cmd::Stroke { .. } | Cmd::Glyph { .. })),
        ),
        ("text", only(&|c| matches!(c, Cmd::Text(_)))),
    ] {
        let t: Vec<String> = [Cut::Columns(16), Cut::Columns(32), Cut::Bands(32)]
            .iter()
            .map(|c| format!("{:.3}", time(&list, *c, &bil, 200).0))
            .collect();
        println!("| {name} | {} |", t.join(" | "));
    }
    println!("\nHeap allocations while drawing: {heap}");

    // Stack: in a thread of its own, so the painted region is fresh.
    let four = in_motion(&scenes[1].1.list());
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
