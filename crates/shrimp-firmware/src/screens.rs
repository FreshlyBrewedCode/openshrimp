//! The device's own screens (#68, #132, design round 7: #147). What the device shows while it
//! has no hub, or the hub is not ready for it, is one [`Moment`], drawn by the core's
//! `shrimp_core::splash` (the title card, the pairing screens, the celebration) or, for the
//! version 2 sign-in's refusals the round did not redesign, a plain widget of the catalog
//! (black, the device's icon in the byline, a headline and a detail: [`no_hub`]). While the hub
//! is away after it was there, its last scene stays (time values keep ticking) and a strip at
//! the bottom says "Reconnecting" ([`link`]); after two minutes the sleeping card takes over.
//!
//! [`moment`] is the one mapping from what the device knows to what it shows; `shrimp-render
//! --bin pairing` draws it for every case, as the board does.
//!
//! The widgets' ids start with `~`, which the hub's ids never do (they are the hub's own names).

use shrimp_core::frame::{frame_of, Frame};
use shrimp_core::protocol::{HubMessage, Scene};
use shrimp_core::splash::{code_right, Card, Pair, Qr};
use shrimp_core::widget::Widget;

/// A local widget and the frame that shows it full screen.
pub struct Local {
    pub widget: Widget,
    pub frame: Frame,
}

/// Keeps text from the outside (an error code) to plain characters the fonts have and the JSON
/// below can carry.
fn plain(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | ' ' | '.' | '+'))
        .take(20)
        .collect()
}

/// `head`: the define's version-2 fields after the status (`"kind":"device"`, a mark).
fn widget(id: &str, status: &str, head: &str, elements: &str) -> Widget {
    let define = format!(
        r#"{{"t":"define","id":"{id}","rev":1,"status":"{status}",{head},"elements":[{elements}]}}"#
    );
    let Ok(HubMessage::Define(widget)) = HubMessage::parse(&define) else {
        panic!("screens: the {id} widget does not parse");
    };
    widget
}

fn local(id: &str, status: &str, head: &str, surface: &str, elements: &str) -> Local {
    let widget = widget(id, status, head, elements);
    let scene = format!(
        r#"{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{id}","size":"full","length":240,"surface":"{surface}"}}]}}"#
    );
    let scene = Scene::parse(&scene).expect("screens: scene");
    Local {
        widget,
        frame: frame_of(&scene),
    }
}

/// A pairing code (six ASCII digits). Its `Debug` does not show it: the screen-change and
/// `status` log lines print [`Why`]; only the serial `pair-code` prints the digits.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Code(pub [u8; 6]);

impl std::fmt::Debug for Code {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Code(..)")
    }
}

/// Why there is no hub on screen.
#[derive(Clone, Debug, PartialEq)]
pub enum Why {
    /// No Wi-Fi link (yet, or it dropped).
    Wifi,
    /// Wi-Fi is up, the hub does not answer.
    Hub,
    /// The hub refused us (`error` code).
    Refused(String),
    /// The hub does not know our key (`not-paired`): the key's fingerprint.
    NotPaired(String),
    /// The hub did not accept our signature (`sign-in`): the key's fingerprint.
    SignInFailed(String),
    /// The hub's challenge names another hub than the one we are bound to: we did not sign.
    OtherHub,
    /// Nothing baked in to connect with.
    NotSetUp,
    /// Pairing (version 3): no window open yet; the key's fingerprint.
    Looking(String),
    /// The hub said a window is open: asking it to pair (the code follows).
    Asking,
    /// The code to type on the hub and the hub's name.
    PairCode(Code, String),
    /// The code was typed; the hub's name.
    Checking(String),
    /// Paired with this hub.
    Paired(String),
    /// A wrong code: the try that failed (1…3; the third ends the window).
    PairFailed(u8),
    /// Three wrong codes while looking: a press tries again.
    PairStopped,
    /// The pinned hub did not prove its key; its name.
    CantVerify(String),
    /// A hub without version 3 answered the pinned device.
    TooOld,
}

