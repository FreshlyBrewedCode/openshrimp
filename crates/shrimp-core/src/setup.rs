//! Device setup over USB (ADR 0010 section 4): the Wi-Fi network, its password and the hub's
//! address live in NVS, written over the serial console by `openshrimp device setup`, instead of
//! being baked into the image. No I/O here: the firmware feeds commands and Wi-Fi events in and
//! carries out the [`Action`]s; the tests drive the same state machine.
//!
//! - **The record** ([`KEY`] in the namespace `shrimp`): one blob holding all three values, so a
//!   write is atomic (NVS replaces a key whole) and a power cut leaves the old record or the new
//!   one, never half of each. Only this key is ever written or removed by setup: the device key,
//!   the version 2 binding, the pinned hub and the settings stay as they are
//!   ([`crate::link::store`]).
//! - **The migration** ([`boot`]): a firmware built with the values (`OPENSHRIMP_WIFI_SSID`,
//!   `OPENSHRIMP_WIFI_PASS`, `OPENSHRIMP_WS_URL`, today's private builds) writes them into NVS on
//!   the first boot that finds none there; from then on NVS wins. A firmware built without them
//!   (the default) comes up in "Set me up over USB" when NVS has none.
//! - **The commands** ([`parse`]): `setup ssid=<hex> pass=<hex> hub=<hex> crc=<crc32>` (each
//!   value hex encoded, so spaces, `=` and any UTF-8 survive the line; `hub=` alone changes only
//!   the hub's address; the CRC-32 of everything before ` crc=` last, so a line cut short, or a
//!   half-typed line the host's next newline ends, is refused instead of kept shorter),
//!   `setup-status`, `wifi-scan`, `setup-clear`. Errors are short codes; no reply, log line or
//!   `Debug` ever carries the password.
//! - **The trial** ([`Setup`]): new Wi-Fi values are tried before they are kept. They are
//!   saved only once the station has joined with them (has an address); a wrong password, a
//!   network that is not there, or no join within [`TRIAL_MS`] puts the old values back (or "Set
//!   me up over USB" if there were none). A change of the hub's address alone is saved at once:
//!   there is nothing to try that the device could tell apart from a hub that is down.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::link::store::Store;
use crate::time::Ms;

/// The NVS key of the setup record (namespace `shrimp`, next to the keys of
/// [`crate::link::store`]).
pub const KEY: &str = crate::link::store::SETUP;
/// The record's format.
const VERSION: u8 = 1;

/// An SSID is at most 32 bytes (802.11).
pub const SSID_MAX: usize = 32;
/// A WPA passphrase is 8 to 63 printable ASCII characters; 64 hex digits are the key itself.
pub const PASS_MIN: usize = 8;
pub const PASS_MAX: usize = 64;
/// The hub's address (`ws://host:port/device`) is kept to this many bytes.
pub const HUB_MAX: usize = 128;
/// The largest record (the version byte, three lengths, three values).
pub const RECORD_MAX: usize = 4 + SSID_MAX + PASS_MAX + HUB_MAX;
/// The longest command line the console takes (`setup` with the three values hex encoded).
pub const LINE_MAX: usize = 512;

/// New Wi-Fi values have this long to join before the old ones come back (ms).
pub const TRIAL_MS: Ms = 30_000;
/// Disconnects that say the password is wrong, or that the network is not there, before the
/// trial gives up early.
pub const AUTH_FAILS: u8 = 3;
pub const NOT_FOUND: u8 = 3;

/// What the device joins and connects to.
#[derive(Clone, PartialEq, Eq)]
pub struct Net {
    pub ssid: String,
    /// Empty for an open network.
    pub pass: String,
    /// The hub's device URL (`ws://192.0.2.10:7979/device`).
    pub hub: String,
}

/// Never the password, and not the network's name either (the log is shared, redacted).
impl core::fmt::Debug for Net {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(
            f,
            "Net {{ ssid: <{} bytes>, pass: <{}>, hub: <{} bytes> }}",
            self.ssid.len(),
            if self.pass.is_empty() { "none" } else { "set" },
            self.hub.len()
        )
    }
}

/// Why a value is refused (the reply's code).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Invalid {
    Ssid,
    Pass,
    Hub,
}

impl Invalid {
    pub fn code(self) -> &'static str {
        match self {
            Invalid::Ssid => "bad-ssid",
            Invalid::Pass => "bad-password",
            Invalid::Hub => "bad-hub",
        }
    }
}

