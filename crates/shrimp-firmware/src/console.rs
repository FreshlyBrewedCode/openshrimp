//! Commands over the USB serial port (the one `flash.sh` logs from), one per line. The log
//! itself stays on ESP-IDF's console; this only reads what the host types.
//!
//! - `forget-hub`: forget the hub this board is bound to and the hub it pinned at pairing (the
//!   key stays): it goes back to version 2 and can be paired again or with another hub. The
//!   same as holding KEY for 3 s at boot.
//! - `pair-code`: print the pairing code, only while the pairing screen shows it (for the owner
//!   at the cable: the cable is physical access to the device, ADR 0010). Otherwise it says
//!   there is none.
//! - `key`: print the public key line again (the one `flash.sh` reads).
//! - `press <button> [long|hold=<ms>]`: a press of `top`, `middle` or `bottom` (also `left`,
//!   `right`, `up`, `down`, `select`, or the pins `boot`, `pwr`, `key`): the button goes down
//!   now and up after the hold (the main loop times the up edge) (60 ms; `long` 1200 ms; `hold=` 1 to 15000 ms), as the same two
//!   edges a real button sends (`top` is the left button): for testing asks and the hold without
//!   hands. Like a real press, the first one on a dimmed or dark screen only wakes it.
//! - `touch tap <x> <y>`, `touch up|down|left|right [<x> <y>]`, `touch edge`: a gesture as the
//!   touch panel's recogniser would say it (#145; design units, the 240 square; a flick starts
//!   at the screen's middle unless given, `edge` is a flick down from the top band): a contact
//!   down, then the gesture. For the rules and the latency from a gesture to its first frame
//!   without a finger; the first one on a dimmed or dark screen only wakes it, as a touch.
//! - `wifi-drop <seconds>`: disconnect the Wi-Fi station for that long (1 to 600 s), then let it
//!   rejoin: for testing link loss without touching the network.
//! - Setup over USB (`shrimp_core::setup`, ADR 0010 section 4): `setup ssid=<hex> pass=<hex>
//!   hub=<hex> crc=<crc32>` (new Wi-Fi, tried and kept once it joins; `hub=` alone changes the
//!   hub's address), `setup-status`, `wifi-scan`, `setup-clear`, `wifi-list` (the saved
//!   networks) and `wifi-forget ssid=<hex> crc=<crc32>`. Their replies are `SETUP|…`
//!   lines on stdout; the line itself is never logged or echoed (it carries the password).
//! - `tailnet <ip>:<port>`: reach the hub over its tailnet at this IPv4 address (100.64.0.0/10,
//!   the hub's device listener; ADR 0019), for a paired S3 away from the hub's network. The
//!   shrimp shows the login code. `tailnet disable` turns it off, `tailnet logout` also removes
//!   the identity (in safe mode without the network too), `tailnet` alone says how it stands.
//!   Replies are `TAILNET|…` lines on stdout; a change restarts the board after its reply.
//! - `status`: one `NUM|status|…` line (link, screen, clock, events waiting, idle state,
//!   battery), then `NUM|status_touch|…`, `NUM|status_boot|…` and `NUM|status_stack|…` (the
//!   least stack each long-lived task has had left, `stack::log_marks`, #283).
//! - `tune key=value …`: the settings a person keeps (`speed`, `ease`, `dim_after`,
//!   `off_after`, `bright`, `dim`, `fade`: `shrimp_core::settings`, saved in NVS, kept over a
//!   reboot; `tune reset` goes back to the defaults) and drawing switches for measuring motion
//!   (`nearest`, `fill`, `paced`, `fps`, `slow_fps`, `strip`: not kept). `tune` alone logs them.
//! - `bench`: render what is on screen again (not to the panel), timed by kind of command.
//! - `preview 480 480 <crc32>`: an image for the panel follows, as binary chunks
//!   (`shrimp_core::preview`, sent by `preview.sh`); `preview off` ends a preview.
//! - `press middle double`: a double press (down, up after 60 ms, down again 150 ms after the
//!   first, up 60 ms later): the shrimp overlay opens as it does by hand.
//! - Measuring the overlay and voice capture (#123) without a hub that plays along: `talk
//!   <state> [text]` and `talk-stop <reason>` (the hub's `talk` and `stop`, made on the board,
//!   [`crate::bench`]), `scene <name>` (bench widgets and scenes for moves), `mic <seconds>
//!   [null|tcp]` (a capture into a sink that is not the hub; `mic stop` ends it,
//!   [`crate::audio`]).
//!
//! - `firmware`: the update state in one `FW|…` line (ADR 0015, [`crate::ota`]): the running
//!   slot and its state, the image's SHA-256, its order and the floor, the kept manifest, the
//!   last try, the trusted key ids, a transfer under way. Read only; handled on this thread.
//! - Safe mode (#105, [`crate::boot`], handled on this thread before the table below):
//!   `safe-mode` (the boot line), `safe-mode next` (the next boot in safe mode),
//!   `safe-mode clear`, `safe-mode fail <stage> [boots]` / `safe-mode fail off` (a test
//!   failure), `reboot` (from safe mode or a halt: one normal try).
//!
//! All of them stay in release builds: they are harmless, and the playtest guide uses them.
//!
//! **Binary mode** (the panel preview): after a `preview 480 480 …` line the port's bytes
//! go to the chunk receiver, not the line reader, until the image is complete, a chunk is wrong
//! (then the bytes still in flight are dropped until the port is quiet for
//! [`DRAIN_QUIET_MS`]), nothing came for `preview::TIMEOUT_MS`, or the main loop ended the
//! preview ([`cancel_preview`]). The log only goes the other way (board to host), so it cannot
//! be read as image data.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;

