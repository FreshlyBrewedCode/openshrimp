//! Safe mode (#105; the device review's finding 11): the boot counter, the boot's stages and who
//! gets the blame, and what a boot after failures turns on. Pure: the firmware keeps the
//! [`Record`] in RTC memory that survives a reset (`boot.rs` there), reads the reset reason and
//! does what [`decide`] says.
//!
//! - **Stages** ([`Stage`]): the firmware brings the device up in order (power, panel, the
//!   splash, storage, the network, touch, audio) and writes the stage it enters before it starts
//!   it. A boot that dies (a panic, a watchdog) leaves that stage in the record: the next boot
//!   knows what was in progress.
//! - **Healthy** ([`healthy`]): the main loop has drawn [`HEALTHY_FRAMES`] and [`HEALTHY_MS`]
//!   have passed since boot. Reaching the hub is **not** part of it: a hub that is away never
//!   pushes the device into safe mode. A healthy boot in normal mode clears the counter.
//! - **The counter** ([`Record::fails`]): consecutive boots that ended in a fault reset (a panic,
//!   a watchdog, a CPU lock-up) before they were healthy. A clean restart, a deep-sleep wake, a
//!   brownout or an unknown reset neither counts nor clears; a power-on, an unreadable record
//!   and a new image (a flash over USB or, later, over the air) start from zero.
//! - **Safe mode** ([`Mode::Safe`]): after [`FAILS_TO_SAFE`] failures in a row. The panel, the
//!   splash's safe card, the serial console, and the network unless the stage that failed is
//!   storage or the network itself; the suspect and everything after it stay off ([`Mode::on`]).
//! - **Halt** ([`Mode::Halt`]): the power or the panel failed (nothing can be shown), or safe
//!   mode itself died before it was healthy. The console only, a slow retry ([`backoff_ms`]).
//! - **Leaving:** the owner's clean reboot (serial `reboot`, or left and right held together,
//!   [`Leave`]) tries one normal boot ([`Ask::Normal`]); a new image clears everything.
//!
//! Over-the-air updates (ADR 0015, proposed): a new image proves itself with [`proven`] (healthy
//! **and** `welcome` over `NK` from its pinned hub, within [`PROOF_MS`]); one that dies before
//! is rolled back by the bootloader at its first fault reset, long before [`FAILS_TO_SAFE`]. The
//! image before then boots with a record written by another image: [`decide`] starts it from
//! zero. Safe mode is for an image that has nothing to roll back to.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::buttons::Button;
use crate::preview::crc32;
use crate::time::Ms;

/// Failed boots in a row before safe mode (the device review's proposal: 3). Two could be bad
/// luck (a power glitch while the radio starts); three of the same kind are a loop.
pub const FAILS_TO_SAFE: u8 = 3;
/// A boot is healthy this long after it started (ms): twice the main loop's watchdog (30 s), so
/// a hang that starts at boot has fired before the boot counts as healthy.
pub const HEALTHY_MS: Ms = 60_000;
/// … and once the main loop has drawn this many frames (the frame path works, not only the
/// boot's first card).
pub const HEALTHY_FRAMES: u32 = 1;
/// An update must prove itself within this long of its boot (ADR 0015).
pub const PROOF_MS: Ms = 120_000;
/// Left and right held together this long (ms), then let go: leave safe mode.
pub const LEAVE_HOLD_MS: Ms = 3_000;
/// … but not longer than this: a pair still held then is a weight or a case, not a person.
pub const LEAVE_STUCK_MS: Ms = 15_000;
/// A halt's retries: 1, 5, 15 minutes, then every hour.
pub const BACKOFF_MS: [u32; 4] = [60_000, 300_000, 900_000, 3_600_000];

/// The boot's stages, in order. A record names the one in progress.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum Stage {
    /// The PMIC on I2C: the rails, the battery, the power key.
    Power = 1,
    /// The panel powered, reset and initialised; the screen's buffers.
    Panel,
    /// The first card on the panel; the buttons.
    Splash,
    /// NVS: the settings, KEY held at boot.
    Storage,
    /// Wi-Fi, the device key, the link's plan.
    Network,
    /// The touch controller and its task.
    Touch,
    /// The microphone codec answers on I2C (the capture itself starts at the first listen).
    Audio,
    /// Every stage done: the main loop runs, not healthy yet.
    Up,
    /// Healthy ([`healthy`]).
    Healthy,
}

