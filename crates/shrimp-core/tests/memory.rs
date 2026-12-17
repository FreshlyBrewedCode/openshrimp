//! What the device's heap pays for a widget (#215, the reviews of layer 2): the bytes the hub
//! state keeps for a widget, and the extra bytes at the peak of a `patch` and of a `define`,
//! counted by a counting allocator around the same calls the firmware's main loop makes
//! (`HubMessage::parse`, `Hub::apply`, then `Hub::take_kept` and the content morph prepared
//! from the version kept). Parsing and applying are measured apart, so a copy `apply` makes
//! does not hide under the parse's peak.
//!
//! The message's text is in the baseline (the link already holds it). The host is 64-bit, so
//! every pointer, `String` and `Vec` counts twice what it costs on the C6 (32-bit): the budgets
//! below are host bytes and hold the device with room. ESP-IDF's own per-allocation overhead
//! (about 8 bytes an allocation) is not counted.
//!
//! `cargo test -p shrimp-core --test memory -- --nocapture` prints the table.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use std::collections::BTreeMap;

use shrimp_core::font::FontMeasure;
use shrimp_core::hub::Hub;
use shrimp_core::layout::Answer;
use shrimp_core::morph::{Content, Morph, Options};
use shrimp_core::protocol::HubMessage;
use shrimp_core::tokens::motion;
use shrimp_core::widget::Widget;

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
}

/// The widget's id in its define.
fn id_of(define: &str) -> String {
    match HubMessage::parse(define).expect("a define") {
        HubMessage::Define(w) => w.id,
        other => panic!("not a define: {other:?}"),
    }
}

/// The content morph's two ends, as the firmware's main loop gives them: the kept versions
/// before, the hub's widgets after.
struct Ends<'a> {
    kept: Option<&'a BTreeMap<String, (Widget, Option<Answer>)>>,
    hub: &'a Hub,
}

impl Content for Ends<'_> {
    fn widget(&self, id: &str) -> Option<&Widget> {
        self.kept
            .and_then(|k| k.get(id).map(|(w, _)| w))
            .or_else(|| self.hub.widget(id))
    }
    fn answer(&self, id: &str) -> Option<Answer> {
        self.hub.answer(id)
    }
}

/// One widget's numbers, the message's text and its parse outside every peak but the first:
/// - `kept`: what the hub state holds after the first define;
/// - `patch`: the extra at the peak of `Hub::apply` for a patch (the version before included);
/// - `before`: the version before the patch the hub keeps for the morph;
/// - `morph`: the extra at the peak of preparing the content morph from it (the kept version
///   held, as in the firmware's main loop);
/// - `define`: the extra at the peak of `Hub::apply` for a define of a new rev while the old
///   one is held, and `define_before` the version before it keeps;
/// - `parse`: the extra at the peak of parsing the patch (the message's own cost).
struct Row {
    name: String,
    kept: isize,
    patch: isize,
    before: isize,
    morph: isize,
    define: isize,
    define_before: isize,
    parse: isize,
}

