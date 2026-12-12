//! Audio on the device link (voice, epic #102; the hub's side is `packages/protocol` `audio.ts`):
//! the binary frames a device sends while the shrimp overlay listens, and the level of the
//! voice the overlay shows. The capture itself (the ES7210, I2S, the audio task) is the
//! firmware's; everything here is plain arithmetic, host-tested.
//!
//! - **The frame** ([`encode_frame`]): byte 0 is the kind, `0x01` an audio chunk; bytes 1 to 4
//!   the chunk's sequence number (u32, little-endian, 0 for the first chunk after
//!   `listen-start`); then the audio in the format `listen-start` named. The device sends
//!   `pcm16` (signed 16-bit little-endian, mono) at 16 kHz in 20 ms chunks: 5 + 640 bytes.
//! - **The level** ([`Meter`], [`level`]): the RMS of a stretch of samples in dBFS (the DC
//!   offset taken out). Spike #88 measured the night room at −62 dBFS and speech at −42 RMS
//!   (peaks −28) at 50 cm to 1 m with the gain at 37.5 dB. The overlay's bars grow from
//!   [`LEVEL_FLOOR_DBFS`] (flat) to [`LEVEL_TOP_DBFS`] (the design's full bars) in
//!   [`LEVEL_STEPS`] steps, so a redraw happens only when the step changes.
//! - **Speech** ([`SpeechGate`]): whether a listen hears speech, from its readings alone (no
//!   model). A fixed threshold failed on the desk (room sound at −50 dBFS counted as speech at
//!   515 ms, so the 8 s silence close never ran): the gate measures the room instead. See there.

use alloc::vec::Vec;

/// The one sample rate so far (Hz).
pub const RATE: u32 = 16_000;
/// The format the device names in `listen-start`.
pub const FORMAT: &str = "pcm16";
/// Samples in one chunk: 20 ms.
pub const BLOCK_SAMPLES: usize = (RATE / 50) as usize;
/// The frame kind of an audio chunk (byte 0 of a binary frame).
pub const AUDIO_FRAME: u8 = 0x01;
/// Bytes before the audio: the kind and the sequence number.
pub const HEADER_BYTES: usize = 5;
/// The largest binary frame (header included); the hub drops bigger ones.
pub const MAX_FRAME: usize = 4096;
/// A frame of one 20 ms chunk of `pcm16`.
pub const BLOCK_FRAME_BYTES: usize = HEADER_BYTES + 2 * BLOCK_SAMPLES;

/// The level's bars are flat at or below this RMS (dBFS)…
pub const LEVEL_FLOOR_DBFS: f32 = -60.0;
/// …and at the design's full height at or above this one.
pub const LEVEL_TOP_DBFS: f32 = -30.0;
/// The level in whole steps (0 = flat, `LEVEL_STEPS` = full).
pub const LEVEL_STEPS: u8 = 8;

/// Writes one audio frame: the kind, `seq`, then `pcm` as signed 16-bit little-endian samples.
/// `out` is cleared first (reused from chunk to chunk: no allocation once it has grown).
pub fn encode_frame(seq: u32, pcm: &[i16], out: &mut Vec<u8>) {
    out.clear();
    out.push(AUDIO_FRAME);
    out.extend_from_slice(&seq.to_le_bytes());
    for s in pcm {
        out.extend_from_slice(&s.to_le_bytes());
    }
}

/// Reads a frame's header back: (kind, sequence number, audio bytes). None if it is too short.
pub fn frame_header(frame: &[u8]) -> Option<(u8, u32, usize)> {
    if frame.len() < HEADER_BYTES {
        return None;
    }
    let seq = u32::from_le_bytes([frame[1], frame[2], frame[3], frame[4]]);
    Some((frame[0], seq, frame.len() - HEADER_BYTES))
}

/// A reading of a stretch of samples.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Reading {
    /// RMS around the mean, dBFS (−120 for silence).
    pub rms_dbfs: f32,
    /// The largest sample, dBFS.
    pub peak_dbfs: f32,
    /// Samples read.
    pub n: u32,
}

/// Sums samples until [`Meter::take`].
#[derive(Clone, Debug, Default)]
pub struct Meter {
    n: u32,
    sum: i64,
    sq: u64,
    peak: u16,
}

