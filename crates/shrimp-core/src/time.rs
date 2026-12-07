//! Time bindings, the only logic the device runs (principle 3): `$countdown`, `$elapsed` and
//! `$progress`, sent once with absolute timestamps and evaluated from the device's own clock.
//! The reference is `packages/schema/src/time.ts`.
//!
//! A ticking text is **sized once for its widest form** ([`TimeText::widest`]): every digit of
//! the format's current range at its widest (a tabular cell), so the layout picks the same size
//! and makes the same cuts every second of that range, and the text never jumps (#26). The
//! range changes rarely (a countdown passing an hour, an elapsed time passing a minute), and
//! only then does the layout change.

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

    /// The widest form of the text in the range `now` is in: its shape with every digit as a
    /// digit cell (`0`), and each field at the most digits it reaches in that range. Measured
    /// with tabular digits, it is as wide as the widest text of the range.
    pub fn widest(&self, now: Ms) -> String {
        let s = self.seconds(now);
        let digits = |n: i64| format!("{n}").len();
        let zeros = |n: usize| "0".repeat(n);
        match self.format() {
            TimeFormat::Clock => {
                if s < 3600 {
                    String::from("00:00")
                } else {
                    format!("{}:00:00", zeros(digits(s / 3600)))
                }
            }
            TimeFormat::Short => {
                if s < 60 {
                    String::from("00s")
                } else if s < 3600 {
                    String::from("00m 00s")
                } else if s < 86400 {
                    String::from("00h 00m")
                } else {
                    format!("{}d 00h", zeros(digits(s / 86400)))
                }
            }
        }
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

impl Progress {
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

/// `12:40`, `0:05`, `1:02:03` (clock) or `45s`, `3m 12s`, `1h 5m`, `2d 3h` (short).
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
    fn the_widest_form_holds_for_a_whole_range() {
        let el = TimeText::Elapsed {
            since: T0,
            format: TimeFormat::Short,
        };
        // Every second from one minute to an hour has the same widest form.
        let w = el.widest(T0 + 60_000);
        assert_eq!(w, "00m 00s");
        for s in [60, 69, 70, 599, 600, 3599] {
            assert_eq!(el.widest(T0 + s * 1000), w, "{s}");
            assert!(el.text(T0 + s * 1000).len() <= w.len());
        }
        assert_eq!(el.widest(T0 + 5_000), "00s");
        assert_eq!(el.widest(T0 + 7_200_000), "00h 00m");
        assert_eq!(el.widest(T0 + 86_400_000 * 12), "00d 00h");
        let cd = TimeText::Countdown {
            at: T0 + 7_200_000,
            format: TimeFormat::Clock,
        };
        assert_eq!(cd.widest(T0), "0:00:00");
        assert_eq!(cd.widest(T0 + 3_600_000), "0:00:00");
        assert_eq!(cd.widest(T0 + 3_601_000), "00:00");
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
}
