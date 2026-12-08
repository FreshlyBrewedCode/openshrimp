//! The position dots (#81, the design's `control-centre.md`, board `Cc2eDots`): in full screen,
//! a column on the right edge that says how many widgets left and right page through, which one
//! this is, and which of the others ask.
//!
//! - **What** comes from the hub: the scene's `dots` ([`SceneDots`]: the statuses in paging
//!   order and which one is in view), filled by the OS for focus with two or more widgets. A
//!   split, a stack and an accordion have none: everything is on screen there.
//! - **Where** (tokens `metrics.Dots`): centred on the right edge, `inset` in; dots of `size`,
//!   `gap` apart; the one in view is the long mark, `size` × `long`. Top to bottom is the paging
//!   order.
//! - **Colours** (opaque, the surface's roles): the one in view and news (`notice`) in `text`,
//!   an ask in `accent` (orange; black on orange), the rest `quiet`.
//! - **When** ([`DotsMode`], `tune dots=`): `brief` (the default) shows all of them for
//!   `briefMs` after a move (the widget in view changed), on arriving in focus and after a wake,
//!   then they shrink to nothing in `leaveMs` and only the asks stay, each in its own place,
//!   never the one in view. `always` keeps them all; `off` draws none.
//!
//! The device runs the timer itself ([`Dots`]), so no timer crosses the wire. [`push`] always
//! draws one command per dot (a hidden dot is an empty rectangle in its place), so going from
//! all of them to only the asks changes a few commands in place: the firmware redraws only the
//! rows of the dots that change, in the strip at the right edge, never the whole screen.

use alloc::string::String;

use crate::display::{Cmd, DisplayList, PxRect, SCALE};
use crate::frame::Frame;
use crate::num::to_fx;
use crate::protocol::{Scene, SceneDots};
use crate::time::Ms;
use crate::tokens::{metrics::DOTS, profile, Color, ColorRole, Status, Surface};

/// At most this many dots (the OS pages through at most six widgets).
pub const MAX: usize = DOTS.max as usize;
/// How long all of them show after a move or a wake, ms.
pub const BRIEF_MS: Ms = DOTS.brief_ms as Ms;
/// How long they take to shrink to nothing, ms.
pub const LEAVE_MS: Ms = DOTS.leave_ms as Ms;
/// While they shrink, a frame this often (30 fps).
pub const LEAVE_FRAME_MS: Ms = 33;

/// When the dots show (`tune dots=…`, kept). Room for the setting the design leaves open
/// ("always, 2 s, never"); nothing on the device offers it yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum DotsMode {
    /// All of them for [`BRIEF_MS`] after a move or a wake, then only the asks.
    #[default]
    Brief,
    /// All of them, all the time.
    Always,
    /// None.
    Off,
}

impl DotsMode {
    pub fn name(self) -> &'static str {
        match self {
            DotsMode::Brief => "brief",
            DotsMode::Always => "always",
            DotsMode::Off => "off",
        }
    }

    pub fn parse(s: &str) -> Option<DotsMode> {
        match s {
            "brief" => Some(DotsMode::Brief),
            "always" => Some(DotsMode::Always),
            "off" => Some(DotsMode::Off),
            _ => None,
        }
    }
}

/// The dots' clock: when the brief began, and the widget in view it began for.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Dots {
    /// The widget in view when the last scene had dots; None: the last scene had none.
    key: Option<String>,
    /// When all of them last began to show (a move, arriving in focus, a wake).
    since: Option<Ms>,
}

impl Dots {
    /// A new scene from the hub. A move (another widget in view) and arriving in focus start
    /// the brief; a scene that only changes a status (an ask elsewhere) does not. Returns
    /// whether it started.
    pub fn scene(&mut self, scene: Option<&Scene>, now: Ms) -> bool {
        let key = scene
            .filter(|s| s.dots.is_some())
            .and_then(|s| s.panes.first())
            .map(|p| p.widget.clone());
        let started = key.is_some() && key != self.key;
        if started {
            self.since = Some(now);
        }
        self.key = key;
        started
    }

    /// The screen woke (or came back from the device's own screens): the brief starts again.
    pub fn wake(&mut self, now: Ms) {
        if self.key.is_some() {
            self.since = Some(now);
        }
    }

