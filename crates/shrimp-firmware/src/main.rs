//! ShrimpOS on the ESP32-C6-Touch-AMOLED-2.16: joins Wi-Fi, connects to the hub, and draws the
//! hub's scenes at rest with the Rust core (`shrimp-core`). One loop on the main task: network
//! events arrive over a channel, a batch of them leads to at most one redraw, and a time value
//! on screen redraws once a second.
//!
//! Screens: boot (orange, the shrimp, the version) until the hub's first scene, "no hub" while
//! the link is down ("not paired", "sign-in failed" or "other hub" when the sign-in is refused),
//! the hub's scene otherwise.
//!
//! The sign-in (ADR 0009): the board's Ed25519 key lives in NVS ([`keys`]); every connection
//! signs the hub's `challenge`. The first hub that lets the board in is the one it signs for
//! from then on; holding KEY for 3 s at boot or the serial command `forget-hub` ([`console`])
//! forgets it. Numbers go to the log on lines starting with
//! `NUM|` (see docs/agents/firmware.md).

mod console;
mod hub;
mod keys;
mod net;
mod panel;
mod pmic;
mod screen;
mod screens;

use std::sync::mpsc;
use std::time::Duration;

use esp_idf_svc::{
    eventloop::EspSystemEventLoop,
    hal::{i2c, peripherals::Peripherals, units::Hertz},
    nvs::EspDefaultNvsPartition,
    sys,
};
use shrimp_core::display::{compose, DisplayList};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::Frame;
use shrimp_core::protocol::{Hello, HubMessage, PROTOCOL_VERSION};
use shrimp_core::sign_in::{decode_challenge, to_base64url, HubId};
use shrimp_core::widget::Widget;

use hub::{Effect, Hub};
use screens::{Local, Why};

/// The firmware's version and the commit it was built from.
const VERSION: &str = env!("CARGO_PKG_VERSION");
const BUILD: &str = env!("SHRIMP_BUILD");
/// The device id in `hello`: a name, not a serial number (the key identifies the board).
const DEVICE: &str = "shrimp-c6";
/// QSPI clock: Waveshare's demo value (80 MHz is untested with eyes on the screen).
const PCLK_HZ: u32 = 40_000_000;
/// Keep the hub's last picture this long after the link drops before "no hub" (a hub restart
/// takes about a second).
const GRACE_US: i64 = 3_000_000;
/// After the socket opens, say in the log once if no `challenge` came within this long (no
/// challenge, no `hello`: the hub closes the connection after its own 5 s).
const CHALLENGE_WAIT_US: i64 = 3_000_000;
/// KEY (GPIO 10, low when pressed) held this long at boot forgets the hub.
const KEY_GPIO: i32 = 10;
const FORGET_HOLD_US: i64 = 3_000_000;
/// Show the boot screen at least this long.
const BOOT_MIN_US: i64 = 1_500_000;
/// Heap and link state in the log this often.
const STEADY_US: i64 = 60_000_000;

pub fn now_us() -> i64 {
    unsafe { sys::esp_timer_get_time() }
}

fn heap() -> (u32, u32) {
    unsafe {
        (
            sys::esp_get_free_heap_size(),
            sys::esp_get_minimum_free_heap_size(),
        )
    }
}

fn log_heap(tag: &str) {
    let (free, min) = heap();
    log::info!("NUM|heap|{tag}|free={free}|min_free={min}");
}

/// What the network does, as the main loop sees it (times in µs since boot).
pub enum Event {
    /// Wi-Fi came up (has an address) or went down.
    Wifi(bool, i64),
    /// The WebSocket of client `.0` opened / closed.
    Open(u32, i64),
    Closed(u32, i64),
    /// A text frame from client `.0`.
    Text(u32, i64, String),
    /// Serial command `forget-hub`.
    ForgetHub,
    /// Serial command `key`: print the key line again.
    PrintKey,
}

/// What is on screen.
#[derive(Clone, Debug, PartialEq)]
enum Showing {
    Boot,
    NoHub(Why),
    Hub,
}

/// Where the connection to the hub is.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Link {
    Down,
    /// Socket open, waiting for the hub's `challenge` since this time.
    Challenge(i64),
    /// `hello` sent, waiting for `welcome`.
    Hello,
    Live,
}

