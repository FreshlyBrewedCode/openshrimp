//! The link to the hub: Wi-Fi (station, event-driven, rejoins by itself) and a WebSocket client
//! that is created when Wi-Fi is up and re-created with a backoff after it drops. Everything the
//! network does reaches the main loop as an [`Event`] over one channel, stamped on arrival.
//!
//! The Wi-Fi network, its password and the hub's URL come from NVS (set over USB, `crate::setup`
//! and `shrimp_core::setup`); none of them is ever logged. The station starts at boot whether or
//! not there is anything to join (the serial `wifi-scan` needs it, and the RNG wants the radio);
//! [`Net::join`] (re)configures it and starts the hub's link over, [`Net::leave`] stops joining.
//! Every disconnect's reason code goes to the main loop ([`Event::WifiReason`]): a setup that
//! tries new values tells a wrong password from a network that is not there by them. Only
//! [`Net::poll`] asks the station to join: the event callback used to, between a new network's
//! disconnect and its configuration, and the station then stayed with neither (#380).
//!
//! **The tailnet** (ADR 0019, the S3): with it on, a connection to the pinned hub that fails over
//! the LAN goes to the hub's address there instead (`crate::tailnet` says when). It is the same
//! encrypted link to the same key; version 2 and pairing never take that way.
//!
//! **Version 3** (#132, ADR 0010): the same URL with `?v=3` ([`Net::set_next`] says which the
//! next client asks for). The socket's handle, its generation and, once `NK` is done, the
//! encrypted link live in one lock ([`SOCKET`]): every sender (the main loop's messages, the
//! audio task's frames, the link thread's handshake frames) seals **and sends** under it, so the
//! order of Noise's nonces is the order on the wire. Sealing and opening use buffers kept here
//! (no allocation per message once they have grown).
//!
//! **Received frames** come from the client in pieces of its 1 KB buffer and are gathered into
//! one buffer per frame. Growing it never aborts: a frame no memory can be found for is dropped
//! and said ([`Event::NoMemory`]; the main loop ends an update under way `memory` and closes the
//! link, whose nonces that frame broke). While an update transfers, its image chunks are
//! gathered into the [`frames`] pool, reserved before the offer was accepted and given back
//! after each chunk is written (the board run of #191: a buffer per chunk, grown by doubling to
//! 8 KB, eight of them in flight, ran a fragmented heap out and the failed allocation aborted).
//!
//! **A send that fails** (the playtest's dropped links, #102): ESP-IDF's WebSocket client
//! aborts the connection itself when a write does not finish within the send's timeout (the
//! socket's buffer stayed full: a Wi-Fi stall, a TCP retransmission), and returns without
//! writing anything when it cannot take its lock in time. A sealed frame that never went out
//! leaves a hole in the nonces the hub can never open past, so: a frame the client did not
//! write while it is still connected is sent once more (it is still the next in nonce order:
//! nothing else seals while we hold the lock); if that fails too, the socket is marked
//! broken, nothing more is sealed on it, and the main loop closes it ([`broken`]) and says
//! why. Checklist writes get exactly one attempt ([`Net::send_row`]).
//! Every send waits up to [`SEND_MS`] (above lwIP's first retransmission, 1.5 s); while
//! the microphone streams, Wi-Fi power save is off ([`power_save`]) so the hub's ACKs are not
//! held back to the next beacon.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Mutex;
use std::time::Duration;

use esp_idf_svc::{
    eventloop::{EspSubscription, EspSystemEventLoop, System},
    hal::modem::Modem,
    handle::RawHandle,
    io::EspIOError,
    nvs::EspDefaultNvsPartition,
    sys,
    wifi::{
        config::ScanConfig, AuthMethod, ClientConfiguration, Configuration, EspWifi, WifiEvent,
    },
    ws::client::{
        EspWebSocketClient, EspWebSocketClientConfig, FrameType, WebSocketEvent, WebSocketEventType,
    },
};

use shrimp_core::link::shrimp_link::{Kind, Link};
use shrimp_core::link::Attempt;

use crate::{now_us, Event};

use crate::tailnet::Tailnet;
use shrimp_core::setup::{Net as Values, NetworkAction, TailnetState};

/// Reconnect backoff after the link drops or a connect fails: doubles from the first to the last.
/// It stops at 2 s: with the 2 s connect timeout below, a hub that comes back is found within
/// about 4 s.
const BACKOFF_MS: [i64; 4] = [250, 500, 1000, 2000];
/// How long a connect (TCP and the upgrade) may take. The hub is on the LAN: an answer takes
/// milliseconds, and a hub that is down may not answer at all (the connect then waits for this).
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

/// How long one message or audio frame may wait for room in the socket's buffer (ms). A write
/// that does not finish in time makes ESP-IDF's client abort the connection, so this is longer
/// than lwIP's first retransmission timeout (`CONFIG_LWIP_TCP_RTO_TIME`, 1.5 s): a lost segment
/// costs a pause, not the link.
pub const SEND_MS: u32 = 2000;

/// How long the station stops retrying so a `wifi-scan` can run (s).
const SCAN_HOLD_S: u32 = 6;
/// The most networks a `wifi-scan` reports.
pub const SCAN_MAX: usize = 20;

/// The largest frame from the hub the board takes (bytes): the link's largest frame (Noise's
/// 65,535). Anything larger is no frame of the hub's: the link closes (the device review: the
/// frame used to be gathered whatever its length, and a frame larger than the heap ended the
/// firmware in an allocation failure and a reboot, at every connect for as long as it came).
pub const MAX_FRAME: usize = shrimp_core::link::shrimp_link::MAX_NOISE_MESSAGE;

/// The largest sealed image chunk: the kind byte and tag of the link around the chunk's header
/// and its 4 KB of image (ADR 0015). Every buffer of [`frames`] holds one.
pub const CHUNK_FRAME_BYTES: usize = 1
    + shrimp_core::update::CHUNK_HEADER
    + shrimp_core::update::CHUNK_MAX as usize
    + shrimp_core::link::shrimp_link::TAG_LEN;

