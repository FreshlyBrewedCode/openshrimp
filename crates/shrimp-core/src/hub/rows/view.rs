//! One local page per shared drawing. The receiver checks the offer and
//! drawing on both edges of a press. Only a presented page supplies hits.

use alloc::vec::Vec;

use super::{focus, list, Hub, RowRender, RowResult, PAGE};
use crate::display::{self, Cmd, DisplayList};
use crate::font::Measure;
use crate::frame::{Frame, Rect};
use crate::layout::{checklist, Draw, Pane, Part};
use crate::time::Ms;
use crate::touch::{live, TARGET};
use crate::widget::Widget;

impl RowResult {
    /// Borrow the byline briefly on failure. The hub's marks speak for success.
    pub fn feedback(self) -> Option<[&'static str; 2]> {
        match self {
            Self::Saved => None,
            Self::Stale => Some(["List changed.", "Check again."]),
            Self::Unavailable | Self::Unknown => {
                Some(["Couldn't confirm save.", "Check the list."])
            }
        }
    }
}

/// Keep this receipt with its pixels until presentation finishes.
pub struct RowFrame {
    pub display: DisplayList,
    render: Option<RowRender>,
    hits: Vec<(u8, Rect)>,
}

pub(super) struct Presented {
    pub hits: Vec<(u8, Rect)>,
    since: Ms,
}

impl RowFrame {
    /// After the last strip. A stale completion disarms even if a newer
    /// drawing with identical pane geometry was already presented.
    pub fn present(self, hub: &mut Hub, frame: &Frame, at: Ms) {
        hub.settled_rows(frame, self.render);
        hub.visible_slots = frame.panes.first().map(|p| slots(p.rect));
        if let Some(r) = hub.rows.as_mut().filter(|r| r.settled) {
            let since = r.view.as_ref().map_or(at, |v| v.since);
            r.view = Some(Presented {
                hits: self.hits,
                since,
            });
        }
    }
}

fn slots(rect: Rect) -> Rect {
    let pad = crate::tokens::profile::PADDING_X;
    Rect {
        x: rect.x + pad,
        y: rect.y + checklist::rows_top(rect.h),
        w: rect.w - 2.0 * pad,
        h: PAGE as f32 * TARGET,
    }
}

impl Hub {
    fn checklist(&self, background: bool) -> Option<(usize, &Widget)> {
        let r = self.rows.as_ref()?;
        if !background && (r.covered || r.talk) {
            return None;
        }
        let id = focus(self.live_scene()?)?;
        let w = self.widgets.get(id)?;
        let d = r
            .drawings
            .iter()
            .position(|d| d.id == id && d.rev == w.rev)?;
        Some((d, w))
    }

    /// A hold or dim can still show the same page underneath. No receipt or hits.
    pub fn covered_rows(
        &self,
        frame: &Frame,
        measure: &dyn Measure,
        result: Option<RowResult>,
    ) -> Option<RowFrame> {
        let (index, w) = self.checklist(true)?;
        self.compose_page(
            frame,
            measure,
            result,
            w,
            self.rows.as_ref()?.drawings[index].first,
            None,
        )
    }

    /// A focused shared List draws its page directly, without a content morph.
    pub fn focused_rows(&self) -> bool {
        self.offline_first.is_some()
            || self
                .live_scene()
                .and_then(focus)
                .is_some_and(|id| self.rows.as_ref().is_some_and(|r| r.drawing(id).is_some()))
    }

    /// The disconnected picture until a new scene arrives. Use the old
    /// definitions even if a new link has already begun sending its own.
    pub fn offline_rows(
        &self,
        frame: &Frame,
        measure: &dyn Measure,
        result: Option<RowResult>,
    ) -> Option<RowFrame> {
        let first = self.offline_first?;
        let id = focus(self.scene.as_ref()?)?;
        let w = if self.fresh_scene {
            &self.widgets
        } else {
            &self.stale
        }
        .get(id)?;
        self.compose_page(frame, measure, result, w, first, None)
    }