/// An SSID: 1 to 32 bytes of UTF-8 (the Wi-Fi driver takes it as a string), no NUL.
pub fn check_ssid(s: &str) -> Result<(), Invalid> {
    if s.is_empty() || s.len() > SSID_MAX || s.contains('\0') {
        return Err(Invalid::Ssid);
    }
    Ok(())
}

/// A password: none (an open network), 8 to 63 printable ASCII characters, or 64 hex digits.
pub fn check_pass(s: &str) -> Result<(), Invalid> {
    let printable = s.bytes().all(|b| (0x20..=0x7e).contains(&b));
    let ok = match s.len() {
        0 => true,
        n if (PASS_MIN..PASS_MAX).contains(&n) => printable,
        PASS_MAX => s.bytes().all(|b| b.is_ascii_hexdigit()),
        _ => false,
    };
    if ok {
        Ok(())
    } else {
        Err(Invalid::Pass)
    }
}

/// The hub's address: `ws://` and a host, printable ASCII without spaces or `|` (the status
/// line's separator), at most [`HUB_MAX`] bytes.
pub fn check_hub(s: &str) -> Result<(), Invalid> {
    let rest = s.strip_prefix("ws://").ok_or(Invalid::Hub)?;
    let host_ok = !rest.is_empty() && !rest.starts_with('/') && !rest.starts_with(':');
    let chars_ok = s.bytes().all(|b| (0x21..=0x7e).contains(&b) && b != b'|');
    if s.len() > HUB_MAX || !host_ok || !chars_ok {
        return Err(Invalid::Hub);
    }
    Ok(())
}

impl Net {
    pub fn new(ssid: &str, pass: &str, hub: &str) -> Result<Net, Invalid> {
        check_ssid(ssid)?;
        check_pass(pass)?;
        check_hub(hub)?;
        Ok(Net {
            ssid: ssid.into(),
            pass: pass.into(),
            hub: hub.into(),
        })
    }

    /// The values a firmware was built with (`option_env!`), if it was built with any: the
    /// network and the hub both given and not empty. `Some(Err)`: given but not usable.
    pub fn from_build(
        ssid: Option<&str>,
        pass: Option<&str>,
        hub: Option<&str>,
    ) -> Option<Result<Net, Invalid>> {
        let ssid = ssid.filter(|s| !s.is_empty())?;
        let hub = hub.filter(|s| !s.is_empty())?;
        Some(Net::new(ssid, pass.unwrap_or(""), hub))
    }

    /// The record's bytes.
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(RECORD_MAX);
        out.push(VERSION);
        for v in [&self.ssid, &self.pass, &self.hub] {
            out.push(v.len() as u8);
            out.extend_from_slice(v.as_bytes());
        }
        out
    }

    /// A record read back: None unless it is exactly one well-formed record of this version
    /// whose values pass the same checks as a command's.
    pub fn decode(b: &[u8]) -> Option<Net> {
        let (&v, mut rest) = b.split_first()?;
        if v != VERSION {
            return None;
        }
        let mut field = || -> Option<&str> {
            let (&n, r) = rest.split_first()?;
            let n = n as usize;
            if r.len() < n {
                return None;
            }
            let (value, r) = r.split_at(n);
            rest = r;
            core::str::from_utf8(value).ok()
        };
        let (ssid, pass, hub) = (field()?, field()?, field()?);
        if !rest.is_empty() {
            return None;
        }
        Net::new(ssid, pass, hub).ok()
    }
}

/// What NVS holds under [`KEY`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Loaded {
    None,
    Some(Net),
    /// A record of this version that does not read (damaged, values that do not pass).
    Malformed,
    /// Nothing is known: NVS did not answer, the blob is longer than any record, or it is a
    /// record of another version (a later firmware's). Nothing is written over it by a build's
    /// values; a `setup` command still replaces it.
    Unreadable,
}

pub fn load<S: Store>(s: &S) -> Loaded {
    let mut buf = [0u8; RECORD_MAX];
    match s.get(KEY, &mut buf) {
        Ok(None) => Loaded::None,
        Ok(Some(n)) if n > 0 && buf[0] != VERSION => Loaded::Unreadable,
        Ok(Some(n)) => Net::decode(&buf[..n]).map_or(Loaded::Malformed, Loaded::Some),
        Err(_) => Loaded::Unreadable,
    }
}