/// The frame buffers of an update (`shrimp_core::update::TRANSFER_FRAMES` of
/// [`CHUNK_FRAME_BYTES`]): reserved before an offer is accepted ([`frames::reserve`]), taken by
/// the WebSocket callback for each frame, given back by the main loop once the chunk is written
/// ([`frames::give_back`]), released when the transfer is over. Outside an update it is empty and
/// frames are gathered into buffers of their own size.
pub mod frames {
    use super::CHUNK_FRAME_BYTES;
    use shrimp_core::update::TRANSFER_FRAMES;
    use std::sync::Mutex;

    struct Pool {
        on: bool,
        idle: Vec<Vec<u8>>,
    }

    static POOL: Mutex<Pool> = Mutex::new(Pool {
        on: false,
        idle: Vec::new(),
    });

    /// Reserves the buffers (nothing if they are reserved already). False if the memory is not
    /// there: nothing is kept then, and the offer is refused `memory`.
    pub fn reserve() -> bool {
        let mut p = POOL.lock().unwrap();
        if p.on {
            return true;
        }
        let mut idle: Vec<Vec<u8>> = Vec::new();
        if idle.try_reserve_exact(TRANSFER_FRAMES).is_err() {
            return false;
        }
        for _ in 0..TRANSFER_FRAMES {
            let mut b: Vec<u8> = Vec::new();
            if b.try_reserve_exact(CHUNK_FRAME_BYTES).is_err() {
                return false; // `idle` and what it holds go back to the heap
            }
            idle.push(b);
        }
        p.idle = idle;
        p.on = true;
        true
    }

    /// The transfer is over: the buffers go back to the heap.
    pub fn release() {
        let mut p = POOL.lock().unwrap();
        p.on = false;
        p.idle = Vec::new();
    }

    pub fn reserved() -> bool {
        POOL.lock().unwrap().on
    }

    /// A buffer for the next frame, if the pool has one.
    pub(super) fn take() -> Option<Vec<u8>> {
        POOL.lock().unwrap().idle.pop()
    }

    /// A frame's buffer after its chunk was written: back into the pool while an update runs
    /// (a buffer of the pool's size only; the pool never grows past its reservation).
    pub fn give_back(mut b: Vec<u8>) {
        let mut p = POOL.lock().unwrap();
        if p.on && b.capacity() >= CHUNK_FRAME_BYTES && p.idle.len() < p.idle.capacity() {
            b.clear();
            p.idle.push(b);
        }
    }
}

/// Frees and largest free block of the heap (8-bit capable memory), and the lowest free since
/// boot: what `NUM|heap|…` says.
pub fn heap() -> (u32, u32, u32) {
    use esp_idf_svc::sys;
    unsafe {
        (
            sys::esp_get_free_heap_size(),
            sys::heap_caps_get_largest_free_block(sys::MALLOC_CAP_8BIT) as u32,
            sys::esp_get_minimum_free_heap_size(),
        )
    }
}

/// The socket of this generation was found broken by a sender (a frame sealed and not sent):
/// the main loop closes it ([`broken`]). 0: none.
static BROKEN: AtomicU32 = AtomicU32::new(0);
/// Why, for the log (an index into [`BROKEN_WHY`]).
static BROKEN_WHO: AtomicU32 = AtomicU32::new(0);
const BROKEN_WHY: [&str; 3] = ["?", "message", "audio"];

/// While the serial command `wifi-drop` holds the station down: until this time (whole seconds
/// since boot; the C6 has no 64-bit atomics), the station does not rejoin (0: not held).
static HOLD_UNTIL_S: AtomicU32 = AtomicU32::new(0);
/// The station has something to join: a disconnect asks again (false: not set up, or left).
static JOINING: AtomicBool = AtomicBool::new(false);
/// Disconnects seen, so a join can tell the old association's end from the new one's start.
static DISCONNECTS: AtomicU32 = AtomicU32::new(0);
/// The station is off its network: [`Net::poll`] asks it to join again.
static REJOIN: AtomicBool = AtomicBool::new(false);
/// A change of network waits for the old one's end, whose reason says nothing about the new one.
static SWITCHING: AtomicBool = AtomicBool::new(false);

/// How long a change of network waits for the station to be off the old one (an idle station says
/// nothing), and how long until a refused configuration or join is tried again (µs).
const SWITCH_US: i64 = 300_000;
const WIFI_RETRY_US: i64 = 1_000_000;
/// While a change of network waits, how often it is looked at (µs).
const SWITCH_POLL_US: i64 = 20_000;

/// Disarm immediately, even while the main loop still drains an older batch.
static LOST: AtomicU32 = AtomicU32::new(0);

/// The open socket, for every sender: the client's handle (as an address), its generation, the
/// encrypted link once `NK` is done (version 3), and the buffer frames are sealed into. Set
/// while the socket is open; cleared under the lock before the client is dropped, so a send that
/// holds the lock never reaches a destroyed client.
struct Socket {
    handle: usize,
    generation: u32,
    disconnects: u32,
    link: Option<Link>,
    sealed: Vec<u8>,
    /// Audio may go out (between `listen-start` and the `listen-end` or answer that ends it).
    audio: bool,
    /// A sealed frame did not go out: the nonces have a hole, nothing more is sealed here.
    broken: bool,
    /// The socket asked for version 3 (`?v=3`): nothing goes out on it in clear text, also
    /// before `NK` is done (the device review: a message or audio frame sent then went out
    /// unsealed).
    v3: bool,
}

/// What did not go out, for the log.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Who {
    Message,
    Audio,
}

impl Who {
    fn name(self) -> &'static str {
        BROKEN_WHY[self as usize + 1]
    }
}

static SOCKET: Mutex<Option<Socket>> = Mutex::new(None);
/// The one live client's close frame, observed even while main waits to restart.
static CLOSE_RECEIVED: AtomicBool = AtomicBool::new(false);

fn connected(handle: usize) -> bool {
    unsafe { sys::esp_websocket_client_is_connected(handle as sys::esp_websocket_client_handle_t) }
}