    /// How much of dot `i` shows (0 hidden … 1 whole).
    pub fn scale(&self, d: &SceneDots, i: usize, mode: DotsMode, now: Ms) -> f32 {
        let here = i == d.at as usize;
        let asks = d.statuses.get(i) == Some(&Status::NeedsYou);
        match mode {
            DotsMode::Off => 0.0,
            DotsMode::Always => 1.0,
            DotsMode::Brief if asks && !here => 1.0,
            DotsMode::Brief => self.brief(now),
        }
    }

    /// All of them while the brief lasts, then shrinking to nothing.
    fn brief(&self, now: Ms) -> f32 {
        let Some(since) = self.since else {
            return 0.0;
        };
        let t = now.saturating_sub(since);
        if t < BRIEF_MS {
            1.0
        } else if t < BRIEF_MS + LEAVE_MS {
            1.0 - (t - BRIEF_MS) as f32 / LEAVE_MS as f32
        } else {
            0.0
        }
    }

    /// When the dots next change by themselves (the brief ends, a frame of the shrink); None:
    /// not before the next scene or wake.
    pub fn next_change(&self, mode: DotsMode, now: Ms) -> Option<Ms> {
        if mode != DotsMode::Brief || self.key.is_none() {
            return None;
        }
        let end = self.since? + BRIEF_MS;
        if now < end {
            Some(end)
        } else if now < end + LEAVE_MS {
            Some((now + LEAVE_FRAME_MS).min(end + LEAVE_MS))
        } else {
            None
        }
    }

    /// Pushes the scene's dots over the composed frame, as they show at `now` on `surface`.
    pub fn push(
        &self,
        l: &mut DisplayList,
        d: &SceneDots,
        surface: Surface,
        mode: DotsMode,
        now: Ms,
    ) {
        let mut scales = [0.0f32; MAX];
        for (i, s) in scales.iter_mut().enumerate().take(d.statuses.len()) {
            *s = self.scale(d, i, mode, now);
        }
        push(l, d, surface, &scales);
    }
}

/// The dot's rectangle at full size (design units): `(x, y, w, h)`.
pub fn rects(d: &SceneDots) -> impl Iterator<Item = (f32, f32, f32, f32)> + '_ {
    let n = d.statuses.len().min(MAX);
    let at = d.at as usize;
    let height = move |i: usize| if i == at { DOTS.long } else { DOTS.size };
    let total: f32 = (0..n).map(height).sum::<f32>() + DOTS.gap * (n.max(1) - 1) as f32;
    let x = profile::CANVAS_WIDTH - DOTS.inset - DOTS.size / 2.0;
    let mut y = (profile::CANVAS_HEIGHT - total) / 2.0;
    (0..n).map(move |i| {
        let h = height(i);
        let r = (x, y, DOTS.size, h);
        y += h + DOTS.gap;
        r
    })
}

/// Dot `i`'s colour on `surface`.
pub fn color(d: &SceneDots, i: usize, surface: Surface) -> Color {
    let c = surface.colors();
    let role = if i == d.at as usize {
        ColorRole::Text
    } else {
        match d.statuses.get(i) {
            Some(Status::NeedsYou) => ColorRole::Accent,
            Some(Status::Notice) => ColorRole::Text,
            _ => ColorRole::Quiet,
        }
    };
    c.get(role)
}

/// The surface the dots sit on in `frame`: the pane under the middle of their column (a peek
/// rises from the bottom edge and never reaches it); black where there is none.
pub fn surface_under(frame: &Frame) -> Surface {
    let x = profile::CANVAS_WIDTH - DOTS.inset;
    let y = profile::CANVAS_HEIGHT / 2.0;
    frame
        .panes
        .iter()
        .rev()
        .find(|p| {
            p.peek.is_none()
                && x >= p.rect.x
                && x < p.rect.x + p.rect.w
                && y >= p.rect.y
                && y < p.rect.y + p.rect.h
        })
        .map_or(Surface::Black, |p| p.surface)
}

