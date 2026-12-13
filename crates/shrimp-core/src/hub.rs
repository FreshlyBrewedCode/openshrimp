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

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use crate::buttons::Button;
use crate::frame::{frame_of, Frame};
use crate::layout::Answer;
use crate::protocol::{HubMessage, Scene, StopReason, Talk};
use crate::time::Ms;
use crate::widget::Widget;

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
    Update(crate::update::Offer),
    /// The hub withdrew update `id`.
    UpdateCancel(u32),
    /// The hub offers its firmware key (ADR 0015): the main loop hands it to the trust question
    /// (`crate::update::trust`), from the pinned hub's encrypted link only.
    FirmwareKey([u8; 32]),
    /// The hub keeps this shrimp on the lifeline (ADR 0015, section 5): updates only, and the
    /// firmware it can offer. The main loop shows "Your hub is older …".
    Lifeline(crate::update::lifeline::Lifeline),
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
                self.stale = core::mem::take(&mut self.widgets);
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
                let answer = self.answer(&w.id);
                // The old version leaves the map: no third copy of a large grid while the new
                // one is in hand (#215). Kept for the morph as what it needs of it.
                let before = match self.widgets.remove(&w.id) {
                    Some(old) => (old != w).then(|| old.before()),
                    None => self
                        .widget(&w.id)
                        .filter(|old| **old != w)
                        .map(Widget::before),
                };
                if let Some(before) = before {
                    self.keep(&w.id, before, answer);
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
                // What the morph needs of the version on screen (a grid's: lean), then the
                // patch in place (a grid's pointer carried inside, #215).
                let before = w.before();
                match w.patch(rev, &set) {
                    Err(e) => {
                        // The error names a category and a place, never the hub's content
                        // (`widget::json_error`), as the `error` branch below logs no message.
                        log::warn!("hub: patch for {id} ignored: {e}");
                        return Effect::None;
                    }
                    Ok(true) => self.keep(&id, before, answer),
                    Ok(false) => {}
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

    /// A short press on the hub's scene (not the middle's double press): true when this device
    /// took it itself, the press then goes nowhere else. Top (left) and bottom (right) step the
    /// pointer of a grid shown alone full screen ([`Hub::step_pointer`]); every other press, and
    /// these at the grid's ends, goes to the hub as before.
    pub fn press(&mut self, b: Button) -> bool {
        match b {
            Button::Top => self.step_pointer(false),
            Button::Bottom => self.step_pointer(true),
            Button::Middle => false,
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
        let before = w.before();
        if !w.step_pointer(forward) {
            return false;
        }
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
            .filter_map(|p| self.widget(&p.widget)?.next_change_in(now, p.layout_size()))
            .min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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

    /// The firmware's branch: a short press on the hub's scene goes to `Hub::press` first, and
    /// to the hub only when that is false.
    #[test]
    fn left_and_right_step_a_grid_alone_full_screen_and_fall_through_at_its_ends() {
        let mut h = hub(&[&grid(5), &scene(&[("g", "full")])]);
        assert!(!h.press(Button::Top), "left of the first item: to the hub");
        assert!(
            !h.press(Button::Middle),
            "the middle always goes to the hub"
        );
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