impl Stage {
    pub const ALL: [Stage; 9] = [
        Stage::Power,
        Stage::Panel,
        Stage::Splash,
        Stage::Storage,
        Stage::Network,
        Stage::Touch,
        Stage::Audio,
        Stage::Up,
        Stage::Healthy,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Stage::Power => "power",
            Stage::Panel => "panel",
            Stage::Splash => "splash",
            Stage::Storage => "storage",
            Stage::Network => "network",
            Stage::Touch => "touch",
            Stage::Audio => "audio",
            Stage::Up => "up",
            Stage::Healthy => "healthy",
        }
    }

    pub fn parse(s: &str) -> Option<Stage> {
        Stage::ALL.into_iter().find(|t| t.name() == s)
    }

    fn from_u8(v: u8) -> Option<Stage> {
        Stage::ALL.into_iter().find(|t| *t as u8 == v)
    }

    /// One of the boot's own stages (a test failure can be put there).
    pub fn boot(self) -> bool {
        self < Stage::Up
    }
}

/// Why the chip reset: ESP-IDF's `esp_reset_reason_t` (5.5), in its order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Reset {
    Unknown = 0,
    PowerOn,
    External,
    Software,
    Panic,
    IntWatchdog,
    TaskWatchdog,
    OtherWatchdog,
    DeepSleep,
    Brownout,
    Sdio,
    Usb,
    Jtag,
    Efuse,
    PowerGlitch,
    CpuLockup,
}

impl Reset {
    const ALL: [Reset; 16] = [
        Reset::Unknown,
        Reset::PowerOn,
        Reset::External,
        Reset::Software,
        Reset::Panic,
        Reset::IntWatchdog,
        Reset::TaskWatchdog,
        Reset::OtherWatchdog,
        Reset::DeepSleep,
        Reset::Brownout,
        Reset::Sdio,
        Reset::Usb,
        Reset::Jtag,
        Reset::Efuse,
        Reset::PowerGlitch,
        Reset::CpuLockup,
    ];

    /// `esp_reset_reason()`'s value; one this table does not know is [`Reset::Unknown`].
    pub fn from_idf(code: u32) -> Reset {
        Reset::ALL
            .get(code as usize)
            .copied()
            .unwrap_or(Reset::Unknown)
    }

    pub fn name(self) -> &'static str {
        match self {
            Reset::Unknown => "unknown",
            Reset::PowerOn => "power-on",
            Reset::External => "external",
            Reset::Software => "software",
            Reset::Panic => "panic",
            Reset::IntWatchdog => "int-watchdog",
            Reset::TaskWatchdog => "task-watchdog",
            Reset::OtherWatchdog => "watchdog",
            Reset::DeepSleep => "deep-sleep",
            Reset::Brownout => "brownout",
            Reset::Sdio => "sdio",
            Reset::Usb => "usb",
            Reset::Jtag => "jtag",
            Reset::Efuse => "efuse",
            Reset::PowerGlitch => "power-glitch",
            Reset::CpuLockup => "cpu-lockup",
        }
    }

    /// The firmware failed: a panic, a watchdog, a CPU lock-up. Only these count.
    pub fn fault(self) -> bool {
        matches!(
            self,
            Reset::Panic
                | Reset::IntWatchdog
                | Reset::TaskWatchdog
                | Reset::OtherWatchdog
                | Reset::CpuLockup
        )
    }
}

/// How a failed boot ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cause {
    /// A fault reset.
    Reset(Reset),
    /// The stage returned an error the boot cannot go on without (the PMIC, the panel).
    Error,
}

impl Cause {
    pub fn name(self) -> &'static str {
        match self {
            Cause::Reset(r) => r.name(),
            Cause::Error => "error",
        }
    }

    fn code(self) -> u8 {
        match self {
            Cause::Reset(r) => r as u8,
            Cause::Error => 0xEE,
        }
    }

    fn from_u8(v: u8) -> Option<Cause> {
        match v {
            0xEE => Some(Cause::Error),
            v if (v as usize) < Reset::ALL.len() => Some(Cause::Reset(Reset::ALL[v as usize])),
            _ => None,
        }
    }
}