fn measure(name: &str, define: &dyn Fn(u32) -> String, patch: &str) -> Row {
    let first = define(1);
    let second = define(2);
    let id = id_of(&first);
    let mut hub = Hub::default();
    apply(
        &mut hub,
        &format!(
            r#"{{"t":"scene","scene":{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{id}","size":"full","length":240,"surface":"black"}}]}}}}"#
        ),
    );
    let base = now();
    apply(&mut hub, &first);
    drop(hub.take_kept());
    let kept = now() - base;

    let (msg, parse) = peak_of(|| HubMessage::parse(patch).expect("a patch"));
    let (_, patch_peak) = peak_of(|| hub.apply(msg));
    let held = now();
    let before_map = hub.take_kept();
    assert!(
        before_map.contains_key(&id),
        "{name}: the patch changed the widget"
    );
    let frame = hub.frame.clone().expect("a frame");
    let (morph, morph_peak) = peak_of(|| {
        let ends = Ends {
            kept: Some(&before_map),
            hub: &hub,
        };
        Morph::new(
            frame.clone(),
            frame.clone(),
            motion::CONTENT_MS,
            &ends,
            &Ends {
                kept: None,
                hub: &hub,
            },
            0,
            &FontMeasure,
            Options::default(),
            None,
        )
    });
    assert!(morph.morphs(&id), "{name}: the change morphs");
    drop(morph);
    drop(before_map);
    let before = held - now();

    let msg = HubMessage::parse(&second).expect("a define");
    let (_, define_peak) = peak_of(|| hub.apply(msg));
    let held = now();
    drop(hub.take_kept());
    let define_before = held - now();
    drop(hub);
    Row {
        name: name.to_string(),
        kept,
        patch: patch_peak,
        before,
        morph: morph_peak,
        define: define_peak,
        define_before,
        parse,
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
    let kb = |b: isize| format!("{:.1} KB", b as f64 / 1024.0);
    println!(
        "| widget | kept | patch: parse | patch: apply | its before | morph | define: apply | its before |"
    );
    println!("|---|---|---|---|---|---|---|---|");
    for r in &rows {
        println!(
            "| {} | {} | {} | {} | {} | {} | {} | {} |",
            r.name,
            kb(r.kept),
            kb(r.parse),
            kb(r.patch),
            kb(r.before),
            kb(r.morph),
            kb(r.define),
            kb(r.define_before)
        );
    }
    // The budgets, host bytes (64-bit; the C6 pays less). Before #215's review a grid of 32
    // kept 53 KB and its patch peaked 189 KB over that here; an agent widget kept 4.3 KB. The
    // version a change keeps for the morph is what the move needs: for a grid of more items
    // than text rows hold, every item's state and the pointed item's words, a fraction of the
    // grid (a whole copy is caught here: `before` would be about what `kept` is).
    const KB: isize = 1024;
    for r in &rows {
        let grid = r.name.starts_with("grid");
        let (kept, peak, morph) = if grid {
            (14 * KB, 28 * KB, 40 * KB)
        } else {
            (3 * KB, 5 * KB, 24 * KB)
        };
        let check = |what: &str, v: isize, max: isize| {
            assert!(v <= max, "{}: {what} is {v} bytes, over {max}", r.name);
        };
        check("kept", r.kept, kept);
        check("the patch's parse", r.parse, peak);
        check("the patch's apply", r.patch, peak);
        check("the define's apply", r.define, peak);
        check("the morph", r.morph, morph);
        if grid {
            // The kept version is lean: every item's state is about 0.6 of the grid, a whole
            // copy about 1.0. A define's apply holds little but that (its parse is outside); a
            // patch's holds that and the new items (about the grid again).
            let part = |x: f64| (r.kept as f64 * x) as isize;
            check("the patch's before", r.before, part(0.7));
            check("the define's before", r.define_before, part(0.7));
            check("the define's apply", r.define, part(0.7));
            check("the patch's apply", r.patch, part(1.5));
        }
    }
}

/// #222: opening a grid's item keeps one ordinary widget (the view) while it is open, and the
/// grid's lean "before" for the morph until the frame takes it; stepping while open swaps one
/// view for the next. Host bytes, CJK at the limits (the item's words the largest they get).
#[test]
fn an_opened_item_costs_one_small_widget() {
    use shrimp_core::buttons::Button;
    let mut hub = Hub::default();
    apply(&mut hub, &grid_define(32, 1, "working", true));
    let id = id_of(&grid_define(32, 1, "working", true));
    apply(
        &mut hub,
        &format!(
            r#"{{"t":"scene","scene":{{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{{"widget":"{id}","size":"full","length":240,"surface":"black"}}]}}}}"#
        ),
    );
    let _ = hub.take_kept();
    let base = now();
    let (opened, peak) = peak_of(|| hub.press(Button::Middle));
    assert!(opened);
    let with_before = now() - base;
    drop(hub.take_kept());
    let open = now() - base;
    let (stepped, step_peak) = peak_of(|| hub.press(Button::Bottom));
    assert!(stepped);
    drop(hub.take_kept());
    let after_step = now() - base;
    println!(
        "open: {open} B held while open, {with_before} B with the morph's before, peak {peak} B; a step while open: peak {step_peak} B, then {after_step} B"
    );
    assert!(open <= 1024, "the open view holds {open} bytes");
    assert!(
        after_step <= 1024,
        "after a step the open view holds {after_step} bytes"
    );
    // The grid's lean before (every item's state, the pointed item's words) is the larger part.
    assert!(with_before <= 8 * 1024, "{with_before}");
    assert!(
        peak <= 8 * 1024 && step_peak <= 2 * 1024,
        "{peak} {step_peak}"
    );
}

/// A tap on the roster (#223): the hit test lays the grid out once and reads the places off its
/// draws (nothing kept, no list of places); pointing then costs what a step costs.
#[test]
fn a_tap_on_the_roster_costs_one_layout_while_it_lasts() {
    use shrimp_core::frame::frame_of;
    use shrimp_core::protocol::Scene;
    use shrimp_core::touch::rules::{self, Action};
    use shrimp_core::touch::Gesture;
    let mut hub = Hub::default();
    apply(&mut hub, &grid_define(32, 1, "working", true));
    let id = id_of(&grid_define(32, 1, "working", true));
    let scene = format!(
        r#"{{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{{"widget":"{id}","size":"full","length":240,"surface":"black"}}]}}"#
    );
    apply(&mut hub, &format!(r#"{{"t":"scene","scene":{scene}}}"#));
    let _ = hub.take_kept();
    let frame = frame_of(&Scene::parse(&scene).unwrap());
    // Every place of the roster, as a finger would land on it (a column apart, a row apart).
    let tap = |hub: &Hub, x: f32, y: f32| {
        rules::scene(
            &Gesture::Tap { x, y },
            &rules::Scene {
                frame: &frame,
                widget: &|id| hub.widget(id),
                answered: &|_| false,
                live: true,
                now: 0,
                measure: &FontMeasure,
                grid: hub.pointer_grid(),
                shelf: hub.shelf,
            },
        )
    };
    let base = now();
    let mut hit = None;
    let mut peak = 0;
    for y in (120..240).step_by(6) {
        let (a, p) = peak_of(|| tap(&hub, 100.0, y as f32));
        peak = peak.max(p);
        if let Action::Point(i) = a {
            hit.get_or_insert(i);
        }
    }
    let held = now() - base;
    let i = hit.expect("a place of the roster");
    let (pointed, point_peak) = peak_of(|| hub.point(i));
    assert!(pointed);
    drop(hub.take_kept());
    drop(hub.take_changed());
    let after = now() - base;
    println!(
        "a tap on a roster of 32: peak {peak} B while it lasts, {held} B held; pointing: peak {point_peak} B, then {after} B"
    );
    assert_eq!(held, 0, "a tap keeps nothing");
    assert_eq!(
        after, 0,
        "pointing keeps nothing once the morph took its before"
    );
    assert!(peak <= 8 * 1024, "{peak}");
    assert!(point_peak <= 8 * 1024, "{point_peak}");
}

/// The shelf open (#252): `os:shelf`, a roster grid of the hidden widgets as the hub composes it
/// (short ids, a name and a headline each at the catalog's limits in CJK, a kind and a time), at
/// the roster's 18 places and at the most items a grid holds (32). What it holds while open, and
/// the peaks of reading its define and applying it. It is forgotten when the shelf closes.
#[test]
fn the_open_shelf_costs_a_grid() {
    for n in [1usize, 8, 18, 32] {
        let items: Vec<String> = (0..n)
            .map(|i| {
                let c = char::from_u32(0x4e00 + (i * 7) as u32).unwrap();
                format!(
                    r#"{{"id":"w{}","name":"{}","headline":"{}","status":"{}","kind":"timer","since":{{"$elapsed":"2026-12-13T08:{:02}:00Z"}}}}"#,
                    i + 100,
                    c.to_string().repeat(24),
                    c.to_string().repeat(40),
                    if i % 2 == 0 { "working" } else { "calm" },
                    i % 60
                )
            })
            .collect();
        let define = format!(
            r#"{{"t":"define","id":"os:shelf","rev":0,"status":"calm","elements":[{{"key":"items","type":"Entities","props":{{"items":[{}],"roster":true,"title":"Shelf"}}}}]}}"#,
            items.join(",")
        );
        let mut hub = Hub::default();
        apply(
            &mut hub,
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"os:shelf","size":"full","length":240,"surface":"black"}]}}"#,
        );
        let base = now();
        let (msg, parse) = peak_of(|| HubMessage::parse(&define).expect("a define"));
        let (_, apply_peak) = peak_of(|| hub.apply(msg));
        drop(hub.take_kept());
        let held = now() - base;
        println!(
            "the shelf of {n}: {held} B held while open; peaks: parse {parse} B, apply {apply_peak} B; define {} B",
            define.len()
        );
        assert!(hub.shelf_choice().is_some(), "{n}: the pointer is there");
        // 18 places (the roster's) under 12 KB; 32 under 20 KB.
        assert!(
            held <= if n <= 18 { 12 * 1024 } else { 20 * 1024 },
            "{n}: {held}"
        );
    }
}

