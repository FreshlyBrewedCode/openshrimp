//! Press, hold and long press: one clock for every press (#69, the design's
//! `control-centre.md`, "Every press has one clock"). The firmware feeds it button edges and the
//! time; it says what a press does and what the screen shows meanwhile.
//!
//! | Held for                 | Middle                                            | Left or right, where a hold means something   |
//! | ------------------------ | ------------------------------------------------- | --------------------------------------------- |
//! | under 0.3 s              | nothing shows; the release is a short press       | the same                                      |
//! | from 0.3 s               | the hold mark; a release now does nothing         | the same, and the option fills                |
//! | 0.8 s                    |                                                   | it acts ([`Act::Long`]), the button still down; a put-away hold is armed, it acts on the release; on an even split the shelf opens ([`Act::Shelf`]) |
//! | `hold_tiles` (0.8 s)     | the tiles open or close ([`Act::Tiles`])          |                                               |
//! | twice that (1.6 s)       | "Keep holding to power off" ([`Act::KeepHolding`]) | left, the ladder's second step: the shelf opens ([`Act::Shelf`]), the release then does nothing |
//! | 0.75·T, at most T − 1.5 s | "Off", decided ([`Act::Off`])                    |                                               |
//! | T − 0.3 s                | the power goes ([`Act::PowerOff`])                |                                               |
//!
//! On the board's 6 s chip: tiles at 0.8 s, "Keep holding" 1.6 s to 4.5 s, "Off" from 4.5 s
//! for 1.2 s, the power-off at 5.7 s, the chip's own cut at 6 s (#94: "Off" showed 0.7 s
//! before, too short to read; the tiles opened at 1 s, "a bit long").
//!
//! A hold of left or right is one of two kinds ([`Hold`]): an answer (a question's option, the
//! device's own questions) acts at 0.8 s with the button still down, its guard; putting away
//! the widget you look at (left: "Dismiss" or "Hide", round 9, #251) is the first step of a
//! ladder and acts when the button goes up after 0.8 s. From 0.8 s it is armed: the ring is
//! whole, the word stays, and letting go acts; letting go before does nothing, as before. With
//! something on the shelf the hold is the whole ladder ([`Hold::Ladder`], #252): from 0.8 s the
//! ring runs a second time (the word stays the first step's, and letting go still does it), and
//! at 1.6 s ([`SHELF_MS`]) the shelf opens with the button still down. Where nothing is looked
//! at (an even split) a hold of left opens the shelf at 0.8 s ([`Hold::Shelf`]).
//!
//! T is the power chip's own power-key hold time (read at boot). Where a hold on left or right
//! means nothing, nothing shows and the release is a short press however long it took. A press
//! that woke a dimmed or dark screen only wakes: released early it does nothing; the middle
//! button's hold counts on with the same steps (left and right do nothing more). While one
//! button is down the others are ignored, but a second button going down cancels the first
//! while nothing has acted yet (its release does nothing: two buttons at once are no answer;
//! the review of round 8). [`Presses::began`] says when the short press just released began.

use crate::buttons::Button;
use crate::time::Ms;

/// From here a hold shows (the mark), and a release is no short press any more.
pub const MARK_MS: Ms = 300;
/// Left or right act here, where a hold means something.
pub const SIDE_MS: Ms = 800;
/// The ladder's second step (#252): the shelf opens here, twice the first.
pub const SHELF_MS: Ms = 2 * SIDE_MS;
/// The middle button opens (or closes) the tiles here by default (`tune hold_tiles`).
pub const TILES_MS: Ms = 800;
/// The range `hold_tiles` is clamped to.
pub const TILES_MIN_MS: Ms = 500;
pub const TILES_MAX_MS: Ms = 1500;
/// "Off" shows from this part of T (the rest of the hold reads "Off")...
pub const OFF_AT_PERMILLE: Ms = 750;
/// ...and for at least this long before the power-off, so it reads.
pub const OFF_SHOWS_MS: Ms = 1200;
/// The firmware switches the power off this long before T.
pub const CUT_BEFORE_MS: Ms = 300;
/// "Keep holding" shows at least this long before "Off".
pub const KEEP_SHOWS_MIN_MS: Ms = 500;
/// The shortest T the steps fit in.
pub const POWER_KEY_MIN_MS: Ms = 4000;

