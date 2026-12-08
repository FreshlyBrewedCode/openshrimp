//! How fast and with which curve a device moves between scenes, and the frame schedule of one
//! move. The lab keeps the motion tokens' timing; a device can run faster (#58: "at least 2x").
//!
//! - **Speed:** a move takes the token's duration divided by the speed factor (2 by default:
//!   960 ms → 480 ms). [`interpolate`](crate::frame::interpolate) still gets the token's
//!   duration, so the surface cross-fade inside the move scales with it.
//! - **Easing:** the token's curve, a snappier ease-out, or linear. `interpolate` applies the
//!   token's curve itself, so another curve is given to it as a warped progress
//!   ([`Ease::progress`]): the token curve's inverse of the wanted curve.
//! - **Schedule** ([`Timeline`]): frame `k` belongs to `start + k × period` and shows the move at
//!   that moment, so a late frame costs smoothness, never timing. Once two frames in a row do
//!   not fit, the rest runs at the slower rate. The last frame drawn is always the rest frame,
//!   and a move shorter than two frames is not a move: it cuts.

use crate::frame::cubic_bezier;
use crate::num::round;
use crate::tokens::motion;

/// The speed factor's range and default.
pub const SPEED_MIN: f32 = 0.5;
pub const SPEED_MAX: f32 = 4.0;
pub const SPEED_DEFAULT: f32 = 2.0;

/// The curve of a move.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ease {
    /// `motion.easing` in the tokens (slow start, long settle).
    Token,
    /// A snappier ease-out: fast start, soft landing (ease-out quart).
    Out,
    Linear,
}

/// Ease-out quart as a cubic Bézier.
const OUT: [f32; 4] = [0.25, 1.0, 0.5, 1.0];

impl Ease {
    pub const ALL: [Ease; 3] = [Ease::Token, Ease::Out, Ease::Linear];

    pub fn name(self) -> &'static str {
        match self {
            Ease::Token => "token",
            Ease::Out => "out",
            Ease::Linear => "linear",
        }
    }

    pub fn parse(s: &str) -> Option<Ease> {
        Ease::ALL.into_iter().find(|e| e.name() == s)
    }

    /// The eased value at linear progress `x` (0…1).
    pub fn apply(self, x: f32) -> f32 {
        let x = x.clamp(0.0, 1.0);
        match self {
            Ease::Token => crate::frame::ease(x),
            Ease::Out => cubic_bezier(OUT[0], OUT[1], OUT[2], OUT[3], x),
            Ease::Linear => x,
        }
    }

    /// The progress to hand `interpolate` (which applies the token's curve) so the move follows
    /// this curve: the token curve's inverse of [`Ease::apply`]. A cubic Bézier's inverse is
    /// the same curve with x and y swapped (it is monotonic: the token's y lie in 0…1).
    pub fn progress(self, x: f32) -> f32 {
        match self {
            Ease::Token => x,
            _ => {
                let [x1, y1, x2, y2] = motion::EASING;
                cubic_bezier(y1, x1, y2, x2, self.apply(x))
            }
        }
    }
}

/// A token duration (ms) at `speed`, the speed clamped to its range.
pub fn scaled_ms(token_ms: u32, speed: f32) -> u32 {
    round(token_ms as f32 / speed.clamp(SPEED_MIN, SPEED_MAX)) as u32
}

/// The schedule of one move (times in µs on the device's monotonic clock).
#[derive(Clone, Debug)]
pub struct Timeline {
    /// Where the move began: positions come from the time since then.
    begin: i64,
    /// Frame 0 of the current schedule (moves on when the rate falls back).
    start: i64,
    period: i64,
    slow_period: i64,
    /// The move's length.
    us: i64,
    /// The slot of the frame drawn last (frame 0, the start, is on screen already).
    slot: i64,
    done: bool,
    /// Slots skipped because a frame ran over.
    pub late: u32,
    /// It fell back to the slower rate.
    pub slowed: bool,
    /// Frames in a row that took longer than the period.
    over: u32,
}

