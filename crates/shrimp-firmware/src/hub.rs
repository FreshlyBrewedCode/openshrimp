//! What the hub told us: the widgets it defined, the scene, and the answers given on this
//! device. Plain state, no I/O: the main loop feeds it parsed messages and draws what it holds.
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

use std::collections::BTreeMap;

use shrimp_core::frame::{frame_of, Frame};
use shrimp_core::layout::Answer;
use shrimp_core::protocol::{HubMessage, Scene, StopReason, Talk};
use shrimp_core::time::Ms;
use shrimp_core::widget::Widget;

/// What a message asks of the main loop.
#[derive(Debug, PartialEq)]
pub enum Effect {
    /// Nothing visible changed.
    None,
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
    Update(shrimp_core::update::Offer),
    /// The hub withdrew update `id`.
    UpdateCancel(u32),
    /// The hub offers its firmware key (ADR 0015): the main loop hands it to the trust question
    /// (`shrimp_core::update::trust`), from the pinned hub's encrypted link only.
    FirmwareKey([u8; 32]),
    /// The hub keeps this shrimp on the lifeline (ADR 0015, section 5): updates only, and the
    /// firmware it can offer. The main loop shows "Your hub is older …".
    Lifeline(shrimp_core::update::lifeline::Lifeline),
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
}

impl Hub {
    /// The connection closed: nothing from it counts until the next `welcome`; the last picture
    /// stays (the screen says the hub is away).
    pub fn reset(&mut self) {
        self.welcomed = false;
    }

    /// A widget to draw: this connection's, else the last connection's until its scene goes.
    pub fn widget(&self, id: &str) -> Option<&Widget> {
        self.widgets
            .get(id)
            .or_else(|| self.stale.get(id))
            .or_else(|| self.gone.get(id).map(|g| &g.0))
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
        self.gone
            .retain(|id, _| frame.panes.iter().any(|p| p.widget == *id));
    }

    /// The widgets that changed since the last call, as they were before (with their answers).
    pub fn take_kept(&mut self) -> BTreeMap<String, (Widget, Option<Answer>)> {
        std::mem::take(&mut self.kept)
    }

    /// The widgets changed since the last call (see `changed`).
    pub fn take_changed(&mut self) -> Vec<String> {
        std::mem::take(&mut self.changed)
    }

    /// Whether a widget changed since the last [`Hub::take_kept`].
    pub fn changed(&self) -> bool {
        !self.kept.is_empty()
    }

    /// Keeps `old` as widget `id`'s version before the change (the first one since the last
    /// take: that is the one on screen).
    fn keep(&mut self, id: &str, old: Widget, answer: Option<Answer>) {
        if !self.changed.iter().any(|c| c == id) {
            self.changed.push(id.to_string());
        }
        self.kept.entry(id.to_string()).or_insert((old, answer));
    }

    /// Whether widget `id` is on screen.
    fn visible(&self, id: &str) -> bool {
        self.scene.as_ref().is_some_and(|s| {
            s.panes.iter().any(|p| p.widget == id)
                || s.peek.as_ref().is_some_and(|p| p.widget == id)
        })
    }

    pub fn apply(&mut self, msg: HubMessage) -> Effect {
        match msg {
            HubMessage::Challenge { v, hub_id, nonce } => Effect::Challenge { v, hub_id, nonce },
            HubMessage::Welcome {
                v,
                hub,
                now,
                utc_offset,
                name,
                talk,
            } => {
                log::info!(
                    "hub: welcome (protocol {v}, hub {hub}, utc offset {utc_offset:?} min, name {name:?}, talk {:?})",
                    talk.as_ref().map(|t| t.state.name())
                );
                self.stale = std::mem::take(&mut self.widgets);
                self.welcomed = true;
                self.fresh_scene = false;
                Effect::Welcome(now, utc_offset, name, talk)
            }
            HubMessage::Define(mut w) => {
                if self.widgets.get(&w.id).is_some_and(|old| old.rev == w.rev) {
                    return Effect::None; // the same define twice is a no-op
                }
                // A grid's pointer goes to the item that changed last (#215).
                if let Some(old) = self.widget(&w.id) {
                    w.carry_pointer(old);
                }
                if let Some(old) = self.widget(&w.id).filter(|old| **old != w).cloned() {
                    let answer = self.answer(&w.id);
                    self.keep(&w.id, old, answer);
                }
                if self.answers.get(&w.id).is_some_and(|a| a.rev != w.rev) {
                    self.answers.remove(&w.id);
                }
                let shown = self.visible(&w.id);
                self.widgets.insert(w.id.clone(), w);
                if shown {
                    Effect::Redraw
                } else {
                    Effect::None
                }
            }
            HubMessage::Patch { id, rev, set } => {
                let answer = self.answer(&id);
                let Some(w) = self.widgets.get_mut(&id) else {
                    return Effect::None;
                };
                let old = w.clone();
                if let Err(e) = w.patch(rev, &set) {
                    log::warn!("hub: patch for {id} ignored: {e}");
                    return Effect::None;
                }
                w.carry_pointer(&old);
                if *w != old {
                    self.keep(&id, old, answer);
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
                if !self.fresh_scene {
                    // The first scene since `welcome`: the old connection's widgets are gone.
                    self.fresh_scene = true;
                    self.stale.clear();
                    let widgets = &self.widgets;
                    self.answers.retain(|id, _| widgets.contains_key(id));
                }
                self.frame = Some(frame_of(&s));
                self.scene = Some(s);
                Effect::Redraw
            }
            HubMessage::Forget { id } => {
                let shown = self.visible(&id);
                if let Some(w) = self.widgets.remove(&id) {
                    let a = self.answers.remove(&id);
                    self.gone.insert(id, (w, a));
                }
                if shown {
                    Effect::Redraw
                } else {
                    Effect::None
                }
            }
            HubMessage::Ack { n } => Effect::Ack(n),
            HubMessage::Talk(t) => Effect::Talk(t),
            HubMessage::Stop(r) => Effect::Stop(r),
            HubMessage::Pairing { open } => Effect::Pairing(open),
            HubMessage::Update(o) => Effect::Update(o),
            HubMessage::UpdateCancel { id } => Effect::UpdateCancel(id),
            HubMessage::FirmwareKey(k) => Effect::FirmwareKey(k),
            HubMessage::Lifeline(l) => Effect::Lifeline(l),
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
                    Effect::Refused(code)
                } else if code == "update" {
                    Effect::UpdateRefused(message)
                } else {
                    Effect::Error(code)
                }
            }
        }
    }

    /// Left (`forward` false) or right on a grid shown alone full screen: steps its pointer on
    /// this device (#215), the version before kept for the content morph (the bar slides, the
    /// hero changes). False when nothing stepped (no such grid, or at its first or last item, or
    /// text rows): the press goes to the hub as before, which pages to the neighbouring widget.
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
        let Some(w) = self.widgets.get_mut(&id) else {
            return false;
        };
        let old = w.clone();
        if !w.step_pointer(forward) {
            return false;
        }
        self.keep(&id, old, answer);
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

    /// When the picture changes next by itself (a ticking time value on screen), epoch ms.
    pub fn next_change(&self, now: Ms) -> Option<Ms> {
        let scene = self.scene.as_ref()?;
        scene
            .panes
            .iter()
            .map(|p| p.widget.as_str())
            .chain(scene.peek.as_ref().map(|p| p.widget.as_str()))
            .filter_map(|id| self.widget(id)?.next_change(now))
            .min()
    }
}
