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
use crate::press::Hold;
use crate::tokens::GlyphId;
use crate::tokens::Status;
use crate::widget::Widget;

/// The hub's shelf level (`welcome`'s `shelf`) from which a `dismiss` on a living widget hides
/// it (#251).
pub const HUB_HIDES: u8 = 1;
/// The hub's shelf level from which the device's `shelf` event opens the shelf (#252).
pub const HUB_OPENS: u8 = 2;
/// While the open shelf's pointer steps, the device tells the hub it is in use at most once in
/// this many ms (#252): the hub's 60 s calm time then counts from the last step, give or take
/// this, and a slow look through many items is never thrown out half way.
pub const IN_USE_EVERY_MS: crate::time::Ms = 10_000;

/// When the device last told the hub the shelf was opened or in use (#252, [`IN_USE_EVERY_MS`]).
#[derive(Clone, Copy, Debug, Default)]
pub struct InUse {
    told: Option<crate::time::Ms>,
}

impl InUse {
    /// The device asked the hub to open the shelf at `now` (its calm time starts there).
    pub fn opened(&mut self, now: crate::time::Ms) {
        self.told = Some(now);
    }

    /// A step on the open shelf at `now`: true when the hub should hear that it is in use.
    pub fn stepped(&mut self, now: crate::time::Ms) -> bool {
        if self.told.is_some_and(|t| now - t < IN_USE_EVERY_MS) {
            return false;
        }
        self.told = Some(now);
        true
    }
}

/// The shelf's widget (the hub's `SHELF_WIDGET`): a grid of the hidden widgets, shown alone full
/// screen while the shelf is open.
pub const SHELF_WIDGET: &str = "os:shelf";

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

/// The mark's glyph on a hold of left (`press::View`): the shelf's (the left edge and an arrow
/// out of it) while the ring runs towards the shelf (#252), else what putting away does (#251).
/// None: the mark's own ([`crate::control::push_mark`]).
pub fn mark_glyph(towards_shelf: bool, how: Option<PutAway>) -> Option<GlyphId> {
    if towards_shelf {
        Some(GlyphId::HoldShelf)
    } else {
        how.map(PutAway::glyph)
    }
}

/// The word beside the mark ([`crate::control::push_mark_word`]): "Shelf" on a hold that only
/// opens the shelf (nothing looked at: an even split, the empty screen; #252). None where the
/// byline says the hold's word ("Hide", "Dismiss") or nothing heads for the shelf.
pub fn mark_word(towards_shelf: bool, how: Option<PutAway>) -> Option<&'static str> {
    (towards_shelf && how.is_none()).then_some(SHELF_WORD)
}

/// The word of the hold that opens the shelf (the hub's caption says the same, `SHELF_TITLE`).
pub const SHELF_WORD: &str = "Shelf";

