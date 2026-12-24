//! The hub over its tailnet (ADR 0019), on the S3: off until its owner turns it on from the phone
//! or over USB. The client is MicroLink behind a small C shim (`tailnet/`); [`policy`] decides
//! when it runs and which way a connection goes. The C6 has none of it and says so.
//!
//! The setting (namespace `tailnet`) and the identity (MicroLink's namespaces) live in NVS and
//! last over restarts. Forgetting writes a marker first and erases then, before the network
//! starts: a power cut, or a client still running, leaves nothing behind for the next boot to use.
//! Nothing here logs an address, a name or the login page.

pub use imp::{busy, forget, Tailnet};

/// What [`Tailnet::poll`] tells the link.
#[derive(Default)]
pub struct Polled {
    /// When to poll again (µs).
    pub wake: Option<i64>,
    /// The client is being stopped: a connection over it is over.
    pub cut: bool,
}

#[cfg(not(esp32s3))]
mod imp {
    use std::net::SocketAddrV4;

    use shrimp_core::setup::{NetworkAction, TailnetState};

    pub struct Tailnet;

    impl Tailnet {
        pub fn boot() -> Self {
            Tailnet
        }
        pub fn poll(&mut self, _wifi: bool, _live: bool, _over: bool) -> super::Polled {
            super::Polled::default()
        }
        pub fn pick(&mut self) -> Option<SocketAddrV4> {
            None
        }
        pub fn welcomed(&mut self) {}
        pub fn rejoined(&mut self) {}
        pub fn state(&self, _live: bool, _over: bool) -> TailnetState {
            TailnetState::UNSUPPORTED
        }
        pub fn qr(&self) -> Option<&crate::Qr> {
            None
        }
        pub fn set(&mut self, _: &NetworkAction, _: bool, _: bool) -> Result<bool, &'static str> {
            Err("unsupported")
        }
    }

    pub fn forget() -> Result<(), &'static str> {
        Ok(())
    }

    pub fn busy() -> bool {
        false
    }
}

#[cfg(esp32s3)]
mod policy;

#[cfg(esp32s3)]
mod imp {
    use core::ffi::{c_char, CStr};
    use std::net::SocketAddrV4;
    use std::sync::atomic::{AtomicBool, Ordering};

    use esp_idf_svc::sys;
    use shrimp_core::setup::{tailnet_endpoint, NetworkAction, TailnetState};

    use super::policy::{decode, Config, Do, Now, Route, Stored, Supervisor, Tunnel, FORGET};
    use crate::now_us;

    // tailnet/shim/shrimp_tailnet.c: never blocks, called from the main task only.
    extern "C" {
        fn shrimp_tailnet_start(hub_ip: u32) -> bool;
        fn shrimp_tailnet_rebind() -> bool;
        fn shrimp_tailnet_stop() -> bool;
        fn shrimp_tailnet_poll(want: bool) -> i32;
        fn shrimp_tailnet_login_url(buf: *mut c_char, len: usize) -> bool;
    }

    const POLL_US: i64 = 500_000;
    const LOGIN_PAGE: &str = "https://login.tailscale.com/";
    /// Free NVS entries a new identity must find (its six keys take about 24). ESP-IDF's
    /// answer to a full partition is to erase it, the pairing included.
    const ROOM: usize = 64;

    /// [`forget`] was called: off, whatever still runs, until an enable.
    static FORGOTTEN: AtomicBool = AtomicBool::new(false);

    /// Starts in a row that ended in a crash, over resets (`.rtc_noinit`: random after power-on).
    #[link_section = ".rtc_noinit.shrimp_tailnet"]
    static mut CRASHES: u32 = 0;
    const CRASHES_MARK: u32 = 0x5a17_1e00;

    fn crashes() -> u32 {
        let v = unsafe { (&raw const CRASHES).read_volatile() };
        if v & 0xffff_ff00 == CRASHES_MARK {
            v & 0xff
        } else {
            0
        }
    }

    fn set_crashes(n: u32) {
        unsafe { (&raw mut CRASHES).write_volatile(CRASHES_MARK | n.min(0xff)) };
    }

    fn tunnel(want: bool) -> Tunnel {
        Tunnel::from_shim(unsafe { shrimp_tailnet_poll(want) })
    }

    /// Its tasks come and go right now.
    pub fn busy() -> bool {
        tunnel(false) == Tunnel::Busy
    }

    fn running() -> bool {
        !matches!(tunnel(false), Tunnel::Off | Tunnel::Failed)
    }