/// The shelf's items as the hub composes them (`shelfSpec`): `w<seq>` ids, a name and a headline
/// each at the catalog's limits in CJK, a kind and a time; `salt` changes the first headline.
fn shelf_items(n: usize, salt: usize) -> String {
    (0..n)
        .map(|i| {
            let c = char::from_u32(0x4e00 + (i * 7 + if i == 0 { salt } else { 0 }) as u32).unwrap();
            format!(
                r#"{{"id":"w{}","name":"{}","headline":"{}","status":"{}","kind":"agent","since":{{"$elapsed":"2026-12-13T08:{:02}:00Z"}}}}"#,
                i + 100,
                c.to_string().repeat(24),
                c.to_string().repeat(40),
                if i % 2 == 0 { "working" } else { "calm" },
                i % 60
            )
        })
        .collect::<Vec<_>>()
        .join(",")
}

/// The realistic worst case (#252's review): the shelf open with 32 items while a full agents'
/// grid of 32 is held, both CJK at the limits. A hidden widget changes while the shelf is open:
/// the hub patches `os:shelf` with the whole `items` array (a prop is replaced whole). Counted:
/// what both hold; the received message's text (the link holds it while it is read); the peaks
/// of parsing and applying the shelf's define and a patch; and the version a patch keeps for the
/// content morph until the frame takes it.
#[test]
fn an_open_shelf_of_32_beside_a_grid_of_32() {
    // The texts first: the link holds a message's text while it is read, and they are counted
    // into each peak by their length, not into what is held.
    let grid_text = grid_define(32, 1, "working", true);
    let define = format!(
        r#"{{"t":"define","id":"os:shelf","rev":1,"status":"calm","elements":[{{"key":"items","type":"Entities","props":{{"items":[{}],"roster":true,"title":"Shelf"}}}}]}}"#,
        shelf_items(32, 0)
    );
    let patch = format!(
        r#"{{"t":"patch","id":"os:shelf","rev":1,"set":{{"items":{{"items":[{}]}}}}}}"#,
        shelf_items(32, 1)
    );
    let mut hub = Hub::default();
    apply(
        &mut hub,
        r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"os:shelf","size":"full","length":240,"surface":"black"}]}}"#,
    );
    let base = now();
    apply(&mut hub, &grid_text);
    drop(hub.take_kept());
    let grid = now() - base;

    let at = now();
    let (msg, define_parse) = peak_of(|| HubMessage::parse(&define).expect("a define"));
    let parsed = now() - at;
    let (_, define_apply) = peak_of(|| hub.apply(msg));
    drop(hub.take_kept());
    let held = now() - base;
    let define_peak = grid + define.len() as isize + define_parse.max(parsed + define_apply);

    let at = now();
    let (msg, patch_parse) = peak_of(|| HubMessage::parse(&patch).expect("a patch"));
    let parsed = now() - at;
    let (_, patch_apply) = peak_of(|| hub.apply(msg));
    let with_before = now() - base;
    let before = hub.take_kept();
    assert!(
        before.contains_key("os:shelf"),
        "the patch changed the shelf"
    );
    drop(before);
    let after = now() - base;
    let patch_peak = held + patch.len() as isize + patch_parse.max(parsed + patch_apply);
    let kb = |b: isize| format!("{:.1} KB", b as f64 / 1024.0);
    println!(
        "a grid of 32 and the shelf of 32 (CJK): held {} (the grid {}, the shelf {}), {} with a patch's before; \
         the shelf's define: text {}, parse {}, apply {}, peak {}; a patch: text {}, parse {}, apply {}, peak {}",
        kb(held),
        kb(grid),
        kb(held - grid),
        kb(with_before),
        kb(define.len() as isize),
        kb(define_parse),
        kb(define_apply),
        kb(define_peak),
        kb(patch.len() as isize),
        kb(patch_parse),
        kb(patch_apply),
        kb(patch_peak),
    );
    // Once the morph took its before, what is held is what was (the patch replaced the items).
    assert!(
        (after - held).abs() <= 1024,
        "after a patch {after} B held, before it {held} B"
    );
    // Host bytes (64-bit; the C6 pays less).
    const KB: isize = 1024;
    assert!(held <= 28 * KB, "held {held}");
    assert!(define_peak <= 48 * KB, "the define's peak {define_peak}");
    assert!(patch_peak <= 56 * KB, "the patch's peak {patch_peak}");
}

