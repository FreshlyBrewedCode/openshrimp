//! What a press does on the device itself, and the events the device owes the hub.
//!
//! - [`button_choice`]: a device without touch answers a Choice with its buttons held (#69,
//!   `press`): while exactly one unanswered Choice shows its buttons on screen, top held 0.8 s
//!   chooses its first option and bottom its second (the upper, then the left one on screen).
//!   Short presses go to the hub as `button` events (the design README's mapping, applied by the
//!   hub's OS).
//! - [`Outbox`]: events are numbered and kept until the hub's `ack`; after a reconnect the ones
//!   still fresh are sent again, once (the lab's `packages/lab/src/device/state.ts`: the hub
//!   ignores numbers it has seen).

use alloc::string::String;
use alloc::vec::Vec;

use crate::font::Measure;
use crate::frame::Frame;
use crate::layout::{layout, Pane};
use crate::protocol::Event;
use crate::time::Ms;
use crate::widget::Widget;

/// The Choice the top and bottom buttons answer.
#[derive(Clone, Debug, PartialEq)]
pub struct ButtonChoice {
    pub widget: String,
    /// The Choice's index in the widget's keep-order (for [`crate::layout::Answer`]).
    pub element: u8,
    /// Its key (for the `choose` event).
    pub key: String,
    /// The options as the buttons take them, top first: (index, value).
    pub options: [(u8, String); 2],
    /// The widget's revision when it was picked (a press names it, #100: a held button answers
    /// what was on screen when it went down).
    pub rev: u32,
}

/// The Choice the buttons answer in `frame` (at rest): the one unanswered Choice whose buttons
/// show, if there is exactly one. `answered` says which widgets were answered on this device.
pub fn button_choice<'w>(
    frame: &Frame,
    widget: &dyn Fn(&str) -> Option<&'w Widget>,
    answered: &dyn Fn(&str) -> bool,
    now: Ms,
    measure: &dyn Measure,
) -> Option<ButtonChoice> {
    let mut found: Option<ButtonChoice> = None;
    for p in &frame.panes {
        if p.rect.w < 0.5 || p.rect.h < 0.5 || p.opacity <= 0.0 || answered(&p.widget) {
            continue;
        }
        let Some(w) = widget(&p.widget) else { continue };
        let l = layout(
            w,
            &Pane {
                size: p.layout_size(),
                corners: p.content_corners(),
                surface: Some(p.surface),
                step: None,
                answer: None,
            },
            now,
            measure,
        );
        let Some(first) = l.hits.first() else {
            continue;
        };
        let mut hits: Vec<_> = l
            .hits
            .iter()
            .filter(|h| h.element == first.element)
            .collect();
        if hits.len() != 2 || found.is_some() {
            return None; // two Choices on screen: the buttons cannot tell which
        }
        // Top to bottom, then left to right (two hits: a stable sort of two, without its
        // scratch on the device's stack, #283).
        if (hits[1].y, hits[1].x).partial_cmp(&(hits[0].y, hits[0].x))
            == Some(core::cmp::Ordering::Less)
        {
            hits.swap(0, 1);
        }
        let Some(el) = w.elements.get(first.element as usize) else {
            continue;
        };
        found = Some(ButtonChoice {
            widget: p.widget.clone(),
            element: first.element,
            key: el.key.clone(),
            options: [
                (hits[0].option, hits[0].value.clone()),
                (hits[1].option, hits[1].value.clone()),
            ],
            rev: w.rev,
        });
    }
    found
}

/// How long an unacknowledged button press is worth sending (the lab's `RESEND_WITHIN_MS`):
/// a press a minute ago is not news.
pub const BUTTON_KEEP_MS: Ms = 10_000;
/// How long an unacknowledged answer (`choose`, `toggle`, `dismiss`) is kept: an answer is
/// still the answer after a longer outage (a Wi-Fi drop of 20 s).
pub const ANSWER_KEEP_MS: Ms = 120_000;
/// At most this many events wait; the oldest goes first.
pub const MAX_PENDING: usize = 16;

