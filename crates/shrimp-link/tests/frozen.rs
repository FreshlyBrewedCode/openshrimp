//! The link is frozen (ADR 0015, section 5; `packages/protocol/lifeline.frozen.json`): every hub
//! and every shrimp from now on can open it, whatever messages they speak inside. A test here, not
//! in `src/`, so the checked-in WebAssembly build's stamp stays the link's own sources.

use shrimp_link::frame::{header, prologue, NK, NX};
use shrimp_link::{Mode, VERSION};

#[test]
fn the_link_stays_as_it_was_frozen() {
    let frozen: serde_json::Value = serde_json::from_str(include_str!(
        "../../../packages/protocol/lifeline.frozen.json"
    ))
    .unwrap();
    let link = &frozen["link"];
    assert_eq!(link["version"], u32::from(VERSION));
    assert_eq!(link["frame1Byte"], u32::from(header(Mode::Connect)[0]));
    assert_eq!(link["noise"]["connect"], NK);
    assert_eq!(link["noise"]["pair"], NX);
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    assert_eq!(link["prologue"]["connect"], hex(&prologue(Mode::Connect)));
    assert_eq!(link["prologue"]["pair"], hex(&prologue(Mode::Pair)));
}
