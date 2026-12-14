//! Dim and screen off: when nothing happens for a while the screen dims, later it turns off;
//! a button press or a widget that wants attention wakes it (#58).
//!
//! **States:** active (full brightness) → dimmed after `dim_after` without activity → off after
//! `off_after` (both counted from the last activity; 0 = never). Brightness fades between levels
//! over `fade` ms; off is reached when the fade to 0 is over (then the panel sleeps).
//!
//! **Activity** (restarts the count while active):
//! - a button press. While dimmed or off the first press only wakes: it is not sent to the
//!   hub and answers nothing ([`Idle::press`] says so);
//! - a widget that wants attention more than before ([`News::Attention`], [`rising`]): it
//!   becomes a notice (done, failed) or starts asking, whatever it was before (done → asking
//!   too), it asks something new (another question or options, a second ask), or a peek
//!   appears. It also wakes a dimmed or dark screen. The same state again is not news;
//!   an ask being answered (its options gone) is not either;
//! - a widget newly on screen ([`News::New`]), while active only;
//! - a countdown on screen with under a minute left keeps an active screen awake
//!   ([`countdown_soon`]); it does not wake a dimmed one.
//!
//! Not activity: updates to widgets already on screen, a working agent ticking along (else the
//! screen would never dim while an agent works), time values counting.
//!
//! **Waking from off** redraws the scene while the panel is still dark; the fade up starts when
//! that redraw is on the panel ([`Idle::shown`]), not at the press, so it is not spent in the
//! dark. **A panel preview** (the USB design tool) holds the screen at full brightness and keeps
//! it from dimming while it shows ([`Idle::keep_lit`]).

use alloc::string::String;
use alloc::vec::Vec;

use crate::protocol::Scene;
use crate::time::{Ms, TimeText};
use crate::tokens::Status;
use crate::widget::{Kind, Text, Widget};

/// A countdown with this little left keeps the screen awake.
pub const COUNTDOWN_AWAKE_MS: Ms = 60_000;

/// The idle settings (`tune dim_after=… off_after=… bright=… dim=… fade=…`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IdleSettings {
    /// Without activity this long the screen dims (ms; 0: never).
    pub dim_after: Ms,
    /// … and this long it turns off (ms; 0: never). At or below `dim_after` it goes off
    /// without dimming first.
    pub off_after: Ms,
    /// The panel's brightness (0…255) when active and when dimmed.
    pub bright: u8,
    pub dim: u8,
    /// A change of brightness takes this long (ms).
    pub fade: Ms,
}

impl Default for IdleSettings {
    fn default() -> Self {
        IdleSettings {
            dim_after: 2 * 60_000,
            off_after: 3 * 60_000,
            bright: 255,
            dim: 48,
            fade: 300,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Power {
    Active,
    Dimmed,
    Off,
}

/// What changed on screen between two scenes, for the idle count.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum News {
    None,
    /// A widget newly on screen.
    New,
    /// A widget wants attention more than before: it starts asking, rises in urgency, asks
    /// something new, or peeks.
    Attention,
}

/// How much a widget on screen wants attention: 0 none (calm, working), 1 a notice (done,
/// failed, a peek), 2 it needs you.
pub fn urgency(status: Status) -> u8 {
    match status {
        Status::Calm | Status::Working => 0,
        Status::Notice => 1,
        Status::NeedsYou => 2,
    }
}

/// An open ask: the question (the Headline, else the Value) and the Choice's option labels.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ask {
    pub question: String,
    pub options: Vec<String>,
}

impl Ask {
    /// The ask of a widget that needs you (answered or not); `None` for any other.
    pub fn of(w: &Widget) -> Option<Ask> {
        if w.status != Status::NeedsYou {
            return None;
        }
        let text = |f: fn(&Kind) -> Option<&Text>| w.elements.iter().find_map(|e| f(&e.kind));
        let question = text(|k| match k {
            Kind::Headline { text } => Some(text),
            _ => None,
        })
        .or_else(|| {
            text(|k| match k {
                Kind::Value { text } => Some(text),
                _ => None,
            })
        })
        .map_or(String::new(), |t| t.at(0));
        let options = w
            .elements
            .iter()
            .find_map(|e| match &e.kind {
                Kind::Choice { options, .. } => {
                    Some(options.iter().map(|o| o.label.clone()).collect())
                }
                _ => None,
            })
            .unwrap_or_default();
        Some(Ask { question, options })
    }