/// What a boot runs as.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Normal,
    /// The minimum that shows a screen and can be reached; the suspect stage (None: the owner
    /// asked) and what comes after it stay off.
    Safe {
        suspect: Option<Stage>,
    },
    /// Nothing can be shown (or safe mode died): the console, then a retry after a backoff.
    Halt {
        suspect: Stage,
    },
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Mode::Normal => "normal",
            Mode::Safe { .. } => "safe",
            Mode::Halt { .. } => "halt",
        }
    }

    pub fn suspect(self) -> Option<Stage> {
        match self {
            Mode::Normal => None,
            Mode::Safe { suspect } => suspect,
            Mode::Halt { suspect } => Some(suspect),
        }
    }

    /// Whether this boot starts `stage`. Safe mode: power, panel and splash always; storage
    /// unless it is the suspect; the network unless the suspect is storage (no key) or the
    /// network; touch only when the suspect is audio; audio never. The owner's safe mode (no
    /// suspect) and a failure after the stages (`Up`) keep the network and nothing after it.
    pub fn on(self, stage: Stage) -> bool {
        match self {
            Mode::Normal => true,
            Mode::Halt { .. } => false,
            Mode::Safe { suspect } => {
                let s = suspect.unwrap_or(Stage::Up);
                match stage {
                    Stage::Power | Stage::Panel | Stage::Splash => true,
                    Stage::Storage => s != Stage::Storage,
                    Stage::Network => s != Stage::Storage && s != Stage::Network,
                    Stage::Touch => s == Stage::Audio,
                    Stage::Audio => false,
                    Stage::Up | Stage::Healthy => true,
                }
            }
        }
    }

    /// The stages this mode leaves off, by name (`touch,audio`; `-` for none).
    pub fn off(self) -> String {
        let off: Vec<&str> = [
            Stage::Power,
            Stage::Panel,
            Stage::Splash,
            Stage::Storage,
            Stage::Network,
            Stage::Touch,
            Stage::Audio,
        ]
        .into_iter()
        .filter(|s| !self.on(*s))
        .map(Stage::name)
        .collect();
        if off.is_empty() {
            "-".into()
        } else {
            off.join(",")
        }
    }

    fn encode(self) -> (u8, u8) {
        match self {
            Mode::Normal => (0, 0),
            Mode::Safe { suspect } => (1, suspect.map_or(0, |s| s as u8)),
            Mode::Halt { suspect } => (2, suspect as u8),
        }
    }

    fn decode(m: u8, s: u8) -> Option<Mode> {
        match m {
            0 => Some(Mode::Normal),
            1 => Some(Mode::Safe {
                suspect: if s == 0 {
                    None
                } else {
                    Some(Stage::from_u8(s)?)
                },
            }),
            2 => Some(Mode::Halt {
                suspect: Stage::from_u8(s)?,
            }),
            _ => None,
        }
    }
}

/// What the owner asked of the next boot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Ask {
    None = 0,
    /// Safe mode (serial `safe-mode next`, for testing).
    Safe,
    /// One normal try (leaving safe mode or a halt).
    Normal,
}

/// The record that survives a reset (not a power cycle).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Record {
    /// The image that wrote it (the first four bytes of its ELF's SHA-256).
    pub image: u32,
    /// Boots in a row that ended in a fault before they were healthy.
    pub fails: u8,
    /// The stage in progress (`Healthy` once the boot was healthy).
    pub stage: Stage,
    /// What this boot runs as.
    pub mode: Mode,
    /// The last failed boot: the stage it died in, and how. Kept after a healthy boot, for
    /// `status`; gone with a power cycle or a new image.
    pub last: Option<(Stage, Cause)>,
    /// The owner's wish for the next boot.
    pub ask: Ask,
    /// A test failure: this stage panics on the next this-many normal boots.
    pub inject: Option<(Stage, u8)>,
    /// Halts in a row (the backoff's step).
    pub halts: u8,
    /// Boots since the record began (power-on, a new image).
    pub boots: u16,
}

const MAGIC: [u8; 4] = *b"SHB1";
/// The record as stored: 20 bytes and a CRC-32.
pub const BYTES: usize = 24;