/// What a hold of left or right means on what is looked at when it goes down.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hold {
    /// Nothing: no mark, and any release is a short press.
    No,
    /// An answer: [`Act::Long`] at [`SIDE_MS`], the button still down (a question's option, the
    /// device's own questions; the hold is their guard).
    Now,
    /// Putting away the widget looked at (round 9): armed at [`SIDE_MS`], [`Act::Long`] when the
    /// button goes up after that; let go before, nothing.
    Release,
    /// The whole ladder (#252): [`Hold::Release`], and at [`SHELF_MS`] [`Act::Shelf`] with the
    /// button still down (the release then does nothing). Where something is on the shelf.
    Ladder,
    /// Nothing looked at, something on the shelf (#252): [`Act::Shelf`] at [`SIDE_MS`], the
    /// button still down.
    Shelf,
}

impl From<bool> for Hold {
    /// `true`: a hold answers ([`Hold::Now`]), as every hold did before the ladder.
    fn from(acts: bool) -> Hold {
        if acts {
            Hold::Now
        } else {
            Hold::No
        }
    }
}

/// What a press does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Act {
    /// A short press: navigation, on release.
    Short(Button),
    /// Left or right held to [`SIDE_MS`] where that means something: the first or the second
    /// option of the ask you look at ([`Hold::Now`], while held), or putting away the widget you
    /// look at (left, [`Hold::Release`]: on the release after [`SIDE_MS`]).
    Long(Button),
    /// Open the shelf (#252): left held to [`SHELF_MS`] ([`Hold::Ladder`]) or to [`SIDE_MS`]
    /// ([`Hold::Shelf`]), the button still down.
    Shelf,
    /// The middle button held to `hold_tiles` ([`TILES_MS`]): the tiles open, or close if open.
    Tiles,
    /// Held to twice that: "Keep holding to power off".
    KeepHolding,
    /// Let go during "Keep holding": back to the tiles, nothing is switched off.
    StayOn,
    /// 0.75·T (at least 1.2 s before the power-off): "Off" shows; letting go no longer stops
    /// it.
    Off,
    /// T − 0.3 s: switch the power off.
    PowerOff,
}

/// Where a middle hold is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    Pressed,
    Mark,
    Tiles,
    Keep,
    Off,
}

/// What the screen shows of a press under way.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub button: Button,
    /// The hold mark under the held button, and how far its ring has closed (0…1).
    pub mark: Option<f32>,
    /// Left or right: how far the picked option has filled (0…1).
    pub fill: Option<f32>,
    /// "Keep holding": how far its bar has run (0…1).
    pub keep: Option<f32>,
    /// "Off" shows.
    pub off: bool,
    /// The ring runs towards the shelf (#252): the ladder's second run, or a hold that opens it
    /// at once. The mark then carries the shelf's glyph; the word stays what a release does.
    pub shelf: bool,
}

#[derive(Clone, Copy, Debug)]
struct Held {
    button: Button,
    at: Ms,
    /// Left or right: what a hold means here.
    hold: Hold,
    /// The press woke the screen.
    woke: bool,
    stage: Stage,
    /// Left or right acted.
    fired: bool,
    /// Let go (after "Off": the power-off still comes).
    up: bool,
    /// Cancelled while held ([`Presses::void`]): it does nothing more, and its release nothing.
    void: bool,
    /// Another button went down before anything acted: its release does nothing.
    cancelled: bool,
}

/// The press under way, if any.
#[derive(Clone, Debug)]
pub struct Presses {
    /// T: the power chip's power-key hold time.
    power_key_ms: Ms,
    /// When the middle hold opens the tiles (`hold_tiles`).
    tiles_ms: Ms,
    held: Option<Held>,
    /// The last short press released: its button and when it went down.
    last: Option<(Button, Ms)>,
}

impl Presses {
    /// `power_key_ms`: T, at least [`POWER_KEY_MIN_MS`]; `tiles_ms`: when the tiles open
    /// (`tune hold_tiles`, [`TILES_MIN_MS`] to [`TILES_MAX_MS`]).
    pub fn new(power_key_ms: Ms, tiles_ms: Ms) -> Presses {
        Presses {
            power_key_ms: power_key_ms.max(POWER_KEY_MIN_MS),
            tiles_ms: tiles_ms.clamp(TILES_MIN_MS, TILES_MAX_MS),
            held: None,
            last: None,
        }
    }