    /// Whether `self` is a new ask after `before`: another question, or other options to answer
    /// (the options going away is the ask being answered, no news).
    fn new_after(&self, before: Option<&Ask>) -> bool {
        match before {
            None => true,
            Some(b) => {
                self.question != b.question
                    || (!self.options.is_empty() && self.options != b.options)
            }
        }
    }
}

/// A widget on screen that wants attention, and how much.
#[derive(Clone, Debug, PartialEq)]
pub struct Wanting {
    pub widget: String,
    /// [`urgency`], at least 1.
    pub urgency: u8,
    pub ask: Option<Ask>,
}

/// Which widgets a scene shows, and which of them want attention.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Seen {
    pub shown: Vec<String>,
    pub wanting: Vec<Wanting>,
}

impl Seen {
    fn want(&self, id: &str) -> Option<&Wanting> {
        self.wanting.iter().find(|w| w.widget == id)
    }

    fn add(&mut self, id: &str, urgency: u8, ask: Option<Ask>) {
        if !self.shown.iter().any(|s| s == id) {
            self.shown.push(id.into());
        }
        if urgency == 0 {
            return;
        }
        match self.wanting.iter_mut().find(|w| w.widget == id) {
            Some(w) => w.urgency = w.urgency.max(urgency),
            None => self.wanting.push(Wanting {
                widget: id.into(),
                urgency,
                ask,
            }),
        }
    }
}

/// What `scene` shows: its panes and its peek; wanting attention are the panes whose widget is
/// a notice or needs you, and the peek (a peek always rises for attention, at least as a
/// notice).
pub fn seen<'w>(scene: &Scene, widget: impl Fn(&str) -> Option<&'w Widget>) -> Seen {
    let mut s = Seen::default();
    let of = |id: &str| {
        let w = widget(id);
        (w.map_or(0, |w| urgency(w.status)), w.and_then(Ask::of))
    };
    for p in &scene.panes {
        let (u, ask) = of(&p.widget);
        s.add(&p.widget, u, ask);
    }
    if let Some(p) = &scene.peek {
        let (u, ask) = of(&p.widget);
        s.add(&p.widget, u.max(1), ask);
    }
    s
}

/// The first widget in `after` that wants attention more than in `before`: newly wanting, more
/// urgent (working → done → needs you, done → needs you), or asking something new (another
/// question or other options, also a second ask while the first was unanswered). Wanting the
/// same as before is not news.
pub fn rising<'a>(before: &Seen, after: &'a Seen) -> Option<&'a str> {
    after
        .wanting
        .iter()
        .find(|w| match before.want(&w.widget) {
            None => true,
            Some(b) => {
                w.urgency > b.urgency || w.ask.as_ref().is_some_and(|a| a.new_after(b.ask.as_ref()))
            }
        })
        .map(|w| w.widget.as_str())
}

/// The news from `before` to `after`.
pub fn news(before: &Seen, after: &Seen) -> News {
    if rising(before, after).is_some() {
        News::Attention
    } else if after.shown.iter().any(|w| !before.shown.contains(w)) {
        News::New
    } else {
        News::None
    }
}