impl Record {
    pub fn new(image: u32) -> Record {
        Record {
            image,
            fails: 0,
            stage: Stage::Power,
            mode: Mode::Normal,
            last: None,
            ask: Ask::None,
            inject: None,
            halts: 0,
            boots: 0,
        }
    }

    pub fn encode(&self) -> [u8; BYTES] {
        let mut b = [0u8; BYTES];
        b[..4].copy_from_slice(&MAGIC);
        b[4..8].copy_from_slice(&self.image.to_le_bytes());
        let (m, s) = self.mode.encode();
        b[8] = self.fails;
        b[9] = self.stage as u8;
        b[10] = m;
        b[11] = s;
        if let Some((st, c)) = self.last {
            b[12] = st as u8;
            b[13] = c.code();
        }
        b[14] = self.ask as u8;
        if let Some((st, n)) = self.inject {
            b[15] = st as u8;
            b[16] = n;
        }
        b[17] = self.halts;
        b[18..20].copy_from_slice(&self.boots.to_le_bytes());
        let crc = crc32(&b[..20]);
        b[20..].copy_from_slice(&crc.to_le_bytes());
        b
    }

    /// None: not a record (power-on garbage, a torn write, another layout).
    pub fn decode(b: &[u8; BYTES]) -> Option<Record> {
        if b[..4] != MAGIC || crc32(&b[..20]).to_le_bytes() != b[20..] {
            return None;
        }
        let last = match b[12] {
            0 => None,
            st => Some((Stage::from_u8(st)?, Cause::from_u8(b[13])?)),
        };
        let inject = match b[15] {
            0 => None,
            st => Some((Stage::from_u8(st)?, b[16])),
        };
        let ask = match b[14] {
            0 => Ask::None,
            1 => Ask::Safe,
            2 => Ask::Normal,
            _ => return None,
        };
        Some(Record {
            image: u32::from_le_bytes([b[4], b[5], b[6], b[7]]),
            fails: b[8],
            stage: Stage::from_u8(b[9])?,
            mode: Mode::decode(b[10], b[11])?,
            last,
            ask,
            inject,
            halts: b[17],
            boots: u16::from_le_bytes([b[18], b[19]]),
        })
    }

    /// The boot enters `stage`. True: a test failure is due here (the firmware panics).
    pub fn enter(&mut self, stage: Stage) -> bool {
        self.stage = stage;
        match self.inject {
            Some((s, n)) if s == stage && n > 0 && self.mode == Mode::Normal => {
                self.inject = (n > 1).then_some((s, n - 1));
                true
            }
            _ => false,
        }
    }

    /// The boot is healthy ([`healthy`]). In normal mode the counter and the halts go; safe
    /// mode stays safe mode (the owner leaves it).
    pub fn healthy(&mut self) {
        self.stage = Stage::Healthy;
        if self.mode == Mode::Normal {
            self.fails = 0;
            self.halts = 0;
        }
    }

    /// `stage` failed with an error the boot cannot go on without (the PMIC, the panel): no
    /// reboot (that would be the loop), a halt now.
    pub fn failed(&mut self, stage: Stage) -> Mode {
        self.fails = self.fails.saturating_add(1);
        self.last = Some((stage, Cause::Error));
        self.stage = stage;
        self.halt(stage)
    }

    fn halt(&mut self, suspect: Stage) -> Mode {
        self.mode = Mode::Halt { suspect };
        self.halts = self.halts.saturating_add(1);
        self.mode
    }

    /// The backoff of the halt this record is in.
    pub fn backoff_ms(&self) -> u32 {
        backoff_ms(self.halts)
    }

