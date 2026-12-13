//! What the device's heap pays for a widget (#215, the review of layer 2): the bytes the hub
//! state keeps for a widget, and the extra bytes at the peak of a `patch` and of a `define`,
//! counted by a counting allocator around the same calls the firmware's main loop makes
//! (`HubMessage::parse`, `Hub::apply`, then `Hub::take_kept` once the morph took the "before").
//!
//! The message's text is in the baseline (the link already holds it). The host is 64-bit, so
//! every pointer, `String` and `Vec` counts twice what it costs on the C6 (32-bit): the budgets
//! below are host bytes and hold the device with room. ESP-IDF's own per-allocation overhead
//! (about 8 bytes an allocation) is not counted.
//!
//! `cargo test -p shrimp-core --test memory -- --nocapture` prints the table.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use shrimp_core::hub::Hub;
use shrimp_core::protocol::HubMessage;

struct Counting;

thread_local! {
    static NOW: Cell<isize> = const { Cell::new(0) };
    static PEAK: Cell<isize> = const { Cell::new(0) };
}

fn add(d: isize) {
    // `try_with`: the thread's counters may be gone while it ends.
    let _ = NOW.try_with(|n| {
        let v = n.get() + d;
        n.set(v);
        let _ = PEAK.try_with(|p| p.set(p.get().max(v)));
    });
}

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        add(l.size() as isize);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        add(-(l.size() as isize));
        unsafe { System.dealloc(p, l) }
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, size: usize) -> *mut u8 {
        add(size as isize - l.size() as isize);
        unsafe { System.realloc(p, l, size) }
    }
}

#[global_allocator]
static A: Counting = Counting;

fn now() -> isize {
    NOW.with(Cell::get)
}

/// Runs `f` and gives the extra bytes at its peak over the bytes held when it started.
fn peak_of<T>(f: impl FnOnce() -> T) -> (T, isize) {
    let base = now();
    PEAK.with(|p| p.set(base));
    let out = f();
    (out, PEAK.with(Cell::get) - base)
}

/// A UUID-like id (36 characters), as the hub's sessions have.
fn uuid(i: usize) -> String {
    format!(
        "{:08x}-4b1e-4c2d-9e3f-{:012x}",
        0x5e55_0000 + i,
        0xa9e0_0000_0000u64 + i as u64
    )
}

