//! The device's own screens, made of the same widgets the hub sends (one design language): the
//! boot screen, the "no hub" screen while the link is down, and the sign-in's screens ("not
//! paired", "sign-in failed", "other hub"). Each is a widget plus a one-pane
//! scene, drawn by the core like any other. While the hub is away after it was there, its last
//! scene stays (time values keep ticking) and a strip at the bottom says so ([`link`]).
//!
//! Their ids start with `~`, which the hub's ids never do (they are the hub's own names).

use shrimp_core::frame::{frame_of, Frame};
use shrimp_core::protocol::{HubMessage, Scene};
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
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == ' ')
        .take(20)
        .collect()
}

fn widget(id: &str, status: &str, elements: &str) -> Widget {
    let define = format!(
        r#"{{"t":"define","id":"{id}","rev":1,"status":"{status}","elements":[{elements}]}}"#
    );
    let Ok(HubMessage::Define(widget)) = HubMessage::parse(&define) else {
        panic!("screens: the {id} widget does not parse");
    };
    widget
}

fn local(id: &str, status: &str, surface: &str, elements: &str) -> Local {
    let widget = widget(id, status, elements);
    let scene = format!(
        r#"{{"profile":"square-240","layout":"focus","panes":[{{"widget":"{id}","size":"full","length":240,"surface":"{surface}"}}]}}"#
    );
    let scene = Scene::parse(&scene).expect("screens: scene");
    Local {
        widget,
        frame: frame_of(&scene),
    }
}

/// Boot: orange from edge to edge, the shrimp, "ShrimpOS" and the firmware version. Nothing the
/// hub sends looks like it, so a glance (or a photo) tells that this firmware runs.
pub fn boot(version: &str, build: &str) -> Local {
    let version = plain(version);
    let build = plain(build);
    local(
        "~boot",
        "needs-you",
        "orange",
        &format!(
            r#"{{"key":"value","type":"Value","props":{{"text":"ShrimpOS"}}}},
               {{"key":"label","type":"Label","props":{{"text":"v{version}"}}}},
               {{"key":"shrimp","type":"Shrimp","props":{{"state":"celebrating"}}}},
               {{"key":"detail","type":"Detail","props":{{"text":["{build}","starting"]}}}}"#
        ),
    )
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
}

impl Why {
    /// The hub (or the board itself) refused the sign-in: stays on screen while the board keeps
    /// trying, and does not wait for the grace after a drop.
    pub fn refused(&self) -> bool {
        matches!(
            self,
            Why::Refused(_) | Why::NotPaired(_) | Why::SignInFailed(_) | Why::OtherHub
        )
    }
}

/// No hub: black, the shrimp asleep, a large line and in the detail line what the device waits
/// for. The sign-in's refusals put the key's fingerprint in the label, so it can be compared
/// with `openshrimp device list` (later: the pairing QR code, ADR 0009 step 2).
pub fn no_hub(why: &Why) -> Local {
    let key = |fp: &str| format!("key {}", plain(fp));
    let (value, label, shrimp, detail) = match why {
        Why::Wifi => (
            "No hub",
            "ShrimpOS".to_string(),
            "asleep",
            "joining Wi-Fi".to_string(),
        ),
        Why::Hub => (
            "No hub",
            "ShrimpOS".to_string(),
            "asleep",
            "hub not answering".to_string(),
        ),
        Why::Refused(code) => (
            "No hub",
            "ShrimpOS".to_string(),
            "asleep",
            format!("refused: {}", plain(code)),
        ),
        // The user has something to do: the shrimp asks.
        Why::NotPaired(fp) => (
            "Not paired",
            key(fp),
            "asks",
            "add it on the hub".to_string(),
        ),
        Why::SignInFailed(fp) => (
            "Sign-in failed",
            key(fp),
            "asleep",
            "hub refused the key".to_string(),
        ),
        Why::OtherHub => (
            "Other hub",
            "ShrimpOS".to_string(),
            "asleep",
            "hold KEY at boot".to_string(),
        ),
        Why::NotSetUp => (
            "Not set up",
            "ShrimpOS".to_string(),
            "asleep",
            "no Wi-Fi in this build".to_string(),
        ),
    };
    local(
        "~no-hub",
        "calm",
        "black",
        &format!(
            r#"{{"key":"value","type":"Value","props":{{"text":"{value}"}}}},
               {{"key":"label","type":"Label","props":{{"text":"{label}"}}}},
               {{"key":"shrimp","type":"Shrimp","props":{{"state":"{shrimp}"}}}},
               {{"key":"detail","type":"Detail","props":{{"text":"{detail}"}}}}"#
        ),
    )
}

/// The strip's widget id.
pub const LINK: &str = "~link";

/// The strip over the hub's last scene while the link is down: the shrimp asleep, why, "No hub".
/// `Why::Wifi` or `Why::Hub` (a refusal takes the whole screen instead).
pub fn link(why: &Why) -> Widget {
    let detail = match why {
        Why::Wifi => "joining Wi-Fi",
        _ => "hub away",
    };
    widget(
        LINK,
        "calm",
        &format!(
            r#"{{"key":"value","type":"Value","props":{{"text":"No hub"}}}},
               {{"key":"label","type":"Label","props":{{"text":"{detail}"}}}},
               {{"key":"shrimp","type":"Shrimp","props":{{"state":"asleep"}}}}"#
        ),
    )
}