impl Why {
    /// The hub (or the board itself) refused the sign-in: stays on screen while the board keeps
    /// trying, and does not wait for the grace after a drop.
    pub fn refused(&self) -> bool {
        !matches!(self, Why::Wifi | Why::Hub | Why::NotSetUp)
    }
}

/// What the screen shows while there is no hub's scene (#147).
#[derive(Clone, Debug, PartialEq)]
pub enum Moment {
    /// The title card.
    Card(Card),
    /// A pairing screen (the celebration included).
    Pair(Pair),
    /// A plain widget for a refusal of the version 2 sign-in ([`no_hub`]).
    Plain(Why),
}

/// What [`moment`] needs besides [`Why`].
#[derive(Clone, Debug, Default)]
pub struct Ctx<'a> {
    /// The pinned hub's name ("Connecting to studio").
    pub hub: Option<&'a str>,
    /// Wrong codes in a row so far (the code's byline: "2 of 3").
    pub failures: u8,
    /// The QR code of this pairing session's address, and whether it shows alone, larger.
    pub qr: Option<&'a Qr>,
    pub large: bool,
    /// No hub for two minutes: the sleeping card, with the time the hub went (`HH:MM`) when the
    /// device knows it.
    pub asleep: Option<Option<String>>,
}

/// What the screen shows for `why` (no hub's scene on screen).
pub fn moment(why: &Why, c: &Ctx) -> Moment {
    let asleep = || c.asleep.clone().map(Card::Asleep);
    match why {
        Why::Wifi => Moment::Card(asleep().unwrap_or(Card::Wifi)),
        Why::Hub => {
            Moment::Card(asleep().unwrap_or_else(|| Card::Connecting(c.hub.map(String::from))))
        }
        Why::NotSetUp => Moment::Card(Card::NotSetUp),
        Why::Looking(_) | Why::Asking => Moment::Card(Card::ReadyToPair),
        Why::TooOld => Moment::Card(Card::TooOld),
        Why::PairCode(code, hub) => match c.qr {
            Some(qr) if c.large => Moment::Pair(Pair::Large(qr.clone())),
            Some(qr) => Moment::Pair(Pair::Code {
                code: code.0,
                right: code_right(hub, c.failures),
                qr: qr.clone(),
            }),
            // No QR code (it did not encode): the digits are the way today anyway.
            None => Moment::Pair(Pair::Code {
                code: code.0,
                right: code_right(hub, c.failures),
                qr: Qr {
                    n: 0,
                    bits: Vec::new(),
                },
            }),
        },
        Why::Checking(hub) => Moment::Pair(Pair::Checking(hub.clone())),
        Why::Paired(hub) => Moment::Pair(Pair::Paired(hub.clone())),
        Why::PairFailed(n) => Moment::Pair(Pair::Wrong(*n)),
        Why::PairStopped => Moment::Pair(Pair::Paused),
        Why::CantVerify(hub) => Moment::Pair(Pair::CantVerify(hub.clone())),
        Why::Refused(_) | Why::NotPaired(_) | Why::SignInFailed(_) | Why::OtherHub => {
            Moment::Plain(why.clone())
        }
    }
}

/// A refusal of the version 2 sign-in: black, the device's icon and "ShrimpOS" (or the key's
/// fingerprint) in the byline, a headline and what to do in the detail. The plain column, no
/// mark: the full-screen outcome a mark would make drops the detail under a two-line headline,
/// and the detail is what the user acts on. The fingerprint can be compared with `openshrimp
/// device list`.
pub fn no_hub(why: &Why) -> Local {
    let key = |fp: &str| format!("key {}", plain(fp));
    let os = || "ShrimpOS".to_string();
    let (headline, name, detail) = match why {
        Why::Refused(code) => ("No hub", os(), format!("refused: {}", plain(code))),
        Why::NotPaired(fp) => ("Not paired", key(fp), "add it on the hub".to_string()),
        Why::SignInFailed(fp) => ("Sign-in failed", key(fp), "hub refused the key".to_string()),
        Why::OtherHub => ("Other hub", os(), "hold KEY at boot".to_string()),
        // The others are the splash's ([`moment`]); this plain form is only a fallback.
        _ => ("No hub", os(), "hub not answering".to_string()),
    };
    local(
        "~no-hub",
        "calm",
        r#""kind":"device""#,
        "black",
        &format!(
            r#"{{"key":"name","type":"Label","props":{{"text":"{name}"}}}},
               {{"key":"state","type":"Headline","props":{{"text":"{headline}"}}}},
               {{"key":"detail","type":"Detail","props":{{"text":"{detail}"}}}}"#
        ),
    )
}