    pub struct Tailnet {
        config: Option<Config>,
        /// The setting could not be read, or a forget could not be finished: off, an error.
        broken: bool,
        supervisor: Supervisor,
        route: Route,
        next_poll: i64,
        /// The login page on the screen's code, and the code.
        page: String,
        qr: Option<crate::Qr>,
        said: (&'static str, bool),
    }

    impl Tailnet {
        /// Before the network starts: finishes a forget, reads the setting. Never in safe mode.
        #[inline(never)]
        pub fn boot() -> Self {
            let reset = unsafe { sys::esp_reset_reason() };
            if !matches!(
                reset,
                sys::esp_reset_reason_t_ESP_RST_PANIC
                    | sys::esp_reset_reason_t_ESP_RST_INT_WDT
                    | sys::esp_reset_reason_t_ESP_RST_TASK_WDT
                    | sys::esp_reset_reason_t_ESP_RST_WDT
            ) {
                set_crashes(0);
            }
            let (config, broken) = match nvs::load() {
                Ok(None) => (None, false),
                Ok(Some(Stored::Config(c))) => {
                    let valid = tailnet_endpoint(&c.hub.to_string()).is_some();
                    (valid.then_some(c), !valid)
                }
                Ok(Some(Stored::Forget)) => (None, nvs::finish_forget().is_err()),
                Err(_) => (None, true),
            };
            let on = config.is_some_and(|c| c.enabled) && !crate::boot::safe();
            if on || broken {
                log::info!(
                    "NUM|tailnet|boot|on={on}|broken={broken}|crashes={}",
                    crashes()
                );
            }
            Tailnet {
                config,
                broken,
                supervisor: Supervisor::new(on, crashes()),
                route: Route::default(),
                next_poll: 0,
                page: String::new(),
                qr: None,
                said: ("off", false),
            }
        }

        /// Call every loop. `live`: the hub let us in, either way.
        #[inline(never)]
        pub fn poll(&mut self, wifi: bool, live: bool, over: bool) -> super::Polled {
            if FORGOTTEN.load(Ordering::Relaxed) {
                self.supervisor.disable();
                self.config = None;
                self.hide();
            }
            let now = now_us();
            if !self.supervisor.enabled() {
                return super::Polled::default();
            }
            if now < self.next_poll {
                return super::Polled {
                    wake: Some(self.next_poll),
                    cut: false,
                };
            }
            self.next_poll = now + POLL_US;
            const INTERNAL: u32 = sys::MALLOC_CAP_INTERNAL | sys::MALLOC_CAP_8BIT;
            let (free, largest) = unsafe {
                (
                    sys::heap_caps_get_free_size(INTERNAL) as u32,
                    sys::heap_caps_get_largest_free_block(INTERNAL) as u32,
                )
            };
            let what = self.supervisor.step(Now {
                ms: now / 1000,
                wifi,
                tunnel: tunnel(wifi && self.supervisor.wants_hub(!live || over)),
                free,
                largest,
            });
            match (what, self.config) {
                (Do::Start, Some(c)) => {
                    set_crashes(crashes() + 1);
                    if !unsafe { shrimp_tailnet_start(u32::from(*c.hub.ip())) } {
                        log::warn!("tailnet: not started");
                    }
                }
                (Do::Rebind, _) => drop(unsafe { shrimp_tailnet_rebind() }),
                (Do::Stop, _) => drop(unsafe { shrimp_tailnet_stop() }),
                _ => {}
            }
            if self.supervisor.proven(now / 1000) {
                set_crashes(0);
            }
            if self.supervisor.shows_login() {
                self.show();
            } else {
                self.hide();
            }
            let state = self.state(live, over).state;
            if self.said != (state, over) || what != Do::Nothing {
                self.said = (state, over);
                log::info!(
                    "NUM|tailnet|state={state}|route={}|do={what:?}|internal={free}|largest={largest}",
                    route_name(over)
                );
            }
            super::Polled {
                wake: Some(self.next_poll),
                cut: what == Do::Stop,
            }
        }

        fn hide(&mut self) {
            self.qr = None;
            self.page = String::new();
        }

