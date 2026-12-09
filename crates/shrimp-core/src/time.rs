//! Time bindings, the only logic the device runs (principle 3): `$countdown`, `$elapsed` and
//! `$progress`, sent once with absolute timestamps and evaluated from the device's own clock.
//! The reference is `packages/schema/src/time.ts`.
//!
//! A ticking text is **measured in its widest form** ([`time_shape`]): its shape with every digit
//! place at the font's widest digit, so the layout picks the same size and makes the same cuts
//! every second, and the text never flips between cut and whole (#26). The shape grows only when
//! the leading number gains a digit or the unit changes (at 10 s, 1 min, 10 min, 1 h, …). The
//! digits are still drawn at their own widths; only the measuring is fixed.

use alloc::format;
use alloc::string::String;

/// Milliseconds since the Unix epoch.
pub type Ms = i64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimeFormat {
    /// `12:40`, `1:02:03`.
    Clock,
    /// `45s`, `3m 12s`, `1h 5m`, `2d 3h`.
    Short,
}

/// A text that ticks: time left until a moment, or time since one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimeText {
    Countdown { at: Ms, format: TimeFormat },
    Elapsed { since: Ms, format: TimeFormat },
}

/// A fraction that moves with time: 0 at `from`, 1 at `to` (reversed with `remaining`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Progress {
    pub from: Ms,
    pub to: Ms,
    pub remaining: bool,
}

impl TimeText {
    /// Whole seconds shown at `now`: a countdown rounds up (it shows `0:01` until the last
    /// second is over), elapsed time rounds down; never below zero.
    pub fn seconds(&self, now: Ms) -> i64 {
        match *self {
            TimeText::Countdown { at, .. } => ((at - now).max(0) + 999) / 1000,
            TimeText::Elapsed { since, .. } => (now - since).max(0) / 1000,
        }
    }

    pub fn format(&self) -> TimeFormat {
        match *self {
            TimeText::Countdown { format, .. } | TimeText::Elapsed { format, .. } => format,
        }
    }

    /// The text at `now`.
    pub fn text(&self, now: Ms) -> String {
        format_seconds(self.seconds(now), self.format())
    }

    /// The text's shape at `now` ([`time_shape`]): what the layout measures instead of this
    /// second's digits.
    pub fn shape(&self, now: Ms) -> String {
        time_shape(&self.text(now))
    }

    /// When the text next changes after `now` (ms), so a renderer knows when to redraw.
    pub fn next_change(&self, now: Ms) -> Ms {
        match *self {
            TimeText::Countdown { at, .. } => {
                if now >= at {
                    Ms::MAX
                } else {
                    // Shows ceil((at - now) / 1000): it drops when (at - now) crosses a multiple.
                    let left = at - now;
                    now + ((left - 1) % 1000) + 1
                }
            }
            TimeText::Elapsed { since, .. } => {
                if now < since {
                    since + 1000
                } else {
                    now + (1000 - (now - since) % 1000)
                }
            }
        }
    }
}

/// How often a moving bar is redrawn at most: one device pixel of a full-width bar (480 px)
/// takes `span / 480`, but never less than this ...
pub const PROGRESS_MIN_STEP_MS: Ms = 100;
/// ... and never more than this (a long timer still moves visibly once a second).
pub const PROGRESS_MAX_STEP_MS: Ms = 1000;

impl Progress {
    /// When the bar should be redrawn next after `now`: in steps from `from` of about the time
    /// its fill takes to move one device pixel of a full-width bar (between
    /// [`PROGRESS_MIN_STEP_MS`] and [`PROGRESS_MAX_STEP_MS`]); at `from` if it has not started;
    /// None once it is full. The same for every `now` within a step.
    pub fn next_change(&self, now: Ms) -> Option<Ms> {
        if now >= self.to {
            return None;
        }
        if now < self.from {
            return Some(self.from);
        }
        let step = ((self.to - self.from) / 480).clamp(PROGRESS_MIN_STEP_MS, PROGRESS_MAX_STEP_MS);
        Some((self.from + ((now - self.from) / step + 1) * step).min(self.to))
    }