/// A hub's name for a screen (plain characters; "hub" if none are left).
pub fn name_of(hub: &str) -> String {
    let n: String = hub
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, '-' | ' ' | '.' | '+' | '_'))
        .take(24)
        .collect();
    let n = n.trim().to_string();
    if n.is_empty() {
        "hub".into()
    } else {
        n
    }
}

/// The strip's widget id.
pub const LINK: &str = "~link";

/// The strip over the hub's last scene while the link is down (`R7Splash`): the device's icon,
/// "Reconnecting" as the name and the hub's name (or why, without one) as the headline.
pub fn link(why: &Why, hub: Option<&str>) -> Widget {
    let headline = match (hub, why) {
        (Some(h), _) => name_of(h),
        (None, Why::Wifi) => "joining Wi-Fi".into(),
        (None, _) => "hub away".into(),
    };
    widget(
        LINK,
        "calm",
        r#""kind":"device""#,
        &format!(
            r#"{{"key":"name","type":"Label","props":{{"text":"Reconnecting"}}}},
               {{"key":"state","type":"Headline","props":{{"text":"{headline}"}}}}"#
        ),
    )
}

/// A moment's name for the log (never the code's digits).
pub fn moment_name(m: &Moment) -> &'static str {
    use shrimp_core::splash::Pair as P;
    match m {
        Moment::Card(Card::Boot) => "boot",
        Moment::Card(Card::Wifi) => "joining Wi-Fi",
        Moment::Card(Card::Connecting(_)) => "connecting",
        Moment::Card(Card::Connected(_)) => "connected",
        Moment::Card(Card::Told(_)) => "update: went back / stopped",
        Moment::Card(Card::Older(_)) => "older hub",
        Moment::Card(Card::NotSetUp) => "not set up",
        Moment::Card(Card::ReadyToPair) => "ready to pair",
        Moment::Card(Card::Asleep(_)) => "hub away (asleep)",
        Moment::Card(Card::TooOld) => "hub too old",
        Moment::Card(Card::LowBattery) => "too low to start",
        Moment::Card(Card::Safe { asked: false }) => "safe mode",
        Moment::Card(Card::Safe { asked: true }) => "safe mode (asked)",
        Moment::Card(Card::Question(_)) => "update?",
        Moment::Card(Card::PlugIn { .. }) => "update: plug me in",
        Moment::Card(Card::Updating(_)) => "updating",
        Moment::Card(Card::Checking(_)) => "update: checking",
        Moment::Card(Card::Restarting { .. }) => "restarting into the update",
        Moment::Pair(P::Code { .. }) => "pairing: the code",
        Moment::Pair(P::Large(_)) => "pairing: the code, larger",
        Moment::Pair(P::Checking(_)) => "pairing: checking",
        Moment::Pair(P::Wrong(_)) => "pairing: wrong code",
        Moment::Pair(P::Paused) => "pairing: paused",
        Moment::Pair(P::Paired(_)) => "pairing: paired",
        Moment::Pair(P::CantVerify(_)) => "can't verify the hub",
        Moment::Plain(_) => "plain",
    }
}

/// A moment as a whole screen (the plain refusals are widgets: an empty screen here).
pub fn moment_list(m: &Moment) -> shrimp_core::display::DisplayList {
    use shrimp_core::font::FontMeasure;
    match m {
        Moment::Card(c) => shrimp_core::splash::card(c, &FontMeasure),
        Moment::Pair(p) => shrimp_core::splash::pair(p, &FontMeasure),
        Moment::Plain(_) => shrimp_core::splash::screen(|_| {}),
    }
}
