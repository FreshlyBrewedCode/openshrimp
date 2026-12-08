//! Motion between scenes: the core's `interpolate(from, to, t)` with the motion tokens, drawn
//! on an absolute frame schedule (spike #22): frame `k` of a move belongs to `start + k × period`
//! and shows the move at that moment, so a late frame costs smoothness, never timing. A frame
//! that would start after its slot is skipped to the next free slot (counted as late). A move
//! starts at 30 fps; once two frames in a row do not fit, the rest of it runs at the slower rate (20 fps:
//! #22 found 20 and 30 fps hard to tell apart), still on an absolute schedule.
//!
//! A new scene arriving mid-move starts from what is on screen: the frame drawn last is the new
//! move's start (`interpolate` handles a frame in motion as its start).

use shrimp_core::frame::{interpolate, transition_ms, Frame, FrameLayout};

pub struct Move {
    pub from: Frame,
    pub to: Frame,
    /// Monotonic µs of frame 0 (of the current schedule).
    pub start: i64,
    /// µs per frame, and the slower schedule a move falls back to once a frame does not fit.
    period: i64,
    slow_period: i64,
    /// Where the move began (its timeline: positions come from the time since then).
    begin: i64,
    pub ms: u32,
    /// The slot of the frame drawn last.
    slot: i64,
    /// What it is, for the log: "<from> -> <to>".
    pub what: String,
    /// Per drawn frame: ms since the previous frame's start, and busy ms (compose + draw).
    pub intervals: Vec<u16>,
    pub busy: Vec<u16>,
    /// Slots skipped because a frame ran over.
    pub late: u32,
    last_start: Option<i64>,
    /// It fell back to the slower schedule.
    slowed: bool,
    /// Frames in a row that took longer than the period.
    over: u32,
    /// Summed over the frames: composing the display list, rasterizing.
    compose_us: i64,
    render_us: i64,
}

/// A short name of a frame for the log: layout, pane count, a peek.
pub fn describe(f: &Frame) -> String {
    let panes = f.panes.iter().filter(|p| p.peek.is_none()).count();
    let layout = match f.layout {
        FrameLayout::Focus => "focus",
        FrameLayout::Stack => "stack",
        FrameLayout::Accordion => "accordion",
        FrameLayout::Empty => "empty",
    };
    let peek = if f.panes.iter().any(|p| p.peek.is_some()) {
        "+peek"
    } else {
        ""
    };
    format!("{layout}{panes}{peek}")
}

impl Move {
    pub fn new(from: Frame, to: Frame, now: i64, fps: u32, slow_fps: u32) -> Move {
        let ms = transition_ms(&from, &to);
        let period = 1_000_000 / fps.max(1) as i64;
        let what = format!("{}->{}", describe(&from), describe(&to));
        Move {
            from,
            to,
            start: now,
            period,
            slow_period: (1_000_000 / slow_fps.max(1) as i64).max(period),
            begin: now,
            ms,
            // Frame 0 is `from`, on screen already.
            slot: 0,
            what,
            intervals: Vec::new(),
            busy: Vec::new(),
            late: 0,
            last_start: None,
            slowed: false,
            over: 0,
            compose_us: 0,
            render_us: 0,
        }
    }

    fn end(&self) -> i64 {
        self.begin + self.ms as i64 * 1000
    }

    /// When the next frame is due (µs).
    pub fn next_at(&self) -> i64 {
        (self.start + (self.slot + 1) * self.period).min(self.end())
    }

    /// The frame for now (taking the latest slot that has begun), and whether it is the last.
    pub fn frame(&mut self, now: i64) -> (Frame, bool) {
        let slot = ((now - self.start) / self.period).max(self.slot + 1);
        self.late += (slot - self.slot - 1) as u32;
        self.slot = slot;
        let at = self.start + slot * self.period;
        if at >= self.end() {
            return (self.to.clone(), true);
        }
        let t = (at - self.begin) as f32 / (self.ms as f32 * 1000.0);
        (interpolate(&self.from, &self.to, t, self.ms), false)
    }

    /// A frame started at `start` took `busy` µs. A frame that did not fit its period moves
    /// the rest of the move to the slower schedule (from this frame's slot on).
    pub fn drawn(&mut self, start: i64, busy: i64, compose: i64, render: i64) {
        self.compose_us += compose;
        self.render_us += render;
        // Two frames in a row over the period (the first frame of a move often carries a
        // whole redraw, so one alone does not count).
        self.over = if busy > self.period { self.over + 1 } else { 0 };
        if self.over >= 2 && self.slow_period > self.period {
            self.start += self.slot * self.period;
            self.slot = 0;
            self.period = self.slow_period;
            self.slowed = true;
        }
        if let Some(prev) = self.last_start {
            self.intervals
                .push(((start - prev) / 1000).clamp(0, u16::MAX as i64) as u16);
        }
        self.last_start = Some(start);
        self.busy
            .push((busy / 1000).clamp(0, u16::MAX as i64) as u16);
    }

    /// The log line of a finished (or interrupted) move.
    pub fn log(&self, how: &str) {
        let join = |v: &[u16]| {
            v.iter()
                .map(|x| x.to_string())
                .collect::<Vec<_>>()
                .join(",")
        };
        log::info!(
            "NUM|move|{}|{how}|ms={}|slowed={}|frames={}|late={}|compose_avg_us={}|render_avg_us={}|iv={}|busy={}",
            self.what,
            self.ms,
            self.slowed,
            self.busy.len(),
            self.late,
            self.compose_us / self.busy.len().max(1) as i64,
            self.render_us / self.busy.len().max(1) as i64,
            join(&self.intervals),
            join(&self.busy)
        );
    }
}