/// Writes the record (one key: atomic). Nothing else in the namespace changes.
pub fn save<S: Store>(s: &mut S, net: &Net) -> Result<(), S::Error> {
    s.set(KEY, &net.encode())
}

/// Removes the record (`setup-clear`). Nothing else in the namespace changes.
pub fn clear<S: Store>(s: &mut S) -> Result<(), S::Error> {
    s.remove(KEY)
}

/// Where the values in use came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    /// Set over USB, or migrated from a build on an earlier boot.
    Nvs,
    /// This build's values (written to NVS on this boot, unless NVS did not answer).
    Build,
    /// Nothing: "Set me up over USB".
    None,
}

impl Source {
    pub fn name(self) -> &'static str {
        match self {
            Source::Nvs => "nvs",
            Source::Build => "build",
            Source::None => "none",
        }
    }
}

/// What the device starts with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Boot {
    pub net: Option<Net>,
    pub source: Source,
    /// Write `net` to NVS now (the migration).
    pub write: bool,
}

/// The migration rule. NVS wins whenever it holds a record; a build's values are used (and
/// written) only when it holds none (or a record that does not read as one). When NVS did not
/// answer, a build's values are used for this boot and nothing is written.
pub fn boot(stored: Loaded, baked: Option<Net>) -> Boot {
    match stored {
        Loaded::Some(net) => Boot {
            net: Some(net),
            source: Source::Nvs,
            write: false,
        },
        Loaded::Unreadable => Boot {
            source: if baked.is_some() {
                Source::Build
            } else {
                Source::None
            },
            net: baked,
            write: false,
        },
        Loaded::None | Loaded::Malformed => match baked {
            Some(net) => Boot {
                net: Some(net),
                source: Source::Build,
                write: true,
            },
            None => Boot {
                net: None,
                source: Source::None,
                write: false,
            },
        },
    }
}

// ---------------------------------------------------------------------------------------------
// The commands

/// A setup command from the serial console.
#[derive(Clone, PartialEq, Eq)]
pub enum Command {
    /// New Wi-Fi values (tried, then kept), with the hub's address or keeping the stored one.
    Wifi {
        ssid: String,
        pass: String,
        hub: Option<String>,
    },
    /// The hub's address alone (kept at once).
    Hub(String),
    Status,
    Scan,
    Clear,
}

impl core::fmt::Debug for Command {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Command::Wifi { hub, .. } => write!(f, "Wifi {{ .., hub: {} }}", hub.is_some()),
            Command::Hub(_) => f.write_str("Hub(..)"),
            Command::Status => f.write_str("Status"),
            Command::Scan => f.write_str("Scan"),
            Command::Clear => f.write_str("Clear"),
        }
    }
}

/// Why a setup line was refused (the reply's code).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParseError {
    /// Not the command's shape: unknown or repeated keys, a word that is not `key=value`, words
    /// after a command that takes none, a password without a network.
    BadLine,
    /// A value that is not hex, or not UTF-8 once decoded.
    BadHex,
    /// The CRC does not match the line (cut short, or two lines run together).
    BadCrc,
    Invalid(Invalid),
    /// The line was longer than [`LINE_MAX`] (the console dropped it whole).
    TooLong,
}

impl ParseError {
    pub fn code(self) -> &'static str {
        match self {
            ParseError::BadLine => "bad-line",
            ParseError::BadHex => "bad-hex",
            ParseError::BadCrc => "bad-crc",
            ParseError::Invalid(i) => i.code(),
            ParseError::TooLong => "too-long",
        }
    }
}

/// Whether a line is one of setup's (the console hands those to [`parse`]); also true for the
/// start of an over-long line, so it can be answered `too-long`.
pub fn is_setup(line: &[u8]) -> bool {
    let first = line
        .iter()
        .position(|b| b.is_ascii_whitespace())
        .map_or(line, |i| &line[..i]);
    matches!(
        first,
        b"setup" | b"setup-status" | b"wifi-scan" | b"setup-clear"
    )
}

/// Decodes hex (either case) into UTF-8.
pub fn unhex(s: &str) -> Option<String> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    let digit = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    };
    let bytes: Option<Vec<u8>> = s
        .as_bytes()
        .chunks(2)
        .map(|p| Some(digit(p[0])? << 4 | digit(p[1])?))
        .collect();
    String::from_utf8(bytes?).ok()
}

