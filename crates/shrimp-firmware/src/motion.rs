//! Motion between scenes, drawn on an absolute frame schedule (spike #22): frame `k` of a move
//! belongs to `start + k × period` and shows the move at that moment, so a late frame costs
//! smoothness, never timing. A frame that would start after its slot is skipped to the next free
//! slot (counted as late). A move starts at 30 fps; once two frames in a row do not fit, the rest
//! of it runs at the slower rate (20 fps: #22 found 20 and 30 fps hard to tell apart), still on an
//! absolute schedule.
//!
//! **The content morph** (#57, the core's `morph`): a move prepares a [`Morph`] once (both ends
//! of every pane whose content changes laid out and paired); each frame is `frame_at` plus
//! `compose_into`. A widget that changed with the move morphs from the version drawn last
//! (`before`, kept until the move ends) to the new one; a widget that changes without a new
//! scene morphs in place over `motion.durations.content` ([`Move::in_place`]).
//!
//! **When frames do not fit** even at the slower rate, the move steps down, each step for the
//! rest of the move and in the log (`NUM|move`: `morph=all>moving>crisp`, `moving_at`,
//! `crisp_at`):
//!
//! A frame is over budget when it takes longer than `budget` (a kept setting, 55 ms by default:
//! above the slower rate's 50 ms period, so a frame of 50 to 55 ms just runs late on the
//! absolute schedule instead of stepping down; #79).
//!
//! 1. two frames in a row over budget at the slower rate: drawn with `raster::draw_moving` (draws fainter than
//!    10 % left out: a fade ends a little early or starts a little late; #79 found that the
//!    frames over budget are the ones where every fade of a move overlaps). `tune floor=off`
//!    skips this step (for comparing);
//! 2. two more in a row over budget after that: [`Scope::Crisp`] (text moves at its baked
//!    sizes), for a morph with `Scope::All`.
//!
//! `tune morph=off` draws moves as before the morph (`interpolate`: sizes snap, content
//! cross-fades).
//!
//! A new scene arriving mid-move starts from what is on screen: the frame drawn last is the new
//! move's start, and its morphing panes start from their picture ([`Move::snapshot`]).

use std::collections::BTreeMap;

use shrimp_core::font::FontMeasure;
use shrimp_core::frame::{interpolate, transition_ms, Frame, FrameLayout};
use shrimp_core::layout::Answer;
use shrimp_core::morph::{Content, Morph, Options, Scope, Snapshot};
use shrimp_core::pace::{scaled_ms, Ease, Step, Timeline};
use shrimp_core::time::Ms;
use shrimp_core::tokens::motion;
use shrimp_core::widget::Widget;

/// Widgets (and their answers) as they were drawn before a change, by id.
pub type Kept = BTreeMap<String, (Widget, Option<Answer>)>;

/// What a move needs to know to start.
#[derive(Clone, Copy)]
pub struct Start {
    pub now: i64,
    pub fps: u32,
    pub slow_fps: u32,
    pub speed: f32,
    pub ease: Ease,
    /// The morph's scope; None: no morph (`interpolate`).
    pub scope: Option<Scope>,
    /// Frames over budget step down to `raster::draw_moving` first (`tune floor`).
    pub floor: bool,
    /// A frame over this (µs) at the slower rate counts towards a step down (`tune budget`).
    pub budget_us: i64,
    /// The device clock (epoch ms) for laying the ends out.
    pub clock: Ms,
}

pub struct Move {
    pub from: Frame,
    pub to: Frame,
    /// The content morph, if on.
    pub morph: Option<Morph>,
    /// The widgets the move's panes showed before their change (the morph's "before").
    pub before: Kept,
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
    /// The eased progress of the frame drawn last (for a snapshot).
    last_k: f32,
    /// Frames in a row over budget at the slower rate (since the last step down).
    over_slow: u32,
    /// A frame over this (µs) at the slower rate counts towards a step down.
    budget_us: i64,
    /// Whether frames over budget step down to `draw_moving` before crisp.
    floor: bool,
    /// The frame after which it draws with `raster::draw_moving` (the first step down).
    pub moving_at: Option<usize>,
    /// The frame at which it fell back to crisp.
    pub crisp_at: Option<usize>,
    /// Heap the prepared morph holds, and the time it took to prepare (µs).
    heap: usize,
    prepare_us: i64,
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

/// The "before" of a morph: the kept widgets, else the ones of `now`.
pub struct Before<'a> {
    pub kept: &'a Kept,
    pub now: &'a dyn Content,
}

impl Content for Before<'_> {
    fn widget(&self, id: &str) -> Option<&Widget> {
        match self.kept.get(id) {
            Some((w, _)) => Some(w),
            None => self.now.widget(id),
        }
    }
    fn answer(&self, id: &str) -> Option<Answer> {
        match self.kept.get(id) {
            Some((_, a)) => *a,
            None => self.now.answer(id),
        }
    }
}

impl Move {
    /// A move from `from` (what is on screen) to `to`; None when it would be shorter than two
    /// frames (then cut to `to`). `before`: the widgets that changed, as they were drawn;
    /// `snapshot`: what the morphing panes of an interrupted move showed; `after`: the widgets
    /// as they are now.
    pub fn new(
        from: Frame,
        to: Frame,
        before: Kept,
        snapshot: Option<Snapshot>,
        s: &Start,
        after: &dyn Content,
    ) -> Option<Move> {
        let token_ms = transition_ms(&from, &to);
        let what = format!("{}->{}", describe(&from), describe(&to));
        Move::prepare(from, to, token_ms, before, snapshot, what, s, after)
    }

