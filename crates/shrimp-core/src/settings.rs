//! The device settings a person tunes and keeps: motion speed and easing, the idle times and
//! the brightness levels, and how moves draw their content. Set with the serial command `tune key=value …`, kept in NVS as the
//! same `key=value` line ([`Settings::line`]), so a reboot keeps them.
//!
//! | Key         | Value                              | Default |
//! | ----------- | ---------------------------------- | ------- |
//! | `speed`     | motion speed factor, 0.5…4         | 2       |
//! | `ease`      | `token`, `out` (snappier), `linear` | token  |
//! | `dim_after` | idle time to dim (`120`, `90s`, `2m`; 0: never) | 2m |
//! | `off_after` | idle time to screen off (0: never) | 3m      |
//! | `bright`    | brightness when active, 1…255      | 255     |
//! | `dim`       | brightness when dimmed, 0…255      | 48      |
//! | `fade`      | brightness fade, ms (0…2000)       | 300     |
//! | `morph`     | content in a move: `all` (the lab's morph), `crisp` (no text scales), `off` (snap and cross-fade, as before the morph) | all |
//! | `poweroff`  | the hold's and the power tile's power-off: `real`, or `dry` (shows "Off", writes nothing) | real |
//! | `budget`    | ms a frame of a move may take at the slower rate before it counts as over budget for the steps down (40…80) | 55 |
//! | `dots`      | the position dots in full screen: `brief` (all for 2 s after a move or a wake, then only the asks), `always`, `off` | brief |
//! | `hold_tiles` | ms the middle button is held to open the tiles (500…1500); "Keep holding to power off" at twice that | 800 |
//!
//! Measuring switches (`fps`, `nearest`, `strip`, …) are the firmware's own and are not kept.

use alloc::format;
use alloc::string::String;

use crate::dots::DotsMode;
use crate::idle::IdleSettings;
use crate::morph::Scope;
use crate::pace::{Ease, SPEED_DEFAULT, SPEED_MAX, SPEED_MIN};
use crate::press::{TILES_MAX_MS, TILES_MIN_MS, TILES_MS};
use crate::time::Ms;

/// The frame budget for a move's steps down, ms (`budget`): a frame over it at the slower rate
/// counts towards a step down. Above the slower rate's 50 ms period: a frame of 50 to 55 ms
/// runs late on the absolute schedule (a skipped slot) instead of stepping down (#79).
pub const BUDGET_DEFAULT: u32 = 55;
pub const BUDGET_MIN: u32 = 40;
pub const BUDGET_MAX: u32 = 80;

/// How a move draws the content of its panes (`tune morph=…`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum MorphMode {
    /// The content morph as the lab draws it ([`Scope::All`]); the device falls back to
    /// [`Scope::Crisp`] for the rest of a move whose frames do not fit.
    #[default]
    All,
    /// The morph without scaled text from the start ([`Scope::Crisp`]).
    Crisp,
    /// No morph: sizes snap and content cross-fades (`frame::interpolate`), and a widget that
    /// changes in place is redrawn at once.
    Off,
}

impl MorphMode {
    pub fn name(self) -> &'static str {
        match self {
            MorphMode::All => "all",
            MorphMode::Crisp => "crisp",
            MorphMode::Off => "off",
        }
    }

    pub fn parse(s: &str) -> Option<MorphMode> {
        match s {
            "all" => Some(MorphMode::All),
            "crisp" => Some(MorphMode::Crisp),
            "off" => Some(MorphMode::Off),
            _ => None,
        }
    }

    /// The morph's scope a move starts with; None: no morph.
    pub fn scope(self) -> Option<Scope> {
        match self {
            MorphMode::All => Some(Scope::All),
            MorphMode::Crisp => Some(Scope::Crisp),
            MorphMode::Off => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    pub speed: f32,
    pub ease: Ease,
    pub idle: IdleSettings,
    pub morph: MorphMode,
    /// The power-off at the end of the middle hold and after the power tile's "Turn off":
    /// `real` writes the power chip; `dry` runs the whole sequence, shows "Off", logs what it
    /// would write and returns to the scene (for testing without hands at the board).
    pub power_off_dry: bool,
    /// ms a frame of a move may take at the slower rate before it counts as over budget for
    /// the steps down (`draw_moving`, then crisp).
    pub budget: u32,
    /// When the position dots show (#81).
    pub dots: DotsMode,
    /// ms the middle button is held to open the tiles (`crate::press`, #94).
    pub hold_tiles: Ms,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            speed: SPEED_DEFAULT,
            ease: Ease::Token,
            idle: IdleSettings::default(),
            morph: MorphMode::default(),
            power_off_dry: false,
            budget: BUDGET_DEFAULT,
            dots: DotsMode::default(),
            hold_tiles: TILES_MS,
        }
    }
}