/// Lower-case hex of the bytes (the SSID in replies).
pub fn hex(s: &[u8]) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// One of setup's lines as a command. None if the line is not one of setup's (another console
/// command). The values never reach an error: only the code does.
pub fn parse(line: &str) -> Option<Result<Command, ParseError>> {
    let mut words = line.split_ascii_whitespace();
    let first = words.next()?;
    let bare = |c: Command, mut words: core::str::SplitAsciiWhitespace| {
        if words.next().is_some() {
            Err(ParseError::BadLine)
        } else {
            Ok(c)
        }
    };
    Some(match first {
        "setup-status" => bare(Command::Status, words),
        "wifi-scan" => bare(Command::Scan, words),
        "setup-clear" => bare(Command::Clear, words),
        "setup" => parse_setup(line.trim()),
        _ => return None,
    })
}

/// The `setup` line a host sends: the network and its password, the hub's address, or both
/// (the CLI's own encoder is in the hub, `device-setup.ts`; this one is the reference).
pub fn line(ssid_pass: Option<(&str, &str)>, hub: Option<&str>) -> String {
    let mut body = String::from("setup");
    if let Some((ssid, pass)) = ssid_pass {
        body.push_str(&format!(
            " ssid={} pass={}",
            hex(ssid.as_bytes()),
            hex(pass.as_bytes())
        ));
    }
    if let Some(h) = hub {
        body.push_str(&format!(" hub={}", hex(h.as_bytes())));
    }
    let crc = crate::preview::crc32(body.as_bytes());
    format!("{body} crc={crc:08x}")
}

fn parse_setup(line: &str) -> Result<Command, ParseError> {
    let (body, crc) = line.rsplit_once(" crc=").ok_or(ParseError::BadLine)?;
    if crc.len() != 8 || !crc.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ParseError::BadLine);
    }
    let crc = u32::from_str_radix(crc, 16).map_err(|_| ParseError::BadLine)?;
    if crate::preview::crc32(body.as_bytes()) != crc {
        return Err(ParseError::BadCrc);
    }
    let mut words = body.split_ascii_whitespace();
    if words.next() != Some("setup") {
        return Err(ParseError::BadLine);
    }
    let (mut ssid, mut pass, mut hub) = (None, None, None);
    let mut any = false;
    for w in words {
        any = true;
        let (k, v) = w.split_once('=').ok_or(ParseError::BadLine)?;
        let slot = match k {
            "ssid" => &mut ssid,
            "pass" => &mut pass,
            "hub" => &mut hub,
            _ => return Err(ParseError::BadLine),
        };
        if slot.is_some() {
            return Err(ParseError::BadLine);
        }
        *slot = Some(unhex(v).ok_or(ParseError::BadHex)?);
    }
    if !any {
        return Err(ParseError::BadLine);
    }
    if let Some(h) = &hub {
        check_hub(h).map_err(ParseError::Invalid)?;
    }
    match (ssid, pass) {
        (Some(ssid), Some(pass)) => {
            check_ssid(&ssid).map_err(ParseError::Invalid)?;
            check_pass(&pass).map_err(ParseError::Invalid)?;
            Ok(Command::Wifi { ssid, pass, hub })
        }
        (None, None) => Ok(Command::Hub(hub.ok_or(ParseError::BadLine)?)),
        // A network needs its password (empty for an open one: `pass=`), and a password its
        // network.
        _ => Err(ParseError::BadLine),
    }
}

// ---------------------------------------------------------------------------------------------
// The trial

/// What a Wi-Fi disconnect's reason code says (ESP-IDF's `wifi_err_reason_t`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// The password (or the key exchange) failed.
    Auth,
    /// No network of that name answered.
    NotFound,
    Other,
}

pub fn classify(code: u16) -> Reason {
    match code {
        // AUTH_EXPIRE, MIC_FAILURE, 4WAY_HANDSHAKE_TIMEOUT, AUTH_FAIL, HANDSHAKE_TIMEOUT
        2 | 14 | 15 | 202 | 204 => Reason::Auth,
        // NO_AP_FOUND, …_W_COMPATIBLE_SECURITY, …_IN_AUTHMODE_THRESHOLD, …_IN_RSSI_THRESHOLD
        201 | 210 | 211 | 212 => Reason::NotFound,
        _ => Reason::Other,
    }
}

/// How a trial ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Joined,
    WrongPassword,
    NotFound,
    Timeout,
}

