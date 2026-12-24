//! What the tailnet client does and when, without the board: the stored setting, when the client
//! runs, and which way a connection goes. Tests: `rustc --test src/tailnet/policy.rs` (CI runs
//! them; the firmware crate has no host build).

use std::net::{Ipv4Addr, SocketAddrV4};

/// The stored setting: the hub's address there, and whether to use it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Config {
    pub hub: SocketAddrV4,
    pub enabled: bool,
}

/// What the stored bytes say.
#[derive(Debug, PartialEq, Eq)]
pub enum Stored {
    Config(Config),
    /// Everything goes, the identity too, before the network starts.
    Forget,
}

const FORMAT: u8 = 1;
pub const FORGET: [u8; 8] = [FORMAT, 2, 0, 0, 0, 0, 0, 0];

impl Config {
    pub fn encode(&self) -> [u8; 8] {
        let [a, b, c, d] = self.hub.ip().octets();
        let [p, q] = self.hub.port().to_be_bytes();
        [FORMAT, self.enabled.into(), a, b, c, d, p, q]
    }
}

/// None: not ours to read. The caller checks the address.
pub fn decode(b: &[u8]) -> Option<Stored> {
    match *b {
        _ if b == FORGET => Some(Stored::Forget),
        [FORMAT, on @ (0 | 1), a, b, c, d, p, q] => Some(Stored::Config(Config {
            hub: SocketAddrV4::new(Ipv4Addr::new(a, b, c, d), u16::from_be_bytes([p, q])),
            enabled: on == 1,
        })),
        _ => None,
    }
}

/// Tries over the LAN before the tailnet gets its turn, and the tailnet's before the LAN is asked
/// again.
const LAN_TRIES: u8 = 3;
const TAILNET_TRIES: u8 = 2;

/// Which way the next connection goes: the LAN first. Only the hub's welcome counts as a success:
/// on a foreign network anything may answer at the hub's LAN address.
#[derive(Debug, Default)]
pub struct Route {
    lan: u8,
    tailnet: u8,
}

impl Route {
    /// Picks the way of a new connection; true: over the tailnet. `up`: the tunnel is.
    pub fn pick(&mut self, up: bool) -> bool {
        if up && self.lan >= LAN_TRIES && self.tailnet < TAILNET_TRIES {
            self.tailnet += 1;
            return true;
        }
        self.tailnet = 0;
        self.lan = (self.lan + 1).min(LAN_TRIES);
        false
    }

    /// The hub let us in. When this connection ends, one try over the LAN is enough.
    pub fn welcomed(&mut self) {
        self.lan = LAN_TRIES - 1;
        self.tailnet = 0;
    }
}

/// How the client stands, as `shrimp_tailnet_poll` says it (its numbers, in this order).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tunnel {
    Off,
    /// A start, rebind or stop is under way.
    Busy,
    Connecting,
    /// Somebody has to sign in.
    Login,
    /// On the tailnet, without a session with the hub.
    Ready,
    /// The hub's session is there.
    Up,
    Refused,
    /// The control plane did not give it exactly the tag it asked for.
    WrongTag,
    Failed,
    /// It did not stop: only a restart helps.
    Stuck,
}

impl Tunnel {
    pub fn from_shim(n: i32) -> Tunnel {
        use Tunnel::*;
        [
            Off, Busy, Connecting, Login, Ready, Up, Refused, WrongTag, Failed, Stuck,
        ]
        .get(n as usize)
        .copied()
        .unwrap_or(Stuck)
    }
}

/// The most the board does at one step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Do {
    Nothing,
    Start,
    Rebind,
    Stop,
}

/// What the board sees.
#[derive(Clone, Copy, Debug)]
pub struct Now {
    pub ms: i64,
    pub wifi: bool,
    pub tunnel: Tunnel,
    /// Internal RAM: free, and its largest block.
    pub free: u32,
    pub largest: u32,
}

const MINUTE: i64 = 60_000;
/// After an enable, how long the login code may be shown.
const LOGIN_MS: i64 = 10 * MINUTE;
/// Between two operations.
const GAP_MS: i64 = 5_000;
/// The client took 44 KB of internal RAM before its two largest stacks moved out (spike #381).
/// The largest block holds the largest stack left.
const START_FREE: u32 = 48 * 1024;
const START_LARGEST: u32 = 10 * 1024;
/// Below this Wi-Fi and TLS begin to fail for everything else.
const RUN_FREE: u32 = 8 * 1024;
/// Running this long, a start did not crash the board.
const PROVEN_MS: i64 = 10 * MINUTE;
/// Starts that ended in a crash before the client stays off for a boot.
pub const CRASHES: u32 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Hold {
    No,
    /// An error; tried again then.
    Until(i64),
    /// An error only the owner (an enable) or a restart ends.
    Error,
    /// Somebody has to enable it again to see the login code.
    Login,
}