/// Why a `key=value` was not taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetError {
    /// Not one of these settings' keys (the firmware may know it).
    UnknownKey,
    /// The key is known; the value does not read.
    BadValue,
}

/// A duration: plain seconds (`120`), or with a unit (`90s`, `2m`, `1h`). In ms.
fn duration(v: &str) -> Option<Ms> {
    let (num, unit) = match v.char_indices().last()? {
        (i, c @ ('s' | 'm' | 'h')) => (&v[..i], c),
        _ => (v, 's'),
    };
    let n: u32 = num.parse().ok()?;
    let s = match unit {
        'h' => n as Ms * 3600,
        'm' => n as Ms * 60,
        _ => n as Ms,
    };
    // At most a day.
    (s <= 86_400).then_some(s * 1000)
}

/// A duration as `tune` writes it back: minutes when whole, else seconds.
fn duration_text(ms: Ms) -> String {
    let s = ms / 1000;
    if s > 0 && s % 60 == 0 {
        format!("{}m", s / 60)
    } else {
        format!("{s}")
    }
}

impl Settings {
    /// Sets one key. Out-of-range numbers are clamped to the key's range.
    pub fn set(&mut self, key: &str, value: &str) -> Result<(), SetError> {
        let bad = SetError::BadValue;
        let byte = |lo: u8| -> Result<u8, SetError> {
            let n: u32 = value.parse().map_err(|_| bad)?;
            Ok(n.clamp(lo as u32, 255) as u8)
        };
        match key {
            "speed" => {
                let v: f32 = value.parse().map_err(|_| bad)?;
                if !v.is_finite() {
                    return Err(bad);
                }
                self.speed = v.clamp(SPEED_MIN, SPEED_MAX);
            }
            "ease" => self.ease = Ease::parse(value).ok_or(bad)?,
            "dim_after" => self.idle.dim_after = duration(value).ok_or(bad)?,
            "off_after" => self.idle.off_after = duration(value).ok_or(bad)?,
            "bright" => self.idle.bright = byte(1)?,
            "dim" => self.idle.dim = byte(0)?,
            "fade" => {
                let n: u32 = value.parse().map_err(|_| bad)?;
                self.idle.fade = n.min(2000) as Ms;
            }
            "morph" => self.morph = MorphMode::parse(value).ok_or(bad)?,
            "dots" => self.dots = DotsMode::parse(value).ok_or(bad)?,
            "poweroff" => {
                self.power_off_dry = match value {
                    "dry" => true,
                    "real" => false,
                    _ => return Err(bad),
                }
            }
            "budget" => {
                let n: u32 = value.parse().map_err(|_| bad)?;
                self.budget = n.clamp(BUDGET_MIN, BUDGET_MAX);
            }
            "hold_tiles" => {
                let n: Ms = value.parse().map_err(|_| bad)?;
                self.hold_tiles = n.clamp(TILES_MIN_MS, TILES_MAX_MS);
            }
            _ => return Err(SetError::UnknownKey),
        }
        Ok(())
    }

    /// Every setting as one `key=value …` line: what NVS keeps and the log shows.
    pub fn line(&self) -> String {
        let i = &self.idle;
        format!(
            "speed={} ease={} dim_after={} off_after={} bright={} dim={} fade={} morph={} poweroff={} budget={} dots={} hold_tiles={}",
            self.speed,
            self.ease.name(),
            duration_text(i.dim_after),
            duration_text(i.off_after),
            i.bright,
            i.dim,
            i.fade,
            self.morph.name(),
            if self.power_off_dry { "dry" } else { "real" },
            self.budget,
            self.dots.name(),
            self.hold_tiles
        )
    }

