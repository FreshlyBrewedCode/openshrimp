//! ShrimpOS on the Waveshare Touch AMOLED 2.16: joins Wi-Fi, connects to the hub, draws the
//! hub's scenes with the Rust core (`shrimp-core`) and moves between them, and sends the three
//! buttons back. One loop on the main task: network, button and serial events arrive over one
//! channel; between them it draws a move's frames on an absolute 30 fps schedule, or, at rest,
//! redraws when something changed or a time value ticks.
//!
//! Screens: boot (orange, the shrimp, the version) until Wi-Fi is up, "no hub" until the hub's
//! first scene ("not paired", "sign-in failed" or "other hub" when the sign-in is refused), the
//! hub's scene otherwise. When the link drops, the last scene stays (time values keep ticking)
//! and after a 3 s grace a strip rises at the bottom: "No hub".
//!
//! Buttons ([`buttons`], the core's one table `shrimp_core::buttons`): left to right BOOT, PWR,
//! KEY are top (up, the first option), middle, bottom (down, the second option). Their edges run
//! the core's one clock for presses (`shrimp_core::press`): short presses navigate (to the hub
//! as `button` events, numbered and re-sent after a reconnect until the hub's `ack`,
//! [`shrimp_core::input`]); left or right held 0.8 s on the ask you look at picks its first or
//! second option (`choose`, drawn "got it" at once), on a notice left marks it seen (a long `top`
//! to the hub); the middle hold opens the control centre at 0.8 s (`tune hold_tiles`), says
//! "Keep holding to power off" at twice that, "Off" at 0.75·T (at least 1.2 s before the
//! power-off) and switches the power off at T − 0.3 s (T: the PMIC's own power-key time).
//!
//! The control centre (`shrimp_core::control`, #69): six tiles the device draws itself (sleep,
//! battery, brightness, speed, hub, power off), with no hub and while not paired. No press goes
//! to the hub while it is open; an ask arriving meanwhile shows as its peek; leaving lands on it.
//!
//! Motion (`motion`): between two pictures of the hub the panes move and their content morphs
//! (the core's `morph`, as the lab draws it); a widget that changes without a new scene morphs
//! in place. `tune morph=all|crisp|off` (kept) chooses how.
//!
//! Idle (`shrimp_core::idle`): without a press or news the screen dims after `dim_after` and
//! turns off after `off_after` (the panel asleep, nothing drawn, the link and the clock up); a
//! press wakes it (that first press does nothing else), and so does a widget that wants more
//! attention than before (it starts asking, also after done; a new ask; [`idle::rising`]). Speed, easing, the idle times and the brightness are `tune` settings kept in NVS
//! ([`store`]).
//!
//! Panel preview (a design tool over USB): `preview.sh` streams an image over the serial
//! console ([`console`]) straight to the panel ([`screen`]). While it shows, the hub's messages
//! are still applied but nothing is drawn, the screen stays at full brightness and does not
//! dim; any button, `preview off`, a failed transfer or a widget that newly wants attention
//! ends it, and the scene is drawn again in full.
//!
//! The sign-in (ADR 0009): the board's Ed25519 key lives in NVS ([`keys`]); every connection
//! signs the hub's `challenge`. The first hub that lets the board in is the one it signs for
//! from then on; holding KEY (the right button) for 3 s at boot or the serial command `forget-hub` ([`console`])
//! forgets it. Numbers go to the log on lines starting with `NUM|` (see
//! docs/agents/firmware.md).
//!
//! The encrypted link and pairing (#132, ADR 0010): `shrimp_core::link::Plan` says what each
//! connection asks for. A board without a pinned hub keeps version 2 until the hub says a
//! pairing window is open (`pairing`), then asks to pair (`NX`, the code on screen); once paired
//! it connects with `NK` only, never in clear text again ("Can't verify the hub" if the hub
//! cannot prove its key; forgetting the hub is the way back). The handshakes run on the link
//! thread ([`link`]); the main loop seals and opens everything after them ([`net`]).

mod audio;
mod bench;
mod board;
mod boot;
mod buttons;
mod checklist;
mod clock;
mod console;
mod keys;
mod link;
mod motion;
mod net;
mod ota;
mod panel;
mod pmic;
mod screen;
mod screens;
mod setup;
mod stack;
mod store;
mod tailnet;
mod touch;

use std::collections::{BTreeMap, VecDeque};
use std::sync::mpsc;
use std::time::Duration;

use board::{DEVICE, KEY as KEY_GPIO};
use esp_idf_svc::{
    eventloop::EspSystemEventLoop,
    hal::{i2c, peripherals::Peripherals, units::Hertz},
    nvs::EspDefaultNvsPartition,
    sys,
};
use shrimp_core::boot::{Leave, Mode as BootMode, Stage};
use shrimp_core::buttons::Button;
use shrimp_core::control::{self, Control, Effect as CcEffect, Page};
use shrimp_core::display::{compose_cached, Cmd, DisplayList, LayoutCache};
use shrimp_core::dots::{self, Dots};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::{frame_of, Frame, FrameLayout};
use shrimp_core::idle::{self, Idle, News, Power, Seen};
use shrimp_core::input::{button_choice, ButtonChoice, Outbox};
use shrimp_core::layout::Answer;
use shrimp_core::link::shrimp_link::Kind;
use shrimp_core::link::{Attempt, Connected, Ending, PairShow, Pin, Plan, Shows};
use shrimp_core::morph::Content;
use shrimp_core::overlay::{self as ov, DoublePress, Overlay};
use shrimp_core::press::{Act, Hold, Presses, View};
use shrimp_core::preview::{Fault, Header, Reply};
use shrimp_core::protocol::{
    hello_version, AudioFormat, Event as HubEvent, Hello, HubIntro, HubMessage, RowLink, SceneDots,
    StopReason, TalkState, MESSAGES_VERSION, PROTOCOL_VERSION,
};
use shrimp_core::raster::Filter;
use shrimp_core::settings::{SetError, Settings};
use shrimp_core::shelf::{self, looked_at, PutAway};
use shrimp_core::sign_in::{decode_challenge, to_base64url, HubId};
use shrimp_core::splash::{self, Card, Handover, Qr};
use shrimp_core::tokens::{Status as WidgetStatus, Surface};
use shrimp_core::touch::rules::{
    self as touch_rules, Action as TouchAction, Moment as TouchMoment, On,
};
use shrimp_core::touch::target::{self as touch_target, Target as TouchTarget};
use shrimp_core::touch::{live as touch_live, Gesture, Touch};
use shrimp_core::update::after;
use shrimp_core::update::ask::{self as update_ask, Choice};
use shrimp_core::update::lifeline::{self, Older};
use shrimp_core::update::outgoing::{self, Outgoing};
use shrimp_core::update::trust::{self as fw_trust, Bound, Trust, Via};
use shrimp_core::widget::Widget;

use motion::{Before, Move, Start};
use screens::{Ctx, Local, Moment, Why};
use shrimp_core::hub::{Effect, Hub};

/// What the firmware says it is (`hello`, pairing, the tiles): the release its kept manifest
/// names and its image's short hash, worked out at boot (`ota::Ota::firmware`). The image itself
/// carries no version and no commit (ADR 0015, 5.4).
static FIRMWARE: std::sync::OnceLock<String> = std::sync::OnceLock::new();

fn firmware() -> String {
    FIRMWARE.get().cloned().unwrap_or_else(|| "unknown".into())
}

/// The running image's SHA-256 (hex) and order, worked out at boot (`ota::Ota::running`): what
/// `hello` says to a hub that announced the lifeline (ADR 0015, section 5; None when the image
/// could not be read).
static IMAGE: std::sync::OnceLock<(String, u32)> = std::sync::OnceLock::new();
/// How long the restart into an update waits for the hub's echo of the link's close (ms).
const RESTART_CLOSE_MS: u32 = 3000;
/// QSPI clock: Waveshare's demo value (80 MHz is untested with eyes on the screen).
const PCLK_HZ: u32 = 40_000_000;
/// Keep the hub's last picture this long after the link drops before the "No hub" strip (a
/// hub restart takes about a second).
const GRACE_US: i64 = 3_000_000;
/// Scene changes while the overlay shows are cut in together when they come within this long
/// of each other (ms): the brain often puts up a widget and changes it again at once.
const CUT_COALESCE_MS: i64 = 120;
/// After the socket opens, say in the log once if no `challenge` came within this long (no
/// challenge, no `hello`: the hub closes the connection after its own 5 s).
const CHALLENGE_WAIT_US: i64 = 3_000_000;
/// KEY (the right button, low when pressed) held this long at boot forgets the hub.
const FORGET_HOLD_US: i64 = 3_000_000;
/// … and is let go within this long (the device review): a button held longer is stuck (a case,
/// a weight on the board), not a person, and the hub stays.
const FORGET_STUCK_US: i64 = 15_000_000;
/// At boot on the battery, at or below this (percent): too low to start (#147).
const LOW_BATTERY_PERCENT: u8 = 2;
/// Heap and link state in the log this often.
const STEADY_US: i64 = 60_000_000;
/// The battery in the log this often.
const BATTERY_US: i64 = 300_000_000;
/// A brightness fade steps this often (ms).
const FADE_STEP_MS: i64 = 20;
/// The task watchdog's time-out once the main loop runs (ms; see [`watch_main_loop`]).
const WDT_MS: u32 = 30_000;

pub fn now_us() -> i64 {
    unsafe { sys::esp_timer_get_time() }
}

pub fn heap() -> (u32, u32) {
    unsafe {
        (
            sys::esp_get_free_heap_size(),
            sys::esp_get_minimum_free_heap_size(),
        )
    }
}

/// The task watchdog over the main task (the device review). Until then the watchdog watched
/// only the idle task and printed: a main loop that hung (a lock never let go, an I2C read that
/// never returned) or was starved by a task above it left the board frozen on the desk until
/// its power was cut. The main task is watched too, and a task that does not check in within
/// [`WDT_MS`] (the loop checks in at least once a second) restarts the board. Since safe mode
/// (#105) from the first line of `main`: a boot that hangs in a stage restarts and the stage
/// is blamed (`boot::enter` feeds it), and an idle task starved at boot (the bench's hung
/// network task, which only printed every 10 s) restarts too.
fn watch_main() {
    let cfg = sys::esp_task_wdt_config_t {
        timeout_ms: WDT_MS,
        // Watch the idle task on every core.
        idle_core_mask: (1 << sys::CONFIG_FREERTOS_NUMBER_OF_CORES) - 1,
        trigger_panic: true,
    };
    let mut r = unsafe { sys::esp_task_wdt_reconfigure(&cfg) };
    if r == sys::ESP_ERR_INVALID_STATE as sys::esp_err_t {
        r = unsafe { sys::esp_task_wdt_init(&cfg) };
    }
    let added = unsafe { sys::esp_task_wdt_add(core::ptr::null_mut()) };
    log::info!(
        "NUM|wdt|main|timeout_ms={WDT_MS}|panic=true|config_ok={}|added={}",
        r == sys::ESP_OK,
        added == sys::ESP_OK
    );
}

/// `make()`'s value in a box, built here and not in `main` (#283): `main`'s frame stays on the
/// main task's stack for as long as the device runs, and a value made there on its way into a
/// box would keep its size in it.
#[inline(never)]
fn boxed<T>(make: impl FnOnce() -> T) -> Box<T> {
    Box::new(make())
}

fn log_heap(tag: &str) {
    let (free, largest, min) = net::heap();
    log::info!("NUM|heap|{tag}|free={free}|largest={largest}|min_free={min}");
    #[cfg(esp32s3)]
    unsafe {
        // The total includes PSRAM. DMA strips and task stacks need internal RAM.
        let caps = sys::MALLOC_CAP_INTERNAL | sys::MALLOC_CAP_8BIT;
        log::info!(
            "NUM|internal|{tag}|free={}|largest={}|min_free={}",
            sys::heap_caps_get_free_size(caps),
            sys::heap_caps_get_largest_free_block(caps),
            sys::heap_caps_get_minimum_free_size(caps)
        );
    }
}

/// Before an offer is taken: the transfer's frame buffers (`net::frames`), reserved now so a
/// chunk never waits for memory mid-transfer. Short of it, a capture lingering after a listen
/// gives its buffers back first; then the offer is refused `memory` (ADR 0015: never an abort).
fn room_for_update(capture: &mut audio::Capture) -> bool {
    log_heap("offer");
    if net::frames::reserve() {
        log_heap("reserved");
        return true;
    }
    if capture.release() {
        // The audio task closes the codec and its channel and ends: give it a moment.
        for _ in 0..20 {
            std::thread::sleep(std::time::Duration::from_millis(10));
            if !audio::alive() {
                break;
            }
        }
        if net::frames::reserve() {
            log_heap("reserved_after_audio");
            return true;
        }
    }
    log_heap("no_room");
    false
}

/// What happens, as the main loop sees it (times in µs since boot).
pub enum Event {
    /// Wi-Fi came up (has an address) or went down.
    Wifi(bool, i64),
    /// The WebSocket of client `.0` opened / closed.
    Open(u32, i64),
    Closed(u32, i64),
    /// A text frame from client `.0`.
    Text(u32, i64, String),
    /// A binary frame from client `.0` (version 3: a handshake frame or a sealed message).
    Binary(u32, i64, Vec<u8>),
    /// Client `.0` received a frame larger than any the hub sends (`net::MAX_FRAME`).
    TooLarge(u32, i64),
    /// Client `.0` received a frame the heap had no room for (dropped, never an abort).
    NoMemory(u32, i64),
    /// The link thread finished `NK` on client `.0`: the link and the sealed `hello`.
    LinkUp(u32, Box<Connected>, Option<RowLink>),
    /// The link thread's connection `.0` ended this way (with the pin after `paired`).
    LinkEnd(u32, Ending, Option<(Pin, Option<[u8; 32]>)>),
    /// The pairing screen changes (the code, "Checking").
    PairShow(u32, PairShow),
    /// Serial command `pair-code`.
    PairCode,
    /// A button went down (true) or up, from the buttons or the serial command `press`.
    Edge(Button, bool, i64),
    /// Serial command `press <button> hold=<ms>`: the console sent the down edge; the main loop
    /// sends the up edge after the hold.
    Press(Button, u32),
    /// Serial command `wifi-drop <seconds>`.
    WifiDrop(u32),
    /// A setup line from the serial console (`setup`, `setup-status`, `wifi-scan`,
    /// `setup-clear`), or why it was refused.
    Setup(Result<shrimp_core::setup::Command, shrimp_core::setup::ParseError>),
    /// A serial `tailnet` command, or why it was refused.
    Tailnet(Result<shrimp_core::setup::NetworkAction, &'static str>),
    /// The Wi-Fi station dropped, or a join failed: ESP-IDF's reason code.
    WifiReason(u16),
    /// A `wifi-scan`'s results are in (or it failed).
    ScanDone,
    /// Serial command `forget-hub`.
    ForgetHub,
    /// Serial command `key`: print the key line again.
    PrintKey,
    /// Serial command `status`.
    Status,
    /// Serial command `tune <key>=<value> …`: drawing switches for measuring.
    Tune(String),
    /// Serial command `bench`: render what is on screen again, timed by kind of command.
    Bench,
    /// Serial command `preview 480 480 <crc>`: an image for the panel follows.
    PreviewBegin(Header),
    /// The next chunk of it (the image is complete with `last`).
    PreviewChunk {
        seq: u16,
        data: Vec<u8>,
        last: bool,
    },
    /// The transfer broke.
    PreviewFault(Fault),
    /// Serial command `preview off`.
    PreviewOff,
    /// Serial command `press <button> double`: the console sent the first down edge; the main
    /// loop sends the rest.
    Double(Button),
    /// The last finger left the glass (after the gesture it made, if any): a finger that rests
    /// holds a reply (design round 8, `Overlay::finger`).
    TouchLift(i64),
    /// A hub message made on the board (serial commands `talk`, `talk-stop`, `scene`; `bench`):
    /// handled as if the current connection had sent it.
    Local(String),
    /// Serial command `scene <name>`.
    Scene(String),
    /// Serial command `mic <seconds> <sink>` (None: `mic stop`).
    Mic(Option<(u32, audio::Sink)>),
    /// The audio task's reading of the voice: RMS and peak, dBFS.
    Level(f32, f32),
    /// Capture `.0` ended (stopped, its seconds were up, or it could not start).
    CaptureEnded(u32),
    /// Timestamped touch sample and the recogniser's decision, if any.
    Touch(checklist::Input),
    /// Serial command `touch …`: a gesture as if a finger made it (a contact down first).
    TouchSim(Gesture),
}

/// Whether the core lets `m` out now (`outgoing::gate`, the lab checks its copy against the same
/// rule): the link `n` as it stands, at `link`, on the lifeline or not, to the pinned hub or not.
fn may_send(link: Link, on_lifeline: bool, n: &net::Net, pinned: bool, m: Outgoing) -> bool {
    let state = match link {
        Link::Down => outgoing::LinkState::Down,
        Link::Challenge(_) | Link::Handshake => outgoing::LinkState::Opening,
        Link::Hello if on_lifeline => outgoing::LinkState::Lifeline,
        Link::Hello => outgoing::LinkState::Hello,
        Link::Live => outgoing::LinkState::Live,
    };
    let peer = outgoing::Peer {
        encrypted: n.encrypted(),
        pinned: pinned && n.asks == Attempt::Connect,
    };
    outgoing::gate(state, peer, m) == outgoing::Gate::Send
}

/// A sealed chunk of the hub's speech on the wire.
const SPEECH_FRAME_BYTES: usize =
    shrimp_core::link::shrimp_link::Link::sealed_len(shrimp_core::speaker::FRAME_BYTES);

/// The generation [`Event::Local`] messages pass as.
const LOCAL: u32 = u32::MAX;

/// A panel preview on screen.
struct Preview {
    /// When its transfer started (µs).
    t0: i64,
    /// Its bytes still arrive.
    receiving: bool,
}

/// A preview reply for the host on the console (plain stdout, not the log: no prefix).
fn reply(r: Reply) {
    println!("{}", r.line());
}

/// Ends a preview if one shows: the rest of its transfer dropped, the screen back to the idle
/// rules, the next draw complete. True if there was one (then redraw).
fn end_preview(
    why: &str,
    preview: &mut Option<Preview>,
    screen: &mut screen::Screen,
    idle: &mut Idle,
    now_ms: i64,
) -> bool {
    let Some(p) = preview.take() else {
        return false;
    };
    if p.receiving {
        console::cancel_preview();
    }
    screen.preview_end();
    idle.keep_lit(false, now_ms);
    log::info!("preview: ended ({why}); the scene is drawn again");
    reply(Reply::End(why.into()));
    true
}

/// How moves are drawn; the serial command `tune` changes it for measuring (not kept). The
/// settings a person keeps (speed, easing, idle, brightness) are [`Settings`].
#[derive(Clone, Copy, Debug)]
struct Tune {
    /// Scaled text nearest-neighbour while moving (bilinear at rest either way).
    nearest: bool,
    /// Strips held until the scan has passed them.
    paced: bool,
    /// A move's frame rate, and the rate it falls back to once a frame does not fit.
    fps: u32,
    slow_fps: u32,
    /// Frames over budget step down to `raster::draw_moving` before crisp (`floor=on|off`;
    /// `motion`'s doc).
    floor: bool,
}

impl Tune {
    /// Applies `key=value …`: the measuring switches here, the rest to `settings`. Returns
    /// whether `settings` changed (then they are saved). `reset` puts the settings back to the
    /// defaults.
    fn set(&mut self, screen: &mut screen::Screen, settings: &mut Settings, args: &str) -> bool {
        let mut changed = false;
        for kv in args.split_whitespace() {
            if kv == "reset" {
                *settings = Settings::default();
                changed = true;
                continue;
            }
            let Some((k, v)) = kv.split_once('=') else {
                log::warn!("tune: {kv}: not key=value");
                continue;
            };
            match settings.set(k, v) {
                Ok(()) => {
                    changed = true;
                    continue;
                }
                Err(SetError::BadValue) => {
                    log::warn!("tune: {k}: value not understood");
                    continue;
                }
                Err(SetError::UnknownKey) => {}
            }
            if k == "floor" {
                match v {
                    "on" | "1" => self.floor = true,
                    "off" | "0" => self.floor = false,
                    _ => log::warn!("tune: floor: on or off"),
                }
                continue;
            }
            let Ok(n) = v.parse::<u32>() else {
                log::warn!("tune: {k}: unknown key or value");
                continue;
            };
            match k {
                "nearest" => self.nearest = n != 0,
                "paced" => self.paced = n != 0,
                "fps" => self.fps = n.clamp(1, 60),
                "slow_fps" => self.slow_fps = n.clamp(1, 60),
                "fill" => screen.skip_fill = n == 0,
                "strip" => {
                    screen.strip_w = (n as i32).clamp(8, screen::STRIP_MAX) & !1;
                }
                _ => log::warn!("tune: {k}: unknown key"),
            }
        }
        log::info!(
            "NUM|tune|{self:?}|strip={}|skip_fill={}|kept: {}",
            screen.strip_w,
            screen.skip_fill,
            settings.line()
        );
        changed
    }
}

/// What is on screen.
#[derive(Clone, Debug, PartialEq)]
enum Showing {
    /// The title card at boot, before Wi-Fi starts.
    Boot,
    /// No hub's scene: the splash, a pairing screen, a refusal ([`screens::moment`]).
    NoHub(Why),
    /// The hub is there, its scene too, but the splash holds "Connected" until it has been up
    /// [`splash::MIN_MS`] (#147).
    Connected,
    /// After pairing: the celebration, then the overlay's shrimp says "Here I am." (#147).
    Handover,
    /// The tailnet's login code (ADR 0019), until the owner signed in or put it away.
    Login,
    /// The hub's scene; with the "Reconnecting" strip while the link is down.
    Hub(Option<Why>),
    /// Safe mode's card, for the whole boot (#105); `true`: the owner asked for it.
    Safe(bool),
    /// The update's screens (ADR 0015, design round 10): "Update?", "Plug me in", the shrimp
    /// that fills, "Checking", "Restarting" (`ota::Ota::view`); the number moves whenever what
    /// they say changes, so nothing is cloned per frame.
    Updating(u32),
}

impl Showing {
    /// Drawn by the splash (an empty frame with the card under it), not by a widget.
    fn splash(&self) -> bool {
        match self {
            Showing::Boot
            | Showing::Connected
            | Showing::Handover
            | Showing::Login
            | Showing::Safe(_)
            | Showing::Updating(_) => true,
            Showing::NoHub(w) => !matches!(
                w,
                Why::Refused(_) | Why::NotPaired(_) | Why::SignInFailed(_) | Why::OtherHub
            ),
            Showing::Hub(_) => false,
        }
    }
}

/// Where the connection to the hub is.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Link {
    Down,
    /// Socket open, waiting for the hub's `challenge` since this time.
    Challenge(i64),
    /// Version 3: socket open, the link thread runs the handshake (or the pairing session).
    Handshake,
    /// `hello` sent, waiting for `welcome`.
    Hello,
    Live,
}

/// A signed `hello` for this link, with the public key and signature in unpadded
/// base64url.
fn hello_json(
    key: &str,
    sig: &str,
    intro: Option<&HubIntro>,
    grid_patches: bool,
    touch: bool,
) -> (String, Option<RowLink>) {
    let firmware = firmware();
    let mut h = Hello::for_link(DEVICE, &firmware, intro, grid_patches);
    // The running image and its order, to a hub that reads them (its `hub` message said
    // `lifeline`); an older hub's `hello` is strict and gets neither.
    if let (Some(true), Some((image, order))) = (intro.map(|i| i.lifeline.is_some()), IMAGE.get()) {
        h.image = Some(image.clone());
        h.order = Some(*order);
    }
    // The microphones (ES7210): voice capture (#123).
    h.audio = true;
    #[cfg(esp32s3)]
    if audio::speaker::ready() {
        h.echo_speaker(intro);
    }
    h.key = Some(key);
    h.sig = Some(sig);
    checklist::hello(h, touch)
}

/// The one log line with the whole public key: `flash.sh` turns it into the `device add`
/// command and writes only the fingerprint to the redacted log.
fn log_key(keys: &keys::Keys) {
    log::info!(
        "KEY|{}|fingerprint={}",
        keys.identity.public_base64url(),
        keys.identity.fingerprint()
    );
}

/// Whether KEY (the right button) is held for 3 s from boot (the boot screen stays meanwhile)
/// and then let go within 15 s: a button still held then is stuck, and forgets nothing. Raw
/// GPIO calls; the button thread already runs (safe mode reads its buttons from the splash on),
/// so the pin goes back as that thread reads it ([`buttons::input`]), not merely reset.
fn key_held_at_boot() -> bool {
    let pressed = || unsafe { sys::gpio_get_level(KEY_GPIO) } == 0;
    unsafe {
        sys::gpio_set_direction(KEY_GPIO, sys::gpio_mode_t_GPIO_MODE_INPUT);
        sys::gpio_set_pull_mode(KEY_GPIO, sys::gpio_pull_mode_t_GPIO_PULLUP_ONLY);
    }
    std::thread::sleep(Duration::from_millis(5));
    let mut held = pressed();
    if held {
        log::info!("keys: KEY (right button) held at boot; keep holding 3 s to forget the hub");
        let t0 = now_us();
        while held && now_us() - t0 < FORGET_HOLD_US {
            std::thread::sleep(Duration::from_millis(20));
            held = pressed();
        }
        if !held {
            log::info!("keys: KEY released early; the hub stays");
        } else {
            log::info!("keys: KEY held 3 s; let go to forget the hub");
            while held && now_us() - t0 < FORGET_STUCK_US {
                std::thread::sleep(Duration::from_millis(20));
                held = pressed();
            }
            if held {
                log::warn!("keys: KEY still held after 15 s: a stuck button; the hub stays");
                buttons::input(KEY_GPIO);
                return false;
            }
            held = true;
        }
    }
    buttons::input(KEY_GPIO);
    held
}

/// The device's own widgets: the refusals' screen, the strip, the OS's questions.
struct Locals {
    no_hub: (Why, Local),
    link: (Why, Option<String>, Widget),
    confirm: Widget,
    /// "Forget <hub>?" for the hub it names.
    forget: (String, Widget),
    /// "Trust firmware key <fingerprint> from <hub>?" (or "… new firmware key …") for the hub
    /// and the page (its key) it names.
    trust: (String, Page, Widget),
    /// "Downgrade to <version>?", as the control centre last asked it ([`Control::question`];
    /// the "Older hub" card before it is a card, `splash::Card::Older`).
    older: Option<Widget>,
    /// What [`Locals::older`] was made from: the page and the screen it says (a new `lifeline`
    /// or the hub's refusal changes the words under the same id).
    older_of: Option<(Page, Option<Older>)>,
    /// The strip "Updated to 0.3.0" ("Back on 0.2.0") after an update (round 10,
    /// `update::after`), for the words it was made from.
    updated: Option<(String, Widget)>,
}