    /// The owner's command ([`Command`]); what to log.
    pub fn command(&mut self, c: Command) -> &'static str {
        match c {
            Command::Show => "shown",
            Command::Next => {
                self.ask = Ask::Safe;
                "the next boot comes up in safe mode"
            }
            Command::Clear => {
                self.fails = 0;
                self.halts = 0;
                self.last = None;
                self.ask = Ask::None;
                self.inject = None;
                "the counter, the blame, the wish and any test failure are cleared"
            }
            Command::Fail(s, n) => {
                self.inject = Some((s, n));
                "the next normal boots fail at that stage"
            }
            Command::FailOff => {
                self.inject = None;
                "no test failure"
            }
            Command::Reboot => {
                if self.mode != Mode::Normal {
                    self.ask = Ask::Normal;
                    "restarting: one normal try"
                } else {
                    "restarting"
                }
            }
        }
    }

    /// `mode=safe|suspect=network|fails=3|last=network:panic|ask=-|test=-|halts=0|boots=4|off=touch,audio`.
    pub fn fields(&self) -> String {
        format!(
            "mode={}|suspect={}|fails={}|stage={}|last={}|ask={}|test={}|halts={}|boots={}|off={}",
            self.mode.name(),
            self.mode.suspect().map_or("-", Stage::name),
            self.fails,
            self.stage.name(),
            self.last
                .map_or("-".into(), |(s, c)| format!("{}:{}", s.name(), c.name())),
            match self.ask {
                Ask::None => "-",
                Ask::Safe => "safe",
                Ask::Normal => "normal",
            },
            self.inject
                .map_or("-".into(), |(s, n)| format!("{}x{n}", s.name())),
            self.halts,
            self.boots,
            self.mode.off(),
        )
    }
}

/// Why the record a boot starts from is what it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Start {
    /// A power-on: RTC memory is new, the counter starts at zero.
    PowerOn,
    /// A reset that keeps RTC memory, but no readable record (the first boot of this layout,
    /// a corrupted one): from zero.
    Lost,
    /// Another image wrote the record (a flash, a rollback): from zero.
    NewImage,
    /// The previous boot was healthy, or ended cleanly (a restart, a deep-sleep wake, a
    /// brownout): nothing counted.
    Kept,
    /// The previous boot died before it was healthy: counted, the stage blamed.
    Counted,
}

/// What [`decide`] says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Boot {
    /// The record for this boot (write it back at once).
    pub record: Record,
    pub reset: Reset,
    pub start: Start,
}

impl Boot {
    pub fn mode(&self) -> Mode {
        self.record.mode
    }
}

/// The boot's decision: from the record left by the previous boot (None: unreadable), why the
/// chip reset and which image runs.
pub fn decide(prev: Option<Record>, reset: Reset, image: u32) -> Boot {
    let (mut r, mut start) = match prev {
        _ if reset == Reset::PowerOn => (Record::new(image), Start::PowerOn),
        None => (Record::new(image), Start::Lost),
        Some(p) if p.image != image => (Record::new(image), Start::NewImage),
        Some(p) => (p, Start::Kept),
    };
    r.boots = r.boots.saturating_add(1);
    let was = (r.mode, r.stage);
    if start == Start::Kept && was.1 != Stage::Healthy && reset.fault() {
        r.fails = r.fails.saturating_add(1);
        r.last = Some((was.1, Cause::Reset(reset)));
        start = Start::Counted;
    }
    let ask = core::mem::replace(&mut r.ask, Ask::None);
    r.stage = Stage::Power;
    r.mode = match ask {
        Ask::Safe => Mode::Safe { suspect: None },
        Ask::Normal => Mode::Normal,
        Ask::None => match was.0 {
            // A halt's backoff is over (or the owner restarted it): one normal try.
            Mode::Halt { .. } if start != Start::Counted => Mode::Normal,
            // Safe mode itself died before it was healthy: it must not loop.
            Mode::Safe { .. } if start == Start::Counted => {
                let s = was.1;
                r.halt(s)
            }
            _ if r.fails >= FAILS_TO_SAFE => match r.last {
                Some((s @ (Stage::Power | Stage::Panel), _)) => r.halt(s),
                Some((s, _)) => Mode::Safe { suspect: Some(s) },
                None => Mode::Safe { suspect: None },
            },
            _ => Mode::Normal,
        },
    };
    // `halts` stays until a healthy normal boot, so a halt → try → fail cycle backs off further
    // each time round.
    Boot {
        record: r,
        reset,
        start,
    }
}

/// The halt's wait before its retry, by the halts in a row (1 = the first).
pub fn backoff_ms(halts: u8) -> u32 {
    let i = (halts.max(1) - 1) as usize;
    BACKOFF_MS[i.min(BACKOFF_MS.len() - 1)]
}

/// The one healthy signal, for the boot counter and an update's proof alike: the main loop
/// has drawn [`HEALTHY_FRAMES`] and [`HEALTHY_MS`] have passed since boot. Not the hub.
pub fn healthy(frames: u32, uptime_ms: Ms) -> bool {
    frames >= HEALTHY_FRAMES && uptime_ms >= HEALTHY_MS
}