    /// A widget changed without a new scene: its content morphs in place over
    /// `motion.durations.content` (at the device's speed). None without a morph.
    pub fn in_place(
        frame: Frame,
        before: Kept,
        snapshot: Option<Snapshot>,
        s: &Start,
        after: &dyn Content,
    ) -> Option<Move> {
        s.scope?;
        let what = format!("{}:in-place", describe(&frame));
        Move::prepare(
            frame.clone(),
            frame,
            motion::CONTENT_MS,
            before,
            snapshot,
            what,
            s,
            after,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn prepare(
        from: Frame,
        to: Frame,
        token_ms: u32,
        before: Kept,
        snapshot: Option<Snapshot>,
        what: String,
        s: &Start,
        after: &dyn Content,
    ) -> Option<Move> {
        let ms = scaled_ms(token_ms, s.speed);
        let timeline = Timeline::new(s.now, ms, s.fps, s.slow_fps)?;
        let t0 = crate::now_us();
        let morph = s.scope.map(|scope| {
            Morph::new(
                from.clone(),
                to.clone(),
                token_ms,
                &Before {
                    kept: &before,
                    now: after,
                },
                after,
                s.clock,
                &FontMeasure,
                Options { scope },
                snapshot,
            )
        });
        let prepare_us = crate::now_us() - t0;
        let heap = morph.as_ref().map_or(0, |m| m.heap_bytes());
        Some(Move {
            from,
            to,
            morph,
            before,
            timeline,
            ease: s.ease,
            token_ms,
            ms,
            what,
            intervals: Vec::new(),
            busy: Vec::new(),
            last_start: None,
            compose_us: 0,
            render_us: 0,
            last_k: 0.0,
            over_slow: 0,
            budget_us: s.budget_us,
            floor: s.floor,
            moving_at: None,
            crisp_at: None,
            heap,
            prepare_us,
        })
    }

    /// When the next frame is due (µs).
    pub fn next_at(&self) -> i64 {
        self.timeline.next_at()
    }

    /// The frame for now (taking the latest slot that has begun) and its eased progress; None:
    /// the last frame (the rest frame).
    pub fn frame(&mut self, now: i64) -> (Frame, Option<f32>) {
        match self.timeline.step(now) {
            Step::Rest => (self.to.clone(), None),
            Step::At(t) => {
                let k = self.ease.progress(t);
                self.last_k = k;
                (interpolate(&self.from, &self.to, k, self.token_ms), Some(k))
            }
        }
    }

    /// What the morphing panes show on `on_screen` (the frame drawn last), for a move that
    /// interrupts this one. None before the first frame or without a morph.
    pub fn snapshot(&self, on_screen: &Frame) -> Option<Snapshot> {
        let m = self.morph.as_ref()?;
        if self.busy.is_empty() {
            return None;
        }
        Some(m.snapshot(on_screen, self.last_k))
    }

    /// Whether the next frame is drawn with `raster::draw_moving` (the first step down).
    pub fn moving(&self) -> bool {
        self.moving_at.is_some()
    }

    /// A frame started at `start` took `busy` µs (see `Timeline::drawn` for the 20 fps
    /// fallback). Two frames in a row over `budget` at the slower rate step down once: to
    /// `draw_moving`, then (two more) a morph to crisp (the module's doc).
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
        let budget = self.budget_us;
        self.over_slow = if self.timeline.slowed && busy > budget {
            self.over_slow + 1
        } else {
            0
        };
        if self.over_slow < 2 {
            return;
        }
        if self.floor && self.moving_at.is_none() {
            self.moving_at = Some(self.busy.len());
            self.over_slow = 0;
            log::info!(
                "morph: frames over {} ms at the slower rate; faint draws left out for the rest of {} (from frame {})",
                budget / 1000,
                self.what,
                self.busy.len()
            );
            return;
        }
        if let Some(m) = self
            .morph
            .as_mut()
            .filter(|m| m.options.scope == Scope::All)
        {
            m.options.scope = Scope::Crisp;
            self.crisp_at = Some(self.busy.len());
            log::info!(
                "morph: frames over {} ms at the slower rate; crisp for the rest of {} (from frame {})",
                budget / 1000,
                self.what,
                self.busy.len()
            );
        }
    }

    /// The log line of a finished (or interrupted) move.
    pub fn log(&self, how: &str) {
        let (free, min_free) = crate::heap();
        let join = |v: &[u16]| {
            v.iter()
                .map(|x| x.to_string())
                .collect::<Vec<_>>()
                .join(",")
        };
        // The scope it started with, then the steps down it took.
        let start = match &self.morph {
            None => "off",
            Some(_) if self.crisp_at.is_some() => "all",
            Some(m) if m.options.scope == Scope::Crisp => "crisp",
            Some(_) => "all",
        };
        let morph = format!(
            "{start}{}{}",
            if self.moving_at.is_some() {
                ">moving"
            } else {
                ""
            },
            if self.crisp_at.is_some() {
                ">crisp"
            } else {
                ""
            }
        );
        log::info!(
            "NUM|move|{}|{how}|ms={}|ease={}|morph={morph}|floor={}|budget={}|moving_at={}|crisp_at={}|slowed={}|frames={}|late={}|compose_avg_us={}|render_avg_us={}|prepare_us={}|morph_heap={}|free={free}|min_free={min_free}|iv={}|busy={}",
            self.what,
            self.ms,
            self.ease.name(),
            if self.floor { "on" } else { "off" },
            self.budget_us / 1000,
            self.moving_at.map_or(-1, |f| f as i64),
            self.crisp_at.map_or(-1, |f| f as i64),
            self.timeline.slowed,
            self.busy.len(),
            self.timeline.late,
            self.compose_us / self.busy.len().max(1) as i64,
            self.render_us / self.busy.len().max(1) as i64,
            self.prepare_us,
            self.heap,
            join(&self.intervals),
            join(&self.busy)
        );
    }
}
