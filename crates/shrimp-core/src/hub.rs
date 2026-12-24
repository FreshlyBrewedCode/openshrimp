//! What the hub told us: the widgets it defined, the scene, and the answers given on this
//! device. Plain state, no I/O: the firmware's main loop feeds it parsed messages and draws what
//! it holds (here in the core so the host tests it).
//!
//! The rules are the lab's (`packages/lab/src/device/state.ts`):
//! - `welcome` drops every widget: the hub resends them all and the scene. Until that scene
//!   arrives the old widgets stay drawable (`stale`), so a reconnect shows no black frame.
//! - `define`: a new `id` or `rev` replaces the widget; the same `id` + `rev` again is a no-op.
//! - `patch` replaces whole prop values for the widget's current `rev`; `scene` is always the
//!   whole scene; `forget` frees the widget.
//! - A Choice answered here shows as chosen until the widget goes, gets a new `rev`, or a patch
//!   changes that Choice (a new question).
//! - A widget the hub forgets stays drawable (with its answer) until the move that takes it off
//!   screen is over (`gone`): the hub sends `forget` with the scene that removes it.
//! - A widget that a `define` or `patch` changes keeps its previous version (and answer) in
//!   `kept` until the main loop takes them for the content morph (the move's "before") or
//!   draws the change without one.
//! - A grid shown alone full screen opens its pointed item with the middle button (#222):
//!   [`Hub::drawn`] then gives the item as an ordinary widget in the grid's place, until the
//!   middle button again, a scene that does not show the grid alone full screen, or the item
//!   leaving closes it. Everything but the drawing (holds, idle, touch) still sees the grid.
//! - Touch on that grid's roster (#223) points at an item ([`Hub::point`]) or opens it as
//!   middle does; flicks step it as left and right do ([`Hub::press`]).

mod rows;
pub use rows::{RowFrame, RowRender, RowResult};

use alloc::boxed::Box;
use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use crate::buttons::Button;
use crate::frame::{frame_of, Frame};
use crate::layout::Answer;
use crate::protocol::{HubMessage, Scene, StopReason, Talk, TalkState};
use crate::time::Ms;
use crate::widget::{GridEdit, Widget};

/// Conservative for a pane in a column (it can show just icons). A headline
/// edit also moves the pointer, which is invisible in the count form.
fn count_only(frame: &Frame, id: &str) -> bool {
    use crate::tokens::{drop_form, Form, Step};
    frame.panes.iter().filter(|p| p.widget == id).all(|p| {
        let size = p.layout_size();
        drop_form("Entities", Step::for_size(size.w, size.h)) == Some(Form::Count)
    })
}

/// What a message asks of the main loop.
#[derive(Debug, PartialEq)]
pub enum Effect {
    /// Nothing visible changed.
    None,
    /// A change could not be applied. Reconnect for a fresh set of definitions.
    Resync,
    /// The picture may have changed: compose and draw again.
    Redraw,
    /// The hub opened the connection with this challenge: sign it and send `hello` now.
    Challenge {
        v: u32,
        hub_id: String,
        nonce: String,
    },
    /// The hub let us in; its clock (epoch ms).
    /// The hub's clock and its time zone (minutes east of UTC; None from an older hub).
    /// The hub's clock, its time zone, the name it knows this device by.
    /// The hub's clock, its zone, this device's name and the talk state now (#100; None from an
    /// older hub, which reads no revisions on answers either).
    Welcome(Ms, Option<i32>, Option<String>, Option<Talk>),
    /// The hub handled event `n`.
    Ack(u32),
    /// The hub refused us and closes the link (`error` with `fatal`): show the code.
    Refused(String),
    /// What the shrimp overlay shows now (`talk`): the main loop hands it to the overlay.
    Talk(Talk),
    /// Stop capturing audio (`stop`, voice): the main loop hands it to the overlay.
    Stop(StopReason),
    /// A pairing window opened (true) or closed on the hub (#132; sent on version 2 only).
    Pairing(bool),
    /// A firmware update offered (ADR 0015): the main loop hands it to `ota.rs`.
    Update(crate::update::Offer),
    /// The hub withdrew update `id`.
    UpdateCancel(u32),
    /// The hub offers its firmware key (ADR 0015): the main loop hands it to the trust question
    /// (`crate::update::trust`), from the pinned hub's encrypted link only.
    FirmwareKey([u8; 32]),
    /// The hub keeps this shrimp on the lifeline (ADR 0015, section 5): updates only, and the
    /// firmware it can offer. The main loop shows "Your hub is older …".
    Lifeline(crate::update::lifeline::Lifeline),
    /// The owner's phone asks about the networks (ADR 0019): answered on the pinned hub's
    /// encrypted link only.
    #[cfg(feature = "link")]
    Networks(crate::setup::NetworkRequest),
    /// The hub turned the owner's Yes to going back to its firmware down (a non-fatal `error`
    /// `update`, after `update-request`): its words, for "Your hub is older …".
    UpdateRefused(String),
    /// A non-fatal `error` (the code): the link stays. A listen the hub has not taken yet ends
    /// on it (a hub that does not know voice answers `listen-start` this way).
    Error(String),
}

/// A Choice answered on this device.
#[derive(Clone, Debug)]
pub struct Answered {
    pub answer: Answer,
    /// The Choice's key and the widget's rev when it was answered.
    pub key: String,
    pub rev: u32,
}

#[derive(Default)]
pub struct Hub {
    pub widgets: BTreeMap<String, Widget>,
    /// The widgets of the last connection, drawable until its scene is replaced.
    stale: BTreeMap<String, Widget>,
    pub scene: Option<Scene>,
    /// The scene as pane rectangles (at rest), kept with the scene.
    pub frame: Option<Frame>,
    /// `welcome` arrived on this connection.
    pub welcomed: bool,
    /// A scene arrived since the last `welcome`.
    fresh_scene: bool,
    pub answers: BTreeMap<String, Answered>,
    /// Forgotten widgets (and their answers) while a move may still draw them leaving.
    gone: BTreeMap<String, (Widget, Option<Answered>)>,
    /// What changed widgets were before the messages since the last [`Hub::take_kept`]: the
    /// version drawn last and its answer (the content morph's "before").
    kept: BTreeMap<String, (Widget, Option<Answer>)>,
    /// The widgets a `define` or `patch` changed since the last [`Hub::take_changed`] (the
    /// main loop stamps them: an option of a widget that just changed answers nothing yet).
    changed: Vec<String>,
    /// A grid's item opened full screen (#222).
    opened: Option<Opened>,
    /// The hub's shelf level (`welcome`'s `shelf`, [`crate::shelf`]): 0 for an older hub.
    pub shelf: u8,
    /// Kept across reconnects for this boot, even when the hub offers grid changes again.
    whole_grids: bool,
    rows: Option<Box<rows::Rows>>,
    row_result: Option<RowResult>,
    row_link: u32,
    // Page of the last scene until a fresh one arrives. No tokens survive.
    offline_first: Option<usize>,
    // Cancellation only. The network can supersede a page before input drains.
    visible_slots: Option<crate::frame::Rect>,
}

/// A grid's item opened full screen with the middle button (#222): device state, never on the
/// wire, like the grid's pointer.
struct Opened {
    /// The grid widget's id.
    grid: String,
    /// The opened item's id: it holds the grid's pointer while open.
    item: String,
    /// What is drawn in the grid's place ([`Widget::opened`]).
    view: Widget,
}

impl Hub {
    /// The connection closed: nothing from it counts until the next `welcome`; the last picture
    /// stays (the screen says the hub is away).
    pub fn reset(&mut self) {
        self.end_rows();
        self.welcomed = false;
    }