impl Meter {
    pub fn add(&mut self, pcm: &[i16]) {
        for &s in pcm {
            let v = s as i32;
            self.sum += v as i64;
            self.sq += (v * v) as u64;
            self.peak = self.peak.max(v.unsigned_abs().min(u16::MAX as u32) as u16);
        }
        self.n += pcm.len() as u32;
    }

    /// The reading since the last take; starts again.
    pub fn take(&mut self) -> Reading {
        let n = self.n.max(1) as f32;
        let mean = self.sum as f32 / n;
        let ms = (self.sq as f32 / n - mean * mean).max(0.0);
        let r = Reading {
            rms_dbfs: power_dbfs(ms),
            peak_dbfs: power_dbfs(self.peak as f32 * self.peak as f32),
            n: self.n,
        };
        *self = Meter::default();
        r
    }
}

/// A mean square of 16-bit samples in dBFS (full scale = 32768); −120 for nothing.
pub fn power_dbfs(ms: f32) -> f32 {
    if ms <= 0.0 {
        return -120.0;
    }
    // 10·log10(ms / 32768²) = 10·log10(2)·(log2(ms) − 30)
    (3.010_3 * (log2(ms) - 30.0)).max(-120.0)
}

/// log2 for positive finite `x`, from its exponent and a quadratic on the mantissa (within
/// 0.005, i.e. 0.015 dB: plenty for a level).
fn log2(x: f32) -> f32 {
    let bits = x.to_bits();
    let e = ((bits >> 23) & 0xff) as i32 - 127;
    let m = f32::from_bits((bits & 0x007f_ffff) | 0x3f80_0000);
    e as f32 + (-0.344_848_43 * m + 2.024_665_8) * m - 1.674_877_6
}

// ---------------------------------------------------------------------------------------------
// Speech

/// A listen's first readings are the codec settling, never the room or speech (ms after the
/// listen began; the board read −50 dBFS at ~220 ms in a quiet room).
pub const SETTLE_MS: i64 = 500;
/// The room's level (the floor) is a low percentile of this many recent readings (at the
/// firmware's 10 a second: 4 s). A quiet moment lowers it at once; a noise that goes on becomes
/// the floor once it fills the window, so steady noise stops counting as speech.
pub const FLOOR_READINGS: usize = 40;
/// The floor is the reading at this fraction of the window, lowest first (the 10th percentile:
/// one dropout does not make the room silent).
pub const FLOOR_PERCENTILE: f32 = 0.1;
/// Speech starts this far above the floor (dB)…
pub const SPEECH_ON_DB: f32 = 6.0;
/// …and ends below this (dB): the gap between the two is the hysteresis.
pub const SPEECH_OFF_DB: f32 = 3.0;
/// …and never below this level (dBFS), however quiet the room: a silent room does not make a
/// breath speech.
pub const SPEECH_MIN_DBFS: f32 = -55.0;
/// Readings in a row above the start level before it counts as speech (a click is one).
pub const SPEECH_ON_READINGS: u32 = 2;
/// Readings in a row below the end level before speech ends (a pause between words is shorter).
pub const SPEECH_OFF_READINGS: u32 = 3;
/// For this long after the codec settled, the floor is at most [`EARLY_FLOOR_MAX_DBFS`]: a
/// person who speaks from the first moment is not taken for the room.
pub const EARLY_MS: i64 = 1500;
pub const EARLY_FLOOR_MAX_DBFS: f32 = -45.0;

/// Whether a listen hears speech, from its level readings alone (no model): an adaptive floor
/// (the room, measured from the listen's first readings and the quietest recent ones), speech
/// some dB above it for a few readings in a row, with hysteresis; the codec's settling ignored;
/// a hard minimum. The overlay's 8 s silence close runs from [`SpeechGate::last_speech`], the
/// last reading that counted as speech, so a noisy room still closes.
///
/// | The room | What it does |
/// | --- | --- |
/// | quiet (−62) | the floor −62; the start level is the minimum, −55 |
/// | a steady hum or a fan (−50, −45) | it is the floor: never speech, closes after 8 s |
/// | a click | one reading: never speech |
/// | a keyboard burst | speech while it lasts (it is loud and goes on), closes 8 s after |
/// | a noise that starts mid-listen and goes on | speech until it fills the floor's window (4 s), then the floor |
/// | speech, then silence | speech until 3 readings fall below; closes 8 s after the last |
#[derive(Clone, Debug)]
pub struct SpeechGate {
    start: i64,
    ring: [f32; FLOOR_READINGS],
    len: usize,
    at: usize,
    above: u32,
    below: u32,
    speaking: bool,
    last_speech: Option<i64>,
    /// Every reading after the settling, in 1 dB bins from −100 to −10 dBFS (the board run that
    /// sets the constants reads it: `NUM|talk|levels`).
    hist: [u16; HIST_BINS],
}