/// Decides when the client runs.
#[derive(Debug)]
pub struct Supervisor {
    on: bool,
    hold: Hold,
    login_until: i64,
    /// A start was asked for and its end not seen yet.
    started: Option<i64>,
    refused: Option<i64>,
    next_op: i64,
    wifi: bool,
    rebind: bool,
    /// The hub answered over the tunnel since the start: address and policy are right.
    reached: bool,
    last: Tunnel,
}

impl Supervisor {
    /// `crashes`: how many starts in a row ended in a crash.
    pub fn new(on: bool, crashes: u32) -> Self {
        Supervisor {
            on,
            hold: if crashes >= CRASHES {
                Hold::Error
            } else {
                Hold::No
            },
            login_until: 0,
            started: None,
            refused: None,
            next_op: 0,
            wifi: false,
            rebind: false,
            reached: false,
            last: Tunnel::Off,
        }
    }

    /// The owner asked for it: every hold ends, and a login code may be shown for a while.
    pub fn enable(&mut self, ms: i64) {
        self.on = true;
        self.hold = Hold::No;
        self.refused = None;
        self.login_until = ms + LOGIN_MS;
    }

    /// Off until the restart that ends what runs.
    pub fn disable(&mut self) {
        self.on = false;
        self.login_until = 0;
    }

    pub fn enabled(&self) -> bool {
        self.on
    }

    /// Whether the login code may be on the screen.
    pub fn shows_login(&self) -> bool {
        self.on && self.hold == Hold::No && self.last == Tunnel::Login
    }

    /// Whether the client should reach for the hub: once to prove it can, then when needed.
    pub fn wants_hub(&self, needed: bool) -> bool {
        self.on && (needed || !self.reached)
    }

    /// The tunnel may carry a connection.
    pub fn usable(&self) -> bool {
        self.on && self.wifi && self.last == Tunnel::Up
    }

    /// The crash count can go: true once per start.
    pub fn proven(&mut self, ms: i64) -> bool {
        let r = self.started.is_some_and(|t| ms - t >= PROVEN_MS);
        if r {
            self.started = None;
        }
        r
    }

    pub fn step(&mut self, now: Now) -> Do {
        self.last = now.tunnel;
        if now.wifi && !self.wifi {
            self.rebind = true;
        }
        self.wifi = now.wifi;
        self.reached |= now.tunnel == Tunnel::Up;
        if now.tunnel != Tunnel::Refused {
            self.refused = None;
        }
        if !self.on || now.tunnel == Tunnel::Busy {
            return Do::Nothing;
        }
        if matches!(self.hold, Hold::Until(t) if now.ms >= t) {
            self.hold = Hold::No;
        }
        match now.tunnel {
            Tunnel::Stuck => self.hold = Hold::Error,
            Tunnel::Off | Tunnel::Failed => {
                if now.tunnel == Tunnel::Failed && self.started.take().is_some() {
                    self.hold = Hold::Until(now.ms + MINUTE);
                }
                if self.hold != Hold::No || !now.wifi || now.ms < self.next_op {
                    return Do::Nothing;
                }
                if now.free < START_FREE || now.largest < START_LARGEST {
                    self.hold = Hold::Until(now.ms + MINUTE);
                    return Do::Nothing;
                }
                self.started = Some(now.ms);
                self.reached = false;
                self.rebind = false;
                return self.op(now, Do::Start);
            }
            Tunnel::WrongTag => self.hold = Hold::Error,
            _ if now.free < RUN_FREE => self.hold = Hold::Until(now.ms + 5 * MINUTE),
            Tunnel::Login if now.ms >= self.login_until => self.hold = Hold::Login,
            Tunnel::Refused if now.ms - *self.refused.get_or_insert(now.ms) >= 10 * MINUTE => {
                self.hold = Hold::Until(now.ms + 15 * MINUTE);
            }
            _ => {}
        }
        if now.tunnel == Tunnel::Stuck || now.ms < self.next_op {
            Do::Nothing
        } else if self.hold != Hold::No {
            self.op(now, Do::Stop)
        } else if self.rebind && now.wifi {
            self.rebind = false;
            self.op(now, Do::Rebind)
        } else {
            Do::Nothing
        }
    }

    fn op(&mut self, now: Now, what: Do) -> Do {
        self.next_op = now.ms + GAP_MS;
        what
    }