    /// The scene of this connection: welcomed, and a scene arrived since the `welcome`. The
    /// last connection's scene stays drawn until then, but its facts (the tile Clear's counts,
    /// #255) are not this hub's.
    pub fn live_scene(&self) -> Option<&Scene> {
        self.scene
            .as_ref()
            .filter(|_| self.welcomed && self.fresh_scene)
    }

    /// A widget to draw: this connection's, else the last connection's until its scene goes.
    pub fn widget(&self, id: &str) -> Option<&Widget> {
        self.widgets
            .get(id)
            .or_else(|| self.stale.get(id))
            .or_else(|| self.gone.get(id).map(|g| &g.0))
    }

    /// What the screen draws for widget `id`: the widget, or for a grid with an opened item that
    /// item as an ordinary widget (#222). Only the drawing asks this; holds, the idle rules and
    /// touch see the widget as the hub sent it ([`Hub::widget`]).
    pub fn drawn(&self, id: &str) -> Option<&Widget> {
        match &self.opened {
            Some(o) if o.grid == id => Some(&o.view),
            _ => self.widget(id),
        }
    }

    /// The grid whose item is open, if any (#222).
    pub fn opened(&self) -> Option<&str> {
        self.opened.as_ref().map(|o| o.grid.as_str())
    }

    /// What putting widget `id` away does, as the hold of left sees it (#251,
    /// [`crate::shelf::put_away`]): nothing while one of its items is open on this device (#244:
    /// the word would be drawn over one agent and hide the whole grid; back to the grid first).
    pub fn put_away(&self, id: &str) -> Option<crate::shelf::PutAway> {
        if self.opened() == Some(id) {
            return None;
        }
        crate::shelf::put_away(self.widget(id)?, self.shelf)
    }

    pub fn answer(&self, id: &str) -> Option<Answer> {
        self.answers
            .get(id)
            .or_else(|| self.gone.get(id).and_then(|g| g.1.as_ref()))
            .map(|a| a.answer)
    }

    /// The screen is at rest on `frame`: forgotten widgets it does not show are not drawn any
    /// more (one it still shows waits for the scene that takes it away).
    pub fn settled(&mut self, frame: &Frame) {
        if self.frame.as_ref() != Some(frame) {
            if let Some(rows) = &mut self.rows {
                rows.invalidate_render();
            }
        }
        self.gone
            .retain(|id, _| frame.panes.iter().any(|p| p.widget == *id));
    }

    /// The widgets that changed since the last call, as they were before (with their answers).
    pub fn take_kept(&mut self) -> BTreeMap<String, (Widget, Option<Answer>)> {
        core::mem::take(&mut self.kept)
    }

    /// The widgets changed since the last call (see `changed`).
    pub fn take_changed(&mut self) -> Vec<String> {
        core::mem::take(&mut self.changed)
    }

    /// Whether a widget changed since the last [`Hub::take_kept`].
    pub fn changed(&self) -> bool {
        !self.kept.is_empty()
    }

    fn note_change(&mut self, id: &str) {
        if !self.changed.iter().any(|c| c == id) {
            self.changed.push(id.to_string());
        }
    }

    /// Keeps `old` as widget `id`'s version before the change (the first one since the last
    /// take: that is the one on screen).
    fn keep(&mut self, id: &str, old: Widget, answer: Option<Answer>) {
        self.note_change(id);
        self.kept.entry(id.to_string()).or_insert((old, answer));
    }

    /// Whether widget `id` is on screen.
    fn visible(&self, id: &str) -> bool {
        self.scene.as_ref().is_some_and(|s| {
            s.panes.iter().any(|p| p.widget == id)
                || s.peek.as_ref().is_some_and(|p| p.widget == id)
        })
    }

    /// Whether to echo an offer of grid patches on the next link.
    pub fn grid_patches(&self) -> bool {
        !self.whole_grids
    }

    fn reject_grid(&mut self, reason: &str) -> Effect {
        self.end_rows();
        self.whole_grids = true;
        log::warn!("hub: grid change rejected ({reason}), using whole arrays until reboot");
        Effect::Resync
    }

    pub fn apply(&mut self, msg: HubMessage) -> Effect {
        self.apply_on(msg, None)
    }

    /// The firmware knows when a frame is at rest. Only then can it skip morphs
    /// for hidden changes. Mid-move either end might need the previous words.
    pub fn apply_on(&mut self, msg: HubMessage, still: Option<&Frame>) -> Effect {
        self.apply_frame(msg, still, None)
    }