/// What to draw for a frame of a move.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    /// A frame in between: the linear progress (0…1, before easing).
    At(f32),
    /// The rest frame: the move is over.
    Rest,
}

impl Timeline {
    /// A move of `ms` starting `now` at `fps`, falling back to `slow_fps`; None when it is
    /// shorter than two frames at `fps` (then it cuts: draw the rest frame at once).
    pub fn new(now: i64, ms: u32, fps: u32, slow_fps: u32) -> Option<Timeline> {
        let period = 1_000_000 / fps.max(1) as i64;
        let us = ms as i64 * 1000;
        if us < 2 * period {
            return None;
        }
        Some(Timeline {
            begin: now,
            start: now,
            period,
            slow_period: (1_000_000 / slow_fps.max(1) as i64).max(period),
            us,
            slot: 0,
            done: false,
            late: 0,
            slowed: false,
            over: 0,
        })
    }

    fn end(&self) -> i64 {
        self.begin + self.us
    }

    /// When the next frame is due: its slot, or the end if that comes first.
    pub fn next_at(&self) -> i64 {
        (self.start + (self.slot + 1) * self.period).min(self.end())
    }

    /// The frame to draw at `now` (the latest slot that has begun). Once the end has come (or
    /// the slot lies at or past it), the rest frame, and the move is done.
    pub fn step(&mut self, now: i64) -> Step {
        if now >= self.end() {
            self.done = true;
            return Step::Rest;
        }
        let slot = ((now - self.start) / self.period).max(self.slot + 1);
        self.late += (slot - self.slot - 1) as u32;
        self.slot = slot;
        let at = self.start + slot * self.period;
        if at >= self.end() {
            self.done = true;
            return Step::Rest;
        }
        Step::At((at - self.begin) as f32 / self.us as f32)
    }

    pub fn done(&self) -> bool {
        self.done
    }

    /// A frame took `busy` µs. Two frames in a row over the period move the rest of the move to
    /// the slower rate, from this frame's slot on (the first frame of a move often carries a
    /// whole redraw, so one alone does not count).
    pub fn drawn(&mut self, busy: i64) {
        self.over = if busy > self.period { self.over + 1 } else { 0 };
        if self.over >= 2 && self.slow_period > self.period {
            self.start += self.slot * self.period;
            self.slot = 0;
            self.period = self.slow_period;
            self.slowed = true;
        }
    }