/// An event sent (or waiting to be sent) and not acknowledged yet.
#[derive(Clone, Debug, PartialEq)]
pub struct Pending {
    pub n: u32,
    pub event: Event,
    /// When it happened (device clock, ms).
    pub at: Ms,
    /// How often it went on the wire.
    pub sends: u8,
}

impl Pending {
    pub fn json(&self) -> String {
        self.event.to_json(Some(self.n))
    }

    fn keep_ms(&self) -> Ms {
        match &self.event {
            // A press, and talking: news only now (an approval's answer keeps like a choice's).
            Event::Button { .. }
            | Event::Tap { .. }
            | Event::Clear
            | Event::ListenStart { .. }
            | Event::ListenEnd { .. } => BUTTON_KEEP_MS,
            Event::Talk { answer, .. } if *answer == "dismiss" => BUTTON_KEEP_MS,
            _ => ANSWER_KEEP_MS,
        }
    }
}

/// Numbered events until the hub's `ack`.
#[derive(Clone, Debug, Default)]
pub struct Outbox {
    next: u32,
    pending: Vec<Pending>,
}

impl Outbox {
    /// `first`: where numbering starts, random per boot, so a restart cannot repeat numbers.
    pub fn new(first: u32) -> Outbox {
        Outbox {
            next: first,
            pending: Vec::new(),
        }
    }

    /// The number the next [`Outbox::push`] gives its event.
    pub fn next_number(&self) -> u32 {
        self.next
    }

    /// Share the numbering sequence with one-shot edits, without a retry entry.
    pub(crate) fn take_number(&mut self) -> u32 {
        let n = self.next;
        self.next = n.wrapping_add(1);
        n
    }

    /// Numbers `event` and keeps it. `live`: it goes on the wire now (count it as sent);
    /// otherwise it waits for the next [`Outbox::resend`]. Returns the wire form.
    pub fn push(&mut self, event: Event, now: Ms, live: bool) -> String {
        let p = Pending {
            n: self.take_number(),
            event,
            at: now,
            sends: live as u8,
        };
        let json = p.json();
        if self.pending.len() == MAX_PENDING {
            self.pending.remove(0);
        }
        self.pending.push(p);
        json
    }

    /// The hub handled event `n`: forget it. Returns it, if it was waiting.
    pub fn ack(&mut self, n: u32) -> Option<Event> {
        let i = self.pending.iter().position(|p| p.n == n)?;
        Some(self.pending.remove(i).event)
    }

    /// After a `welcome`: the events to put on the wire again, oldest first. Each event goes
    /// out at most twice: once when it happened (or at the first `welcome` after it, if the link
    /// was down), and once more after the next reconnect. A `listen-start` never goes again
    /// (the device review): the capture it started ended with the link, so the hub would open a
    /// listen nothing streams to; it stays only until its `ack` or its time. Neither does a
    /// `clear` (#255): it was meant for the screen the person saw then, and after a reconnect
    /// it would sweep widgets that came meanwhile, never seen; the tile is still there to press.
    pub fn resend(&mut self, now: Ms) -> Vec<String> {
        self.expire(now);
        let mut out = Vec::new();
        for p in self
            .pending
            .iter_mut()
            .filter(|p| p.sends < 2 && !matches!(p.event, Event::ListenStart { .. } | Event::Clear))
        {
            p.sends += 1;
            out.push(p.json());
        }
        out
    }

    /// Drops the events too old to be worth sending; returns them (an answer that never reached
    /// the hub can be given again).
    pub fn expire(&mut self, now: Ms) -> Vec<Event> {
        let mut gone = Vec::new();
        self.pending.retain(|p| {
            let keep = now - p.at <= p.keep_ms();
            if !keep {
                gone.push(p.event.clone());
            }
            keep
        });
        gone
    }