    pub fn value(&self, now: Ms) -> f32 {
        let span = self.to - self.from;
        let done = if span <= 0 {
            1.0
        } else {
            ((now - self.from) as f64 / span as f64).clamp(0.0, 1.0) as f32
        };
        if self.remaining {
            1.0 - done
        } else {
            done
        }
    }
}

/// The wall-clock time `HH:MM` (24 hours) at epoch ms `t` in a zone `utc_offset` minutes east
/// of UTC: the control centre's clock (#94; the hub sends its zone in `welcome`).
///
/// ```
/// use shrimp_core::time::clock_text;
/// assert_eq!(clock_text(0, 90), "01:30");
/// assert_eq!(clock_text(0, -30), "23:30");
/// ```
pub fn clock_text(t: Ms, utc_offset: i32) -> String {
    let minutes = (t.div_euclid(60_000) + utc_offset as Ms).rem_euclid(24 * 60);
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

/// The next whole minute after epoch ms `t` (when [`clock_text`] changes).
pub fn next_minute(t: Ms) -> Ms {
    (t.div_euclid(60_000) + 1) * 60_000
}

/// `12:40`, `0:05`, `1:02:03` (clock) or `45s`, `3m 12s`, `1h 5m`, `2d 3h` (short).
///
/// ```
/// use shrimp_core::time::{format_seconds, TimeFormat};
/// assert_eq!(format_seconds(5, TimeFormat::Clock), "0:05");
/// assert_eq!(format_seconds(192, TimeFormat::Short), "3m 12s");
/// ```
pub fn format_seconds(seconds: i64, format: TimeFormat) -> String {
    let s = seconds.max(0);
    match format {
        TimeFormat::Clock => {
            let (h, m, sec) = (s / 3600, (s % 3600) / 60, s % 60);
            if h > 0 {
                format!("{h}:{m:02}:{sec:02}")
            } else {
                format!("{m}:{sec:02}")
            }
        }
        TimeFormat::Short => {
            if s < 60 {
                format!("{s}s")
            } else if s < 3600 {
                format!("{}m {}s", s / 60, s % 60)
            } else if s < 86400 {
                format!("{}h {}m", s / 3600, (s % 3600) / 60)
            } else {
                format!("{}d {}h", s / 86400, (s % 86400) / 3600)
            }
        }
    }
}

/// The widest form of a formatted time, as a shape: `#` for each digit place (`timeShape` in
/// `packages/schema/src/time.ts`). Every number after the first counts as two digits (`3m 5s` is
/// `#m ##s`: the seconds reach two digits within the minute); the first keeps its own count.
/// `12:40` is `##:##`, `1:02:03` is `#:##:##`.
pub fn time_shape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut first = true;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if !c.is_ascii_digit() {
            out.push(c);
            continue;
        }
        let mut n = 1;
        while chars.peek().is_some_and(char::is_ascii_digit) {
            chars.next();
            n += 1;
        }
        let places = if first { n } else { n.max(2) };
        first = false;
        for _ in 0..places {
            out.push('#');
        }
    }
    out
}