    pub fn power_key_ms(&self) -> Ms {
        self.power_key_ms
    }

    /// When the tiles open.
    pub fn tiles_at(&self) -> Ms {
        self.tiles_ms
    }

    /// A new `hold_tiles` (a press under way keeps its steps' places in time).
    pub fn set_tiles_ms(&mut self, ms: Ms) {
        self.tiles_ms = ms.clamp(TILES_MIN_MS, TILES_MAX_MS);
    }

    /// When "Keep holding to power off" shows: twice the tiles' time, and at least
    /// [`KEEP_SHOWS_MIN_MS`] before "Off".
    pub fn keep_at(&self) -> Ms {
        (2 * self.tiles_ms).min(self.off_at() - KEEP_SHOWS_MIN_MS)
    }

    /// When "Off" shows: at 0.75·T, but at least [`OFF_SHOWS_MS`] before the power-off.
    pub fn off_at(&self) -> Ms {
        (self.power_key_ms * OFF_AT_PERMILLE / 1000).min(self.cut_at() - OFF_SHOWS_MS)
    }

    /// When the power goes.
    pub fn cut_at(&self) -> Ms {
        self.power_key_ms - CUT_BEFORE_MS
    }

    /// Whether a press is under way (down, or decided and waiting for the power-off).
    pub fn busy(&self) -> bool {
        self.held.is_some()
    }

    /// A button went down at `at`. `hold`: for left and right, what a hold means on what is
    /// looked at now (`true`: an answer, [`Hold::Now`]). `woke`: this press woke the screen.
    /// False if ignored (another button is down).
    pub fn down(&mut self, b: Button, at: Ms, hold: impl Into<Hold>, woke: bool) -> bool {
        let hold = hold.into();
        if let Some(h) = self.held.as_mut() {
            // A second button: the first is cancelled while nothing has acted yet.
            if h.button != b && !h.fired && matches!(h.stage, Stage::Pressed | Stage::Mark) {
                h.cancelled = true;
            }
            return false;
        }
        self.held = Some(Held {
            button: b,
            at,
            hold: if woke || b == Button::Middle {
                Hold::No
            } else {
                hold
            },
            woke,
            stage: Stage::Pressed,
            fired: false,
            up: false,
            void: false,
            cancelled: false,
        });
        true
    }

    /// Cancel the press under way: no more acts, nothing on its release, nothing on screen; it
    /// still counts as down, so other buttons stay ignored until it goes up. A middle hold past
    /// "Off" is decided and keeps its power-off. For the trust question
    /// (`crate::control::Control::button_down`): a second button during a hold ends that hold
    /// with no answer.
    pub fn void(&mut self) {
        if let Some(h) = self.held.as_mut().filter(|h| h.stage != Stage::Off) {
            h.void = true;
        }
    }

    /// When the short press of `b` just released began (its button went down), if it was the
    /// last one: the overlay's questions take an answer only from a press that began once they
    /// were on screen.
    pub fn began(&self, b: Button) -> Option<Ms> {
        self.last.filter(|(l, _)| *l == b).map(|(_, at)| at)
    }

    /// A button went up at `at`.
    pub fn up(&mut self, b: Button, at: Ms) -> Option<Act> {
        let h = self.held.as_mut().filter(|h| h.button == b && !h.up)?;
        if h.void || h.cancelled {
            self.held = None;
            return None;
        }
        let held = at - h.at;
        let began = h.at;
        let act = self.release(b, held);
        if let Some(Act::Short(_)) = act {
            self.last = Some((b, began));
        }
        act
    }

    fn release(&mut self, b: Button, held: Ms) -> Option<Act> {
        let h = self.held.as_mut()?;
        if b == Button::Middle {
            let act = match h.stage {
                Stage::Pressed if held < MARK_MS && !h.woke => Some(Act::Short(b)),
                Stage::Keep => Some(Act::StayOn),
                Stage::Off => {
                    // Decided: the power-off still comes.
                    h.up = true;
                    return None;
                }
                _ => None,
            };
            self.held = None;
            return act;
        }
        let act = if h.woke || h.fired {
            None
        } else if h.hold == Hold::No || held < MARK_MS {
            Some(Act::Short(b))
        } else if matches!(h.hold, Hold::Release | Hold::Ladder) && held >= SIDE_MS {
            Some(Act::Long(b)) // armed: the release puts away
        } else {
            None // let go before it acted: the fill drains, nothing happens
        };
        self.held = None;
        act
    }