    /// µs per frame now.
    pub fn period(&self) -> i64 {
        self.period
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;

    #[test]
    fn speed_divides_the_token_durations() {
        assert_eq!(scaled_ms(960, 2.0), 480);
        assert_eq!(scaled_ms(1080, 2.0), 540);
        assert_eq!(scaled_ms(960, 1.0), 960);
        // Clamped to 0.5…4.
        assert_eq!(scaled_ms(960, 10.0), 240);
        assert_eq!(scaled_ms(960, 0.1), 1920);
    }

    #[test]
    fn eases_start_at_0_end_at_1_and_rise() {
        for e in Ease::ALL {
            assert_eq!(e.apply(0.0), 0.0);
            assert_eq!(e.apply(1.0), 1.0);
            let mut prev = 0.0;
            for i in 1..=100 {
                let v = e.apply(i as f32 / 100.0);
                assert!(v + 1e-5 >= prev, "{e:?} falls at {i}");
                prev = v;
            }
            assert_eq!(Ease::parse(e.name()), Some(e));
        }
        assert_eq!(Ease::parse("bounce"), None);
        // The ease-out is ahead of linear, which is ahead of the token's slow start.
        assert!(Ease::Out.apply(0.3) > Ease::Linear.apply(0.3));
        assert!(Ease::Linear.apply(0.3) > Ease::Token.apply(0.3));
    }

    #[test]
    fn the_warped_progress_gives_the_wanted_curve_through_the_token_curve() {
        for e in Ease::ALL {
            for i in 0..=50 {
                let x = i as f32 / 50.0;
                let through = crate::frame::ease(e.progress(x));
                assert!(
                    (through - e.apply(x)).abs() < 2e-3,
                    "{e:?} at {x}: {through} vs {}",
                    e.apply(x)
                );
            }
        }
    }

    /// Draws a move with frames that take `busy` µs, as the main loop does: returns the times
    /// drawn and their steps.
    fn run(t: &mut Timeline, busy: i64) -> Vec<(i64, Step)> {
        let mut out = Vec::new();
        let mut now = 0;
        while !t.done() {
            now = now.max(t.next_at());
            let s = t.step(now);
            out.push((now, s));
            t.drawn(busy);
            now += busy;
            assert!(out.len() < 1000);
        }
        out
    }

    #[test]
    fn a_480_ms_move_at_20_fps_is_about_10_frames_and_ends_at_rest() {
        let mut t = Timeline::new(0, scaled_ms(960, 2.0), 20, 20).unwrap();
        let frames = run(&mut t, 10_000);
        assert_eq!(frames.len(), 10, "{frames:?}");
        assert_eq!(frames.last().unwrap(), &(480_000, Step::Rest));
        assert!(frames[..9].iter().all(|(_, s)| matches!(s, Step::At(_))));
        assert_eq!(t.late, 0);
    }

    #[test]
    fn the_last_frame_is_the_rest_frame_whatever_the_length() {
        for ms in [67, 100, 240, 333, 480, 540, 999, 1080, 1920] {
            for busy in [5_000, 40_000, 70_000] {
                let mut t = Timeline::new(0, ms, 30, 20).unwrap();
                let frames = run(&mut t, busy);
                let (at, last) = *frames.last().unwrap();
                assert_eq!(last, Step::Rest, "{ms} ms, busy {busy}");
                // Never later than the end plus one frame's work.
                assert!(at <= ms as i64 * 1000 + busy, "{ms} ms, busy {busy}: {at}");
                // Progress only rises and stays below 1 before the rest frame.
                let mut prev = 0.0;
                for (_, s) in &frames[..frames.len() - 1] {
                    let Step::At(p) = *s else {
                        panic!("rest before the end")
                    };
                    assert!(p > prev && p < 1.0);
                    prev = p;
                }
            }
        }
    }

    #[test]
    fn a_move_shorter_than_two_frames_cuts() {
        assert!(Timeline::new(0, 60, 30, 20).is_none());
        assert!(Timeline::new(0, 66, 30, 20).is_none());
        assert!(Timeline::new(0, 67, 30, 20).is_some());
        assert!(Timeline::new(0, 99, 20, 20).is_none());
        assert!(Timeline::new(0, 100, 20, 20).is_some());
    }

    #[test]
    fn two_slow_frames_in_a_row_fall_back_to_the_slower_rate() {
        let mut t = Timeline::new(0, 960, 30, 20).unwrap();
        run(&mut t, 40_000);
        assert!(t.slowed);
        assert_eq!(t.period(), 50_000);
        let mut t = Timeline::new(0, 960, 30, 20).unwrap();
        run(&mut t, 20_000);
        assert!(!t.slowed);
    }

    #[test]
    fn a_late_frame_skips_slots_and_keeps_the_timing() {
        let mut t = Timeline::new(0, 480, 20, 20).unwrap();
        assert_eq!(t.step(50_000), Step::At(50_000.0 / 480_000.0));
        // 120 ms later than the next slot: two slots skipped, the frame shows its own time.
        assert_eq!(t.step(200_000), Step::At(200_000.0 / 480_000.0));
        assert_eq!(t.late, 2);
        assert_eq!(t.step(500_000), Step::Rest);
    }
}