/// Parses an ISO 8601 date-time with a zone (`2026-12-04T09:20:00Z`, `…T09:20:00.5+01:00`)
/// into epoch ms. None when it is not one.
pub fn parse_timestamp(s: &str) -> Option<Ms> {
    let b = s.as_bytes();
    let n = |r: core::ops::Range<usize>| -> Option<i64> {
        let part = b.get(r)?;
        if part.is_empty() || !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        Some(part.iter().fold(0i64, |a, d| a * 10 + (d - b'0') as i64))
    };
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't') {
        return None;
    }
    if b[13] != b':' || b[16] != b':' {
        return None;
    }
    let (year, month, day) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (hour, min, sec) = (n(11..13)?, n(14..16)?, n(17..19)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || min > 59 || sec > 60 {
        return None;
    }
    let mut i = 19;
    let mut ms = 0i64;
    if b[i] == b'.' {
        let start = i + 1;
        i = start;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == start {
            return None;
        }
        let frac = &s[start..i.min(start + 3)];
        ms = n(start..start + frac.len())? * 10i64.pow(3 - frac.len() as u32);
    }
    let offset_min = match b.get(i)? {
        b'Z' | b'z' if i + 1 == b.len() => 0,
        sign @ (b'+' | b'-') if i + 6 == b.len() && b[i + 3] == b':' => {
            let o = n(i + 1..i + 3)? * 60 + n(i + 4..i + 6)?;
            if *sign == b'+' {
                o
            } else {
                -o
            }
        }
        _ => return None,
    };
    let days = days_from_civil(year, month, day);
    Some(((days * 86400 + hour * 3600 + min * 60 + sec - offset_min * 60) * 1000) + ms)
}

/// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

#[cfg(test)]
mod tests {
    #[test]
    fn clock_text_is_local_hours_and_minutes() {
        // 2026-12-09 06:05:30 UTC.
        let t = 1_796_796_330_000;
        assert_eq!(clock_text(t, 0), "06:05");
        assert_eq!(clock_text(t, 60), "07:05");
        assert_eq!(clock_text(t, -300), "01:05");
        assert_eq!(clock_text(t, 330), "11:35");
        assert_eq!(clock_text(t, -420), "23:05", "the day before");
        assert_eq!(clock_text(t, 840), "20:05");
        assert_eq!(next_minute(t), 1_796_796_360_000);
        assert_eq!(next_minute(1_796_796_360_000), 1_796_796_420_000);
    }

    use super::*;

    const T0: Ms = 1_796_407_200_000; // 2026-12-04T18:00:00Z