    /// What is due at `now`: one act per call (call again until None).
    pub fn poll(&mut self, now: Ms) -> Option<Act> {
        let (tiles_at, keep_at) = (self.tiles_at(), self.keep_at());
        let (off_at, cut_at) = (self.off_at(), self.cut_at());
        let h = self.held.as_mut().filter(|h| !h.void)?;
        if h.cancelled {
            return None;
        }
        let t = now - h.at;
        if h.button != Button::Middle {
            let due = match h.hold {
                Hold::Now if t >= SIDE_MS => Some(Act::Long(h.button)),
                Hold::Shelf if t >= SIDE_MS => Some(Act::Shelf),
                Hold::Ladder if t >= SHELF_MS => Some(Act::Shelf),
                _ => None,
            };
            if h.fired || due.is_none() {
                return None;
            }
            h.fired = true;
            return due;
        }
        let (next, act) = match h.stage {
            Stage::Pressed if t >= MARK_MS => (Stage::Mark, None),
            Stage::Mark if t >= tiles_at => (Stage::Tiles, Some(Act::Tiles)),
            Stage::Tiles if t >= keep_at => (Stage::Keep, Some(Act::KeepHolding)),
            Stage::Keep if t >= off_at => (Stage::Off, Some(Act::Off)),
            Stage::Off if t >= cut_at => {
                self.held = None;
                return Some(Act::PowerOff);
            }
            _ => return None,
        };
        h.stage = next;
        if act.is_none() {
            return self.poll(now);
        }
        act
    }

    /// When the next step is due, or the next frame while something on screen grows (every
    /// `frame` ms).
    pub fn next_at(&self, now: Ms, frame: Ms) -> Option<Ms> {
        let h = self.held.as_ref().filter(|h| !h.void)?;
        let step = |t: Ms| h.at + t;
        let at = if h.button != Button::Middle {
            // Armed (the ring whole, the word stays): nothing more until the release.
            let armed = h.hold == Hold::Release && now - h.at >= SIDE_MS;
            if h.hold == Hold::No || h.fired || armed {
                return None;
            }
            if now - h.at < MARK_MS {
                step(MARK_MS)
            } else if now - h.at < SIDE_MS {
                step(SIDE_MS)
            } else {
                step(SHELF_MS) // the ladder's second run
            }
        } else {
            match h.stage {
                Stage::Pressed => step(MARK_MS),
                Stage::Mark => step(self.tiles_at()),
                Stage::Tiles => step(self.keep_at()),
                Stage::Keep => step(self.off_at()),
                Stage::Off => step(self.cut_at()),
            }
        };
        let v = self.view(now);
        let grows = v.is_some_and(|v| {
            v.mark.is_some_and(|m| m < 1.0) || v.fill.is_some() || v.keep.is_some()
        });
        // Frames on the press's own schedule (from when it went down), so a frame's draw time
        // does not stretch the interval.
        let next_frame = h.at + ((now - h.at).max(0) / frame + 1) * frame;
        Some(if grows { at.min(next_frame) } else { at })
    }

    /// What the screen shows of the press at `now`.
    pub fn view(&self, now: Ms) -> Option<View> {
        let h = self.held.as_ref()?;
        let t = now - h.at;
        let frac = |a: Ms, b: Ms| ((t - a) as f32 / (b - a) as f32).clamp(0.0, 1.0);
        let mut v = View {
            button: h.button,
            mark: None,
            fill: None,
            keep: None,
            off: false,
            shelf: false,
        };
        if h.void {
            return Some(v);
        }
        if h.button != Button::Middle {
            if h.hold != Hold::No && !h.fired && t >= MARK_MS {
                let p = frac(MARK_MS, SIDE_MS);
                // The ladder's ring runs a second time towards the shelf.
                v.mark = Some(if h.hold == Hold::Ladder && t >= SIDE_MS {
                    frac(SIDE_MS, SHELF_MS)
                } else {
                    p
                });
                v.shelf = h.hold == Hold::Shelf || (h.hold == Hold::Ladder && t >= SIDE_MS);
                // An option fills only where the hold answers; a put-away hold shows its word.
                v.fill = (h.hold == Hold::Now).then_some(p);
            }
            return Some(v);
        }
        match h.stage {
            Stage::Pressed => {}
            Stage::Mark | Stage::Tiles => v.mark = Some(frac(MARK_MS, self.tiles_at())),
            Stage::Keep => v.keep = Some(frac(self.keep_at(), self.off_at())),
            Stage::Off => v.off = true,
        }
        Some(v)
    }