        #[inline(never)]
        fn show(&mut self) {
            let mut buf = [0u8; 256]; // MICROLINK_AUTH_URL_MAX
            let got = unsafe { shrimp_tailnet_login_url(buf.as_mut_ptr().cast(), buf.len()) };
            let page = CStr::from_bytes_until_nul(&buf)
                .ok()
                .and_then(|s| s.to_str().ok())
                .filter(|p| got && p.starts_with(LOGIN_PAGE));
            let Some(page) = page else {
                return self.hide();
            };
            if self.page != page {
                self.page = page.into();
                self.qr = crate::Qr::encode(page);
                log::info!("NUM|tailnet|login_code|shown={}", self.qr.is_some());
            }
        }

        /// The way of a new connection to the pinned hub: its address there, or None for the LAN.
        pub fn pick(&mut self) -> Option<SocketAddrV4> {
            let up = self.supervisor.usable() && !FORGOTTEN.load(Ordering::Relaxed);
            let tailnet = self.route.pick(up);
            self.config.filter(|_| tailnet).map(|c| c.hub)
        }

        pub fn welcomed(&mut self) {
            self.route.welcomed();
        }

        /// Another network, perhaps the hub's own: the LAN goes first again.
        pub fn rejoined(&mut self) {
            self.route = Route::default();
        }

        pub fn state(&self, live: bool, over: bool) -> TailnetState {
            let enabled = self.supervisor.enabled() && !FORGOTTEN.load(Ordering::Relaxed);
            TailnetState {
                supported: true,
                enabled,
                state: match enabled {
                    true => match self.supervisor.state(live) {
                        // Only a code that is there can be scanned.
                        "login" if self.page.is_empty() => "connecting",
                        "login" if self.qr.is_none() => "error",
                        s => s,
                    },
                    false if self.broken => "error",
                    false => "off",
                },
                route: route_name(live && over),
            }
        }

        pub fn qr(&self) -> Option<&crate::Qr> {
            self.qr
                .as_ref()
                .filter(|_| !FORGOTTEN.load(Ordering::Relaxed))
        }

        /// The owner's word. `pinned`: there is a hub to reach; `over`: the link that carries this
        /// goes over the tailnet. True: it takes a restart.
        #[inline(never)]
        pub fn set(
            &mut self,
            action: &NetworkAction,
            pinned: bool,
            over: bool,
        ) -> Result<bool, &'static str> {
            match action {
                NetworkAction::Enable { endpoint } => {
                    let hub = tailnet_endpoint(endpoint).ok_or("invalid")?;
                    if !pinned || crate::boot::safe() {
                        return Err("invalid");
                    }
                    let running = running();
                    let off = !self.supervisor.enabled() || FORGOTTEN.load(Ordering::Relaxed);
                    if running && off {
                        return Err("busy"); // a restart is due
                    }
                    // A forget that did not finish comes first: its identity is never used again.
                    // So does a setting that does not read, which may have been its marker.
                    if !matches!(nvs::load(), Ok(None | Some(Stored::Config(_)))) {
                        nvs::finish_forget()?;
                        self.config = None;
                    }
                    let moved = self.config.is_some_and(|c| c.hub != hub);
                    if moved && over {
                        return Err("active");
                    }
                    if !nvs::enrolled() && nvs::room() < ROOM {
                        return Err("storage");
                    }
                    let config = Config { hub, enabled: true };
                    if self.config != Some(config) {
                        nvs::save(&config.encode())?;
                        self.config = Some(config);
                    }
                    FORGOTTEN.store(false, Ordering::Relaxed);
                    self.broken = false;
                    set_crashes(0);
                    self.supervisor.enable(now_us() / 1000);
                    self.next_poll = 0;
                    Ok(running && moved)
                }
                NetworkAction::Disable => {
                    if let Some(c) = self.config.filter(|c| c.enabled) {
                        let config = Config {
                            enabled: false,
                            ..c
                        };
                        nvs::save(&config.encode())?;
                        self.config = Some(config);
                    }
                    self.supervisor.disable();
                    self.hide();
                    Ok(running())
                }
                NetworkAction::Logout => {
                    forget()?;
                    self.supervisor.disable();
                    self.config = None;
                    self.broken = false;
                    self.hide();
                    Ok(running())
                }
                _ => Err("invalid"),
            }
        }
    }