/// Whether `w` shows a countdown that ends within [`COUNTDOWN_AWAKE_MS`] of `now` (and has not
/// ended).
pub fn countdown_soon(w: &Widget, now: Ms) -> bool {
    let soon = |t: &Text| match t {
        Text::Time(TimeText::Countdown { at, .. }) => *at > now && *at - now <= COUNTDOWN_AWAKE_MS,
        _ => false,
    };
    w.elements.iter().any(|e| match &e.kind {
        Kind::Value { text, .. } => soon(text),
        Kind::Detail { parts } => parts.iter().any(soon),
        _ => false,
    })
}

/// The idle state machine (times in ms on any monotonic clock).
#[derive(Clone, Debug)]
pub struct Idle {
    pub settings: IdleSettings,
    power: Power,
    /// The last activity.
    since: Ms,
    /// Put to sleep by the control centre's Sleep tile: only a button (or news) wakes it, never
    /// a touch (that is how the glass is wiped).
    slept: bool,
    /// The brightness fade: from, to, start.
    fade: (u8, u8, Ms),
    /// A preview shows: full brightness, no dimming ([`Idle::keep_lit`]).
    held: bool,
    /// An update under way: it dims on its timer and never goes off ([`Idle::stay_on`]).
    stay_on: bool,
}

impl Idle {
    pub fn new(settings: IdleSettings, now: Ms) -> Idle {
        Idle {
            settings,
            power: Power::Active,
            since: now,
            slept: false,
            fade: (settings.bright, settings.bright, now),
            held: false,
            stay_on: false,
        }
    }

    pub fn power(&self) -> Power {
        self.power
    }

    fn level(&self, p: Power) -> u8 {
        match p {
            Power::Active => self.settings.bright,
            Power::Dimmed => self.settings.dim,
            Power::Off => 0,
        }
    }

    fn go(&mut self, p: Power, now: Ms) {
        let from = self.brightness(now);
        self.power = p;
        self.fade = (from, self.level(p), now);
    }

    /// Activity: back to active (fading up), the count starts again.
    fn wake(&mut self, now: Ms) {
        self.since = now;
        self.slept = false;
        if self.power != Power::Active {
            self.go(Power::Active, now);
        }
    }

    /// A button press. True if it only woke the screen (dimmed or off): then it does nothing
    /// else.
    pub fn press(&mut self, now: Ms) -> bool {
        let asleep = self.power != Power::Active;
        self.wake(now);
        asleep
    }

    /// Screen off now (the control centre's Sleep): off at once, fading to dark; the usual
    /// wake (a press, a widget that wants attention).
    pub fn sleep(&mut self, now: Ms) {
        if self.held {
            return;
        }
        self.go(Power::Off, now);
        self.slept = true;
    }

    /// A finger came down (round 7): None if it is ignored altogether (asleep by the Sleep
    /// tile: only a button wakes it); Some(true) if it only woke the screen (dimmed or off),
    /// so the gesture it starts does nothing; Some(false) on an active screen (activity, as a
    /// press is).
    pub fn touch(&mut self, now: Ms) -> Option<bool> {
        if self.slept {
            return None;
        }
        Some(self.press(now))
    }

    /// Asleep by the Sleep tile (the touch panel may sleep too).
    pub fn slept(&self) -> bool {
        self.slept
    }

    /// What a new scene brought ([`news`]).
    pub fn news(&mut self, n: News, now: Ms) {
        match n {
            News::Attention => self.wake(now),
            News::New => self.hold(now),
            News::None => {}
        }
    }

    /// Keeps an active screen awake (a countdown about to end); does not wake a dimmed one.
    pub fn hold(&mut self, now: Ms) {
        if self.power == Power::Active {
            self.since = now;
        }
    }

    /// The wake's redraw is on the panel (drawn while it was dark): the fade up starts now. A
    /// fade that ran while the panel was still drawing would be spent unseen.
    pub fn shown(&mut self, now: Ms) {
        let (from, to, _) = self.fade;
        self.fade = (from, to, now);
    }