/// The histogram's bins: −100 … −10 dBFS, 1 dB each (lower and higher readings go to the ends).
pub const HIST_BINS: usize = 91;

impl SpeechGate {
    /// A new listen began at `start` (ms).
    pub fn new(start: i64) -> SpeechGate {
        SpeechGate {
            start,
            ring: [0.0; FLOOR_READINGS],
            len: 0,
            at: 0,
            above: 0,
            below: 0,
            speaking: false,
            last_speech: None,
            hist: [0; HIST_BINS],
        }
    }

    /// The readings of this listen so far: (dBFS, how many) for each 1 dB bin that has any.
    pub fn levels(&self) -> impl Iterator<Item = (i32, u16)> + '_ {
        self.hist
            .iter()
            .enumerate()
            .filter(|(_, n)| **n > 0)
            .map(|(i, n)| (i as i32 - 100, *n))
    }

    /// The room's level now (dBFS), once a reading after the settling came.
    pub fn floor(&self, now: i64) -> Option<f32> {
        if self.len == 0 {
            return None;
        }
        let mut v = [0.0f32; FLOOR_READINGS];
        v[..self.len].copy_from_slice(&self.ring[..self.len]);
        let v = &mut v[..self.len];
        v.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(core::cmp::Ordering::Equal));
        let i = ((self.len as f32 - 1.0) * FLOOR_PERCENTILE) as usize;
        let f = v[i.min(self.len - 1)];
        Some(if now - self.start < SETTLE_MS + EARLY_MS {
            f.min(EARLY_FLOOR_MAX_DBFS)
        } else {
            f
        })
    }

    /// The level speech starts above (dBFS), or None while the room is not known yet.
    pub fn on_level(&self, now: i64) -> Option<f32> {
        self.floor(now)
            .map(|f| (f + SPEECH_ON_DB).max(SPEECH_MIN_DBFS))
    }

    /// One reading (RMS, dBFS) at `now` (ms): whether speech is heard now.
    pub fn reading(&mut self, rms_dbfs: f32, now: i64) -> bool {
        if now - self.start < SETTLE_MS || rms_dbfs.is_nan() {
            return false;
        }
        // The level against the floor as it was before this reading: a loud reading never
        // raises its own bar.
        let known = self.floor(now);
        let bin = (crate::num::round(rms_dbfs) as i32 + 100).clamp(0, HIST_BINS as i32 - 1);
        self.hist[bin as usize] = self.hist[bin as usize].saturating_add(1);
        self.ring[self.at] = rms_dbfs.max(-120.0);
        self.at = (self.at + 1) % FLOOR_READINGS;
        self.len = (self.len + 1).min(FLOOR_READINGS);
        let Some(floor) = known else {
            return false; // the first reading after the settling: the room
        };
        let on = (floor + SPEECH_ON_DB).max(SPEECH_MIN_DBFS);
        let off = (floor + SPEECH_OFF_DB).max(SPEECH_MIN_DBFS - (SPEECH_ON_DB - SPEECH_OFF_DB));
        if self.speaking {
            if rms_dbfs > off {
                self.below = 0;
                self.last_speech = Some(now);
            } else {
                self.below += 1;
                if self.below >= SPEECH_OFF_READINGS {
                    self.speaking = false;
                    self.above = 0;
                }
            }
        } else if rms_dbfs > on {
            self.above += 1;
            if self.above >= SPEECH_ON_READINGS {
                self.speaking = true;
                self.below = 0;
                self.last_speech = Some(now);
            }
        } else {
            self.above = 0;
        }
        self.speaking
    }

    /// Whether speech is heard now.
    pub fn speaking(&self) -> bool {
        self.speaking
    }

    /// The last reading that counted as speech (ms): the silence close runs from here.
    pub fn last_speech(&self) -> Option<i64> {
        self.last_speech
    }
}