impl Outcome {
    pub fn code(self) -> &'static str {
        match self {
            Outcome::Joined => "joined",
            Outcome::WrongPassword => "wrong-password",
            Outcome::NotFound => "no-network",
            Outcome::Timeout => "timeout",
        }
    }
}

/// New values being tried.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Trial {
    net: Net,
    since: Ms,
    auth: u8,
    not_found: u8,
    /// The last disconnect's reason code (for the reply).
    last: Option<u16>,
}

/// What the firmware does next.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    /// Join with these values (the station reconfigured; the hub's link starts over).
    Join(Net),
    /// Write the record.
    Save(Net),
    /// Remove the record.
    Clear,
    /// Leave the network: nothing to join ("Set me up over USB").
    Leave,
    /// Scan for networks (`SETUP|ap|…` lines, then `SETUP|scan|done`).
    Scan,
    /// Print the status line ([`Setup::status`]).
    Status,
    /// Watch for the hub: say `SETUP|hub|reached` when the next connection opens.
    WatchHub,
    /// A line for the host (`SETUP|…`; never a password).
    Reply(String),
}

/// What [`Setup::status`] needs from the rest of the device.
#[derive(Clone, Copy, Debug, Default)]
pub struct Live {
    pub wifi_up: bool,
    pub link_open: bool,
    pub paired: bool,
}

/// The setup's state: the values in use, where they came from, a trial under way and how the
/// last one ended.
#[derive(Clone, Debug)]
pub struct Setup {
    net: Option<Net>,
    source: Source,
    /// This build carries values of its own (the migration build).
    baked: bool,
    trial: Option<Trial>,
    last: Option<Outcome>,
}

/// A reply line.
pub fn reply(parts: &[&str]) -> String {
    let mut s = String::from("SETUP");
    for p in parts {
        s.push('|');
        s.push_str(p);
    }
    s
}

impl Setup {
    pub fn new(boot: &Boot, baked: bool) -> Setup {
        Setup {
            net: boot.net.clone(),
            source: boot.source,
            baked,
            trial: None,
            last: None,
        }
    }

    /// The values in use (the trial's while one runs): what the station joins.
    pub fn joining(&self) -> Option<&Net> {
        self.trial.as_ref().map(|t| &t.net).or(self.net.as_ref())
    }

    /// The values kept.
    pub fn kept(&self) -> Option<&Net> {
        self.net.as_ref()
    }

    pub fn trying(&self) -> bool {
        self.trial.is_some()
    }

    /// Nothing to join: "Set me up over USB".
    pub fn not_set_up(&self) -> bool {
        self.joining().is_none()
    }

    /// When the trial gives up (ms), if one runs.
    pub fn deadline(&self) -> Option<Ms> {
        self.trial.as_ref().map(|t| t.since + TRIAL_MS)
    }

    /// A command from the console.
    pub fn command(&mut self, cmd: Command, now: Ms) -> Vec<Action> {
        match cmd {
            Command::Status => alloc::vec![Action::Status],
            Command::Scan => alloc::vec![Action::Scan],
            Command::Clear => {
                self.net = None;
                self.trial = None;
                self.source = Source::None;
                self.last = None;
                alloc::vec![
                    Action::Clear,
                    Action::Leave,
                    Action::Reply(reply(&["cleared"]))
                ]
            }
            Command::Hub(hub) => {
                let Some(mut net) = self.joining().cloned() else {
                    return alloc::vec![Action::Reply(reply(&["error", "no-wifi"]))];
                };
                net.hub = hub;
                match &mut self.trial {
                    // Trying new Wi-Fi: the hub goes with it (kept when it joins).
                    Some(t) => {
                        t.net = net.clone();
                        alloc::vec![
                            Action::Join(net),
                            Action::Reply(reply(&["accepted", "trying"]))
                        ]
                    }
                    None => {
                        self.net = Some(net.clone());
                        self.source = Source::Nvs;
                        alloc::vec![
                            Action::Save(net.clone()),
                            Action::Join(net),
                            Action::WatchHub,
                            Action::Reply(reply(&["saved", "hub"]))
                        ]
                    }
                }
            }
            Command::Wifi { ssid, pass, hub } => {
                let Some(hub) = hub.or_else(|| self.joining().map(|n| n.hub.clone())) else {
                    return alloc::vec![Action::Reply(reply(&["error", "no-hub"]))];
                };
                let net = Net { ssid, pass, hub };
                self.last = None;
                self.trial = Some(Trial {
                    net: net.clone(),
                    since: now,
                    auth: 0,
                    not_found: 0,
                    last: None,
                });
                alloc::vec![
                    Action::Join(net),
                    Action::Reply(reply(&["accepted", "trying"]))
                ]
            }
        }
    }