    #[test]
    fn parses_timestamps() {
        assert_eq!(parse_timestamp("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_timestamp("2026-12-04T18:00:00Z"), Some(T0));
        assert_eq!(parse_timestamp("2026-12-04T19:00:00+01:00"), Some(T0));
        assert_eq!(parse_timestamp("2026-12-04T18:00:00.25Z"), Some(T0 + 250));
        assert_eq!(
            parse_timestamp("2026-12-04T18:00:00.123456Z"),
            Some(T0 + 123)
        );
        assert_eq!(
            parse_timestamp("2000-02-29T00:00:00Z"),
            Some(951_782_400_000)
        );
        for bad in [
            "",
            "2026-12-04",
            "2026-12-04T18:00:00",
            "2026-13-04T18:00:00Z",
            "2026-12-04T18:00:00+0100",
            "2026-12-04T18:00:00.Z",
        ] {
            assert_eq!(parse_timestamp(bad), None, "{bad}");
        }
    }

    #[test]
    fn formats_like_the_schema() {
        let c = |s| format_seconds(s, TimeFormat::Clock);
        let sh = |s| format_seconds(s, TimeFormat::Short);
        assert_eq!(c(760), "12:40");
        assert_eq!(c(5), "0:05");
        assert_eq!(c(3723), "1:02:03");
        assert_eq!(sh(45), "45s");
        assert_eq!(sh(192), "3m 12s");
        assert_eq!(sh(3900), "1h 5m");
        assert_eq!(sh(183600), "2d 3h");
        assert_eq!(c(-3), "0:00");
    }

    #[test]
    fn countdown_rounds_up_elapsed_down() {
        let cd = TimeText::Countdown {
            at: T0 + 10_000,
            format: TimeFormat::Clock,
        };
        assert_eq!(cd.text(T0), "0:10");
        assert_eq!(cd.text(T0 + 9_001), "0:01");
        assert_eq!(cd.text(T0 + 10_000), "0:00");
        assert_eq!(cd.text(T0 + 99_000), "0:00");
        let el = TimeText::Elapsed {
            since: T0,
            format: TimeFormat::Short,
        };
        assert_eq!(el.text(T0 + 999), "0s");
        assert_eq!(el.text(T0 + 192_500), "3m 12s");
        assert_eq!(el.text(T0 - 5_000), "0s");
    }

    #[test]
    fn next_change_is_the_next_tick() {
        let cd = TimeText::Countdown {
            at: T0 + 10_000,
            format: TimeFormat::Clock,
        };
        assert_eq!(cd.next_change(T0), T0 + 1_000);
        assert_eq!(cd.next_change(T0 + 9_500), T0 + 10_000);
        assert_eq!(cd.next_change(T0 + 10_000), Ms::MAX);
        let el = TimeText::Elapsed {
            since: T0,
            format: TimeFormat::Short,
        };
        assert_eq!(el.next_change(T0 + 1_200), T0 + 2_000);
        for now in [T0, T0 + 300, T0 + 59_999] {
            let next = el.next_change(now);
            assert_ne!(el.text(next - 1), el.text(next));
        }
    }

    #[test]
    fn shapes_like_the_schema() {
        assert_eq!(time_shape("3m 5s"), "#m ##s");
        assert_eq!(time_shape("12:40"), "##:##");
        assert_eq!(time_shape("1:02:03"), "#:##:##");
        assert_eq!(time_shape("45s"), "##s");
        assert_eq!(time_shape("2d 3h"), "#d ##h");
        assert_eq!(time_shape("0:05"), "#:##");
    }

    #[test]
    fn the_shape_holds_until_the_leading_number_grows() {
        let el = TimeText::Elapsed {
            since: T0,
            format: TimeFormat::Short,
        };
        // From one to ten minutes: `#m ##s`, every second.
        let w = el.shape(T0 + 60_000);
        assert_eq!(w, "#m ##s");
        for s in 60..600 {
            assert_eq!(el.shape(T0 + s * 1000), w, "{s}");
        }
        assert_eq!(el.shape(T0 + 600_000), "##m ##s");
        assert_eq!(el.shape(T0 + 5_000), "#s");
        assert_eq!(el.shape(T0 + 7_200_000), "#h ##m");
        let cd = TimeText::Countdown {
            at: T0 + 7_200_000,
            format: TimeFormat::Clock,
        };
        assert_eq!(cd.shape(T0), "#:##:##");
        assert_eq!(cd.shape(T0 + 3_601_000), "##:##");
        assert_eq!(cd.shape(T0 + 6_601_000), "#:##");
    }

    #[test]
    fn progress_between_two_moments() {
        let p = Progress {
            from: T0,
            to: T0 + 1000,
            remaining: false,
        };
        assert_eq!(p.value(T0 - 5), 0.0);
        assert_eq!(p.value(T0 + 250), 0.25);
        assert_eq!(p.value(T0 + 5000), 1.0);
        let r = Progress {
            remaining: true,
            ..p
        };
        assert_eq!(r.value(T0 + 250), 0.75);
        let empty = Progress { to: T0, ..p };
        assert_eq!(empty.value(T0 - 1), 1.0);
    }

    #[test]
    fn progress_ticks_about_once_per_pixel_until_it_is_full() {
        let p = Progress {
            from: T0,
            to: T0 + 240_000,
            remaining: true,
        };
        assert_eq!(p.next_change(T0 - 5_000), Some(T0));
        // Four minutes over 480 px: every 500 ms.
        assert_eq!(p.next_change(T0 + 1_000), Some(T0 + 1_500));
        assert_eq!(p.next_change(T0 + 1_499), Some(T0 + 1_500));
        assert_eq!(p.next_change(T0 + 239_800), Some(T0 + 240_000));
        assert_eq!(p.next_change(T0 + 240_000), None);
        // Short spans are capped at 10 redraws a second, long ones at one a second.
        let quick = Progress {
            to: T0 + 2_000,
            ..p
        };
        assert_eq!(quick.next_change(T0), Some(T0 + PROGRESS_MIN_STEP_MS));
        let slow = Progress {
            to: T0 + 3_600_000,
            ..p
        };
        assert_eq!(slow.next_change(T0), Some(T0 + PROGRESS_MAX_STEP_MS));
    }
}
