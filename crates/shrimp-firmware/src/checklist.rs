//! Board glue for the core receiver. Also compiled by the host trace tests.
//! Times are monotonic milliseconds except for the interrupt timestamp.
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::Frame;
use shrimp_core::hub::{Hub, RowFrame, RowResult};
use shrimp_core::input::Outbox;
use shrimp_core::protocol::{Hello, RowLink};
use shrimp_core::screen::{cover, Panel};
use shrimp_core::touch::rows::{RowAction, RowTouch};
use shrimp_core::touch::{Sample, Touch};

pub const STALE_MS: i64 = 80;
const CONFIRM_MS: i64 = 10_000;
const FEEDBACK_MS: i64 = 3_000;

pub fn hello(mut h: Hello<'_>, ready: bool) -> (String, Option<RowLink>) {
    h.touch = ready;
    h.to_json_with_rows()
}

#[derive(Clone, Copy)]
pub struct Input {
    pub sample: Sample,
    pub touch: Option<Touch>,
    pub at: i64,
    pub sequence: u32,
    pub reliable: bool,
}

impl Input {
    // Console gestures exercise navigation only, never remote writes.
    pub fn simulated(touch: Touch, at: i64) -> Self {
        Self {
            sample: Sample::up(),
            touch: Some(touch),
            at,
            sequence: 0,
            reliable: false,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Action {
    Pass,
    Consumed,
    Sent,
    Resync,
}

struct Pending {
    widget: String,
    n: u32,
    until: i64,
}

#[derive(Default)]
pub struct Checklist {
    generation: Option<u32>,
    touch: RowTouch,
    next_sample: Option<u32>,
    covered: bool,
    local: bool,
    scene_contact: bool,
    pending: Option<Pending>,
    feedback: Option<(String, RowResult, i64)>,
}

impl Checklist {
    pub fn begin(&mut self, hub: &mut Hub, generation: u32, receipt: RowLink) {
        hub.begin_rows(receipt);
        self.generation = Some(generation);
        hub.cover_rows(self.covered);
    }

    pub fn disconnect(&mut self, hub: &mut Hub, now: i64) {
        self.generation = None;
        hub.reset();
        self.drain(hub, now);
    }

    /// The caller combines all owners each time. Removing just one of two
    /// covers must never restore a hit map. Request new pixels on uncover.
    pub fn cover(
        &mut self,
        hub: &mut Hub,
        panel: &Panel<'_>,
        overlay: bool,
        transition: bool,
    ) -> bool {
        self.local = cover(panel).covered() || overlay;
        let covered = self.local || transition;
        let uncover = self.covered && !covered;
        self.covered = covered;
        hub.cover_rows(covered);
        uncover && hub.focused_rows()
    }

    /// A button or another navigation input takes over, even if its down
    /// and up were batched together and nothing on the panel moved.
    pub fn interrupt(&self, hub: &mut Hub) -> bool {
        hub.cover_rows(true);
        hub.cover_rows(self.covered);
        hub.focused_rows()
    }

    pub fn next_at(&self) -> Option<i64> {
        self.pending
            .as_ref()
            .map(|p| p.until)
            .or_else(|| self.feedback.as_ref().map(|f| f.2))
    }

    /// Called after every message and reset. The result belongs only to
    /// the list that sent the press. The new marks always come from a patch.
    pub fn drain(&mut self, hub: &mut Hub, now: i64) -> bool {
        if let Some(result) = hub.take_row_result() {
            if let Some(p) = self.pending.take() {
                self.feedback = result
                    .feedback()
                    .map(|_| (p.widget, result, now + FEEDBACK_MS));
                return true;
            }
        }
        false
    }

    pub fn timeout(&mut self, hub: &mut Hub, now: i64) -> bool {
        if let Some(p) = self.pending.as_ref().filter(|p| now >= p.until) {
            hub.row_timeout(p.n);
            self.drain(hub, now);
            return true;
        }
        false
    }

    pub fn expire(&mut self, hub: &Hub, now: i64) -> bool {
        if let Some((id, _, until)) = &self.feedback {
            if now >= *until || hub.scene.as_ref().and_then(|s| s.alone_full()) != Some(id) {
                self.feedback = None;
                return true;
            }
        }
        false
    }

    #[inline(never)]
    pub fn compose(&self, hub: &Hub, frame: &Frame) -> Option<RowFrame> {
        let result = self.feedback.as_ref().and_then(|(id, result, _)| {
            (hub.scene.as_ref()?.alone_full()? == id).then_some(*result)
        });
        let page = if self.covered {
            hub.covered_rows(frame, &FontMeasure, result)
        } else {
            hub.compose_rows(frame, &FontMeasure, result)
        };
        page.or_else(|| hub.offline_rows(frame, &FontMeasure, result))
    }

    /// A release uses the original interrupt clock. A backlog, a missing
    /// sample, a failed read or a synthetic lift can only cancel the edit.
    #[inline(never)]
    pub fn input(
        &mut self,
        hub: &mut Hub,
        outbox: &mut Outbox,
        input: Input,
        now: i64,
        send: impl FnOnce(u32, &str) -> bool,
    ) -> Action {
        let at = input.at / 1000;
        let down = matches!(input.touch, Some(Touch::Down { .. }));
        if down {
            self.scene_contact = !self.local;
        }
        // An offline page under the tiles must not consume their taps.
        // Conversely a cancelled edit cannot tap through to a new owner.
        if !self.scene_contact {
            return Action::Pass;
        }
        let valid = input.reliable
            && (0..STALE_MS).contains(&(now - at))
            && (down || self.next_sample == Some(input.sequence));
        self.next_sample = Some(input.sequence.wrapping_add(1));
        if !valid {
            hub.cancel_row();
        }
        let action = self.touch.feed(hub, input.sample, input.touch, at, outbox);
        if down && !valid {
            hub.cancel_row();
        }
        match action {
            RowAction::Pass => Action::Pass,
            RowAction::Consumed => Action::Consumed,
            RowAction::Send(n, text) => {
                let widget = hub
                    .live_scene()
                    .and_then(|s| s.alone_full())
                    .unwrap()
                    .to_owned();
                self.feedback = None;
                self.pending = Some(Pending {
                    widget,
                    n,
                    until: now + CONFIRM_MS,
                });
                if self.generation.is_some_and(|g| send(g, &text)) {
                    Action::Sent
                } else {
                    self.disconnect(hub, now);
                    Action::Resync
                }
            }
        }
    }
}

/// Only called with the current encrypted socket locked. Leave the normal
/// message sender (its clear-text fallback and its retry) out of this path.
pub fn send_once(
    link: &mut shrimp_core::link::shrimp_link::Link,
    buffer: &mut Vec<u8>,
    text: &str,
    write: impl FnOnce(&[u8]) -> bool,
) -> bool {
    use shrimp_core::link::shrimp_link::{Kind, Link};
    buffer.resize(Link::sealed_len(text.len()), 0);
    match link.seal_into(Kind::Text, text.as_bytes(), buffer) {
        Ok(n) => write(&buffer[..n]),
        Err(_) => false,
    }
}
