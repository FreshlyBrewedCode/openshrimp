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
        if let Some(r) = hub.rows.as_mut().filter(|r| r.settled) {
            let since = r.view.as_ref().map_or(at, |v| v.since);
            r.view = Some(Presented {
                hits: self.hits,
                since,
            });
        }
    }
}

impl Hub {
    fn checklist(&self) -> Option<(usize, &Widget)> {
        let r = self.rows.as_ref()?;
        if r.covered || r.talk {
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

    /// Compose instead of the ordinary resting scene when a negotiated
    /// checklist is alone in focus. Keep its page while waiting for an offer.
    pub fn compose_rows(
        &self,
        frame: &Frame,
        measure: &dyn Measure,
        result: Option<RowResult>,
    ) -> Option<RowFrame> {
        let (index, w) = self.checklist()?;
        if self.frame.as_ref() != Some(frame) {
            return None;
        }
        let p = frame.panes.first()?;
        let render = self.row_render();
        let pane = Pane {
            surface: Some(p.surface),
            corners: p.content_corners(),
            ..Pane::new(p.rect.w, p.rect.h)
        };
        let draws = checklist::draws(
            w,
            &pane,
            self.rows.as_ref()?.drawings[index].first,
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
        if self.rows.as_ref().is_some_and(|r| r.view.is_some()) || self.checklist().is_none() {
            return false;
        }
        let Some(pane) = self.frame.as_ref().and_then(|f| f.panes.first()) else {
            return false;
        };
        // Reserve the row slots while waiting. The byline still navigates.
        let pad = crate::tokens::profile::PADDING_X;
        Rect {
            x: pane.rect.x + pad,
            y: pane.rect.y + checklist::rows_top(pane.rect.h),
            w: pane.rect.w - 2.0 * pad,
            h: PAGE as f32 * TARGET,
        }
        .contains(x, y)
    }

    pub(in crate::hub) fn step_rows(&mut self, forward: bool) -> bool {
        let Some((index, widget)) = self.checklist() else {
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