/// Measure decode and apply as one operation, from the received frame to a ready
/// morph. The text is already queued. Count the lean before, but no second roster.
#[test]
fn grid_patches_borrow_the_frame_and_reuse_the_items() {
    for n in [12, 32] {
        let run = |text: &str| {
            let mut h = Hub::default();
            apply(&mut h, &grid_define(n, 1, "working", true));
            drop(h.take_kept());
            let (_, peak) = peak_of(|| apply(&mut h, text));
            assert!(h.changed());
            peak
        };
        let single = item(1, 1, true);
        let all = items(n, 1, true);
        let delta = |items: &str| {
            format!(
                r#"{{"t":"grids","changes":[{{"id":"agents","key":"widget","rev":1,"upsert":[{items}]}}]}}"#
            )
        };
        let one = run(&delta(&single));
        let every = run(&delta(&all));
        let full = run(&grid_patch(n, 1, 1, true));
        println!("{n} CJK items, parse through apply, bytes over idle: one {one}, every {every}, whole array {full}");
        assert!(one * 2 < full && every * 2 < full);
    }
}

#[test]
fn oversized_grid_lists_are_bounded_while_reading() {
    let bad = |list: &str| {
        let text = format!(r#"{{"t":"grids","changes":[{list}]}}"#);
        assert!(text.len() <= 65536);
        let mut hub = Hub::default();
        apply(&mut hub, &grid_define(1, 1, "working", false));
        let (effect, bytes) = peak_of(|| hub.apply(HubMessage::parse(&text).unwrap()));
        assert_eq!(effect, shrimp_core::hub::Effect::Resync);
        assert!(!hub.grid_patches());
        println!(
            "{} byte invalid grid frame: {bytes} bytes to reject",
            text.len()
        );
        assert!(bytes < 12 * 1024, "used {bytes} bytes");
    };
    let change = |props: &str| format!(r#"{{"id":"agents","key":"widget","rev":1,{props}}}"#);
    bad(&vec![change(r#""upsert":[]"#); 1200].join(","));
    bad(&change(&format!(
        r#""upsert":[{}]"#,
        vec!["0"; 32700].join(",")
    )));
    bad(&change(&format!(
        r#""upsert":[],"order":[{}]"#,
        vec![r#""a""#; 16350].join(",")
    )));
}

#[test]
fn a_batch_borrows_all_but_the_current_grids_order() {
    let mut hub = Hub::default();
    apply(&mut hub, &grid_define(32, 1, "working", false));
    let ids = (0..32).map(uuid).collect::<Vec<_>>();
    let order = serde_json::to_string(&ids).unwrap();
    let change = format!(r#"{{"id":"agents","key":"widget","rev":1,"upsert":[],"order":{order}}}"#);
    let list = vec![change; 32].join(",");
    let text = format!(r#"{{"t":"grids","changes":[{list}]}}"#);
    let (effect, bytes) = peak_of(|| hub.apply(HubMessage::parse(&text).unwrap()));
    assert_eq!(effect, shrimp_core::hub::Effect::None);
    println!("32 orders of 32 ids: {bytes} bytes over idle");
    assert!(bytes < 12 * 1024, "used {bytes} bytes");
}

#[test]
fn a_settled_count_pane_never_allocates_the_old_roster_for_a_headline() {
    let mut hub = Hub::default();
    apply(&mut hub, &grid_define(32, 1, "working", true));
    apply(
        &mut hub,
        r#"{"t":"scene","scene":{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{"widget":"agents","size":"quarter","length":58,"surface":"black"}]}}"#,
    );
    drop(hub.take_kept());
    let frame = hub.frame.clone().unwrap();
    let text = format!(
        r#"{{"t":"grids","changes":[{{"id":"agents","key":"widget","rev":1,"upsert":[{}]}}]}}"#,
        item(1, 1, true)
    );
    let (effect, bytes) = peak_of(|| hub.apply_on(HubMessage::parse(&text).unwrap(), Some(&frame)));
    assert_eq!(effect, shrimp_core::hub::Effect::None);
    assert!(hub.take_kept().is_empty());
    assert!(bytes < 3000, "used {bytes} bytes");
}
