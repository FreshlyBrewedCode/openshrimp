//! The shelf on the device (design round 9, ADR 0017, epic #249): what putting away does to the
//! widget you look at, and the words and glyph the hold shows before it happens.
//!
//! The hub decides and keeps where things are. The device only says which of the two it will be
//! (round 9: "the word comes before the act") and sends `dismiss` for the widget; the hub
//! dismisses what is finished and hides what is alive.
//!
//! | The widget                                         | Hold left (on the release after 0.8 s), a flick to the side |
//! | -------------------------------------------------- | ----------------------------------------------------------- |
//! | finished: a notice (an outcome, a settled answer)  | "Dismiss", the check: gone for good                         |
//! | alive: calm or working                             | "Hide", the arrow down: to the shelf, its job runs on       |
//! | a grid (`Entities`) with an item that is not done  | "Hide" also while its status is `notice` (the hub's rule)   |
//! | an open question (`needs-you`)                     | nothing: its holds are its answers                          |
//!
//! Finished or alive is the widget's status from its `define` (ADR 0017's rule until widgets get
//! a time to leave), with the agents' grid as the hub reads it: alive while one of its agents is
//! not finished. A hub that does not say it hides (`welcome`'s `shelf`, absent before #251) is
//! sent only what it always took: the dismissal of a notice.

use crate::frame::{Frame, FramePane};
use crate::tokens::GlyphId;
use crate::tokens::Status;
use crate::widget::Widget;

/// The hub's shelf level (`welcome`'s `shelf`) from which a `dismiss` on a living widget hides
/// it (#251).
pub const HUB_HIDES: u8 = 1;

/// What putting away does to a widget.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PutAway {
    /// Finished: gone for good.
    Dismiss,
    /// Alive: to the shelf; its job runs on.
    Hide,
}

impl PutAway {
    /// The hold's word, in the byline's time slot from 0.3 s.
    pub fn word(self) -> &'static str {
        match self {
            PutAway::Dismiss => crate::control::HOLD_WORD,
            PutAway::Hide => crate::control::HIDE_WORD,
        }
    }

    /// The hold mark's glyph: the check for Dismiss, the arrow down for Hide.
    pub fn glyph(self) -> GlyphId {
        match self {
            PutAway::Dismiss => GlyphId::MarkCheck,
            PutAway::Hide => GlyphId::HoldHide,
        }
    }
}

/// What putting `w` away does, for a hub at shelf level `hub` (0: an older hub, which takes only
/// the dismissal of a notice). None: nothing (an open question, or a living widget the hub
/// cannot hide).
pub fn put_away(w: &Widget, hub: u8) -> Option<PutAway> {
    let alive = match w.status {
        Status::NeedsYou => return None,
        Status::Notice => grid_alive(w),
        Status::Calm | Status::Working => true,
    };
    match (alive, hub >= HUB_HIDES) {
        (false, _) => Some(PutAway::Dismiss),
        (true, true) => Some(PutAway::Hide),
        // An older hub: a notice is dismissed as it always was, the rest is not sent.
        (true, false) => (w.status == Status::Notice).then_some(PutAway::Dismiss),
    }
}

/// The pane you look at in a frame, which a hold acts on: the only one, or the open pane of a
/// stack (clearly the largest: 1.2 times any other); in an even split none. A peek is not looked
/// at (the lab's `lookedAt` in `sim/hold.ts` is the same rule).
pub fn looked_at(f: &Frame) -> Option<&str> {
    let area = |p: &FramePane| p.rect.w * p.rect.h;
    let mut panes = f.panes.iter().filter(|p| p.peek.is_none());
    let big = panes.clone().max_by(|a, b| area(a).total_cmp(&area(b)))?;
    let alone = panes.all(|p| core::ptr::eq(p, big) || area(p) * 1.2 < area(big));
    alone.then_some(big.widget.as_str())
}