/// The overlay's level for an RMS: 0 (flat) to [`LEVEL_STEPS`] (the design's full bars).
pub fn level(rms_dbfs: f32) -> u8 {
    let t = (rms_dbfs - LEVEL_FLOOR_DBFS) / (LEVEL_TOP_DBFS - LEVEL_FLOOR_DBFS);
    let q = crate::num::round(t.clamp(0.0, 1.0) * LEVEL_STEPS as f32);
    q as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_is_the_kind_the_sequence_number_and_the_samples() {
        let mut out = Vec::new();
        encode_frame(0x0102_0304, &[1, -2, 0x1234], &mut out);
        assert_eq!(out, [1, 4, 3, 2, 1, 1, 0, 0xfe, 0xff, 0x34, 0x12]);
        assert_eq!(frame_header(&out), Some((1, 0x0102_0304, 6)));
        let block = [0i16; BLOCK_SAMPLES];
        encode_frame(7, &block, &mut out);
        assert_eq!(out.len(), BLOCK_FRAME_BYTES);
        assert_eq!(BLOCK_FRAME_BYTES, 645);
        const { assert!(BLOCK_FRAME_BYTES <= MAX_FRAME) };
        assert_eq!(frame_header(&[1, 2]), None);
    }

    #[test]
    fn levels_in_dbfs() {
        // A full-scale square wave is 0 dBFS; half is −6; silence is −120.
        let mut m = Meter::default();
        m.add(&[32767, -32767, 32767, -32767]);
        let r = m.take();
        assert!(r.rms_dbfs.abs() < 0.05, "{r:?}");
        assert!(r.peak_dbfs.abs() < 0.05, "{r:?}");
        m.add(&[16384, -16384]);
        assert!((m.take().rms_dbfs + 6.02).abs() < 0.05);
        m.add(&[0; 64]);
        assert_eq!(m.take().rms_dbfs, -120.0);
        // The DC offset does not count: a constant is silence.
        m.add(&[500; 64]);
        assert_eq!(m.take().rms_dbfs, -120.0);
        // −62 dBFS (the night room at 37.5 dB): an RMS of about 26.
        m.add(&[26, -26, 26, -26]);
        assert!((m.take().rms_dbfs + 62.0).abs() < 0.1);
    }

    #[test]
    fn log2_is_close() {
        for x in [1.0f32, 1.5, 2.0, 3.0, 10.0, 1000.0, 123_456.0, 1.0e9] {
            let want = libm_log2(x);
            assert!((log2(x) - want).abs() < 0.006, "{x}: {} vs {want}", log2(x));
        }
    }

    /// log2 by bisection on powers (the test's own reference, no libm in a no_std core).
    fn libm_log2(x: f32) -> f32 {
        let x = x as f64;
        let (mut lo, mut hi) = (-64.0f64, 64.0f64);
        for _ in 0..80 {
            let mid = (lo + hi) / 2.0;
            if pow2(mid) < x {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        lo as f32
    }

    fn pow2(e: f64) -> f64 {
        // 2^e = 2^int · 2^frac, the fraction by its series (exp(frac · ln 2)).
        let i = e.floor();
        let f = (e - i) * core::f64::consts::LN_2;
        let (mut term, mut sum) = (1.0f64, 1.0f64);
        for k in 1..30 {
            term *= f / k as f64;
            sum += term;
        }
        let mut p = 1.0f64;
        let mut n = i as i32;
        while n > 0 {
            p *= 2.0;
            n -= 1;
        }
        while n < 0 {
            p /= 2.0;
            n += 1;
        }
        p * sum
    }

    #[test]
    fn the_levels_of_the_bars() {
        assert_eq!(level(-70.0), 0);
        assert_eq!(level(-62.0), 0);
        assert_eq!(level(-60.0), 0);
        assert_eq!(level(-42.0), 5);
        assert_eq!(level(-30.0), LEVEL_STEPS);
        assert_eq!(level(-6.0), LEVEL_STEPS);
    }

    // ---- the speech gate, on synthetic level traces (a reading every 100 ms, as the firmware)

    const SILENCE_MS: i64 = 8000;
    const CAP_MS: i64 = 35_000;

    /// A deterministic jitter in ±`db`.
    struct Lcg(u32);
    impl Lcg {
        fn next(&mut self, db: f32) -> f32 {
            self.0 = self.0.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            ((self.0 >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0) * db
        }
    }

    #[derive(Debug, PartialEq)]
    struct Run {
        /// When speech was first heard (ms after the listen began).
        first: Option<i64>,
        /// The last reading that counted as speech.
        last: Option<i64>,
        /// When the device closes the listen: 8 s without speech (from the start, or from the
        /// last speech), or its 35 s cap.
        closes: i64,
    }

    /// Plays `level(t)` (dBFS at ms `t`) through a gate and the overlay's silence rule.
    fn run(level: impl Fn(i64, &mut Lcg) -> f32) -> Run {
        let mut g = SpeechGate::new(0);
        let mut rng = Lcg(7);
        let (mut first, mut since, mut was) = (None, 0, false);
        let mut t = 100;
        while t < CAP_MS {
            let speech = g.reading(level(t, &mut rng), t);
            if speech && first.is_none() {
                first = Some(t);
            }
            if was && !speech {
                since = g.last_speech().unwrap();
            }
            was = speech;
            if !speech && t - since >= SILENCE_MS {
                return Run {
                    first,
                    last: g.last_speech(),
                    closes: t,
                };
            }
            t += 100;
        }
        Run {
            first,
            last: g.last_speech(),
            closes: CAP_MS,
        }
    }

    /// A voice at `db` (its loud syllables) from `from` for `ms`: 200 ms syllables, 100 ms dips
    /// of 8 dB between them, a 300 ms pause after every fourth, over `room`.
    fn voice(t: i64, from: i64, ms: i64, db: f32, room: f32) -> Option<f32> {
        if t < from || t >= from + ms {
            return None;
        }
        let k = (t - from) % 1500;
        Some(match k {
            1200.. => room,
            _ if k % 300 < 200 => db,
            _ => (db - 8.0).max(room),
        })
    }

    #[test]
    fn a_quiet_room_is_never_speech_and_closes_after_8_s() {
        let r = run(|_, n| -62.0 + n.next(1.0));
        assert_eq!(
            r,
            Run {
                first: None,
                last: None,
                closes: 8000
            }
        );
    }

    #[test]
    fn the_desk_a_steady_hum_at_minus_50_is_the_room_not_speech() {
        // Playtest 1 (#159): −50 dBFS counted as speech at 515 ms; the listen never closed.
        let r = run(|_, n| -50.0 + n.next(0.7));
        assert_eq!(
            r,
            Run {
                first: None,
                last: None,
                closes: 8000
            }
        );
        // Even with the codec's settling loud in its first readings.
        let r = run(|t, n| if t < 300 { -30.0 } else { -50.0 + n.next(0.7) });
        assert_eq!(r.first, None);
        assert_eq!(r.closes, 8000);
    }

    #[test]
    fn a_fan_is_the_room() {
        let r = run(|_, n| -45.0 + n.next(2.0));
        assert_eq!(
            r,
            Run {
                first: None,
                last: None,
                closes: 8000
            }
        );
    }

    #[test]
    fn a_click_is_one_reading_never_speech() {
        let r = run(|t, n| {
            if t == 2000 {
                -20.0
            } else {
                -60.0 + n.next(1.0)
            }
        });
        assert_eq!(
            r,
            Run {
                first: None,
                last: None,
                closes: 8000
            }
        );
    }

    #[test]
    fn a_keyboard_burst_counts_while_it_lasts_and_the_listen_closes_8_s_after() {
        let r = run(|t, n| {
            if (2000..3000).contains(&t) {
                if (t / 100) % 2 == 0 {
                    -38.0
                } else {
                    -48.0
                }
            } else {
                -60.0 + n.next(1.0)
            }
        });
        assert!(r.first.is_some_and(|f| (2000..2400).contains(&f)), "{r:?}");
        assert!(r.last.is_some_and(|l| (2700..3000).contains(&l)), "{r:?}");
        assert_eq!(r.closes, r.last.unwrap() + SILENCE_MS);
    }

    #[test]
    fn speech_at_several_levels_is_heard_within_a_few_readings_then_closes_8_s_after_it_ends() {
        for (room, db) in [
            (-62.0, -45.0),
            (-62.0, -38.0),
            (-62.0, -28.0),
            (-50.0, -40.0),
            (-45.0, -36.0),
        ] {
            let r = run(|t, n| voice(t, 1500, 4000, db, room).unwrap_or(room) + n.next(0.7));
            let first = r
                .first
                .unwrap_or_else(|| panic!("{room} {db}: no speech {r:?}"));
            assert!((1500..=1800).contains(&first), "{room} {db}: {r:?}");
            // Its pauses (300 ms) never end it; it ends with the voice.
            let last = r.last.unwrap();
            assert!((5100..5600).contains(&last), "{room} {db}: {r:?}");
            assert_eq!(r.closes, last + SILENCE_MS, "{room} {db}: {r:?}");
        }
    }

    #[test]
    fn speech_too_quiet_for_the_room_is_not_heard() {
        // 4 dB over a fan: not a voice at the desk (below the start level).
        let r = run(|t, n| voice(t, 1500, 4000, -41.0, -45.0).unwrap_or(-45.0) + n.next(0.5));
        assert_eq!(r.first, None);
    }

    #[test]
    fn a_person_who_speaks_from_the_first_moment_is_not_taken_for_the_room() {
        let r = run(|t, n| voice(t, 0, 5000, -36.0, -60.0).unwrap_or(-60.0) + n.next(0.7));
        assert!(r.first.is_some_and(|f| f <= 1000), "{r:?}");
        assert!(r.last.is_some_and(|l| l >= 4500), "{r:?}");
    }

    #[test]
    fn speech_then_silence_closes_8_s_after_the_last_word() {
        let r = run(|t, n| voice(t, 1000, 2000, -35.0, -62.0).unwrap_or(-62.0) + n.next(1.0));
        assert!(r.first.is_some());
        assert_eq!(r.closes, r.last.unwrap() + SILENCE_MS);
        assert!(r.closes < 12_000, "{r:?}");
    }

    #[test]
    fn a_noise_that_never_ends_becomes_the_room_and_the_listen_still_closes() {
        // A fan that starts 3 s in and goes on: speech until it fills the floor's window, then
        // the room; the listen closes long before the hub's 30 s cap.
        let r = run(|t, n| {
            if t >= 3000 {
                -42.0 + n.next(1.5)
            } else {
                -62.0 + n.next(1.0)
            }
        });
        assert!(r.first.is_some_and(|f| f < 3500), "{r:?}");
        assert!(r.last.is_some_and(|l| l < 3000 + 5000), "{r:?}");
        assert!(r.closes < 16_000, "{r:?}");
        // A noise as loud as a voice from the first moment: the same.
        let r = run(|_, n| -38.0 + n.next(1.5));
        assert!(r.closes < 16_000, "{r:?}");
    }

    #[test]
    fn a_room_that_keeps_changing_is_ended_by_the_cap() {
        // A television: loud and quiet in turns for the whole listen. No model can tell it from
        // a voice; the device's 35 s cap (and the hub's 30 s before it) ends it.
        let r = run(|t, n| voice(t, 0, CAP_MS, -32.0, -55.0).unwrap_or(-55.0) + n.next(2.0));
        assert_eq!(r.closes, CAP_MS);
    }

    #[test]
    fn a_silent_room_does_not_lower_the_bar_to_a_breath() {
        let mut g = SpeechGate::new(0);
        for i in 0..40 {
            g.reading(-90.0, 600 + i * 100);
        }
        assert_eq!(g.on_level(5000), Some(SPEECH_MIN_DBFS));
        assert!(!g.reading(-60.0, 4700));
        assert!(!g.reading(-60.0, 4800));
        // The settling never counts, and never measures the room.
        let mut g = SpeechGate::new(1000);
        assert!(!g.reading(-20.0, 1100));
        assert_eq!(g.floor(1100), None);
        // What it read, for the board run: 1 dB bins.
        g.reading(-50.2, 1600);
        g.reading(-49.8, 1700);
        g.reading(-130.0, 1800);
        assert_eq!(
            g.levels().collect::<alloc::vec::Vec<_>>(),
            [(-100, 1), (-50, 2)]
        );
    }
}
