//! Scene geometry and motion between scenes, as data: a port of the lab's
//! `packages/lab/src/sim/frame.ts`. A scene says what is on screen; a **frame** says where every
//! pane is drawn at one moment (rectangles in design units, surfaces, a cross-fade).
//! [`frame_of`] gives the frame at rest, [`interpolate`] the frame in between, timed and eased
//! by the `motion` tokens. The display list (`display`) turns a frame into device pixels.
//!
//! How a transition moves:
//! - Panes are matched by widget id. A pane in both frames moves and resizes between its two
//!   rectangles and carries both `ends`, so its content can move between its two layouts.
//!   `layout` is the one size snapping content uses (it switches once, where the size crosses a
//!   step).
//! - A pane that arrives grows from zero length where it will sit in the stack; a pane that
//!   leaves shrinks to zero where it would sit. On an empty screen the first pane grows from
//!   the bottom edge, and the last one leaving shrinks into it. Their content fades.
//! - A peek slides in from its edge at its own length and back out the same way.
//! - The shelf (`os:shelf`, ADR 0017) slides in from the left edge over what is there, as a peek
//!   at full width, and back out to the left; the panes under it stand still ([`slides`]). A
//!   question that is a pane on one side and peeks over the shelf on the other is both while it
//!   slides: the pane stands under the shelf, the peek rises or sinks over it. A slide that is
//!   interrupted leaves no hole: the panes that go stand still under the ones that come.
//! - A pane that changes surface cross-fades the colours over `motion.durations.surface`.
//! - Changing the stack axis cannot be tiled in between: the two frames cross-fade.

use alloc::string::String;
use alloc::vec::Vec;

use crate::layout::{Corners, Size};
use crate::num::{floor, lerp};
use crate::protocol::{Direction, Edge, Layout, Scene};
use crate::shelf::SHELF_WIDGET;
use crate::tokens::{motion, profile, Color, Step, Surface};

/// A rectangle in design units.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub fn size(&self) -> Size {
        Size {
            w: self.w,
            h: self.h,
        }
    }

    fn lerp(a: Rect, b: Rect, t: f32) -> Rect {
        Rect {
            x: lerp(a.x, b.x, t),
            y: lerp(a.y, b.y, t),
            w: lerp(a.w, b.w, t),
            h: lerp(a.h, b.h, t),
        }
    }
}

/// One end of a pane's move: its rectangle, and the size and corners its content is laid out
/// for (centred in the rectangle).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PaneEnd {
    pub rect: Rect,
    pub size: Size,
    pub corners: Corners,
}

/// A pane in motion that is in both frames: where it comes from, where it goes, and the eased
/// progress of its rectangle.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ends {
    pub from: PaneEnd,
    pub to: PaneEnd,
    pub k: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FramePane {
    pub widget: String,
    pub rect: Rect,
    pub surface: Surface,
    /// The surface it cross-fades from, drawn under it.
    pub from: Option<Surface>,
    /// The colour it cross-fades from when that was itself a mix (a new scene came mid-fade).
    pub from_background: Option<Color>,
    /// How far the cross-fade from `from` to `surface` has come (0…1); 1 when there is none.
    pub mix: f32,
    /// Drawn over the other panes (a peek, also while it rises, settles or sinks).
    pub peek: Option<Edge>,
    pub open: bool,
    /// 1 except while two frames cross-fade (an axis change).
    pub opacity: f32,
    /// How much of the content shows (a pane that arrives or leaves fades it).
    pub content: f32,
    /// The size the content is laid out at, centred in the pane; None: the pane's own size.
    pub layout: Option<Size>,
    /// The corners the content is laid out for, when they differ from the pane's own.
    pub corners: Option<Corners>,
    pub ends: Option<Ends>,
}

