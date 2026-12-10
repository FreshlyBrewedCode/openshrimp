//! Measuring without a hub that plays along (#123): hub messages made on the board itself, fed
//! to the main loop as if the hub had sent them (`Event::Local`), for the serial commands
//! `talk` (the shrimp overlay in any state) and `scene` (a few widgets and scenes for timing
//! moves with and without the overlay on top). The hub never sees them; its next scene or the
//! next sign-in (`welcome` drops every widget) replaces them.
//!
//! - `talk listening|thinking|idle`, `talk reply|approval|error <text>`: the hub's `talk`.
//! - `talk-stop cap|refused|unavailable|busy`: the hub's `stop`.
//! - `scene focus-a|focus-b|peek|split|defs`: three widgets (`bench-a`, `bench-b`, agents at
//!   work with a project, a headline and a detail; `bench-ask`, an ask with No / Yes), defined
//!   once, then the scene: `focus-a` → `focus-b` is a full-screen move, `focus-a` → `peek` a
//!   peek rising, `peek` → `split` the split settling (PR #79's moves).

/// The widgets, as `define` messages.
const DEFINES: [&str; 3] = [
    r#"{"t":"define","id":"bench-a","rev":1,"status":"working","kind":"agent","since":{"$elapsed":"2026-12-10T00:00:00Z"},"elements":[{"key":"headline","type":"Headline","props":{"text":"Fixing the login redirect"}},{"key":"name","type":"Label","props":{"text":"api"}},{"key":"detail","type":"Detail","props":{"text":["cargo test",{"$elapsed":"2026-12-10T00:00:00Z"}]}}]}"#,
    r#"{"t":"define","id":"bench-b","rev":1,"status":"working","kind":"agent","since":{"$elapsed":"2026-12-09T23:30:00Z"},"elements":[{"key":"headline","type":"Headline","props":{"text":"Writing the release notes"}},{"key":"name","type":"Label","props":{"text":"docs"}},{"key":"detail","type":"Detail","props":{"text":["reading the changelog",{"$elapsed":"2026-12-09T23:30:00Z"}]}}]}"#,
    r#"{"t":"define","id":"bench-ask","rev":1,"status":"needs-you","kind":"agent","since":{"$elapsed":"2026-12-10T00:00:00Z"},"elements":[{"key":"question","type":"Headline","props":{"text":"Run the migration?"}},{"key":"name","type":"Label","props":{"text":"fix-auth"}},{"key":"choice","type":"Choice","props":{"options":[{"label":"No","value":"no"},{"label":"Yes","value":"yes"}]}}]}"#,
];

/// The hub messages for `scene <name>`; None if the name is not one.
pub fn scene(name: &str) -> Option<Vec<String>> {
    let scene = match name {
        "defs" => return Some(DEFINES.iter().map(|d| d.to_string()).collect()),
        "focus-a" => {
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"bench-a","size":"full","length":240,"surface":"grey"}]}}"#
        }
        "focus-b" => {
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"bench-b","size":"full","length":240,"surface":"grey"}]}}"#
        }
        "peek" => {
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"bench-a","size":"full","length":240,"surface":"grey"}],"peek":{"widget":"bench-ask","edge":"bottom","size":"strip","length":34,"surface":"orange"}}}"#
        }
        "split" => {
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{"widget":"bench-a","size":"half","length":119,"surface":"grey"},{"widget":"bench-ask","size":"half","length":119,"surface":"orange"}]}}"#
        }
        _ => return None,
    };
    let mut out: Vec<String> = DEFINES.iter().map(|d| d.to_string()).collect();
    out.push(scene.to_string());
    Some(out)
}

/// The hub's `talk` for `talk <state> [text]`; None if the state is not one.
pub fn talk(state: &str, text: &str) -> Option<String> {
    let text = json_str(text);
    Some(match state {
        "idle" | "listening" | "thinking" => format!(r#"{{"t":"talk","state":"{state}"}}"#),
        "reply" | "error" => format!(r#"{{"t":"talk","state":"{state}","text":{text}}}"#),
        "awaits" => format!(r#"{{"t":"talk","state":"reply","text":{text},"awaits":true}}"#),
        "approval" => format!(
            r#"{{"t":"talk","state":"approval","text":{text},"approval":"bench","no":"No","yes":"Yes"}}"#
        ),
        _ => return None,
    })
}

/// The hub's `stop` for `talk-stop <reason>`.
pub fn stop(reason: &str) -> Option<String> {
    matches!(reason, "cap" | "refused" | "unavailable" | "busy")
        .then(|| format!(r#"{{"t":"stop","reason":"{reason}"}}"#))
}

/// A JSON string (the serial line's text: no control characters reach it).
fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {}
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