    /// The station joined (it has an address).
    pub fn wifi_up(&mut self) -> Vec<Action> {
        let Some(t) = self.trial.take() else {
            return Vec::new();
        };
        self.net = Some(t.net.clone());
        self.source = Source::Nvs;
        self.last = Some(Outcome::Joined);
        alloc::vec![
            Action::Save(t.net),
            Action::WatchHub,
            Action::Reply(reply(&["joined"]))
        ]
    }

    /// The station dropped or a join failed, with ESP-IDF's reason code.
    pub fn disconnected(&mut self, code: u16) -> Vec<Action> {
        let Some(t) = self.trial.as_mut() else {
            return Vec::new();
        };
        t.last = Some(code);
        match classify(code) {
            Reason::Auth => t.auth += 1,
            Reason::NotFound => t.not_found += 1,
            Reason::Other => {}
        }
        if t.auth >= AUTH_FAILS {
            self.give_up(Outcome::WrongPassword)
        } else if t.not_found >= NOT_FOUND {
            self.give_up(Outcome::NotFound)
        } else {
            Vec::new()
        }
    }

    /// Time passes: a trial that has not joined within [`TRIAL_MS`] gives up.
    pub fn tick(&mut self, now: Ms) -> Vec<Action> {
        match self.deadline() {
            Some(d) if now >= d => self.give_up(Outcome::Timeout),
            _ => Vec::new(),
        }
    }

    /// The trial failed: the old values come back (or none: "Set me up over USB").
    fn give_up(&mut self, why: Outcome) -> Vec<Action> {
        let Some(t) = self.trial.take() else {
            return Vec::new();
        };
        self.last = Some(why);
        let reason = t.last.map(|r| format!("reason={r}"));
        let mut parts = alloc::vec!["fail", why.code()];
        if let Some(r) = &reason {
            parts.push(r);
        }
        let back = match &self.net {
            Some(old) => Action::Join(old.clone()),
            None => Action::Leave,
        };
        alloc::vec![
            Action::Reply(reply(&parts)),
            back,
            Action::Reply(reply(&[
                "kept",
                if self.net.is_some() { "old" } else { "none" }
            ]))
        ]
    }

    /// The `setup-status` line: what is set (the network's name in hex; whether a password is
    /// set, never the password), where it came from, and where the device is now.
    pub fn status(&self, live: Live) -> String {
        let state = if self.trial.is_some() {
            "trying"
        } else if self.net.is_none() {
            "not-set-up"
        } else if live.wifi_up {
            "joined"
        } else {
            "joining"
        };
        let kept = self.net.as_ref();
        let ssid = format!(
            "ssid={}",
            kept.map_or(String::new(), |n| hex(n.ssid.as_bytes()))
        );
        let pass = format!(
            "pass={}",
            match kept {
                None => "none",
                Some(n) if n.pass.is_empty() => "open",
                Some(_) => "set",
            }
        );
        let hub = format!("hub={}", kept.map_or("", |n| n.hub.as_str()));
        let source = format!("source={}", self.source.name());
        let baked = format!("baked={}", if self.baked { "yes" } else { "no" });
        let wifi = format!("wifi={}", if live.wifi_up { "up" } else { "down" });
        let link = format!("link={}", if live.link_open { "open" } else { "down" });
        let paired = format!("paired={}", if live.paired { "yes" } else { "no" });
        let last = format!("last={}", self.last.map_or("none", |o| o.code()));
        reply(&[
            "status",
            &format!("state={state}"),
            &ssid,
            &pass,
            &hub,
            &source,
            &baked,
            &wifi,
            &link,
            &paired,
            &last,
        ])
    }
}

/// A scanned network as its reply line: the name in hex, the signal, whether it needs a
/// password.
pub fn ap_line(ssid: &str, rssi: i8, open: bool) -> String {
    reply(&[
        "ap",
        &format!("ssid={}", hex(ssid.as_bytes())),
        &format!("rssi={rssi}"),
        &format!("auth={}", if open { "open" } else { "password" }),
    ])
}

#[cfg(test)]
mod tests;
