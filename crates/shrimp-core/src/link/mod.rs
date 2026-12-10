//! The device's side of the encrypted link (protocol version 3, ADR 0010; #132), with the
//! migration from version 2 (feature `link`, which brings `shrimp-link`):
//!
//! - [`store`]: where the pinned hub lives in NVS, behind a trait ([`store::Store`]), next to
//!   the keys earlier firmware wrote and never touching them.
//! - [`plan`]: what the device tries next (version 2, `NK`, `NX`) and what it shows, from how the
//!   last connection ended: a device without a pinned hub keeps the version 2 link until a
//!   hub's pairing window opens; a pinned one never falls back to clear text.
//! - [`session`]: the two handshakes as state machines over frames, no I/O: `NK` then a `hello`
//!   signed over `h` ([`session::Connect`]), and pairing inside `NX` ([`session::Pair`]: the
//!   code, SPAKE2, the confirmations, `pair`, `paired`).
//!
//! The firmware moves the frames (a WebSocket's binary frames) and runs the handshakes on a
//! short-lived thread; the simulator's `client.ts` is the reference for the same steps.

pub mod plan;
pub mod session;
pub mod store;

pub use plan::{Attempt, Ending, Next, Plan, Shows};
pub use session::{Connect, Connected, Pair, PairShow, PairStep};
pub use store::{Pin, Store};

/// The link crate itself (the transport, `Kind`), so the firmware links one copy through here.
pub use shrimp_link;