impl Locals {
    fn no_hub(&mut self, why: &Why) -> &Local {
        if self.no_hub.0 != *why {
            self.no_hub = (why.clone(), screens::no_hub(why));
        }
        &self.no_hub.1
    }

    fn link(&mut self, why: &Why, hub: Option<&str>) {
        if self.link.0 != *why || self.link.1.as_deref() != hub {
            self.link = (why.clone(), hub.map(String::from), screens::link(why, hub));
        }
    }

    fn forget(&mut self, hub: &str) -> &Widget {
        if self.forget.0 != hub {
            self.forget = (hub.into(), control::forget_widget(hub));
        }
        &self.forget.1
    }

    fn trust(&mut self, hub: &str, page: Page) -> &Widget {
        if let Page::Trust { changed, key } = page {
            if self.trust.0 != hub || self.trust.1 != page {
                self.trust = (hub.into(), page, control::trust_widget(hub, changed, &key));
            }
        }
        &self.trust.2
    }

    /// The OS question `cc` asks, made for `hub` if it names one.
    fn question(&mut self, cc: &Control, hub: &str) -> &Widget {
        match cc.page {
            Page::Forget => self.forget(hub),
            Page::Trust { .. } => self.trust(hub, cc.page),
            Page::GoBack => {
                let of = (cc.page, cc.older.clone());
                if self.older.as_ref().is_none_or(|w| w.id != control::GO_BACK)
                    || self.older_of.as_ref() != Some(&of)
                {
                    self.older = cc.question(None);
                    self.older_of = Some(of);
                }
                self.older.as_ref().unwrap_or(&self.confirm)
            }
            _ => &self.confirm,
        }
    }

    /// The strip after an update, made for `back` and `version` (`update::after::strip_words`).
    fn updated(&mut self, back: Option<bool>, version: &str) {
        let words = after::strip_words(back, version, &FontMeasure);
        if self.updated.as_ref().is_none_or(|(w, _)| *w != words) {
            let widget = after::strip_widget(&words);
            self.updated = Some((words, widget));
        }
    }

    /// The OS question `page` asks, as [`Locals::question`] last made it.
    fn asked(&self, page: Page) -> &Widget {
        match page {
            Page::Forget => &self.forget.1,
            Page::Trust { .. } => &self.trust.2,
            Page::GoBack => self.older.as_ref().unwrap_or(&self.confirm),
            _ => &self.confirm,
        }
    }
}

/// What the screen's panes show: the device's own widgets, else the hub's (with the answers
/// given on this device).
struct Shown<'a> {
    hub: &'a Hub,
    locals: &'a Locals,
}

impl Content for Shown<'_> {
    fn widget(&self, id: &str) -> Option<&Widget> {
        let l = self.locals;
        match id {
            _ if id == l.no_hub.1.widget.id => Some(&l.no_hub.1.widget),
            _ if id == l.link.2.id => Some(&l.link.2),
            _ if id == l.confirm.id => Some(&l.confirm),
            _ if id == l.forget.1.id => Some(&l.forget.1),
            _ if id == l.trust.2.id => Some(&l.trust.2),
            _ if l.older.as_ref().is_some_and(|w| w.id == id) => l.older.as_ref(),
            _ if id == after::STRIP => l.updated.as_ref().map(|(_, w)| w),
            // A grid's opened item is drawn in its place (#222).
            _ => self.hub.drawn(id),
        }
    }
    fn answer(&self, id: &str) -> Option<Answer> {
        self.hub.answer(id)
    }
}

/// The hub's frame with a strip of the device's own (`widget`: "No hub", "Updated to 0.3.0")
/// over its bottom edge, in place of a peek (`splash::with_strip`): black unless the pane under
/// it is (then calm 2), so it stands out.
fn with_strip(hub: &Hub, widget: &str) -> Option<Frame> {
    let scene = hub.scene.as_ref()?;
    let under = hub
        .frame
        .as_ref()
        .and_then(|f| {
            f.panes
                .iter()
                .filter(|p| p.peek.is_none())
                .max_by(|a, b| (a.rect.y + a.rect.h).total_cmp(&(b.rect.y + b.rect.h)))
        })
        .map(|p| p.surface);
    Some(frame_of(&splash::with_strip(scene, widget, under)))
}

/// What a held left or right acts on, found when it went down.
#[derive(Clone, Debug)]
enum Side {
    /// The ask you look at (a hub widget).
    Ask(ButtonChoice),
    /// The widget you look at, which left puts away on its release after 0.8 s (round 9,
    /// #251): "Dismiss" on what is finished, "Hide" on what is alive.
    PutAway(String, PutAway),
    /// The control centre's "Power off?" or "Forget <hub>?".
    Confirm(ButtonChoice),
    /// "This shrimp": left is Back, right Forget (or Pair).
    Shrimp,
    /// "Update?" (round 10): left is Later, right Update.
    Update(Choice),
}

/// Wi-Fi bars from the signal.
fn bars(rssi: Option<i8>) -> u8 {
    match rssi {
        None => 0,
        Some(r) if r >= -55 => 4,
        Some(r) if r >= -65 => 3,
        Some(r) if r >= -75 => 2,
        Some(_) => 1,
    }
}

fn empty_frame() -> Frame {
    Frame {
        layout: FrameLayout::Empty,
        direction: None,
        panes: Vec::new(),
        overflow: 0,
        shelf: 0,
    }
}

// A single loop exceeds Xtensa's jump and literal range (l32r reaches
// 256 KiB back). Give the large batches and repeated handlers their own
// functions there. The closures borrow loop state only for the call.
// On the C6 expand the original block directly.
#[cfg(esp32s3)]
#[inline(never)]
fn outlined<R>(run: impl FnOnce() -> R) -> R {
    run()
}

macro_rules! handler {
    ($($body:tt)*) => {{
        #[cfg(esp32s3)]
        { outlined(|| { $($body)* }) }
        #[cfg(esp32c6)]
        { $($body)* }
    }};
}

