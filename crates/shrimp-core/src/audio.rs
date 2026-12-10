//! Audio on the device link (voice, epic #102; the hub's side is `packages/protocol` `audio.ts`):
//! the binary frames a device sends while the shrimp overlay listens, and the level of the
//! voice the overlay shows. The capture itself (the ES7210, I2S, the audio task) is the
//! firmware's; everything here is plain arithmetic, host-tested.
//!
//! - **The frame** ([`encode_frame`]): byte 0 is the kind, `0x01` an audio chunk; bytes 1 to 4
//!   the chunk's sequence number (u32, little-endian, 0 for the first chunk after
//!   `listen-start`); then the audio in the format `listen-start` named. The device sends
//!   `pcm16` (signed 16-bit little-endian, mono) at 16 kHz in 20 ms chunks: 5 + 640 bytes.
//! - **The level** ([`Meter`], [`level`], [`speech`]): the RMS of a stretch of samples in dBFS
//!   (the DC offset taken out). Spike #88 measured the night room at −62 dBFS and speech at
//!   −42 RMS (peaks −28) at 50 cm to 1 m with the gain at 37.5 dB: speech is a reading above
//!   [`SPEECH_DBFS`], and the overlay's bars grow from [`LEVEL_FLOOR_DBFS`] (flat) to
//!   [`LEVEL_TOP_DBFS`] (the design's full bars) in [`LEVEL_STEPS`] steps, so a redraw happens
//!   only when the step changes.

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

/// Above this RMS (dBFS) a reading counts as speech: it holds the overlay's silence close.
pub const SPEECH_DBFS: f32 = -52.0;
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

/// Whether a reading's RMS is speech (above [`SPEECH_DBFS`]).
pub fn speech(rms_dbfs: f32) -> bool {
    rms_dbfs > SPEECH_DBFS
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
    fn the_night_room_is_quiet_and_speech_is_speech() {
        assert!(!speech(-62.0));
        assert!(!speech(-55.0));
        assert!(speech(-42.0));
        assert_eq!(level(-70.0), 0);
        assert_eq!(level(-62.0), 0);
        assert_eq!(level(-60.0), 0);
        assert_eq!(level(-42.0), 5);
        assert_eq!(level(-30.0), LEVEL_STEPS);
        assert_eq!(level(-6.0), LEVEL_STEPS);
    }
}