/// A grid (an `Entities` element) is alive while one of its items is not finished (the hub's
/// `alive` for the agents' grid, ADR 0017).
fn grid_alive(w: &Widget) -> bool {
    w.entities()
        .is_some_and(|(items, _)| items.iter().any(|i| i.status != Status::Notice))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::HubMessage;
    use alloc::format;
    use alloc::string::String;

    fn widget(status: &str, extra: &str) -> Widget {
        let json = format!(
            r#"{{"t":"define","id":"w","rev":1,"status":"{status}","kind":"agent","elements":[{{"key":"label","type":"Label","props":{{"text":"api"}}}}{extra}]}}"#
        );
        match HubMessage::parse(&json).unwrap() {
            HubMessage::Define(w) => w,
            m => panic!("{m:?}"),
        }
    }

    fn grid(items: &[&str]) -> String {
        let items: alloc::vec::Vec<String> = items
            .iter()
            .enumerate()
            .map(|(i, s)| format!(r#"{{"id":"a{i}","name":"a{i}","headline":"h","status":"{s}"}}"#))
            .collect();
        format!(
            r#",{{"key":"grid","type":"Entities","props":{{"items":[{}]}}}}"#,
            items.join(",")
        )
    }

    #[test]
    fn finished_is_dismissed_alive_is_hidden_a_question_is_neither() {
        for (status, hub, expect) in [
            ("notice", 1, Some(PutAway::Dismiss)),
            ("calm", 1, Some(PutAway::Hide)),
            ("working", 1, Some(PutAway::Hide)),
            ("needs-you", 1, None),
            // An older hub: only the dismissal of a notice, as before #251.
            ("notice", 0, Some(PutAway::Dismiss)),
            ("calm", 0, None),
            ("working", 0, None),
            ("needs-you", 0, None),
        ] {
            assert_eq!(put_away(&widget(status, ""), hub), expect, "{status} {hub}");
        }
    }

    #[test]
    fn a_grid_is_alive_while_one_of_its_items_is_not_done() {
        let done = widget("notice", &grid(&["notice", "notice"]));
        assert_eq!(put_away(&done, 1), Some(PutAway::Dismiss));
        let busy = widget("notice", &grid(&["notice", "working"]));
        assert_eq!(put_away(&busy, 1), Some(PutAway::Hide));
        // An older hub dismisses a notice, a grid too (as it did).
        assert_eq!(put_away(&busy, 0), Some(PutAway::Dismiss));
        let asks = widget("needs-you", &grid(&["needs-you", "working"]));
        assert_eq!(put_away(&asks, 1), None);
    }

    #[test]
    fn a_hold_acts_on_the_widget_alone_or_the_open_pane_never_on_an_even_split() {
        use crate::frame::frame_of;
        let scene = |json: &str| {
            let s: crate::protocol::Scene = serde_json::from_str(json).unwrap();
            frame_of(&s)
        };
        let focus = scene(
            r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"a","size":"full","length":240,"surface":"grey"}]}"#,
        );
        assert_eq!(looked_at(&focus), Some("a"));
        let split = scene(
            r#"{"profile":"square-240","layout":"stack","panes":[{"widget":"a","size":"half","length":120,"surface":"grey"},{"widget":"b","size":"half","length":120,"surface":"black"}]}"#,
        );
        assert_eq!(looked_at(&split), None);
        let open = scene(
            r#"{"profile":"square-240","layout":"stack","panes":[{"widget":"a","size":"full","length":176,"surface":"grey"},{"widget":"b","size":"strip","length":32,"surface":"black"},{"widget":"c","size":"strip","length":32,"surface":"black"}]}"#,
        );
        assert_eq!(looked_at(&open), Some("a"));
        assert_eq!(
            looked_at(&scene(
                r#"{"profile":"square-240","layout":"focus","panes":[]}"#
            )),
            None
        );
    }

    #[test]
    fn the_words_and_glyphs() {
        assert_eq!(PutAway::Dismiss.word(), "Dismiss");
        assert_eq!(PutAway::Hide.word(), "Hide");
        assert_eq!(PutAway::Dismiss.glyph(), GlyphId::MarkCheck);
        assert_eq!(PutAway::Hide.glyph(), GlyphId::HoldHide);
    }
}