fn main() -> anyhow::Result<()> {
    sys::link_patches();
    esp_idf_svc::log::EspLogger::initialize_default();
    log::info!("shrimp-firmware, ESP-IDF {}", unsafe {
        core::ffi::CStr::from_ptr(sys::esp_get_idf_version())
            .to_str()
            .unwrap_or("?")
    });
    log_heap("boot");
    let t_boot = now_us();
    // Safe mode (#105): the watchdog first, then the record of the boots before this one says
    // how this one comes up (`boot`, `shrimp_core::boot`). From here on nothing ends `main`:
    // a stage either fails soft (skipped, noted in `status`), or, for the power and the panel
    // (nothing can be shown), halts with a slow retry.
    watch_main();
    let boot_rec = boot::start();
    let mode = boot_rec.mode();
    let (tx, rx) = mpsc::channel::<Event>();
    // The console before any stage: it works in a halt and in safe mode (the boot's commands
    // run on its own thread, `boot::command`).
    if let Err(e) = console::start(tx.clone()) {
        log::warn!("console: no serial commands ({e})");
    }
    if matches!(mode, BootMode::Halt { .. }) {
        boot::halt();
    }

    // Power: the PMIC's rails on.
    boot::enter(Stage::Power);
    let (p, sysloop) = match (Peripherals::take(), EspSystemEventLoop::take()) {
        (Ok(p), Ok(s)) => (p, s),
        (Err(e), _) | (_, Err(e)) => boot::failed(Stage::Power, &e),
    };
    let pins = board::pins(p.pins);
    let i2c_cfg = i2c::I2cConfig::new().baudrate(Hertz(100_000));
    let i2c = i2c::I2cDriver::new(p.i2c0, pins.sda, pins.scl, &i2c_cfg)
        .unwrap_or_else(|e| boot::failed(Stage::Power, &e));
    let mut pmic = pmic::Pmic::new(i2c);
    if let Err(e) = pmic.init() {
        boot::failed(Stage::Power, &e);
    }
    let boot_battery = match pmic.battery() {
        Ok(b) => {
            log::info!("NUM|battery|boot|{}", b.fields());
            Some(b)
        }
        Err(e) => {
            log::warn!("pmic: battery not readable ({e})");
            None
        }
    };
    // T: how long the PMIC's power key (the middle button) is held before the chip cuts the
    // power itself. The hold's steps are timed from it.
    let power_key_ms = match pmic.power_key() {
        Ok(k) => {
            log::info!(
                "NUM|pmic|power_key|reg27=0x{:02x}|reg22=0x{:02x}|off_ms={}|off_enabled={}|restarts={}",
                k.reg27,
                k.reg22,
                k.off_ms,
                k.off_enabled,
                k.restarts
            );
            k.off_ms
        }
        Err(e) => {
            log::warn!("pmic: power key not readable ({e}); taking 6 s");
            6000
        }
    };
    // Reset the panel before the first command.
    boot::enter(Stage::Panel);
    let mut panel = panel::Panel::new(PCLK_HZ, (screen::STRIP_MAX * panel::H * 2) as usize)
        .unwrap_or_else(|e| boot::failed(Stage::Panel, &e));
    if let Err(e) = pmic.reset_panel() {
        boot::failed(Stage::Panel, &e);
    }
    if let Err(e) = panel.init() {
        boot::failed(Stage::Panel, &e);
    }
    let mut screen = screen::Screen::new(panel).unwrap_or_else(|e| boot::failed(Stage::Panel, &e));
    log_heap("screen");
    boot::enter(Stage::Splash);

    // Boxed (#283), like the other state that lives as long as the loop: on the main task's
    // stack it would take room from everything `main` calls.
    let mut locals = boxed(|| Locals {
        no_hub: (Why::Wifi, screens::no_hub(&Why::Wifi)),
        link: (Why::Hub, None, screens::link(&Why::Hub, None)),
        confirm: control::confirm_widget(),
        forget: (String::new(), control::forget_widget("")),
        trust: (
            String::new(),
            Page::Tiles,
            control::trust_widget("", false, &[0; 8]),
        ),
        older: None,
        older_of: None,
        updated: None,
    });
    // The title card (#147): the orange shrimp and the word, before anything is connected. In
    // safe mode its safe state (#105), for the whole boot.
    let safe_card = match mode {
        BootMode::Safe { suspect } => Some(suspect.is_none()),
        _ => None,
    };
    let t = now_us();
    let list = splash::card(
        &safe_card.map_or(Card::Boot, |asked| Card::Safe { asked }),
        &FontMeasure,
    );
    let compose_us = now_us() - t;
    let d = screen
        .show(list, Filter::Bilinear, false, false)
        .unwrap_or_else(|e| boot::failed(Stage::Splash, &e));
    log::info!(
        "NUM|boot_screen|compose_us={compose_us}|render_us={}|draw_us={}|strips={}",
        d.render_us,
        d.total_us,
        d.strips
    );
    let mut showing = safe_card.map_or(Showing::Boot, Showing::Safe);
    if let Err(e) = buttons::start(tx.clone()) {
        log::warn!("buttons: not read ({e})");
        boot::soft("buttons");
    }
    // Safe mode's way out: left and right held together (`shrimp_core::boot::Leave`).
    let mut leave = safe_card.map(|_| Leave::default());
    let mut tune = Tune {
        nearest: true,
        paced: true,
        fps: 30,
        slow_fps: 20,
        floor: true,
    };
    // Storage: KEY held at boot, NVS, the settings. A partition that does not open, or a
    // namespace that does not, leaves the defaults (and no network: the key is there).
    let (forget_at_boot, nvs) = if mode.on(Stage::Storage) {
        boot::enter(Stage::Storage);
        let forget = key_held_at_boot();
        match EspDefaultNvsPartition::take() {
            Ok(n) => (forget, Some(n)),
            Err(e) => {
                log::warn!("storage: NVS did not open ({e}); the defaults, no network");
                boot::soft("storage");
                (false, None)
            }
        }
    } else {
        (false, None)
    };
    let mut store = match nvs.clone().map(store::Store::open) {
        Some(Ok(s)) => s,
        Some(Err(e)) => {
            log::warn!("settings: not readable ({e}); the defaults, not kept");
            boot::soft("settings");
            store::Store::none()
        }
        None => store::Store::none(),
    };
    let mut settings = store.load();
    log::info!("settings: {}", settings.line());
    // Too low to start (#147): "Plug me in" for 3 s, then off. Only on the battery (no USB), and
    // only when the gauge says almost empty; a dry power-off (`tune poweroff=dry`) boots on.
    if let Some(b) = boot_battery
        .as_ref()
        .filter(|b| !b.usb && b.present && b.percent.is_some_and(|p| p <= LOW_BATTERY_PERCENT))
    {
        log::warn!("NUM|battery|too_low_to_start|{}", b.fields());
        if let Err(e) = screen.show(
            splash::card(&Card::LowBattery, &FontMeasure),
            Filter::Bilinear,
            false,
            false,
        ) {
            log::warn!("power: the low battery card was not drawn ({e})");
        }
        std::thread::sleep(Duration::from_millis(splash::LOW_BATTERY_MS as u64));
        match pmic.power_off(settings.power_off_dry) {
            Ok(r) => log::info!("power: too low to start; off ({r:?})"),
            Err(e) => log::warn!("power: off failed: {e}"),
        }
    }
    let ms_now = || now_us() / 1000;
    let mut idle = Idle::new(settings.idle, ms_now());
    // The panel is awake, and the brightness last sent to it (the init sequence sets 0xFF).
    let mut panel_awake = true;
    let mut panel_level: u8 = 255;
    // Waking: drawn while the display is still off; display on after the first draw.
    let mut waking = false;
    // What the hub's scene shows, for news (a widget new on screen or newly wanting attention).
    let mut seen = Seen::default();
    // A panel preview on screen (nothing else is drawn meanwhile).
    let mut preview: Option<Preview> = None;
    // The press under way (`shrimp_core::press`), what a held left or right acts on, what it
    // showed last, the acts due, and a button whose press only ended a preview.
    let mut presses = Presses::new(power_key_ms, settings.hold_tiles);
    log::info!(
        "press: T={} ms: tiles at {} ms, keep holding at {} ms, Off at {} ms, power off at {} ms",
        power_key_ms,
        presses.tiles_at(),
        presses.keep_at(),
        presses.off_at(),
        presses.cut_at()
    );
    // The middle hold under way began in the control centre: its mark shows the back arrow.
    let mut hold_in_tiles = false;
    let mut side: Option<Side> = None;
    // The last button or finger down (ms): the question "Update?" waits for a quiet minute.
    let mut input_ms: i64 = 0;
    let mut last_view: Option<View> = None;
    let mut acts: Vec<Act> = Vec::new();
    let mut swallow: Option<Button> = None;
    // Touch (#145): the contact under way began at (µs) and only woke the screen; the option it
    // shows pressed (the choice and which of the two); the gesture waiting for its first frame
    // (contact µs, gesture µs, what), for the latency line; the touch panel asleep (Sleep tile);
    // when the scene last moved or changed (ms: options are live only after LIVE_MS at rest).
    let mut touch_t0: Option<i64> = None;
    let mut touch_woke = false;
    let mut touch_fill: Option<(ButtonChoice, usize)> = None;
    let mut touch_lat: Option<(i64, i64, &'static str)> = None;
    let mut touch_asleep = false;
    let mut t_still: i64 = 0;
    // When each widget last changed in place (ms; the device review): an option of a widget
    // that changed under the finger, or under a held button, answers nothing.
    let mut changed_at: BTreeMap<String, i64> = BTreeMap::new();
    // When the press that decided `side` went down (ms).
    let mut side_at: i64 = 0;
    // Simulated presses (`press … hold=`): their up edges, due at (µs).
    // … and the edges of `press … double` (button, down, due at µs).
    let mut sim_up: Vec<(Button, bool, i64)> = Vec::new();
    // The control centre, the confirm's frame, and the OS's "Off" after the power tile (until
    // the power-off) or after a dry power-off (until it returns to the scene), in ms.
    let mut cc = boxed(Control::default);
    let confirm_frame = control::confirm_frame();
    let mut power_at: Option<i64> = None;
    let mut off_until: Option<i64> = None;
    // An OS screen (the tiles, the hold's) was drawn last; leaving it cuts to the scene.
    let mut os_shown = false;
    // The battery for the tiles: read when they open and every 5 s while open.
    let mut battery: Option<(pmic::Battery, i64)> = None;
    let mut os_frames = 0u32;

    // Voice capture (#123): the audio task, started at the first listen; and the main loop's own
    // way into its channel (the bench's scenes).
    let mut capture = audio::Capture::new(tx.clone());
    let tx_local = tx.clone();
    // The network: Wi-Fi, the key, the link's plan. Off in safe mode when storage or the
    // network is the suspect; a Wi-Fi driver that does not start leaves the device offline.
    let net_on = mode.on(Stage::Network) && nvs.is_some();
    if net_on {
        boot::enter(Stage::Network);
    } else if mode.on(Stage::Network) {
        log::warn!("net: no storage, so no key and no network this boot");
    }
    // Setup over USB (ADR 0010 section 4): the Wi-Fi and the hub's address from NVS, or this
    // build's values written there first (the migration); none: "Set me up over USB". Read
    // whenever storage is up (also in safe mode, for `setup-status`). No record, a record that
    // does not open, or a password that does not join is never a boot failure: the device shows
    // "Set me up over USB" or "Joining Wi-Fi", and setup over USB stays possible.
    let mut record = match nvs.clone().map(setup::Record::open) {
        Some(Ok(r)) => Some(r),
        Some(Err(e)) => {
            log::warn!("setup: the record did not open ({e}); this build's values, this boot");
            boot::soft("setup");
            None
        }
        None => None,
    };
    let (boot_values, baked, saved) = match record.as_mut() {
        Some(r) => r.boot(),
        None => setup::Record::boot_without(),
    };
    let mut set_up = shrimp_core::setup::Setup::new(&boot_values, baked).with_saved(saved);
    // The station starts whenever the network is on, set up or not (`wifi-scan` needs it, and
    // the key's RNG the radio).
    let mut handshakes = net_on.then(|| link::Worker::new(tx.clone()));
    let mut net = match nvs.clone().filter(|_| net_on) {
        Some(n) => match net::Net::start(p.modem, sysloop, n, tx, boot_values.net.as_ref()) {
            Ok(n) => Some(n),
            Err(e) => {
                log::warn!("net: Wi-Fi did not start ({e}); offline this boot");
                boot::soft("wifi");
                None
            }
        },
        None => None,
    };
    drop(boot_values);
    if set_up.not_set_up() {
        log::warn!("setup: no Wi-Fi set up: \"Set me up over USB\" (openshrimp device setup)");
    }
    // Setup's actions, carried out after each batch of events; a `wifi-scan` asked for; the
    // next connection that opens is reported to the host (`SETUP|hub|reached`).
    let mut setup_acts: Vec<shrimp_core::setup::Action> = Vec::new();
    let mut scan_wanted = false;
    let mut watch_hub = false;
    log_heap("wifi_started");

    // The key: drawn after Wi-Fi started, so the RNG has the radio's entropy (without Wi-Fi,
    // `Keys::load` switches the ADC entropy source on for the draw). Without storage, a key for
    // this boot only (it connects to nothing).
    let nvs_ota = nvs.clone();
    let radio_on = net.is_some();
    let mut keys = boxed(|| {
        match nvs
            .filter(|_| net_on)
            .map(|n| keys::Keys::load(n, radio_on))
        {
            Some(Ok(k)) => k,
            other => {
                if let Some(Err(e)) = other {
                    log::warn!("keys: not readable ({e}); offline this boot");
                    boot::soft("keys");
                    net = None;
                }
                match keys::Keys::none() {
                    Ok(k) => k,
                    // No key at all, not even one for this boot (no seed the check took, or no
                    // memory for the check's stack, #283): nothing could name the device. A panic,
                    // not a clean restart: the boot record counts a fault reset (three in a row end
                    // in safe mode), and an update not yet proven goes back to the image before.
                    Err(e) => {
                        log::error!("keys: no key for this boot ({e}); restarting by a panic");
                        panic!("keys: no key for this boot: {e}");
                    }
                }
            }
        }
    });
    let fingerprint = keys.identity.fingerprint();
    let public_key = keys.identity.public_base64url();
    log_key(&keys);
    if forget_at_boot {
        match keys.forget_hub() {
            Ok(_) => log::info!(
                "keys: hub forgotten (KEY held at boot); the next hub that lets us in is ours"
            ),
            Err(e) => log::warn!("keys: the hub was not forgotten ({e})"),
        }
    }
    // The tailnet changed (or its hub is gone): restart once what was said about it is out.
    let mut tailnet_restart = false;
    // No hub (forgotten above, or a power cut part way through an earlier forget): no tailnet
    // identity stays behind. Only with the keys read: without them there may be a hub.
    if net.is_some() && keys.pin.is_none() {
        let (on, cleared) = setup::forget_tailnet(net.as_ref());
        tailnet_restart = on && cleared;
    }
    // The login code the person put away: it stays away until there is another one.
    let mut login_away: Option<Qr> = None;
    log::info!(
        "keys: fingerprint {fingerprint}, hub {}",
        keys.hub
            .as_ref()
            .map_or("none yet".to_string(), keys::hub_name)
    );
    log_heap("keys");
    // Updates over the air (ADR 0015): the running image's hash, what is kept about it, whether
    // it is to prove itself, and the report the hub is owed. Before the first connection:
    // `hello` says what the firmware is.
    let mut ota = ota::Ota::boot(nvs_ota);
    let _ = FIRMWARE.set(ota.firmware());
    let running = ota.running();
    if running.sha256 != [0; 32] {
        let hex: String = running.sha256.iter().map(|b| format!("{b:02x}")).collect();
        let _ = IMAGE.set((hex, running.order));
    }
    log::info!("NUM|firmware|{}", firmware());
    ota.publish(keys.pin.as_ref());
    // The encrypted link (#132): what each connection asks for, from the pin (ADR 0010).
    let mut plan = Plan::new(keys.pin.is_some());
    match &keys.pin {
        Some(p) => log::info!(
            "link: paired with hub {} ({:?}): version 3 (NK) only",
            keys::hub_name(&p.hub_id),
            p.name
        ),
        None => log::info!("link: no pinned hub: version 2 until a hub opens a pairing window"),
    }
    if let Some(n) = net.as_mut() {
        n.set_next(plan.next(), None);
    }
    // Touch (#145): the panel's controller on the interrupt; None if it could not start (a
    // controller that does not answer is noted by the touch task).
    let touch_cmd = if mode.on(Stage::Touch) {
        boot::enter(Stage::Touch);
        match touch::start(pins.touch_int, pins.touch_rst, tx_local.clone()) {
            Ok(c) => Some(c),
            Err(e) => {
                log::warn!("touch: not read ({e})");
                boot::soft("touch");
                None
            }
        }
    } else {
        None
    };
    // Audio: the microphone's codec must answer on I2C (the capture starts at the first
    // listen). Without it no listen opens: the double press does nothing.
    let audio_on = mode.on(Stage::Audio) && {
        boot::enter(Stage::Audio);
        #[cfg(esp32s3)]
        audio::speaker::probe();
        audio::probe()
    };
    capture.off = !audio_on;
    boot::enter(Stage::Up);
    log::info!(
        "boot: up in {} ms ({} mode; off: {})",
        (now_us() - t_boot) / 1000,
        mode.name(),
        mode.off()
    );
    // The stacks after start-up (#283): the least each task had left so far (bytes).
    stack::log_marks("stack|up");
    // Healthy once: the loop drew a frame and a minute has passed (`shrimp_core::boot`).
    let mut healthy = false;
    // The handshake of the current version 3 connection, what the connection's end means
    // (set before the close when the device knows), and whether a code was shown on it.
    let mut handshake: Option<link::Session> = None;
    let mut ending: Option<Ending> = None;
    let mut pair_shown = false;
    // The hub id of the challenge we last signed: bound to on `welcome` if we have none yet.
    let mut signed_for: Option<HubId> = None;
    let mut challenge_warned = false;

    let mut hub = boxed(Hub::default);
    let mut rows = boxed(checklist::Checklist::default);
    let mut clock = clock::Clock::new();
    // The hub's time zone (minutes east of UTC, from `welcome`; None from an older hub): the
    // tiles' clock, and the time they show now.
    let mut utc_offset: Option<i32> = None;
    let mut tiles_clock: Option<String> = None;
    // Event numbers start at a random point per boot, so a restart cannot repeat them.
    let mut outbox = Outbox::new(unsafe { sys::esp_random() } >> 1);
    let mut link = Link::Down;
    // Nothing set up: "Set me up over USB". Values that are set but off this boot (safe mode, a
    // driver that did not start) stay "Joining Wi-Fi".
    let mut why = if set_up.not_set_up() {
        Why::NotSetUp
    } else {
        Why::Wifi
    };
    let mut t_wifi_up: Option<i64> = None;
    let mut t_down: Option<i64> = Some(t_boot);
    let mut t_open: Option<i64> = None;
    let mut first_welcome = true;
    let mut dirty = true;
    // Earliest receipt of a message whose change is not drawn yet.
    let mut pending_rx: Option<i64> = None;
    // When a time value on screen changes next (monotonic µs).
    let mut tick_at: Option<i64> = None;
    // The position dots (#81): their clock, the hub's dots last seen, when they change next by
    // themselves (monotonic ms), whether the screen was active and an OS screen up last time.
    let mut dots = Dots::default();
    let mut dots_seen: Option<SceneDots> = None;
    let mut dots_at: Option<i64> = None;
    let mut was_active = true;
    let mut os_was = false;
    // The shrimp overlay (`shrimp_core::overlay`, #118): the hub's talk state drawn over the
    // dimmed scene, the double press of the middle button that opens it, and when its picture
    // changes next by itself (the shrimp rising, the dots, a page; monotonic ms).
    let mut talk = boxed(Overlay::default);
    let mut double = DoublePress::default();
    // The shelf's pointed item when a single middle press began its window (#252): the press
    // brings back that item only, never one the pointer went to while it waited.
    let mut middle_on: Option<(String, String)> = None;
    // When the hub last heard that the open shelf was opened or in use (#252).
    let mut in_use = shelf::InUse::default();
    let mut talk_at: Option<i64> = None;
    // Voice (#123): the `listen-start` the hub has not acknowledged yet (the audio waits for
    // its `ack`), the hub's `stop` holding the capture until the next listen, and a level the
    // overlay draws next.
    let mut listen_n: Option<u32> = None;
    // While the overlay shows, the hub's scene underneath changes as a cut (see `under_overlay`
    // in the loop): whether it does now (for the log), when the coalesced cut is due (ms), and
    // that the next draw is that cut (for its log line).
    let mut cuts_under = false;
    let mut cut_at: Option<i64> = None;
    let mut cut_due_log = false;
    let mut capture_held = false;
    let mut level_due = false;
    // When this device last sent `listen-start` (µs; the close log says how long before it).
    let mut t_listen: Option<i64> = None;
    // Whether this device's listen hears speech: the room measured, speech above it
    // (`shrimp_core::audio::SpeechGate`); a new one for every listen.
    let mut gate: Option<Box<shrimp_core::audio::SpeechGate>> = None;
    // Overlay events made while the hub's messages are handled (the hub turned this device's
    // exchange to listening): sent after them, like a press's.
    let mut talk_out: Vec<HubEvent> = Vec::new();
    // Wi-Fi power save is off while the microphone streams to the hub.
    let mut ps_off = false;
    // The splash and the pairing moment (#147): when the current run of title cards went up
    // (µs; "Connected" is held until it has been up `MIN_MS`), the hand-over after a pairing and
    // its own overlay (the shrimp that says "Here I am."), the pairing session's QR code (and
    // whether it shows alone, larger), the device's name from `welcome`, what the splash drew
    // last (its commands under the screen clip: the first pane grows over them), what a move
    // that left the splash or the empty state draws under its panes, and when the empty state
    // steps next (ms).
    let mut splash_since = t_boot;
    let mut handover: Option<Handover> = None;
    let mut hello = boxed(Overlay::default);
    let mut hello_at: Option<i64> = None;
    let mut pair_qr: Option<Qr> = None;
    let mut qr_large = false;
    let mut device_name: Option<String> = None;
    // The hub reads revisions on answers (its `welcome` carried `talk`, #100): a `choose` names
    // the widget's `rev` then. An older hub's strict schema would refuse the field.
    let mut answers_named = false;
    let mut moment_now: Option<Moment> = None;
    // The update's screen in `moment_now`, by its number (`Showing::Updating`).
    let mut moment_gen: Option<u32> = None;
    let mut splash_drawn: Option<DisplayList> = None;
    let mut under: Option<Vec<Cmd>> = None;
    let mut under_now: Option<Vec<Cmd>> = None;
    let mut empty_at: Option<i64> = None;
    // "Connected" has been on the panel (the first pane may grow over it now).
    let mut connected_drawn = false;
    // "Forget" or "Pair" answered in "This shrimp": done once the presses are handled.
    let mut deferred: Option<CcEffect> = None;
    // Trusting the pinned hub's firmware key (ADR 0015; `shrimp_core::update::trust`): the
    // question, its answers for the hub, and whether the control centre shows it now.
    let mut trust = Trust::default();
    let mut trust_shown = false;
    // The hub keeps this shrimp on the lifeline (ADR 0015, section 5): the message version said
    // in this link's `hello`, and "Your hub is older …" waiting to show (once per `lifeline`).
    let mut spoken = MESSAGES_VERSION;
    // It stays until it is dismissed (no way back) or its question is answered; closed any other
    // way (the screen going off, something earlier in `shrimp_core::screen::Layer` taking the screen) it
    // shows again, at the step it had reached. The newest screen, the step, and the screen a Yes
    // was said on are the core's (`lifeline::OlderState`): an answer is about what showed.
    let mut olders = boxed(lifeline::OlderState::default);
    let mut older_shown = false;
    let mut older_told = false;
    // On the lifeline (a `lifeline` heard on this link): what may go out is the core's
    // (`outgoing::gate`), with the link at `Hello` for good there.
    let mut on_lifeline = false;
    // The hub's image the owner said Yes to: `update-request` goes out after the presses.
    let mut go_back: Option<lifeline::HubImage> = None;
    // The question's first showing woke the screen (news); a later one does not.
    let mut trust_told = false;
    // What the screen shows at rest (or moves to), the frame drawn last, and a move under way.
    let mut target = empty_frame();
    let mut on_screen = target.clone();
    let mut moving: Option<Box<Move>> = None;
    // Pane layouts from frame to frame (cleared whenever something may have changed a widget).
    let mut layouts = LayoutCache::default();
    let mut t_steady = now_us();
    let mut t_battery = now_us();
    // While anything of an update is about (`Ota::active`): the power, read once a second (the
    // question's "starts once plugged in", "Plug me in", the progress card's second line).
    let mut update_power: (bool, Option<u8>) = (true, None);
    let mut t_update_power: i64 = 0;
    let mut t_second = now_us();
    let mut msgs = 0u32;
    let mut redraws = 0u32;
    // Redraws for a time value alone (not logged one by one).
    let mut ticks = 0u32;
    // The costliest tick redraw since the last steady line: µs to flush, strips, rows drawn.
    let mut tick_max = (0i64, 0u32, 0u32);
    let (mut moves, mut presses_n, mut sent_events, mut acks) = (0u32, 0u32, 0u32, 0u32);
    // Moves with the content morph, of them in place (a widget changed without a new scene),
    // and how many fell back to crisp.
    let (mut morphs, mut in_place, mut crisp_fallbacks) = (0u32, 0u32, 0u32);
    // Moves that stepped down to `draw_moving` (frames over budget).
    let mut moving_fallbacks = 0u32;

    // A connection ended (closed, abandoned, Wi-Fi gone): the plan says what comes next, when,
    // and what the screen says meanwhile (#132). `$n`: the `Net`.
    macro_rules! link_ended {
        ($n:expr, $t:expr, $e:expr) => { handler! {
            let t: i64 = $t;
            let e: Ending = $e;
            let attempt = $n.asks;
            handshake = None;
            pair_shown = false;
            ending = None;
            if link != Link::Down {
                t_down.get_or_insert(t);
            }
            link = Link::Down;
            rows.disconnect(&mut hub, ms_now());
            ota.link_lost();
            // Nobody to talk to. Listening or thinking, the overlay says so calmly and closes by
            // itself (the playtest: a listen that just stopped); anything else closes (the hub
            // sends it again after the next `welcome` if it is still open there).
            let was = talk.talk().state;
            talk.lost(t / 1000, &FontMeasure);
            if talk.open() {
                log::info!("NUM|talk|link_lost|was={}", was.name());
            }
            double.cancel();
            let next = plan.ended(attempt, e, t / 1000);
            log::info!(
                "NUM|link|ended|attempt={attempt:?}|ending={e:?}|next={:?}|after_ms={:?}|shows={:?}",
                next.attempt,
                next.after_ms,
                next.shows
            );
            $n.set_next(next.attempt, next.after_ms);
            let hub_name = || keys.pin.as_ref().map_or_else(|| "hub".to_string(), |p| p.name.clone());
            why = match next.shows {
                // A refusal stays on screen while the board keeps trying and the hub keeps
                // answering; a connect that fails (the hub is gone) says so instead.
                Shows::Nothing
                    if (e == Ending::Refused || why == Why::OtherHub)
                        && matches!(
                            why,
                            Why::Refused(_) | Why::NotPaired(_) | Why::SignInFailed(_) | Why::OtherHub
                        ) =>
                {
                    why.clone()
                }
                Shows::Nothing => {
                    if set_up.not_set_up() {
                        Why::NotSetUp
                    } else if $n.wifi_up() {
                        Why::Hub
                    } else {
                        Why::Wifi
                    }
                }
                Shows::Looking if plan.asked() => Why::Asking,
                Shows::Looking => Why::Looking(fingerprint.clone()),
                Shows::CantVerify => Why::CantVerify(hub_name()),
                Shows::TooOld => Why::TooOld,
                Shows::Failed { failures, .. } => Why::PairFailed(failures),
                Shows::Stopped => Why::PairStopped,
                Shows::Paired => {
                    // The celebration, then the hand-over to the overlay's shrimp (#147).
                    handover = Some(Handover { at: t / 1000 });
                    *hello = Overlay::default();
                    hello_at = Some(t / 1000);
                    Why::Paired(hub_name())
                }
            };
            if !matches!(why, Why::PairCode(..)) {
                qr_large = false;
            }
            dirty = true;
        } };
    }

    // The pinned hub as the trust question sees it (`b`: None with no hub pinned): its id, its
    // name and the firmware key kept for it.
    macro_rules! with_bound {
        ($b:ident => $e:expr) => {{
            let kept = keys.fw_key();
            let $b = keys.pin.as_ref().map(|p| Bound {
                hub_id: &p.hub_id,
                hub: &p.name,
                kept: kept.as_ref(),
            });
            $e
        }};
    }
    // The pinned hub is gone ("Forget hub", `not-paired`): its firmware key went with it
    // (`store::forget`), and a trust question about it closes unanswered (ADR 0015, open point 3).
    macro_rules! trust_forget {
        () => {{
            trust.forget();
            if cc.trusting() {
                cc.close();
            }
            trust_shown = false;
        }};
    }
    // Forget the hub (the serial `forget-hub`, "Forget" in "This shrimp"): the pinned hub's
    // keys and the version 2 binding go, the device key stays; back to version 2 (ADR 0010).
    // The hub's side stays as it is (`device remove` there).
    macro_rules! forget_hub {
        ($how:expr) => {{
            trust_forget!();
            // First: a power cut in between leaves a hub without the tailnet, not the reverse.
            tailnet_restart |= setup::forget_tailnet(net.as_ref()).0;
            match keys.forget_hub() {
                Ok(true) => log::info!(
                    "keys: hub forgotten ({}); version 2, and the next hub that lets us in is ours",
                    $how
                ),
                Ok(false) => log::info!("keys: no hub to forget"),
                Err(e) => log::warn!("keys: forgetting the hub failed: {e}"),
            }
            let pinned = plan.pinned();
            plan.forget();
            if why.refused() {
                why = Why::Hub;
            }
            dirty = true;
            if let Some(n) = net.as_mut() {
                if n.asks != Attempt::Plain || pinned {
                    n.abandon(now_us(), "forget-hub");
                    link_ended!(n, now_us(), Ending::Lost);
                    n.set_next(plan.next(), Some(0));
                } else {
                    n.set_next(plan.next(), None);
                }
            }
        }};
    }

    // A button event to the hub (numbered, waits for the link).
    macro_rules! to_hub {
        ($b:expr, $long:expr, $ms:expr) => {
            handler! {
                let live = link == Link::Live;
                let json = outbox.push(
                    HubEvent::Button {
                        button: $b.name(),
                        long: $long,
                    },
                    $ms,
                    live,
                );
                if live && net.as_mut().is_some_and(|n| n.send(&json)) {
                    sent_events += 1;
                }
                log::info!(
                    "input: button {} {} to the hub{}",
                    $b.name(),
                    if $long { "long" } else { "short" },
                    if live { "" } else { " (waits for the link)" }
                );
            }
        };
    }
    // Touch's own events to the hub (`tap`, `dismiss`; numbered, waiting for the link).
    macro_rules! to_hub_event {
        ($e:expr, $ms:expr) => {
            handler! {
                let e: HubEvent = $e;
                let live = link == Link::Live;
                let what = format!("{e:?}");
                let json = outbox.push(e, $ms, live);
                if live && net.as_mut().is_some_and(|n| n.send(&json)) {
                    sent_events += 1;
                }
                log::info!(
                    "input: {what} to the hub{}",
                    if live { "" } else { " (waits for the link)" }
                );
            }
        };
    }
    // The tiles opened over the open shelf (#252): the hub closes it, so holding middle is a way
    // out of the shelf and closing the tiles lands on the screen underneath.
    macro_rules! shelf_covered {
        ($ms:expr) => {{
            if hub.frame.as_ref().is_some_and(shelf::shown) {
                log::info!("input: the tiles cover the shelf: it closes");
                to_hub_event!(HubEvent::Shelf { open: false }, $ms);
            }
        }};
    }
    // A step on the open shelf (#252): the hub hears it is in use, at most every 10 s, and its
    // 60 s calm time starts again.
    macro_rules! shelf_in_use {
        ($ms:expr) => {{
            if hub.shelf_choice().is_some() && in_use.stepped($ms) {
                to_hub_event!(HubEvent::Shelf { open: true }, $ms);
            }
        }};
    }
    // Talking: the overlay's events to the hub (numbered, waiting for the link like a press).
    macro_rules! to_talk {
        ($e:expr, $ms:expr) => {
            handler! {
                let mut e: HubEvent = $e;
                let live = link == Link::Live;
                #[cfg(esp32s3)]
                audio::speaker::said(&e);
                let mut go_now = false;
                // The capture for this listen started (its audio goes out once the `listen-start`
                // is on the wire).
                let mut opens = false;
                if let (HubEvent::ListenStart { .. }, true) = (&e, live) {
                    // Voice (#123): the capture starts now; its frames wait for the hub's `ack`.
                    if let Some(old) = listen_n.take() {
                        outbox.ack(old);
                    }
                    capture_held = false;
                    t_listen = Some(now_us());
                    gate = Some(Box::new(shrimp_core::audio::SpeechGate::new(
                        now_us() / 1000,
                    )));
                    let g = net.as_ref().map(|n| n.generation());
                    if let Some(g) = g {
                        if capture.start(audio::Sink::Link(g), None) {
                            e = HubEvent::ListenStart {
                                audio: Some(AudioFormat::PCM16),
                            };
                            listen_n = Some(outbox.next_number());
                            // On the encrypted link the audio streams at once (#102): every
                            // version 3 hub knows voice, a refusal answers `stop` (or `error`)
                            // before any `ack` and closes the gate, and the hub drops audio from
                            // a device that may not talk. On version 2 an older hub may not know
                            // voice at all: the frames wait for the `ack` (500 ms kept).
                            // (`go` once the `listen-start` is out, below.)
                            go_now = net.as_ref().is_some_and(|n| n.encrypted());
                            opens = true;
                        }
                    }
                }
                // The audio of a listen goes out after what starts it and before what ends it, or
                // not at all: the gate closes before an ending is sent and opens only once the
                // `listen-start` is out (a frame the task had ready meanwhile is dropped, not sent
                // ahead of it: the hub drops audio with no listen open). It opens only for a capture
                // this `listen-start` started and only once that `listen-start` is on the wire (the
                // device review: never for a `listen-start` that waits for the link, or one that
                // did not go out).
                if matches!(e, HubEvent::ListenEnd { .. } | HubEvent::Talk { .. }) {
                    net::audio_gate(false);
                }
                let what = format!("{e:?}");
                let json = outbox.push(e, $ms, live);
                let sent = live && net.as_mut().is_some_and(|n| n.send(&json));
                if sent {
                    sent_events += 1;
                }
                if opens && sent {
                    net::audio_gate(true);
                    if go_now {
                        capture.go();
                        log::info!("NUM|talk|stream_at_once");
                    }
                } else if opens {
                    // Not on the wire: nothing may stream for it (the link closes next).
                    log::warn!("NUM|talk|listen_start_not_sent; the capture stops");
                    capture.stop("listen-start-not-sent");
                    if let Some(k) = listen_n.take() {
                        outbox.ack(k);
                    }
                }
                log::info!(
                    "talk: {what} to the hub{}",
                    if live { "" } else { " (waits for the link)" }
                );
            }
        };
    }
    // An ask answered on the device: "got it" at once, `choose` to the hub.
    macro_rules! answer {
        ($c:expr, $i:expr, $ms:expr) => {
            handler! {
                let c: ButtonChoice = $c;
                let (option, value) = c.options[$i].clone();
                log::info!("input: answers {} with option {option}", c.widget);
                hub.answered(
                    &c.widget,
                    Answer {
                        element: c.element,
                        option,
                    },
                    &c.key,
                );
                let live = link == Link::Live;
                let json = outbox.push(
                    HubEvent::Choose {
                        widget: c.widget,
                        element: c.key,
                        value,
                        // The widget's revision when the finger landed or the button went down
                        // (#100), to a hub that reads it (its `welcome` carried `talk`).
                        rev: answers_named.then_some(c.rev),
                    },
                    $ms,
                    live,
                );
                if live && net.as_mut().is_some_and(|n| n.send(&json)) {
                    sent_events += 1;
                }
                dirty = true;
            }
        };
    }

    // Leaves the control centre; with an ask's peek up, lands on it (a short middle focuses it).
    macro_rules! leave {
        ($ms:expr) => {
            handler! {
                cc.close();
                if let Some(id) = cc.peek.take() {
                    // Still peeking, or settled where a middle press focuses it (the pane you look
                    // at, or an even split, where the hub focuses the most urgent): one short middle.
                    let peeking = hub
                        .scene
                        .as_ref()
                        .and_then(|s| s.peek.as_ref())
                        .is_some_and(|p| p.widget == id);
                    let focused = hub
                        .scene
                        .as_ref()
                        .is_some_and(|s| s.layout == shrimp_core::protocol::Layout::Focus);
                    let looked = hub.frame.as_ref().and_then(looked_at);
                    let settled = !focused
                        && hub.widget(&id).is_some()
                        && (looked == Some(id.as_str()) || looked.is_none());
                    if (peeking || settled) && matches!(showing, Showing::Hub(_)) {
                        log::info!("control: lands on {id}");
                        to_hub!(Button::Middle, false, $ms);
                    }
                }
                dirty = true;
            }
        };
    }
    // What the tiles show.
    macro_rules! cc_status {
        () => {
            handler! {
                let (percent, charging) = battery.as_ref().map_or((None, false), |(b, _)| {
                    (
                        b.percent,
                        matches!(
                            b.charge,
                            "charging" | "trickle" | "pre-charge" | "topping-up"
                        ),
                    )
                });
                let lk = if link == Link::Live {
                    control::Link::Hub
                } else {
                    match &why {
                        Why::Wifi | Why::NotSetUp => control::Link::NoWifi,
                        Why::Hub => control::Link::Looking,
                        Why::NotPaired(_) => control::Link::NotPaired,
                        Why::SignInFailed(_) => control::Link::Refused("sign-in failed".into()),
                        Why::OtherHub => control::Link::Refused("other hub".into()),
                        Why::Refused(c) => control::Link::Refused(c.clone()),
                        Why::Looking(_) | Why::PairStopped => control::Link::NotPaired,
                        Why::Asking | Why::PairCode(..) | Why::Checking(_) | Why::Paired(_) => {
                            control::Link::Refused("pairing".into())
                        }
                        Why::PairFailed(_) => control::Link::Refused("pairing failed".into()),
                        Why::CantVerify(_) => control::Link::Refused("can't verify".into()),
                        Why::TooOld => control::Link::Refused("hub too old".into()),
                    }
                };
                // The tile Clear's counts (#255): this connection's scene (one since the
                // `welcome`), while the link is live.
                let (shown, clearable) = control::Status::of_scene(
                    hub.live_scene().filter(|_| link == Link::Live),
                );
                control::Status {
                    percent,
                    charging,
                    bright: control::bright_step(settings.idle.bright),
                    shown,
                    clearable,
                    link: lk,
                    bars: bars(net.as_ref().and_then(|n| n.rssi())),
                    key: fingerprint.clone(),
                    version: firmware(),
                    time: utc_offset
                        .and_then(|z| clock.now().map(|t| shrimp_core::time::clock_text(t, z))),
                    name: device_name.clone(),
                    // Paired: the pinned hub's name; bound the old way (version 2): "your hub".
                    hub: keys
                        .pin
                        .as_ref()
                        .map(|p| screens::name_of(&p.name))
                        .or_else(|| keys.hub.map(|_| "your hub".to_string())),
                }
            }
        };
    }
    macro_rules! save_settings {
        () => {{
            let saved = if settings == Settings::default() {
                store.reset()
            } else {
                store.save(&settings)
            };
            if let Err(e) = saved {
                log::warn!("settings: not saved ({e})");
            }
            log::info!("settings: {}", settings.line());
        }};
    }
    // What a tile asks for.
    macro_rules! effect {
        ($e:expr, $ms:expr) => { handler! {
            match $e {
                CcEffect::Sleep => {
                    log::info!("control: sleep: screen off now");
                    cc.peek = None;
                    idle.sleep($ms);
                }
                CcEffect::Bright(n) => {
                    settings.idle.bright = control::BRIGHT_LEVEL[(n.clamp(1, 4) - 1) as usize];
                    idle.set(settings.idle, $ms);
                    save_settings!();
                }
                // Clear (#255): the hub puts everything away; the tiles closed.
                CcEffect::Clear => {
                    log::info!("control: Clear");
                    to_hub_event!(HubEvent::Clear, $ms);
                }
                CcEffect::PowerOff => {
                    log::info!("control: Turn off: Off for 2 s, then the power goes");
                    power_at = Some($ms + 2000);
                }
                // Both change the link: done after this batch of presses and touches.
                CcEffect::Forget => {
                    log::info!("control: Forget answered: the pinned hub goes");
                    deferred = Some(CcEffect::Forget);
                }
                CcEffect::Pair => {
                    log::info!("control: Pair: looking for a pairing window");
                    deferred = Some(CcEffect::Pair);
                }
                // "Downgrade to <version>?" answered on the device: Yes asks the hub for it
                // (sent once the presses are handled); Cancel changes nothing and the "Older
                // hub" card stands again. The answer is about the screen it was given on
                // (`cc.older`), not a newer one.
                CcEffect::GoBack(yes) => {
                    log::info!("lifeline: go back: {}", if yes { "Yes" } else { "Cancel" });
                    if yes {
                        older_shown = false;
                        go_back = olders.yes(cc.older.as_ref());
                        deferred = Some(CcEffect::GoBack(true));
                    }
                }
                // Only the person on the device answers (a hold, a tap on No, or leaving on
                // purpose): keep the key for the hub that asked, if it is still the pinned one.
                CcEffect::Trust(yes) => {
                    trust_shown = false;
                    match with_bound!(b => trust.answer(yes, b)) {
                        Some(k) => match keys.keep_fw_key(&k.hub_id, &k.key) {
                            Ok(()) => {
                                log::info!(
                                    "trust: Yes: the hub's firmware key {} is kept",
                                    to_base64url(&k.key)
                                );
                                // The console's `firmware` line shows the kept key now, not at
                                // the next boot.
                                ota.publish(keys.pin.as_ref());
                            }
                            Err(e) => log::warn!("trust: keeping the hub's firmware key failed: {e}"),
                        },
                        None => log::info!(
                            "trust: {}: nothing kept",
                            if yes { "Yes, but the hub that asked is gone" } else { "No" }
                        ),
                    }
                }
                CcEffect::None | CcEffect::Close => {}
            }
        } };
    }
    // Both the overlay and the checklist start with the same panel owners.
    macro_rules! panel {
        ($ms:expr, $view:expr) => {{
            shrimp_core::screen::Panel {
                card: match &moment_now {
                    Some(Moment::Card(c)) => Some(c),
                    _ => None,
                },
                pairing: matches!(moment_now, Some(Moment::Pair(_))),
                control: cc.open,
                hold: power_at.is_some()
                    || off_until.is_some()
                    || $view.is_some_and(|v| v.off || v.keep.is_some()),
                preview: preview.is_some(),
                lit: idle.lit($ms),
            }
        }};
    }
    // Whether the overlay can be seen (`shrimp_core::screen::cover`, the one place that decides
    // it), told to the overlay before each round's input and again after it: covered (a card of
    // the splash, safe mode, an update, the control centre and its questions, the hold's
    // screens, a preview, a dark panel) it ends this device's listen (`dismiss`), starts none,
    // takes no press or touch, holds its clock, and an approval under a card above approvals
    // says `unshown` to the hub once.
    let mut talk_cover = shrimp_core::screen::Cover::Seen;
    macro_rules! cover {
        ($ms:expr) => {
            handler! {
                let ms: i64 = $ms;
                let v = presses.view(ms);
                let panel = panel!(ms, v);
                let c = shrimp_core::screen::cover(&panel);
                if c != talk_cover {
                    if talk.open() {
                        log::info!(
                            "talk: the overlay is {} (was {})",
                            c.name(),
                            talk_cover.name()
                        );
                    }
                    talk_cover = c;
                }
                if let Some(e) = talk.cover(c, ms) {
                    log::info!("NUM|talk|covered|{}|{e:?}", c.name());
                    to_talk!(e, ms);
                    dirty = true;
                }
            }
        };
    }
    // Recompute the whole cover before input and presentation. A local
    // strip, a hold mark and the overlay's exit animation also own pixels.
    macro_rules! row_cover {
        ($ms:expr, $motion:expr, $frame:expr) => {{
            let ms = $ms;
            let view = presses.view(ms);
            let mut panel = panel!(ms, view);
            panel.lit &= panel_awake && idle.power() == Power::Active;
            panel.hold |= view.is_some_and(|v| v.mark.is_some());
            let overlay = !matches!(showing, Showing::Hub(_))
                || ota.updating()
                || ota.question_shown()
                || ota.after_shown()
                || talk.shows(ms);
            let transition = $motion || hub.frame.as_ref() != Some($frame);
            dirty |= rows.cover(&mut hub, &panel, overlay, transition);
        }};
    }
    // Safe mode keeps the overlay closed (#105): an approval there only tells the hub `unshown`.
    let mut safe_unshown: Option<Option<String>> = None;

    loop {
        unsafe { sys::esp_task_wdt_reset() };
        let now = now_us();
        if !healthy && shrimp_core::boot::healthy(redraws + os_frames, (now - t_boot) / 1000) {
            healthy = true;
            boot::mark_healthy(redraws + os_frames);
            // The stacks after the first minute (#283): the least each task had left so far.
            stack::log_marks("stack|healthy");
        }
        // Updates (ADR 0015): a transfer the hub left, this image's proof (it may restart into
        // the slot before here), and the report the hub is owed, on the encrypted link to the
        // pinned hub only.
        let pinned = keys.pin.is_some();
        // Every byte is in and "Checking" had a round to be drawn: the check, then `done` (or
        // why not). A round, not a frame: while a moment still moves (the progress card's
        // fade into "Checking"), the check's second or two of flash reads may come before
        // "Checking" is on the glass, and the card shows a moment late. Harmless (the progress
        // card at 100 % stays meanwhile); waiting for the drawn frame would need the moment's
        // own clock here.
        for m in ota.verify(keys.pin.as_ref()) {
            if let Some(n) = net.as_mut() {
                if may_send(link, on_lifeline, n, pinned, Outgoing::UpdateState) {
                    n.send(&m);
                }
            }
            dirty = true;
        }
        // The question "Update?" (round 10): the power, its check ending, and an Update given
        // starting once the power rule holds and the shrimp is idle (every check again,
        // `origin` `approved`: the owner's Yes on the panel).
        {
            let ms = now_us() / 1000;
            if ota.active() && ms - t_update_power >= 1000 {
                t_update_power = ms;
                let b = pmic.battery().ok();
                // A gauge that does not read counts as USB (as for an offer).
                update_power = (b.as_ref().is_none_or(|b| b.usb), b.and_then(|b| b.percent));
            }
            ota.question_tick(ms);
            // The strip after an update goes after its 6 s; a card waiting out a retry opens.
            if ota.after_tick(ms) {
                dirty = true;
            }
            let (usb, pct) = update_power;
            if ota.question_due() {
                // `update::ask::Moment`: the power rule first ("Plug me in"), then idle, the
                // link, and no screen the person has open (the tiles, a preview, the power-off):
                // the update's own screen never takes the place of one under the hand.
                let moment = update_ask::Moment {
                    power: shrimp_core::update::power_holds(usb, pct),
                    live: link == Link::Live,
                    idle: !talk.open() && capture.sink().is_none(),
                    open: cc.open || preview.is_some() || power_at.is_some() || off_until.is_some(),
                };
                match moment.start() {
                    update_ask::Start::Power => {
                        // The hub hears the Yes waits for the cable: once it went out (a send
                        // the link does not allow now goes at the next chance).
                        if let Some(m) = ota.question_waits_for_power(ms) {
                            if let Some(n) = net.as_mut() {
                                if may_send(link, on_lifeline, n, pinned, Outgoing::UpdateState)
                                    && n.send(&m)
                                {
                                    ota.question_power_told();
                                }
                            }
                        }
                    }
                    update_ask::Start::Now => {
                        if let Some(n) = net.as_mut() {
                            if may_send(link, on_lifeline, n, pinned, Outgoing::UpdateState) {
                                let room = || room_for_update(&mut capture);
                                for m in ota.question_start(keys.pin.as_ref(), usb, pct, true, room)
                                {
                                    n.send(&m);
                                }
                                dirty = true;
                            }
                        }
                    }
                    update_ask::Start::Later => {}
                }
            }
            // An update under way keeps the screen on, dimmed at most.
            idle.stay_on(ota.updating());
        }
        for m in ota.tick(redraws + os_frames, safe_card.is_some(), keys.pin.as_ref()) {
            if let Some(n) = net.as_mut() {
                if may_send(link, on_lifeline, n, pinned, Outgoing::UpdateState) {
                    n.send(&m);
                }
            }
        }
        if let Some(n) = net.as_mut() {
            let report = may_send(link, on_lifeline, n, pinned, Outgoing::UpdateReport);
            if let Some(r) = ota.report_due(report) {
                if n.send(&r) {
                    ota.reported(keys.pin.as_ref());
                }
            }
            // The trust question's answers, for the pinned hub only: welcomed, or on the
            // lifeline (where they bring the hub's own firmware into its list).
            if may_send(link, on_lifeline, n, pinned, Outgoing::TrustAnswer) {
                for r in trust.take_replies() {
                    n.send(&r.to_json());
                }
            }
        }
        // Sleep until something is due: a frame of a move, the next tick, a reconnect, …
        let mut wake = now + 1_000_000;
        if let Some(m) = &moving {
            wake = wake.min(m.next_at());
        } else {
            if let Some(t) = tick_at.filter(|_| panel_awake && preview.is_none() && !os_shown) {
                wake = wake.min(t);
            }
            if let Some(t) = dots_at.filter(|_| panel_awake && preview.is_none() && !os_shown) {
                wake = wake.min(t * 1000);
            }
        }
        if let Some(t) = idle.next_at(now / 1000, FADE_STEP_MS) {
            wake = wake.min(t * 1000);
        }
        // The overlay's next picture or timer, and the end of the double press's window.
        for t in [talk_at, double.next_at(), rows.next_at()]
            .into_iter()
            .flatten()
        {
            wake = wake.min(t * 1000);
        }
        // A scene change under the overlay is cut in once the coalescing window has passed.
        if let Some(t) = cut_at {
            wake = wake.min(t * 1000);
        }
        // The press clock's next step or frame, the OS's "Off", the tiles closing by themselves.
        // An option filling (a full row of the ask redrawn, 30 to 50 ms) runs at 20 fps, the
        // mark and the bar of "Keep holding" at 30.
        let hold_frame = if presses.view(now / 1000).is_some_and(|v| v.fill.is_some()) {
            50
        } else {
            33
        };
        if let Some(t) = presses.next_at(now / 1000, hold_frame) {
            wake = wake.min(t * 1000);
        }
        for t in [power_at, off_until].into_iter().flatten() {
            wake = wake.min(t * 1000);
        }
        if cc.open {
            wake = wake.min((cc.since + control::CLOSE_AFTER_MS) * 1000);
            // The tiles' clock turns to the next minute.
            if let Some(t) = utc_offset
                .and(clock.now())
                .and_then(|t| clock.local_us(shrimp_core::time::next_minute(t)))
            {
                wake = wake.min(t);
            }
        }
        // The splash's timers (#147): the hand-over's steps and frames, the empty state's step,
        // "Connected" held until `MIN_MS`, the strip after the grace, the sleeping card.
        // Only what can be drawn: a dark panel, a preview or the tiles draw nothing, and a past
        // due time would spin the loop (the next draw sets them again).
        if panel_awake && preview.is_none() && !os_shown {
            for t in [hello_at, empty_at].into_iter().flatten() {
                wake = wake.min(t * 1000);
            }
        }
        if let Some(h) = handover {
            if let Some(t) = h.next_at(now / 1000) {
                wake = wake.min(t * 1000);
            }
        }
        if showing == Showing::Connected {
            wake = wake.min(splash_since + splash::MIN_MS * 1000);
        }
        if let (Some(d), true) = (t_down, link != Link::Live) {
            for after in [GRACE_US, splash::ASLEEP_MS * 1000] {
                if now < d + after {
                    wake = wake.min(d + after);
                    break;
                }
            }
        }
        if let Some(t) = net.as_mut().and_then(|n| n.poll()) {
            wake = wake.min(t);
        }
        // A setup trial gives up at its deadline, a saved network's turn ends at its own.
        if let Some(d) = set_up.deadline() {
            wake = wake.min(d * 1000);
        }
        for (_, _, t) in &sim_up {
            wake = wake.min(*t);
        }
        let wait = (wake - now).clamp(0, 1_000_000) as u64;
        let mut events = Vec::new();
        if let Ok(e) = rx.recv_timeout(Duration::from_micros(wait)) {
            events.push(e);
            while let Ok(e) = rx.try_recv() {
                events.push(e);
            }
        }

        // Simulated releases that are due: the same up edge a button sends.
        let due = now_us();
        sim_up.retain(|&(b, down, t)| {
            if t <= due {
                events.push(Event::Edge(b, down, t));
                false
            } else {
                true
            }
        });
        // What is on the panel now decides whether this round's input may reach the overlay.
        cover!(now_us() / 1000);
        let mut touches = Vec::new();
        // When the last finger left the glass in this round, if it did.
        let mut lifted: Option<i64> = None;
        // The audio task's readings (10 a second while capturing) are not news: they must not
        // clear the layouts a move's frames reuse, nor count as a change of the scene.
        events.retain(|e| match e {
            Event::Level(rms, _peak) => {
                if talk.talk().state == TalkState::Listening {
                    let ms = now_us() / 1000;
                    // The first speech turns the microphone into the waves; speech holds the
                    // 8 s silence close, which runs from the last reading that counted. The gate
                    // measures the room (playtest 1: a fixed −52 dBFS took the desk's −50 for
                    // speech at 515 ms, and the listen never closed by itself); the codec's
                    // first 500 ms never count.
                    let g = gate.get_or_insert_with(|| Box::new(shrimp_core::audio::SpeechGate::new(ms)));
                    let was = g.speaking();
                    let speech = g.reading(*rms, ms);
                    let at = if speech { ms } else { g.last_speech().unwrap_or(ms) };
                    if talk.hear(speech, at) {
                        level_due = true;
                        log::info!(
                            "NUM|talk|first_speech|rms_dbfs={rms:.0}|floor_dbfs={:.0}|since_listen_start_ms={}",
                            g.floor(ms).unwrap_or(f32::NAN),
                            t_listen.map_or(-1, |l| (now_us() - l) / 1000)
                        );
                    } else if was && !speech {
                        log::info!(
                            "NUM|talk|speech_ends|rms_dbfs={rms:.0}|floor_dbfs={:.0}|since_listen_start_ms={}",
                            g.floor(ms).unwrap_or(f32::NAN),
                            t_listen.map_or(-1, |l| (now_us() - l) / 1000)
                        );
                    }
                    if talk.level(shrimp_core::audio::level(*rms)) {
                        level_due = true;
                    }
                }
                false
            }
            Event::CaptureEnded(id) => {
                capture.ended(*id);
                // What this listen read (1 dB bins) and the room it measured: the numbers the
                // speech gate's constants are set from (firmware.md, "Speech: what a board run
                // should measure").
                if let Some(g) = gate.take() {
                    let ms = now_us() / 1000;
                    let bins: Vec<String> =
                        g.levels().map(|(db, n)| format!("{db}:{n}")).collect();
                    log::info!(
                        "NUM|talk|levels|floor_dbfs={:.0}|speech_heard={}|hist={}",
                        g.floor(ms).unwrap_or(f32::NAN),
                        g.last_speech().is_some(),
                        bins.join(",")
                    );
                }
                false
            }
            // Safe mode: touch does nothing (#105).
            Event::TouchSim(_) | Event::TouchLift(_) if leave.is_some() => false,
            // Touch is handled below, after the hub's messages; it is not news for the layouts.
            Event::Touch(input) => {
                if input.touch.is_none() {
                    touch::took_move();
                }
                if leave.is_none() {
                    touches.push(*input);
                }
                false
            }
            Event::TouchLift(at) => {
                lifted = Some(*at);
                false
            }
            Event::TouchSim(g) => {
                let (x, y) = g.at();
                let at = now_us();
                touches.push(checklist::Input::simulated(Touch::Down { x, y }, at));
                touches.push(checklist::Input::simulated(Touch::Gesture(*g), at));
                lifted = Some(at);
                false
            }
            _ => true,
        });
        // Neither is the hub's speech (50 frames a second), which its size gives away until it is
        // opened; anything else of that size counts once opened, below.
        let maybe_speech = |e: &Event| {
            cfg!(esp32s3) && matches!(e, Event::Binary(_, _, f) if f.len() == SPEECH_FRAME_BYTES)
        };
        let mut had_events = events.iter().any(|e| !maybe_speech(e));
        if had_events {
            layouts.clear();
        }
        handler! { for e in events {
            match e {
                Event::ForgetHub => {
                    // Back to version 2 (ADR 0010: forgetting is the way back from "Can't
                    // verify the hub"); a version 3 connection under way ends now.
                    forget_hub!("serial");
                    continue;
                }
                Event::PairCode => {
                    // Only while the pairing screen shows the code anyway (the owner at the
                    // cable; ADR 0010).
                    match &showing {
                        Showing::NoHub(Why::PairCode(code, _)) => log::info!(
                            "PAIR|code={}|type it on the hub (openshrimp device pair)",
                            core::str::from_utf8(&code.0).unwrap_or("?")
                        ),
                        _ => log::info!("PAIR|no code on screen"),
                    }
                    continue;
                }
                Event::PrintKey => {
                    log_key(&keys);
                    continue;
                }
                Event::Bench => {
                    screen.bench();
                    continue;
                }
                Event::PreviewBegin(_) => {
                    dirty |= rows.interrupt(&mut hub);
                    if let Some(m) = moving.take() {
                        m.log("interrupted");
                    }
                    // Dark or still waking: the panel comes on now, at full brightness.
                    let dark = !panel_awake;
                    if dark {
                        if let Err(e) = screen.wake() {
                            log::warn!("preview: panel wake failed: {e}");
                        }
                        panel_awake = true;
                    }
                    if dark || waking {
                        waking = false;
                        if let Err(e) = screen.display_on() {
                            log::warn!("preview: display on failed: {e}");
                        }
                    }
                    idle.keep_lit(true, ms_now());
                    screen.preview_begin();
                    log::info!(
                        "preview: {} image arrives over USB (any button ends it)",
                        if preview.is_some() { "another" } else { "an" }
                    );
                    preview = Some(Preview {
                        t0: now_us(),
                        receiving: true,
                    });
                    reply(Reply::Ready);
                    continue;
                }
                Event::PreviewChunk { seq, data, last } => {
                    let Some(p) = preview.as_mut().filter(|p| p.receiving) else {
                        continue; // in flight when the preview ended
                    };
                    if let Err(e) = screen.preview_write(&data) {
                        log::warn!("preview: panel write failed: {e}");
                    }
                    reply(Reply::Ack(seq));
                    if last {
                        p.receiving = false;
                        let ms = (now_us() - p.t0) / 1000;
                        log::info!(
                            "NUM|preview|shown|bytes={}|ms={ms}",
                            shrimp_core::preview::IMAGE_BYTES
                        );
                        reply(Reply::Done);
                    }
                    continue;
                }
                Event::PreviewFault(f) => {
                    if preview.as_ref().is_some_and(|p| p.receiving) {
                        log::warn!("preview: transfer failed ({})", f.name());
                        reply(Reply::Error(f.name().into()));
                        // The console drops the rest itself.
                        if let Some(p) = preview.as_mut() {
                            p.receiving = false;
                        }
                        if end_preview(f.name(), &mut preview, &mut screen, &mut idle, ms_now()) {
                            dirty = true;
                        }
                    }
                    continue;
                }
                Event::PreviewOff => {
                    if end_preview("off", &mut preview, &mut screen, &mut idle, ms_now()) {
                        dirty = true;
                    } else {
                        reply(Reply::End("none".into()));
                    }
                    continue;
                }
                Event::Tune(args) => {
                    // The touch panel's switches go to its task (not kept).
                    let mut rest = Vec::new();
                    for kv in args.split_whitespace() {
                        let cmd = match kv.split_once('=') {
                            Some(("touch_map", v)) => v.parse::<u8>().ok().map(|b| {
                                touch::Cmd::Map(shrimp_core::touch::cst92xx::Map::from_bits(b & 7))
                            }),
                            Some(("touch_ack", v)) => {
                                Some(touch::Cmd::Ack(matches!(v, "on" | "1")))
                            }
                            Some(("touch_log", v)) => {
                                Some(touch::Cmd::Log(matches!(v, "on" | "1")))
                            }
                            _ => {
                                rest.push(kv);
                                continue;
                            }
                        };
                        match (cmd, touch_cmd.as_ref()) {
                            (Some(c), Some(t)) => {
                                log::info!("tune: {kv} to the touch panel");
                                let _ = t.send(c);
                            }
                            _ => log::warn!("tune: {kv}: not understood or no touch panel"),
                        }
                    }
                    // Only touch switches: nothing for the rest (`tune` alone still logs).
                    if rest.is_empty() && !args.trim().is_empty() {
                        continue;
                    }
                    let args = rest.join(" ");
                    if tune.set(&mut screen, &mut settings, &args) {
                        idle.set(settings.idle, ms_now());
                        presses.set_tiles_ms(settings.hold_tiles);
                        // `dots=` shows at once.
                        dots_at = Some(ms_now());
                        let saved = if settings == Settings::default() {
                            store.reset()
                        } else {
                            store.save(&settings)
                        };
                        if let Err(e) = saved {
                            log::warn!("settings: not saved ({e})");
                        }
                    }
                    continue;
                }
                Event::Status => {
                    let (free, min) = heap();
                    let battery = pmic
                        .battery()
                        .map_or_else(|e| format!("battery=? ({e})"), |b| b.fields());
                    let t = ms_now();
                    log::info!(
                        "NUM|status|uptime_s={}|link={link:?}|attempt={:?}|encrypted={}|pinned={}|showing={showing:?}|clock={:?}|pending_events={}|answers={}|widgets={}|moving={}|ticks={ticks}|free={free}|min_free={min}|idle={:?}|quiet_s={}|bright={panel_level}|preview={}|budget={}|floor={}|{battery}",
                        (now_us() - t_boot) / 1_000_000,
                        net.as_ref().map(|n| n.asks),
                        net.as_ref().is_some_and(|n| n.encrypted()),
                        plan.pinned(),
                        clock.source,
                        outbox.pending().len(),
                        hub.answers.len(),
                        hub.widgets.len(),
                        moving.is_some(),
                        idle.power(),
                        idle.quiet(t) / 1000,
                        match &preview {
                            None => "off",
                            Some(p) if p.receiving => "receiving",
                            Some(_) => "shown",
                        },
                        settings.budget,
                        if tune.floor { "on" } else { "off" },
                    );
                    log::info!(
                        "NUM|status_touch|{}|asleep={touch_asleep}",
                        touch::counters()
                    );
                    log::info!("NUM|status_boot|{}|audio={audio_on}", boot::fields());
                    #[cfg(esp32s3)]
                    log_heap("status");
                    stack::log_marks("status_stack");
                    continue;
                }
                // Safe mode (#105): a press wakes the screen and does nothing else; left and
                // right held together 3 s, then let go, restart for one normal try.
                Event::Edge(b, down, t) if leave.is_some() => {
                    let ms = t / 1000;
                    if down && idle.press(ms) {
                        dirty = true;
                    }
                    if let Some(l) = leave.as_mut() {
                        log::info!(
                            "button: {} {} (safe mode)",
                            b.name(),
                            if down { "down" } else { "up" }
                        );
                        if l.edge(b, down, ms) {
                            boot::leave();
                        }
                    }
                    continue;
                }
                Event::Edge(b, down, t) => {
                    let ms = t / 1000;
                    if down {
                        dirty |= rows.interrupt(&mut hub);
                        presses_n += 1;
                        input_ms = ms;
                        // A preview shows: any button ends it, and does nothing else.
                        if end_preview("button", &mut preview, &mut screen, &mut idle, ms) {
                            log::info!("input: {} ends the preview (not sent)", b.name());
                            swallow = Some(b);
                            dirty = true;
                            continue;
                        }
                        // Dimmed or dark: the press wakes the screen; released early it does
                        // nothing else (the middle hold counts on).
                        let woke = idle.press(ms);
                        if woke {
                            log::info!(
                                "input: {} wakes the screen (a short press does nothing else)",
                                b.name()
                            );
                        }
                        // What a hold of this press answers: `side` and `side_at` take it only
                        // if the press is not ignored (`Control::button_down`), so a second
                        // button never moves the start of the hold under way.
                        let mut new_side = None;
                        // The second press of a double press opens the overlay, listening, as
                        // it goes down; the rest of this press does nothing.
                        if b == Button::Middle && !woke && audio_on && double.second(ms) {
                            // Covered (`Overlay::listen`): no listen behind another screen.
                            if let Some(e) = talk.listen(ms) {
                                log::info!(
                                    "NUM|talk|open|double_press|uptime_ms={}",
                                    ms - t_boot / 1000
                                );
                                log_heap("listen_start");
                                to_talk!(e, ms);
                                dirty = true;
                            } else {
                                log::info!("talk: no listen: the overlay is covered");
                            }
                            swallow = Some(b);
                            continue;
                        }
                        // While the overlay takes the input a hold on left or right answers
                        // nothing; the control centre over it (the trust question) takes its
                        // holds (`screen::takes`).
                        let to = shrimp_core::screen::takes(cc.open, talk.open());
                        if b != Button::Middle
                            && !woke
                            && power_at.is_none()
                            && to != shrimp_core::screen::Takes::Overlay
                        {
                            new_side = if !cc.open
                                && ota.question_shown()
                                && matches!(showing, Showing::Updating(_))
                            {
                                // "Update?": left holds Later, right Update (`Choice`).
                                b.option().map(|i| Side::Update(Choice::of_option(i as u8)))
                            } else if cc.open && cc.page == Page::Shrimp {
                                Some(Side::Shrimp)
                            } else if cc.open && cc.page == Page::Older {
                                // "Older hub" asks nothing: its pill is a press (right, on the
                                // release, opens "Downgrade to <version>?"); no hold answers.
                                None
                            } else if cc.open && cc.page.asks() {
                                let st = cc_status!();
                                let w = locals
                                    .question(&cc, st.hub.as_deref().unwrap_or("your hub"))
                                    .clone();
                                button_choice(
                                    &control::confirm_frame_of(&w),
                                    &|id| (id == w.id).then_some(&w),
                                    &|_| false,
                                    0,
                                    &FontMeasure,
                                )
                                .map(Side::Confirm)
                            } else if cc.open {
                                // The tiles and the pages that ask nothing: no hold answers.
                                None
                            } else if matches!(showing, Showing::Hub(_)) {
                                let hub_now = clock.now().unwrap_or(0);
                                let choice = hub.frame.as_ref().and_then(|f| {
                                    button_choice(
                                        f,
                                        &|id| hub.widget(id),
                                        &|id| hub.answers.contains_key(id),
                                        hub_now,
                                        &FontMeasure,
                                    )
                                });
                                match choice {
                                    Some(c) => Some(Side::Ask(c)),
                                    // Holds see the widgets as sent; a grid with an item
                                    // opened here puts nothing away (#222, #244).
                                    None if b == Button::Top => {
                                        hub.frame.as_ref().and_then(looked_at).and_then(|id| {
                                            let how = hub.put_away(id)?;
                                            Some(Side::PutAway(id.to_string(), how))
                                        })
                                    }
                                    None => None,
                                }
                            } else {
                                None
                            };
                        }
                        // An answer acts while held (its guard); putting away on the release, and
                        // the ladder's second step opens the shelf at 1.6 s where something is
                        // on it (#252); nothing looked at (an even split, the empty screen): the
                        // shelf at 0.8 s.
                        let on_hub = b == Button::Top
                            && !woke
                            && !cc.open
                            && matches!(showing, Showing::Hub(_))
                            && to != shrimp_core::screen::Takes::Overlay;
                        let hold = match &new_side {
                            Some(Side::PutAway(_, how)) => {
                                hub.frame.as_ref().map_or(Hold::Release, |f| {
                                    shelf::left_hold(f, Some(*how), hub.shelf)
                                })
                            }
                            Some(_) => Hold::Now,
                            None if on_hub => hub
                                .frame
                                .as_ref()
                                .map_or(Hold::No, |f| shelf::left_hold(f, None, hub.shelf)),
                            None => Hold::No,
                        };
                        // While an update runs no hold acts: no mark, no ladder, no shelf; the
                        // release says "Buttons pause for now" (`update::ask::left_hold`).
                        let hold = update_ask::left_hold(!cc.open && ota.updating(), hold);
                        if cc.button_down(&mut presses, b, ms, hold, woke) {
                            side = new_side;
                            side_at = ms;
                            hold_in_tiles = cc.open;
                            log::info!(
                                "input: {} down{}",
                                b.name(),
                                match &side {
                                    Some(Side::Ask(c)) => format!(" (a hold answers {})", c.widget),
                                    Some(Side::PutAway(w, how)) => format!(
                                        " (a hold says {} on {w}, on the release)",
                                        how.word()
                                    ),
                                    Some(Side::Confirm(_)) =>
                                        " (a hold answers the confirm)".into(),
                                    Some(Side::Shrimp) => " (a hold answers This shrimp)".into(),
                                    Some(Side::Update(c)) =>
                                        format!(" (a hold answers {} on Update?)", c.name()),
                                    None if hold == Hold::Shelf =>
                                        " (a hold opens the shelf)".into(),
                                    None => String::new(),
                                }
                            );
                        } else if cc.guarded() {
                            // On the trust question a second button ends the hold under way
                            // with no answer (`Control::button_down`).
                            log::info!(
                                "input: {} ignored (another button is down); the hold under way answers nothing",
                                b.name()
                            );
                            dirty = true;
                        } else {
                            log::info!("input: {} ignored (another button is down)", b.name());
                        }
                    } else {
                        // Let go: the quiet minute of "Update?" counts from here (a hold of
                        // left towards the shelf lasts 1.6 s).
                        input_ms = ms;
                        if swallow == Some(b) {
                            swallow = None;
                            continue;
                        }
                        if let Some(a) = presses.up(b, ms) {
                            acts.push(a);
                        }
                        dirty = true;
                    }
                    continue;
                }
                Event::Press(b, hold) => {
                    sim_up.push((b, false, now_us() + hold as i64 * 1000));
                    continue;
                }
                Event::Double(b) => {
                    // The console sent the first down edge: up at 60 ms, down again at 150 ms
                    // (90 ms after the release, inside `overlay::DOUBLE_MS`), up at 210 ms.
                    let t = now_us();
                    sim_up.push((b, false, t + 60_000));
                    sim_up.push((b, true, t + 150_000));
                    sim_up.push((b, false, t + 210_000));
                    continue;
                }
                Event::Scene(name) => {
                    match bench::scene(&name) {
                        Some(msgs) => {
                            log::info!("bench: scene {name}");
                            for m in msgs {
                                let _ = tx_local.send(Event::Local(m));
                            }
                        }
                        None => log::warn!("bench: scene focus-a|focus-b|peek|split|defs"),
                    }
                    continue;
                }
                Event::Mic(Some((secs, sink))) => {
                    log::info!("bench: capture into {} for {secs} s", sink.name());
                    capture.start(sink, Some(secs));
                    continue;
                }
                Event::Mic(None) => {
                    capture.stop("serial");
                    continue;
                }
                // Taken out above.
                Event::Level(..) | Event::CaptureEnded(_) => continue,
                Event::WifiDrop(s) => {
                    match net.as_mut() {
                        Some(n) if n.configured() => n.drop_wifi(s),
                        _ => log::info!("wifi: not configured; nothing to drop"),
                    }
                    continue;
                }
                // Setup over USB: the line is never logged (it may carry the password).
                Event::Setup(Err(e)) => {
                    log::info!("NUM|setup|refused|{}", e.code());
                    println!("{}", shrimp_core::setup::reply(&["error", e.code()]));
                    continue;
                }
                Event::Setup(Ok(cmd)) => {
                    log::info!("NUM|setup|command|{cmd:?}");
                    setup_acts.extend(set_up.command(cmd, now_us() / 1000));
                    continue;
                }
                Event::Tailnet(command) => {
                    login_away = None;
                    tailnet_restart |= setup::tailnet(
                        command,
                        ota.updating() || ota.restart_due() || tailnet_restart,
                        keys.pin.is_some(),
                        net.as_mut(),
                    );
                    continue;
                }
                Event::WifiReason(code) => {
                    setup_acts.extend(set_up.disconnected(code));
                    continue;
                }
                Event::ScanDone => {
                    if std::mem::take(&mut scan_wanted) {
                        let seen = net.as_mut().map(|n| n.scanned()).unwrap_or_default();
                        for s in &seen {
                            println!("{}", shrimp_core::setup::ap_line(&s.ssid, s.rssi, s.open));
                        }
                        println!(
                            "{}",
                            shrimp_core::setup::reply(&[
                                "scan",
                                "done",
                                &format!("n={}", seen.len())
                            ])
                        );
                        log::info!("NUM|setup|scan|networks={}", seen.len());
                    }
                    continue;
                }
                _ => {}
            }
            let Some(n) = net.as_mut() else { break };
            // A message made on the board passes as one from the current connection.
            let e = match e {
                Event::Local(text) => Event::Text(LOCAL, now_us(), text),
                // A text frame on `?v=3` is never obeyed (no fallback to clear text). Before
                // `NK` it is a hub from before version 3 (its `challenge`); after it (the device
                // review) a frame the link did not seal: the hub sends only sealed binary frames
                // there, so it is someone else's, and the link closes. The frames the link
                // opened become text below, after this check.
                Event::Text(g, t, _) if g != LOCAL && n.current(g) && n.asks != Attempt::Plain => {
                    if n.encrypted() {
                        log::warn!("hub: clear text on the encrypted link; closing it");
                        n.abandon(now_us(), "clear-text-on-encrypted-link");
                        link_ended!(n, t, Ending::Lost);
                    } else {
                        log::warn!("hub: clear text on a version 3 link: the hub is too old");
                        n.abandon(now_us(), "clear-text-on-v3");
                        link_ended!(n, t, Ending::TooOld);
                    }
                    continue;
                }
                // Version 3 (#132): a frame of the established link is opened here (into the
                // frame's own buffer) and handled as the text message it carries; a handshake
                // or pairing frame goes to the link thread.
                Event::Binary(g, t, mut frame) => {
                    if !n.current(g) {
                        continue;
                    }
                    if n.encrypted() {
                        let opened = n.open_frame(&mut frame);
                        #[cfg(esp32s3)]
                        if opened == Some(Kind::Binary)
                            && audio::speaker::frame(&mut frame, link == Link::Live)
                        {
                            continue;
                        }
                        if !had_events {
                            had_events = true;
                            layouts.clear();
                        }
                        match opened {
                            Some(Kind::Text) => match String::from_utf8(frame) {
                                Ok(text) => Event::Text(g, t, text),
                                Err(_) => {
                                    n.abandon(now_us(), "invalid-text");
                                    link_ended!(n, t, Ending::Lost);
                                    continue;
                                }
                            },
                            // The binary kind: an image chunk (ADR 0015); another is ignored.
                            Some(Kind::Binary) => {
                                let out = may_send(
                                    link,
                                    on_lifeline,
                                    n,
                                    keys.pin.is_some(),
                                    Outgoing::UpdateState,
                                );
                                for m in ota.chunk(&frame, keys.pin.as_ref()) {
                                    if out {
                                        n.send(&m);
                                    }
                                }
                                // The buffer goes back to the update's pool (`net::frames`).
                                net::frames::give_back(frame);
                                if ota.take_started() {
                                    idle.news(News::Attention, now_us() / 1000);
                                }
                                continue;
                            }
                            // A newer kind is ignored.
                            Some(_) => continue,
                            None => {
                                // A frame that does not verify closes the link for good.
                                n.abandon(now_us(), "open-failed");
                                link_ended!(n, t, Ending::Lost);
                                continue;
                            }
                        }
                    } else {
                        match &handshake {
                            Some(th) => {
                                th.frame(frame);
                            }
                            None => log::warn!("ws: a binary frame on a version 2 link; ignored"),
                        }
                        continue;
                    }
                }
                Event::TooLarge(g, t) => {
                    if n.current(g) {
                        n.abandon(now_us(), "frame-too-large");
                        link_ended!(n, t, Ending::Lost);
                    }
                    continue;
                }
                // A frame was lost for want of memory: an update under way ends `memory` (the
                // hub offers again), and the link closes (the lost frame broke its nonces).
                Event::NoMemory(g, t) => {
                    if n.current(g) {
                        let out = may_send(
                            link,
                            on_lifeline,
                            n,
                            keys.pin.is_some(),
                            Outgoing::UpdateState,
                        );
                        for m in ota.out_of_memory(keys.pin.as_ref()) {
                            if out {
                                n.send(&m);
                            }
                        }
                        log_heap("no_memory");
                        n.abandon(now_us(), "no-memory");
                        link_ended!(n, t, Ending::Lost);
                    }
                    continue;
                }
                Event::LinkUp(g, done, receipt) => {
                    if !n.current(g) || link != Link::Handshake {
                        continue;
                    }
                    // The `hello` first (sealed with the link's first nonce), then the link is
                    // the socket's: everything after it is sealed and opened by the main loop.
                    let done = *done;
                    spoken = hello_version(done.hub_v);
                    // A new link: what the last one said about versions no longer holds.
                    *olders = lifeline::OlderState::default();
                    older_told = false;
                    on_lifeline = false;
                    if cc.older_open() {
                        cc.close();
                    }
                    let sent = net::send_raw(g, &done.hello, 1000);
                    if !sent {
                        n.abandon(now_us(), "hello-failed");
                        link_ended!(n, now_us(), Ending::Lost);
                        continue;
                    }
                    n.install(done.link);
                    if let Some(receipt) = receipt {
                        rows.begin(&mut hub, g, receipt);
                    }
                    handshake = None;
                    link = Link::Hello;
                    log::info!(
                        "NUM|link|nk_up|hub={:?}|hello_sent={sent}|since_open_ms={}",
                        done.hub_name,
                        t_open.map_or(-1, |o| (now_us() - o) / 1000)
                    );
                    log_heap("link_up");
                    continue;
                }
                Event::PairShow(g, show) => {
                    if !n.current(g) {
                        continue;
                    }
                    why = match show {
                        PairShow::Code { code, hub, secret } => {
                            pair_shown = true;
                            // The QR code of the pairing address (ADR 0010, #147): the device's
                            // key and this session's secret, for the phone app's flow.
                            let t0 = now_us();
                            let address = shrimp_core::link::shrimp_link::address::address(
                                &keys.identity.public(),
                                &secret,
                            );
                            pair_qr = Qr::encode(&address);
                            qr_large = false;
                            log::info!(
                                "NUM|pair|qr_us={}|modules={}",
                                now_us() - t0,
                                pair_qr.as_ref().map_or(0, |q| q.n)
                            );
                            log::info!("pair: the code is on screen (hub {hub:?}); `pair-code` prints it at the cable");
                            // The person has to read it: a dimmed or dark screen wakes.
                            idle.news(News::Attention, now_us() / 1000);
                            Why::PairCode(screens::Code(code), hub)
                        }
                        PairShow::Checking { hub } => Why::Checking(hub),
                    };
                    dirty = true;
                    continue;
                }
                Event::LinkEnd(g, e, paired) => {
                    if !n.current(g) {
                        continue;
                    }
                    let mut e = e;
                    if let Some((pin, fw_key)) = paired {
                        let name = pin.name.clone();
                        match keys.pin(pin) {
                            Ok(()) => {
                                log::info!(
                                    "keys: paired; hub {name:?} pinned (version 3 from now on)"
                                );
                                // The hub's firmware key, inside the pairing channel: asked on
                                // the panel; the answer goes to the hub once the link is up.
                                if let Some(k) = fw_key {
                                    if with_bound!(b => trust.offer(Via::Pairing, b, k)) {
                                        log::info!(
                                            "trust: the hub offers its firmware key at pairing"
                                        );
                                    }
                                }
                            }
                            Err(err) => {
                                log::warn!(
                                    "keys: storing the pinned hub failed ({err}); not paired"
                                );
                                e = Ending::Dropped;
                            }
                        }
                    }
                    n.abandon(now_us(), &format!("link-thread-ended-{e:?}"));
                    link_ended!(n, now_us(), e);
                    continue;
                }
                e => e,
            };
            match e {
                Event::Wifi(up, t) => {
                    if up {
                        let since_boot = (t - t_boot) / 1000;
                        match t_wifi_up {
                            None => log::info!("NUM|wifi_up_ms|since_boot={since_boot}"),
                            Some(_) => log::info!("NUM|wifi_up_again|since_boot={since_boot}"),
                        }
                        t_wifi_up = Some(t);
                        log_heap("wifi_up");
                        why = Why::Hub;
                        // New values being tried have joined: they are kept now. Another saved
                        // network than last time: the next boot starts with it.
                        setup_acts.extend(set_up.wifi_up(n.ssid().as_deref()));
                        clock.start_sntp();
                    } else {
                        log::warn!("wifi: link down");
                        set_up.wifi_down();
                        if link != Link::Down || handshake.is_some() {
                            // Wi-Fi is down already: the screen says so (or the plan's own).
                            link_ended!(n, t, Ending::Lost);
                        } else if set_up.not_set_up() {
                            why = Why::NotSetUp;
                        } else {
                            why = Why::Wifi;
                        }
                        t_down.get_or_insert(t);
                    }
                }
                Event::Open(g, t) => {
                    if !n.opened(g) {
                        continue;
                    }
                    t_open = Some(t);
                    if std::mem::take(&mut watch_hub) {
                        // The device reached the hub with the values just set (a socket open:
                        // the hub answered, paired or not).
                        println!("{}", shrimp_core::setup::reply(&["hub", "reached"]));
                    }
                    log::info!(
                        "NUM|ws_open|since_wifi_up_ms={}|down_ms={}",
                        t_wifi_up.map_or(-1, |u| (t - u) / 1000),
                        t_down.map_or(-1, |d| (t - d) / 1000)
                    );
                    log_heap("ws_open");
                    rows.disconnect(&mut hub, ms_now());
                    challenge_warned = false;
                    signed_for = None;
                    // Frees the challenge if it came with the upgrade answer (see `Net::ping`);
                    // on version 3 the device speaks first, and the pong is harmless.
                    n.ping();
                    let job = match n.asks {
                        Attempt::Plain => {
                            link = Link::Challenge(t);
                            continue;
                        }
                        Attempt::Connect => keys.pin.clone().map(link::Job::Connect),
                        Attempt::Pair => Some(link::Job::Pair),
                    };
                    let setup = link::Setup {
                        seed: *keys.identity.seed(),
                        device: DEVICE,
                        firmware: firmware(),
                        grid_patches: hub.grid_patches(),
                        touch: leave.is_none() && touch_cmd.is_some(),
                    };
                    link = Link::Handshake;
                    handshake = job.and_then(|j| handshakes.as_mut()?.open(g, j, setup));
                    if handshake.is_none() {
                        n.abandon(now_us(), "no-link-thread");
                        link_ended!(n, t, Ending::Lost);
                    }
                }
                Event::Closed(g, t) => {
                    if !n.closed(g, t) {
                        continue;
                    }
                    // Not the board's own close (those say `by=board`): the hub closed it, or
                    // the WebSocket client gave up on the socket (its `websocket_client` /
                    // `transport_base` error line just before says which: a write that timed
                    // out, a read that failed).
                    log::info!(
                        "NUM|link|close|by=socket|g={g}|link={link:?}|talk={}|capture={}|since_listen_start_ms={}",
                        talk.talk().state.name(),
                        capture.sink().map_or("off", |k| k.name()),
                        t_listen.map_or(-1, |l| (t - l) / 1000)
                    );
                    if link == Link::Live {
                        log::info!("ws: closed, reconnecting");
                    }
                    // What the close means, when nothing said so before it (ADR 0010): a
                    // pinned hub that closes before its frame 2 could not prove its key; a pair
                    // request without frame 2 found no window; after the code, the attempt
                    // ended without an outcome.
                    let e = ending.take().unwrap_or(match (n.asks, link) {
                        (Attempt::Connect, Link::Handshake) => Ending::CantVerify,
                        (Attempt::Pair, Link::Handshake) if pair_shown => Ending::Dropped,
                        (Attempt::Pair, Link::Handshake) => Ending::NoWindow,
                        _ => Ending::Lost,
                    });
                    link_ended!(n, t, e);
                }
                Event::Text(g, t, text) => {
                    if g != LOCAL && !n.current(g) {
                        continue;
                    }
                    // A late ack cannot win merely because the loop slept
                    // through its deadline. Use the frame's arrival time.
                    if rows.timeout(&mut hub, t / 1000) {
                        n.abandon(now_us(), "row-timeout");
                        link_ended!(n, t, Ending::Lost);
                        continue;
                    }
                    // (Clear text on `?v=3` never gets here: see above.)
                    msgs += 1;
                    let still = moving.is_none().then_some(&on_screen);
                    // Bench commands have no authority to supply row metadata.
                    let received = if g == LOCAL {
                        HubMessage::parse(&text).map(|m| hub.apply_on(m, still))
                    } else {
                        hub.receive(&text, still)
                    };
                    let effect = match received {
                        Ok(m) => m,
                        Err(e) => {
                            log::warn!("hub: message not understood ({} bytes): {e}", text.len());
                            continue;
                        }
                    };
                    dirty |= rows.drain(&mut hub, ms_now());
                    match effect {
                        Effect::None => {}
                        Effect::Resync => {
                            n.abandon(now_us(), "display-resync");
                            link_ended!(n, t, Ending::Lost);
                        }
                        Effect::Redraw => {
                            dirty = true;
                            pending_rx.get_or_insert(t);
                        }
                        Effect::Ack(k) => {
                            if outbox.ack(k).is_some() {
                                acks += 1;
                            }
                            // The hub took the listen: the audio goes out.
                            if listen_n == Some(k) {
                                listen_n = None;
                                log::info!("NUM|talk|listen_taken|n={k}");
                                capture.go();
                            }
                        }
                        Effect::Update(offer) => {
                            // The Yes to going back was heard: the offer is the answer.
                            olders.offered();
                            // Only from the pinned hub over the encrypted link (`NK`): the
                            // device's own hub. The hub never offers on version 2.
                            if g != LOCAL
                                && n.encrypted()
                                && n.asks == Attempt::Connect
                                && keys.pin.is_some()
                            {
                                let b = pmic.battery().ok();
                                // A gauge that does not read counts as USB (the power rule is
                                // not to lock an update out on a reading error).
                                let usb = b.as_ref().is_none_or(|b| b.usb);
                                let pct = b.and_then(|b| b.percent);
                                // An update waits for idle (ADR 0015): not mid-listen or
                                // mid-talk (a new offer is refused `busy`).
                                let idle = !talk.open() && capture.sink().is_none();
                                let out = may_send(
                                    link,
                                    on_lifeline,
                                    n,
                                    keys.pin.is_some(),
                                    Outgoing::UpdateState,
                                );
                                // The transfer's buffers, reserved before it is accepted (or
                                // already, for the same offer again after a dropped link); only
                                // for an offer that goes to a transfer now (`Ota::offer`).
                                let room = || room_for_update(&mut capture);
                                // "Later" holds until the next local day when the device knows
                                // its clock and zone (`update::ask::local_day`).
                                let day = utc_offset
                                    .and_then(|z| clock.now().map(|t| update_ask::local_day(t, z)));
                                for m in ota.offer(
                                    offer,
                                    keys.pin.as_ref(),
                                    usb,
                                    pct,
                                    idle,
                                    room,
                                    now_us() / 1000,
                                    day,
                                ) {
                                    if out {
                                        n.send(&m);
                                    }
                                }
                            } else {
                                log::warn!("hub: an update offer outside the encrypted link to the pinned hub; ignored");
                            }
                        }
                        Effect::Lifeline(l) => {
                            // The pinned hub does not serve this shrimp's version fully (ADR
                            // 0015, section 5): it said why in a `version` error; only updates
                            // travel now. From the pinned hub over the encrypted link only.
                            if g != LOCAL
                                && n.encrypted()
                                && n.asks == Attempt::Connect
                                && keys.pin.is_some()
                            {
                                let o = lifeline::older(
                                    &l,
                                    spoken,
                                    board::BOARD,
                                    &ota.running(),
                                    ota.release(),
                                    ota.floor(),
                                );
                                log::info!(
                                    "lifeline: hub v={} oldest={} (said v={spoken}): {:?} behind; way back: {}",
                                    l.v,
                                    l.oldest,
                                    o.behind,
                                    o.back.as_ref().map_or("none".into(), |b| format!(
                                        "{} order {}",
                                        lifeline::plain_version(&b.version),
                                        b.order
                                    ))
                                );
                                why = Why::Refused("version".into());
                                on_lifeline = true;
                                // A different screen: one on display closes unanswered and shows
                                // again from its statement (its guard starts again).
                                if olders.heard(o) && cc.older_open() {
                                    log::info!("lifeline: a new lifeline replaces the screen");
                                    cc.close();
                                }
                                dirty = true;
                            } else {
                                log::warn!("lifeline: outside the encrypted link to the pinned hub; ignored");
                            }
                        }
                        Effect::Networks(request) => {
                            // The owner's phone (ADR 0019): only through the pinned hub over the
                            // encrypted link, and answered on that link.
                            if g != LOCAL
                                && link == Link::Live
                                && n.encrypted()
                                && n.asks == Attempt::Connect
                                && keys.pin.is_some()
                            {
                                use shrimp_core::setup::NetworkAction;
                                if matches!(request.action, Ok(NetworkAction::Enable { .. })) {
                                    login_away = None;
                                }
                                tailnet_restart |= setup::answer(
                                    request,
                                    ota.updating() || ota.restart_due() || tailnet_restart,
                                    &mut set_up,
                                    record.as_mut(),
                                    n,
                                );
                            } else {
                                log::warn!("hub: a networks request outside the encrypted link to the pinned hub; ignored");
                            }
                        }
                        Effect::FirmwareKey(k) => {
                            // Heard from the pinned hub over the encrypted link (`NK`) only; the
                            // rest is `Via::Other`, which the trust question never hears.
                            let via = fw_trust::via(fw_trust::Link {
                                local: g == LOCAL,
                                encrypted: n.encrypted(),
                                to_pin: n.asks == Attempt::Connect,
                                pinned: keys.pin.is_some(),
                            });
                            if via == Via::Other {
                                log::warn!("trust: a firmware key outside the encrypted link to the pinned hub; ignored");
                            } else if !with_bound!(b => trust.offer(via, b, k)) {
                                if trust.question().is_some_and(|q| q.key == k) {
                                    log::info!("trust: the hub's firmware key: its question is open still (it shows on a lit screen); said asking");
                                } else {
                                    log::info!("trust: the hub's firmware key: answered without a question (kept, busy, or a No this boot)");
                                }
                            }
                            dirty = true;
                        }
                        Effect::UpdateCancel(id) => {
                            let out = may_send(
                                link,
                                on_lifeline,
                                n,
                                keys.pin.is_some(),
                                Outgoing::UpdateState,
                            );
                            for m in ota.cancel(id, keys.pin.as_ref()) {
                                if out {
                                    n.send(&m);
                                }
                            }
                            dirty = true;
                        }
                        Effect::Pairing(open) => {
                            log::info!(
                                "hub: a pairing window is {}",
                                if open { "open" } else { "closed" }
                            );
                            // A board paired the old way (no pin, version 2) asks to pair now.
                            if g != LOCAL && n.asks == Attempt::Plain && plan.notice(open, t / 1000)
                            {
                                log::info!("link: leaving version 2 to ask the hub to pair");
                                n.abandon(now_us(), "leave-v2-to-pair");
                                link_ended!(n, t, Ending::Lost);
                            }
                        }
                        Effect::UpdateRefused(words) => {
                            // The hub turned the Yes to going back down: the screen says why.
                            if olders.refused(&words) {
                                log::info!(
                                    "lifeline: the hub turned the Yes down: {}",
                                    olders.newest.as_ref().map_or(String::new(), |o| o.detail())
                                );
                                if cc.older_open() {
                                    cc.close();
                                }
                                older_shown = false;
                                older_told = false;
                                dirty = true;
                            }
                        }
                        Effect::Error(code) => {
                            // A listen the hub has not taken ends on an error: a hub that does
                            // not know voice answers `listen-start` so. On version 2 nothing was
                            // sent; on the encrypted link the gate closes on it.
                            if let Some(k) = listen_n.take() {
                                outbox.ack(k);
                                capture_held = true;
                                net::audio_gate(false);
                                log::info!("NUM|talk|listen_refused|error={code}");
                                talk.stop(StopReason::Refused, t / 1000, &FontMeasure);
                                dirty = true;
                                pending_rx.get_or_insert(t);
                            }
                        }
                        // Safe mode shows its card only: no overlay (#105). An approval cannot
                        // be shown: the hub hears so once (`unshown`), for the phone or the CLI.
                        Effect::Talk(said) if leave.is_some() => {
                            let rev = said.rev;
                            if let Some(e) = ov::unshown(
                                &said,
                                shrimp_core::screen::Above::Safe,
                                rev,
                                &mut safe_unshown,
                            ) {
                                log::info!("talk: an approval in safe mode: unshown");
                                to_talk!(e, t / 1000);
                            }
                        }
                        Effect::Talk(said) => {
                            let ms = t / 1000;
                            let (was, state) = (talk.open(), said.state);
                            // The hub turned this device's exchange to listening (a reply that
                            // awaits, after its time): the device listens again by itself.
                            if let Some(e) = talk.hub(said, ms, &FontMeasure) {
                                log::info!("NUM|talk|listen_again|by=hub");
                                talk_out.push(e);
                            }
                            log::info!(
                                "NUM|talk|hub|state={}|parts={}|size={}",
                                state.name(),
                                talk.fit().map_or(0, |f| f.parts.len()),
                                talk.fit().map_or(0.0, |f| f.size)
                            );
                            // The shrimp addresses you: a dimmed or dark screen wakes.
                            if !was && talk.open() {
                                idle.news(News::Attention, ms);
                                double.cancel();
                            }
                            dirty = true;
                            pending_rx.get_or_insert(t);
                        }
                        Effect::Stop(reason) => {
                            // Capturing stops (until the next listen); a refused or unavailable
                            // listen shows the overlay's calm bubble.
                            let ms = t / 1000;
                            log::info!(
                                "NUM|talk|stop|reason={reason:?}|talk={}|since_listen_start_ms={}",
                                talk.talk().state.name(),
                                t_listen.map_or(-1, |l| (t - l) / 1000)
                            );
                            capture_held = true;
                            net::audio_gate(false);
                            // `cap`: the dots at once, as after the press (the hub transcribes).
                            talk.stop(reason, ms, &FontMeasure);
                            dirty = true;
                            pending_rx.get_or_insert(t);
                        }
                        Effect::Challenge { v, hub_id, nonce } => {
                            let since_open = t_open.map_or(-1, |o| (t - o) / 1000);
                            if !matches!(link, Link::Challenge(_)) {
                                log::warn!("NUM|challenge_late_ms|{since_open}");
                                continue;
                            }
                            log::info!("NUM|challenge_ms|{since_open}");
                            let Some((hub_id, nonce)) = decode_challenge(&hub_id, &nonce) else {
                                log::warn!("hub: challenge not understood (v {v}); not signing");
                                n.abandon(now_us(), "challenge-not-understood");
                                link_ended!(n, t, Ending::Lost);
                                continue;
                            };
                            if let Some(ours) = keys.hub.filter(|h| *h != hub_id) {
                                log::warn!(
                                    "hub: OTHER HUB: the challenge names hub {}, this board signs only for hub {}; not signing (forget the hub: hold KEY 3 s at boot, or `forget-hub` on the serial port)",
                                    keys::hub_name(&hub_id),
                                    keys::hub_name(&ours)
                                );
                                n.abandon(now_us(), "other-hub");
                                why = Why::OtherHub;
                                link_ended!(n, t, Ending::Lost);
                                continue;
                            }
                            let t0 = now_us();
                            // Elliptic-curve arithmetic: on a stack of its own (#283).
                            let identity = &keys.identity;
                            let Some(sig) = stack::deep("sign", || {
                                identity.sign(PROTOCOL_VERSION, &hub_id, &nonce)
                            }) else {
                                n.abandon(now_us(), "no-memory");
                                link_ended!(n, t, Ending::Lost);
                                continue;
                            };
                            let sign_us = now_us() - t0;
                            let sent = n.send(&hello_json(
                                &public_key,
                                &to_base64url(&sig),
                                None,
                                false,
                                false,
                            ).0);
                            log::info!(
                                "NUM|signed_hello|sign_us={sign_us}|total_us={}|sent={sent}",
                                now_us() - t0
                            );
                            signed_for = Some(hub_id);
                            link = Link::Hello;
                        }
                        Effect::Refused(code) => {
                            // The hub closes the link next: what that close means (#132).
                            ending = Some(match (n.asks, code.as_str()) {
                                // The hub removed this device: forget the pinned hub, pair again.
                                (Attempt::Connect, "not-paired") => {
                                    trust_forget!();
                                    tailnet_restart |= setup::forget_tailnet(Some(&*n)).0;
                                    match keys.unpin() {
                                        Ok(_) => log::warn!("hub: this device was removed on the hub; the pinned hub is forgotten"),
                                        Err(e) => log::warn!("keys: forgetting the pinned hub failed: {e}"),
                                    }
                                    Ending::Removed
                                }
                                _ => Ending::Refused,
                            });
                            why = match code.as_str() {
                                "not-paired" => {
                                    log::warn!("hub: NOT PAIRED: key fingerprint {fingerprint}; pair it with `openshrimp device add <name> <key>` (the key is on the KEY| line, `flash.sh` prints the command)");
                                    Why::NotPaired(fingerprint.clone())
                                }
                                "sign-in" => {
                                    log::warn!(
                                        "hub: SIGN-IN FAILED for key fingerprint {fingerprint}"
                                    );
                                    Why::SignInFailed(fingerprint.clone())
                                }
                                _ => Why::Refused(code),
                            };
                            dirty = true;
                        }
                        Effect::Welcome(hub_now, zone, name, said) => {
                            plan.welcomed();
                            clock.hub_says(hub_now, t / 1000);
                            utc_offset = zone;
                            if name.is_some() {
                                device_name = name;
                            }
                            if keys.hub.is_none() {
                                if let Some(h) = signed_for {
                                    match keys.bind(&h) {
                                        Ok(()) => log::info!(
                                            "keys: bound to hub {} (the first hub that let us in)",
                                            keys::hub_name(&h)
                                        ),
                                        Err(e) => log::warn!("keys: storing the hub failed: {e}"),
                                    }
                                }
                            }
                            link = Link::Live;
                            n.welcomed();
                            why = Why::Hub;
                            // The talk state as it is now (#100): the truth at once, also over a
                            // bubble from before a hub restart; an error bubble (the link lost)
                            // stays its 5 s when the hub says idle. An older hub sends none (it
                            // sends its state after `welcome` when it is not idle) and reads no
                            // revisions on answers.
                            answers_named = said.is_some();
                            talk.welcome(said, t / 1000, &FontMeasure);
                            // Updates (ADR 0015): `welcome` over `NK` from the pinned hub is the
                            // new image's proof's last part.
                            if g != LOCAL {
                                ota.welcomed(
                                    n.encrypted(),
                                    n.asks == Attempt::Connect && keys.pin.is_some(),
                                );
                            }
                            // What the hub never acknowledged, if it is still fresh: once more.
                            let again = outbox.resend(t / 1000);
                            if !again.is_empty() {
                                log::info!("NUM|resend|events={}", again.len());
                            }
                            for j in again {
                                if n.send(&j) {
                                    sent_events += 1;
                                }
                            }
                            let since_open = t_open.map_or(-1, |o| (t - o) / 1000);
                            match t_down.take() {
                                Some(d) if !first_welcome => {
                                    log::info!("NUM|reconnect_ms|{}|since_open_ms={since_open}", (t - d) / 1000)
                                }
                                _ => log::info!(
                                    "NUM|first_welcome|since_boot_ms={}|since_wifi_up_ms={}|since_open_ms={since_open}",
                                    (t - t_boot) / 1000,
                                    t_wifi_up.map_or(-1, |u| (t - u) / 1000)
                                ),
                            }
                            first_welcome = false;
                            dirty = true;
                        }
                    }
                }
                _ => {}
            }
        } }

        // Setup over USB: a trial that has not joined in time gives up, a saved network makes way
        // for the next; then what the setup asked for (`shrimp_core::setup::Action`).
        setup_acts.extend(set_up.tick(now_us() / 1000));
        let held = net.as_ref().is_none_or(|n| n.held());
        setup_acts.extend(set_up.roam(now_us() / 1000, held));
        let mut todo = VecDeque::from(std::mem::take(&mut setup_acts));
        handler! { while let Some(a) = todo.pop_front() {
            use shrimp_core::setup::Action as SetupAction;
            match a {
                SetupAction::Reply(r) => println!("{r}"),
                SetupAction::Status => {
                    let live = shrimp_core::setup::Live {
                        wifi_up: net.as_ref().is_some_and(|n| n.wifi_up()),
                        link_open: net.as_ref().is_some_and(|n| n.open),
                        paired: keys.pin.is_some(),
                    };
                    println!("{}", set_up.status(live));
                }
                SetupAction::Save(v, list) => match record
                    .as_mut()
                    .map_or(Err(anyhow::anyhow!("no storage this boot")), |r| {
                        r.save(&v, list.as_deref())
                    }) {
                    Ok(()) => log::info!("NUM|setup|saved"),
                    Err(e) => {
                        log::warn!("setup: not saved ({e})");
                        println!("{}", shrimp_core::setup::reply(&["error", "not-saved"]));
                    }
                },
                SetupAction::Clear => {
                    // The hub's address goes, so its tailnet address and identity go too.
                    tailnet_restart |= setup::forget_tailnet(net.as_ref()).0;
                    match record
                        .as_mut()
                        .map_or(Err(anyhow::anyhow!("no storage this boot")), |r| r.clear())
                    {
                        Ok(()) => log::info!("NUM|setup|cleared"),
                        Err(e) => {
                            log::warn!("setup: not cleared ({e})");
                            println!("{}", shrimp_core::setup::reply(&["error", "not-saved"]));
                        }
                    }
                }
                SetupAction::Forget(ssid) => {
                    let after = set_up.forget(&ssid, |v, list| {
                        let r = record
                            .as_mut()
                            .map_or(Err(anyhow::anyhow!("no storage this boot")), |r| {
                                r.save_forgotten(v, list)
                            });
                        match &r {
                            Ok(()) => log::info!("NUM|setup|forgot|left={}", list.len()),
                            Err(e) => log::warn!("setup: not forgotten ({e})"),
                        }
                        r.is_ok()
                    });
                    todo.extend(after);
                }
                SetupAction::WatchHub => watch_hub = true,
                SetupAction::Scan => {
                    let started = net.as_mut().is_some_and(|n| n.scan());
                    scan_wanted = started;
                    if !started {
                        println!("{}", shrimp_core::setup::reply(&["scan", "failed"]));
                    }
                }
                SetupAction::Join(v) => {
                    let Some(n) = net.as_mut() else { continue };
                    dirty = true;
                    // The connection on the old values ends here; the plan picks it up again
                    // once the new ones have joined.
                    if link != Link::Down || handshake.is_some() {
                        n.abandon(now_us(), "setup");
                        link_ended!(n, now_us(), Ending::Lost);
                    }
                    if let Err(e) = n.join(&v) {
                        log::warn!("setup: join failed to start ({e})");
                    }
                    n.set_next(plan.next(), Some(0));
                    if !why.refused() {
                        why = Why::Wifi;
                    }
                }
                SetupAction::Leave => {
                    let Some(n) = net.as_mut() else { continue };
                    dirty = true;
                    if link != Link::Down || handshake.is_some() {
                        n.abandon(now_us(), "setup-cleared");
                        link_ended!(n, now_us(), Ending::Lost);
                    }
                    n.leave();
                    why = Why::NotSetUp;
                }
            }
        } }

        let now = now_us();
        let now_ms = now / 1000;
        for id in hub.take_changed() {
            changed_at.insert(id, now_ms);
        }
        changed_at.retain(|_, t| now_ms - *t < 10_000);
        // News for the idle count: a widget new on screen, or wanting attention more than before
        // (starting to ask, also after done; a new ask; a peek).
        if let Some(scene) = hub.scene.as_ref().filter(|_| had_events) {
            let next = idle::seen(scene, |id| hub.widget(id));
            if next != seen {
                let n = idle::news(&seen, &next);
                // Nobody must miss an ask: attention ends a preview.
                if n == News::Attention
                    && end_preview("attention", &mut preview, &mut screen, &mut idle, now_ms)
                {
                    dirty = true;
                }
                if n == News::Attention && idle.power() != Power::Active {
                    log::info!("idle: a widget wants attention; waking");
                }
                // An ask while the tiles are open: its peek shows over them, and leaving lands
                // on it.
                if n == News::Attention && cc.open {
                    if let Some(w) = idle::rising(&seen, &next) {
                        log::info!("control: {w} wants attention; its peek shows over the tiles");
                        cc.peek = Some(w.into());
                        dirty = true;
                    }
                }
                idle.news(n, now_ms);
                seen = next;
            }
        }
        // The position dots: a move or arriving in focus starts their brief; an ask elsewhere
        // (the same widget in view) only redraws them.
        if had_events {
            let scene_dots = hub.scene.as_ref().and_then(|s| s.dots.clone());
            let started = dots.scene(hub.scene.as_ref(), now_ms);
            if started || scene_dots != dots_seen {
                dots_seen = scene_dots;
                dots_at = Some(now_ms);
            }
        }
        // Once a second: SNTP's time, and events too old to send (an answer that never reached
        // the hub can be given again).
        if now - t_second >= 1_000_000 {
            t_second = now;
            clock.poll();
            // A countdown about to end keeps an awake screen awake.
            if let (Some(hub_now), Showing::Hub(_)) = (clock.now(), &showing) {
                if seen
                    .shown
                    .iter()
                    .filter_map(|id| hub.widget(id))
                    .any(|w| idle::countdown_soon(w, hub_now))
                {
                    idle.hold(now_ms);
                }
            }
            for gone in outbox.expire(now / 1000) {
                match gone {
                    HubEvent::Choose { widget, .. } => {
                        log::warn!("input: the answer to {widget} never reached the hub; dropped");
                        hub.answers.remove(&widget);
                        dirty = true;
                    }
                    HubEvent::Button { button, .. } => {
                        log::info!("input: a {button} press older than 10 s was not sent; dropped")
                    }
                    _ => {}
                }
            }
        }
        // No challenge, no hello: an older hub (protocol 1) or a stuck first frame. Say so once;
        // the hub closes the connection and the board tries again.
        if let Link::Challenge(t0) = link {
            if !challenge_warned && now - t0 > CHALLENGE_WAIT_US {
                challenge_warned = true;
                log::warn!(
                    "hub: no challenge after {} ms; waiting (no hello without one)",
                    (now - t0) / 1000
                );
            }
        }

        if rows.timeout(&mut hub, now_ms) {
            if let Some(n) = net.as_mut() {
                n.abandon(now_us(), "row-timeout");
                link_ended!(n, now, Ending::Lost);
            }
        }
        dirty |= rows.expire(&hub, now_ms);

        // Touch (#145): the recogniser's word on each contact, then the rule set
        // (`shrimp_core::touch::rules`): the tiles, the overlay, the hub's scene.
        handler! { for input in std::mem::take(&mut touches) {
            let at = input.at;
            let ms = at / 1000;
            // Events from the link were applied first. Check again between
            // contacts in this batch (a previous flick can open the tiles).
            row_cover!(ms_now(), moving.is_some(), &on_screen);
            let mut input = input;
            input.reliable &= !presses.busy() && !double.pending()
                && (matches!(input.touch, Some(Touch::Down { .. })) || (!touch_woke && touch_t0.is_some()));
            let row_action = rows.input(&mut hub, &mut outbox, input, ms_now(), |g, text| {
                link == Link::Live && keys.pin.is_some() && touch::ready()
                    && net.as_mut().is_some_and(|n| n.send_row(g, text, at))
            });
            let Some(t) = input.touch else { continue };
            match t {
                Touch::Down { x, y } => {
                    touch_t0 = Some(at);
                    input_ms = ms;
                    touch_woke = false;
                    // A finger that rests on the glass holds a reply (design round 8); what it
                    // does on release is the gesture's.
                    if talk.open() {
                        talk.finger(true, ms);
                        dirty = true;
                    }
                    if touch_fill.take().is_some() {
                        dirty = true;
                    }
                    // A preview shows: a touch ends it and does nothing else, as a press does.
                    if end_preview("touch", &mut preview, &mut screen, &mut idle, ms) {
                        touch_woke = true;
                        dirty = true;
                        continue;
                    }
                    match idle.touch(ms) {
                        None => {
                            touch_woke = true;
                            log::info!("input: touch ignored (asleep by the Sleep tile: only a button wakes it)");
                        }
                        Some(true) => {
                            touch_woke = true;
                            log::info!("input: touch wakes the screen (and does nothing else)");
                        }
                        Some(false) => {
                            // On a live option: it shows pressed at once (the hold's picture).
                            // Live: the scene stood still before the finger landed (`ms`).
                            let live = touch_live(ms, moving.is_some(), t_still, None);
                            if live
                                && shrimp_core::screen::takes(cc.open, talk.open())
                                    == shrimp_core::screen::Takes::Scene
                                && !presses.busy()
                                && matches!(showing, Showing::Hub(_))
                            {
                                let hub_now = clock.now().unwrap_or(0);
                                if let TouchTarget::Option { choice, index } = touch_target::at(
                                    &on_screen,
                                    &|id| hub.widget(id),
                                    &|id| hub.answers.contains_key(id),
                                    hub_now,
                                    &FontMeasure,
                                    x,
                                    y,
                                ) {
                                    let changed = changed_at.get(&choice.widget).copied();
                                    if touch_live(ms, false, t_still, changed) {
                                        touch_fill = Some((choice, index));
                                        dirty = true;
                                    }
                                }
                            }
                        }
                    }
                }
                Touch::Cancel => {
                    touch_t0 = None;
                    input_ms = ms;
                    if touch_fill.take().is_some() {
                        dirty = true;
                    }
                }
                Touch::Gesture(g) => {
                    input_ms = ms;
                    let pressed = touch_fill.take();
                    if pressed.is_some() {
                        dirty = true;
                    }
                    // A gesture whose finger-down was not seen (it cannot be told from one that
                    // began before the trust question, or an overlay question): nothing at all.
                    let Some(t0) = touch_t0.take() else {
                        log::info!("input: touch ignored (its start is unknown)");
                        continue;
                    };
                    let began = Some(t0);
                    log::info!(
                        "NUM|touch|gesture|{g:?}|contact_ms={}|uptime_ms={}",
                        (at - t0) / 1000,
                        (at - t_boot) / 1000
                    );
                    match row_action {
                        checklist::Action::Pass => {}
                        checklist::Action::Consumed => continue,
                        checklist::Action::Sent => {
                            sent_events += 1;
                            dirty = true;
                            continue;
                        }
                        checklist::Action::Resync => {
                            if let Some(n) = net.as_mut() {
                                n.abandon(now_us(), "row-send");
                                link_ended!(n, now_us(), Ending::Lost);
                            }
                            continue;
                        }
                    }
                    if touch_woke {
                        continue;
                    }
                    if power_at.is_some()
                        || off_until.is_some()
                        || presses.busy()
                        || preview.is_some()
                    {
                        log::info!("input: touch ignored (a press or the power-off under way)");
                        continue;
                    }
                    // The update's screens (round 10): a tap on a pill answers "Update?" (a
                    // touch begun a guard after it was seen); while an update runs a touch only
                    // says "Buttons pause for now". A flick goes on as anywhere else.
                    if !cc.open && ota.updating() {
                        // The edge swipe too: the shelf does not open under an update.
                        ota.pressed(ms);
                        log::info!("input: touch while updating: buttons pause for now");
                        dirty = true;
                        continue;
                    }
                    if !cc.open && matches!(showing, Showing::Updating(_)) && ota.after_shown() {
                        // "Went back" / "Stopped": a tap (any touch) dismisses it (begun a guard
                        // after it was seen) and does nothing else.
                        let gone = ota.after_press(t0 / 1000);
                        log::info!("input: touch on the update's card (gone: {gone})");
                        dirty = true;
                        continue;
                    }
                    if !cc.open && matches!(showing, Showing::Updating(_)) {
                        // "Plug me in": a tap (any touch) dismisses it, the Yes stays.
                        if ota.question_dismiss_plug(ms) {
                            log::info!("input: touch dismisses Plug me in");
                            dirty = true;
                            continue;
                        }
                        if let Gesture::Tap { x, y } = g {
                            if ota.question_shown() {
                                match Choice::at(x, y) {
                                    Some(c) => {
                                        let day = utc_offset.and_then(|z| {
                                            clock.now().map(|t| update_ask::local_day(t, z))
                                        });
                                        let msgs = ota.question_answer(c, t0 / 1000, true, ms, day);
                                        if let (Some(msgs), Some(n)) = (msgs, net.as_mut()) {
                                            if may_send(
                                                link,
                                                on_lifeline,
                                                n,
                                                keys.pin.is_some(),
                                                Outgoing::UpdateState,
                                            ) {
                                                for m in msgs {
                                                    n.send(&m);
                                                }
                                            }
                                        }
                                        dirty = true;
                                    }
                                    None => {
                                        log::info!("input: a tap off the pills on Update?; nothing")
                                    }
                                }
                                continue;
                            }
                        }
                    }
                    let what: &'static str;
                    if cc.open {
                        let st = cc_status!();
                        let eff =
                            touch_rules::control(&mut cc, &g, t0 / 1000, ms, &st, &FontMeasure);
                        log::info!("control: touch on {:?} -> {eff:?}", cc.page);
                        match eff {
                            CcEffect::Close => leave!(ms),
                            e => {
                                effect!(e, ms);
                                dirty = true;
                            }
                        }
                        what = "tiles";
                    } else if showing == Showing::Login && matches!(g, Gesture::Tap { .. }) {
                        // Before the overlay: the code covers it.
                        log::info!("input: a tap puts the login code away");
                        login_away = net.as_ref().and_then(|n| n.tailnet_qr()).cloned();
                        dirty = true;
                        what = "login";
                    } else if talk.open() {
                        let before = talk.talk().state;
                        // The contact's start: a question answers only a touch that began
                        // once it was on screen (the review of round 8).
                        let e = talk.touch_from(&g, began.map(|t| t / 1000), ms);
                        log::info!(
                            "talk: touch on {} -> {}",
                            before.name(),
                            talk.talk().state.name()
                        );
                        if let Some(e) = e {
                            to_talk!(e, ms);
                        }
                        dirty = true;
                        what = "overlay";
                    } else if talk.shows(ms) {
                        // The shrimp is sinking: nothing to touch.
                        continue;
                    } else if g.from_top_edge() {
                        log::info!("control: opens (a flick down from the top edge)");
                        cc.open(ms);
                        shelf_covered!(ms);
                        battery = None;
                        dirty = true;
                        what = "open_tiles";
                    } else if matches!(showing, Showing::Hub(_)) {
                        let hub_now = clock.now().unwrap_or(0);
                        // Options are live only if the scene stood still before the finger
                        // landed (`t0`), not before it lifted (the device review).
                        let down_ms = t0 / 1000;
                        let live = touch_live(down_ms, moving.is_some(), t_still, None);
                        let action = touch_rules::scene(
                            &g,
                            &touch_rules::Scene {
                                frame: &on_screen,
                                widget: &|id| hub.widget(id),
                                answered: &|id| hub.answers.contains_key(id),
                                live,
                                now: hub_now,
                                measure: &FontMeasure,
                                grid: hub.pointer_grid(),
                                shelf: hub.shelf,
                            },
                        );
                        // An option whose widget changed under the finger answers nothing.
                        let action = match action {
                            TouchAction::Answer(c, _)
                                if !touch_live(
                                    down_ms,
                                    false,
                                    t_still,
                                    changed_at.get(&c.widget).copied(),
                                ) =>
                            {
                                log::info!(
                                    "input: {} changed under the finger; not answered",
                                    c.widget
                                );
                                TouchAction::None
                            }
                            a => a,
                        };
                        // A navigation gesture interrupts the current page
                        // even before the hub supplies a new scene.
                        if !matches!(action, TouchAction::None) {
                            dirty |= rows.interrupt(&mut hub);
                        }
                        log::info!("input: touch {g:?} -> {action:?}");
                        what = match action {
                            TouchAction::None => continue,
                            TouchAction::Tap(widget) => {
                                to_hub_event!(HubEvent::Tap { widget }, ms);
                                "tap"
                            }
                            TouchAction::Answer(c, i) => {
                                answer!(c, i, ms);
                                pending_rx.get_or_insert(now);
                                "answer"
                            }
                            // Grids and focused checklists step locally first.
                            // At either end, the hub handles the flick.
                            TouchAction::Step(b) => {
                                if hub.press(b) {
                                    shelf_in_use!(ms);
                                    dirty = true;
                                    "step_local"
                                } else {
                                    to_hub!(b, false, ms);
                                    "step"
                                }
                            }
                            // The grid's roster (#223): the device's own, like its steps.
                            TouchAction::Point(i) => {
                                if !hub.point(i) {
                                    continue;
                                }
                                shelf_in_use!(ms);
                                dirty = true;
                                "point"
                            }
                            TouchAction::Open => {
                                // A middle press waiting for its double-press window is this
                                // same middle: used up, so the item toggles once, not twice.
                                if double.join() && capture.sink() == Some(audio::Sink::Null) {
                                    capture.stop("single press");
                                }
                                if !hub.press(Button::Middle) {
                                    continue;
                                }
                                log::info!("input: a tap opens/closes the grid's item");
                                dirty = true;
                                "open_item"
                            }
                            TouchAction::Dismiss(widget) => {
                                to_hub_event!(HubEvent::Dismiss { widget }, ms);
                                "dismiss"
                            }
                            // The edge swipe (#252): the shelf opens.
                            TouchAction::Shelf => {
                                in_use.opened(ms);
                                to_hub_event!(HubEvent::Shelf { open: true }, ms);
                                "shelf"
                            }
                            // The shelf's hero or pointed icon: that widget comes back.
                            TouchAction::Bring => {
                                let Some((element, value)) = hub.shelf_choice() else {
                                    continue;
                                };
                                to_hub_event!(
                                    HubEvent::Choose {
                                        widget: shelf::SHELF_WIDGET.to_string(),
                                        element,
                                        value,
                                        rev: None,
                                    },
                                    ms
                                );
                                "bring_back"
                            }
                            TouchAction::Tiles => continue,
                        };
                    } else if let Showing::NoHub(w) = &showing {
                        // The device's own moments (#147): a tap on the code shows it larger
                        // (and back), on "Can't verify" opens "This shrimp", on "Pairing
                        // paused" asks again. The splash takes no tap.
                        let on = match w {
                            Why::PairCode(..) => On::Code { large: qr_large },
                            Why::CantVerify(_) => On::CantVerify,
                            Why::PairStopped => On::Paused,
                            _ => On::Other,
                        };
                        let m = touch_rules::moment(&g, on);
                        log::info!("input: touch {g:?} on {on:?} -> {m:?}");
                        match m {
                            TouchMoment::None => continue,
                            TouchMoment::Larger => {
                                qr_large = !qr_large;
                                what = "qr";
                            }
                            TouchMoment::ThisShrimp => {
                                cc.open(ms);
                                cc.page = Page::Shrimp;
                                battery = None;
                                what = "this_shrimp";
                            }
                            TouchMoment::Retry => {
                                if !plan.press() {
                                    continue;
                                }
                                // "Pairing paused · Press or tap to retry" (ADR 0010).
                                log::info!("input: a tap asks to pair again");
                                why = Why::Looking(fingerprint.clone());
                                if let Some(n) = net.as_mut() {
                                    n.set_next(plan.next(), Some(0));
                                }
                                what = "pair_again";
                            }
                        }
                        dirty = true;
                    } else {
                        log::info!("input: touch ignored (no hub on screen)");
                        continue;
                    }
                    touch_lat = Some((t0, at, what));
                }
            }
        } }
        // The finger left the glass: a reply it held goes on (with at least a second left).
        if let Some(at) = lifted.take() {
            if talk.held() {
                dirty = true;
            }
            talk.finger(false, at / 1000);
        }
        // The Sleep tile puts the touch panel to sleep; any wake brings it back.
        if idle.slept() != touch_asleep {
            touch_asleep = idle.slept();
            if let Some(c) = touch_cmd.as_ref() {
                let _ = c.send(if touch_asleep {
                    touch::Cmd::Sleep
                } else {
                    touch::Cmd::Wake
                });
            }
        }

        // The press clock, the power tile's "Off", the dry run's end, the tiles' own close.
        while let Some(a) = presses.poll(now_ms) {
            acts.push(a);
        }
        if power_at.is_some_and(|t| now_ms >= t) {
            power_at = None;
            acts.push(Act::PowerOff);
        }
        if off_until.is_some_and(|t| now_ms >= t) {
            off_until = None;
            log::info!("power: dry run over; back to the scene");
            dirty = true;
        }
        // The question "Update?" may show (round 10, `update::ask::Around`): the link to its hub
        // up and the hub's scene on screen (or the question itself), nothing of the device's
        // own over it (the tiles, the overlay, a listen, a preview, the hand-over, the
        // power-off), no ask in the hub's scene and the shelf closed (ADR 0017); it opens only
        // with no button down (a hold of left towards the shelf) and no finger on the glass.
        let around = update_ask::Around {
            scene: link == Link::Live
                && hub.welcomed
                && safe_card.is_none()
                && matches!(showing, Showing::Hub(None) | Showing::Updating(_))
                && !cc.open
                && !talk.open()
                && capture.sink().is_none()
                && preview.is_none()
                && handover.is_none()
                && power_at.is_none()
                && off_until.is_none(),
            ask: seen.wanting.iter().any(|w| w.ask.is_some()),
            shelf: hub.frame.as_ref().is_some_and(shelf::shown),
            held: presses.busy(),
            touched: touch_t0.is_some(),
        };
        let update_calm = around.calm();
        let update_quiet = around.quiet();
        // "Went back" and "Stopped" open (round 10, `update::after::Moments::may_open`) on a lit
        // panel, over the hub's scene (the "Reconnecting" strip included: the hub may be what
        // went away) with nothing of the device's own over it, the shelf closed, no button down
        // and no finger on the glass. Not a quiet minute and not an ask in the scene: it is
        // said once, and waits for nothing but the screen.
        let after_scene = safe_card.is_none()
            && matches!(showing, Showing::Hub(_) | Showing::Updating(_))
            && !cc.open
            && !talk.open()
            && capture.sink().is_none()
            && preview.is_none()
            && handover.is_none()
            && power_at.is_none()
            && off_until.is_none();
        let after_calm = after_scene
            && panel_awake
            && idle.lit(now_ms)
            && !around.shelf
            && !around.held
            && !around.touched;
        // Who holds the screen, in the core's one order (`shrimp_core::screen::Layer`): safe
        // mode's card, an update under way, an overlay approval, the trust question, "Your hub is
        // older", the overlay, "Update?". One that an earlier one outranks now closes unanswered
        // (`Control::give_way`, never a No) and shows again when its turn comes; an approval
        // waits covered until it does.
        let first = {
            use shrimp_core::screen::Layer;
            let mut wanted = Vec::with_capacity(6);
            if safe_card.is_some() {
                wanted.push(Layer::Safe);
            }
            if ota.updating() {
                wanted.push(Layer::Updating);
            }
            if ota.question_on_screen(now_ms)
                || ota.question_may_open(now_ms, update_calm, input_ms)
            {
                wanted.push(Layer::Question);
            }
            // "Went back" / "Stopped" (round 10, `update::after`): on screen, or due and the
            // moment right (`after_calm`).
            if ota.after_wants(now_ms, after_calm) {
                wanted.push(Layer::After);
            }
            wanted.extend(talk.layer());
            if trust.question().is_some() {
                wanted.push(Layer::Trust);
            }
            if olders.newest.is_some() {
                wanted.push(Layer::Older);
            }
            shrimp_core::screen::first(&wanted)
        };
        let page = cc.page;
        if cc.give_way(first) {
            log::info!("control: {page:?} gives way to {first:?} (unanswered)");
            dirty = true;
        }
        // "Your hub is older …" (ADR 0015, section 5): full screen when it is its turn, only while
        // no button is down and no finger is on the glass. Always from the card: the shrimp never
        // opens "Downgrade to <version>?" by itself, only the press on the card's pill does.
        if older_shown && !cc.older_open() {
            older_shown = false;
            if olders.newest.is_some() {
                log::info!("lifeline: the screen closed unanswered; it shows again");
            }
            dirty = true;
        }
        if let Some(o) = olders.newest.as_ref() {
            if !older_shown
                && first == Some(shrimp_core::screen::Layer::Older)
                && (!older_told || (panel_awake && idle.lit(now_ms)))
                && handover.is_none()
                && power_at.is_none()
                && off_until.is_none()
                && preview.is_none()
                && !talk.open()
                && !presses.busy()
                && touch_t0.is_none_or(|t| now - t > 5_000_000)
                // Never over the tiles (a middle hold opens them over the card; it shows again
                // once they close) nor another page of theirs.
                && !cc.open
            {
                log::info!("lifeline: shows \"{}\"", o.headline());
                cc.ask_older(o.clone(), now_ms);
                if !older_told {
                    idle.news(News::Attention, now_ms);
                    older_told = true;
                }
                older_shown = true;
                dirty = true;
            }
        }
        // The trust question (ADR 0015): shown as the control centre's page when nothing else of
        // the OS's is asking. Only the person answers it (`Control`: the right hold says Yes, the
        // left hold, a tap on No, the middle hold or a flick up says No; all reach `effect!` as
        // `CcEffect::Trust`). Closed any other way (the screen going off, the firmware putting
        // something else up) it is not answered: it shows again, on a lit screen.
        // It opens only while no button is down and no finger is on the glass; nothing answers it
        // before its frame is on a lit panel, and then only a press or a touch begun a guard
        // after that (`Control::question_seen`, `Control::accepts`).
        // The screen: its first showing is news (it wakes the screen like any ask); after that
        // the normal timers, no hold of its own (a screen gone dark shows it on the next wake).
        if trust.question().is_none() {
            trust_told = false;
        }
        if let Some(q) = trust.question() {
            if !trust_shown
                && (!trust_told || (panel_awake && idle.lit(now_ms)))
                && handover.is_none()
                && power_at.is_none()
                && off_until.is_none()
                && preview.is_none()
                && !talk.open()
                && !presses.busy()
                // A finger down (a touch that never ended counts as gone after 5 s).
                && touch_t0.is_none_or(|t| now - t > 5_000_000)
                && !matches!(cc.page, Page::Confirm | Page::Forget)
                && first == Some(shrimp_core::screen::Layer::Trust)
            {
                let id = q.key_id();
                log::info!(
                    "trust: asks about key {} from {:?} (changed key: {})",
                    fw_trust::fingerprint(&id),
                    q.hub,
                    q.changed
                );
                cc.ask_trust(q.changed, id, now_ms);
                if !trust_told {
                    idle.news(News::Attention, now_ms);
                    trust_told = true;
                }
                trust_shown = true;
                dirty = true;
            }
        }
        if trust_shown && !cc.trusting() {
            // Closed without an answer (answers clear `trust_shown` in `effect!`).
            trust_shown = false;
            log::info!("trust: the question closed unanswered; it shows again on a lit screen");
            dirty = true;
        }
        // "Update?" (round 10, `shrimp_core::update::ask`): it opens when it is its turn, the
        // shrimp is calm and nothing was pressed or touched for a minute; its first showing
        // wakes a dark screen (as an ask does), later ones wait for a lit one. Anything that
        // takes the screen closes it unanswered (never a No); it comes back when calm again.
        if ota.question_shown()
            && (!update_calm || first != Some(shrimp_core::screen::Layer::Question))
        {
            ota.question_close(now_ms, if update_calm { "outranked" } else { "not calm" });
            dirty = true;
        }
        if !ota.question_shown()
            && first == Some(shrimp_core::screen::Layer::Question)
            && ota.question_may_open(now_ms, update_quiet, input_ms)
            && (ota.question_fresh() || (panel_awake && idle.lit(now_ms)))
        {
            if ota.question_open() {
                idle.news(News::Attention, now_ms);
            }
            dirty = true;
        }
        // "Went back" / "Stopped": opens when it is its turn; something higher up (or the tiles,
        // a preview, the power-off) hides it unanswered, and it shows again after.
        if ota.after_shown() && (!after_scene || first != Some(shrimp_core::screen::Layer::After)) {
            ota.after_close();
            dirty = true;
        }
        if !ota.after_shown() && first == Some(shrimp_core::screen::Layer::After) && after_calm {
            ota.after_open();
            dirty = true;
        }
        if cc.expired(now_ms) && !presses.busy() {
            log::info!("control: closes (20 s without a press)");
            leave!(now_ms);
        }
        // "Downgrade to <version>?" unanswered for 20 s: the "Older hub" card again.
        if !presses.busy() && touch_t0.is_none() && cc.lapse(now_ms) {
            log::info!("lifeline: the question lapsed (20 s without a press); the card again");
            dirty = true;
        }
        handler! { for a in std::mem::take(&mut acts) {
            let ms = now_ms;
            log::info!("NUM|press|{a:?}|uptime_ms={}", (now - t_boot) / 1000);
            match a {
                Act::Short(b) => {
                    if power_at.is_some() || off_until.is_some() {
                        log::info!("input: {} ignored (powering off)", b.name());
                    } else if !cc.open && ota.updating() {
                        // An update runs: presses pause (round 10, "Buttons pause for now").
                        ota.pressed(ms);
                        log::info!("input: {} while updating: buttons pause for now", b.name());
                        dirty = true;
                    } else if !cc.open
                        && ota.after_shown()
                        && matches!(showing, Showing::Updating(_))
                    {
                        // "Went back" / "Stopped": any press dismisses it (begun a guard after
                        // it was seen) and does nothing else.
                        let gone = ota.after_press(presses.began(b).unwrap_or(ms));
                        log::info!("input: {} on the update's card (gone: {gone})", b.name());
                        dirty = true;
                    } else if !cc.open
                        && ota.question_shown()
                        && matches!(showing, Showing::Updating(_))
                    {
                        // "Update?" takes a hold of left or right, or a tap on a pill.
                        log::info!("input: {} short on Update?; a hold answers", b.name());
                    } else if !cc.open
                        && matches!(showing, Showing::Updating(_))
                        && ota.question_dismiss_plug(ms)
                    {
                        // "Plug me in" goes (the Yes stays; it shows again at the next wake).
                        log::info!("input: {} dismisses Plug me in", b.name());
                        dirty = true;
                    } else if cc.open {
                        let st = cc_status!();
                        let eff = cc.press(b, ms, &st);
                        log::info!(
                            "control: {} on {:?} ({:?}) -> {eff:?}",
                            b.name(),
                            cc.page,
                            cc.tile()
                        );
                        effect!(eff, ms);
                        dirty = true;
                    } else if showing == Showing::Login {
                        // Before the overlay: the code covers it.
                        log::info!("input: {} puts the login code away", b.name());
                        login_away = net.as_ref().and_then(|n| n.tailnet_qr()).cloned();
                        dirty = true;
                    } else if talk.open() {
                        // The overlay takes every press while it is open. A question answers
                        // only a press that began once it was on screen (the review of round 8).
                        let before = talk.talk().state;
                        let e = talk.press_from(b, presses.began(b), ms);
                        log::info!(
                            "talk: {} on {} -> {}",
                            b.name(),
                            before.name(),
                            talk.talk().state.name()
                        );
                        if let Some(e) = e {
                            to_talk!(e, ms);
                        }
                        dirty = true;
                    } else if b == Button::Middle
                        && link == Link::Live
                        && showing == Showing::Hub(None)
                    {
                        // A double press means something here: the single press waits for the
                        // window (`overlay::DOUBLE_MS`), then goes to the hub.
                        double.first(ms);
                        middle_on = hub.shelf_choice();
                        // The codec starts now, into nothing (#102): if a second press comes,
                        // the listen finds it settled instead of losing ~190 ms to the codec's
                        // start; if not, it stops (and lingers as after any capture).
                        // Not over the shrimp's voice: one press alone does not end that.
                        #[cfg(esp32s3)]
                        let quiet = !audio::speaker::playing();
                        #[cfg(not(esp32s3))]
                        let quiet = true;
                        if quiet
                            && capture.sink().is_none()
                            && capture.start(audio::Sink::Null, Some(2))
                        {
                            log::info!("NUM|capture|warm|first_press");
                        }
                    } else if matches!(showing, Showing::Hub(_)) && hub.press(b) {
                        // A grid alone full screen: left and right step its pointer here (with
                        // an item open, the neighbouring item opens), middle opens or closes
                        // the pointed item; at its ends the press goes to the hub (the next
                        // branch), #215, #222.
                        if b == Button::Middle {
                            log::info!("input: middle opens/closes the grid's item");
                        } else {
                            log::info!("input: {} steps locally", b.name());
                        }
                        shelf_in_use!(ms);
                        dirty = true;
                    } else if matches!(showing, Showing::Hub(_)) {
                        to_hub!(b, false, ms);
                    } else if matches!(showing, Showing::NoHub(Why::PairCode(..)))
                        && (qr_large || b == Button::Middle)
                    {
                        // The QR code alone, larger, on the middle; any button goes back.
                        qr_large = !qr_large;
                        log::info!(
                            "pair: the QR code {}",
                            if qr_large {
                                "larger"
                            } else {
                                "with the digits"
                            }
                        );
                        dirty = true;
                    } else if matches!(showing, Showing::NoHub(Why::CantVerify(_)))
                        && b == Button::Middle
                    {
                        // "Can't verify the hub": the way out is "This shrimp", two steps away.
                        log::info!("control: opens on This shrimp (can't verify the hub)");
                        cc.open(ms);
                        cc.page = Page::Shrimp;
                        battery = None;
                        dirty = true;
                    } else if showing == Showing::NoHub(Why::PairStopped) && plan.press() {
                        // Three wrong codes stopped pairing: a press asks again (ADR 0010).
                        log::info!("input: {} asks to pair again", b.name());
                        why = Why::Looking(fingerprint.clone());
                        if let Some(n) = net.as_mut() {
                            n.set_next(plan.next(), Some(0));
                        }
                        dirty = true;
                    } else {
                        log::info!("input: {} ignored (no hub on screen)", b.name());
                    }
                }
                // A hold begun on the scene before an update started: it only says "Buttons
                // pause for now" (no put-away, no shelf under the update).
                Act::Long(_) | Act::Shelf if !cc.open && ota.updating() => {
                    side = None;
                    ota.pressed(ms);
                    log::info!("input: {a:?} while updating: buttons pause for now");
                    dirty = true;
                }
                Act::Long(b) => match side.take() {
                    // The ask changed (a new question in the same widget) while the button was
                    // held: the hold answers nothing (the device review).
                    Some(Side::Ask(c))
                        if changed_at.get(&c.widget).is_some_and(|&t| t >= side_at) =>
                    {
                        log::info!("input: {} changed under the hold; not answered", c.widget);
                        dirty = true;
                    }
                    Some(Side::Ask(c)) => {
                        if let Some(i) = b.option() {
                            answer!(c, i, ms);
                            pending_rx.get_or_insert(now);
                        }
                    }
                    // Released after 0.8 s: put away, if the widget would still go the same way
                    // (the word shown was the act; a widget that became a question, went or
                    // changed from finished to alive under the hold is left alone).
                    Some(Side::PutAway(w, how)) => {
                        let now_how = hub.widget(&w).and_then(|x| shelf::put_away(x, hub.shelf));
                        if now_how == Some(how) {
                            log::info!("input: {} released: {} {w}", b.name(), how.word());
                            to_hub_event!(HubEvent::Dismiss { widget: w }, ms);
                        } else {
                            log::info!("input: {w} changed under the hold; not put away");
                        }
                        dirty = true;
                    }
                    Some(Side::Confirm(c)) => {
                        let o = c.options[b.option().unwrap_or(0)].0;
                        let st = cc_status!();
                        // A hold that began before the trust question appeared answers nothing.
                        let eff = cc.answer_from(o, side_at, ms, &st);
                        log::info!("control: confirm answered with option {o} -> {eff:?}");
                        effect!(eff, ms);
                        dirty = true;
                    }
                    Some(Side::Update(c)) => {
                        // Only a hold begun a guard after the card was seen answers it.
                        let day = utc_offset
                            .and_then(|z| clock.now().map(|t| update_ask::local_day(t, z)));
                        let msgs = ota.question_answer(c, side_at, false, ms, day);
                        if let (Some(msgs), Some(n)) = (msgs, net.as_mut()) {
                            if may_send(
                                link,
                                on_lifeline,
                                n,
                                keys.pin.is_some(),
                                Outgoing::UpdateState,
                            ) {
                                for m in msgs {
                                    n.send(&m);
                                }
                            }
                        }
                        dirty = true;
                    }
                    Some(Side::Shrimp) => {
                        let o = b.option().unwrap_or(0) as u8;
                        let st = cc_status!();
                        // Begun on "This shrimp": if the trust question opened under the hold,
                        // it answers nothing (`Control::accepts`).
                        let eff = cc.answer_from(o, side_at, ms, &st);
                        log::info!("control: This shrimp answered with {o} -> {eff:?}");
                        effect!(eff, ms);
                        dirty = true;
                    }
                    None => {}
                },
                // The ladder's second step, or the hold where nothing is looked at: the shelf
                // opens (#252); the release after it does nothing.
                Act::Shelf => {
                    side = None;
                    log::info!("input: top held: opens the shelf");
                    in_use.opened(ms);
                    to_hub_event!(HubEvent::Shelf { open: true }, ms);
                    dirty = true;
                }
                Act::Tiles => {
                    if cc.open {
                        // Leaving on purpose: on the trust question its No (`Control::leave`).
                        match cc.leave(side_at, ms) {
                            CcEffect::Close => {
                                log::info!("control: closes (hold)");
                                leave!(ms);
                            }
                            // A middle hold on the "Older hub" card: the tiles over it.
                            CcEffect::None if cc.page == Page::Tiles => {
                                log::info!("control: the tiles open over Older hub");
                                dirty = true;
                            }
                            CcEffect::None => log::info!(
                                "control: a hold begun before the trust question was seen; nothing"
                            ),
                            e => {
                                log::info!("control: left by the hold -> {e:?}");
                                effect!(e, ms);
                                dirty = true;
                            }
                        }
                    } else if ota.updating() {
                        // An update runs: not even the tiles ("Buttons pause for now").
                        ota.pressed(ms);
                        log::info!("control: not while updating (buttons pause for now)");
                        dirty = true;
                    } else {
                        log::info!("control: opens");
                        cc.open(ms);
                        shelf_covered!(ms);
                        battery = None;
                        dirty = true;
                    }
                }
                Act::StayOn => {
                    if !cc.open {
                        cc.open(ms);
                        shelf_covered!(ms);
                        battery = None;
                    }
                    dirty = true;
                }
                Act::KeepHolding | Act::Off => dirty = true,
                Act::PowerOff => {
                    let dry = settings.power_off_dry;
                    cc.close();
                    cc.peek = None;
                    match pmic.power_off(dry) {
                        Ok(_) if dry => {
                            log::info!(
                                "power: dry run: nothing written; Off stays 1 s, then the scene"
                            );
                            off_until = Some(ms + 1000);
                        }
                        Ok(_) => {
                            std::thread::sleep(Duration::from_millis(500));
                            log::warn!("power: still running 0.5 s after the power-off write");
                        }
                        Err(e) => log::warn!("power: off failed: {e}"),
                    }
                    dirty = true;
                }
            }
        } }

        // What this round's input and actions opened (the tiles, the hold's screens, …) covers
        // the overlay now, before anything of it goes out: a listen the hub opened (`talk_out`)
        // or "I'm back"'s own (`talk.poll`) never starts under a cover (the review of the OTA
        // stack), and the microphone streams only while its overlay can be seen.
        cover!(now_ms);

        // The double press's window has passed: the single middle press acts now.
        if double.poll(now_ms) {
            if capture.sink() == Some(audio::Sink::Null) {
                capture.stop("single press");
            }
            if talk.open() || cc.open || !matches!(showing, Showing::Hub(_)) {
                log::info!("input: middle dropped (the screen changed under it)");
            } else if let Some((element, value)) = hub.shelf_choice() {
                // The shelf (#252): middle brings the pointed widget back, if it is still the
                // one pointed at when the press began (an update may have moved the pointer).
                if middle_on.take() != Some((element.clone(), value.clone())) {
                    log::info!("input: middle dropped (the shelf changed under it)");
                } else {
                    to_hub_event!(
                        HubEvent::Choose {
                            widget: shelf::SHELF_WIDGET.to_string(),
                            element,
                            value,
                            rev: None,
                        },
                        now_ms
                    );
                    dirty = true;
                }
            } else if hub.press(Button::Middle) {
                // A grid alone full screen: middle opens its pointed item, or goes back to the
                // grid (#222); the hub never sees it.
                log::info!(
                    "input: middle {} the grid's item",
                    if hub.opened().is_some() {
                        "opens"
                    } else {
                        "closes"
                    }
                );
                dirty = true;
            } else {
                to_hub!(Button::Middle, false, now_ms);
            }
        }
        // What the overlay said while the hub's messages were handled (listening again).
        for e in std::mem::take(&mut talk_out) {
            // Only while it still listens on a live link (a listen-start must never wait in
            // the outbox for a reconnect: nothing would capture it).
            if link == Link::Live && talk.talk().state == TalkState::Listening && talk.mine() {
                to_talk!(e, now_ms);
                dirty = true;
            } else {
                log::info!("NUM|talk|listen_again|dropped|link={link:?}");
            }
        }
        // The overlay's own timers: listening without speech closes, an error bubble closes, a
        // reply's clock runs (its parts, its end; design round 8).
        let was_open = talk.open();
        if let Some(e) = talk.poll(now_ms) {
            match &e {
                HubEvent::ListenEnd { .. } => log::info!(
                    "NUM|talk|listen_cap|ms={}; the listen ends as a press ends it",
                    ov::LISTEN_CAP_MS
                ),
                HubEvent::Talk {
                    answer: "shown", ..
                } => log::info!("talk: the reply was shown (its bar ran out)"),
                HubEvent::Talk { answer: "hold", .. } => log::info!("talk: the reply is held"),
                HubEvent::ListenStart { .. } => {
                    log::info!("talk: the link is back, it listens again (design round 8)")
                }
                _ => log::info!("talk: closes (no speech for {} s)", ov::SILENCE_MS / 1000),
            }
            to_talk!(e, now_ms);
        }
        if was_open != talk.open() {
            dirty = true;
        }
        // While it is open the screen stays lit.
        if talk.open() {
            idle.hold(now_ms);
        }
        // Voice: the capture for the hub runs while this device's overlay listens on a live link
        // and the hub has not said `stop`; else it stops, and a `listen-start` the hub never
        // took is forgotten (not sent again after a reconnect).
        handler! {
        if let Some(audio::Sink::Link(_)) = capture.sink() {
            let why = if link != Link::Live {
                Some("link")
            } else if capture_held {
                Some("stop")
            } else if talk.talk().state != TalkState::Listening || !talk.mine() {
                Some(talk.talk().state.name())
            } else {
                None
            };
            if let Some(why) = why {
                capture.stop(why);
                // The gate closes with the capture, whatever ended it (a `talk` from the hub
                // that changed the state sends nothing that would close it).
                net::audio_gate(false);
                if let Some(k) = listen_n.take() {
                    outbox.ack(k);
                }
            }
        }
        }
        // The hub's speech ends with its link, for a listen and for an update; else it plays.
        #[cfg(esp32s3)]
        let speaking = capture.speak(link == Link::Live, ota.updating());
        #[cfg(not(esp32s3))]
        let speaking = false;
        // While the microphone streams, Wi-Fi power save is off: the hub's ACKs come at once and
        // the socket's buffer drains (a stalled send ended the link in the playtest). While the
        // hub speaks too: its frames come as it sends them.
        let streaming = speaking || matches!(capture.sink(), Some(audio::Sink::Link(_)));
        if streaming != ps_off {
            ps_off = streaming;
            net::power_save(!streaming);
        }
        // A sender found the socket broken (a sealed frame that did not go out): close it.
        if let Some(n) = net.as_mut() {
            let g = n.generation();
            if let Some(who) = net::broken(g).filter(|_| n.current(g)) {
                n.abandon(now_us(), &format!("send-failed-{who}"));
                link_ended!(n, now_us(), Ending::Lost);
            }
        }

        // Idle: dim, off, and the panel's power and brightness.
        if let Some(p) = idle.update(now_ms) {
            log::info!(
                "NUM|idle|{p:?}|quiet_s={}|uptime_s={}",
                idle.quiet(now_ms) / 1000,
                (now - t_boot) / 1_000_000
            );
        }
        let lit = idle.lit(now_ms);
        handler! {
        if !lit && panel_awake {
            if let Some(m) = moving.take() {
                m.log("interrupted");
            }
            match screen.sleep() {
                Ok(()) => log::info!("idle: panel off"),
                Err(e) => log::warn!("idle: panel sleep failed: {e}"),
            }
            // "Update?" is seen again once lit (a waking press never answers it); so are "Went
            // back" and "Stopped" (a waking press never dismisses them).
            ota.question_unseen();
            ota.after_unseen();
            // The screen sleeps: the tiles close (it wakes on what was there before).
            if cc.open {
                log::info!("control: closes (screen off)");
                cc.close();
                cc.peek = None;
            }
            panel_awake = false;
            panel_level = 0;
        } else if lit && !panel_awake {
            let t0 = now_us();
            if let Err(e) = screen.wake() {
                log::warn!("idle: panel wake failed: {e}");
            }
            log::info!("NUM|idle|wake|sleep_out_us={}", now_us() - t0);
            // Waiting for the cable after an Update: "Plug me in" again at every wake.
            ota.question_woke(now_ms);
            panel_awake = true;
            waking = true;
            dirty = true;
            layouts.clear();
        }
        }
        if panel_awake && !waking {
            let level = idle.brightness(now_ms);
            if level != panel_level {
                if let Err(e) = screen.brightness(level) {
                    log::warn!("idle: brightness failed: {e}");
                }
                panel_level = level;
            }
        }

        match deferred.take() {
            Some(CcEffect::Forget) => forget_hub!("This shrimp"),
            Some(CcEffect::GoBack(_)) => {
                let back = go_back.take();
                match (back.as_ref(), net.as_mut()) {
                    (Some(b), Some(n))
                        if may_send(
                            link,
                            on_lifeline,
                            n,
                            keys.pin.is_some(),
                            Outgoing::UpdateRequest,
                        ) =>
                    {
                        let sent = n.send(&lifeline::request_json(&b.image));
                        log::info!(
                            "lifeline: update-request for the hub's {} (order {}) sent={sent}",
                            lifeline::plain_version(&b.version),
                            b.order
                        );
                    }
                    _ => log::warn!("lifeline: Yes, but the hub that offered its firmware is gone"),
                }
            }
            Some(CcEffect::Pair) => {
                plan.look();
                why = Why::Looking(fingerprint.clone());
                dirty = true;
                if let Some(n) = net.as_mut() {
                    if n.asks == Attempt::Plain && link != Link::Down {
                        n.abandon(now_us(), "pair-asked");
                        link_ended!(n, now_us(), Ending::Lost);
                    }
                    n.set_next(plan.next(), Some(0));
                }
            }
            _ => {}
        }

        // A wake (from dimmed or dark) shows all the dots again.
        let active = idle.power() == Power::Active;
        if active && !was_active {
            dots.wake(now_ms);
            dots_at = Some(now_ms);
        }
        was_active = active;

        // An OS screen: the tiles (or a detail, the confirm), "Keep holding", "Off".
        let view = presses.view(now_ms);
        if view != last_view {
            last_view = view;
            dirty = true;
        }
        let off_shows = power_at.is_some() || off_until.is_some() || view.is_some_and(|v| v.off);
        let keep_shows = view.and_then(|v| v.keep);
        let os_now = cc.open || off_shows || keep_shows.is_some();
        // Back from the tiles or the hold's screens: like a wake, the dots show again.
        if os_was && !os_now {
            dots.wake(now_ms);
            dots_at = Some(now_ms);
        }
        os_was = os_now;
        if os_now {
            if let Some(m) = moving.take() {
                m.log("interrupted");
            }
        }

        // The hand-over after a pairing: the overlay's shrimp rises over the celebration at
        // 3 s, says "Here I am." and sinks; then the scene (#147).
        handler! {
        if let Some(h) = handover {
            let t = h.talk(now_ms);
            if t != *hello.talk() {
                log::info!(
                    "pair: the hand-over: the shrimp {}",
                    if t.state == TalkState::Idle {
                        "sinks"
                    } else {
                        "rises: Here I am."
                    }
                );
                hello.hub(t, now_ms, &FontMeasure);
                hello_at = Some(now_ms);
                dirty = true;
            }
            if h.done(now_ms) {
                handover = None;
                dirty = true;
            }
        }
        }

        // What should be on screen (#147): the splash until the hub's scene is there and the
        // splash has been up `MIN_MS`; the celebration and the hand-over after a pairing; the
        // hub's last scene while it is away (the strip after 3 s), the sleeping card after two
        // minutes.
        let live = link == Link::Live && hub.welcomed && hub.scene.is_some();
        let down_us = t_down.map_or(0, |d| now - d);
        // The update's screen, built again only when what it says changed (`Ota::refresh`).
        {
            let (usb, battery) = update_power;
            let fill = match (&side, view.and_then(|v| v.fill)) {
                (Some(Side::Update(c)), Some(f)) => Some((*c, f)),
                _ => None,
            };
            let around = ota::Around {
                usb,
                battery,
                live: link == Link::Live,
                hub: keys.pin.as_ref().map_or("your hub", |p| p.name.as_str()),
                fill,
            };
            if ota.refresh(now_ms, &around) {
                dirty = true;
            }
        }
        let update_shows = ota.view().map(|(_, g)| g).filter(|_| {
            ota.updating()
                || matches!(
                    first,
                    Some(shrimp_core::screen::Layer::Question | shrimp_core::screen::Layer::After)
                )
        });
        // The tailnet's login code, over whatever the link does: the owner turned it on to sign
        // in, and away from the hub's network nothing else can show.
        let login = keys.pin.is_some()
            && net
                .as_ref()
                .and_then(|n| n.tailnet_qr())
                .is_some_and(|q| login_away.as_ref() != Some(q));
        let want = handler! { if let Some(asked) = safe_card {
            Showing::Safe(asked)
        } else if let Some(g) = update_shows {
            Showing::Updating(g)
        } else if handover.is_some() {
            Showing::Handover
        } else if login {
            Showing::Login
        } else if live {
            let from_card = matches!(showing, Showing::Boot | Showing::Connected)
                || (matches!(showing, Showing::NoHub(_)) && showing.splash());
            // "Connected" fills the splash up to `MIN_MS`, and is drawn at least once (the
            // first pane grows over it), unless the panel is dark.
            let drawn = showing == Showing::Connected && (connected_drawn || !panel_awake);
            if from_card && (now - splash_since < splash::MIN_MS * 1000 || !drawn) {
                Showing::Connected
            } else {
                Showing::Hub(None)
            }
        } else if hub.scene.is_some() && !why.refused() && down_us < splash::ASLEEP_MS * 1000 {
            // The hub was there: its last scene stays (time values keep ticking); after the
            // grace, the strip says "Reconnecting". A refusal (unpaired) takes the screen at once.
            if down_us < GRACE_US {
                Showing::Hub(None)
            } else {
                Showing::Hub(Some(why.clone()))
            }
        } else {
            Showing::NoHub(why.clone())
        } };
        if want != showing {
            layouts.clear();
            log::info!("screen: {:?} -> {:?}", showing, want);
            if want == Showing::Connected {
                connected_drawn = false;
            }
            if want == Showing::Login {
                // The person has to scan it: a dimmed or dark screen wakes.
                idle.news(News::Attention, now_ms);
            }
            showing = want;
            dirty = true;
        }
        // The splash's moment for what shows: the title card, a pairing screen.
        let pinned_name = keys.pin.as_ref().map(|p| screens::name_of(&p.name));
        // The update's screen is cloned into the moment only when its number moved.
        let same_update = matches!(showing, Showing::Updating(g) if moment_gen == Some(g) && moment_now.is_some());
        moment_gen = match showing {
            Showing::Updating(g) => Some(g),
            _ => None,
        };
        let moment = handler! { if same_update {
            None
        } else {
            match &showing {
                Showing::Boot => Some(Moment::Card(Card::Boot)),
                Showing::Safe(asked) => Some(Moment::Card(Card::Safe { asked: *asked })),
                // A boot that follows an update names the firmware (round 10, `update::after`).
                Showing::Connected => Some(Moment::Card(Card::Connected(
                    ota.splash_version().map(String::from),
                ))),
                Showing::Updating(_) => ota.view().map(|(c, _)| Moment::Card(c.clone())),
                Showing::Handover => Some(Moment::Pair(splash::Pair::Paired(
                    pinned_name.clone().unwrap_or_else(|| "your hub".into()),
                ))),
                Showing::Login => net
                    .as_ref()
                    .and_then(|n| n.tailnet_qr())
                    .map(|q| Moment::Pair(splash::Pair::Large(q.clone()))),
                Showing::NoHub(w) => {
                    // Two minutes without the hub: the sleeping card, "No hub since HH:MM" when the
                    // device knows its zone; while a connection is under way, the splash connects.
                    let asleep =
                        (down_us >= splash::ASLEEP_MS * 1000 && link == Link::Down).then(|| {
                            utc_offset.and_then(|z| {
                                clock
                                    .now()
                                    .map(|t| shrimp_core::time::clock_text(t - down_us / 1000, z))
                            })
                        });
                    let ctx = Ctx {
                        hub: pinned_name.as_deref(),
                        failures: plan.failures(),
                        qr: pair_qr.as_ref(),
                        large: qr_large,
                        asleep,
                    };
                    Some(screens::moment(w, &ctx)).filter(|m| !matches!(m, Moment::Plain(_)))
                }
                Showing::Hub(_) => None,
            }
        } };
        if !same_update && moment != moment_now {
            // A new run of title cards (from the scene, the sleeping card, a pairing screen):
            // "Connected" is held until it has been up `MIN_MS`.
            let carded = |m: &Option<Moment>| {
                matches!(
                    m,
                    Some(Moment::Card(
                        Card::Boot | Card::Wifi | Card::Connecting(_) | Card::Connected(_)
                    ))
                )
            };
            if carded(&moment) && !carded(&moment_now) {
                splash_since = now;
            }
            log::info!(
                "screen: splash {}",
                moment.as_ref().map_or("off", screens::moment_name)
            );
            moment_now = moment;
            splash_drawn = None;
            dirty = true;
        }

        let hub_shown = !target.panes.iter().any(|p| p.widget.starts_with('~'));
        // While the shrimp overlay shows, the hub's scene underneath changes as a cut (the
        // playtest: the brain replies, then puts a widget up: it must appear behind the bubble).
        // A move under the overlay ran about 10 ms a frame slower on the board and fell back to
        // crisp (#123), so no move: the new scene is drawn at rest under the dim, one redraw,
        // changes within `CUT_COALESCE_MS` of each other in one; a widget that changes in place
        // is redrawn as it is. Moves start again once the shrimp has sunk.
        let under_overlay = talk.shows(now_ms) && showing == Showing::Hub(None) && hub_shown;
        // The frame at rest for what should be on screen.
        let next = match &showing {
            Showing::Hub(None) if under_overlay => {
                let newest = hub.frame.clone().unwrap_or_else(empty_frame);
                if newest == target {
                    cut_at = None;
                    target.clone()
                } else if now_ms >= *cut_at.get_or_insert(now_ms + CUT_COALESCE_MS) {
                    cut_at = None;
                    newest
                } else {
                    target.clone()
                }
            }
            // The splash's moments: no panes; the card is drawn under them.
            _ if moment_now.is_some() => empty_frame(),
            Showing::NoHub(w) => locals.no_hub(w).frame.clone(),
            // After an update, "Updated to 0.3.0" for 6 s at the bottom edge (round 10,
            // `update::after`): on a lit panel, over the hub's scene with the shelf, never over
            // the tiles, a preview, a listen or a peek of the hub's own (it waits for them).
            Showing::Hub(None)
                if panel_awake
                    && idle.lit(now_ms)
                    && !cc.open
                    && preview.is_none()
                    && !talk.open()
                    && hub.scene.as_ref().is_some_and(|s| s.peek.is_none())
                    && ota.strip(now_ms).is_some() =>
            {
                if let Some((back, version)) = ota.strip(now_ms) {
                    let version = version.to_string();
                    locals.updated(back, &version);
                }
                ota.strip_seen(now_ms);
                with_strip(&hub, after::STRIP).unwrap_or_else(empty_frame)
            }
            Showing::Hub(None) => hub.frame.clone().unwrap_or_else(empty_frame),
            Showing::Hub(Some(w)) => {
                locals.link(w, pinned_name.as_deref());
                with_strip(&hub, screens::LINK).unwrap_or_else(empty_frame)
            }
            _ => empty_frame(),
        };
        // Asleep, waking or a preview: nothing moves, the next draw is the rest frame.
        let can_move = panel_awake && !waking && preview.is_none();
        let start = Start {
            now,
            fps: tune.fps,
            slow_fps: tune.slow_fps,
            speed: settings.speed,
            ease: settings.ease,
            scope: settings.morph.scope(),
            floor: tune.floor,
            budget_us: settings.budget as i64 * 1000,
            clock: clock.now().unwrap_or(0),
        };
        if !under_overlay {
            cut_at = None;
        }
        if under_overlay != cuts_under {
            cuts_under = under_overlay;
            log::info!(
                "talk: the scene {} under the overlay",
                if under_overlay {
                    "changes as a cut"
                } else {
                    "moves again"
                }
            );
        }
        if next != target {
            // Between two pictures of the hub (the strip included) the panes move; to and from
            // the device's own screens it cuts.
            let hub_to_hub = matches!(showing, Showing::Hub(_))
                && !target.panes.iter().any(|p| {
                    p.widget.starts_with('~')
                        && p.widget != screens::LINK
                        && p.widget != after::STRIP
                });
            let old = moving.take();
            // What the morphing panes show now: the new move starts them from there.
            let snapshot = old.as_ref().and_then(|m| m.snapshot(&on_screen));
            if let Some(m) = &old {
                m.log("interrupted");
            }
            drop(old);
            // From the splash or the empty state to nothing: a cut (no move of no panes).
            let to_nothing = on_screen.panes.is_empty() && next.panes.is_empty();
            if under_overlay {
                log::info!(
                    "NUM|talk|scene_cut|panes={}|talk={}",
                    next.panes.len(),
                    talk.talk().state.name()
                );
                cut_due_log = true;
            }
            if hub_to_hub && can_move && !os_now && !os_shown && !to_nothing && !under_overlay {
                let kept = hub.take_kept();
                let shown = Shown {
                    hub: &hub,
                    locals: &locals,
                };
                moving = Move::new(
                    on_screen.clone(),
                    next.clone(),
                    kept,
                    snapshot,
                    &start,
                    &shown,
                )
                .map(Box::new);
                if let Some(m) = &moving {
                    moves += 1;
                    morphs += m.morph.is_some() as u32;
                    // The first pane grows over the splash, or over the empty state's shrimp,
                    // which stand still under it (#147).
                    under = under_now.clone().filter(|_| on_screen.panes.is_empty());
                }
            }
            if !panel_awake || preview.is_some() {
                // Nothing is drawn while dark or previewing: the panel's picture is redrawn in
                // full afterwards, so widgets the hub forgot meanwhile need not stay drawable.
                on_screen = next.clone();
                hub.settled_rows(&on_screen, None);
            }
            target = next;
            t_still = now_ms;
            dirty = true;
        } else if hub.changed()
            && !hub.focused_rows()
            && can_move
            && !under_overlay
            && !os_now
            && !os_shown
            && settings.morph.scope().is_some()
            && matches!(showing, Showing::Hub(_))
        {
            // A widget on screen changed without a new scene: its content morphs in place (or,
            // mid-move, the move starts again from what is on screen with the new content).
            let kept = hub.take_kept();
            let on = |f: &Frame| f.panes.iter().any(|p| kept.contains_key(&p.widget));
            if on(&target) || on(&on_screen) {
                let old = moving.take();
                let snapshot = old.as_ref().and_then(|m| m.snapshot(&on_screen));
                if let Some(m) = &old {
                    m.log("interrupted");
                }
                let shown = Shown {
                    hub: &hub,
                    locals: &locals,
                };
                moving = if old.is_some() {
                    Move::new(
                        on_screen.clone(),
                        target.clone(),
                        kept,
                        snapshot,
                        &start,
                        &shown,
                    )
                } else {
                    Move::in_place(target.clone(), kept, None, &start, &shown)
                }
                .map(Box::new);
                if moving.is_some() {
                    moves += 1;
                    morphs += 1;
                    in_place += old.is_none() as u32;
                }
            }
        }
        // Changes no move took are drawn as they are.
        let _ = hub.take_kept();

        if os_now && cc.open && battery.as_ref().is_none_or(|(_, t)| now_ms - t >= 5000) {
            let first = battery.is_none();
            battery = pmic.battery().ok().map(|b| (b, now_ms));
            if first {
                let st = cc_status!();
                let (name, state, _) = control::line(control::Tile::Hub, &st);
                log::info!(
                    "control: shows battery={:?} charging={} bright={} clear={}/{} hub=\"{name} · {state}\" bars={}",
                    st.percent,
                    st.charging,
                    st.bright,
                    st.clearable,
                    st.shown,
                    st.bars
                );
            }
        }
        if os_now && cc.open {
            let time =
                utc_offset.and_then(|z| clock.now().map(|t| shrimp_core::time::clock_text(t, z)));
            if time != tiles_clock {
                tiles_clock = time;
                dirty = true;
            }
        }
        handler! { if os_now && panel_awake && preview.is_none() && dirty {
            let t0 = now_us();
            let hub_now = clock.now().unwrap_or(0);
            let st = cc_status!();
            let (kind, mut list) = if off_shows {
                ("off", control::finish(control::off(&FontMeasure)))
            } else if let Some(p) = keep_shows {
                (
                    "keep",
                    control::finish(control::keep_holding(p, &FontMeasure)),
                )
            } else if let Some(o) = cc.older.as_ref().filter(|_| cc.page == Page::Older) {
                // "Older hub" (design round 10, H1): a card, the pill under the right button.
                (
                    "older",
                    splash::card(&Card::Older(splash::HubOlder::of(o)), &FontMeasure),
                )
            } else if cc.page.asks() || cc.older_open() {
                let confirm_frame = if cc.page == Page::Confirm {
                    confirm_frame.clone()
                } else {
                    let w = locals.question(&cc, st.hub.as_deref().unwrap_or("your hub"));
                    control::confirm_frame_of(w)
                };
                let shown = Shown {
                    hub: &hub,
                    locals: &locals,
                };
                let mut l = compose_cached(
                    &confirm_frame,
                    &|id| shown.widget(id),
                    &|_| None,
                    hub_now,
                    &FontMeasure,
                    &mut layouts,
                );
                if let (Some(Side::Confirm(c)), Some(v)) = (&side, view) {
                    if let (Some(p), Some(i)) = (v.fill, v.button.option()) {
                        let w = locals.asked(cc.page);
                        control::push_option_fill(
                            &mut l,
                            &confirm_frame,
                            w,
                            c.element,
                            i as u8,
                            p,
                            hub_now,
                            &FontMeasure,
                            &mut layouts,
                        );
                    }
                }
                ("confirm", l)
            } else {
                let pk = cc.peek.as_ref().and_then(|id| hub.widget(id)).map(|w| {
                    let surface = w.surface.unwrap_or(match w.status {
                        WidgetStatus::NeedsYou => Surface::Orange,
                        WidgetStatus::Notice => Surface::White,
                        _ => Surface::Black,
                    });
                    (control::peek_frame(&w.id, surface), w)
                });
                let l = control::compose(
                    &cc,
                    &st,
                    pk.as_ref().map(|(f, w)| (f, *w)),
                    hub_now,
                    &FontMeasure,
                    &mut layouts,
                );
                ("tiles", l)
            };
            if let Some(v) = view.filter(|_| matches!(kind, "tiles" | "confirm" | "older")) {
                if let Some(m) = v.mark {
                    control::push_mark(&mut list, v.button, m, hold_in_tiles);
                }
            }
            let t1 = now_us();
            let d = screen.show(list, Filter::Bilinear, false, false)?;
            let t2 = now_us();
            let woke_now = waking;
            if waking {
                waking = false;
                if let Err(e) = screen.display_on() {
                    log::warn!("idle: display on failed: {e}");
                }
                idle.shown(ms_now());
            }
            // The trust question is on the panel: seen now, or once the fade up of a screen
            // that was dark is over. Its guard counts from there (`Control::question_seen`).
            if kind == "confirm" && cc.guarded() && cc.seen.is_none() {
                // One "visible since" with the overlay (`Idle::visible_from`).
                let at = if woke_now {
                    idle.visible_from(ms_now())
                } else {
                    ms_now()
                };
                cc.question_seen(at);
                log::info!("control: {:?} is seen from {at} ms", cc.page);
            }
            os_shown = true;
            dirty = false;
            os_frames += 1;
            log::info!(
                "NUM|os_frame|{kind}|draw_us={}|compose_us={}|render_us={}|strips={}|rows={}|mark={}",
                t2 - t0,
                t1 - t0,
                d.render_us,
                d.strips,
                d.rows,
                view.is_some_and(|v| v.mark.is_some() || v.fill.is_some())
            );
        } Ok::<(), anyhow::Error>(()) }?;

        row_cover!(now_ms, moving.is_some(), &target);
        let ticked = tick_at.is_some_and(|t| now >= t);
        let dots_due = dots_at.is_some_and(|t| now_ms >= t);
        let talk_due = talk_at.is_some_and(|t| now_ms >= t);
        let frame_due = moving.as_ref().is_some_and(|m| now >= m.next_at());
        let hello_due = hello_at.is_some_and(|t| now_ms >= t);
        let empty_due = empty_at.is_some_and(|t| now_ms >= t);
        let draw = if os_now || !panel_awake || preview.is_some() {
            false
        } else if moving.is_some() {
            frame_due
        } else {
            dirty || ticked || dots_due || talk_due || level_due || hello_due || empty_due
        };
        // The dots draw over the hub's own picture in focus (not over the "No hub" strip).
        let dots_on: Option<SceneDots> = matches!(showing, Showing::Hub(None))
            .then(|| hub.scene.as_ref().and_then(|s| s.dots.clone()))
            .flatten();
        handler! { if draw {
            let dirty_before = dirty;
            let t0 = now_us();
            let hub_now = clock.now().unwrap_or(0);
            let (frame, k) = match moving.as_mut() {
                Some(m) => m.frame(t0),
                None => (target.clone(), None),
            };
            let last = k.is_none();
            let in_motion = !last;
            if last && moving.is_some() {
                row_cover!(t0 / 1000, false, &frame);
            }
            let mut page = rows.compose(&hub, &frame);
            let shown = Shown {
                hub: &hub,
                locals: &locals,
            };
            let list = match (moving.as_deref_mut(), k) {
                (
                    Some(Move {
                        morph: Some(morph),
                        before,
                        ..
                    }),
                    Some(k),
                ) => {
                    let mut list = screen.spare();
                    let before = Before {
                        kept: before,
                        now: &shown,
                    };
                    morph.compose_into(
                        &mut list,
                        &frame,
                        k,
                        hub_now,
                        &before,
                        &shown,
                        &FontMeasure,
                        &mut layouts,
                    );
                    if let Some(d) = &dots_on {
                        let s = dots::surface_under(&frame);
                        dots.push(&mut list, d, s, settings.dots, t0 / 1000);
                    }
                    // The scene keeps playing under the overlay, dimmed.
                    if talk.shows(t0 / 1000) {
                        ov::dim(&mut list);
                        talk.push(&mut list, t0 / 1000);
                    }
                    list
                }
                _ => {
                    let mut l = if let Some(page) = &mut page {
                        std::mem::take(&mut page.display)
                    } else {
                        compose_cached(
                            &frame,
                            &|id| shown.widget(id),
                            &|id| shown.answer(id),
                            hub_now,
                            &FontMeasure,
                            &mut layouts,
                        )
                    };
                    if let Some(d) = &dots_on {
                        let s = dots::surface_under(&frame);
                        dots.push(&mut l, d, s, settings.dots, t0 / 1000);
                    }
                    if talk.shows(t0 / 1000) {
                        ov::dim(&mut l);
                        talk.push(&mut l, t0 / 1000);
                    }
                    // A hold under way: the mark, and the option filling on the ask.
                    if let Some(v) = view {
                        if let (Some(Side::Ask(c)), Some(p), Some(i)) =
                            (&side, v.fill, v.button.option())
                        {
                            if let Some(w) = hub.widget(&c.widget) {
                                control::push_option_fill(
                                    &mut l,
                                    &frame,
                                    w,
                                    c.element,
                                    i as u8,
                                    p,
                                    hub_now,
                                    &FontMeasure,
                                    &mut layouts,
                                );
                            }
                        }
                        // Putting away: its byline's time says the hold's word ("Dismiss" or
                        // "Hide"), and the mark carries its glyph (the check, the arrow down).
                        let put = match &side {
                            Some(Side::PutAway(id, how)) if v.mark.is_some() => {
                                if let Some(w) = hub.widget(id) {
                                    control::push_hold_word(
                                        &mut l,
                                        &frame,
                                        w,
                                        how.word(),
                                        hub_now,
                                        &FontMeasure,
                                        &mut layouts,
                                    );
                                }
                                Some(*how)
                            }
                            _ => None,
                        };
                        // On the way to the shelf (#252) the mark carries the shelf's glyph.
                        // Where nothing is looked at, the word "Shelf" stands beside it.
                        if let Some(m) = v.mark {
                            match (
                                shelf::mark_glyph(v.shelf, put),
                                shelf::mark_word(v.shelf, put),
                            ) {
                                (Some(g), Some(word)) => control::push_mark_word(
                                    &mut l,
                                    v.button,
                                    m,
                                    g,
                                    word,
                                    &FontMeasure,
                                ),
                                (Some(g), None) => control::push_mark_glyph(&mut l, v.button, m, g),
                                (None, _) => control::push_mark(&mut l, v.button, m, false),
                            }
                        }
                    }
                    // A finger on a live option (#145): it shows pressed (filled, the other
                    // dimmed: the hold's picture at once) until the finger lifts or slides.
                    if let Some((c, i)) = &touch_fill {
                        if let Some(w) = hub.widget(&c.widget) {
                            control::push_option_fill(
                                &mut l,
                                &frame,
                                w,
                                c.element,
                                c.options[*i].0,
                                1.0,
                                hub_now,
                                &FontMeasure,
                                &mut layouts,
                            );
                        }
                    }
                    l
                }
            };
            // The device's own moments (#147): a move that left the splash or the empty state
            // draws it under its panes; at rest the splash is its own list (the frame has no
            // panes), and a scene with no pane at all is the empty state's shrimp.
            let mut list = list;
            if in_motion {
                if let Some(u) = &under {
                    splash::insert_under(&mut list, u);
                }
            } else if let Some(mo) = &moment_now {
                connected_drawn = matches!(mo, Moment::Card(Card::Connected(_)));
                let body = splash_drawn
                    .get_or_insert_with(|| screens::moment_list(mo))
                    .clone();
                under_now = Some(body.cmds[2..body.cmds.len() - 1].to_vec());
                empty_at = None;
                list = body;
                if showing == Showing::Handover && hello.shows(t0 / 1000) {
                    ov::dim(&mut list);
                    hello.push(&mut list, t0 / 1000);
                }
                // "Update?" fills its pill itself (`splash::Ask::fill`): no mark over it.
                if let Some(m) = view
                    .and_then(|v| v.mark.map(|m| (v.button, m)))
                    .filter(|_| !matches!(side, Some(Side::Update(_))))
                {
                    control::push_mark(&mut list, m.0, m.1, false);
                }
            } else if matches!(showing, Showing::Hub(None)) && frame.panes.is_empty() {
                let since = t0 / 1000 - t_boot / 1000;
                let mut u = DisplayList::default();
                splash::push_empty(&mut u, splash::empty_step(since));
                splash::insert_under(&mut list, &u.cmds);
                under_now = Some(u.cmds);
                empty_at = Some(t_boot / 1000 + splash::empty_next_at(since));
            } else {
                under_now = None;
                empty_at = None;
            }
            let t1 = now_us();
            let filter = if in_motion && tune.nearest {
                Filter::Nearest
            } else {
                Filter::Bilinear
            };
            let faint_out = in_motion && moving.as_ref().is_some_and(|m| m.moving());
            let d = screen.show(list, filter, in_motion && tune.paced, faint_out)?;
            let t2 = now_us();
            let woke_drawn = waking;
            if waking {
                // Drawn while the display was off: show it, then fade up.
                waking = false;
                if let Err(e) = screen.display_on() {
                    log::warn!("idle: display on failed: {e}");
                }
                // The fade up starts now that the scene is on the panel (not at the press); the
                // overlay counts as on screen once it is over (`Idle::visible_from`).
                idle.shown(ms_now());
                talk.visible_from(idle.visible_from(ms_now()));
                log::info!("NUM|idle|shown|draw_us={}", t2 - t0);
            }
            // "Update?" is on the panel: seen now, or once the fade up of a dark screen is over.
            // Its guard counts from there, as the trust question's does.
            if matches!(showing, Showing::Updating(_)) && ota.question_shown() {
                let at = if woke_drawn {
                    idle.visible_from(ms_now())
                } else {
                    ms_now()
                };
                ota.question_seen(at);
            }
            // "Went back" / "Stopped" the same: its guard counts from when it is seen.
            if matches!(showing, Showing::Updating(_)) && ota.after_shown() {
                let at = if woke_drawn {
                    idle.visible_from(ms_now())
                } else {
                    ms_now()
                };
                ota.after_seen(at);
            }
            if let Some(v) = view.filter(|_| !in_motion) {
                log::info!(
                    "NUM|hold_frame|{}|mark={}|fill={}|draw_us={}|render_us={}|strips={}|rows={}",
                    v.button.name(),
                    v.mark.map_or(-1, |m| (m * 100.0) as i32),
                    v.fill.map_or(-1, |m| (m * 100.0) as i32),
                    t2 - t0,
                    d.render_us,
                    d.strips,
                    d.rows
                );
            }
            on_screen = frame;
            if in_motion {
                t_still = t0 / 1000;
            }
            // Touch latency (#145): from the contact and from the gesture to this frame.
            if let Some((c, g, what)) = touch_lat.take() {
                log::info!(
                    "NUM|touch|frame|{what}|contact_to_frame_ms={}|gesture_to_frame_ms={}|in_motion={in_motion}",
                    (t2 - c) / 1000,
                    (t2 - g) / 1000
                );
            }
            os_shown = false;
            redraws += 1;
            talk_at = talk.next_at(t0 / 1000);
            hello_at = [
                hello.next_at(t0 / 1000),
                handover.and_then(|h| h.next_at(t0 / 1000)),
            ]
            .into_iter()
            .flatten()
            .min();
            let level_drawn = std::mem::take(&mut level_due);
            if let Some(m) = moving.as_mut() {
                m.drawn(t0, t2 - t0, t1 - t0, d.render_us);
                if last {
                    under = None;
                    m.log("done");
                    crisp_fallbacks += m.crisp_at.is_some() as u32;
                    moving_fallbacks += m.moving_at.is_some() as u32;
                    moving = None;
                }
            }
            let rest = moving.is_none();
            if rest {
                dirty = false;
                // Screen::show waited for the last strip. A wake's guard
                // starts after its fade. Identical redraws retain their age.
                if let Some(page) = page {
                    page.present(&mut hub, &on_screen, idle.visible_from(ms_now()));
                } else {
                    hub.settled_rows(&on_screen, None);
                }
                tick_at = match &showing {
                    Showing::Hub(_) => hub.next_change(hub_now).and_then(|at| clock.local_us(at)),
                    _ => None,
                };
                dots_at = dots_on
                    .as_ref()
                    .and_then(|_| dots.next_change(settings.dots, t0 / 1000));
            }
            if std::mem::take(&mut cut_due_log) {
                // A scene change under the overlay (compare #138's overlay frames and the
                // full-scene redraw of the dim, 42 ms).
                log::info!(
                    "NUM|talk_frame|scene_cut|compose_us={}|render_us={}|draw_us={}|strips={}|rows={}",
                    t1 - t0,
                    d.render_us,
                    d.total_us,
                    d.strips,
                    d.rows
                );
            }
            if let Some(rx_t) = pending_rx.take() {
                log::info!(
                    "NUM|msg_to_flush_us|{}|compose_us={}|render_us={}|draw_us={}|strips={}|rows={}|moving={}",
                    t2 - rx_t,
                    t1 - t0,
                    d.render_us,
                    d.total_us,
                    d.strips,
                    d.rows,
                    in_motion
                );
            } else if ticked && rest {
                ticks += 1;
                if d.total_us > tick_max.0 {
                    tick_max = (d.total_us, d.strips, d.rows);
                }
            } else if rest
                && (talk_due || level_drawn)
                && !ticked
                && !dirty_before
                && view.is_none()
            {
                log::info!(
                    "NUM|talk_frame|{}|up={}|level={}|compose_us={}|render_us={}|draw_us={}|strips={}|rows={}",
                    talk.talk().state.name(),
                    (talk.up(t0 / 1000) * 100.0) as i32,
                    level_drawn,
                    t1 - t0,
                    d.render_us,
                    d.total_us,
                    d.strips,
                    d.rows
                );
            } else if rest && empty_due && !ticked && !dirty_before && view.is_none() {
                // The empty state's step: two boxes of 40 redrawn, nothing else (#147).
                log::info!(
                    "NUM|empty_frame|compose_us={}|render_us={}|draw_us={}|strips={}|rows={}",
                    t1 - t0,
                    d.render_us,
                    d.total_us,
                    d.strips,
                    d.rows
                );
            } else if rest && dots_due && !ticked && !dirty_before && view.is_none() {
                log::info!(
                    "NUM|dots_frame|compose_us={}|render_us={}|draw_us={}|strips={}|rows={}",
                    t1 - t0,
                    d.render_us,
                    d.total_us,
                    d.strips,
                    d.rows
                );
            } else if rest && !ticked && view.is_none() {
                log::info!(
                    "NUM|redraw|compose_us={}|render_us={}|draw_us={}|strips={}",
                    t1 - t0,
                    d.render_us,
                    d.total_us,
                    d.strips
                );
            }
        } Ok::<(), anyhow::Error>(()) }?;

        // An update is written and checked and `done` went out: "Restarting" is drawn (above),
        // the link closes cleanly (the hub's echo of the close says `done` arrived before it),
        // then the restart into the new image.
        if ota.restart_due() {
            let clean = net
                .as_mut()
                .is_some_and(|n| n.close_clean(RESTART_CLOSE_MS));
            log::info!(
                "NUM|ota|restart|closed_clean={clean}|since_boot_ms={}",
                now_us() / 1000
            );
            boot::restart();
        }

        // The tailnet starts and stops with a boot. The answer went out first; the hub's echo of
        // the close says it arrived.
        if tailnet_restart {
            let clean = net
                .as_mut()
                .is_some_and(|n| n.close_clean(RESTART_CLOSE_MS));
            log::info!("NUM|tailnet|restart|closed_clean={clean}");
            boot::restart();
        }

        if now - t_battery >= BATTERY_US {
            t_battery = now;
            match pmic.battery() {
                Ok(b) => log::info!(
                    "NUM|battery|uptime_s={}|{}|idle={:?}",
                    (now - t_boot) / 1_000_000,
                    b.fields(),
                    idle.power()
                ),
                Err(e) => log::warn!("pmic: battery not readable ({e})"),
            }
        }

        handler! {
        if now - t_steady >= STEADY_US {
            t_steady = now;
            let (free, min) = heap();
            log::info!(
                "NUM|steady|uptime_s={}|free={free}|min_free={min}|link={link:?}|wifi={}|clock={:?}|widgets={}|msgs={msgs}|redraws={redraws}|ticks={ticks}|tick_max_us={}|tick_max_strips={}|tick_max_rows={}|moves={moves}|morphs={morphs}|in_place={in_place}|crisp_fallbacks={crisp_fallbacks}|moving_fallbacks={moving_fallbacks}|presses={presses_n}|os_frames={os_frames}|cc={}|talk={}|capture={}|events_sent={sent_events}|acks={acks}|pending={}",
                (now - t_boot) / 1_000_000,
                net.as_ref().is_some_and(|n| n.wifi_up()),
                clock.source,
                hub.widgets.len(),
                tick_max.0,
                tick_max.1,
                tick_max.2,
                cc.open,
                talk.talk().state.name(),
                capture.sink().map_or("off", |k| k.name()),
                outbox.pending().len()
            );
            tick_max = (0, 0, 0);
        }
        }
    }
}