    pub fn pending(&self) -> &[Pending] {
        &self.pending
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::font::EstimateMeasure;
    use crate::frame::frame_of;
    use crate::protocol::{HubMessage, Scene};
    use alloc::collections::BTreeMap;
    use alloc::format;
    use alloc::string::ToString;

    const NOW: Ms = 1_765_000_000_000;

    fn define(json: &str) -> Widget {
        match HubMessage::parse(json).unwrap() {
            HubMessage::Define(w) => w,
            m => panic!("not a define: {m:?}"),
        }
    }

    fn ask(id: &str) -> Widget {
        define(&format!(
            r#"{{"t":"define","id":"{id}","rev":1,"status":"needs-you","kind":"agent","elements":[
                {{"key":"label","type":"Label","props":{{"text":"deploy"}}}},
                {{"key":"q","type":"Headline","props":{{"text":"Push to main?"}}}},
                {{"key":"pick","type":"Choice","props":{{"options":[
                    {{"label":"No","value":"no"}},{{"label":"Yes","value":"yes"}}]}}}}]}}"#
        ))
    }

    fn working(id: &str) -> Widget {
        define(&format!(
            r#"{{"t":"define","id":"{id}","rev":1,"status":"working","kind":"agent","elements":[
                {{"key":"label","type":"Label","props":{{"text":"build"}}}},
                {{"key":"h","type":"Headline","props":{{"text":"Running the tests"}}}}]}}"#
        ))
    }

    fn scene(json: &str) -> Frame {
        frame_of(&Scene::parse(json).unwrap())
    }

    fn focus(id: &str, surface: &str) -> Frame {
        scene(&format!(
            r#"{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{id}","size":"full","length":240,"surface":"{surface}"}}]}}"#
        ))
    }

    fn split(a: &str, b: &str) -> Frame {
        scene(&format!(
            r#"{{"profile":"square-240","layout":"stack","direction":"vertical","panes":[
                {{"widget":"{a}","size":"half","length":119,"surface":"grey"}},
                {{"widget":"{b}","size":"half","length":119,"surface":"orange"}}]}}"#
        ))
    }

    fn pick(frame: &Frame, ws: &BTreeMap<String, Widget>, done: &[&str]) -> Option<ButtonChoice> {
        button_choice(
            frame,
            &|id| ws.get(id),
            &|id| done.contains(&id),
            NOW,
            &EstimateMeasure,
        )
    }

    fn widgets(list: &[Widget]) -> BTreeMap<String, Widget> {
        list.iter().map(|w| (w.id.clone(), w.clone())).collect()
    }

    #[test]
    fn the_buttons_answer_the_one_choice_on_screen() {
        let ws = widgets(&[ask("ask"), working("build")]);
        let c = pick(&focus("ask", "orange"), &ws, &[]).expect("an ask in focus");
        assert_eq!(c.widget, "ask");
        assert_eq!(c.key, "pick");
        assert_eq!(c.element, 2);
        // Top takes the first option on screen (left), bottom the second.
        assert_eq!(c.options, [(0, "no".to_string()), (1, "yes".to_string())]);
        // An ask keeps its buttons down to a third (round 5): in a split the device's buttons
        // answer it too.
        let c = pick(&split("build", "ask"), &ws, &[]).expect("the ask's half has its buttons");
        assert_eq!(c.widget, "ask");
    }

    #[test]
    fn no_choice_two_choices_or_an_answered_one_leave_the_buttons_to_the_hub() {
        let ws = widgets(&[ask("a"), ask("b"), working("build")]);
        assert_eq!(pick(&focus("build", "grey"), &ws, &[]), None);
        assert_eq!(pick(&focus("a", "orange"), &ws, &["a"]), None);
        // A peek over a focused ask: two Choices on screen if both show their buttons, the
        // focused one alone if the peek's strip has no room for them.
        let peek = scene(
            r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"a","size":"full","length":240,"surface":"orange"}],
                "peek":{"widget":"b","edge":"bottom","size":"strip","length":34,"surface":"orange"}}"#,
        );
        assert_eq!(pick(&peek, &ws, &[]).unwrap().widget, "a");
        assert_eq!(pick(&peek, &ws, &["a"]), None);
        // A widget the device does not hold is not on screen.
        assert_eq!(pick(&focus("gone", "orange"), &ws, &[]), None);
    }

    fn button() -> Event {
        Event::Button {
            button: "middle",
            long: false,
        }
    }

    fn choose() -> Event {
        Event::Choose {
            widget: "ask".into(),
            element: "pick".into(),
            value: "yes".into(),
            rev: None,
        }
    }

    #[test]
    fn events_are_numbered_and_forgotten_on_ack() {
        let mut o = Outbox::new(u32::MAX);
        let a = o.push(button(), 0, true);
        assert!(a.contains(&format!("\"n\":{}", u32::MAX)), "{a}");
        let b = o.push(choose(), 0, true);
        assert!(b.contains("\"n\":0"), "numbers wrap: {b}");
        assert_eq!(o.ack(u32::MAX), Some(button()));
        assert_eq!(o.ack(u32::MAX), None);
        assert_eq!(o.pending().len(), 1);
    }

    #[test]
    fn unacknowledged_events_are_sent_again_once_after_a_reconnect() {
        let mut o = Outbox::new(7);
        o.push(button(), 0, true); // sent, never acknowledged
        o.push(choose(), 100, false); // pressed while the link was down
        let again = o.resend(1_000);
        assert_eq!(again.len(), 2);
        assert!(again[0].contains("\"n\":7") && again[1].contains("\"n\":8"));
        // The next reconnect: the press went out twice already; the answer once.
        let again = o.resend(2_000);
        assert_eq!(again.len(), 1);
        assert!(again[0].contains("\"kind\":\"choose\""));
        assert!(o.resend(3_000).is_empty());
    }

    #[test]
    fn stale_presses_expire_sooner_than_answers() {
        let mut o = Outbox::new(1);
        o.push(button(), 0, false);
        o.push(choose(), 0, false);
        assert_eq!(o.expire(BUTTON_KEEP_MS), Vec::<Event>::new());
        assert_eq!(o.expire(BUTTON_KEEP_MS + 1), alloc::vec![button()]);
        assert_eq!(o.resend(ANSWER_KEEP_MS).len(), 1);
        assert_eq!(o.expire(ANSWER_KEEP_MS + 1), alloc::vec![choose()]);
        assert!(o.pending().is_empty());
    }

    #[test]
    fn a_listen_start_is_never_sent_again_after_a_reconnect() {
        let mut o = Outbox::new(1);
        // Sent live, never acknowledged; and one made while the link was down.
        o.push(Event::ListenStart { audio: None }, 0, true);
        o.push(Event::ListenStart { audio: None }, 10, false);
        o.push(button(), 20, false);
        let again = o.resend(1_000);
        assert_eq!(again.len(), 1);
        assert!(again[0].contains("\"kind\":\"button\""), "{again:?}");
    }

    #[test]
    fn a_clear_is_never_sent_again_after_a_reconnect_and_keeps_only_a_press_time() {
        let mut o = Outbox::new(1);
        // Pressed on a live link, lost with it; and one made while the link was down.
        o.push(Event::Clear, 0, true);
        o.push(Event::Clear, 10, false);
        o.push(button(), 20, false);
        let again = o.resend(1_000);
        assert_eq!(again.len(), 1);
        assert!(again[0].contains("\"kind\":\"button\""), "{again:?}");
        // Unacknowledged, it is gone after a press's time (not an answer's two minutes).
        assert_eq!(
            o.expire(BUTTON_KEEP_MS + 21),
            alloc::vec![Event::Clear, Event::Clear, button()]
        );
        assert!(o.pending().is_empty());
    }

    #[test]
    fn the_outbox_is_bounded() {
        let mut o = Outbox::new(0);
        for i in 0..(MAX_PENDING as Ms + 3) {
            o.push(button(), i, true);
        }
        assert_eq!(o.pending().len(), MAX_PENDING);
        assert_eq!(o.pending()[0].n, 3);
    }
}