/// Pushes the dots with each one's scale (0 hidden … 1 whole; it shrinks about its middle),
/// inside the screen's corners. One opaque fill per dot, also for a hidden one (an empty
/// rectangle in its middle), so the list keeps its length as dots come and go.
pub fn push(l: &mut DisplayList, d: &SceneDots, surface: Surface, scales: &[f32]) {
    if d.at as usize >= d.statuses.len() {
        return;
    }
    let closed = crate::control::reopen(l);
    for (i, (x, y, w, h)) in rects(d).enumerate() {
        let s = scales.get(i).copied().unwrap_or(0.0).clamp(0.0, 1.0);
        let (cx, cy) = (x + w / 2.0, y + h / 2.0);
        let (sw, sh) = (w * s, h * s);
        l.cmds.push(Cmd::Fill {
            rect: PxRect::from_units(cx - sw / 2.0, cy - sh / 2.0, sw, sh),
            radii: [to_fx(sw / 2.0, SCALE); 4],
            color: color(d, i, surface),
            alpha: 255,
        });
    }
    if closed {
        l.cmds.push(Cmd::Unclip);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;
    use alloc::vec::Vec;

    fn dots(at: u32, statuses: &[Status]) -> SceneDots {
        SceneDots {
            at,
            statuses: statuses.to_vec(),
        }
    }

    fn scene(json: &str) -> Scene {
        Scene::parse(json).unwrap()
    }

    const FOCUS_A: &str = r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"a","size":"full","length":240,"surface":"black"}],"dots":{"at":0,"statuses":["calm","needs-you","notice"]}}"#;
    const FOCUS_B: &str = r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"b","size":"full","length":240,"surface":"orange"}],"dots":{"at":1,"statuses":["calm","needs-you","notice"]}}"#;
    const FOCUS_A_ASKS: &str = r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"a","size":"full","length":240,"surface":"black"}],"dots":{"at":0,"statuses":["calm","needs-you","needs-you"]}}"#;
    const SPLIT: &str = r#"{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{"widget":"a","size":"half","length":119,"surface":"black"},{"widget":"b","size":"half","length":119,"surface":"orange"}]}"#;

    #[test]
    fn the_column_is_centred_on_the_right_edge() {
        let d = dots(
            0,
            &[
                Status::Working,
                Status::Notice,
                Status::NeedsYou,
                Status::Calm,
                Status::Calm,
            ],
        );
        let r: Vec<_> = rects(&d).collect();
        assert_eq!(r.len(), 5);
        // 20 + 4 × 8 + 4 × 6 = 76 high, centred: 82 … 158; 13 in from the edge, 8 wide.
        assert_eq!(r[0], (223.0, 82.0, 8.0, 20.0));
        assert_eq!(r[1], (223.0, 108.0, 8.0, 8.0));
        assert_eq!(r[4].1 + r[4].3, 158.0);
        // The long mark moves with `at`; the column stays the same height.
        let d = dots(3, &d.statuses);
        let r: Vec<_> = rects(&d).collect();
        assert_eq!(r[0], (223.0, 82.0, 8.0, 8.0));
        assert_eq!(r[3].3, 20.0);
        assert_eq!(r[4].1 + r[4].3, 158.0);
    }

    #[test]
    fn colours_by_status_and_surface() {
        let d = dots(
            1,
            &[
                Status::NeedsYou,
                Status::Calm,
                Status::Notice,
                Status::Working,
            ],
        );
        let on_black: Vec<u32> = (0..4).map(|i| color(&d, i, Surface::Black).0).collect();
        assert_eq!(on_black, vec![0xFF6A3D, 0xF4EFE8, 0xF4EFE8, 0x8A8580]);
        let on_white: Vec<u32> = (0..4).map(|i| color(&d, i, Surface::White).0).collect();
        assert_eq!(on_white, vec![0xFF6A3D, 0x000000, 0x000000, 0xB4AEA6]);
        let on_orange: Vec<u32> = (0..4).map(|i| color(&d, i, Surface::Orange).0).collect();
        assert_eq!(on_orange, vec![0x000000, 0x000000, 0x000000, 0xC9502C]);
        assert_eq!(color(&d, 3, Surface::Grey).0, 0x8A8580);
    }

    #[test]
    fn brief_then_only_the_asks() {
        let mut c = Dots::default();
        let a = scene(FOCUS_A);
        let d = a.dots.clone().unwrap();
        assert!(c.scene(Some(&a), 1000));
        let at = |c: &Dots, now| -> Vec<f32> {
            (0..3)
                .map(|i| c.scale(&d, i, DotsMode::Brief, now))
                .collect()
        };
        assert_eq!(at(&c, 1000), vec![1.0, 1.0, 1.0]);
        assert_eq!(at(&c, 2999), vec![1.0, 1.0, 1.0]);
        assert_eq!(c.next_change(DotsMode::Brief, 1500), Some(3000));
        // Shrinking: the ask stays whole.
        assert_eq!(at(&c, 3100), vec![0.5, 1.0, 0.5]);
        assert_eq!(c.next_change(DotsMode::Brief, 3100), Some(3133));
        assert_eq!(c.next_change(DotsMode::Brief, 3190), Some(3200));
        assert_eq!(at(&c, 3200), vec![0.0, 1.0, 0.0]);
        assert_eq!(c.next_change(DotsMode::Brief, 3200), None);
        // The same widget in view, only a status changed: no new brief.
        assert!(!c.scene(Some(&scene(FOCUS_A_ASKS)), 5000));
        assert_eq!(at(&c, 5000), vec![0.0, 1.0, 0.0]);
        // A wake starts it again.
        c.wake(9000);
        assert_eq!(at(&c, 9000), vec![1.0, 1.0, 1.0]);
        // Always and off.
        assert_eq!(c.scale(&d, 2, DotsMode::Always, 20_000), 1.0);
        assert_eq!(c.scale(&d, 1, DotsMode::Off, 9000), 0.0);
        assert_eq!(c.next_change(DotsMode::Always, 9000), None);
    }

    #[test]
    fn a_move_and_arriving_in_focus_start_it_the_one_in_view_never_stays() {
        let mut c = Dots::default();
        assert!(!c.scene(Some(&scene(SPLIT)), 0), "a split has no dots");
        assert!(c.scene(Some(&scene(FOCUS_A)), 100), "arriving in focus");
        assert!(c.scene(Some(&scene(FOCUS_B)), 5000), "a move");
        let b = scene(FOCUS_B);
        let d = b.dots.as_ref().unwrap();
        // At rest on the ask itself: nothing stays (the long mark is the one in view).
        let rest: Vec<f32> = (0..3)
            .map(|i| c.scale(d, i, DotsMode::Brief, 9000))
            .collect();
        assert_eq!(rest, vec![0.0, 0.0, 0.0]);
        assert!(!c.scene(Some(&scene(SPLIT)), 9000));
        assert!(c.scene(Some(&scene(FOCUS_B)), 9500), "back in focus");
        assert!(!c.scene(None, 9600));
        c.wake(9700);
        assert_eq!(
            c.next_change(DotsMode::Brief, 9700),
            None,
            "no dots, no clock"
        );
    }

    #[test]
    fn hidden_dots_keep_their_command() {
        let d = dots(0, &[Status::Calm, Status::NeedsYou, Status::Calm]);
        let mut all = DisplayList::default();
        all.cmds.push(Cmd::Unclip);
        let mut rest = all.clone();
        push(&mut all, &d, Surface::Black, &[1.0, 1.0, 1.0]);
        push(&mut rest, &d, Surface::Black, &[0.0, 1.0, 0.0]);
        assert_eq!(all.cmds.len(), rest.cmds.len());
        assert_eq!(all.cmds.len(), 1 + 3);
        assert!(matches!(all.cmds.last(), Some(Cmd::Unclip)));
        // Only the two that left differ; the ask's is the same command.
        let same = |i: usize| all.cmds[i] == rest.cmds[i];
        assert!(!same(0) && same(1) && !same(2));
        let Cmd::Fill { rect, .. } = &rest.cmds[0] else {
            panic!()
        };
        assert_eq!((rect.w, rect.h), (0, 0));
    }

    #[cfg(feature = "raster")]
    #[test]
    fn a_hidden_dot_draws_nothing() {
        use crate::raster::{draw, Area, Options};
        let d = dots(0, &[Status::Calm, Status::NeedsYou, Status::Calm]);
        let mut base = DisplayList::default();
        base.cmds.push(Cmd::Clip {
            rect: PxRect::screen(),
            radii: [0; 4],
        });
        base.cmds.push(Cmd::Unclip);
        let (mut hidden, mut ask_only) = (base.clone(), base.clone());
        push(&mut hidden, &d, Surface::Black, &[0.0, 0.0, 0.0]);
        push(&mut ask_only, &d, Surface::Black, &[0.0, 1.0, 0.0]);
        let px = |l: &DisplayList| {
            let a = Area::screen();
            let mut buf = vec![0u16; (a.w * a.h) as usize];
            draw(l, a, &mut buf, &Options::default());
            buf
        };
        assert_eq!(px(&hidden), px(&base));
        let lit = px(&ask_only).iter().filter(|&&p| p != 0).count();
        // The ask's dot: 16 × 16 px, round (about 201 px, with the anti-aliased edge).
        assert!((180..=256).contains(&lit), "{lit}");
    }

    #[test]
    fn the_surface_under_them() {
        use crate::frame::frame_of;
        assert_eq!(surface_under(&frame_of(&scene(FOCUS_B))), Surface::Orange);
        assert_eq!(surface_under(&frame_of(&scene(FOCUS_A))), Surface::Black);
    }
}