    /// A panel preview shows (`on`) or ended. While it shows the screen is awake at full
    /// brightness (255, not the `bright` setting: a design is judged at the panel's own
    /// maximum) and does not dim; when it ends the count starts again and the brightness fades
    /// back to its level.
    pub fn keep_lit(&mut self, on: bool, now: Ms) {
        self.held = on;
        self.since = now;
        self.power = Power::Active;
        self.fade = if on {
            (255, 255, now)
        } else {
            (255, self.settings.bright, now)
        };
    }

    /// An update under way (design round 10: "the screen stays on for the whole update, dimmed
    /// on its timer"): while `on`, the screen dims as always and never goes off. The caller
    /// wakes a dark screen when the update starts.
    pub fn stay_on(&mut self, on: bool) {
        self.stay_on = on;
    }

    /// Whether a preview holds the screen.
    pub fn held(&self) -> bool {
        self.held
    }

    /// The settings changed: the levels apply at once (fading), the times from the last
    /// activity.
    pub fn set(&mut self, settings: IdleSettings, now: Ms) {
        self.settings = settings;
        let p = self.power;
        self.go(p, now);
        self.update(now);
    }

    /// Moves on to dimmed or off when their time has come; returns the new state if it changed.
    pub fn update(&mut self, now: Ms) -> Option<Power> {
        if self.held {
            self.since = now;
            return None;
        }
        let quiet = now - self.since;
        let s = &self.settings;
        let want = if s.off_after > 0 && quiet >= s.off_after && !self.stay_on {
            Power::Off
        } else if s.dim_after > 0 && quiet >= s.dim_after {
            Power::Dimmed
        } else {
            Power::Active
        };
        // Only downwards: waking is activity's job.
        let rank = |p: Power| p as u8;
        if rank(want) > rank(self.power) {
            self.go(want, now);
            return Some(want);
        }
        None
    }

    /// The panel's brightness now (fading linearly over `fade` ms).
    pub fn brightness(&self, now: Ms) -> u8 {
        if self.held {
            return 255;
        }
        let (from, to, t0) = self.fade;
        let d = self.settings.fade;
        if d <= 0 || now - t0 >= d {
            return to;
        }
        let k = (now - t0).max(0) as f32 / d as f32;
        crate::num::round(from as f32 + (to as f32 - from as f32) * k) as u8
    }

    /// From when what the panel shows can be read: the end of a fade up under way (a question's
    /// guard counts from there: the overlay's approval, the control centre's questions), else
    /// `now`. The firmware asks right after [`Idle::shown`].
    pub fn visible_from(&self, now: Ms) -> Ms {
        let (from, to, t0) = self.fade;
        if to > from && now - t0 < self.settings.fade {
            t0 + self.settings.fade
        } else {
            now
        }
    }

    /// Whether the panel is lit: false once off and its fade to dark is over (then the panel
    /// sleeps and nothing is drawn).
    pub fn lit(&self, now: Ms) -> bool {
        self.held || self.power != Power::Off || self.brightness(now) > 0
    }

