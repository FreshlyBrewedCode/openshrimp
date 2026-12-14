//! Who holds the screen when more than one thing wants it (ADR 0015 and design round 8): the one
//! place for the order ([`Layer::ORDER`]) and for whether the shrimp overlay can be seen
//! ([`cover`]).
//!
//! **The order, highest first:** safe mode's card, an update under way ("Updating", "Restarting"),
//! an overlay approval (something waits on it, with a time limit), the trust question (the
//! control centre's "Trust firmware key … from <hub>?", which waits for its answer however long),
//! "Your hub is older …" and "Downgrade to <version>?" (the lifeline's screens), the rest
//! of the overlay (listening, thinking, a reply, an error), "Went back" and "Stopped" (design
//! round 10, moment 4: what became of an update, until a press), the question "Update?" (design
//! round 10: anything else gets past it, and it returns when the shrimp is idle), the hub's
//! scene. One higher up takes the screen; the
//! ones under it wait: the overlay is covered ([`Cover`]: it takes no input, starts no listen,
//! ends its listen and pauses its clock), a question of the device's own closes unanswered and
//! comes back (`control::Control::give_way`). A question of the device's own opens only while
//! the overlay is closed, so it never cuts into a conversation; once up it holds the screen
//! against the rest of the overlay, which waits covered.
//!
//! **Not in the order:** the person's own screens (the control centre they opened, the hold's
//! "Keep holding" and "Off", a preview) and a dark panel cover the overlay while they last, and
//! the splash's cards (the boot, joining Wi-Fi, connecting, no hub, pairing, the hand-over) stand
//! in for the hub's scene when there is none: the overlay is not drawn over any of them, so they
//! cover it too.

use crate::splash::Card;

/// What may want the screen, highest first ([`Layer::ORDER`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layer {
    /// Safe mode's card (#105): for the whole boot.
    Safe,
    /// An update under way (ADR 0015): "Updating N %", then "Restarting".
    Updating,
    /// An overlay approval: the brain or the hub waits on its Yes or No, with a time limit.
    Approval,
    /// The trust question ([`crate::control::Page::Trust`]): it never expires, so it gives way to
    /// an approval ([`crate::control::Control::give_way`]) and comes back when the overlay closes.
    Trust,
    /// "Your hub is older …" and the question after it ([`crate::control::Page::Older`],
    /// [`crate::control::Page::GoBack`]): they give way like the trust question.
    Older,
    /// The rest of the overlay: listening, thinking, a reply, an error.
    Talk,
    /// "Went back" and "Stopped" (design round 10, moment 4; [`crate::update::after`]): what
    /// became of an update, until a press. Everything above hides it (it shows again after);
    /// "Update?" waits until it is gone.
    After,
    /// The question "Update?" and its "Plug me in" (design round 10, moment 1;
    /// [`crate::update::ask`]): it opens only when nothing above wants the screen and nothing
    /// was pressed for a minute, gives way to everything above (closed unanswered, it returns
    /// when the shrimp is calm again) and stands over the hub's scene.
    Question,
    /// The hub's scene (its widgets).
    Widgets,
}

impl Layer {
    /// The order: the first that wants the screen takes it.
    pub const ORDER: [Layer; 9] = [
        Layer::Safe,
        Layer::Updating,
        Layer::Approval,
        Layer::Trust,
        Layer::Older,
        Layer::Talk,
        Layer::After,
        Layer::Question,
        Layer::Widgets,
    ];

    /// Its name in logs and in the shared vectors.
    pub fn name(self) -> &'static str {
        match self {
            Layer::Safe => "safe",
            Layer::Updating => "updating",
            Layer::Approval => "approval",
            Layer::Trust => "trust",
            Layer::Older => "older",
            Layer::Talk => "talk",
            Layer::After => "after",
            Layer::Question => "question",
            Layer::Widgets => "widgets",
        }
    }
}

