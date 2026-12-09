//! The link to the hub: Wi-Fi (station, event-driven, rejoins by itself) and a WebSocket client
//! that is created when Wi-Fi is up and re-created with a backoff after it drops. Everything the
//! network does reaches the main loop as an [`Event`] over one channel, stamped on arrival.
//!
//! Credentials and the hub URL are baked in at build time (`OPENSHRIMP_WIFI_SSID`,
//! `OPENSHRIMP_WIFI_PASS`, `OPENSHRIMP_WS_URL`, from `.local/` and never committed); none of them
//! is ever logged.

use std::sync::atomic::{AtomicU32, Ordering};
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
    wifi::{ClientConfiguration, Configuration, EspWifi, WifiEvent},
    ws::client::{
        EspWebSocketClient, EspWebSocketClientConfig, FrameType, WebSocketEvent, WebSocketEventType,
    },
};

use crate::{now_us, Event};

pub const SSID: Option<&str> = option_env!("OPENSHRIMP_WIFI_SSID");
const PASS: Option<&str> = option_env!("OPENSHRIMP_WIFI_PASS");
const URL: Option<&str> = option_env!("OPENSHRIMP_WS_URL");

/// Reconnect backoff after the link drops or a connect fails: doubles from the first to the last.
/// It stops at 2 s: with the 2 s connect timeout below, a hub that comes back is found within
/// about 4 s.
const BACKOFF_MS: [i64; 4] = [250, 500, 1000, 2000];
/// How long a connect (TCP and the upgrade) may take. The hub is on the LAN: an answer takes
/// milliseconds, and a hub that is down may not answer at all (the connect then waits for this).
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

/// While the serial command `wifi-drop` holds the station down: until this time (whole seconds
/// since boot; the C6 has no 64-bit atomics), the station does not rejoin (0: not held).
static HOLD_UNTIL_S: AtomicU32 = AtomicU32::new(0);

/// The open socket for the audio task (`audio`): the client's handle (as an address) and its
/// generation. Set while the socket is open; cleared under the lock before the client is
/// dropped, so a send that holds the lock never reaches a destroyed client.
static AUDIO_LINK: Mutex<Option<(usize, u32)>> = Mutex::new(None);