    /// The state's name for the owner. `live`: the device talks to its hub (either way).
    pub fn state(&self, live: bool) -> &'static str {
        if !self.on {
            return "off";
        }
        match (self.hold, self.last) {
            // Also without a sign-in in time: another code takes another enable.
            (Hold::Until(_) | Hold::Error | Hold::Login, _) => "error",
            (_, Tunnel::Refused | Tunnel::WrongTag | Tunnel::Stuck) => "error",
            _ if !self.wifi => "waiting",
            (_, Tunnel::Off | Tunnel::Failed) => "waiting",
            (_, Tunnel::Login) => "login",
            (_, Tunnel::Up) => "connected",
            (_, Tunnel::Ready) if self.reached && live => "connected",
            _ => "connecting",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: Now = Now {
        ms: 0,
        wifi: true,
        tunnel: Tunnel::Off,
        free: 80_000,
        largest: 30_000,
    };

    fn at(ms: i64, tunnel: Tunnel) -> Now {
        Now { ms, tunnel, ..GOOD }
    }

    /// Enabled by its owner at 0 and started.
    fn started() -> Supervisor {
        let mut s = Supervisor::new(false, 0);
        assert_eq!(s.step(GOOD), Do::Nothing);
        s.enable(0);
        assert_eq!(s.step(GOOD), Do::Start);
        s
    }

    #[test]
    fn the_setting_reads_back_and_nothing_else_does() {
        for enabled in [true, false] {
            let c = Config {
                hub: "100.64.0.1:7979".parse().unwrap(),
                enabled,
            };
            assert_eq!(decode(&c.encode()), Some(Stored::Config(c)));
        }
        assert_eq!(decode(&FORGET), Some(Stored::Forget));
        for bad in [
            &[][..],
            &[1],
            &[0, 1, 100, 64, 0, 1, 31, 43],
            &[2, 1, 100, 64, 0, 1, 31, 43],
            &[1, 3, 100, 64, 0, 1, 31, 43],
            &[1, 2, 100, 64, 0, 1, 31, 43],
            &[1, 1, 100, 64, 0, 1, 31, 43, 0],
        ] {
            assert_eq!(decode(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_lan_goes_first_and_is_asked_again() {
        let mut r = Route::default();
        let picks: Vec<bool> = (0..9).map(|_| r.pick(true)).collect();
        let (l, t) = (false, true);
        assert_eq!(picks, [l, l, l, t, t, l, t, t, l]);
        r.welcomed();
        assert_eq!([r.pick(true), r.pick(true)], [l, t]);
    }

    #[test]
    fn without_the_tunnel_every_try_is_the_lan() {
        let mut r = Route::default();
        assert!((0..20).all(|_| !r.pick(false)));
        assert!(r.pick(true), "its turn is due as soon as the tunnel is up");
    }

    #[test]
    fn off_never_starts() {
        let mut s = Supervisor::new(false, 0);
        assert!((0..100).all(|i| s.step(at(i * 60_000, Tunnel::Off)) == Do::Nothing));
        assert_eq!(s.state(true), "off");
    }

    #[test]
    fn a_login_code_only_after_an_enable_and_not_for_long() {
        let mut s = started();
        assert_eq!(s.step(at(10_000, Tunnel::Login)), Do::Nothing);
        assert!(s.shows_login());
        assert_eq!(s.step(at(LOGIN_MS, Tunnel::Login)), Do::Stop);
        assert!(!s.shows_login());
        assert_eq!(s.step(at(LOGIN_MS * 9, Tunnel::Off)), Do::Nothing);
        assert_eq!(s.state(true), "error");
        s.enable(LOGIN_MS * 9);
        assert_eq!(s.step(at(LOGIN_MS * 9, Tunnel::Off)), Do::Start);

        // A boot with an identity that no longer counts asks nobody.
        let mut s = Supervisor::new(true, 0);
        assert_eq!(s.step(at(1_000, Tunnel::Off)), Do::Start);
        assert_eq!(s.step(at(20_000, Tunnel::Login)), Do::Stop);
        assert!(!s.shows_login());
    }

    #[test]
    fn another_tag_ends_it_for_good() {
        let mut s = started();
        assert_eq!(s.step(at(10_000, Tunnel::WrongTag)), Do::Stop);
        assert!(!s.usable());
        for i in 1..100 {
            assert_eq!(s.step(at(i * MINUTE, Tunnel::Off)), Do::Nothing);
        }
        assert_eq!(s.state(true), "error");
    }

    #[test]
    fn low_memory_holds_a_start_and_ends_a_run() {
        let mut s = Supervisor::new(true, 0);
        let low = Now {
            free: START_FREE - 1,
            ..GOOD
        };
        assert_eq!(s.step(low), Do::Nothing);
        assert_eq!(s.state(true), "error");
        assert_eq!(s.step(at(MINUTE - 1, Tunnel::Off)), Do::Nothing);
        assert_eq!(s.step(at(MINUTE, Tunnel::Off)), Do::Start);
        let t = 2 * MINUTE;
        let low = Now {
            free: RUN_FREE - 1,
            ..at(t, Tunnel::Up)
        };
        assert_eq!(s.step(low), Do::Stop);
        assert_eq!(s.step(at(t + 4 * MINUTE, Tunnel::Off)), Do::Nothing);
        assert_eq!(s.step(at(t + 5 * MINUTE, Tunnel::Off)), Do::Start);
    }

    #[test]
    fn a_failed_start_waits() {
        let mut s = started();
        assert_eq!(s.step(at(6_000, Tunnel::Failed)), Do::Nothing);
        assert_eq!(s.state(true), "error");
        assert_eq!(s.step(at(60_000, Tunnel::Failed)), Do::Nothing);
        assert_eq!(s.step(at(66_000, Tunnel::Failed)), Do::Start);
    }

    #[test]
    fn a_refusal_is_given_time_then_paused() {
        let mut s = started();
        assert_eq!(s.step(at(MINUTE, Tunnel::Refused)), Do::Nothing);
        assert_eq!(s.step(at(11 * MINUTE - 1, Tunnel::Refused)), Do::Nothing);
        assert_eq!(s.step(at(11 * MINUTE, Tunnel::Refused)), Do::Stop);
        assert_eq!(s.step(at(25 * MINUTE, Tunnel::Off)), Do::Nothing);
        assert_eq!(s.step(at(26 * MINUTE, Tunnel::Off)), Do::Start);
    }

    #[test]
    fn a_new_network_rebinds_once_with_a_gap() {
        let mut s = started();
        assert_eq!(s.step(at(20_000, Tunnel::Up)), Do::Nothing);
        assert!(s.usable());
        let gone = Now {
            wifi: false,
            ..at(21_000, Tunnel::Up)
        };
        assert_eq!(s.step(gone), Do::Nothing);
        assert!(!s.usable());
        assert_eq!(s.state(false), "waiting");
        assert_eq!(s.step(at(22_000, Tunnel::Up)), Do::Rebind);
        assert_eq!(s.step(gone), Do::Nothing);
        assert_eq!(s.step(at(23_000, Tunnel::Up)), Do::Nothing);
        assert_eq!(s.step(at(27_000, Tunnel::Up)), Do::Rebind);
        assert_eq!(s.step(at(40_000, Tunnel::Up)), Do::Nothing);
    }

    #[test]
    fn a_stuck_client_is_left_alone() {
        let mut s = started();
        for i in 1..50 {
            assert_eq!(s.step(at(i * MINUTE, Tunnel::Stuck)), Do::Nothing);
        }
        s.enable(60 * MINUTE);
        assert_eq!(s.step(at(60 * MINUTE, Tunnel::Stuck)), Do::Nothing);
        assert_eq!(s.state(true), "error");
    }

    #[test]
    fn crashes_keep_it_off_until_an_enable() {
        let mut s = Supervisor::new(true, CRASHES);
        assert_eq!(s.step(GOOD), Do::Nothing);
        assert_eq!(s.state(true), "error");
        s.enable(0);
        assert_eq!(s.step(GOOD), Do::Start);
        assert!(!s.proven(PROVEN_MS - 1));
        assert!(s.proven(PROVEN_MS));
        assert!(!s.proven(PROVEN_MS * 2));
    }

    #[test]
    fn it_reaches_for_the_hub_once_then_only_when_needed() {
        let mut s = started();
        s.step(at(10_000, Tunnel::Ready));
        assert!(s.wants_hub(false));
        assert_eq!(s.state(true), "connecting");
        s.step(at(20_000, Tunnel::Up));
        assert_eq!(s.state(true), "connected");
        s.step(at(30_000, Tunnel::Ready));
        assert!(!s.wants_hub(false) && s.wants_hub(true));
        assert_eq!((s.state(true), s.state(false)), ("connected", "connecting"));
    }

    #[test]
    fn after_a_disable_nothing_moves() {
        let mut s = started();
        s.step(at(20_000, Tunnel::Up));
        s.disable();
        assert!(!s.enabled() && !s.usable());
        assert_eq!(s.step(at(30_000, Tunnel::Up)), Do::Nothing);
        assert_eq!(s.state(true), "off");
    }

    #[test]
    fn the_shims_numbers() {
        assert_eq!(Tunnel::from_shim(0), Tunnel::Off);
        assert_eq!(Tunnel::from_shim(9), Tunnel::Stuck);
        assert_eq!(Tunnel::from_shim(-1), Tunnel::Stuck);
    }
}