/// An item as the hub sends it: a 40-character headline, a name, a status (the attention
/// order), an `$elapsed` since. `cjk`: the name and the headline at the catalog's limits (24
/// and 40 characters) in CJK, three bytes a character.
fn item(i: usize, salt: usize, cjk: bool) -> String {
    let (status, mark) = match i {
        0 => ("needs-you", ""),
        1 => ("notice", r#","mark":"cross""#),
        2..=4 => ("notice", r#","mark":"check""#),
        _ if i % 5 == 4 => ("calm", ""),
        _ => ("working", ""),
    };
    let (name, headline) = if cjk {
        let c = char::from_u32(0x4e00 + ((i * 7 + salt) % 2000) as u32).unwrap();
        (c.to_string().repeat(24), c.to_string().repeat(40))
    } else {
        (
            format!("session-{i:02}"),
            format!(
                "Running the integration tests, step {:>4}",
                (i * 7 + salt) % 10_000
            ),
        )
    };
    assert_eq!(headline.chars().count(), 40);
    format!(
        r#"{{"id":"{}","name":"{name}","headline":"{headline}","status":"{status}"{mark},"since":{{"$elapsed":"2026-12-13T08:{:02}:00Z"}}}}"#,
        uuid(i),
        i % 60
    )
}

fn items(n: usize, salt: usize, cjk: bool) -> String {
    (0..n)
        .map(|i| item(i, salt, cjk))
        .collect::<Vec<_>>()
        .join(",")
}

fn grid_define(n: usize, rev: u32, status: &str, cjk: bool) -> String {
    format!(
        r#"{{"t":"define","id":"agents","rev":{rev},"status":"{status}","kind":"agent","elements":[{{"key":"widget","type":"Entities","props":{{"items":[{}]}}}}]}}"#,
        items(n, 0, cjk)
    )
}

fn grid_patch(n: usize, rev: u32, salt: usize, cjk: bool) -> String {
    format!(
        r#"{{"t":"patch","id":"agents","rev":{rev},"set":{{"widget":{{"items":[{}]}}}}}}"#,
        items(n, salt, cjk)
    )
}

const AGENT_DEFINE: &str = r#"{"t":"define","id":"api","rev":REV,"status":"working","kind":"agent","since":{"$elapsed":"2026-12-13T08:56:00Z"},"elements":[{"key":"headline","type":"Headline","props":{"text":"Fixing the login redirect in the router"}},{"key":"name","type":"Label","props":{"text":"api"}},{"key":"detail","type":"Detail","props":{"text":["cargo test",{"$elapsed":"2026-12-13T08:56:00Z"}]}}]}"#;
const AGENT_PATCH: &str = r#"{"t":"patch","id":"api","rev":1,"set":{"headline":{"text":"Running the integration tests, step 0042"}}}"#;
const ASK_DEFINE: &str = r#"{"t":"define","id":"ask","rev":REV,"status":"needs-you","kind":"agent","since":{"$elapsed":"2026-12-13T08:56:00Z"},"elements":[{"key":"headline","type":"Headline","props":{"text":"Delete the dist folder?"}},{"key":"name","type":"Label","props":{"text":"docs"}},{"key":"choice","type":"Choice","props":{"options":[{"label":"Keep","value":"keep"},{"label":"Delete","value":"delete"}],"primary":1}}]}"#;
const ASK_PATCH: &str =
    r#"{"t":"patch","id":"ask","rev":1,"set":{"headline":{"text":"Delete the build folder?"}}}"#;

fn apply(hub: &mut Hub, text: &str) {
    let msg = HubMessage::parse(text).expect("a message");
    hub.apply(msg);
    // The main loop takes the "before" for the morph (or drops it) at the next frame.
}

/// One widget's numbers: kept (after the first define), the patch's peak, the define's peak
/// (a new rev of the same widget while the old one is held), each with the morph's "before".
struct Row {
    name: String,
    kept: isize,
    patch: isize,
    define: isize,
}

fn measure(name: &str, define: &dyn Fn(u32) -> String, patch: &str) -> Row {
    let mut hub = Hub::default();
    let first = define(1);
    let second = define(2);
    let base = now();
    apply(&mut hub, &first);
    drop(hub.take_kept());
    let kept = now() - base;
    let (_, patch_peak) = peak_of(|| {
        apply(&mut hub, patch);
        drop(hub.take_kept());
    });
    let (_, define_peak) = peak_of(|| {
        apply(&mut hub, &second);
        drop(hub.take_kept());
    });
    drop(hub);
    Row {
        name: name.to_string(),
        kept,
        patch: patch_peak,
        define: define_peak,
    }
}

#[test]
fn a_widget_costs_the_heap_little() {
    let mut rows = Vec::new();
    rows.push(measure(
        "agent widget",
        &|rev| AGENT_DEFINE.replace("REV", &rev.to_string()),
        AGENT_PATCH,
    ));
    rows.push(measure(
        "ask",
        &|rev| ASK_DEFINE.replace("REV", &rev.to_string()),
        ASK_PATCH,
    ));
    for (n, cjk) in [
        (12, false),
        (18, false),
        (24, false),
        (32, false),
        (32, true),
    ] {
        let patch = grid_patch(n, 1, 1, cjk);
        let status = |rev| if rev == 1 { "working" } else { "needs-you" };
        rows.push(measure(
            &format!(
                "grid of {n}{}",
                if cjk { ", CJK at the limits" } else { "" }
            ),
            &move |rev| grid_define(n, rev, status(rev), cjk),
            &patch,
        ));
    }
    println!("| widget | kept | patch: extra at the peak | define: extra at the peak |");
    println!("|---|---|---|---|");
    for r in &rows {
        println!(
            "| {} | {:.1} KB | {:.1} KB | {:.1} KB |",
            r.name,
            r.kept as f64 / 1024.0,
            r.patch as f64 / 1024.0,
            r.define as f64 / 1024.0
        );
    }
    // The budgets, host bytes (64-bit; the C6 pays less). Before #215's review a grid of 32
    // kept 53 KB and its patch peaked 189 KB over that here; an agent widget kept 4.3 KB.
    const KB: isize = 1024;
    for r in &rows {
        let (kept, peak) = if r.name.starts_with("grid") {
            (14 * KB, 28 * KB)
        } else {
            (3 * KB, 5 * KB)
        };
        assert!(r.kept <= kept, "{}: keeps {} bytes", r.name, r.kept);
        assert!(
            r.patch <= peak,
            "{}: a patch peaks {} bytes over",
            r.name,
            r.patch
        );
        assert!(
            r.define <= peak,
            "{}: a define peaks {} bytes over",
            r.name,
            r.define
        );
    }
}