/// Sends `s.sealed[..n]` (a frame sealed under the lock we hold). A frame the client did not
/// write while it is still connected (its lock was busy) goes once more: it is still the next
/// in nonce order. If it cannot go, the socket is broken (see the module's note): marked, logged,
/// left to the main loop to close.
fn deliver(s: &mut Socket, n: usize, timeout_ms: u32, who: Who) -> bool {
    let t0 = now_us();
    if send_bin(s.handle, &s.sealed[..n], timeout_ms) {
        return true;
    }
    let first_ms = (now_us() - t0) / 1000;
    let still = connected(s.handle);
    if still && send_bin(s.handle, &s.sealed[..n], timeout_ms) {
        log::warn!(
            "NUM|link|send_retry|who={}|bytes={n}|first_ms={first_ms}|ok=true",
            who.name()
        );
        return true;
    }
    s.broken = true;
    BROKEN.store(s.generation, Ordering::Relaxed);
    BROKEN_WHO.store(who as u32 + 1, Ordering::Relaxed);
    log::warn!(
        "NUM|link|send_fail|who={}|bytes={n}|first_ms={first_ms}|total_ms={}|connected={still}|retried={still}|heap={}; a sealed frame did not go out: the link is broken",
        who.name(),
        (now_us() - t0) / 1000,
        unsafe { sys::esp_get_free_heap_size() }
    );
    false
}

/// The current socket of generation `g` was found broken by a sender: why (once; the main loop
/// then closes it).
pub fn broken(g: u32) -> Option<&'static str> {
    if g == 0 || BROKEN.load(Ordering::Relaxed) != g {
        return None;
    }
    BROKEN.store(0, Ordering::Relaxed);
    Some(BROKEN_WHY[(BROKEN_WHO.load(Ordering::Relaxed) as usize).min(2)])
}

/// Wi-Fi power save on (the default, minimum modem sleep: the radio sleeps between beacons and
/// what comes for the board waits for the next one) or off (while the microphone streams: the
/// hub's ACKs come at once, so the socket's buffer drains and a send does not stall).
pub fn power_save(on: bool) {
    let mode = if on {
        sys::wifi_ps_type_t_WIFI_PS_MIN_MODEM
    } else {
        sys::wifi_ps_type_t_WIFI_PS_NONE
    };
    let r = unsafe { sys::esp_wifi_set_ps(mode) };
    log::info!("NUM|wifi|power_save={on}|ok={}", r == sys::ESP_OK);
}

fn send_bin(handle: usize, frame: &[u8], timeout_ms: u32) -> bool {
    let r = unsafe {
        sys::esp_websocket_client_send_bin(
            handle as sys::esp_websocket_client_handle_t,
            frame.as_ptr().cast(),
            frame.len() as i32,
            timeout_ms, // ticks = ms (CONFIG_FREERTOS_HZ=1000)
        )
    };
    r == frame.len() as i32
}

/// Sends one binary frame on the socket of generation `g` as it is (version 3's handshake
/// frames, from the link thread). False if the socket is gone (or another one's).
pub fn send_raw(g: u32, frame: &[u8], timeout_ms: u32) -> bool {
    let sock = SOCKET.lock().unwrap();
    match sock.as_ref() {
        Some(s) if s.generation == g => send_bin(s.handle, frame, timeout_ms),
        _ => false,
    }
}

/// Seals (version 3) and sends one message of `kind` under the lock. False if there is no
/// socket of generation `g` (any, with `None`) or the send failed; a seal that fails closes the
/// link for good (the caller's next receive or the hub's close ends the connection).
fn send_sealed(g: Option<u32>, kind: Kind, body: &[u8], timeout_ms: u32) -> Option<bool> {
    let mut sock = SOCKET.lock().unwrap();
    let s = sock
        .as_mut()
        .filter(|s| g.is_none_or(|g| s.generation == g))?;
    // Clear text (no link): None, and the caller sends it as before; never on version 3.
    if s.link.is_none() {
        return s.v3.then_some(false);
    }
    if s.broken {
        return Some(false);
    }
    let link = s.link.as_mut()?;
    s.sealed.resize(Link::sealed_len(body.len()), 0);
    let ok = match link.seal_into(kind, body, &mut s.sealed) {
        Ok(n) => deliver(s, n, timeout_ms, Who::Message),
        Err(e) => {
            log::warn!("NUM|link|seal_fail|who=message|{e}; the link is closed");
            s.broken = true;
            BROKEN.store(s.generation, Ordering::Relaxed);
            BROKEN_WHO.store(Who::Message as u32 + 1, Ordering::Relaxed);
            false
        }
    };
    Some(ok)
}

/// Opens or closes the audio gate of the current socket. Closed under the lock every sender
/// takes, before the message that ends a listen is sent: every audio frame then goes out before
/// that message or not at all.
pub fn audio_gate(open: bool) {
    if let Some(s) = SOCKET.lock().unwrap().as_mut() {
        s.audio = open;
    }
}

/// Sends one binary frame (an audio chunk) on the socket of generation `g`, from the audio
/// task: sealed as the binary kind on version 3, as a WebSocket binary frame on version 2.
/// ESP-IDF's WebSocket client takes its own lock per send, so this runs beside the main loop's
/// messages. Waits at most `timeout_ms` for room in the socket's buffer. False if the socket is
/// gone (or another one's) or the send failed.
pub fn send_audio(g: u32, frame: &[u8], timeout_ms: u32) -> bool {
    let mut sock = SOCKET.lock().unwrap();
    let Some(s) = sock.as_mut().filter(|s| s.generation == g) else {
        return false;
    };
    // A frame still in flight when the listen ended is dropped here (under the lock the message
    // that ended it was sent under), not after `listen-end` on the wire.
    if !s.audio {
        return true;
    }
    if s.broken {
        return false;
    }
    let Some(link) = s.link.as_mut() else {
        return !s.v3 && send_bin(s.handle, frame, timeout_ms);
    };
    s.sealed.resize(Link::sealed_len(frame.len()), 0);
    match link.seal_into(Kind::Binary, frame, &mut s.sealed) {
        Ok(n) => deliver(s, n, timeout_ms, Who::Audio),
        Err(e) => {
            log::warn!("NUM|link|seal_fail|who=audio|{e}; the link is closed");
            s.broken = true;
            BROKEN.store(s.generation, Ordering::Relaxed);
            BROKEN_WHO.store(Who::Audio as u32 + 1, Ordering::Relaxed);
            false
        }
    }
}