    /// When something changes next by itself: the next step of a fade (every `step` ms), or the
    /// next state's time.
    pub fn next_at(&self, now: Ms, step: Ms) -> Option<Ms> {
        if self.held {
            return None;
        }
        let (from, to, t0) = self.fade;
        if from != to && now - t0 < self.settings.fade {
            return Some((now + step).min(t0 + self.settings.fade));
        }
        let s = &self.settings;
        let at = |after: Ms| (after > 0).then_some(self.since + after);
        match self.power {
            Power::Active => match (at(s.dim_after), at(s.off_after)) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            },
            Power::Dimmed if self.stay_on => None,
            Power::Dimmed => at(s.off_after),
            Power::Off => None,
        }
    }

    /// Ms since the last activity.
    pub fn quiet(&self, now: Ms) -> Ms {
        now - self.since
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::HubMessage;
    use alloc::format;

    #[test]
    fn while_an_update_runs_the_screen_dims_and_never_goes_off() {
        let mut i = idle();
        i.stay_on(true);
        let s = i.settings;
        assert_eq!(i.update(s.dim_after), Some(Power::Dimmed));
        assert_eq!(i.update(s.off_after + 3_600_000), None);
        assert_eq!(i.power(), Power::Dimmed);
        assert!(i.lit(s.off_after + 3_600_000));
        assert_eq!(i.next_at(s.off_after, 100), None);
        // Over: it goes off on its timer again.
        i.stay_on(false);
        assert_eq!(i.update(s.off_after + 3_600_001), Some(Power::Off));
    }

    #[test]
    fn sleep_turns_the_screen_off_at_once_and_a_press_wakes_it() {
        let mut i = idle();
        i.sleep(1000);
        assert_eq!(i.power(), Power::Off);
        assert!(i.lit(1100));
        assert!(!i.lit(1000 + i.settings.fade));
        assert!(i.press(5000));
        assert_eq!(i.power(), Power::Active);
        assert_eq!(i.update(5000 + MIN), None);
    }

    const MIN: Ms = 60_000;

    /// Dim after 2 minutes, off after 10 (longer than the default 3, so the tests below can
    /// tell dimmed and off apart over several minutes).
    fn idle() -> Idle {
        Idle::new(
            IdleSettings {
                off_after: 10 * MIN,
                ..IdleSettings::default()
            },
            0,
        )
    }

    #[test]
    fn by_default_dims_after_2_minutes_and_goes_off_after_3() {
        let mut i = Idle::new(IdleSettings::default(), 0);
        assert_eq!(i.update(2 * MIN), Some(Power::Dimmed));
        assert_eq!(i.next_at(2 * MIN + 300, 16), Some(3 * MIN));
        assert_eq!(i.update(3 * MIN - 1), None);
        assert_eq!(i.update(3 * MIN), Some(Power::Off));
        assert!(!i.lit(3 * MIN + 300));
    }

    #[test]
    fn active_dims_after_2_minutes_and_goes_off_after_10() {
        let mut i = idle();
        assert_eq!(i.update(2 * MIN - 1), None);
        assert_eq!(i.next_at(0, 16), Some(2 * MIN));
        assert_eq!(i.update(2 * MIN), Some(Power::Dimmed));
        assert_eq!(i.brightness(2 * MIN), 255);
        assert_eq!(i.brightness(2 * MIN + 150), 152); // half-way between 255 and 48
        assert_eq!(i.brightness(2 * MIN + 300), 48);
        assert_eq!(i.next_at(2 * MIN + 300, 16), Some(10 * MIN));
        assert!(i.lit(9 * MIN));
        assert_eq!(i.update(10 * MIN), Some(Power::Off));
        assert!(i.lit(10 * MIN + 100), "still fading out");
        assert!(!i.lit(10 * MIN + 300));
        assert_eq!(i.next_at(10 * MIN + 300, 16), None);
        assert_eq!(i.update(20 * MIN), None);
    }

    #[test]
    fn a_long_quiet_spell_goes_straight_to_off() {
        let mut i = idle();
        assert_eq!(i.update(11 * MIN), Some(Power::Off));
        assert_eq!(i.brightness(11 * MIN + 300), 0);
    }

    #[test]
    fn the_first_press_while_dimmed_or_off_only_wakes() {
        let mut i = idle();
        assert!(!i.press(MIN), "awake: a press is a press");
        assert_eq!(i.update(2 * MIN), None, "the press restarted the count");
        i.update(3 * MIN);
        assert_eq!(i.power(), Power::Dimmed);
        assert!(i.press(3 * MIN + 1000), "dimmed: it only wakes");
        assert_eq!(i.power(), Power::Active);
        assert!(!i.press(3 * MIN + 2000));
        i.update(14 * MIN);
        assert_eq!(i.power(), Power::Off);
        assert!(i.press(15 * MIN));
        assert_eq!(i.power(), Power::Active);
        // It fades up from dark.
        assert_eq!(i.brightness(15 * MIN), 0);
        assert_eq!(i.brightness(15 * MIN + 300), 255);
        assert!(i.lit(15 * MIN));
    }

    #[test]
    fn attention_wakes_ordinary_news_does_not() {
        let mut i = idle();
        i.update(3 * MIN);
        i.news(News::New, 3 * MIN);
        i.hold(3 * MIN);
        assert_eq!(
            i.power(),
            Power::Dimmed,
            "a new calm widget or a countdown do not wake"
        );
        i.news(News::Attention, 4 * MIN);
        assert_eq!(i.power(), Power::Active);
        assert_eq!(i.update(6 * MIN - 1), None);
        // While active, a new widget restarts the count.
        i.news(News::New, 5 * MIN);
        assert_eq!(i.update(7 * MIN - 1), None);
        assert_eq!(i.update(7 * MIN), Some(Power::Dimmed));
    }

    #[test]
    fn zero_means_never() {
        let s = IdleSettings {
            dim_after: 0,
            off_after: 0,
            ..IdleSettings::default()
        };
        let mut i = Idle::new(s, 0);
        assert_eq!(i.update(1000 * MIN), None);
        assert_eq!(i.next_at(0, 16), None);
        let s = IdleSettings {
            dim_after: 0,
            off_after: 10 * MIN,
            ..IdleSettings::default()
        };
        let mut i = Idle::new(s, 0);
        assert_eq!(i.update(5 * MIN), None);
        assert_eq!(i.update(10 * MIN), Some(Power::Off));
    }

    #[test]
    fn new_settings_fade_to_their_level() {
        let mut i = idle();
        i.update(2 * MIN);
        let s = IdleSettings {
            dim: 10,
            off_after: 10 * MIN,
            ..IdleSettings::default()
        };
        i.set(s, 3 * MIN);
        assert_eq!(i.brightness(3 * MIN + 300), 10);
        // Shorter times apply from the last activity.
        let s = IdleSettings {
            off_after: 3 * MIN,
            ..s
        };
        i.set(s, 4 * MIN);
        assert_eq!(i.power(), Power::Off);
    }

    #[test]
    fn waking_from_off_fades_up_once_the_redraw_is_shown() {
        let mut i = idle();
        i.update(11 * MIN);
        assert!(!i.lit(11 * MIN + 300));
        assert!(i.press(12 * MIN));
        // The panel wakes and redraws in the dark for 400 ms (longer than the fade).
        i.shown(12 * MIN + 400);
        assert_eq!(i.brightness(12 * MIN + 400), 0, "the fade starts now");
        assert_eq!(i.brightness(12 * MIN + 550), 128);
        assert_eq!(i.brightness(12 * MIN + 700), 255);
        assert_eq!(i.next_at(12 * MIN + 400, 20), Some(12 * MIN + 420));
        // What it shows can be read once the fade up is over (a question's guard counts from
        // there); a fade down or a lit panel: now.
        assert_eq!(i.visible_from(12 * MIN + 400), 12 * MIN + 700);
        assert_eq!(i.visible_from(12 * MIN + 550), 12 * MIN + 700);
        assert_eq!(i.visible_from(12 * MIN + 900), 12 * MIN + 900);
    }

    #[test]
    fn a_preview_keeps_the_screen_lit_at_full_brightness() {
        let s = IdleSettings {
            bright: 200,
            ..IdleSettings::default()
        };
        let mut i = Idle::new(s, 0);
        i.update(11 * MIN);
        assert!(!i.lit(11 * MIN + 300));
        i.keep_lit(true, 12 * MIN);
        assert!(i.held());
        assert!(i.lit(12 * MIN));
        assert_eq!(i.power(), Power::Active);
        assert_eq!(i.brightness(12 * MIN), 255, "full, not the bright setting");
        assert_eq!(i.next_at(12 * MIN, 20), None);
        // Hours of preview: no dimming.
        assert_eq!(i.update(200 * MIN), None);
        assert_eq!(i.brightness(200 * MIN), 255);
        assert!(!i.press(200 * MIN), "awake: a press is a press");
        // Ended: back to the bright setting, the count from now.
        i.keep_lit(false, 201 * MIN);
        assert!(!i.held());
        assert_eq!(i.brightness(201 * MIN), 255);
        assert_eq!(i.brightness(201 * MIN + 300), 200);
        assert_eq!(i.update(203 * MIN - 1), None);
        assert_eq!(i.update(203 * MIN), Some(Power::Dimmed));
    }

    #[test]
    fn a_fade_asks_for_its_steps() {
        let mut i = idle();
        i.update(2 * MIN);
        assert_eq!(i.next_at(2 * MIN, 16), Some(2 * MIN + 16));
        assert_eq!(i.next_at(2 * MIN + 290, 16), Some(2 * MIN + 300));
    }

    fn scene(panes: &[&str], peek: Option<&str>) -> Scene {
        let p: Vec<String> = panes
            .iter()
            .map(|w| format!(r#"{{"widget":"{w}","size":"half","length":119,"surface":"black"}}"#))
            .collect();
        let peek = peek.map_or(String::new(), |w| {
            format!(
                r#","peek":{{"widget":"{w}","edge":"bottom","size":"strip","length":34,"surface":"white"}}"#
            )
        });
        Scene::parse(&format!(
            r#"{{"profile":"square-240","layout":"stack","panes":[{}]{peek}}}"#,
            p.join(",")
        ))
        .unwrap()
    }

    /// A widget `id` with `status`, a Headline and, with options, a Choice.
    fn widget(id: &str, status: &str, headline: &str, options: &[&str]) -> Widget {
        let opts: Vec<String> = options
            .iter()
            .enumerate()
            .map(|(i, l)| format!(r#"{{"label":"{l}","value":"{i}"}}"#))
            .collect();
        let choice = if options.is_empty() {
            String::new()
        } else {
            format!(
                r#",{{"key":"c","type":"Choice","props":{{"options":[{}]}}}}"#,
                opts.join(",")
            )
        };
        match HubMessage::parse(&format!(
            r#"{{"t":"define","id":"{id}","rev":1,"status":"{status}","elements":[
                {{"key":"h","type":"Headline","props":{{"text":"{headline}"}}}}{choice}]}}"#
        ))
        .unwrap()
        {
            HubMessage::Define(w) => w,
            m => panic!("{m:?}"),
        }
    }

    /// What `scene(panes, peek)` shows with these widgets (an unknown one is calm).
    fn seen_with(panes: &[&str], peek: Option<&str>, ws: &[Widget]) -> Seen {
        seen(&scene(panes, peek), |id| ws.iter().find(|w| w.id == id))
    }

    #[test]
    fn news_between_scenes() {
        let ws = [
            widget("ask", "needs-you", "Deploy?", &["Yes", "No"]),
            widget("done", "notice", "Done", &[]),
            widget("work", "working", "Building", &[]),
        ];
        let a = seen_with(&["work"], None, &ws);
        assert_eq!(news(&a, &a), News::None);
        let b = seen_with(&["work", "cal"], None, &ws);
        assert_eq!(news(&a, &b), News::New);
        let c = seen_with(&["work", "ask"], None, &ws);
        assert_eq!(news(&a, &c), News::Attention);
        assert_eq!(rising(&a, &c), Some("ask"));
        assert_eq!(news(&c, &c), News::None, "still wanting is not news");
        let d = seen_with(&["work"], Some("cal"), &ws);
        assert_eq!(news(&a, &d), News::Attention, "a peek rises");
        assert_eq!(news(&d, &d), News::None);
        // A widget leaving is no news.
        assert_eq!(news(&b, &a), News::None);
        assert_eq!(news(&c, &a), News::None);
    }

    /// The same widget `a` in one pane, defined anew between two scenes.
    fn change(before: Widget, after: Widget) -> News {
        news(
            &seen_with(&["a"], None, &[before]),
            &seen_with(&["a"], None, &[after]),
        )
    }

    #[test]
    fn a_rise_in_urgency_is_attention() {
        let working = widget("a", "working", "Building", &[]);
        let done = widget("a", "notice", "Done", &[]);
        let failed = widget("a", "notice", "Stopped on an error", &[]);
        let asking = widget("a", "needs-you", "Deploy?", &["Yes", "No"]);
        assert_eq!(change(working.clone(), done.clone()), News::Attention);
        assert_eq!(change(working.clone(), failed.clone()), News::Attention);
        assert_eq!(change(working.clone(), asking.clone()), News::Attention);
        // The soak's bug: a done agent starting to ask did not wake a dark screen.
        assert_eq!(change(done.clone(), asking.clone()), News::Attention);
        assert_eq!(change(failed.clone(), asking.clone()), News::Attention);
        // Falling or staying is not news.
        assert_eq!(change(asking.clone(), done.clone()), News::None);
        assert_eq!(change(asking.clone(), working.clone()), News::None);
        assert_eq!(change(done.clone(), done.clone()), News::None);
        assert_eq!(change(done.clone(), failed), News::None, "notice to notice");
        assert_eq!(
            change(asking.clone(), asking.clone()),
            News::None,
            "a repeat"
        );
        // A peek is at least a notice: a done widget peeking is no rise, asking in the peek is.
        let peeked = |w: &Widget| seen_with(&[], Some("a"), core::slice::from_ref(w));
        assert_eq!(news(&peeked(&done), &peeked(&done)), News::None);
        assert_eq!(news(&peeked(&done), &peeked(&asking)), News::Attention);
        assert_eq!(news(&peeked(&working), &peeked(&done)), News::None);
    }

    #[test]
    fn a_new_ask_is_attention_its_answer_is_not() {
        let asking = widget("a", "needs-you", "Deploy?", &["Yes", "No"]);
        // Another question, or other options, while still asking.
        let other = widget("a", "needs-you", "Delete the branch?", &["Yes", "No"]);
        assert_eq!(change(asking.clone(), other.clone()), News::Attention);
        let options = widget("a", "needs-you", "Deploy?", &["Yes", "Later"]);
        assert_eq!(change(asking.clone(), options), News::Attention);
        // Answered (the hub drops the Choice; the question stays): no news.
        let answered = widget("a", "needs-you", "Deploy?", &[]);
        assert_eq!(change(asking.clone(), answered.clone()), News::None);
        // The same question asked again after the answer: a new ask.
        assert_eq!(change(answered, asking.clone()), News::Attention);
        // A second agent asking while the first is unanswered.
        let second = widget("b", "needs-you", "Run the tests?", &["Yes", "No"]);
        let one = seen_with(&["a"], None, core::slice::from_ref(&asking));
        let two = seen_with(&["a", "b"], None, &[asking, second]);
        assert_eq!(rising(&one, &two), Some("b"));
        assert_eq!(news(&two, &two), News::None);
    }

    #[test]
    fn a_countdown_under_a_minute_is_soon() {
        const AT: &str = "2026-12-04T09:20:00Z";
        let at = crate::time::parse_timestamp(AT).unwrap();
        let w = match HubMessage::parse(&format!(
            r#"{{"t":"define","id":"t","rev":1,"status":"working","elements":[
                {{"key":"v","type":"Value","props":{{"text":{{"$countdown":"{AT}"}}}}}}]}}"#
        ))
        .unwrap()
        {
            HubMessage::Define(w) => w,
            m => panic!("{m:?}"),
        };
        assert!(countdown_soon(&w, at - 30_000));
        assert!(countdown_soon(&w, at - 60_000));
        assert!(!countdown_soon(&w, at - 61_000));
        assert!(!countdown_soon(&w, at + 1_000), "over: not soon");
    }
}