/// What putting `w` away does, for a hub at shelf level `hub` (0: an older hub, which takes only
/// the dismissal of a notice). None: nothing (an open question, or a living widget the hub
/// cannot hide).
pub fn put_away(w: &Widget, hub: u8) -> Option<PutAway> {
    if w.id == SHELF_WIDGET {
        return None;
    }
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

/// Whether frame `f` shows the open shelf (#252).
pub fn shown(f: &Frame) -> bool {
    f.panes.iter().any(|p| p.widget == SHELF_WIDGET)
}

/// Whether the shelf can be opened on frame `f` (#252): the hub opens it (level
/// [`HUB_OPENS`]), something is on it (the scene's count), and it is not open already.
pub fn opens(f: &Frame, hub: u8) -> bool {
    hub >= HUB_OPENS && f.shelf > 0 && !shown(f)
}

/// What a hold of left means on frame `f` (#251, #252), given what putting away the widget
/// looked at would do (`how`, [`put_away`]): with something to put away, the ladder where the
/// shelf opens, else only its first step; with nothing looked at (an even split, the empty
/// screen) the shelf at 0.8 s where it opens; else nothing.
pub fn left_hold(f: &Frame, how: Option<PutAway>, hub: u8) -> Hold {
    match (how, opens(f, hub)) {
        (Some(_), true) => Hold::Ladder,
        (Some(_), false) => Hold::Release,
        (None, true) if looked_at(f).is_none() => Hold::Shelf,
        (None, _) => Hold::No,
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

    #[test]
    fn the_ladder_where_the_shelf_opens_the_shelf_where_nothing_is_looked_at() {
        use crate::frame::frame_of;
        let scene = |panes: &str, shelf: &str| {
            let s: crate::protocol::Scene = serde_json::from_str(&format!(
                r#"{{"profile":"square-240","layout":"stack","panes":[{panes}]{shelf}}}"#
            ))
            .unwrap();
            frame_of(&s)
        };
        let one = r#"{"widget":"a","size":"full","length":240,"surface":"grey"}"#;
        let two = r#"{"widget":"a","size":"half","length":119,"surface":"grey"},{"widget":"b","size":"half","length":119,"surface":"black"}"#;
        let on_shelf = r#"{"widget":"os:shelf","size":"full","length":240,"surface":"black"}"#;
        let hide = Some(PutAway::Hide);
        // Something to put away: the ladder where the shelf opens (hub 2, something on it).
        assert_eq!(
            left_hold(&scene(one, r#","shelf":1"#), hide, 2),
            Hold::Ladder
        );
        assert_eq!(
            left_hold(&scene(one, ""), hide, 2),
            Hold::Release,
            "nothing on it"
        );
        assert_eq!(
            left_hold(&scene(one, r#","shelf":1"#), hide, 1),
            Hold::Release,
            "hub 1"
        );
        // Nothing looked at: the shelf at 0.8 s, where it opens.
        assert_eq!(
            left_hold(&scene(two, r#","shelf":2"#), None, 2),
            Hold::Shelf
        );
        assert_eq!(
            left_hold(&scene("", r#","shelf":2"#), None, 2),
            Hold::Shelf,
            "empty"
        );
        assert_eq!(left_hold(&scene(two, ""), None, 2), Hold::No);
        assert_eq!(left_hold(&scene(two, r#","shelf":2"#), None, 1), Hold::No);
        // A question looked at (nothing to put away, but something looked at): no ladder.
        assert_eq!(left_hold(&scene(one, r#","shelf":1"#), None, 2), Hold::No);
        // On the shelf itself: it does not open again.
        assert!(!opens(&scene(on_shelf, r#","shelf":1"#), 2));
    }

    #[test]
    fn the_mark_shows_the_way_to_the_shelf_while_its_ring_runs_there() {
        assert_eq!(
            mark_glyph(true, Some(PutAway::Hide)),
            Some(GlyphId::HoldShelf)
        );
        assert_eq!(mark_glyph(true, None), Some(GlyphId::HoldShelf));
        assert_eq!(
            mark_glyph(false, Some(PutAway::Hide)),
            Some(GlyphId::HoldHide)
        );
        assert_eq!(mark_glyph(false, None), None);
        // The word beside it only where no byline says the hold's word.
        assert_eq!(mark_word(true, None), Some("Shelf"));
        assert_eq!(mark_word(true, Some(PutAway::Hide)), None);
        assert_eq!(mark_word(false, None), None);
    }

    #[test]
    fn the_shelf_in_use_is_told_at_most_every_10_s() {
        let mut u = InUse::default();
        assert!(
            u.stepped(0),
            "a shelf this device did not open: told at once"
        );
        u.opened(1_000);
        assert!(!u.stepped(5_000));
        assert!(!u.stepped(10_999));
        assert!(u.stepped(11_000));
        assert!(!u.stepped(20_000));
        assert!(u.stepped(21_000));
    }

    #[test]
    fn the_shelf_is_never_put_away() {
        let json = r#"{"t":"define","id":"os:shelf","rev":0,"status":"calm","elements":[{"key":"items","type":"Entities","props":{"items":[{"id":"w1","name":"api","headline":"h","status":"working"}],"roster":true,"title":"Shelf"}}]}"#;
        let HubMessage::Define(w) = HubMessage::parse(json).unwrap() else {
            panic!()
        };
        assert_eq!(put_away(&w, 2), None);
        // A roster grid of one has a pointer (round 9 point 5): the bar is there to step.
        assert_eq!(w.pointed().map(|i| i.id.as_str()), Some("w1"));
        assert!(matches!(
            &w.elements[0].kind,
            crate::widget::Kind::Entities { roster: true, title: Some(t), .. } if t == "Shelf"
        ));
    }
}
