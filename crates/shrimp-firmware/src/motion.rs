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
use shrimp_core::pace::{scaled_ms, Ease, Step, Timeline};

pub struct Move {
    pub from: Frame,
    pub to: Frame,
    timeline: Timeline,
    ease: Ease,
    /// The tokens' duration (ms): `interpolate` times the surface cross-fade from it.
    token_ms: u32,
    /// The move's length at the device's speed (ms).
    pub ms: u32,
    /// What it is, for the log: "<from> -> <to>".
    pub what: String,
    /// Per drawn frame: ms since the previous frame's start, and busy ms (compose + draw).
    pub intervals: Vec<u16>,
    pub busy: Vec<u16>,
    last_start: Option<i64>,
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
    /// A move from `from` to `to` starting `now` (µs); None when it would be shorter than two
    /// frames (then cut to `to`).
    pub fn new(
        from: Frame,
        to: Frame,
        now: i64,
        fps: u32,
        slow_fps: u32,
        speed: f32,
        ease: Ease,
    ) -> Option<Move> {
        let token_ms = transition_ms(&from, &to);
        let ms = scaled_ms(token_ms, speed);
        let timeline = Timeline::new(now, ms, fps, slow_fps)?;
        let what = format!("{}->{}", describe(&from), describe(&to));
        Some(Move {
            from,
            to,
            timeline,
            ease,
            token_ms,
            ms,
            what,
            intervals: Vec::new(),
            busy: Vec::new(),
            last_start: None,
            compose_us: 0,
            render_us: 0,
        })
    }

    /// When the next frame is due (µs).
    pub fn next_at(&self) -> i64 {
        self.timeline.next_at()
    }

    /// The frame for now (taking the latest slot that has begun), and whether it is the last
    /// (the rest frame).
    pub fn frame(&mut self, now: i64) -> (Frame, bool) {
        match self.timeline.step(now) {
            Step::Rest => (self.to.clone(), true),
            Step::At(t) => (
                interpolate(&self.from, &self.to, self.ease.progress(t), self.token_ms),
                false,
            ),
        }
    }

    /// A frame started at `start` took `busy` µs (see `Timeline::drawn` for the fallback).
    pub fn drawn(&mut self, start: i64, busy: i64, compose: i64, render: i64) {
        self.compose_us += compose;
        self.render_us += render;
        self.timeline.drawn(busy);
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
            "NUM|move|{}|{how}|ms={}|ease={}|slowed={}|frames={}|late={}|compose_avg_us={}|render_avg_us={}|iv={}|busy={}",
            self.what,
            self.ms,
            self.ease.name(),
            self.timeline.slowed,
            self.busy.len(),
            self.timeline.late,
            self.compose_us / self.busy.len().max(1) as i64,
            self.render_us / self.busy.len().max(1) as i64,
            join(&self.intervals),
            join(&self.busy)
        );
    }
}
