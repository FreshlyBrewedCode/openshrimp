//! The device's own screens, made of the same widgets the hub sends (one design language, catalog
//! version 2: the byline's kind icon and name, a headline, a detail; a mark makes the full-screen
//! outcome with the big icon and its badge): the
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

/// Boot: orange from edge to edge, the shrimp (the `agent` kind's icon) with "ShrimpOS" in the
/// byline, the firmware version as the headline, the build and "starting" in the detail. Nothing
/// the hub sends looks like it, so a glance (or a photo) tells that this firmware runs.
pub fn boot(version: &str, build: &str) -> Local {
    let version = plain(version);
    let build = plain(build);
    local(
        "~boot",
        "needs-you",
        r#""kind":"agent""#,
        "orange",
        &format!(
            r#"{{"key":"name","type":"Label","props":{{"text":"ShrimpOS"}}}},
               {{"key":"state","type":"Headline","props":{{"text":"v{version}"}}}},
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

/// No hub: black, the device's icon and "ShrimpOS" (or the key's fingerprint) in the byline, a
/// headline and in the detail what the device waits for or what to do. The plain column, no mark:
/// the full-screen outcome a mark would make drops the detail under a two-line headline, and the
/// detail is what the user acts on. The sign-in's refusals put the key's fingerprint in the
/// byline, so it can be compared with `openshrimp device list` (later: the pairing QR code, ADR
/// 0009 step 2).
pub fn no_hub(why: &Why) -> Local {
    let key = |fp: &str| format!("key {}", plain(fp));
    let os = || "ShrimpOS".to_string();
    let (headline, name, detail) = match why {
        Why::Wifi => ("No hub", os(), "joining Wi-Fi".to_string()),
        Why::Hub => ("No hub", os(), "hub not answering".to_string()),
        Why::Refused(code) => ("No hub", os(), format!("refused: {}", plain(code))),
        Why::NotPaired(fp) => ("Not paired", key(fp), "add it on the hub".to_string()),
        Why::SignInFailed(fp) => ("Sign-in failed", key(fp), "hub refused the key".to_string()),
        Why::OtherHub => ("Other hub", os(), "hold KEY at boot".to_string()),
        Why::NotSetUp => ("Not set up", os(), "no Wi-Fi in this build".to_string()),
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

/// The strip's widget id.
pub const LINK: &str = "~link";

/// The strip over the hub's last scene while the link is down: the device's icon, "No hub" as
/// the name and why as the headline (a strip keeps a short headline whole beside the name).
/// `Why::Wifi` or `Why::Hub` (a refusal takes the whole screen instead).
pub fn link(why: &Why) -> Widget {
    let headline = match why {
        Why::Wifi => "joining Wi-Fi",
        _ => "hub away",
    };
    widget(
        LINK,
        "calm",
        r#""kind":"device""#,
        &format!(
            r#"{{"key":"name","type":"Label","props":{{"text":"No hub"}}}},
               {{"key":"state","type":"Headline","props":{{"text":"{headline}"}}}}"#
        ),
    )
}