    fn route_name(over: bool) -> &'static str {
        if over {
            "tailnet"
        } else {
            "lan"
        }
    }

    /// The setting and the identity go. While the client runs the marker stays, and the next boot
    /// erases once more before the network starts: a start under way may still write its keys.
    /// Calling it again does no harm, and writes nothing when there is nothing.
    #[inline(never)]
    pub fn forget() -> Result<(), &'static str> {
        FORGOTTEN.store(true, Ordering::Relaxed);
        let running = running();
        if !running && !nvs::anything() {
            return Ok(());
        }
        nvs::save(&FORGET)?;
        if running {
            nvs::erase_identity()
        } else {
            nvs::finish_forget()
        }
    }

    /// The default partition, which is up before anything here is called.
    mod nvs {
        use super::*;

        const NAMESPACE: &CStr = c"tailnet";
        const KEY: &CStr = c"cfg";
        /// MicroLink's: keys, cached peers, settings, WireGuard's clock.
        const IDENTITY: [&CStr; 4] = [c"microlink", c"ml_peers", c"ml_config", c"ml_wg"];
        const E: &str = "storage";

        struct Handle(sys::nvs_handle_t);

        impl Drop for Handle {
            fn drop(&mut self) {
                unsafe { sys::nvs_close(self.0) };
            }
        }

        impl Handle {
            /// None: no such namespace (reading does not create one).
            fn open(name: &CStr, write: bool) -> Result<Option<Handle>, &'static str> {
                let mode = if write {
                    sys::nvs_open_mode_t_NVS_READWRITE
                } else {
                    sys::nvs_open_mode_t_NVS_READONLY
                };
                let mut h = 0;
                match unsafe { sys::nvs_open(name.as_ptr(), mode, &mut h) } {
                    sys::ESP_OK => Ok(Some(Handle(h))),
                    sys::ESP_ERR_NVS_NOT_FOUND => Ok(None),
                    _ => Err(E),
                }
            }

            fn commit(&self) -> Result<(), &'static str> {
                ok(unsafe { sys::nvs_commit(self.0) })
            }
        }

        fn ok(r: sys::esp_err_t) -> Result<(), &'static str> {
            if r == sys::ESP_OK {
                Ok(())
            } else {
                Err(E)
            }
        }

        /// Err: there is something, and it does not read.
        pub fn load() -> Result<Option<Stored>, &'static str> {
            let Some(h) = Handle::open(NAMESPACE, false)? else {
                return Ok(None);
            };
            let mut b = [0u8; 16];
            let mut n = b.len();
            match unsafe { sys::nvs_get_blob(h.0, KEY.as_ptr(), b.as_mut_ptr().cast(), &mut n) } {
                sys::ESP_OK => decode(&b[..n]).map(Some).ok_or(E),
                sys::ESP_ERR_NVS_NOT_FOUND => Ok(None),
                _ => Err(E),
            }
        }

        pub fn save(b: &[u8]) -> Result<(), &'static str> {
            let h = Handle::open(NAMESPACE, true)?.ok_or(E)?;
            ok(unsafe { sys::nvs_set_blob(h.0, KEY.as_ptr(), b.as_ptr().cast(), b.len()) })?;
            h.commit()
        }

        fn entries(name: &CStr) -> Result<usize, &'static str> {
            let Some(h) = Handle::open(name, false)? else {
                return Ok(0);
            };
            let mut n = 0;
            ok(unsafe { sys::nvs_get_used_entry_count(h.0, &mut n) })?;
            Ok(n)
        }

        /// Whether a forget has anything to do (also when that cannot be told).
        pub fn anything() -> bool {
            IDENTITY
                .iter()
                .chain([&NAMESPACE])
                .any(|n| entries(n) != Ok(0))
        }

        pub fn enrolled() -> bool {
            entries(IDENTITY[0]).is_ok_and(|n| n > 0)
        }

        pub fn room() -> usize {
            let mut s = sys::nvs_stats_t::default();
            match unsafe { sys::nvs_get_stats(core::ptr::null(), &mut s) } {
                sys::ESP_OK => s.available_entries,
                _ => 0,
            }
        }

        /// Every namespace is tried, also after one that failed.
        pub fn erase_identity() -> Result<(), &'static str> {
            let mut all = Ok(());
            for name in IDENTITY {
                all = all.and(erase(name));
            }
            all
        }

        fn erase(name: &CStr) -> Result<(), &'static str> {
            if entries(name) == Ok(0) {
                return Ok(());
            }
            let h = Handle::open(name, true)?.ok_or(E)?;
            ok(unsafe { sys::nvs_erase_all(h.0) })?;
            h.commit()
        }

        /// The identity, then the marker.
        pub fn finish_forget() -> Result<(), &'static str> {
            erase_identity()?;
            erase(NAMESPACE)
        }
    }
}
