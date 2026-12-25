//! ShrimpOS core: what the device draws, as data. Runs on the device and, compiled to
//! WebAssembly, in the browser, so it stays `no_std` and only needs an allocator.
//!
//! The way through it:
//! - [`protocol`] parses the hub's messages: a `define` becomes a [`widget::Widget`], a `scene`
//!   a [`protocol::Scene`].
//! - [`hub`] holds what the hub sent: the widgets, the scene, the answers given on the device,
//!   and the versions a change replaced (the content morph's "before").
//! - [`frame`] turns a scene into pane rectangles ([`frame::frame_of`]) and moves between two
//!   ([`frame::interpolate`]), timed by the motion tokens.
//! - [`layout`] lays a widget out in a pane: which elements keep a place and where (collapse).
//! - [`display`] composes a frame into a display list of flat draw commands in device pixels
//!   ([`display::compose`]).
//! - [`input`] says which Choice a device's buttons answer and keeps the numbered events
//!   until the hub acknowledges them.
//! - [`press`] is one clock for every press: short, the hold mark, long left / right, the
//!   middle hold (the tiles, then power off); [`control`] is the control centre the device
//!   draws itself (the tiles, their details, the hold's screens, the hold mark); [`dots`] are
//!   the position dots in full screen (where you are, and which of the others ask).
//! - [`buttons`] is the one table from a physical button to what it does; [`idle`] dims the
//!   screen and turns it off; [`pace`] times a device's moves (speed, easing, the frame
//!   schedule); [`settings`] are what a person tunes on the device and it keeps.
//! - [`overlay`] is the shrimp overlay (talking with the shrimp): the hub's `talk` state drawn
//!   over the dimmed scene, the buttons while it is open, and the double press that opens it.
//! - [`screen`] is who holds the screen when more than one thing wants it: the order (safe
//!   mode, an update, an approval, the rest of the overlay, the scene) and whether the overlay
//!   can be seen.
//! - [`touch`] is touch (round 7, "B · direct, as flicks"): the recogniser (a tap, a flick in
//!   four directions, the top edge; no hold), what a point hits (options with their hit areas,
//!   panes) and the rule set for the scene and the control centre; the board's touch
//!   controller's report.
//! - [`audio`] is voice on the link: the binary audio frames and the level of the voice.
//! - [`speaker`] is the hub's speech on the link: its binary frames and the buffer they play
//!   from.
//! - [`preview`] is the panel preview's wire format: an image streamed over USB to the panel
//!   for judging a design at true size (a development tool, not the hub's protocol).
//! - [`update`] is a firmware update over the air (ADR 0015): the offer's checks and the
//!   policy (who signed it, who asked, which hub offers it), the chunks pulled, written and
//!   hashed, the "prove itself, then mark valid" rule, the report after the restart; the flash
//!   behind a trait.
//! - [`sign_in`] signs the hub's challenge with the device's Ed25519 key (ADR 0009).
//! - [`link`] (feature `link`) is the encrypted link's device side (ADR 0010): the pinned hub in
//!   NVS, which connection to try next (and the migration from version 2), and the `NK` and
//!   pairing handshakes over `shrimp-link`.
//! - [`setup`] (feature `link`) is device setup over USB: the Wi-Fi network and the hub's
//!   address in NVS (and the migration from values built into the image), the serial
//!   commands that set them, and the trial that keeps new Wi-Fi only once it has joined.
//! - [`raster`] (feature `raster`) draws any rectangle of a display list into an RGB565
//!   buffer, with glyph bitmaps baked at build time: column strips on the device.
//!
//! Every size, colour and rule comes from [`tokens`], generated from `packages/schema` at build
//! time; text is measured with the baked Space Grotesk metrics in [`font`].
#![no_std]

extern crate alloc;
#[cfg(test)]
extern crate std;

pub mod audio;
pub mod boot;
pub mod buttons;
pub mod control;
pub mod display;
pub mod dots;
pub mod font;
pub mod frame;
pub mod hub;
pub mod idle;
pub mod input;
pub mod layout;
#[cfg(feature = "link")]
pub mod link;
pub mod morph;
pub mod num;
pub mod overlay;
pub mod pace;
pub mod press;
pub mod preview;
pub mod protocol;
#[cfg(feature = "raster")]
pub mod raster;
pub mod screen;
pub mod settings;
#[cfg(feature = "link")]
pub mod setup;
pub mod shelf;
pub mod sign_in;
pub mod speaker;
pub mod splash;
pub mod time;
pub mod tokens;
pub mod touch;
pub mod update;
pub mod widget;
