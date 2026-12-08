//! What the hub told us: the widgets it defined, the scene, and its clock. Plain state, no I/O:
//! the main loop feeds it parsed messages and draws what it holds.

use std::collections::BTreeMap;

use shrimp_core::frame::{frame_of, Frame};
use shrimp_core::protocol::{HubMessage, Scene};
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
    /// The hub refused us and closes the link (`error` with `fatal`): show the code.
    Refused(String),
}

#[derive(Default)]
pub struct Hub {
    pub widgets: BTreeMap<String, Widget>,
    pub scene: Option<Scene>,
    /// The scene as pane rectangles (at rest), kept with the scene.
    pub frame: Option<Frame>,
    /// The hub's clock minus ours, ms (set by `welcome`).
    offset: Option<Ms>,
    /// `welcome` arrived on this connection.
    pub welcomed: bool,
}

impl Hub {
    /// A new connection: nothing from the old one counts until the next `welcome`.
    pub fn reset(&mut self) {
        self.welcomed = false;
    }

    /// The hub's time (epoch ms) at our monotonic `local_ms`, once a `welcome` set the clock.
    pub fn now(&self, local_ms: Ms) -> Option<Ms> {
        self.offset.map(|o| local_ms + o)
    }

    /// Our monotonic ms at the hub's time `at`.
    pub fn local(&self, at: Ms) -> Option<Ms> {
        self.offset.map(|o| at - o)
    }

    /// Whether widget `id` is on screen.
    fn visible(&self, id: &str) -> bool {
        self.scene.as_ref().is_some_and(|s| {
            s.panes.iter().any(|p| p.widget == id)
                || s.peek.as_ref().is_some_and(|p| p.widget == id)
        })
    }

    pub fn apply(&mut self, msg: HubMessage, local_ms: Ms) -> Effect {
        match msg {
            HubMessage::Challenge { v, hub_id, nonce } => Effect::Challenge { v, hub_id, nonce },
            HubMessage::Welcome { v, hub, now } => {
                log::info!("hub: welcome (protocol {v}, hub {hub})");
                // The hub resends every widget and the scene after `welcome`: start clean.
                self.widgets.clear();
                self.scene = None;
                self.frame = None;
                self.offset = Some(now - local_ms);
                self.welcomed = true;
                Effect::Redraw
            }
            HubMessage::Define(w) => {
                if self.widgets.get(&w.id).is_some_and(|old| old.rev == w.rev) {
                    return Effect::None; // the same define twice is a no-op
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
                let Some(w) = self.widgets.get_mut(&id) else {
                    return Effect::None;
                };
                if let Err(e) = w.patch(rev, &set) {
                    log::warn!("hub: patch for {id} ignored: {e}");
                    return Effect::None;
                }
                if self.visible(&id) {
                    Effect::Redraw
                } else {
                    Effect::None
                }
            }
            HubMessage::Scene(s) => {
                self.frame = Some(frame_of(&s));
                self.scene = Some(s);
                Effect::Redraw
            }
            HubMessage::Forget { id } => {
                let shown = self.visible(&id);
                self.widgets.remove(&id);
                if shown {
                    Effect::Redraw
                } else {
                    Effect::None
                }
            }
            HubMessage::Ack { .. } | HubMessage::Unknown => Effect::None,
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
                } else {
                    Effect::None
                }
            }
        }
    }

    /// When the picture changes next by itself (a ticking time value on screen), hub time.
    pub fn next_change(&self, now: Ms) -> Option<Ms> {
        let scene = self.scene.as_ref()?;
        scene
            .panes
            .iter()
            .map(|p| p.widget.as_str())
            .chain(scene.peek.as_ref().map(|p| p.widget.as_str()))
            .filter_map(|id| self.widgets.get(id)?.next_change(now))
            .min()
    }
}