/// An update's proof (ADR 0015, for its spike): healthy, **and** `welcome` over `NK` from the
/// pinned hub; to be reached within [`PROOF_MS`] of the image's boot ([`proof_lost`]).
pub fn proven(frames: u32, uptime_ms: Ms, welcomed_over_nk: bool) -> bool {
    welcomed_over_nk && healthy(frames, uptime_ms)
}

/// The proof's time is up and it is not proven: the image rolls back.
pub fn proof_lost(frames: u32, uptime_ms: Ms, welcomed_over_nk: bool) -> bool {
    uptime_ms >= PROOF_MS && !proven(frames, uptime_ms, welcomed_over_nk)
}

/// The owner's serial commands about the boot (all start with `safe-mode`, and `reboot`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    /// `safe-mode`: the boot line again.
    Show,
    /// `safe-mode next`: the next boot comes up in safe mode.
    Next,
    /// `safe-mode clear`: the counter, the blame, the wish and a test failure go.
    Clear,
    /// `safe-mode fail <stage> [boots]`: that stage panics on the next boots (default
    /// [`FAILS_TO_SAFE`]; 1 to 9).
    Fail(Stage, u8),
    /// `safe-mode fail off`.
    FailOff,
    /// `reboot`: a clean restart; from safe mode or a halt, one normal try.
    Reboot,
}

/// A console line as a boot command; None if it is not one.
pub fn parse_command(line: &str) -> Option<Command> {
    let mut w = line.split_whitespace();
    let c = match (w.next()?, w.next()) {
        ("reboot", None) => return Some(Command::Reboot),
        ("safe-mode", None) => return Some(Command::Show),
        ("safe-mode", Some("next")) => Command::Next,
        ("safe-mode", Some("clear")) => Command::Clear,
        ("safe-mode", Some("fail")) => match w.next()? {
            "off" => Command::FailOff,
            s => {
                let stage = Stage::parse(s).filter(|s| s.boot())?;
                let n = match w.next() {
                    None => FAILS_TO_SAFE,
                    Some(n) => n.parse::<u8>().ok().filter(|n| (1..=9).contains(n))?,
                };
                Command::Fail(stage, n)
            }
        },
        _ => return None,
    };
    w.next().is_none().then_some(c)
}

/// Leaving safe mode by hand: left and right held together for [`LEAVE_HOLD_MS`] (at most
/// [`LEAVE_STUCK_MS`]), the middle button untouched, then both let go. It fires on the release,
/// so nothing is held when the board restarts: KEY (right) held at boot would forget the hub,
/// and BOOT (left) is a strapping pin. The middle button is the PMIC's power key (its long press
/// powers off): touching it spoils the gesture.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Leave {
    top: bool,
    bottom: bool,
    middle: bool,
    /// Both down since (ms).
    both: Option<Ms>,
    /// Held long enough: fires when both are up.
    armed: bool,
    /// The middle went down (or the hold was too long): nothing until every button is up.
    spoiled: bool,
}

impl Leave {
    /// A button edge. True: leave safe mode now.
    pub fn edge(&mut self, b: Button, down: bool, ms: Ms) -> bool {
        match b {
            Button::Top => self.top = down,
            Button::Bottom => self.bottom = down,
            Button::Middle => {
                self.middle = down;
                if down {
                    self.spoiled = true;
                }
            }
        }
        if self.top && self.bottom {
            if down && self.both.is_none() {
                self.both = Some(ms);
            }
        } else if let Some(t) = self.both.take() {
            let held = ms - t;
            if (LEAVE_HOLD_MS..=LEAVE_STUCK_MS).contains(&held) && !self.spoiled {
                self.armed = true;
            } else {
                self.spoiled = true;
            }
        }
        if !self.top && !self.bottom && !self.middle {
            let fire = self.armed && !self.spoiled;
            *self = Leave::default();
            return fire;
        }
        false
    }

    /// Both held long enough (for the log as it happens).
    pub fn held(&self, ms: Ms) -> bool {
        !self.spoiled && self.both.is_some_and(|t| ms - t >= LEAVE_HOLD_MS)
    }
}

#[cfg(test)]
mod tests;