impl FramePane {
    fn at_rest(widget: &str, rect: Rect, surface: Surface) -> FramePane {
        FramePane {
            widget: widget.into(),
            rect,
            surface,
            from: None,
            from_background: None,
            mix: 1.0,
            peek: None,
            open: false,
            opacity: 1.0,
            content: 1.0,
            layout: None,
            corners: None,
            ends: None,
        }
    }

    /// The size the content is laid out at.
    pub fn layout_size(&self) -> Size {
        self.layout.unwrap_or(self.rect.size())
    }

    /// The corners the content is laid out for.
    pub fn content_corners(&self) -> Corners {
        self.corners.unwrap_or(corners_of(self.rect))
    }

    /// The background colour it shows (mid-fade: the mix of its two).
    pub fn background(&self) -> Color {
        let to = self.surface.colors().background;
        match self.from {
            Some(from) if self.mix < 1.0 => self
                .from_background
                .unwrap_or(from.colors().background)
                .mix(to, self.mix),
            _ => to,
        }
    }

    /// The surface it shows now, for starting a new transition from a frame in motion.
    fn shown(&self) -> Surface {
        match self.from {
            Some(f) if self.mix < 0.5 => f,
            _ => self.surface,
        }
    }

    fn is_pane(&self) -> bool {
        self.peek.is_none()
    }