    fn apply_frame(
        &mut self,
        msg: HubMessage,
        still: Option<&Frame>,
        fields: Option<&rows::Fields>,
    ) -> Effect {
        let drawing = fields.and_then(|f| f.row_drawing);
        match msg {
            HubMessage::Challenge { v, hub_id, nonce } => {
                self.end_rows();
                Effect::Challenge { v, hub_id, nonce }
            }
            HubMessage::Welcome {
                v,
                hub,
                now,
                utc_offset,
                name,
                talk,
                shelf,
            } => {
                log::info!(
                    "hub: welcome (protocol {v}, hub {hub}, utc offset {utc_offset:?} min, name {name:?}, talk {:?}, shelf {shelf})",
                    talk.as_ref().map(|t| t.state.name())
                );
                if self.welcomed || v != 3 {
                    self.end_rows();
                }
                if let Some(rows) = &mut self.rows {
                    rows.talk = talk.as_ref().is_some_and(|t| t.state != TalkState::Idle);
                }
                self.shelf = shelf;
                // A reconnect that died before its scene supplied only
                // partial definitions. Keep the last complete picture.
                if self.fresh_scene || self.offline_first.is_none() {
                    self.stale = core::mem::take(&mut self.widgets);
                } else {
                    self.widgets.clear();
                }
                self.welcomed = true;
                self.fresh_scene = false;
                Effect::Welcome(now, utc_offset, name, talk)
            }
            HubMessage::Define(mut w) => {
                if let Some(old) = self.widgets.get(&w.id).filter(|old| old.rev == w.rev) {
                    if self.rows.as_ref().is_some_and(|rows| {
                        rows.drawing(&w.id) != drawing || (drawing.is_some() && old != &w)
                    }) {
                        return self.row_resync();
                    }
                    return Effect::None; // the same define twice is a no-op
                }
                if let Some(rows) = &mut self.rows {
                    if !self.welcomed || !rows.define(&w, drawing) {
                        return self.row_resync();
                    }
                }
                // A grid's pointer goes to the item that changed last (#215).
                if let Some(old) = self.widget(&w.id) {
                    w.carry_pointer(old);
                }
                let answer = self.answer(&w.id);
                let open = self.open_view(&w.id);
                // The old version leaves the map: no third copy of a large grid while the new
                // one is in hand (#215). Kept for the morph as what it needs of it.
                let before = match self.widgets.remove(&w.id) {
                    Some(old) => (old != w).then(|| old.before()),
                    None => self
                        .widget(&w.id)
                        .filter(|old| **old != w)
                        .map(Widget::before),
                };
                if self.answers.get(&w.id).is_some_and(|a| a.rev != w.rev) {
                    self.answers.remove(&w.id);
                }
                let shown = self.visible(&w.id);
                let id = w.id.clone();
                self.widgets.insert(id.clone(), w);
                self.changed_with_open(&id, before, open, answer);
                if shown {
                    Effect::Redraw
                } else {
                    Effect::None
                }
            }
            // Even a peer that ignores the new hello cannot force a reconnect loop.
            HubMessage::InvalidGrids | HubMessage::Grids(_) if self.whole_grids => Effect::None,
            HubMessage::InvalidGrids => self.reject_grid("invalid frame"),
            HubMessage::Grids(changes) => {
                let settled = still.filter(|f| Some(*f) == self.frame.as_ref());
                let mut redraw = false;
                for change in changes {
                    let id = &change.id;
                    if self.rows.as_ref().is_some_and(|r| r.drawing(id).is_some()) {
                        return self.row_resync();
                    }
                    let visible = self.visible(id);
                    let answer = self.answer(id);
                    let open = self.open_view(id);
                    let Some(w) = self.widgets.get_mut(id) else {
                        continue;
                    };
                    if w.rev != change.rev {
                        continue;
                    }
                    // One snapshot per widget per draw. An opened grid already has its
                    // own snapshot of the view the user sees.
                    let hidden = settled.is_some() && !visible;
                    let compact = open.is_none() && settled.is_some_and(|f| count_only(f, id));
                    let skip = |edit| hidden || (edit == GridEdit::Words && compact);
                    let mut before = None;
                    let edit = match w.patch_grid(&change, |old, edit| {
                        if !skip(edit) && open.is_none() && !self.kept.contains_key(id) {
                            before = Some(old.before());
                        }
                    }) {
                        Ok(GridEdit::Same) => continue,
                        Ok(edit) => edit,
                        Err(e) => return self.reject_grid(e),
                    };
                    if skip(edit) {
                        self.note_change(id);
                        continue;
                    }
                    self.changed_with_open(id, before, open, answer);
                    redraw |= visible;
                }
                if redraw {
                    Effect::Redraw
                } else {
                    Effect::None
                }
            }
            HubMessage::Patch { id, rev, set } => {
                let answer = self.answer(&id);
                let open = self.open_view(&id);
                let old = self.rows.as_ref().and_then(|r| r.drawing(&id));
                if old.is_some() != drawing.is_some() {
                    return self.row_resync();
                }
                let Some(w) = self.widgets.get_mut(&id) else {
                    return Effect::None;
                };
                // What the morph needs of the version on screen (a grid's: lean), then the
                // patch in place (a grid's pointer carried inside, #215).
                let before = w.before();
                let changed = if let (Some(rows), Some(token)) = (&mut self.rows, drawing) {
                    let Some(changed) = rows.patch(w, rev, &set, token) else {
                        return self.row_resync();
                    };
                    changed
                } else {
                    match w.patch(rev, &set) {
                        Err(e) => {
                            // The error names a category and a place, never the hub's content
                            // (`widget::json_error`), as the `error` branch below logs no message.
                            log::warn!("hub: patch for {id} ignored: {e}");
                            return Effect::None;
                        }
                        Ok(changed) => changed,
                    }
                };
                if changed {
                    self.changed_with_open(&id, Some(before), open, answer);
                }
                // A patch to the answered Choice itself is a new question.
                if self
                    .answers
                    .get(&id)
                    .is_some_and(|a| rev == a.rev && set.contains_key(&a.key))
                {
                    self.answers.remove(&id);
                }
                if self.visible(&id) {
                    Effect::Redraw
                } else {
                    Effect::None
                }
            }
            HubMessage::Scene(s) => {
                if let Some(rows) = &mut self.rows {
                    if self.scene.as_ref() != Some(&s) {
                        rows.invalidate_render();
                    }
                    if !self.welcomed || !rows.scene(&s, fields.and_then(|f| f.row_offer)) {
                        return self.row_resync();
                    }
                }
                if !self.fresh_scene {
                    // The first scene since `welcome`: the old connection's widgets are gone.
                    self.fresh_scene = true;
                    self.stale.clear();
                    let widgets = &self.widgets;
                    self.answers.retain(|id, _| widgets.contains_key(id));
                }
                self.offline_first = None;
                self.frame = Some(frame_of(&s));
                // An opened item lives only while its grid is alone full screen (#222): a peek
                // rising, a split, a press that paged away close it (the move shows it close).
                if self
                    .opened
                    .as_ref()
                    .is_some_and(|o| s.alone_full() != Some(o.grid.as_str()))
                {
                    self.close();
                }
                self.scene = Some(s);
                Effect::Redraw
            }
            HubMessage::Forget { id } => {
                if let Some(rows) = &mut self.rows {
                    rows.forget(&id);
                }
                let shown = self.visible(&id);
                if let Some(w) = self.widgets.remove(&id) {
                    let a = self.answers.remove(&id);
                    // An opened item leaves as it is drawn.
                    let w = match self.opened.take() {
                        Some(o) if o.grid == id => o.view,
                        o => {
                            self.opened = o;
                            w
                        }
                    };
                    self.gone.insert(id, (w, a));
                }
                if shown {
                    Effect::Redraw
                } else {
                    Effect::None
                }
            }
            HubMessage::Ack { n } => {
                self.row_ack(n, fields.and_then(|f| f.row_result));
                Effect::Ack(n)
            }
            HubMessage::Talk(t) => {
                if let Some(rows) = &mut self.rows {
                    rows.talk = t.state != TalkState::Idle;
                    if rows.talk {
                        rows.clear_offer();
                    }
                }
                Effect::Talk(t)
            }
            HubMessage::Stop(r) => Effect::Stop(r),
            HubMessage::Pairing { open } => Effect::Pairing(open),
            HubMessage::Update(o) => Effect::Update(o),
            HubMessage::UpdateCancel { id } => Effect::UpdateCancel(id),
            HubMessage::FirmwareKey(k) => Effect::FirmwareKey(k),
            #[cfg(feature = "link")]
            HubMessage::Networks(r) => Effect::Networks(r),
            HubMessage::Lifeline(l) => {
                self.end_rows();
                Effect::Lifeline(l)
            }
            HubMessage::Unknown => Effect::None,
            HubMessage::Error {
                code,
                message,
                fatal,
            } => {
                // The message is for people and may carry anything: log only the code and length.
                log::warn!(
                    "hub: error {code} (fatal: {fatal}, {} bytes of message)",
                    message.len()
                );
                if fatal {
                    self.end_rows();
                    Effect::Refused(code)
                } else if code == "update" {
                    Effect::UpdateRefused(message)
                } else {
                    Effect::Error(code)
                }
            }
        }
    }

    /// A short press on the hub's scene (not the middle's double press): true when this device
    /// took it itself, the press then goes nowhere else. Top (left) and bottom (right) step the
    /// page of a focused checklist or the pointer of a grid ([`Hub::step_pointer`]).
    /// At either end the press goes to the hub as before.
    /// Middle opens the pointed item of such a grid, and closes it again ([`Hub::toggle_open`]).
    pub fn press(&mut self, b: Button) -> bool {
        self.cancel_row();
        match b {
            Button::Top => self.step_rows(false) || self.step_pointer(false),
            Button::Bottom => self.step_rows(true) || self.step_pointer(true),
            Button::Middle => self.toggle_open(),
        }
    }