    /// Compose instead of the ordinary resting scene when a negotiated
    /// checklist is alone in focus. Keep its page while waiting for an offer.
    pub fn compose_rows(
        &self,
        frame: &Frame,
        measure: &dyn Measure,
        result: Option<RowResult>,
    ) -> Option<RowFrame> {
        let (index, w) = self.checklist(false)?;
        self.compose_page(
            frame,
            measure,
            result,
            w,
            self.rows.as_ref()?.drawings[index].first,
            self.row_render(),
        )
    }

    fn compose_page(
        &self,
        frame: &Frame,
        measure: &dyn Measure,
        result: Option<RowResult>,
        w: &Widget,
        first: usize,
        render: Option<RowRender>,
    ) -> Option<RowFrame> {
        if self.frame.as_ref() != Some(frame) {
            return None;
        }
        let p = frame.panes.first()?;
        let pane = Pane {
            surface: Some(p.surface),
            corners: p.content_corners(),
            ..Pane::new(p.rect.w, p.rect.h)
        };
        let draws = checklist::draws(
            w,
            &pane,
            first,
            result.and_then(RowResult::feedback),
            measure,
        )?;
        let mut display = DisplayList::default();
        display::begin_screen(&mut display, frame);
        if !display::open_pane(&mut display, p) {
            return None;
        }
        let mut hits = Vec::with_capacity(PAGE);
        for d in draws {
            // Centre the target on the drawn dot and span the row's content box.
            if let (Part::RowDot(i), Draw::Rect { x, y, h, .. }) = (d.key.part, &d.draw) {
                hits.push((
                    i,
                    Rect {
                        x: p.rect.x + x,
                        y: p.rect.y + y + (h - TARGET) / 2.0,
                        w: p.rect.w - 2.0 * x,
                        h: TARGET,
                    },
                ));
            }
            display.push_draw(&d.draw, p.rect.x, p.rect.y, 255);
        }
        display.cmds.push(Cmd::Unclip);
        display::end_screen(&mut display, frame);
        Some(RowFrame {
            display,
            render,
            hits,
        })
    }

    /// The original row under this point, and whether it has rested long
    /// enough for a finger landing now. Redrawing the same page keeps its age.
    pub fn row_hit(&self, x: f32, y: f32, now: Ms) -> Option<(u8, bool)> {
        let view = self.rows.as_ref()?.view.as_ref()?;
        let (i, _) = view.hits.iter().find(|(_, rect)| rect.contains(x, y))?;
        Some((*i, live(now, false, view.since, None)))
    }

    /// During a page turn or between offers there is no safe hit map.
    /// A second tap must not escape to the pane while its rows are disabled.
    pub(crate) fn rows_waiting(&self, x: f32, y: f32) -> bool {
        if self.rows.as_ref().is_some_and(|r| r.view.is_some()) {
            return false;
        }
        if self.visible_slots.is_some_and(|rect| rect.contains(x, y)) {
            return true;
        }
        if !self.focused_rows() {
            return false;
        }
        let Some(pane) = self.frame.as_ref().and_then(|f| f.panes.first()) else {
            return false;
        };
        // Reserve the row slots while waiting. The byline still navigates.
        slots(pane.rect).contains(x, y)
    }

    pub(in crate::hub) fn step_rows(&mut self, forward: bool) -> bool {
        let Some((index, widget)) = self.checklist(false) else {
            return false;
        };
        let Some(rows) = list(widget) else {
            return false;
        };
        let count = rows.len();
        let Some(r) = self.rows.as_mut() else {
            return false;
        };
        let drawing = &mut r.drawings[index];
        let first = drawing.first;
        let next = if forward {
            first + PAGE
        } else if first > 0 {
            first - PAGE
        } else {
            return false;
        };
        if next >= count {
            return false;
        }
        drawing.first = next;
        r.invalidate_render();
        true
    }
}