use esp_idf_svc::sys;

use shrimp_core::buttons::Button;
use shrimp_core::preview::{self, Command, Got, Receiver};

use crate::{now_us, Event};

/// After a broken transfer, bytes are dropped until the port is this quiet (ms).
pub const DRAIN_QUIET_MS: i64 = 200;
/// The receive buffer: the chunks the host may send unanswered, and room for a line.
const RX_BUFFER: usize = preview::WINDOW * (preview::CHUNK_MAX + preview::CHUNK_OVERHEAD) + 512;

/// The longest command line (`setup` with its three values in hex). A longer line is dropped
/// whole, never cut and run.
const LINE_MAX: usize = shrimp_core::setup::LINE_MAX;

/// Set by the main loop when it ends a preview whose bytes still arrive.
static CANCEL: AtomicBool = AtomicBool::new(false);

/// The main loop ended the preview (a button, attention, `off`): drop the rest of the transfer.
pub fn cancel_preview() {
    CANCEL.store(true, Ordering::Release);
}

/// What the reader does with the port's bytes.
enum Mode {
    /// Command lines.
    Line,
    /// An image's chunks.
    Preview(Box<Receiver>),
    /// Dropping what is left of a broken transfer.
    Drain,
}

/// Starts a thread that reads lines from the USB serial port and sends the known commands.
pub fn start(tx: Sender<Event>) -> anyhow::Result<()> {
    let mut cfg = sys::usb_serial_jtag_driver_config_t {
        tx_buffer_size: 256,
        rx_buffer_size: RX_BUFFER as u32,
    };
    sys::esp!(unsafe { sys::usb_serial_jtag_driver_install(&mut cfg) })?;
    std::thread::Builder::new()
        .name("console".into())
        .stack_size(crate::board::CONSOLE_STACK)
        .spawn(move || {
            let _mark = crate::stack::register("console");
            let mut line = Vec::<u8>::new();
            // The line went over `LINE_MAX`: it is dropped when it ends.
            let mut overflow = false;
            let mut buf = [0u8; 256];
            let mut mode = Mode::Line;
            let mut last_rx = 0i64;
            loop {
                // Waiting for a line blocks; a transfer wakes every 50 ms for its timeout.
                let wait = match mode {
                    Mode::Line => u32::MAX, // portMAX_DELAY
                    _ => 50,                // ticks = ms (CONFIG_FREERTOS_HZ=1000)
                };
                let n = unsafe {
                    sys::usb_serial_jtag_read_bytes(buf.as_mut_ptr().cast(), buf.len() as u32, wait)
                };
                let now = now_us();
                let bytes = &buf[..n.max(0) as usize];
                if !bytes.is_empty() {
                    last_rx = now;
                }
                if matches!(mode, Mode::Preview(_)) && CANCEL.swap(false, Ordering::Acquire) {
                    mode = Mode::Drain;
                }
                for &b in bytes {
                    let ev = match &mut mode {
                        Mode::Drain => continue,
                        Mode::Preview(rx) => match rx.push(b) {
                            None => continue,
                            Some(Got::Chunk { seq, last }) => {
                                let data = rx.payload().to_vec();
                                if last {
                                    mode = Mode::Line;
                                }
                                Event::PreviewChunk { seq, data, last }
                            }
                            Some(Got::Fault(f)) => {
                                mode = Mode::Drain;
                                Event::PreviewFault(f)
                            }
                        },
                        Mode::Line => {
                            if b != b'\n' && b != b'\r' {
                                if line.len() < LINE_MAX {
                                    line.push(b);
                                } else {
                                    overflow = true;
                                }
                                continue;
                            }
                            if std::mem::take(&mut overflow) {
                                let setup = shrimp_core::setup::is_setup(&line);
                                line.clear();
                                log::warn!("console: a line over {LINE_MAX} bytes, dropped");
                                if !setup {
                                    continue;
                                }
                                Event::Setup(Err(shrimp_core::setup::ParseError::TooLong))
                            } else {
                                let cmd = String::from_utf8_lossy(&line).trim().to_string();
                                line.clear();
                                // Setup's lines (they may carry a password: never logged).
                                if let Some(r) = shrimp_core::setup::parse(&cmd) {
                                    drop(cmd);
                                    if tx.send(Event::Setup(r)).is_err() {
                                        return;
                                    }
                                    continue;
                                }
                                if let Some(r) = shrimp_core::setup::tailnet_command(&cmd) {
                                    if tx.send(Event::Tailnet(r)).is_err() {
                                        return;
                                    }
                                    continue;
                                }
                                // Safe mode's commands (#105) run here, on this thread: they
                                // work in a halt and when the main loop is stuck
                                // (`crate::boot`). After setup's lines, so a password never
                                // reaches them.
                                if crate::boot::command(&cmd) {
                                    continue;
                                }
                                // Updates over the air: `firmware` reports, changes nothing.
                                if crate::ota::command(&cmd) {
                                    continue;
                                }
                                let Some(ev) = parse(&cmd) else {
                                    if !cmd.is_empty() {
                                        log::warn!(
                                            "console: unknown command ({} bytes)",
                                            cmd.len()
                                        );
                                    }
                                    continue;
                                };
                                if let Event::Press(b, _) | Event::Double(b) = ev {
                                    // The down edge now; the main loop sends the up edge after the
                                    // hold (no thread per press).
                                    if tx.send(Event::Edge(b, true, now_us())).is_err() {
                                        return;
                                    }
                                }
                                if let Event::PreviewBegin(h) = ev {
                                    CANCEL.store(false, Ordering::Release);
                                    mode = Mode::Preview(Box::new(Receiver::new(h)));
                                }
                                ev
                            }
                        }
                    };
                    if tx.send(ev).is_err() {
                        return;
                    }
                }
                let quiet_ms = (now - last_rx) / 1000;
                match mode {
                    Mode::Preview(_) if quiet_ms >= preview::TIMEOUT_MS as i64 => {
                        mode = Mode::Line;
                        if tx
                            .send(Event::PreviewFault(preview::Fault::Timeout))
                            .is_err()
                        {
                            return;
                        }
                    }
                    Mode::Drain if quiet_ms >= DRAIN_QUIET_MS => mode = Mode::Line,
                    _ => {}
                }
            }
        })?;
    Ok(())
}