    fn is_shelf(&self) -> bool {
        self.widget == SHELF_WIDGET
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FrameLayout {
    Focus,
    Stack,
    Accordion,
    Empty,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    pub layout: FrameLayout,
    /// The stack axis; None for focus and the empty screen at rest.
    pub direction: Option<Direction>,
    /// Panes in stack order; a peek last.
    pub panes: Vec<FramePane>,
    /// Widgets waiting for room (the scene's `overflow`).
    pub overflow: u32,
    /// Widgets on the shelf (the scene's `shelf`, ADR 0017).
    pub shelf: u32,
}

impl Frame {
    /// Whether anything is below the screen (on the shelf or waiting for room): the shelf's hint
    /// shows ([`crate::display::push_shelf_hint`]).
    pub fn below(&self) -> bool {
        self.overflow > 0 || self.shelf > 0
    }

    /// How far from the left the sliding shelf covers the panes under it on every row, a unit less
    /// than whole (its edge may lie between two pixels); 0 without one, or with one that does not
    /// hide all that is under it. Nothing under it needs drawing.
    pub(crate) fn covered(&self) -> f32 {
        let sliding = self.panes.iter().find(|p| {
            p.is_shelf() && !p.is_pane() && p.opacity >= 1.0 && p.rect.y <= 0.0 && p.rect.h >= H
        });
        sliding.map_or(0.0, |p| (floor(p.rect.x + p.rect.w) - 1.0).max(0.0))
    }
}

const W: f32 = profile::CANVAS_WIDTH;
const H: f32 = profile::CANVAS_HEIGHT;
const R: f32 = profile::CANVAS_CORNER_RADIUS;
const EPS: f32 = 0.5;

/// The frame a scene shows at rest.
pub fn frame_of(scene: &Scene) -> Frame {
    let focus = scene.layout == Layout::Focus;
    let direction = if focus {
        None
    } else {
        Some(scene.direction.unwrap_or(Direction::Vertical))
    };
    let mut panes = Vec::new();
    let mut pos = 0.0;
    for p in &scene.panes {
        let rect = if focus {
            Rect {
                x: 0.0,
                y: 0.0,
                w: W,
                h: H,
            }
        } else if direction == Some(Direction::Horizontal) {
            Rect {
                x: pos,
                y: 0.0,
                w: p.length,
                h: H,
            }
        } else {
            Rect {
                x: 0.0,
                y: pos,
                w: W,
                h: p.length,
            }
        };
        pos += p.length + profile::PANE_GAP;
        let mut fp = FramePane::at_rest(&p.widget, rect, p.surface);
        fp.open = p.open;
        panes.push(fp);
    }
    if let Some(k) = &scene.peek {
        let l = k.length;
        let rect = match k.edge {
            Edge::Bottom => Rect {
                x: 0.0,
                y: H - l,
                w: W,
                h: l,
            },
            Edge::Top => Rect {
                x: 0.0,
                y: 0.0,
                w: W,
                h: l,
            },
            Edge::Left => Rect {
                x: 0.0,
                y: 0.0,
                w: l,
                h: H,
            },
            Edge::Right => Rect {
                x: W - l,
                y: 0.0,
                w: l,
                h: H,
            },
        };
        let mut fp = FramePane::at_rest(&k.widget, rect, k.surface);
        fp.peek = Some(k.edge);
        panes.push(fp);
    }
    Frame {
        layout: if scene.panes.is_empty() {
            FrameLayout::Empty
        } else {
            match scene.layout {
                Layout::Focus => FrameLayout::Focus,
                Layout::Stack => FrameLayout::Stack,
                Layout::Accordion => FrameLayout::Accordion,
            }
        },
        direction,
        panes,
        overflow: scene.overflow.unwrap_or(0),
        shelf: scene.shelf.unwrap_or(0),
    }
}

/// How long the transition from `a` to `b` takes (ms): `accordion` if either is one.
pub fn transition_ms(a: &Frame, b: &Frame) -> u32 {
    if a.layout == FrameLayout::Accordion || b.layout == FrameLayout::Accordion {
        motion::ACCORDION_MS
    } else {
        motion::MOVE_MS
    }
}

/// A CSS-style cubic Bézier easing: progress 0…1 → eased 0…1.
pub fn cubic_bezier(x1: f32, y1: f32, x2: f32, y2: f32, x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let bez = |t: f32, p1: f32, p2: f32| {
        3.0 * (1.0 - t) * (1.0 - t) * t * p1 + 3.0 * (1.0 - t) * t * t * p2 + t * t * t
    };
    let slope = |t: f32, p1: f32, p2: f32| {
        3.0 * (1.0 - t) * (1.0 - t) * p1
            + 6.0 * (1.0 - t) * t * (p2 - p1)
            + 3.0 * t * t * (1.0 - p2)
    };
    // Newton first, bisection where the slope is flat.
    let mut t = x;
    for _ in 0..8 {
        let err = bez(t, x1, x2) - x;
        let d = slope(t, x1, x2);
        if err.abs() < 1e-6 {
            return bez(t, y1, y2);
        }
        if d.abs() < 1e-6 {
            break;
        }
        t -= err / d;
    }
    let (mut lo, mut hi) = (0.0, 1.0);
    t = x;
    for _ in 0..40 {
        let v = bez(t, x1, x2);
        if (v - x).abs() < 1e-7 {
            break;
        }
        if v < x {
            lo = t;
        } else {
            hi = t;
        }
        t = (lo + hi) / 2.0;
    }
    bez(t, y1, y2)
}

/// The motion boards' easing, `motion.easing` in `tokens.json`.
pub fn ease(x: f32) -> f32 {
    let [x1, y1, x2, y2] = motion::EASING;
    cubic_bezier(x1, y1, x2, y2, x)
}

/// Where a pane that is in `this` but not in `other` sits in `other`: the zero-length start of
/// its growth (or the end of its shrinking).
fn entry_rect(p: &FramePane, this: &Frame, other: &Frame) -> Rect {
    let r = p.rect;
    match p.peek {
        Some(Edge::Bottom) => return Rect { y: H, ..r },
        Some(Edge::Top) => return Rect { y: -r.h, ..r },
        Some(Edge::Left) => return Rect { x: -r.w, ..r },
        Some(Edge::Right) => return Rect { x: W, ..r },
        None => {}
    }
    let others: Vec<&FramePane> = other.panes.iter().filter(|o| o.is_pane()).collect();
    if others.is_empty() {
        return Rect {
            x: r.x,
            y: H,
            w: r.w,
            h: 0.0,
        };
    }
    let axis = this
        .direction
        .or(other.direction)
        .unwrap_or(Direction::Vertical);
    let mine: Vec<&FramePane> = this.panes.iter().filter(|o| o.is_pane()).collect();
    let me = mine.iter().position(|q| q.widget == p.widget).unwrap_or(0);
    let mut pos = 0.0;
    for prev in mine[..me].iter().rev() {
        if let Some(q) = others.iter().find(|o| o.widget == prev.widget) {
            pos = if axis == Direction::Horizontal {
                q.rect.x + q.rect.w
            } else {
                q.rect.y + q.rect.h
            };
            break;
        }
    }
    if axis == Direction::Horizontal {
        Rect {
            x: pos,
            y: 0.0,
            w: 0.0,
            h: H,
        }
    } else {
        Rect {
            x: 0.0,
            y: pos,
            w: W,
            h: 0.0,
        }
    }
}

/// Whether the shelf slides between `a` and `b`: it is in one of them, or still sliding in `a`.
fn slides(a: &Frame, b: &Frame) -> bool {
    let from = a.panes.iter().find(|p| p.is_shelf());
    let to = b.panes.iter().any(|p| p.is_shelf());
    from.map_or(to, |p| !to || !p.is_pane())
}

/// The frame between `a` and `b` at progress `t` (0…1 of the transition, linear in time; the
/// easing is applied here). `ms` is the transition's length, which times the surface
/// cross-fade within it.
pub fn interpolate(a: &Frame, b: &Frame, t: f32, ms: u32) -> Frame {
    if t >= 1.0 {
        return b.clone();
    }
    let k = ease(t.max(0.0));
    let surface_t = if ms == 0 {
        1.0
    } else {
        (t * ms as f32 / motion::SURFACE_MS as f32).min(1.0)
    };
    let sk = ease(surface_t);
    let direction = b.direction.or(a.direction);
    let slide = slides(a, b);
    // The shelf slides over its hint first and off it last: none shows while it does.
    let (overflow, shelf) = match (slide, t < 0.5) {
        (true, _) => (0, 0),
        (_, true) => (a.overflow, a.shelf),
        _ => (b.overflow, b.shelf),
    };
    // Under the sliding shelf: what it comes over stays, and what it leaves from is there whole
    // (if it covered the screen; else a pane that arrives does so as ever).
    let stays = slide && b.panes.iter().any(|p| p.is_shelf());
    let there = slide
        && a.panes
            .iter()
            .any(|p| p.is_shelf() && p.rect.x >= 0.0 && p.rect.w >= W && p.rect.h >= H);

    if let (Some(da), Some(db)) = (a.direction, b.direction) {
        if da != db {
            let mut panes = Vec::new();
            for (f, o) in [(a, 1.0 - k), (b, k)] {
                for p in &f.panes {
                    panes.push(FramePane {
                        opacity: p.opacity * o,
                        ..p.clone()
                    });
                }
            }
            return Frame {
                layout: b.layout,
                direction,
                panes,
                overflow,
                shelf,
            };
        }
    }

    // Under and over the sliding shelf a widget is two: its pane and its peek, each on its own.
    let same = |p: &FramePane, q: &FramePane| {
        p.widget == q.widget && (!slide || p.is_shelf() || p.is_pane() == q.is_pane())
    };
    let in_b = |p: &FramePane| b.panes.iter().any(|q| same(q, p));
    // While the shelf slides a pane that goes stands still under the ones that come, so they leave
    // no hole; only one that lies over a pane that remains (it was still arriving) shrinks away.
    let stands = |i: usize| {
        let p = &a.panes[i];
        let over = |q: &FramePane| {
            q.is_pane()
                && in_b(q)
                && q.rect.y + q.rect.h > p.rect.y + EPS
                && p.rect.y + p.rect.h > q.rect.y + EPS
                && q.rect.x + q.rect.w > p.rect.x + EPS
                && p.rect.x + p.rect.w > q.rect.x + EPS
        };
        slide && p.is_pane() && !p.is_shelf() && (stays || !a.panes[..i].iter().any(over))
    };
    let both = |pa: &FramePane, pb: &FramePane| -> FramePane {
        let from = pa.shown();
        let mut out = FramePane::at_rest(&pb.widget, Rect::lerp(pa.rect, pb.rect, k), pb.surface);
        out.opacity = lerp(pa.opacity, pb.opacity, k);
        let mid_fade = pa.from.is_some() && pa.mix < 1.0;
        if from != pb.surface || mid_fade {
            out.from = Some(from);
            out.mix = sk;
            if mid_fade {
                out.from_background = Some(pa.background());
            }
        }
        let start = PaneEnd {
            rect: pa.rect,
            size: pa.layout_size(),
            corners: pa.content_corners(),
        };
        let end = PaneEnd {
            rect: pb.rect,
            size: pb.layout_size(),
            corners: pb.content_corners(),
        };
        let (size, at_end) = layout_size(start.size, end.size, out.rect);
        if size.w != out.rect.w || size.h != out.rect.h {
            out.layout = Some(size);
        }
        let corners = if at_end { end.corners } else { start.corners };
        if corners != corners_of(out.rect) {
            out.corners = Some(corners);
        }
        out.ends = Some(Ends {
            from: start,
            to: end,
            k,
        });
        out.peek = pb.peek.or(pa.peek);
        out.content = lerp(pa.content, pb.content, k);
        out.open = pb.open;
        out
    };

    let mut panes: Vec<FramePane> = Vec::new();
    for pb in &b.panes {
        match a.panes.iter().find(|p| same(p, pb)) {
            Some(pa) => panes.push(both(pa, pb)),
            None => {
                let mut p = pb.clone();
                if there && pb.is_pane() {
                    panes.push(p);
                    continue;
                }
                if slide && pb.is_shelf() {
                    p.peek = Some(Edge::Left);
                }
                p.rect = Rect::lerp(entry_rect(&p, b, a), pb.rect, k);
                p.layout = Some(pb.layout_size());
                p.corners = Some(pb.content_corners());
                if p.is_pane() {
                    p.content = k * pb.content;
                }
                panes.push(p);
            }
        }
    }
    for (i, pa) in a.panes.iter().enumerate() {
        if in_b(pa) {
            continue;
        }
        let mut leaving = pa.clone();
        if slide && pa.is_shelf() {
            leaving.peek = Some(Edge::Left);
        }
        let still = stands(i);
        let to = if still {
            pa.rect
        } else {
            entry_rect(&leaving, a, b)
        };
        leaving.rect = Rect::lerp(pa.rect, to, k);
        if leaving.is_pane() && !still {
            leaving.content = (1.0 - k) * pa.content;
        }
        leaving.layout = Some(pa.layout_size());
        leaving.corners = Some(pa.content_corners());
        leaving.open = false;
        // Leaving in the middle of another move: its ends are this move's (from where it is
        // drawn now, at its size), never the interrupted move's, so it shrinks on from that
        // picture. With the shelf all have ends: their content may change while they show.
        leaving.ends = (slide || pa.ends.is_some()).then(|| {
            let end = |rect| PaneEnd {
                rect,
                size: pa.layout_size(),
                corners: pa.content_corners(),
            };
            Ends {
                from: end(pa.rect),
                to: end(to),
                k,
            }
        });
        // Keep stack order: after the pane it followed in `a`.
        let at = if i > 0 {
            panes
                .iter()
                .position(|p| p.widget == a.panes[i - 1].widget)
                .map_or(0, |j| j + 1)
        } else {
            0
        };
        panes.insert(at, leaving);
    }
    if slide && !stays {
        // What stands first, then the rest of `a` as it was drawn, what comes on top.
        let n = a.panes.len();
        panes.sort_unstable_by_key(|p| match a.panes.iter().position(|q| same(q, p)) {
            Some(i) if !in_b(p) && stands(i) => i,
            Some(i) => n + i,
            None => 2 * n + b.panes.iter().position(|q| same(q, p)).unwrap_or(0),
        });
    }
    // Peeks (rising, settling, sinking) draw over the panes.
    peeks_last(&mut panes);
    Frame {
        layout: b.layout,
        direction,
        panes,
        overflow,
        shelf,
    }
}

/// The size a moving pane's content is laid out at, and whether it is the end's: one of its
/// two end sizes, whichever's step the pane has now; while it passes through other steps, the
/// smaller one, so content never overflows the pane. The content changes once per transition.
pub fn layout_size(start: Size, end: Size, now: Rect) -> (Size, bool) {
    let step = Step::for_size(now.w, now.h);
    if step == Step::for_size(end.w, end.h) {
        return (end, true);
    }
    if step == Step::for_size(start.w, start.h) {
        return (start, false);
    }
    if start.w * start.h <= end.w * end.h {
        (start, false)
    } else {
        (end, true)
    }
}

/// The corner radii of a pane: the screen's radius where the pane reaches the screen's corner,
/// square elsewhere (the screen's own rounded clip does the rest while panes move).
pub fn corners_of(r: Rect) -> Corners {
    let left = r.x <= EPS;
    let top = r.y <= EPS;
    let right = r.x + r.w >= W - EPS;
    let bottom = r.y + r.h >= H - EPS;
    let c = |on: bool| if on { R } else { 0.0 };
    Corners {
        tl: c(top && left),
        tr: c(top && right),
        br: c(bottom && right),
        bl: c(bottom && left),
    }
}

/// The peeks after the panes, each group in its order: a stable partition in place (no sort's
/// scratch on the device's stack and no allocation per frame, #283). Each pane moves up over the
/// peeks before it, which keep their order.
fn peeks_last(panes: &mut [FramePane]) {
    let mut first_peek = 0;
    for i in 0..panes.len() {
        if panes[i].is_pane() {
            panes[first_peek..=i].rotate_right(1);
            first_peek += 1;
        }
    }
}

/// The separator lines between neighbouring panes: whatever lies between one pane's end and the
/// next one's start along the axis. Overlapping panes (a peek over the focused pane) have none.
pub fn separators_of(f: &Frame) -> Vec<Rect> {
    let horizontal = f.direction == Some(Direction::Horizontal);
    let mut rects: Vec<(usize, Rect)> = f
        .panes
        .iter()
        .filter(|p| {
            p.opacity >= 1.0
                && p.rect.w > 0.0
                && p.rect.h > 0.0
                && !(p.is_shelf() && p.peek.is_some())
        })
        .map(|p| p.rect)
        .enumerate()
        .collect();
    // By position, equal ones in pane order: a stable order without the stable sort's 4 KB
    // scratch on the device's stack (#283). `total_cmp`: a total order even for NaN (a sort
    // may panic on one that is not, and a panic restarts the device).
    rects.sort_unstable_by(|(i, a), (j, b)| {
        let (x, y) = if horizontal { (a.x, b.x) } else { (a.y, b.y) };
        x.total_cmp(&y).then(i.cmp(j))
    });
    let rects: Vec<Rect> = rects.into_iter().map(|(_, r)| r).collect();
    let mut out = Vec::new();
    for pair in rects.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let (start, end) = if horizontal {
            (a.x + a.w, b.x)
        } else {
            (a.y + a.h, b.y)
        };
        if end - start > 0.01 {
            out.push(if horizontal {
                Rect {
                    x: start,
                    y: 0.0,
                    w: end - start,
                    h: H,
                }
            } else {
                Rect {
                    x: 0.0,
                    y: start,
                    w: W,
                    h: end - start,
                }
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::ScenePane;
    use alloc::format;
    use alloc::vec;

    fn pane(widget: &str, size: Step, length: f32, surface: Surface) -> ScenePane {
        ScenePane {
            widget: widget.into(),
            size,
            length,
            surface,
            open: false,
        }
    }

    fn scene(layout: Layout, panes: Vec<ScenePane>) -> Scene {
        Scene {
            profile: profile::ID.into(),
            layout,
            direction: (layout != Layout::Focus).then_some(Direction::Vertical),
            panes,
            peek: None,
            overflow: None,
            shelf: None,
            clearable: None,
            dots: None,
        }
    }

    /// #283 replaced stable sorts (4 KB of scratch on the device's stack past 20 items) with
    /// unstable sorts on (key, place) and a partition in place: past 20 items, where the stable
    /// sort took its own path, equal keys keep their order exactly as the stable sort kept it.
    #[test]
    fn past_twenty_equal_keys_keep_the_stable_order() {
        let r = |x: f32, y: f32, h: f32| Rect { x, y, w: 100.0, h };
        // Peeks after panes, each group in its order.
        let mut panes: Vec<FramePane> = (0..27)
            .map(|i| {
                let mut p = FramePane::at_rest(&format!("w{i}"), r(0.0, 0.0, 10.0), Surface::Black);
                if i % 4 == 1 {
                    p.peek = Some(Edge::Bottom);
                }
                p
            })
            .collect();
        let mut want = panes.clone();
        want.sort_by_key(|p| !p.is_pane());
        peeks_last(&mut panes);
        assert_eq!(panes, want);
        // Separators: rectangles at equal positions (and different heights, so the order
        // shows in the result) in pane order, as the stable sort left them.
        let panes: Vec<FramePane> = (0..25)
            .map(|i| {
                let y = (i / 3) as f32 * 40.0;
                FramePane::at_rest(
                    &format!("w{i}"),
                    r(0.0, y, 10.0 + (i % 3) as f32 * 7.0),
                    Surface::Black,
                )
            })
            .rev()
            .collect();
        let f = Frame {
            layout: FrameLayout::Stack,
            direction: Some(Direction::Vertical),
            panes,
            overflow: 0,
            shelf: 0,
        };
        let mut stable: Vec<Rect> = f.panes.iter().map(|p| p.rect).collect();
        stable.sort_by(|a, b| a.y.partial_cmp(&b.y).unwrap());
        let mut want = Vec::new();
        for pair in stable.windows(2) {
            let (start, end) = (pair[0].y + pair[0].h, pair[1].y);
            if end - start > 0.01 {
                want.push((start, end - start));
            }
        }
        let got: Vec<(f32, f32)> = separators_of(&f).iter().map(|s| (s.y, s.h)).collect();
        assert_eq!(got, want);
        assert!(!want.is_empty());
    }

    #[test]
    fn the_easing_is_the_tokens_curve() {
        assert_eq!(ease(0.0), 0.0);
        assert_eq!(ease(1.0), 1.0);
        let mut last = 0.0;
        for i in 1..=100 {
            let v = ease(i as f32 / 100.0);
            assert!(v >= last, "monotone at {i}");
            last = v;
        }
        // Slow in (0.65, 0): the first tenth barely moves.
        assert!(ease(0.1) < 0.05);
        assert!((cubic_bezier(0.25, 0.25, 0.75, 0.75, 0.3) - 0.3).abs() < 1e-4);
    }

    #[test]
    fn a_split_stacks_with_the_gap_and_rounds_the_outer_corners() {
        let f = frame_of(&scene(
            Layout::Stack,
            vec![
                pane("a", Step::Half, 119.0, Surface::Black),
                pane("b", Step::Half, 119.0, Surface::Grey),
            ],
        ));
        assert_eq!(
            f.panes[1].rect,
            Rect {
                x: 0.0,
                y: 121.0,
                w: 240.0,
                h: 119.0
            }
        );
        let c = corners_of(f.panes[0].rect);
        assert_eq!((c.tl, c.tr, c.br, c.bl), (R, R, 0.0, 0.0));
        let seps = separators_of(&f);
        assert_eq!(
            seps,
            vec![Rect {
                x: 0.0,
                y: 119.0,
                w: 240.0,
                h: 2.0
            }]
        );
    }

    #[test]
    fn interpolate_runs_from_one_frame_to_the_next() {
        let a = frame_of(&scene(
            Layout::Focus,
            vec![pane("a", Step::Full, 240.0, Surface::Black)],
        ));
        let b = frame_of(&scene(
            Layout::Stack,
            vec![
                pane("a", Step::Half, 119.0, Surface::Black),
                pane("b", Step::Half, 119.0, Surface::Orange),
            ],
        ));
        let ms = transition_ms(&a, &b);
        assert_eq!(ms, motion::MOVE_MS);
        assert_eq!(interpolate(&a, &b, 1.0, ms), b);
        let start = interpolate(&a, &b, 0.0, ms);
        assert_eq!(start.panes[0].rect, a.panes[0].rect);
        // The newcomer grows from the bottom edge, its content fading in with it.
        assert_eq!(start.panes[1].rect.h, 0.0);
        let mid = interpolate(&a, &b, 0.5, ms);
        let grow = &mid.panes[1];
        assert!(grow.rect.h > 0.0 && grow.rect.h < 119.0);
        assert!(grow.content > 0.0 && grow.content < 1.0);
        // The shrinking pane's content is laid out at one of its two end sizes, never in between.
        let shrink = &mid.panes[0];
        assert!(shrink.ends.is_some());
        let s = shrink.layout_size();
        assert!(
            s == Size { w: 240.0, h: 240.0 } || s == Size { w: 240.0, h: 119.0 },
            "{s:?}"
        );
    }

    #[test]
    fn a_surface_change_cross_fades() {
        let a = frame_of(&scene(
            Layout::Focus,
            vec![pane("a", Step::Full, 240.0, Surface::Grey)],
        ));
        let b = frame_of(&scene(
            Layout::Focus,
            vec![pane("a", Step::Full, 240.0, Surface::Orange)],
        ));
        let mid = interpolate(&a, &b, 0.4, motion::MOVE_MS);
        let p = &mid.panes[0];
        assert_eq!(p.from, Some(Surface::Grey));
        assert!(p.mix > 0.0 && p.mix < 1.0);
        let bg = p.background();
        assert_ne!(bg, Surface::Grey.colors().background);
        assert_ne!(bg, Surface::Orange.colors().background);
    }

    #[test]
    fn a_pane_leaving_mid_move_gets_this_moves_ends() {
        let focus = |w: &str| {
            frame_of(&scene(
                Layout::Focus,
                vec![pane(w, Step::Full, 240.0, Surface::Black)],
            ))
        };
        let split = frame_of(&scene(
            Layout::Stack,
            vec![
                pane("pasta", Step::Half, 119.0, Surface::Black),
                pane("ask", Step::Half, 119.0, Surface::Orange),
            ],
        ));
        let ms = motion::MOVE_MS;
        // focus → split, interrupted at 70 % by a scene without "pasta" (it leaves mid-move).
        let mid = interpolate(&focus("pasta"), &split, 0.7, ms);
        let pasta = |f: &Frame| f.panes.iter().find(|p| p.widget == "pasta").cloned();
        let pasta_mid = pasta(&mid).unwrap();
        assert!((pasta_mid.ends.unwrap().k - ease(0.7)).abs() < 1e-6);
        let leaving = pasta(&interpolate(&mid, &focus("ask"), 0.0, ms)).unwrap();
        let ends = leaving.ends.expect("ends of this move");
        assert_eq!(ends.k, 0.0);
        assert_eq!(ends.from.rect, pasta_mid.rect);
        assert_eq!(ends.from.size, pasta_mid.layout_size());
        // A pane that leaves from rest has no ends (it is laid out at its own size).
        let rest = pasta(&interpolate(&split, &focus("ask"), 0.3, ms)).unwrap();
        assert!(rest.ends.is_none());
    }
}