    /// Forget the press under way (the screen went away under it).
    pub fn cancel(&mut self) {
        self.held = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;

    /// Every act from `from` to `to`, polled every 5 ms (the button driver's poll).
    fn run(p: &mut Presses, from: Ms, to: Ms) -> Vec<(Ms, Act)> {
        let mut out = Vec::new();
        let mut t = from;
        while t <= to {
            while let Some(a) = p.poll(t) {
                out.push((t, a));
            }
            t += 5;
        }
        out
    }

    #[test]
    fn a_short_press_fires_on_release() {
        for b in [Button::Top, Button::Middle, Button::Bottom] {
            let mut p = Presses::new(6000, TILES_MS);
            assert!(p.down(b, 0, true, false));
            assert!(run(&mut p, 0, 295).is_empty());
            assert_eq!(p.view(200).unwrap().mark, None);
            assert_eq!(p.up(b, 295), Some(Act::Short(b)));
            assert!(!p.busy());
        }
    }

    // `void` (the trust question's second button): a cancelled hold does nothing more and
    // keeps the others ignored until it goes up; a middle hold past "Off" keeps its power-off.
    #[test]
    fn a_void_hold_does_nothing_more() {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Bottom, 0, true, false);
        p.void();
        assert!(run(&mut p, 0, 2000).is_empty());
        assert_eq!(p.next_at(500, 16), None);
        assert!(!p.down(Button::Top, 900, true, false));
        assert_eq!(p.up(Button::Bottom, 2000), None);
        assert!(!p.busy());
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Middle, 0, false, false);
        p.void();
        assert!(run(&mut p, 0, 6000).is_empty());
        assert_eq!(p.up(Button::Middle, 6000), None);
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Middle, 0, false, false);
        assert_eq!(run(&mut p, 0, 4500).last(), Some(&(4500, Act::Off)));
        p.void();
        assert_eq!(run(&mut p, 4505, 6000), [(5700, Act::PowerOff)]);
    }

    #[test]
    fn the_middle_hold_runs_the_whole_clock_on_a_6_s_chip() {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Middle, 1000, false, false);
        let acts = run(&mut p, 1000, 8000);
        // Tiles at 0.8 s, "Keep holding" at 1.6 s, "Off" at 0.75 T (4.5 s) for 1.2 s, the
        // power-off at T − 0.3 s, before the chip's own cut at T.
        assert_eq!(
            acts,
            [
                (1800, Act::Tiles),
                (2600, Act::KeepHolding),
                (5500, Act::Off),
                (6700, Act::PowerOff)
            ]
        );
        assert!(!p.busy());
    }

    #[test]
    fn hold_tiles_moves_the_tiles_and_keep_holding_with_it() {
        for (tiles, keep) in [(500, 1000), (800, 1600), (1000, 2000), (1500, 3000)] {
            let p = Presses::new(6000, tiles);
            assert_eq!(
                (p.tiles_at(), p.keep_at()),
                (tiles, keep),
                "hold_tiles={tiles}"
            );
            assert_eq!((p.off_at(), p.cut_at()), (4500, 5700));
        }
        // Clamped to its range; a new value counts from the next press on.
        let mut p = Presses::new(6000, 100);
        assert_eq!(p.tiles_at(), TILES_MIN_MS);
        p.set_tiles_ms(9000);
        assert_eq!(p.tiles_at(), TILES_MAX_MS);
        p.set_tiles_ms(1000);
        p.down(Button::Middle, 0, false, false);
        assert_eq!(
            run(&mut p, 0, 2100),
            [(1000, Act::Tiles), (2000, Act::KeepHolding)]
        );
    }

    #[test]
    fn off_reads_for_at_least_1_2_s_on_every_chip() {
        let mut p = Presses::new(4000, TILES_MS);
        p.down(Button::Middle, 0, false, false);
        let acts = run(&mut p, 0, 5000);
        // A 4 s chip: 0.75 T would leave "Off" 0.7 s, so it comes at T − 1.5 s.
        assert_eq!(
            acts,
            [
                (800, Act::Tiles),
                (1600, Act::KeepHolding),
                (2500, Act::Off),
                (3700, Act::PowerOff)
            ]
        );
        // A shorter T is taken as the shortest the steps fit in.
        assert_eq!(
            Presses::new(2000, TILES_MS).power_key_ms(),
            POWER_KEY_MIN_MS
        );
        for (t, off) in [(6000, 4500), (8000, 6000), (10_000, 7500)] {
            let p = Presses::new(t, TILES_MS);
            assert_eq!((p.off_at(), p.cut_at()), (off, t - 300), "T={t}");
        }
        // Every T and hold_tiles: the steps in order, "Keep holding" and "Off" long enough,
        // the power-off before the chip's cut.
        for t in [4000, 6000, 8000, 10_000] {
            for tiles in [TILES_MIN_MS, TILES_MS, TILES_MAX_MS] {
                let p = Presses::new(t, tiles);
                assert!(
                    MARK_MS < p.tiles_at() && p.tiles_at() < p.keep_at(),
                    "T={t} {tiles}"
                );
                assert!(
                    p.off_at() - p.keep_at() >= KEEP_SHOWS_MIN_MS,
                    "T={t} {tiles}"
                );
                assert!(p.cut_at() - p.off_at() >= OFF_SHOWS_MS, "T={t} {tiles}");
                assert!(p.cut_at() < t);
            }
        }
    }

    #[test]
    fn letting_go_of_the_middle_button_at_each_stage() {
        // (let go at, acts on the way, the release's act)
        let cases: [(Ms, &[Act], Option<Act>); 5] = [
            (250, &[], Some(Act::Short(Button::Middle))),
            (700, &[], None),
            (1200, &[Act::Tiles], None),
            (3500, &[Act::Tiles, Act::KeepHolding], Some(Act::StayOn)),
            (5200, &[Act::Tiles, Act::KeepHolding, Act::Off], None),
        ];
        for (up, way, release) in cases {
            let mut p = Presses::new(6000, TILES_MS);
            p.down(Button::Middle, 0, false, false);
            let acts: Vec<Act> = run(&mut p, 0, up).into_iter().map(|(_, a)| a).collect();
            assert_eq!(acts, way, "let go at {up}");
            assert_eq!(p.up(Button::Middle, up), release, "let go at {up}");
        }
        // After "Off" letting go does not stop it.
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Middle, 0, false, false);
        run(&mut p, 0, 5200);
        assert_eq!(p.up(Button::Middle, 5200), None);
        assert!(p.busy());
        assert_eq!(run(&mut p, 5205, 6000), [(5700, Act::PowerOff)]);
    }

    #[test]
    fn the_mark_closes_from_0_3_to_0_8_s_then_stays_whole() {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Middle, 0, false, false);
        run(&mut p, 0, 550);
        assert_eq!(p.view(550).unwrap().mark, Some(0.5));
        run(&mut p, 550, 1200);
        assert_eq!(p.view(1200).unwrap().mark, Some(1.0));
        // "Keep holding" runs from 1.6 s to 4.5 s.
        run(&mut p, 1200, 3050);
        let v = p.view(3050).unwrap();
        assert_eq!((v.mark, v.keep), (None, Some(0.5)));
        run(&mut p, 3050, 4600);
        assert!(p.view(4600).unwrap().off);
    }

    #[test]
    fn left_and_right_act_at_0_8_s_where_a_hold_means_something() {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Bottom, 0, true, false);
        assert_eq!(p.view(550).unwrap().fill, Some(0.5));
        assert_eq!(run(&mut p, 0, 2000), [(800, Act::Long(Button::Bottom))]);
        assert_eq!(p.view(900).unwrap().fill, None);
        assert_eq!(p.up(Button::Bottom, 2000), None);
        // Let go before 0.8 s: the fill drains, nothing happens.
        p.down(Button::Top, 0, true, false);
        run(&mut p, 0, 600);
        assert_eq!(p.up(Button::Top, 600), None);
        // Where a hold means nothing, any release is a short press and nothing shows.
        p.down(Button::Top, 0, false, false);
        assert!(run(&mut p, 0, 3000).is_empty());
        assert_eq!(p.view(2000).unwrap().mark, None);
        assert_eq!(p.up(Button::Top, 3000), Some(Act::Short(Button::Top)));
    }

    #[test]
    fn a_put_away_hold_is_armed_at_0_8_s_and_acts_on_the_release() {
        // Held past 0.8 s: nothing while held (the ring whole, no wake-ups), the release acts.
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Top, 0, Hold::Release, false);
        assert_eq!(p.view(200).unwrap().mark, None);
        let v = p.view(550).unwrap();
        assert_eq!(
            (v.mark, v.fill),
            (Some(0.5), None),
            "a word, no option fill"
        );
        assert!(run(&mut p, 0, 3000).is_empty());
        assert_eq!(
            p.view(3000).unwrap().mark,
            Some(1.0),
            "armed: the ring stays whole"
        );
        assert_eq!(
            p.next_at(900, 33),
            None,
            "armed: nothing grows until the release"
        );
        assert_eq!(p.up(Button::Top, 3000), Some(Act::Long(Button::Top)));
        assert!(!p.busy());
        // At 0.8 s exactly it is armed.
        p.down(Button::Top, 0, Hold::Release, false);
        assert_eq!(p.up(Button::Top, SIDE_MS), Some(Act::Long(Button::Top)));
        // Let go before 0.8 s: nothing; before 0.3 s: a short press, as everywhere.
        for (up, act) in [
            (799, None),
            (300, None),
            (299, Some(Act::Short(Button::Top))),
        ] {
            p.down(Button::Top, 0, Hold::Release, false);
            assert!(run(&mut p, 0, up).is_empty());
            assert_eq!(p.up(Button::Top, up), act, "let go at {up}");
        }
        // Frames while the ring closes, then none.
        p.down(Button::Top, 0, Hold::Release, false);
        assert_eq!(p.next_at(10, 33), Some(300));
        assert_eq!(p.next_at(310, 33), Some(330));
        assert_eq!(p.next_at(780, 33), Some(792));
        assert_eq!(p.next_at(795, 33), Some(SIDE_MS));
        p.cancel();
        // A press that woke the screen only wakes, a put-away hold too.
        p.down(Button::Top, 0, Hold::Release, true);
        assert_eq!(p.up(Button::Top, 2000), None);
        // A second button before the release: no put-away (two buttons at once are no answer).
        p.down(Button::Top, 0, Hold::Release, false);
        assert!(!p.down(Button::Bottom, 500, true, false));
        assert_eq!(p.up(Button::Top, 1500), None);
    }

    #[test]
    fn a_hold_that_answers_still_acts_while_held() {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Top, 0, Hold::Now, false);
        assert_eq!(p.view(550).unwrap().fill, Some(0.5));
        assert_eq!(run(&mut p, 0, 900), [(SIDE_MS, Act::Long(Button::Top))]);
        assert_eq!(
            p.up(Button::Top, 900),
            None,
            "the release after it acted: nothing"
        );
        assert_eq!(Hold::from(true), Hold::Now);
        assert_eq!(Hold::from(false), Hold::No);
    }

    #[test]
    fn the_ladder_opens_the_shelf_at_1_6_s_while_held() {
        // Held on: the ring closes, runs a second time, and the shelf opens at 1.6 s.
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Top, 0, Hold::Ladder, false);
        assert_eq!(p.view(550).unwrap().mark, Some(0.5));
        assert_eq!(p.view(550).unwrap().fill, None);
        assert!(
            !p.view(799).unwrap().shelf,
            "the first run: what putting away does"
        );
        assert_eq!(p.view(1200).unwrap().mark, Some(0.5), "the second run");
        assert!(
            p.view(800).unwrap().shelf,
            "the second run: towards the shelf"
        );
        assert_eq!(p.next_at(900, 33), Some(924), "frames while it runs");
        assert_eq!(run(&mut p, 0, 2000), [(SHELF_MS, Act::Shelf)]);
        assert_eq!(p.view(2000).unwrap().mark, None);
        assert_eq!(p.next_at(2000, 33), None);
        assert_eq!(p.up(Button::Top, 2000), None, "the release after: nothing");
        // Let go between the steps: the first step (put away), as a put-away hold.
        for (up, act) in [
            (1599, Some(Act::Long(Button::Top))),
            (800, Some(Act::Long(Button::Top))),
            (799, None),
            (299, Some(Act::Short(Button::Top))),
        ] {
            p.down(Button::Top, 0, Hold::Ladder, false);
            assert!(run(&mut p, 0, up).is_empty(), "let go at {up}");
            assert_eq!(p.up(Button::Top, up), act, "let go at {up}");
        }
    }

    #[test]
    fn on_an_even_split_the_hold_opens_the_shelf_at_0_8_s() {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Top, 0, Hold::Shelf, false);
        let v = p.view(550).unwrap();
        assert_eq!((v.mark, v.fill, v.shelf), (Some(0.5), None, true));
        assert_eq!(run(&mut p, 0, 1200), [(SIDE_MS, Act::Shelf)]);
        assert_eq!(p.up(Button::Top, 1200), None);
        p.down(Button::Top, 0, Hold::Shelf, false);
        assert_eq!(p.up(Button::Top, 700), None);
    }

    #[test]
    fn a_press_that_woke_the_screen_only_wakes() {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Bottom, 0, true, true);
        assert!(run(&mut p, 0, 1500).is_empty());
        assert_eq!(p.up(Button::Bottom, 1500), None);
        p.down(Button::Middle, 0, false, true);
        assert_eq!(p.up(Button::Middle, 100), None);
        // The middle hold counts on from a dark screen.
        p.down(Button::Middle, 0, false, true);
        assert_eq!(run(&mut p, 0, 1200), [(800, Act::Tiles)]);
    }

    #[test]
    fn a_second_button_cancels_the_first_while_nothing_has_acted() {
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Middle, 0, false, false);
        assert!(!p.down(Button::Top, 100, true, false));
        assert_eq!(p.up(Button::Top, 200), None);
        assert_eq!(
            p.up(Button::Middle, 250),
            None,
            "two buttons at once: no press"
        );
        // Nor does the cancelled hold count on.
        p.down(Button::Middle, 1000, false, false);
        p.down(Button::Bottom, 1100, true, false);
        assert_eq!(p.poll(1000 + TILES_MS + 10), None);
        assert_eq!(p.up(Button::Middle, 3000), None);
        // A hold that acted already is not undone (the tiles opened).
        p.down(Button::Middle, 5000, false, false);
        assert_eq!(p.poll(5000 + TILES_MS), Some(Act::Tiles));
        p.down(Button::Top, 5000 + TILES_MS + 10, true, false);
        assert!(p.busy());
    }

    #[test]
    fn a_short_press_says_when_it_began() {
        let mut p = Presses::new(6000, TILES_MS);
        assert_eq!(p.began(Button::Bottom), None);
        p.down(Button::Bottom, 400, false, false);
        assert_eq!(p.up(Button::Bottom, 520), Some(Act::Short(Button::Bottom)));
        assert_eq!(p.began(Button::Bottom), Some(400));
        assert_eq!(p.began(Button::Top), None);
    }

    #[test]
    fn next_at_steps_and_frames() {
        let mut p = Presses::new(6000, TILES_MS);
        assert_eq!(p.next_at(0, 33), None);
        p.down(Button::Middle, 0, false, false);
        assert_eq!(p.next_at(0, 33), Some(300));
        run(&mut p, 0, 400);
        assert_eq!(p.next_at(400, 33), Some(429));
        assert_eq!(p.next_at(410, 33), Some(429));
        run(&mut p, 400, 1100);
        // The mark is whole: nothing grows until "Keep holding".
        assert_eq!(p.next_at(1100, 33), Some(1600));
        // Left or right where a hold means something: the mark at 0.3 s, then frames.
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Top, 0, true, false);
        assert_eq!(p.next_at(10, 33), Some(300));
        assert_eq!(p.next_at(310, 33), Some(330));
        // Where it means nothing: no wake-ups at all.
        let mut p = Presses::new(6000, TILES_MS);
        p.down(Button::Top, 0, false, false);
        assert_eq!(p.next_at(10, 33), None);
    }
}