/// One command line as an event; None if it is not a command.
fn parse(cmd: &str) -> Option<Event> {
    let mut words = cmd.split_whitespace();
    let ev = match words.next()? {
        "forget-hub" => Event::ForgetHub,
        "pair-code" => Event::PairCode,
        "key" => Event::PrintKey,
        "status" => Event::Status,
        "bench" => Event::Bench,
        "tune" => return Some(Event::Tune(words.collect::<Vec<_>>().join(" "))),
        "talk" => {
            let state = words.next()?;
            let text = words.collect::<Vec<_>>().join(" ");
            return crate::bench::talk(state, &text).map(Event::Local);
        }
        "talk-stop" => Event::Local(crate::bench::stop(words.next()?)?),
        "scene" => Event::Scene(words.next()?.to_string()),
        "mic" => match words.next()? {
            "stop" => Event::Mic(None),
            s => {
                let secs: u32 = s.parse().ok()?;
                let sink = match words.next() {
                    None | Some("null") => crate::audio::Sink::Null,
                    Some("tcp") => crate::audio::Sink::Tcp,
                    Some(_) => return None,
                };
                Event::Mic(Some((secs.clamp(1, 3600), sink)))
            }
        },
        "press" => {
            let b = Button::parse(words.next()?)?;
            let hold = match words.next() {
                Some("double") => {
                    log::info!("console: press {} double", b.name());
                    return Some(Event::Double(b));
                }
                None | Some("short") => 60,
                Some("long") => 1200,
                Some(w) => w
                    .strip_prefix("hold=")?
                    .parse::<u32>()
                    .ok()?
                    .clamp(1, 15_000),
            };
            log::info!("console: press {} hold={hold}", b.name());
            Event::Press(b, hold)
        }
        "preview" => match preview::parse_command(&words.by_ref().collect::<Vec<_>>())? {
            Command::Begin(h) => Event::PreviewBegin(h),
            Command::Off => Event::PreviewOff,
        },
        "touch" => {
            use shrimp_core::touch::{Dir, Gesture};
            let kind = words.next()?;
            let mut num = || words.next().and_then(|w| w.parse::<f32>().ok());
            let (x, y) = match (num(), num()) {
                (Some(x), Some(y)) => (x.clamp(0.0, 239.0), y.clamp(0.0, 239.0)),
                (None, None) => (120.0, if kind == "edge" { 10.0 } else { 120.0 }),
                _ => return None,
            };
            let flick = |dir| Gesture::Flick {
                dir,
                x,
                y,
                edge: y < shrimp_core::touch::EDGE_BAND,
            };
            let g = match kind {
                "tap" => Gesture::Tap { x, y },
                "up" => flick(Dir::Up),
                "down" | "edge" => flick(Dir::Down),
                "left" => flick(Dir::Left),
                "right" => flick(Dir::Right),
                _ => return None,
            };
            log::info!("console: touch {g:?}");
            Event::TouchSim(g)
        }
        "wifi-drop" => {
            let s: u32 = words.next()?.parse().ok()?;
            Event::WifiDrop(s.clamp(1, 600))
        }
        _ => return None,
    };
    words.next().is_none().then_some(ev)
}