/// Which of the layers that want the screen takes it: the first in [`Layer::ORDER`].
pub fn first(wanted: &[Layer]) -> Option<Layer> {
    Layer::ORDER.into_iter().find(|l| wanted.contains(l))
}

/// Who takes a press, a hold or a touch this round ([`takes`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Takes {
    /// The control centre: its tiles, its pages, its questions (the trust question).
    Control,
    /// The shrimp overlay.
    Overlay,
    /// The hub's scene (or the splash's own screens, which the caller routes).
    Scene,
}

/// Who takes the person's input: the control centre whenever it is open (its pages and its
/// questions cover the overlay, which waits under them), else the overlay while it is open,
/// else the scene. One rule for a press, a hold's set-up and a touch, so a question of the
/// device's own up over an open overlay takes its Yes (the review of the OTA stack).
pub fn takes(control_open: bool, overlay_open: bool) -> Takes {
    if control_open {
        Takes::Control
    } else if overlay_open {
        Takes::Overlay
    } else {
        Takes::Scene
    }
}

/// A card that stands above an approval ([`Layer::Safe`], [`Layer::Updating`]: the progress,
/// "Checking", "Restarting"): an approval that
/// comes while it shows cannot be shown until it goes, and the hub is told so.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Above {
    /// Safe mode's card.
    Safe,
    /// An update under way.
    Update,
}

impl Above {
    /// Its word on the wire (`talk` `unshown`'s `why`).
    pub fn name(self) -> &'static str {
        match self {
            Above::Safe => "safe",
            Above::Update => "update",
        }
    }
}

/// Whether the overlay can be seen this round ([`cover`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Cover {
    /// Drawn (over the hub's scene).
    #[default]
    Seen,
    /// Not drawn: the person's own screen, a dark panel, a splash card. It waits.
    Hidden,
    /// Not drawn: a card above approvals. It waits, and an approval says `unshown` once.
    Above(Above),
}

impl Cover {
    /// Not drawn.
    pub fn covered(self) -> bool {
        self != Cover::Seen
    }

    /// Its name in logs and in the shared vectors.
    pub fn name(self) -> &'static str {
        match self {
            Cover::Seen => "seen",
            Cover::Hidden => "hidden",
            Cover::Above(a) => a.name(),
        }
    }
}

/// What the panel shows this round besides the overlay (the firmware's state, the simulator's).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Panel<'a> {
    /// A card of the splash in place of the hub's scene (the title cards, safe mode, an update).
    pub card: Option<&'a Card>,
    /// A pairing screen of the splash (the code, the QR code, the celebration, the hand-over).
    pub pairing: bool,
    /// The control centre is open: its tiles, its pages, its questions.
    pub control: bool,
    /// The hold's own screens: "Keep holding", "Off", the power-off under way.
    pub hold: bool,
    /// A preview fills the screen.
    pub preview: bool,
    /// The panel is lit (not dark).
    pub lit: bool,
}