    /// The middle button on a grid shown alone full screen (#222; round 5, G2: "Middle opens the
    /// pointed entity full screen as the ordinary single-agent widget; middle again returns to
    /// the grid"): opens its pointed item, or closes the one open. False when there is no such
    /// grid or it has no pointer (text rows): the press goes to the hub as before.
    pub fn toggle_open(&mut self) -> bool {
        // The shelf brings back instead (`Hub::shelf_choice`, #252).
        if self.alone_full_grid().as_deref() == Some(crate::shelf::SHELF_WIDGET) {
            return false;
        }
        // Open: middle goes back, also between `welcome` and the grid's next `define` (the grid
        // only `stale` then, still drawn with its item open).
        let alone = self.scene.as_ref().and_then(|s| s.alone_full());
        if self
            .opened
            .as_ref()
            .is_some_and(|o| alone == Some(o.grid.as_str()))
        {
            self.close();
            return true;
        }
        let Some(id) = self.alone_full_grid() else {
            return false;
        };
        let answer = self.answer(&id);
        let Some(w) = self.widgets.get(&id) else {
            return false;
        };
        let (Some(item), Some(view)) = (w.pointed().map(|i| i.id.clone()), w.opened()) else {
            return false;
        };
        let before = w.before();
        self.close();
        self.keep(&id, before, answer);
        self.opened = Some(Opened {
            grid: id,
            item,
            view,
        });
        true
    }

    /// The shelf alone full screen (#252): its Entities element's key and its pointed item's id,
    /// for the `choose` that brings that widget back (middle, a tap on the hero or the pointed
    /// icon). None on any other screen.
    pub fn shelf_choice(&self) -> Option<(String, String)> {
        let id = self.alone_full_grid()?;
        if id != crate::shelf::SHELF_WIDGET {
            return None;
        }
        let w = self.widgets.get(&id)?;
        let item = w.pointed()?.id.clone();
        let key = w
            .elements
            .iter()
            .find(|e| matches!(e.kind, crate::widget::Kind::Entities { .. }))?
            .key
            .clone();
        Some((key, item))
    }

    /// Closes the opened item, if any: the grid shows again (the view kept for the morph).
    fn close(&mut self) {
        if let Some(o) = self.opened.take() {
            let answer = self.answer(&o.grid);
            self.keep(&o.grid, o.view, answer);
        }
    }

    /// The grid the scene shows alone full screen with a pointer, and whether one of its items
    /// is open: its roster takes taps (#223, [`crate::touch::rules::Scene::grid`]).
    pub fn pointer_grid(&self) -> Option<(&str, bool)> {
        let id = self.scene.as_ref()?.alone_full()?;
        self.widgets.get(id)?.pointed()?;
        Some((id, self.opened.as_ref().is_some_and(|o| o.grid == id)))
    }

    /// A tap on the roster of the grid alone full screen points at the item at `index` (#223):
    /// the pointer moves as a step does (and morphs the same way). False with an item open, on
    /// any other screen, or when the pointer is there already.
    pub fn point(&mut self, index: usize) -> bool {
        let Some(id) = self.alone_full_grid() else {
            return false;
        };
        if self.opened.is_some() {
            return false;
        }
        let answer = self.answer(&id);
        let Some(w) = self.widgets.get_mut(&id).filter(|w| w.points_to(index)) else {
            return false;
        };
        let before = w.before();
        w.point_to(index);
        self.keep(&id, before, answer);
        true
    }

    /// The id of the grid the scene shows alone full screen.
    fn alone_full_grid(&self) -> Option<String> {
        let id = self.scene.as_ref()?.alone_full()?;
        self.widgets
            .get(id)
            .filter(|w| w.entities().is_some())
            .map(|_| id.to_string())
    }

    /// The view drawn for grid `id` while one of its items is open (what is on screen, for the
    /// morph's "before").
    fn open_view(&self, id: &str) -> Option<Widget> {
        self.opened
            .as_ref()
            .filter(|o| o.grid == id)
            .map(|o| o.view.clone())
    }

    /// Widget `id` changed (a define or a patch; `before`: what the morph needs of the old
    /// version, None when nothing changed). With an item open, the pointer stays on that item
    /// and the view follows it; the item gone, or the grid down to text rows, closes it. What
    /// is kept for the morph is what was on screen: the open view, or the grid.
    fn changed_with_open(
        &mut self,
        id: &str,
        before: Option<Widget>,
        open: Option<Widget>,
        answer: Option<Answer>,
    ) {
        let Some(open) = open else {
            if let Some(b) = before {
                self.keep(id, b, answer);
            }
            return;
        };
        let item = self
            .opened
            .as_ref()
            .map(|o| o.item.clone())
            .unwrap_or_default();
        let view =
            self.widgets.get_mut(id).and_then(
                |w| {
                    if w.point_at(&item) {
                        w.opened()
                    } else {
                        None
                    }
                },
            );
        match (view, self.opened.as_mut()) {
            (Some(v), Some(o)) => {
                if v != open {
                    o.view = v;
                    self.keep(id, open, answer);
                }
            }
            _ => {
                self.opened = None;
                self.keep(id, open, answer);
            }
        }
    }

    /// Left (`forward` false) or right on a grid shown alone full screen: steps its pointer on
    /// this device (#215), the version before kept for the content morph (the bar slides, the
    /// hero changes). False when nothing stepped (no such grid, or at its first or last item, or
    /// text rows): the press goes to the hub as before, which pages to the neighbouring widget.
    /// With an item open, the next or previous item opens in its place (the pointer steps the
    /// same way, #222).
    pub fn step_pointer(&mut self, forward: bool) -> bool {
        let Some(id) = self
            .scene
            .as_ref()
            .and_then(|s| s.alone_full())
            .map(str::to_string)
        else {
            return false;
        };
        let answer = self.answer(&id);
        let open = self.opened.as_mut().filter(|o| o.grid == id);
        let Some(w) = self.widgets.get_mut(&id) else {
            return false;
        };
        let lean = open.is_none().then(|| w.before());
        if !w.step_pointer(forward) {
            return false;
        }
        let before = match (lean, open) {
            (Some(b), _) => b,
            (None, Some(o)) => {
                let (Some(item), Some(view)) = (w.pointed().map(|i| i.id.clone()), w.opened())
                else {
                    return false;
                };
                o.item = item;
                core::mem::replace(&mut o.view, view)
            }
            (None, None) => return false,
        };
        self.keep(&id, before, answer);
        true
    }

    /// Answers widget `id`'s Choice on this device (drawn confirmed at once).
    pub fn answered(&mut self, id: &str, answer: Answer, key: &str) {
        let rev = self.widget(id).map_or(0, |w| w.rev);
        self.answers.insert(
            id.to_string(),
            Answered {
                answer,
                key: key.to_string(),
                rev,
            },
        );
    }