/// Sends one binary frame (an audio chunk) on the socket of generation `g`, from the audio
/// task. ESP-IDF's WebSocket client takes its own lock per send, so this runs beside the main
/// loop's text frames. Waits at most `timeout_ms` for room in the socket's buffer. False if the
/// socket is gone (or another one's) or the send failed.
pub fn send_audio(g: u32, frame: &[u8], timeout_ms: u32) -> bool {
    let link = AUDIO_LINK.lock().unwrap();
    let Some((handle, gen)) = *link else {
        return false;
    };
    if gen != g {
        return false;
    }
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

fn hold_until_us() -> i64 {
    HOLD_UNTIL_S.load(Ordering::Relaxed) as i64 * 1_000_000
}

fn held(now: i64) -> bool {
    now < hold_until_us()
}

/// Whether this build can connect at all.
pub fn configured() -> bool {
    SSID.is_some_and(|s| !s.is_empty()) && URL.is_some_and(|u| !u.is_empty())
}

pub struct Net {
    wifi: EspWifi<'static>,
    _wifi_events: EspSubscription<'static, System>,
    ws: Option<EspWebSocketClient<'static>>,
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
    /// Starts the station and asks to join; returns at once (the join takes seconds).
    pub fn start(
        modem: Modem<'static>,
        sysloop: EspSystemEventLoop,
        nvs: EspDefaultNvsPartition,
        tx: Sender<Event>,
    ) -> anyhow::Result<Self> {
        let mut wifi = EspWifi::new(modem, sysloop.clone(), Some(nvs))?;
        let cc = ClientConfiguration {
            ssid: SSID
                .unwrap_or_default()
                .try_into()
                .map_err(|_| anyhow::anyhow!("SSID too long"))?,
            password: PASS
                .unwrap_or_default()
                .try_into()
                .map_err(|_| anyhow::anyhow!("password too long"))?,
            ..Default::default()
        };
        wifi.set_configuration(&Configuration::Client(cc))?;
        // The station does not rejoin by itself: ask again whenever it drops (or a join fails).
        let wifi_events = sysloop.subscribe::<WifiEvent, _>(|e| {
            if let WifiEvent::StaDisconnected(d) = e {
                log::info!(
                    "NUM|wifi_disconnected|reason={}|rssi={}",
                    d.reason(),
                    d.rssi()
                );
                if !held(now_us()) {
                    unsafe { sys::esp_wifi_connect() };
                }
            }
        })?;
        wifi.start()?;
        wifi.connect()?;
        Ok(Self {
            wifi,
            _wifi_events: wifi_events,
            ws: None,
            tx,
            open: false,
            wifi_up: false,
            retry_at: Some(0),
            attempt: 0,
            generation: 0,
            holding: false,
        })
    }

    pub fn wifi_up(&self) -> bool {
        self.wifi_up
    }

    /// The signal of the access point we are on (dBm), if joined.
    pub fn rssi(&self) -> Option<i8> {
        if !self.wifi_up {
            return None;
        }
        let mut info = sys::wifi_ap_record_t::default();
        let ok = unsafe { sys::esp_wifi_sta_get_ap_info(&mut info) } == sys::ESP_OK;
        ok.then_some(info.rssi)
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
        let now = now_us();
        if self.holding && !held(now) {
            self.holding = false;
            log::info!("wifi: the drop is over, rejoining");
            unsafe { sys::esp_wifi_connect() };
        }
        let up = self.wifi.is_up().unwrap_or(false);
        if up != self.wifi_up {
            self.wifi_up = up;
            let _ = self.tx.send(Event::Wifi(up, now));
            if up {
                self.retry_at = Some(now); // connect at once
                self.attempt = 0;
            } else {
                // The socket is dead with the link; drop it now rather than wait for its timeout.
                self.drop_client(now);
            }
        }
        if !self.wifi_up {
            return self.holding.then(hold_until_us);
        }
        let at = self.retry_at?;
        if now < at {
            return Some(at);
        }
        self.retry_at = None;
        self.connect();
        None
    }

    fn connect(&mut self) {
        let Some(url) = URL else { return };
        let cfg = EspWebSocketClientConfig {
            // We reconnect ourselves, with a backoff (a new client per attempt).
            disable_auto_reconnect: true,
            network_timeout_ms: CONNECT_TIMEOUT,
            ..Default::default()
        };
        self.generation = self.generation.wrapping_add(1);
        let g = self.generation;
        let tx = self.tx.clone();
        let mut partial = Vec::new();
        let cb = move |ev: &Result<WebSocketEvent, EspIOError>| {
            let t = now_us();
            match ev.as_ref().map(|e| &e.event_type) {
                Ok(WebSocketEventType::Connected) => drop(tx.send(Event::Open(g, t))),
                Ok(WebSocketEventType::Disconnected) | Ok(WebSocketEventType::Closed) => {
                    drop(tx.send(Event::Closed(g, t)))
                }
                Ok(WebSocketEventType::Text(m)) => {
                    if m.is_first() {
                        partial.clear();
                    }
                    partial.extend_from_slice(m.data());
                    if m.is_last() {
                        let s = String::from_utf8_lossy(&partial).into_owned();
                        drop(tx.send(Event::Text(g, t, s)));
                    }
                }
                Ok(_) => {}
                // esp-idf-svc reports the component's newer events (begin, finish, headers) and
                // its error event as errors; a failed connect or a lost link always ends in
                // `Disconnected`, so these are only worth a debug line.
                Err(e) => log::debug!("ws: event {e}"),
            }
        };
        match EspWebSocketClient::new(url, &cfg, Duration::from_secs(5), cb) {
            Ok(c) => self.ws = Some(c),
            Err(e) => {
                log::warn!("ws: client start failed: {e}");
                self.schedule_retry(now_us());
            }
        }
    }

    /// Closes the current connection on our side (we will not sign in on it) and tries again
    /// after the backoff.
    pub fn abandon(&mut self, now: i64) {
        self.drop_client(now);
    }

    fn drop_client(&mut self, now: i64) {
        self.open = false;
        // The audio task's sends end before the client does.
        *AUDIO_LINK.lock().unwrap() = None;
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
        if let Some(ws) = self.ws.as_ref().filter(|_| self.open) {
            *AUDIO_LINK.lock().unwrap() = Some((ws.handle() as usize, g));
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
        let Some(ws) = self.ws.as_ref().filter(|_| self.open) else {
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

    /// Sends one text frame; false if there is no open socket or the send failed.
    pub fn send(&mut self, text: &str) -> bool {
        let Some(ws) = self.ws.as_mut().filter(|_| self.open) else {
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
