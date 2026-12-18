//! Route the recogniser's raw samples as well as its decisions. A lift
//! carries no position, and a Tap names the start, not the last sample.

use alloc::string::String;

use super::{Gesture, Sample, Touch, TAP_TRAVEL};
use crate::hub::Hub;
use crate::input::Outbox;
use crate::time::Ms;

#[derive(Default)]
pub struct RowTouch {
    finger: Option<Finger>,
    began_disabled: bool,
}

struct Finger {
    widget: String,
    index: u8,
    start: (f32, f32),
    last: (f32, f32),
}

#[derive(Debug, PartialEq, Eq)]
pub enum RowAction {
    /// Continue normal touch routing, including every flick.
    Pass,
    /// Never turn a missed or cancelled edit into a tap on the pane.
    Consumed,
    /// Send once on the current link. Start the timeout for this number.
    Send(u32, String),
}

impl RowTouch {
    /// Call for every sample with the output of Recogniser::feed, including
    /// None. For a cancellation from poll, pass Sample::up(). Only route
    /// contacts belonging to the scene, after the wake and cover rules.
    pub fn feed(
        &mut self,
        hub: &mut Hub,
        sample: Sample,
        touch: Option<Touch>,
        now: Ms,
        outbox: &mut Outbox,
    ) -> RowAction {
        match touch {
            Some(Touch::Down { x, y }) => {
                self.finger = None;
                hub.cancel_row();
                self.began_disabled = hub.rows_waiting(x, y);
                if self.began_disabled {
                    return RowAction::Consumed;
                }
                let Some((index, live)) = hub.row_hit(x, y, now) else {
                    return RowAction::Pass;
                };
                let Some(id) = hub.live_scene().and_then(|s| s.alone_full()) else {
                    return RowAction::Pass;
                };
                let widget = String::from(id);
                if live {
                    hub.row_down(&widget, index);
                }
                self.finger = Some(Finger {
                    widget,
                    index,
                    start: (x, y),
                    last: (x, y),
                });
            }
            None => {
                let Some(finger) = self.finger.as_mut() else {
                    return RowAction::Pass;
                };
                let (x, y) = (sample.x, sample.y);
                finger.last = (x, y);
                let (dx, dy) = (x - finger.start.0, y - finger.start.1);
                if sample.contacts != 1
                    || dx * dx + dy * dy >= TAP_TRAVEL * TAP_TRAVEL
                    || hub.row_hit(x, y, now) != Some((finger.index, true))
                {
                    hub.cancel_row();
                }
            }
            Some(Touch::Gesture(Gesture::Tap { x, y })) => {
                let Some(finger) = self.finger.take() else {
                    // A row arrived under an existing contact, or input is
                    // waiting for an offer and its first settled drawing.
                    return if self.began_disabled
                        || hub.row_hit(x, y, now).is_some()
                        || hub.rows_waiting(x, y)
                    {
                        RowAction::Consumed
                    } else {
                        RowAction::Pass
                    };
                };
                let (x, y) = finger.last;
                if hub.row_hit(x, y, now) == Some((finger.index, true)) {
                    if let Some((n, text)) = hub.row_up(&finger.widget, finger.index, outbox) {
                        return RowAction::Send(n, text);
                    }
                }
                hub.cancel_row();
            }
            Some(Touch::Cancel | Touch::Gesture(Gesture::Flick { .. })) => {
                self.finger = None;
                self.began_disabled = false;
                hub.cancel_row();
                return RowAction::Pass;
            }
        }
        RowAction::Consumed
    }
}
