//! Checklist edits belong to one encrypted connection. Keep their tokens out
//! of ordinary widgets, the content morph's copies and the retry queue.

mod view;
pub use view::RowFrame;

use alloc::borrow::Cow;
use alloc::boxed::Box;
use alloc::string::String;
use alloc::vec::Vec;
use serde::Deserialize;

use super::{Effect, Hub};
use crate::frame::Frame;
use crate::input::Outbox;
use crate::layout::checklist::PAGE;
use crate::protocol::{from_hex, HubMessage, Layout, RowLink, Scene};
use crate::widget::{Kind, ListRow, PatchSet, RowPatch, RowState, Widget};

/// Outcome of the one outstanding press. Only Saved confirms a commit. Even
/// then the check marks come from the hub's next drawing, never from the ack.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(from = "String")]
pub enum RowResult {
    Saved,
    Stale,
    Unavailable,
    Unknown,
}

impl From<String> for RowResult {
    fn from(value: String) -> Self {
        match value.as_str() {
            "saved" => Self::Saved,
            "stale" => Self::Stale,
            "unavailable" => Self::Unavailable,
            _ => Self::Unknown,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(try_from = "String")]
pub(super) struct Token([u8; 16]);

impl TryFrom<String> for Token {
    type Error = &'static str;

    fn try_from(s: String) -> Result<Self, Self::Error> {
        from_hex(&s).map(Self).ok_or("invalid checklist token")
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Offer {
    drawing: Token,
    offer: Token,
}

fn offer<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Offer>, D::Error> {
    let raw = <&serde_json::value::RawValue>::deserialize(d)?;
    crate::protocol::object(raw)
        .map(Some)
        .map_err(serde::de::Error::custom)
}

// Read beside the tag, in place of the ordinary first pass. Do not copy
// the widget, patch or scene into an intermediate JSON tree.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Fields<'a> {
    #[serde(borrow)]
    t: Cow<'a, str>,
    pub row_drawing: Option<Token>,
    #[serde(default, deserialize_with = "offer")]
    pub row_offer: Option<Offer>,
    pub row_result: Option<RowResult>,
}

/// Capture when rendering begins. Geometry alone cannot identify a list's contents.
pub struct RowRender(Offer, u32, u64);

struct Drawing {
    id: String,
    rev: u32,
    token: Token,
    first: usize,
    focused: bool,
}

#[derive(PartialEq)]
struct Press {
    widget: String,
    rev: u32,
    offer: Offer,
    row: u8,
    done: bool,
}

#[derive(Default)]
pub(super) struct Rows {
    // At most eight active resource displays (resource-displays.ts).
    drawings: Vec<Drawing>,
    offer: Option<Offer>,
    spent: Option<Token>,
    pressed: Option<Press>,
    pending: Option<u32>,
    settled: bool,
    covered: bool,
    render_epoch: u64,
    view: Option<view::Presented>,
    pub talk: bool,
}

fn list(w: &Widget) -> Option<&[ListRow]> {
    let mut lists = w
        .elements
        .iter()
        .filter(|e| e.key == "list" || matches!(e.kind, Kind::List { .. }));
    let el = lists.next()?;
    match &el.kind {
        Kind::List { rows } if el.key == "list" && lists.next().is_none() => Some(rows),
        _ => None,
    }
}

fn focus(s: &Scene) -> Option<&str> {
    if s.layout != Layout::Focus || s.peek.is_some() {
        return None;
    }
    s.alone_full()
}

fn initial_page(rows: &[ListRow]) -> usize {
    let current = rows
        .iter()
        .position(|row| row.state != RowState::Done)
        .unwrap_or(rows.len() - 1);
    current / PAGE * PAGE
}

impl Rows {
    pub fn clear_offer(&mut self) {
        if let Some(old) = self.offer.take() {
            self.spent = Some(old.offer);
        }
        self.invalidate_render();
    }

    pub fn invalidate_render(&mut self) {
        self.render_epoch = self.render_epoch.wrapping_add(1);
        self.pressed = None;
        self.settled = false;
        self.view = None;
    }

    pub fn forget(&mut self, id: &str) {
        if let Some(i) = self.drawings.iter().position(|d| d.id == id) {
            let old = self.drawings.swap_remove(i);
            if self.offer.is_some_and(|o| o.drawing == old.token) {
                self.clear_offer();
            }
        }
    }

    pub fn drawing(&self, id: &str) -> Option<Token> {
        self.drawings.iter().find(|d| d.id == id).map(|d| d.token)
    }

    pub fn define(&mut self, w: &Widget, drawing: Option<Token>) -> bool {
        // An identical repeat was handled before define. A replacement needs a new token.
        if drawing.is_some() && self.drawing(&w.id) == drawing {
            return false;
        }
        self.forget(&w.id);
        let Some(token) = drawing else { return true };
        let Some(rows) = list(w) else { return false };
        if self.drawings.len() >= 8
            || w.id.is_empty()
            || w.id.encode_utf16().count() > 64
            || self.drawings.iter().any(|d| d.token == token)
        {
            return false;
        }
        self.drawings.push(Drawing {
            id: w.id.clone(),
            rev: w.rev,
            token,
            first: initial_page(rows),
            focused: false,
        });
        true
    }

    /// Only advance the token once the entire patch has been validated and
    /// applied. Two changes can coalesce back to pixel-identical rows.
    pub fn patch(
        &mut self,
        w: &mut Widget,
        rev: u32,
        set: &PatchSet,
        token: Token,
    ) -> Option<bool> {
        let i = self
            .drawings
            .iter()
            .position(|d| d.id == w.id && d.rev == rev)?;
        if w.rev != rev
            || !set.contains_key("list")
            || self
                .drawings
                .iter()
                .any(|d| d.id != w.id && d.token == token)
        {
            return None;
        }
        let old = self.drawings[i].token;
        let mode = if old == token {
            RowPatch::Repeat
        } else {
            RowPatch::New
        };
        let changed = w.patch_with_rows(rev, set, mode).ok()?;
        if old != token {
            if self.offer.is_some_and(|o| o.drawing == old) {
                self.clear_offer();
            }
            self.drawings[i].token = token;
            let rows = list(w)?;
            let drawing = &mut self.drawings[i];
            drawing.first = if drawing.focused {
                drawing.first.min((rows.len() - 1) / PAGE * PAGE)
            } else {
                initial_page(rows)
            };
        }
        Some(changed)
    }

    pub fn scene(&mut self, s: &Scene, offer: Option<Offer>) -> bool {
        if let Some(id) = focus(s) {
            if let Some(d) = self.drawings.iter_mut().find(|d| d.id == id) {
                d.focused = true;
            }
        }
        let Some(o) = offer else {
            self.clear_offer();
            return true;
        };
        if focus(s).and_then(|id| self.drawing(id)) != Some(o.drawing) {
            return false;
        }
        if self.talk || self.spent == Some(o.offer) {
            self.clear_offer();
            return true;
        }
        if self.offer != offer {
            self.clear_offer();
        }
        self.offer = Some(o);
        true
    }
}

impl Hub {
    /// Call once after sending the signed hello from `Hello::to_json_with_rows`
    /// and before receiving this link's welcome. Call `reset` on disconnect.
    pub fn begin_rows(&mut self, _link: RowLink) {
        self.reset();
        self.row_link = self.row_link.wrapping_add(1);
        self.rows = Some(Box::default());
    }

    /// Parse and apply in wire order, including checklist metadata when negotiated.
    /// On any unreadable frame on such a link, disable edits and ask for full state.
    pub fn receive(&mut self, json: &str, still: Option<&Frame>) -> Result<Effect, String> {
        if self.rows.is_none() {
            return Ok(self.apply_on(HubMessage::parse(json)?, still));
        }
        let Ok(fields) = serde_json::from_str::<Fields>(json) else {
            return Ok(self.row_resync());
        };
        let Ok(msg) = HubMessage::parse_tagged(json, &fields.t, fields.row_drawing.is_some())
        else {
            return Ok(self.row_resync());
        };
        Ok(self.apply_frame(msg, still, Some(&fields)))
    }

    pub(super) fn end_rows(&mut self) {
        if let Some(rows) = self.rows.take() {
            if let Some(id) = self.live_scene().and_then(focus) {
                self.offline_first = rows.drawings.iter().find(|d| d.id == id).map(|d| d.first);
            }
            if rows.pending.is_some() {
                self.row_result = Some(RowResult::Unknown);
            }
        }
    }

    pub(super) fn row_resync(&mut self) -> Effect {
        self.end_rows();
        Effect::Resync
    }

    /// Capture just before composing the resting frame. A local cover does not
    /// change hub focus, so an unused offer can survive it, but a press cannot.
    pub fn row_render(&self) -> Option<RowRender> {
        let r = self.rows.as_ref()?;
        if r.covered || r.talk {
            return None;
        }
        Some(RowRender(r.offer?, self.row_link, r.render_epoch))
    }

    /// After presenting that frame, enable only the exact drawing it contains.
    /// Calling settled alone cannot enable a new drawing.
    pub fn settled_rows(&mut self, frame: &Frame, render: Option<RowRender>) {
        self.settled(frame);
        self.visible_slots = None;
        if let Some(r) = &mut self.rows {
            r.settled = !r.covered
                && !r.talk
                && render.is_some_and(|RowRender(offer, link, epoch)| {
                    self.row_link == link && r.offer == Some(offer) && r.render_epoch == epoch
                });
            if !r.settled {
                r.view = None;
                r.pressed = None;
            }
        }
    }

    /// Local screens, including a dark panel, cancel input until a fresh render.
    /// Hub talk is tracked independently.
    pub fn cover_rows(&mut self, covered: bool) {
        if let Some(r) = &mut self.rows {
            r.covered = covered;
            if covered {
                r.invalidate_render();
            }
        }
    }

    fn row_target(&self, widget: &str, row: u8) -> Option<Press> {
        let r = self.rows.as_ref()?;
        if !r.settled
            || r.view
                .as_ref()
                .is_some_and(|v| !v.hits.iter().any(|(i, _)| *i == row))
            || r.pending.is_some()
            || self.row_result.is_some()
            || focus(self.live_scene()?)? != widget
        {
            return None;
        }
        let offer = r.offer?;
        let w = self.widgets.get(widget)?;
        if !r
            .drawings
            .iter()
            .any(|d| d.id == widget && d.rev == w.rev && d.token == offer.drawing)
        {
            return None;
        }
        let done = list(w)?.get(row as usize)?.state != RowState::Done;
        Some(Press {
            widget: widget.into(),
            rev: w.rev,
            offer,
            row,
            done,
        })
    }

    /// Pass the hit from the visible, settled layout, with its original
    /// `Part::RowText` / `RowDot` index (never an offset into a visible slice).
    pub fn row_down(&mut self, widget: &str, row: u8) -> bool {
        let target = self.row_target(widget, row);
        let Some(r) = &mut self.rows else {
            return false;
        };
        r.pressed = target;
        r.pressed.is_some()
    }

    /// Movement off the hit, gesture cancellation or navigation.
    pub fn cancel_row(&mut self) {
        if let Some(r) = &mut self.rows {
            r.pressed = None;
        }
    }

    /// Hit test again at release. Keep the number for the timeout and send the
    /// text immediately on this link only. A set-row never enters the outbox.
    pub fn row_up(&mut self, widget: &str, row: u8, outbox: &mut Outbox) -> Option<(u32, String)> {
        let press = self.rows.as_mut()?.pressed.take()?;
        if press != self.row_target(widget, row)? {
            return None;
        }
        let r = self.rows.as_mut()?;
        r.clear_offer();
        let n = outbox.take_number();
        r.pending = Some(n);
        let offer = u128::from_be_bytes(press.offer.offer.0);
        Some((
            n,
            alloc::format!(
                r#"{{"t":"event","kind":"set-row","n":{n},"offer":"{offer:032x}","row":{row},"done":{}}}"#,
                press.done
            ),
        ))
    }

    pub(super) fn row_ack(&mut self, n: u32, result: Option<RowResult>) {
        if let Some(r) = &mut self.rows {
            if r.pending == Some(n) {
                r.pending = None;
                self.row_result = Some(result.unwrap_or(RowResult::Unknown));
            }
        }
    }

    /// Expire only this send. A late timer cannot cancel a later press.
    pub fn row_timeout(&mut self, n: u32) {
        self.row_ack(n, None);
    }

    /// Drain after each frame, timeout or disconnect, before accepting more input.
    pub fn take_row_result(&mut self) -> Option<RowResult> {
        self.row_result.take()
    }
}