    /// Settings from a stored line: the defaults with every key that reads applied (a key
    /// from a newer or older firmware that does not read is skipped).
    pub fn from_line(line: &str) -> Settings {
        let mut s = Settings::default();
        for kv in line.split_whitespace() {
            if let Some((k, v)) = kv.split_once('=') {
                let _ = s.set(k, v);
            }
        }
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults() {
        let s = Settings::default();
        assert_eq!(
            s.line(),
            "speed=2 ease=token dim_after=2m off_after=3m bright=255 dim=48 fade=300 morph=all poweroff=real budget=55 dots=brief hold_tiles=800"
        );
        assert_eq!(s.idle.dim_after, 120_000);
        assert_eq!(s.idle.off_after, 180_000);
    }

    #[test]
    fn set_and_keep() {
        let mut s = Settings::default();
        s.set("speed", "2.5").unwrap();
        s.set("ease", "out").unwrap();
        s.set("dim_after", "90s").unwrap();
        s.set("off_after", "15m").unwrap();
        s.set("bright", "200").unwrap();
        s.set("dim", "20").unwrap();
        s.set("fade", "500").unwrap();
        s.set("morph", "crisp").unwrap();
        s.set("poweroff", "dry").unwrap();
        s.set("budget", "50").unwrap();
        s.set("dots", "always").unwrap();
        s.set("hold_tiles", "1000").unwrap();
        let line = s.line();
        assert_eq!(
            line,
            "speed=2.5 ease=out dim_after=90 off_after=15m bright=200 dim=20 fade=500 morph=crisp poweroff=dry budget=50 dots=always hold_tiles=1000"
        );
        assert_eq!(Settings::from_line(&line), s);
    }

    #[test]
    fn durations() {
        let mut s = Settings::default();
        for (v, ms) in [
            ("120", 120_000),
            ("45s", 45_000),
            ("2m", 120_000),
            ("1h", 3_600_000),
            ("0", 0),
        ] {
            s.set("dim_after", v).unwrap();
            assert_eq!(s.idle.dim_after, ms, "{v}");
        }
        for v in ["", "m", "-5", "2d", "2.5m", "25h"] {
            assert_eq!(s.set("dim_after", v), Err(SetError::BadValue), "{v}");
        }
    }

    #[test]
    fn clamps_and_refusals() {
        let mut s = Settings::default();
        s.set("speed", "10").unwrap();
        assert_eq!(s.speed, 4.0);
        s.set("speed", "0.1").unwrap();
        assert_eq!(s.speed, 0.5);
        assert_eq!(s.set("speed", "NaN"), Err(SetError::BadValue));
        assert_eq!(s.set("speed", "fast"), Err(SetError::BadValue));
        s.set("bright", "0").unwrap();
        assert_eq!(s.idle.bright, 1, "active is never dark");
        s.set("dim", "999").unwrap();
        assert_eq!(s.idle.dim, 255);
        assert_eq!(s.set("ease", "bounce"), Err(SetError::BadValue));
        assert_eq!(s.set("morph", "some"), Err(SetError::BadValue));
        assert_eq!(s.set("dots", "sometimes"), Err(SetError::BadValue));
        s.set("morph", "off").unwrap();
        assert_eq!(s.morph.scope(), None);
        s.set("budget", "20").unwrap();
        assert_eq!(s.budget, BUDGET_MIN);
        s.set("budget", "500").unwrap();
        assert_eq!(s.budget, BUDGET_MAX);
        assert_eq!(s.set("budget", "fast"), Err(SetError::BadValue));
        s.set("hold_tiles", "100").unwrap();
        assert_eq!(s.hold_tiles, TILES_MIN_MS);
        s.set("hold_tiles", "4000").unwrap();
        assert_eq!(s.hold_tiles, TILES_MAX_MS);
        assert_eq!(s.set("hold_tiles", "0.8s"), Err(SetError::BadValue));
        assert_eq!(s.set("fps", "30"), Err(SetError::UnknownKey));
    }

    #[test]
    fn a_stored_line_with_junk_keeps_what_reads() {
        let s = Settings::from_line("speed=3 colour=blue dim=x off_after=0 nonsense");
        assert_eq!(s.speed, 3.0);
        assert_eq!(s.idle.dim, 48);
        assert_eq!(s.idle.off_after, 0);
        assert_eq!(Settings::from_line(""), Settings::default());
        // A line kept by a firmware before the morph setting: the morph is on.
        let old = Settings::from_line("speed=2 ease=token dim_after=2m off_after=10m bright=255");
        assert_eq!(old.morph, MorphMode::All);
        assert_eq!(
            old.budget, BUDGET_DEFAULT,
            "a line from before the budget: the default"
        );
        assert_eq!(
            old.dots,
            DotsMode::Brief,
            "a line from before the dots: brief"
        );
        assert_eq!(old.idle.off_after, 600_000, "a kept time stays kept");
        assert_eq!(old.hold_tiles, 800, "a line from before hold_tiles: 0.8 s");
    }
}