    /// When the picture changes next by itself (a ticking time value on screen), epoch ms: each
    /// pane's widget as laid out at the pane's size (a grid ticks only where it draws a time).
    pub fn next_change(&self, now: Ms) -> Option<Ms> {
        let frame = self.frame.as_ref()?;
        frame
            .panes
            .iter()
            .filter_map(|p| self.drawn(&p.widget)?.next_change_in(now, p.layout_size()))
            .min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tokens::Status;
    use crate::widget::Kind;
    use alloc::format;

    fn grid(n: usize) -> String {
        let items: Vec<String> = (0..n)
            .map(|i| {
                format!(r#"{{"id":"s{i}","name":"s{i}","headline":"On it","status":"working"}}"#)
            })
            .collect();
        format!(
            r#"{{"t":"define","id":"g","rev":1,"status":"working","kind":"agent","elements":[{{"key":"g","type":"Entities","props":{{"items":[{}]}}}}]}}"#,
            items.join(",")
        )
    }

    const TIMER: &str = r#"{"t":"define","id":"t","rev":1,"status":"calm","kind":"timer","elements":[{"key":"v","type":"Value","props":{"text":"3"}}]}"#;

    fn scene(panes: &[(&str, &str)]) -> String {
        let panes: Vec<String> = panes
            .iter()
            .map(|(w, size)| {
                format!(r#"{{"widget":"{w}","size":"{size}","length":119,"surface":"black"}}"#)
            })
            .collect();
        format!(
            r#"{{"t":"scene","scene":{{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{}]}}}}"#,
            panes.join(",")
        )
    }

    fn hub(messages: &[&str]) -> Hub {
        let mut h = Hub::default();
        for m in messages {
            h.apply(HubMessage::parse(m).unwrap());
        }
        let _ = (h.take_kept(), h.take_changed());
        h
    }

    fn pointer(h: &Hub) -> usize {
        h.widget("g").unwrap().entities().unwrap().1
    }

    #[test]
    fn the_live_scene_is_only_one_that_came_since_the_welcome() {
        const WELCOME: &str = r#"{"t":"welcome","v":3,"hub":"0.0.0","now":1}"#;
        let clear = r#"{"t":"scene","scene":{"profile":"square-240","layout":"focus","panes":[{"widget":"t","size":"full","length":240,"surface":"black"}],"clearable":1}}"#;
        let mut h = hub(&[WELCOME, TIMER, clear]);
        assert_eq!(h.live_scene().and_then(|s| s.clearable), Some(1));
        // The link drops: the picture stays, its facts do not count.
        h.reset();
        assert!(h.scene.is_some());
        assert!(h.live_scene().is_none());
        // Welcomed again: still the old connection's scene until a new one comes.
        h.apply(HubMessage::parse(WELCOME).unwrap());
        assert!(h.scene.is_some());
        assert!(h.live_scene().is_none());
        h.apply(HubMessage::parse(clear).unwrap());
        assert!(h.live_scene().is_some());
    }

    /// The firmware's branch: a short press on the hub's scene goes to `Hub::press` first, and
    /// to the hub only when that is false.
    #[test]
    fn left_and_right_step_a_grid_alone_full_screen_and_fall_through_at_its_ends() {
        let mut h = hub(&[&grid(5), &scene(&[("g", "full")])]);
        assert!(!h.press(Button::Top), "left of the first item: to the hub");
        assert!(!h.changed());
        for to in 1..5 {
            assert!(h.press(Button::Bottom), "right steps");
            assert_eq!(pointer(&h), to);
            // The version before is kept for the morph (lean: a grid of five).
            let kept = h.take_kept();
            let (before, _) = &kept["g"];
            assert_eq!(before.entities().unwrap().1, to - 1);
            assert_eq!(h.take_changed(), ["g"]);
        }
        assert!(
            !h.press(Button::Bottom),
            "right of the last item: to the hub"
        );
        assert!(h.press(Button::Top));
        assert_eq!(pointer(&h), 3);
    }

    #[test]
    fn a_tap_points_at_an_item_as_a_step_would_and_only_on_a_grid_alone_full_screen() {
        let mut h = hub(&[&grid(12), &scene(&[("g", "full")])]);
        assert_eq!(h.pointer_grid(), Some(("g", false)));
        assert!(h.point(7));
        assert_eq!(pointer(&h), 7);
        // Kept for the morph, as a step is.
        let kept = h.take_kept();
        assert_eq!(kept["g"].0.entities().unwrap().1, 0);
        assert_eq!(h.take_changed(), ["g"]);
        assert!(!h.point(7), "already there");
        assert!(!h.point(12), "no such item");
        assert!(!h.changed());
        // Open, a tap on the opened item goes back (middle); pointing waits until then.
        assert!(h.press(Button::Middle));
        assert_eq!(h.pointer_grid(), Some(("g", true)));
        assert!(!h.point(2));
        assert!(h.press(Button::Middle));
        assert!(h.point(2));
        // In a stack: no grid for touch.
        h.apply(HubMessage::parse(&scene(&[("g", "half"), ("t", "half")])).unwrap());
        assert_eq!(h.pointer_grid(), None);
        assert!(!h.point(3));
    }

    #[test]
    fn a_grid_in_a_stack_or_of_text_rows_leaves_every_press_to_the_hub() {
        // In a stack the grid is one widget: the presses page as they always did.
        let mut h = hub(&[&grid(5), TIMER, &scene(&[("g", "half"), ("t", "half")])]);
        assert!(!h.press(Button::Bottom) && !h.press(Button::Top));
        assert_eq!(pointer(&h), 0);
        // Full screen with a peek over it: not alone.
        let peek = r#"{"t":"scene","scene":{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{"widget":"g","size":"full","length":240,"surface":"black"}],"peek":{"widget":"t","edge":"bottom","size":"strip","length":58,"surface":"orange"}}}"#;
        let mut h = hub(&[&grid(5), TIMER, peek]);
        assert!(!h.press(Button::Bottom));
        // Three or fewer items are text rows: nothing to point at.
        let mut h = hub(&[&grid(3), &scene(&[("g", "full")])]);
        assert!(!h.press(Button::Bottom));
        // Not a grid at all.
        let mut h = hub(&[TIMER, &scene(&[("t", "full")])]);
        assert!(!h.press(Button::Bottom) && !h.press(Button::Top));
    }

    fn opened(h: &Hub) -> Option<(String, String)> {
        let w = h.drawn("g")?;
        let headline = w.elements.iter().find_map(|e| match &e.kind {
            Kind::Headline { text } => Some(text.at(0)),
            _ => None,
        })?;
        Some((h.opened()?.to_string(), headline))
    }

    fn item(id: &str, status: &str, headline: &str) -> String {
        format!(r#"{{"id":"{id}","name":"{id}","headline":"{headline}","status":"{status}"}}"#)
    }

    fn patch(items: &[String]) -> String {
        format!(
            r#"{{"t":"patch","id":"g","rev":1,"set":{{"g":{{"items":[{}]}}}}}}"#,
            items.join(",")
        )
    }

    #[test]
    fn headlines_update_silently_only_when_no_pane_can_show_them() {
        let compact = scene(&[("g", "quarter"), ("t", "quarter")]).replace("119", "58");
        let text = delta(&[item("s1", "working", "Revised")], &[]);
        let mut h = hub(&[&grid(5), &compact]);
        let frame = h.frame.clone();
        let still = frame.as_ref();
        assert_eq!(
            h.apply_on(HubMessage::parse(&text).unwrap(), still),
            Effect::None
        );
        assert!(h.take_kept().is_empty());
        assert_eq!(pointer(&h), 1);
        assert_eq!(
            h.widget("g").unwrap().pointed().unwrap().headline,
            "Revised"
        );
        let state = delta(&[item("s1", "needs-you", "Choose a name")], &[]);
        assert_eq!(
            h.apply_on(HubMessage::parse(&state).unwrap(), still),
            Effect::Redraw
        );
        assert!(h.changed());

        // A single agent can be drawn as its own widget in a compact pane (#316).
        let mut one = hub(&[&grid(1), &compact]);
        let text_one = delta(&[item("s0", "working", "Revised")], &[]);
        assert_eq!(
            one.apply_on(HubMessage::parse(&text_one).unwrap(), still),
            Effect::Redraw
        );

        // A move may show either end. A new scene in the queue is not yet on screen.
        let mut h = hub(&[&grid(5), &compact]);
        assert_eq!(h.apply(HubMessage::parse(&text).unwrap()), Effect::Redraw);
        let full = scene(&[("g", "full")]).replace("119", "240");
        let mut h = hub(&[&grid(5), &full]);
        let frame = h.frame.clone();
        let still = frame.as_ref();
        assert_eq!(
            h.apply_on(HubMessage::parse(&text).unwrap(), still),
            Effect::Redraw
        );
        h.apply(HubMessage::parse(&compact).unwrap());
        assert_eq!(
            h.apply_on(
                HubMessage::parse(&text.replace("Revised", "More work")).unwrap(),
                still
            ),
            Effect::Redraw
        );
    }

    #[test]
    fn grid_edits_keep_the_roster_and_its_caption() {
        let def = grid(5).replace(r#""items""#, r#""title":"Shelf","roster":true,"items""#);
        let mut h = hub(&[&def, &scene(&[("t", "full")])]);
        let frame = h.frame.clone();
        let text = delta(&[item("s1", "working", "Revised")], &[]);
        assert_eq!(
            h.apply_on(HubMessage::parse(&text).unwrap(), frame.as_ref()),
            Effect::None
        );
        assert!(!h.changed(), "a hidden grid needs no snapshot");
        let w = h.widget("g").unwrap();
        assert!(
            matches!(&w.elements[0].kind,Kind::Entities{title:Some(t),roster:true,..} if t=="Shelf")
        );
        assert_eq!(w.entities().unwrap().0[1].headline, "Revised");
        assert_eq!(pointer(&h), 0);
    }

    fn delta(upsert: &[String], order: &[&str]) -> String {
        let order = if order.is_empty() {
            String::new()
        } else {
            format!(r#","order":{}"#, serde_json::to_string(order).unwrap())
        };
        format!(
            r#"{{"t":"grids","changes":[{{"id":"g","key":"g","rev":1,"upsert":[{}]{order}}}]}}"#,
            upsert.join(",")
        )
    }

    #[test]
    fn grid_props_and_items_change_independently_at_the_right_revision() {
        let compact = scene(&[("g", "quarter"), ("t", "quarter")]).replace("119", "58");
        let mut h = hub(&[&grid(5), &compact]);
        let frame = h.frame.clone();
        let data = |h: &Hub| h.widget("g").unwrap().entities().unwrap().0.as_ptr();
        let first = data(&h);
        let send = |h: &mut Hub, rev: u32, fields: &str, upserts: &[String]| {
            let text =
                delta(upserts, &[]).replace(r#""rev":1"#, &format!(r#""rev":{rev}{fields}"#));
            h.apply_on(HubMessage::parse(&text).unwrap(), frame.as_ref())
        };
        let check = |h: &Hub, rev, expected: Option<&str>, marks: Option<(u16, u16, u16)>| {
            let w = h.widget("g").unwrap();
            assert_eq!(w.rev, rev);
            assert_eq!(data(h), first);
            let Kind::Entities { name, count, .. } = &w.elements[0].kind else {
                panic!()
            };
            assert_eq!(name.as_deref(), expected);
            assert_eq!(count.map(|c| (c.n, c.question, c.check)), marks);
        };
        assert_eq!(
            send(
                &mut h,
                1,
                r#","nextRev":2,"name":"App","count":{"n":9,"check":1}"#,
                &[]
            ),
            Effect::Redraw
        );
        check(&h, 2, Some("App"), Some((9, 0, 1)));
        drop(h.take_kept());
        assert_eq!(
            send(&mut h, 2, "", &[item("s1", "working", "Revised")]),
            Effect::None
        );
        check(&h, 2, Some("App"), Some((9, 0, 1)));
        assert_eq!(
            h.widget("g").unwrap().entities().unwrap().0[1].headline,
            "Revised"
        );
        assert_eq!(
            send(
                &mut h,
                2,
                r#","count":{"n":9,"question":1}"#,
                &[item("s1", "needs-you", "Choose")]
            ),
            Effect::Redraw
        );
        check(&h, 2, Some("App"), Some((9, 1, 0)));
        assert_eq!(send(&mut h, 2, r#","name":"Server""#, &[]), Effect::Redraw);
        check(&h, 2, Some("Server"), Some((9, 1, 0)));
        assert_eq!(send(&mut h, 2, r#","count":{"n":10}"#, &[]), Effect::Redraw);
        check(&h, 2, Some("Server"), Some((10, 0, 0)));
        assert_eq!(
            send(&mut h, 2, r#","nextRev":3,"name":null,"count":null"#, &[]),
            Effect::Redraw
        );
        assert_eq!(send(&mut h, 2, r#","name":"Stale""#, &[]), Effect::None);
        check(&h, 3, None, None);
    }

    #[test]
    fn an_unreadable_item_causes_only_one_resync_per_boot() {
        use crate::protocol::{Hello, HubIntro};
        let intro =
            HubIntro::parse(br#"{"t":"hub","v":3,"hubId":"test","name":"Hub","gridPatches":true}"#)
                .unwrap();
        let hello =
            |h: &Hub| Hello::for_link("device", "test", Some(&intro), h.grid_patches()).to_json();
        let a = item("a", "working", "A");
        let b = item("b", "paused", "B"); // A future status this reader skips.
        let c = item("c", "working", "C");
        let edit = delta(core::slice::from_ref(&c), &["c", "a", "b"]);
        let full = patch(&[c, a.clone(), b.clone()]);
        let initial = define(&[a, b], 1);
        let mut h = Hub::default();
        let mut resyncs = 0;
        for connection in 0..5 {
            h.reset();
            let offered = hello(&h).contains("gridPatches");
            assert_eq!(offered, connection == 0);
            h.apply(HubMessage::parse(r#"{"t":"welcome","v":3,"hub":"test","now":0}"#).unwrap());
            h.apply(HubMessage::parse(&initial).unwrap());
            assert_eq!(h.widget("g").unwrap().entities().unwrap().0.len(), 1);
            let change = if offered { &edit } else { &full };
            if h.apply(HubMessage::parse(change).unwrap()) == Effect::Resync {
                resyncs += 1;
                continue;
            }
            let (items, _) = h.widget("g").unwrap().entities().unwrap();
            assert_eq!(
                items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
                ["c", "a"]
            );
            // Stray frames after opt-out cannot drop this link.
            assert_eq!(h.apply(HubMessage::parse(&edit).unwrap()), Effect::None);
            assert_eq!(h.apply(HubMessage::InvalidGrids), Effect::None);
        }
        assert_eq!(resyncs, 1);
        assert!(hello(&Hub::default()).contains("gridPatches"));
    }

    #[test]
    fn grid_edits_match_whole_arrays_and_keep_unmodified_text() {
        for roster in [false, true] {
            let define = grid(5).replace(r#""items""#, &format!(r#""roster":{roster},"items""#));
            let start = [&*define, &scene(&[("g", "full")])];
            let mut full = hub(&start);
            let mut edits = hub(&start);
            assert!(full.point(2) && edits.point(2));
            let addr = |h: &Hub| {
                h.widget("g")
                    .unwrap()
                    .entities()
                    .unwrap()
                    .0
                    .iter()
                    .find(|i| i.id == "s0")
                    .unwrap()
                    .name
                    .as_ptr()
            };
            let original = addr(&edits);
            let rows = |ids: &[&str]| {
                ids.iter()
                    .map(|id| {
                        item(
                            id,
                            "working",
                            match *id {
                                "s4" => "New headline",
                                "s1" => "Build",
                                "s5" => "Test",
                                _ => "On it",
                            },
                        )
                    })
                    .collect::<Vec<_>>()
            };
            for (changed, order, expected) in [
                (
                    rows(&["s4", "s1"]),
                    &[][..],
                    rows(&["s0", "s1", "s2", "s3", "s4"]),
                ),
                (
                    rows(&["s5"]),
                    &["s5", "s0", "s1", "s4", "s2"],
                    rows(&["s5", "s0", "s1", "s4", "s2"]),
                ),
                (
                    Vec::new(),
                    &["s0", "s2", "s5", "s4", "s1"],
                    rows(&["s0", "s2", "s5", "s4", "s1"]),
                ),
                (
                    Vec::new(),
                    &["s1", "s5", "s4", "s0"],
                    rows(&["s1", "s5", "s4", "s0"]),
                ),
            ] {
                full.apply(HubMessage::parse(&patch(&expected)).unwrap());
                let text = delta(&changed, order);
                assert_eq!(
                    edits.apply(HubMessage::parse(&text).unwrap()),
                    Effect::Redraw
                );
                assert_eq!(edits.widget("g"), full.widget("g"));
                assert_eq!(addr(&edits), original);
                assert_eq!(edits.apply(HubMessage::parse(&text).unwrap()), Effect::None);
                assert_eq!(edits.widget("g"), full.widget("g"));
            }
        }
    }

    #[test]
    fn a_bad_change_never_applies_half_a_grid() {
        let change = item("s1", "calm", "Updated");
        for text in [
            delta(&[change.clone(), "{}".into()], &[]),
            delta(&[change.clone(), change.clone()], &[]),
            delta(&[item("new", "calm", "Added")], &[]),
            delta(core::slice::from_ref(&change), &["s1", "s1"]),
            delta(core::slice::from_ref(&change), &["s2"]),
            delta(core::slice::from_ref(&change), &["s1", "new"]),
            delta(&[], &["s1"]).replace(r#"["s1"]"#, "[]"),
        ] {
            let mut h = hub(&[&grid(5), &scene(&[("g", "full")])]);
            let before = h.widget("g").unwrap().clone();
            assert_eq!(h.apply(HubMessage::parse(&text).unwrap()), Effect::Resync);
            assert_eq!(h.widget("g"), Some(&before));
            assert!(!h.changed());
        }
    }

    #[test]
    fn a_batch_skips_stale_targets_and_follows_the_open_item() {
        let mut h = hub(&[&grid(5), &scene(&[("g", "full")])]);
        assert!(h.press(Button::Middle));
        let _ = h.take_kept();
        let text=delta(&[item("s0","working","Revised")], &["s2","s1","s0","s3","s4"])
            .replace(r#""changes":["#,r#""changes":[{"id":"gone","key":"g","rev":1,"upsert":[]},{"id":"g","key":"g","rev":0,"upsert":[],"order":["s1"]},"#);
        assert_eq!(h.apply(HubMessage::parse(&text).unwrap()), Effect::Redraw);
        assert_eq!(opened(&h), Some(("g".into(), "Revised".into())));
        assert_eq!(pointer(&h), 2);
        h.apply(HubMessage::parse(&delta(&[], &["s2", "s1", "s3", "s4"])).unwrap());
        assert_eq!(h.opened(), None);
        assert_eq!(pointer(&h), 0);
    }

    /// #222: middle opens the pointed item as an ordinary widget, middle again goes back; the
    /// grid as sent stays what everything but the drawing sees.
    #[test]
    fn middle_opens_the_pointed_item_and_middle_again_goes_back() {
        let mut h = hub(&[&grid(5), &scene(&[("g", "full")])]);
        assert!(h.press(Button::Bottom) && h.press(Button::Bottom));
        let _ = h.take_kept();
        assert!(h.press(Button::Middle), "the device takes the press");
        assert_eq!(opened(&h), Some(("g".into(), "On it".into())));
        let view = h.drawn("g").unwrap();
        assert_eq!(
            view.elements[0].key, "g",
            "the headline keyed as the grid's element"
        );
        assert!(matches!(&view.elements[1].kind, Kind::Label { text } if text == "s2"));
        assert_eq!(view.status, Status::Working);
        assert!(
            h.widget("g").unwrap().entities().is_some(),
            "the grid as sent"
        );
        // The grid was on screen: the morph starts from it.
        let kept = h.take_kept();
        assert!(kept["g"].0.entities().is_some());
        // Middle again: back to the grid, from the opened view.
        assert!(h.press(Button::Middle));
        assert_eq!(h.opened(), None);
        assert!(h.drawn("g").unwrap().entities().is_some());
        assert!(h.take_kept()["g"].0.entities().is_none());
        assert_eq!(pointer(&h), 2, "the pointer where it was");
    }

    #[test]
    fn left_and_right_open_the_neighbouring_item_and_fall_through_at_the_ends() {
        let mut h = hub(&[&grid(5), &scene(&[("g", "full")])]);
        assert!(h.press(Button::Middle));
        let name = |h: &Hub| match &h.drawn("g").unwrap().elements[1].kind {
            Kind::Label { text } => text.clone(),
            _ => String::new(),
        };
        assert_eq!(name(&h), "s0");
        assert!(!h.press(Button::Top), "left of the first: to the hub");
        let _ = h.take_kept();
        assert!(h.press(Button::Bottom));
        assert_eq!(name(&h), "s1");
        let kept = h.take_kept();
        assert!(
            matches!(&kept["g"].0.elements[1].kind, Kind::Label { text } if text == "s0"),
            "the item before is kept for the morph"
        );
        for _ in 2..5 {
            assert!(h.press(Button::Bottom));
        }
        assert_eq!(name(&h), "s4");
        assert!(!h.press(Button::Bottom), "right of the last: to the hub");
        assert_eq!(h.opened(), Some("g"), "still open until the scene changes");
    }

    #[test]
    fn an_opened_item_needs_a_pointer_and_the_grid_alone_full_screen() {
        // Text rows: every name is on screen; middle goes to the hub.
        let mut h = hub(&[&grid(3), &scene(&[("g", "full")])]);
        assert!(!h.press(Button::Middle));
        // In a stack: the middle focuses as before.
        let mut h = hub(&[&grid(5), TIMER, &scene(&[("g", "half"), ("t", "half")])]);
        assert!(!h.press(Button::Middle));
        // Not a grid.
        let mut h = hub(&[TIMER, &scene(&[("t", "full")])]);
        assert!(!h.press(Button::Middle));
        assert_eq!(h.opened(), None);
    }

    #[test]
    fn a_scene_that_does_not_show_the_grid_alone_closes_it() {
        let mut h = hub(&[&grid(5), TIMER, &scene(&[("g", "full")])]);
        assert!(h.press(Button::Middle));
        let _ = h.take_kept();
        // The same scene again: it stays.
        h.apply(HubMessage::parse(&scene(&[("g", "full")])).unwrap());
        assert_eq!(h.opened(), Some("g"));
        // An ask peeks over it: closed, the move starts from the view.
        let peek = r#"{"t":"scene","scene":{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{"widget":"g","size":"full","length":240,"surface":"black"}],"peek":{"widget":"t","edge":"bottom","size":"strip","length":58,"surface":"orange"}}}"#;
        h.apply(HubMessage::parse(peek).unwrap());
        assert_eq!(h.opened(), None);
        assert!(h.take_kept()["g"].0.entities().is_none());
    }

    #[test]
    fn an_open_item_holds_the_pointer_and_closes_when_it_leaves() {
        let five: Vec<String> = (0..5)
            .map(|i| item(&format!("s{i}"), "working", "On it"))
            .collect();
        let mut h = hub(&[&grid(5), &scene(&[("g", "full")])]);
        assert!(h.press(Button::Bottom) && h.press(Button::Middle));
        let _ = h.take_kept();
        // s3 finishes and moves to the front: the pointer would go to it; the open s1 holds it.
        let mut next = five.clone();
        next[3] = item("s3", "notice", "Done");
        next.swap(0, 3);
        h.apply(HubMessage::parse(&patch(&next)).unwrap());
        assert_eq!(opened(&h).unwrap().1, "On it");
        assert_eq!(pointer(&h), 1, "s1 is still at 1");
        assert!(
            !h.changed(),
            "the open view did not change: nothing to morph"
        );
        // s1's headline changes: the view follows, the old view kept.
        next[1] = item("s1", "working", "Tests");
        h.apply(HubMessage::parse(&patch(&next)).unwrap());
        assert_eq!(opened(&h).unwrap().1, "Tests");
        assert_eq!(h.take_kept()["g"].0.elements.len(), 2);
        // s1 leaves: closed, back to the grid.
        next.remove(1);
        h.apply(HubMessage::parse(&patch(&next)).unwrap());
        assert_eq!(h.opened(), None);
        assert!(h.drawn("g").unwrap().entities().is_some());
        // Open again, then the grid falls to text rows: closed.
        assert!(h.press(Button::Middle));
        h.apply(HubMessage::parse(&patch(&next[..3])).unwrap());
        assert_eq!(h.opened(), None);
    }

    /// A whole new version of the grid (a `define`, as the hub sends it after a re-sort).
    fn define(items: &[String], rev: u32) -> String {
        format!(
            r#"{{"t":"define","id":"g","rev":{rev},"status":"working","kind":"agent","elements":[{{"key":"g","type":"Entities","props":{{"items":[{}]}}}}]}}"#,
            items.join(",")
        )
    }

    fn named(n: usize) -> Vec<String> {
        (0..n)
            .map(|i| item(&format!("s{i}"), "working", &format!("H{i}")))
            .collect()
    }

    #[test]
    fn a_define_while_open_keeps_the_same_item_open_or_closes_when_it_left() {
        let items = named(5);
        let mut h = hub(&[&define(&items, 1), &scene(&[("g", "full")])]);
        assert!(h.press(Button::Bottom) && h.press(Button::Bottom) && h.press(Button::Middle));
        assert_eq!(opened(&h).unwrap().1, "H2");
        let _ = h.take_kept();
        // A new rev, re-sorted: s4 to the front. The open item stays s2, now at 3.
        let mut next = items.clone();
        next.rotate_right(1);
        h.apply(HubMessage::parse(&define(&next, 2)).unwrap());
        assert_eq!(opened(&h).unwrap().1, "H2");
        assert_eq!(pointer(&h), 3);
        // A define without s2: closed, the grid drawn again (and kept for the morph: the view).
        next.retain(|i| !i.contains("\"s2\""));
        h.apply(HubMessage::parse(&define(&next, 3)).unwrap());
        assert_eq!(h.opened(), None);
        assert!(h.drawn("g").unwrap().entities().is_some());
        assert!(h.take_kept()["g"].0.entities().is_none());
    }

    #[test]
    fn a_reconnect_while_open_keeps_it_drawn_and_middle_still_goes_back() {
        const WELCOME: &str = r#"{"t":"welcome","v":1,"hub":"0.1","now":5}"#;
        let items = named(5);
        let mut h = hub(&[&define(&items, 1), &scene(&[("g", "full")])]);
        assert!(h.press(Button::Bottom) && h.press(Button::Middle));
        // The link drops and comes back: the grid is stale until its define; the item stays
        // drawn open, and middle (on the device) closes it instead of going to the hub.
        h.apply(HubMessage::parse(WELCOME).unwrap());
        assert_eq!(opened(&h).unwrap().1, "H1");
        assert!(
            h.press(Button::Middle),
            "middle closes the stale grid's item"
        );
        assert_eq!(h.opened(), None);
        assert!(h.drawn("g").unwrap().entities().is_some());
        // Steps wait for the define (a stale grid is not this connection's): to the hub.
        assert!(!h.press(Button::Bottom));
        // Opened again across a whole reconnect (the resent define and scene): it stays open.
        h.apply(HubMessage::parse(&define(&items, 1)).unwrap());
        h.apply(HubMessage::parse(&scene(&[("g", "full")])).unwrap());
        assert!(h.press(Button::Middle));
        h.apply(HubMessage::parse(WELCOME).unwrap());
        h.apply(HubMessage::parse(&define(&items, 1)).unwrap());
        h.apply(HubMessage::parse(&scene(&[("g", "full")])).unwrap());
        assert_eq!(opened(&h).unwrap().1, "H1");
    }

    #[test]
    fn a_split_or_a_page_away_while_open_closes_it() {
        let items = named(5);
        // The scene splits (another widget arrives): closed, the move starts from the view.
        let mut h = hub(&[&define(&items, 1), TIMER, &scene(&[("g", "full")])]);
        assert!(h.press(Button::Middle));
        let _ = h.take_kept();
        h.apply(HubMessage::parse(&scene(&[("g", "half"), ("t", "half")])).unwrap());
        assert_eq!(h.opened(), None);
        assert!(h.take_kept()["g"].0.entities().is_none());
        // Back alone, opened, then a press past the end pages away to the timer: closed.
        h.apply(HubMessage::parse(&scene(&[("g", "full")])).unwrap());
        assert!(h.press(Button::Middle));
        assert!(!h.press(Button::Top), "past the first item: to the hub");
        h.apply(HubMessage::parse(&scene(&[("t", "full")])).unwrap());
        assert_eq!(h.opened(), None);
        assert!(!h.press(Button::Middle), "on the timer middle is the hub's");
    }

    #[test]
    fn an_item_that_asks_opens_with_the_question_badge() {
        let mut items: Vec<String> = (0..4)
            .map(|i| item(&format!("s{i}"), "working", "On it"))
            .collect();
        items[0] = item("s0", "needs-you", "Delete the dist folder?");
        let mut h = hub(&[&grid(4), &scene(&[("g", "full")])]);
        h.apply(HubMessage::parse(&patch(&items)).unwrap());
        assert_eq!(pointer(&h), 0);
        assert!(h.press(Button::Middle));
        let v = h.drawn("g").unwrap();
        assert_eq!(v.status, Status::NeedsYou);
        assert_eq!(v.badge(), Some(crate::widget::Badge::Question));
    }

    #[test]
    fn a_forgotten_grid_leaves_as_drawn() {
        let mut h = hub(&[&grid(5), &scene(&[("g", "full")])]);
        assert!(h.press(Button::Middle));
        h.apply(HubMessage::parse(r#"{"t":"forget","id":"g"}"#).unwrap());
        assert_eq!(h.opened(), None);
        assert!(
            h.widget("g").unwrap().entities().is_none(),
            "the view leaves"
        );
    }

    /// A patch and a define keep what the morph needs of the version on screen, once.
    #[test]
    fn a_change_keeps_the_version_on_screen_for_the_morph() {
        let mut h = hub(&[&grid(5), &scene(&[("g", "full")])]);
        let patch = r#"{"t":"patch","id":"g","rev":1,"set":{"g":{"items":[{"id":"s0","name":"s0","headline":"On it","status":"working"},{"id":"s1","name":"s1","headline":"Done","status":"notice","mark":"check"}]}}}"#;
        assert_eq!(h.apply(HubMessage::parse(patch).unwrap()), Effect::Redraw);
        assert_eq!(pointer(&h), 1, "s1 changed");
        let kept = h.take_kept();
        assert_eq!(kept["g"].0.entities().unwrap().0.len(), 5);
        // The same patch again: no change, nothing kept.
        h.apply(HubMessage::parse(patch).unwrap());
        assert!(!h.changed());
        // A define of a new rev replaces it and keeps the old one.
        let define = grid(6).replace(r#""rev":1"#, r#""rev":2"#);
        h.apply(HubMessage::parse(&define).unwrap());
        let kept = h.take_kept();
        assert_eq!(kept["g"].0.entities().unwrap().0.len(), 2);
        assert_eq!(
            pointer(&h),
            1,
            "s1 changed back to work: the first change in the order"
        );
    }
}