/// Whether the overlay can be seen with `p` on the panel: the one place that decides it. The
/// firmware asks every round and tells the overlay ([`crate::overlay::Overlay::cover`]).
pub fn cover(p: &Panel) -> Cover {
    match p.card {
        Some(Card::Safe { .. }) => return Cover::Above(Above::Safe),
        Some(Card::Updating(_) | Card::Checking(_) | Card::Restarting { .. }) => {
            return Cover::Above(Above::Update)
        }
        _ => {}
    }
    if p.card.is_some() || p.pairing || p.control || p.hold || p.preview || !p.lit {
        Cover::Hidden
    } else {
        Cover::Seen
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::String;

    fn progress(percent: u8) -> crate::splash::Progress {
        crate::splash::Progress {
            percent,
            from: String::from("0.2.4"),
            to: String::from("0.3.0"),
            under: crate::splash::Under::Plugged,
        }
    }

    fn lit() -> Panel<'static> {
        Panel {
            lit: true,
            ..Panel::default()
        }
    }

    #[test]
    fn the_order_is_written_once() {
        assert_eq!(
            Layer::ORDER.map(Layer::name),
            [
                "safe", "updating", "approval", "trust", "older", "talk", "after", "question",
                "widgets"
            ]
        );
        // Each neighbour outranks the next, whatever else wants the screen too.
        for w in Layer::ORDER.windows(2) {
            assert_eq!(first(&[w[1], w[0]]), Some(w[0]));
            assert_eq!(first(&Layer::ORDER), Some(Layer::Safe));
        }
        assert_eq!(first(&[]), None);
        assert_eq!(first(&[Layer::Widgets, Layer::Talk]), Some(Layer::Talk));
    }

    #[test]
    fn the_overlay_is_seen_only_over_the_hubs_scene_on_a_lit_panel() {
        assert_eq!(cover(&lit()), Cover::Seen);
        // Dark.
        assert_eq!(cover(&Panel::default()), Cover::Hidden);
        for p in [
            Panel {
                control: true,
                ..lit()
            },
            Panel {
                hold: true,
                ..lit()
            },
            Panel {
                preview: true,
                ..lit()
            },
            Panel {
                pairing: true,
                ..lit()
            },
        ] {
            assert_eq!(cover(&p), Cover::Hidden, "{p:?}");
        }
    }

    // The control centre, open over the overlay (the trust question over a reply), takes the
    // input; the overlay takes it only when nothing of the control centre is open.
    #[test]
    fn the_control_centre_takes_input_over_an_open_overlay() {
        assert_eq!(takes(true, true), Takes::Control);
        assert_eq!(takes(true, false), Takes::Control);
        assert_eq!(takes(false, true), Takes::Overlay);
        assert_eq!(takes(false, false), Takes::Scene);
        // It agrees with the cover: what takes the input is what is seen.
        let p = Panel {
            control: true,
            lit: true,
            ..Panel::default()
        };
        assert!(cover(&p).covered());
    }

    // Every card of the splash covers the overlay; safe mode and an update stand above approvals.
    #[test]
    fn every_card_covers_the_overlay() {
        let cards = [
            Card::Boot,
            Card::Wifi,
            Card::Connecting(Some(String::from("studio"))),
            Card::Connected(None),
            Card::NotSetUp,
            Card::ReadyToPair,
            Card::Asleep(None),
            Card::TooOld,
            Card::LowBattery,
            Card::Safe { asked: false },
            Card::Safe { asked: true },
            Card::Question(crate::splash::Ask {
                version: String::from("0.3.0"),
                covers: String::from("this shrimp"),
                fill: None,
                chosen: None,
            }),
            Card::PlugIn {
                to: String::from("0.3.0"),
                percent: Some(34),
            },
            Card::Updating(progress(42)),
            Card::Checking(progress(100)),
            Card::Restarting {
                from: String::from("0.2.4"),
                to: String::from("0.3.0"),
            },
            Card::Connected(Some(String::from("0.3.0"))),
            Card::Told(crate::update::after::Told {
                word: crate::update::after::Word::WentBack,
                line: String::from("0.3.0 lost the hub"),
                short: String::from("It lost the hub"),
                still: String::from("0.2.0"),
            }),
            Card::Older(crate::splash::HubOlder {
                word: String::from("Older hub"),
                line: String::from("Update your hub"),
                versions: String::from("hub 0.2.0 · shrimp 0.3.0"),
                pill: true,
            }),
        ];
        for c in &cards {
            let p = Panel {
                card: Some(c),
                ..lit()
            };
            let want = match c {
                Card::Safe { .. } => Cover::Above(Above::Safe),
                Card::Updating(_) | Card::Checking(_) | Card::Restarting { .. } => {
                    Cover::Above(Above::Update)
                }
                _ => Cover::Hidden,
            };
            assert_eq!(cover(&p), want, "{c:?}");
            assert!(cover(&p).covered());
            // A card above approvals wins over anything else on the panel.
            let p = Panel {
                card: Some(c),
                control: true,
                ..Panel::default()
            };
            assert_eq!(cover(&p), want, "{c:?} over the control centre");
        }
    }
}