/// A signed `hello`: the public key and the signature, unpadded base64url.
fn hello_json(key: &str, sig: &str) -> String {
    let firmware = format!("{VERSION}+{BUILD}");
    let mut h = Hello::new(DEVICE, &firmware);
    // Buttons yes (wired in #35), touch not yet.
    h.touch = false;
    h.key = Some(key);
    h.sig = Some(sig);
    h.to_json()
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

/// Whether KEY is held for 3 s from boot (the boot screen stays meanwhile). Raw GPIO calls, and
/// the pin is reset afterwards, so the button code can take it as usual.
fn key_held_at_boot() -> bool {
    let pressed = || unsafe { sys::gpio_get_level(KEY_GPIO) } == 0;
    unsafe {
        sys::gpio_set_direction(KEY_GPIO, sys::gpio_mode_t_GPIO_MODE_INPUT);
        sys::gpio_set_pull_mode(KEY_GPIO, sys::gpio_pull_mode_t_GPIO_PULLUP_ONLY);
    }
    std::thread::sleep(Duration::from_millis(5));
    let mut held = pressed();
    if held {
        log::info!("keys: KEY held at boot; keep holding 3 s to forget the hub");
        let t0 = now_us();
        while held && now_us() - t0 < FORGET_HOLD_US {
            std::thread::sleep(Duration::from_millis(20));
            held = pressed();
        }
        if !held {
            log::info!("keys: KEY released early; the hub stays");
        }
    }
    unsafe { sys::gpio_reset_pin(KEY_GPIO) };
    held
}

fn compose_local(l: &Local) -> DisplayList {
    let w = &l.widget;
    compose(
        &l.frame,
        &|id: &str| (id == w.id).then_some(w),
        0,
        &FontMeasure,
    )
}

fn compose_hub(hub: &Hub, now: i64) -> DisplayList {
    let empty = Frame {
        layout: shrimp_core::frame::FrameLayout::Empty,
        direction: None,
        panes: Vec::new(),
        overflow: 0,
    };
    let frame = hub.frame.as_ref().unwrap_or(&empty);
    let lookup = |id: &str| -> Option<&Widget> { hub.widgets.get(id) };
    compose(frame, &lookup, now, &FontMeasure)
}

fn main() -> anyhow::Result<()> {
    sys::link_patches();
    esp_idf_svc::log::EspLogger::initialize_default();
    log::info!("shrimp-firmware {VERSION}+{BUILD}, ESP-IDF {}", unsafe {
        core::ffi::CStr::from_ptr(sys::esp_get_idf_version())
            .to_str()
            .unwrap_or("?")
    });
    log_heap("boot");
    let t_boot = now_us();

    let p = Peripherals::take()?;
    let sysloop = EspSystemEventLoop::take()?;
    let nvs = EspDefaultNvsPartition::take()?;

    // Power and panel: the PMIC's rails on, the panel power-cycled (it has no reset line).
    let i2c_cfg = i2c::I2cConfig::new().baudrate(Hertz(100_000));
    let mut pmic = pmic::Pmic::new(i2c::I2cDriver::new(
        p.i2c0,
        p.pins.gpio8,
        p.pins.gpio7,
        &i2c_cfg,
    )?);
    pmic.init()?;
    let mut panel = panel::Panel::new(PCLK_HZ, (screen::STRIP_W * panel::H * 2) as usize)?;
    pmic.panel_power_cycle()?;
    panel.init()?;
    let mut screen = screen::Screen::new(panel)?;
    log_heap("screen");

    let t = now_us();
    let list = compose_local(&screens::boot(VERSION, BUILD));
    let compose_us = now_us() - t;
    let d = screen.show(list)?;
    log::info!(
        "NUM|boot_screen|compose_us={compose_us}|render_us={}|draw_us={}|strips={}",
        d.render_us,
        d.total_us,
        d.strips
    );
    let mut showing = Showing::Boot;
    let forget_at_boot = key_held_at_boot();

    let (tx, rx) = mpsc::channel::<Event>();
    if let Err(e) = console::start(tx.clone()) {
        log::warn!("console: no serial commands ({e})");
    }
    let mut net = if net::configured() {
        Some(net::Net::start(p.modem, sysloop, nvs.clone(), tx)?)
    } else {
        log::warn!("net: no Wi-Fi credentials or hub URL baked in; nothing to connect to");
        None
    };
    log_heap("wifi_started");

    // The key: drawn after Wi-Fi started, so the RNG has the radio's entropy (without Wi-Fi,
    // `Keys::load` switches the ADC entropy source on for the draw).
    let mut keys = keys::Keys::load(nvs, net.is_some())?;
    let fingerprint = keys.identity.fingerprint();
    let public_key = keys.identity.public_base64url();
    log_key(&keys);
    if forget_at_boot {
        keys.forget_hub()?;
        log::info!("keys: hub forgotten (KEY held at boot); the next hub that lets us in is ours");
    }
    log::info!(
        "keys: fingerprint {fingerprint}, hub {}",
        keys.hub
            .as_ref()
            .map_or("none yet".to_string(), keys::hub_name)
    );
    log_heap("keys");
    // The hub id of the challenge we last signed: bound to on `welcome` if we have none yet.
    let mut signed_for: Option<HubId> = None;
    let mut challenge_warned = false;

    let mut hub = Hub::default();
    let mut link = Link::Down;
    let mut why = if net.is_some() {
        Why::Wifi
    } else {
        Why::NotSetUp
    };
    let mut t_wifi_up: Option<i64> = None;
    let mut t_down: Option<i64> = Some(t_boot);
    let mut t_open: Option<i64> = None;
    let mut first_welcome = true;
    let mut dirty = true;
    // Earliest receipt of a message whose change is not drawn yet.
    let mut pending_rx: Option<i64> = None;
    // When a time value on screen changes next (our clock, µs).
    let mut tick_at: Option<i64> = None;
    let mut t_steady = now_us();
    let mut msgs = 0u32;
    let mut redraws = 0u32;
    // Redraws for a time value alone (not logged one by one).
    let mut ticks = 0u32;
    // The costliest tick redraw since the last steady line: µs to flush, strips, rows drawn.
    let mut tick_max = (0i64, 0u32, 0u32);

    loop {
        let now = now_us();
        // Sleep until something is due: the next tick, a reconnect, the end of the grace, …
        let mut wake = now + 1_000_000;
        if let Some(t) = tick_at {
            wake = wake.min(t);
        }
        if let Some(t) = net.as_mut().and_then(|n| n.poll()) {
            wake = wake.min(t);
        }
        let wait = (wake - now).clamp(0, 1_000_000) as u64;
        let mut events = Vec::new();
        if let Ok(e) = rx.recv_timeout(Duration::from_micros(wait)) {
            events.push(e);
            while let Ok(e) = rx.try_recv() {
                events.push(e);
            }
        }

        for e in events {
            match e {
                Event::ForgetHub => {
                    match keys.forget_hub() {
                        Ok(true) => log::info!(
                            "keys: hub forgotten (serial); the next hub that lets us in is ours"
                        ),
                        Ok(false) => log::info!("keys: no hub to forget"),
                        Err(e) => log::warn!("keys: forgetting the hub failed: {e}"),
                    }
                    if why == Why::OtherHub {
                        why = Why::Hub;
                        dirty = true;
                    }
                    continue;
                }
                Event::PrintKey => {
                    log_key(&keys);
                    continue;
                }
                _ => {}
            }
            let Some(n) = net.as_mut() else { break };
            match e {
                Event::ForgetHub | Event::PrintKey => {}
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
                    } else {
                        log::warn!("wifi: link down");
                        why = Why::Wifi;
                        if link != Link::Down {
                            link = Link::Down;
                            hub.reset();
                            t_down.get_or_insert(t);
                        }
                    }
                }
                Event::Open(g, t) => {
                    if !n.opened(g) {
                        continue;
                    }
                    t_open = Some(t);
                    log::info!(
                        "NUM|ws_open|since_wifi_up_ms={}|down_ms={}",
                        t_wifi_up.map_or(-1, |u| (t - u) / 1000),
                        t_down.map_or(-1, |d| (t - d) / 1000)
                    );
                    log_heap("ws_open");
                    hub.reset();
                    link = Link::Challenge(t);
                    challenge_warned = false;
                    signed_for = None;
                    // Frees the challenge if it came with the upgrade answer (see `Net::ping`).
                    n.ping();
                }
                Event::Closed(g, t) => {
                    if !n.closed(g, t) {
                        continue;
                    }
                    if link == Link::Live {
                        log::info!("ws: closed, reconnecting");
                    }
                    let was_open = link != Link::Down;
                    if was_open {
                        t_down.get_or_insert(t);
                    }
                    link = Link::Down;
                    hub.reset();
                    // A refusal stays on screen while the board keeps trying and the hub keeps
                    // answering; a connect that fails (the hub is gone) says so instead.
                    if !was_open || !why.refused() {
                        why = if n.wifi_up() { Why::Hub } else { Why::Wifi };
                    }
                }
                Event::Text(g, t, text) => {
                    if !n.current(g) {
                        continue;
                    }
                    msgs += 1;
                    let msg = match HubMessage::parse(&text) {
                        Ok(m) => m,
                        Err(e) => {
                            log::warn!("hub: message not understood ({} bytes): {e}", text.len());
                            continue;
                        }
                    };
                    let is_welcome = matches!(msg, HubMessage::Welcome { .. });
                    match hub.apply(msg, t / 1000) {
                        Effect::None => {}
                        Effect::Redraw => {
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
                                n.abandon(now_us());
                                link = Link::Down;
                                continue;
                            };
                            if let Some(ours) = keys.hub.filter(|h| *h != hub_id) {
                                log::warn!(
                                    "hub: OTHER HUB: the challenge names hub {}, this board signs only for hub {}; not signing (forget the hub: hold KEY 3 s at boot, or `forget-hub` on the serial port)",
                                    keys::hub_name(&hub_id),
                                    keys::hub_name(&ours)
                                );
                                n.abandon(now_us());
                                link = Link::Down;
                                t_down.get_or_insert(t);
                                if why != Why::OtherHub {
                                    why = Why::OtherHub;
                                    dirty = true;
                                }
                                continue;
                            }
                            let t0 = now_us();
                            let sig = keys.identity.sign(PROTOCOL_VERSION, &hub_id, &nonce);
                            let sign_us = now_us() - t0;
                            let sent = n.send(&hello_json(&public_key, &to_base64url(&sig)));
                            log::info!(
                                "NUM|signed_hello|sign_us={sign_us}|total_us={}|sent={sent}",
                                now_us() - t0
                            );
                            signed_for = Some(hub_id);
                            link = Link::Hello;
                        }
                        Effect::Refused(code) => {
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
                    }
                    if is_welcome {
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
                    }
                }
            }
        }

        let now = now_us();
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

        // What should be on screen.
        let want = if link == Link::Live && hub.welcomed && hub.scene.is_some() {
            Showing::Hub
        } else if showing == Showing::Boot && now - t_boot < BOOT_MIN_US {
            Showing::Boot
        } else if showing == Showing::Boot
            && matches!(why, Why::Wifi | Why::Hub)
            && t_wifi_up.is_none()
        {
            // Still joining the network after boot: the boot screen says "starting".
            Showing::Boot
        } else if showing == Showing::Hub
            && !why.refused()
            && t_down.is_some_and(|d| now - d < GRACE_US)
        {
            // A quick hub restart does not flash "no hub"; a refusal (unpaired) shows at once.
            Showing::Hub
        } else {
            Showing::NoHub(why.clone())
        };
        if want != showing {
            log::info!("screen: {:?} -> {:?}", showing, want);
            showing = want;
            dirty = true;
        }
        let ticked = !dirty && tick_at.is_some_and(|t| now >= t);

        if dirty || ticked {
            dirty = false;
            let t0 = now_us();
            let hub_now = hub.now(t0 / 1000);
            let list = match &showing {
                Showing::Boot => compose_local(&screens::boot(VERSION, BUILD)),
                Showing::NoHub(w) => compose_local(&screens::no_hub(w)),
                Showing::Hub => compose_hub(&hub, hub_now.unwrap_or(0)),
            };
            let t1 = now_us();
            let d = screen.show(list)?;
            let t2 = now_us();
            redraws += 1;
            tick_at = match (&showing, hub_now) {
                (Showing::Hub, Some(hn)) => hub
                    .next_change(hn)
                    .and_then(|at| hub.local(at))
                    .map(|l| l * 1000),
                _ => None,
            };
            if let Some(rx_t) = pending_rx.take() {
                log::info!(
                    "NUM|msg_to_flush_us|{}|compose_us={}|render_us={}|draw_us={}|strips={}|rows={}",
                    t2 - rx_t,
                    t1 - t0,
                    d.render_us,
                    d.total_us,
                    d.strips,
                    d.rows
                );
            } else if ticked {
                ticks += 1;
                if d.total_us > tick_max.0 {
                    tick_max = (d.total_us, d.strips, d.rows);
                }
            } else {
                log::info!(
                    "NUM|redraw|compose_us={}|render_us={}|draw_us={}|strips={}",
                    t1 - t0,
                    d.render_us,
                    d.total_us,
                    d.strips
                );
            }
        }

        if now - t_steady >= STEADY_US {
            t_steady = now;
            let (free, min) = heap();
            log::info!(
                "NUM|steady|uptime_s={}|free={free}|min_free={min}|link={link:?}|wifi={}|widgets={}|msgs={msgs}|redraws={redraws}|ticks={ticks}|tick_max_us={}|tick_max_strips={}|tick_max_rows={}",
                (now - t_boot) / 1_000_000,
                net.as_ref().is_some_and(|n| n.wifi_up()),
                hub.widgets.len(),
                tick_max.0,
                tick_max.1,
                tick_max.2
            );
            tick_max = (0, 0, 0);
        }
    }
}