fn hold_until_us() -> i64 {
    HOLD_UNTIL_S.load(Ordering::Relaxed) as i64 * 1_000_000
}

fn held(now: i64) -> bool {
    now < hold_until_us()
}

/// A scanned network, for the serial `wifi-scan`.
pub struct Seen {
    pub ssid: String,
    pub rssi: i8,
    pub open: bool,
}

/// Stop before esp-idf-svc's Drop calls close. In esp_websocket_client 1.8.0
/// the close frame's send can wait forever on a full socket, even with Wi-Fi up.
/// Keep this on the owner so every exit gets the same teardown on both boards.
struct Client(EspWebSocketClient<'static>);

impl Drop for Client {
    fn drop(&mut self) {
        // Finish any sender and retire its handle before stopping the task.
        // The callback must be able to run while stop waits for the task.
        *SOCKET.lock().unwrap() = None;
        // Already stopped returns ESP_FAIL and is safe to drop too.
        unsafe { sys::esp_websocket_client_stop(self.0.handle()) };
    }
}

/// A network waiting to be joined: the disconnect count when the old one was left, and until
/// when to wait for its end (µs).
struct Switch {
    to: Box<ClientConfiguration>,
    seen: u32,
    by: i64,
}

pub struct Net {
    wifi: EspWifi<'static>,
    switch: Option<Switch>,
    /// Nothing was asked of the station yet: it can be configured at once.
    fresh: bool,
    /// Not before this does the station ask to join again (µs).
    rejoin_at: i64,
    tailnet: Tailnet,
    /// The current client goes over the tailnet.
    over: bool,
    /// The hub let us in on the current client.
    live: bool,
    /// The hub's device URL (None: nothing to connect to).
    url: Option<String>,
    /// After a join that replaced a live association: the old one must be seen gone (a
    /// disconnect, or the station down) before "up" counts, so the new values are not taken
    /// for joined while the old address lingers. The disconnect count at the join.
    awaiting_down: Option<u32>,
    /// A `wifi-scan` waits for the station to stop retrying (µs).
    scan_at: Option<i64>,
    /// What the next client asks for, and what the current one asked for.
    next: Option<Attempt>,
    pub asks: Attempt,
    /// The kept buffer frames are opened into (version 3).
    opened: Vec<u8>,
    _wifi_events: EspSubscription<'static, System>,
    ws: Option<Client>,
    tx: Sender<Event>,
    /// The socket is open (between `Connected` and `Disconnected`).
    pub open: bool,
    wifi_up: bool,
    /// When to (re)create the client, µs; None while one is running.
    retry_at: Option<i64>,
    attempt: usize,
    /// Which client is the current one: events of an old client are ignored.
    generation: u32,
    /// `wifi-drop` holds the station down.
    holding: bool,
}

impl Net {
    /// Starts the station and, with values, asks to join; returns at once (the join takes
    /// seconds).
    pub fn start(
        modem: Modem<'static>,
        sysloop: EspSystemEventLoop,
        nvs: EspDefaultNvsPartition,
        tx: Sender<Event>,
        values: Option<&Values>,
    ) -> anyhow::Result<Self> {
        let wifi = EspWifi::new(modem, sysloop.clone(), Some(nvs))?;
        // The station does not rejoin by itself: ask again whenever it drops (or a join fails),
        // while there is something to join. Each reason goes to the main loop (a setup's trial).
        let events = tx.clone();
        let wifi_events = sysloop.subscribe::<WifiEvent, _>(move |e| match e {
            WifiEvent::StaDisconnected(d) => {
                DISCONNECTS.fetch_add(1, Ordering::Relaxed);
                log::info!(
                    "NUM|wifi_disconnected|reason={}|rssi={}",
                    d.reason(),
                    d.rssi()
                );
                REJOIN.store(true, Ordering::Relaxed);
                // Any event also wakes the main loop, which polls.
                if !SWITCHING.load(Ordering::Relaxed) {
                    drop(events.send(Event::WifiReason(d.reason())));
                }
            }
            WifiEvent::ScanDone(_) => drop(events.send(Event::ScanDone)),
            _ => {}
        })?;
        let mut net = Self {
            wifi,
            switch: None,
            fresh: true,
            rejoin_at: 0,
            // Before the station starts: an identity to forget is never used again.
            tailnet: Tailnet::boot(),
            over: false,
            live: false,
            url: None,
            awaiting_down: None,
            scan_at: None,
            next: Some(Attempt::Plain),
            asks: Attempt::Plain,
            opened: Vec::new(),
            _wifi_events: wifi_events,
            ws: None,
            tx,
            open: false,
            wifi_up: false,
            retry_at: Some(0),
            attempt: 0,
            generation: 0,
            holding: false,
        };
        net.wifi.start()?;
        if let Some(v) = values {
            net.join(v)?;
        }
        Ok(net)
    }

    /// Joins with these values (the serial `setup`, the values at boot, the next saved network):
    /// the station is
    /// reconfigured and asked to join, and the hub's link starts over with the new URL. The
    /// caller has ended the current connection (`link_ended`).
    pub fn join(&mut self, v: &Values) -> anyhow::Result<()> {
        let now = now_us();
        let cc = ClientConfiguration {
            ssid: v
                .ssid
                .as_str()
                .try_into()
                .map_err(|_| anyhow::anyhow!("SSID too long"))?,
            password: v
                .pass
                .as_str()
                .try_into()
                .map_err(|_| anyhow::anyhow!("password too long"))?,
            // An open network needs the threshold lowered; otherwise the default (WPA2 and up),
            // as the build-time values always had.
            auth_method: if v.pass.is_empty() {
                AuthMethod::None
            } else {
                ClientConfiguration::default().auth_method
            },
            ..Default::default()
        };
        let seen = DISCONNECTS.load(Ordering::Relaxed);
        if self.wifi_up {
            self.awaiting_down = Some(seen);
        }
        self.drop_client(now);
        self.url = Some(v.hub.clone());
        JOINING.store(true, Ordering::Relaxed);
        if self.fresh {
            self.apply(&cc)?;
        } else {
            // Off the old network first (or out of a join under way); `poll` does the rest.
            SWITCHING.store(true, Ordering::Relaxed);
            let _ = self.wifi.disconnect();
            self.switch = Some(Switch {
                to: Box::new(cc),
                seen,
                by: now + SWITCH_US,
            });
        }
        self.attempt = 0;
        self.retry_at = Some(now);
        log::info!(
            "NUM|wifi|join|ssid_bytes={}|open={}|awaiting_down={}",
            v.ssid.len(),
            v.pass.is_empty(),
            self.awaiting_down.is_some()
        );
        Ok(())
    }

    /// Configures the station, which must not be joining, and asks it to join.
    fn apply(&mut self, cc: &ClientConfiguration) -> anyhow::Result<()> {
        self.wifi
            .set_configuration(&Configuration::Client(cc.clone()))?;
        self.fresh = false;
        REJOIN.store(false, Ordering::Relaxed);
        SWITCHING.store(false, Ordering::Relaxed);
        self.wifi.connect()?;
        Ok(())
    }

    /// Follows a change of network, then keeps the station joining. Returns when it next needs
    /// to run (µs).
    #[inline(never)]
    fn poll_station(&mut self, now: i64) -> Option<i64> {
        if self.holding && !held(now) {
            self.holding = false;
            REJOIN.store(true, Ordering::Relaxed);
            log::info!("wifi: the drop is over");
        }
        if let Some(s) = self.switch.take() {
            if DISCONNECTS.load(Ordering::Relaxed) == s.seen && now < s.by {
                self.switch = Some(s);
                return Some(now + SWITCH_POLL_US);
            }
            if let Err(e) = self.apply(&s.to) {
                log::warn!("NUM|wifi|switch|refused|{e}");
                if SWITCHING.load(Ordering::Relaxed) {
                    // Not configured: the whole step again.
                    self.switch = Some(Switch {
                        seen: DISCONNECTS.load(Ordering::Relaxed),
                        by: now + WIFI_RETRY_US,
                        ..s
                    });
                    return Some(now + SWITCH_POLL_US);
                }
                REJOIN.store(true, Ordering::Relaxed);
                self.rejoin_at = now + WIFI_RETRY_US;
            }
        }
        if !JOINING.load(Ordering::Relaxed) || held(now) || !REJOIN.load(Ordering::Relaxed) {
            return None;
        }
        if now < self.rejoin_at {
            return Some(self.rejoin_at);
        }
        REJOIN.store(false, Ordering::Relaxed);
        let mut info = sys::wifi_ap_record_t::default();
        if unsafe { sys::esp_wifi_sta_get_ap_info(&mut info) } == sys::ESP_OK {
            return None; // it is on its network after all
        }
        if unsafe { sys::esp_wifi_connect() } != sys::ESP_OK {
            REJOIN.store(true, Ordering::Relaxed);
            self.rejoin_at = now + WIFI_RETRY_US;
            return Some(self.rejoin_at);
        }
        None
    }

    /// Stops joining (nothing set up any more): the station leaves and the hub's link ends.
    pub fn leave(&mut self) {
        JOINING.store(false, Ordering::Relaxed);
        SWITCHING.store(false, Ordering::Relaxed);
        self.switch = None;
        self.url = None;
        self.drop_client(now_us());
        self.retry_at = None;
        let _ = self.wifi.disconnect();
        log::info!("NUM|wifi|leave");
    }

    /// Whether there is anything to join and connect to.
    pub fn configured(&self) -> bool {
        self.url.is_some()
    }

    /// Starts a scan for networks (the serial `wifi-scan`); [`Event::ScanDone`] says it ended.
    /// A station that keeps failing to join cannot scan: it is held off for a few seconds first.
    pub fn scan(&mut self) -> bool {
        match self
            .wifi
            .driver_mut()
            .start_scan(&ScanConfig::default(), false)
        {
            Ok(()) => true,
            Err(e) if !self.wifi_up && self.scan_at.is_none() => {
                log::info!("wifi: scan not possible while joining ({e}); holding the join for it");
                self.drop_wifi(SCAN_HOLD_S);
                self.scan_at = Some(now_us() + 500_000);
                true
            }
            Err(e) => {
                log::warn!("wifi: scan failed: {e}");
                false
            }
        }
    }

    /// The networks the last scan found: one per name (the strongest), named ones only,
    /// strongest first, at most [`SCAN_MAX`].
    pub fn scanned(&mut self) -> Vec<Seen> {
        let all = match self.wifi.driver_mut().get_scan_result() {
            Ok(a) => a,
            Err(e) => {
                log::warn!("wifi: scan results not readable: {e}");
                return Vec::new();
            }
        };
        let mut seen: Vec<Seen> = Vec::new();
        for ap in all {
            if ap.ssid.is_empty() {
                continue;
            }
            let open = matches!(ap.auth_method, None | Some(AuthMethod::None));
            match seen.iter_mut().find(|s| s.ssid == ap.ssid.as_str()) {
                Some(s) if s.rssi >= ap.signal_strength => {}
                Some(s) => {
                    s.rssi = ap.signal_strength;
                    s.open = open;
                }
                None => seen.push(Seen {
                    ssid: ap.ssid.as_str().into(),
                    rssi: ap.signal_strength,
                    open,
                }),
            }
        }
        // Strongest first, equal ones in the order the scan gave them: the stable order, without
        // the stable sort's 4 KB scratch on the main task (#283).
        let mut keyed: Vec<(usize, Seen)> = seen.into_iter().enumerate().collect();
        keyed.sort_unstable_by_key(|(i, s)| (std::cmp::Reverse(s.rssi), *i));
        keyed.truncate(SCAN_MAX);
        keyed.into_iter().map(|(_, s)| s).collect()
    }

    pub fn wifi_up(&self) -> bool {
        self.wifi_up
    }

    /// `wifi-drop` or a scan keeps the station from joining.
    pub fn held(&self) -> bool {
        self.holding
    }

    /// The signal of the access point we are on (dBm), if joined.
    pub fn rssi(&self) -> Option<i8> {
        self.access_point().map(|info| info.rssi)
    }

    /// The name of the network we are on (never logged), if joined.
    pub fn ssid(&self) -> Option<Vec<u8>> {
        let ssid = self.access_point()?.ssid;
        let end = ssid.iter().position(|&b| b == 0).unwrap_or(ssid.len());
        Some(ssid[..end].to_vec())
    }

    fn access_point(&self) -> Option<sys::wifi_ap_record_t> {
        if !self.wifi_up {
            return None;
        }
        let mut info = sys::wifi_ap_record_t::default();
        let ok = unsafe { sys::esp_wifi_sta_get_ap_info(&mut info) } == sys::ESP_OK;
        ok.then_some(info)
    }

    /// Disconnects the station and keeps it off for `secs`, then lets it rejoin (the serial
    /// command `wifi-drop`: link loss without touching the network).
    pub fn drop_wifi(&mut self, secs: u32) {
        let now = now_us();
        HOLD_UNTIL_S.store((now / 1_000_000) as u32 + secs, Ordering::Relaxed);
        self.holding = true;
        log::info!("NUM|wifi_drop|secs={secs}");
        if let Err(e) = self.wifi.disconnect() {
            log::warn!("wifi: disconnect failed: {e}");
        }
    }

    /// Call every loop: follows Wi-Fi and (re)creates the WebSocket client when it is time.
    /// Returns when it next needs to run (µs), if sooner than the main loop's own tick.
    pub fn poll(&mut self) -> Option<i64> {
        let station = self.poll_station(now_us());
        let link = self.poll_link();
        let tailnet = self.tailnet.poll(self.wifi_up, self.live, self.over);
        if tailnet.cut && self.over && self.ws.is_some() {
            // As a lost connection: the main loop ends the link.
            let _ = self.tx.send(Event::Closed(self.generation, now_us()));
        }
        [station, link, tailnet.wake].into_iter().flatten().min()
    }

    fn poll_link(&mut self) -> Option<i64> {
        let now = now_us();
        if let Some(at) = self.scan_at {
            if now >= at {
                self.scan_at = None;
                if let Err(e) = self
                    .wifi
                    .driver_mut()
                    .start_scan(&ScanConfig::default(), false)
                {
                    log::warn!("wifi: scan failed: {e}");
                    let _ = self.tx.send(Event::ScanDone);
                }
            }
        }
        let mut up = self.switch.is_none() && self.wifi.is_up().unwrap_or(false);
        if let Some(at) = self.awaiting_down {
            if !up || DISCONNECTS.load(Ordering::Relaxed) != at {
                self.awaiting_down = None;
            } else {
                up = false; // the old association's address, not the new one's
            }
        }
        if up != self.wifi_up {
            self.wifi_up = up;
            let _ = self.tx.send(Event::Wifi(up, now));
            if up {
                self.tailnet.rejoined();
                self.retry_at = Some(now); // connect at once
                self.attempt = 0;
            } else {
                // The socket is dead with the link; drop it now rather than wait for its timeout.
                if self.ws.is_some() {
                    log::info!("NUM|link|close|by=wifi|g={}", self.generation);
                }
                self.drop_client(now);
            }
        }
        if !self.wifi_up {
            let held = self.holding.then(hold_until_us);
            return match (held, self.scan_at) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
        }
        // Nothing to try (pairing stopped until a press).
        self.next?;
        let at = self.retry_at?;
        if now < at {
            return Some(at);
        }
        self.retry_at = None;
        self.connect();
        None
    }

    /// What the next client asks for (None: nothing until [`Net::retry_in`] after a press), and
    /// optionally when (else the backoff's own time).
    pub fn set_next(&mut self, next: Option<Attempt>, after_ms: Option<i64>) {
        self.next = next;
        if let (Some(ms), None) = (after_ms, self.ws.as_ref()) {
            self.retry_at = Some(now_us() + ms * 1000);
        }
    }

    fn connect(&mut self) {
        let Some(url) = self.url.clone() else { return };
        let Some(attempt) = self.next else { return };
        self.asks = attempt;
        // Only to the pinned hub: its key is what says who answers there.
        let there = (attempt == Attempt::Connect)
            .then(|| self.tailnet.pick())
            .flatten();
        self.over = there.is_some();
        let url = there.map_or(url, |a| format!("ws://{a}/device"));
        let url = url.as_str();
        // Version 3 asks for itself in the URL; plain `/device` stays version 2 byte for byte.
        let v3;
        let url = if attempt == Attempt::Plain {
            url
        } else {
            v3 = format!("{url}{}v=3", if url.contains('?') { '&' } else { '?' });
            v3.as_str()
        };
        let cfg = EspWebSocketClientConfig {
            // We reconnect ourselves, with a backoff (a new client per attempt).
            disable_auto_reconnect: true,
            network_timeout_ms: CONNECT_TIMEOUT,
            ..Default::default()
        };
        self.generation = self.generation.wrapping_add(1);
        let g = self.generation;
        let tx = self.tx.clone();
        let mut partial: Vec<u8> = Vec::new();
        // A frame over `MAX_FRAME`, or one no memory could be found for, is being skipped (until
        // its last chunk).
        let mut skipping = false;
        let cb = move |ev: &Result<WebSocketEvent, EspIOError>| {
            let t = now_us();
            // Gathers a chunk of a frame; Some(frame) on its last one. A frame over `MAX_FRAME`
            // is dropped and said once (the main loop closes the link); so is one the heap has
            // no room for (never an abort: `Event::NoMemory`).
            let mut gather = |first: bool, last: bool, data: &[u8]| -> Option<Vec<u8>> {
                if first {
                    // A frame of several pieces (an image chunk is one, 4 KB in 1 KB pieces)
                    // goes into a buffer of the update's pool when one is free.
                    partial = if last {
                        Vec::new()
                    } else {
                        frames::take().unwrap_or_default()
                    };
                    skipping = false;
                }
                if skipping {
                    return None;
                }
                let need = partial.len() + data.len();
                if need > MAX_FRAME {
                    LOST.store(g, Ordering::Release);
                    skipping = true;
                    partial = Vec::new();
                    log::warn!("NUM|ws|frame_too_large|g={g}|over={MAX_FRAME}");
                    drop(tx.send(Event::TooLarge(g, t)));
                    return None;
                }
                if need > partial.capacity() {
                    // One piece: its own size. Several: an image chunk's size first, then double
                    // (a large scene), never past `MAX_FRAME`; fallible either way.
                    let want = if first && last {
                        need
                    } else {
                        need.max(CHUNK_FRAME_BYTES)
                            .max(partial.capacity() * 2)
                            .min(MAX_FRAME)
                    };
                    if partial.try_reserve_exact(want - partial.len()).is_err() {
                        LOST.store(g, Ordering::Release);
                        skipping = true;
                        partial = Vec::new();
                        let (free, largest, min) = heap();
                        log::warn!(
                            "NUM|ws|no_memory|g={g}|want={want}|free={free}|largest={largest}|min_free={min}"
                        );
                        drop(tx.send(Event::NoMemory(g, t)));
                        return None;
                    }
                }
                partial.extend_from_slice(data);
                last.then(|| std::mem::take(&mut partial))
            };
            match ev.as_ref().map(|e| &e.event_type) {
                Ok(WebSocketEventType::Connected) => drop(tx.send(Event::Open(g, t))),
                // The hub's close frame (its reason, when it gave one): the board did not close.
                Ok(WebSocketEventType::Close(why)) => {
                    LOST.store(g, Ordering::Release);
                    CLOSE_RECEIVED.store(true, Ordering::Relaxed);
                    log::info!("NUM|ws|close_frame|g={g}|from=hub|code={why:?}")
                }
                Ok(WebSocketEventType::Disconnected) | Ok(WebSocketEventType::Closed) => {
                    LOST.store(g, Ordering::Release);
                    drop(tx.send(Event::Closed(g, t)))
                }
                Ok(WebSocketEventType::Text(m)) => {
                    if let Some(f) = gather(m.is_first(), m.is_last(), m.data()) {
                        // Valid UTF-8 (every hub's) becomes the text without a copy.
                        let s = String::from_utf8(f)
                            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
                        drop(tx.send(Event::Text(g, t, s)));
                    }
                }
                // Version 3: every frame is binary (handshake or a sealed message).
                Ok(WebSocketEventType::Binary(m)) => {
                    if let Some(f) = gather(m.is_first(), m.is_last(), m.data()) {
                        drop(tx.send(Event::Binary(g, t, f)));
                    }
                }
                Ok(_) => {}
                // esp-idf-svc reports the component's newer events (begin, finish, headers) and
                // its error event as errors; a failed connect or a lost link always ends in
                // `Disconnected`. The client's own error line (tag `websocket_client`: a write
                // that timed out, a read that failed) comes just before; ours says which
                // connection it was.
                Err(e) => log::info!("NUM|ws|event_error|g={g}|{e}"),
            }
        };
        match EspWebSocketClient::new(url, &cfg, Duration::from_secs(5), cb) {
            Ok(c) => self.ws = Some(Client(c)),
            Err(e) => {
                log::warn!("ws: client start failed: {e}");
                self.schedule_retry(now_us());
            }
        }
    }

    /// Closes the current connection on our side and tries again after the backoff. `why` goes
    /// to the log: every close the board makes says why (`NUM|link|close|by=board|…`).
    pub fn abandon(&mut self, now: i64, why: &str) {
        log::info!(
            "NUM|link|close|by=board|reason={why}|g={}|open={}|asks={:?}",
            self.generation,
            self.open,
            self.asks
        );
        self.drop_client(now);
    }

    fn drop_client(&mut self, now: i64) {
        self.open = false;
        self.live = false;
        if self.ws.take().is_some() {
            self.schedule_retry(now);
        }
    }

    fn schedule_retry(&mut self, now: i64) {
        let ms = BACKOFF_MS[self.attempt.min(BACKOFF_MS.len() - 1)];
        self.attempt += 1;
        self.retry_at = Some(now + ms * 1000);
    }

    /// The socket of client `g` opened; false if `g` is an old client.
    pub fn opened(&mut self, g: u32) -> bool {
        self.open = g == self.generation && self.ws.is_some();
        if let Some(Client(ws)) = self.ws.as_ref().filter(|_| self.open) {
            *SOCKET.lock().unwrap() = Some(Socket {
                handle: ws.handle() as usize,
                generation: g,
                disconnects: DISCONNECTS.load(Ordering::Relaxed),
                link: None,
                sealed: Vec::new(),
                audio: false,
                broken: false,
                v3: self.asks != Attempt::Plain,
            });
        }
        self.open
    }

    /// The current client's generation (the audio task sends on it only).
    pub fn generation(&self) -> u32 {
        self.generation
    }

    /// Sends a WebSocket ping. Called right after the socket opens: ESP-IDF 5.5.2's WebSocket
    /// transport keeps the bytes that came with the HTTP upgrade answer in its own buffer, and
    /// the client polls only the socket, so a frame the hub sends with the upgrade (the
    /// `challenge`) waits there until more data arrives (10 s later, with the client's own
    /// ping; spike #9 saw this). The hub's pong is that data.
    pub fn ping(&mut self) {
        let Some(Client(ws)) = self.ws.as_ref().filter(|_| self.open) else {
            return;
        };
        let r = unsafe {
            sys::esp_websocket_client_send_with_opcode(
                ws.handle(),
                sys::ws_transport_opcodes_WS_TRANSPORT_OPCODES_PING,
                core::ptr::null(),
                0,
                1000, // ticks (1 ms each, CONFIG_FREERTOS_HZ=1000)
            )
        };
        if r < 0 {
            log::warn!("ws: ping failed ({r})");
        }
    }

    /// Whether events of client `g` still count.
    pub fn current(&self, g: u32) -> bool {
        g == self.generation && self.ws.is_some()
    }

    /// The hub let us in: the next drop starts the backoff from the beginning.
    pub fn welcomed(&mut self) {
        self.attempt = 0;
        self.live = true;
        self.tailnet.welcomed();
    }

    /// How the tailnet stands, and which way the current session goes.
    pub fn tailnet_state(&self) -> TailnetState {
        self.tailnet.state(self.live, self.over)
    }

    /// Enable, disable or log out of the tailnet. True: it takes a restart, once the answer is
    /// out.
    pub fn tailnet_set(&mut self, action: &NetworkAction) -> Result<bool, &'static str> {
        let pinned = self.next == Some(Attempt::Connect);
        self.tailnet.set(action, pinned, self.live && self.over)
    }

    /// The code of the tailnet's login page, while the owner is to sign in.
    pub fn tailnet_qr(&self) -> Option<&crate::Qr> {
        self.tailnet.qr()
    }

    /// The socket of client `g` closed (or never opened): drop the client, try again after the
    /// backoff. False if `g` is an old client (already dropped).
    pub fn closed(&mut self, g: u32, now: i64) -> bool {
        if g != self.generation || self.ws.is_none() {
            return false;
        }
        self.drop_client(now);
        true
    }

    /// `NK` is done on the current socket: from now on every message on it is sealed.
    pub fn install(&mut self, link: Link) {
        if let Some(s) = SOCKET.lock().unwrap().as_mut() {
            if s.generation == self.generation {
                s.link = Some(link);
            }
        }
    }

    /// Closes the connection the clean way before a restart into an update (ADR 0015): the
    /// WebSocket close frame goes out after everything sent before it (the update's `done`), and
    /// the hub's echo of it says all of it arrived. Nothing is sealed on the socket after this.
    /// Waits at most `timeout_ms`; true when the hub answered in time.
    pub fn close_clean(&mut self, timeout_ms: u32) -> bool {
        let Some(Client(ws)) = self.ws.as_ref().filter(|_| self.open) else {
            return false;
        };
        let deadline = now_us() + i64::from(timeout_ms) * 1000;
        self.open = false;
        // Only called immediately before restart. Do not wait past the deadline
        // for an in-flight sender, and never hold SOCKET while waiting for a reply.
        loop {
            if let Ok(mut socket) = SOCKET.try_lock() {
                *socket = None;
                break;
            }
            if now_us() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(1));
        }

        // client_close uses portMAX_DELAY for the send and reports ESP_OK even
        // when the echo times out. Send a single empty CLOSE with a finite timeout
        // instead. Budget for the TX lock and both polls for writability
        // (WebSocket framing and TCP header write). Ticks are 1 ms.
        let ticks = (deadline - now_us()) / 3_000;
        if ticks <= 0 {
            return false;
        }
        CLOSE_RECEIVED.store(false, Ordering::Relaxed);
        let sent = unsafe {
            sys::esp_websocket_client_send_with_opcode(
                ws.handle(),
                sys::ws_transport_opcodes_WS_TRANSPORT_OPCODES_CLOSE,
                core::ptr::null(),
                0,
                ticks as u32,
            )
        };
        if sent < 0 {
            return false;
        }
        while now_us() < deadline {
            if CLOSE_RECEIVED.load(Ordering::Relaxed) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        false
    }

    /// Whether the current socket carries the encrypted link.
    pub fn encrypted(&self) -> bool {
        SOCKET
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|s| s.generation == self.generation && s.link.is_some())
    }

    /// Opens a frame of the encrypted link in place: `frame` then holds the body (its own
    /// allocation reused). None if there is no link or the frame does not verify (the link is
    /// then closed for good: the caller ends the connection).
    pub fn open_frame(&mut self, frame: &mut Vec<u8>) -> Option<Kind> {
        let mut sock = SOCKET.lock().unwrap();
        let link = sock
            .as_mut()
            .filter(|s| s.generation == self.generation)?
            .link
            .as_mut()?;
        if self.opened.len() < frame.len() {
            self.opened.resize(frame.len(), 0);
        }
        match link.open_into(frame, &mut self.opened) {
            Ok((kind, body)) => {
                frame.clear();
                frame.extend_from_slice(body);
                Some(kind)
            }
            Err(e) => {
                log::warn!(
                    "NUM|link|open_fail|bytes={}|{e}; closing (a frame out of order or damaged)",
                    frame.len()
                );
                None
            }
        }
    }

    /// A set-row is bound to the generation that negotiated it. No retry
    /// and no clear-text fallback. The caller abandons this socket on false.
    pub fn send_row(&mut self, g: u32, text: &str, at: i64) -> bool {
        if !self.open || !self.current(g) || self.asks != Attempt::Connect {
            return false;
        }
        let mut sock = SOCKET.lock().unwrap();
        let Some(s) = sock.as_mut().filter(|s| s.generation == g && !s.broken) else {
            return false;
        };
        let Some(link) = s.link.as_mut() else {
            return false;
        };
        let handle = s.handle;
        let disconnects = s.disconnects;
        let sent = crate::checklist::send_once(link, &mut s.sealed, text, |frame| {
            LOST.load(Ordering::Acquire) != g
                && DISCONNECTS.load(Ordering::Relaxed) == disconnects
                && connected(handle)
                && now_us() - at < crate::checklist::STALE_MS * 1000
                && send_bin(handle, frame, SEND_MS)
        });
        s.broken = !sent;
        sent
    }

    /// Sends one message; false if there is no open socket or the send failed. Sealed on
    /// version 3, a text frame on version 2.
    pub fn send(&mut self, text: &str) -> bool {
        if !self.open {
            return false;
        }
        if let Some(ok) = send_sealed(Some(self.generation), Kind::Text, text.as_bytes(), SEND_MS) {
            return ok;
        }
        let Some(Client(ws)) = self.ws.as_mut() else {
            return false;
        };
        match ws.send(FrameType::Text(false), text.as_bytes()) {
            Ok(()) => true,
            Err(e) => {
                log::warn!("ws: send failed: {e}");
                false
            }
        }
    }
}
