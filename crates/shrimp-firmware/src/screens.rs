//! The device's own screens, made of the same widgets the hub sends (one design language): the
//! boot screen and the "no hub" screen while the link is down. Each is a widget plus a one-pane
//! scene, drawn by the core like any other.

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

fn local(id: &str, status: &str, surface: &str, elements: &str) -> Local {
    let define = format!(
        r#"{{"t":"define","id":"{id}","rev":1,"status":"{status}","elements":[{elements}]}}"#
    );
    let Ok(HubMessage::Define(widget)) = HubMessage::parse(&define) else {
        panic!("screens: the {id} widget does not parse");
    };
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
        "boot",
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
    /// Nothing baked in to connect with.
    NotSetUp,
}

/// No hub: black, the shrimp asleep, "No hub" and what the device is waiting for.
pub fn no_hub(why: &Why) -> Local {
    let (label, detail) = match why {
        Why::Wifi => ("Wi-Fi".to_string(), "joining the network".to_string()),
        Why::Hub => ("Hub".to_string(), "trying again".to_string()),
        Why::Refused(code) => ("Refused".to_string(), format!("hub says {}", plain(code))),
        Why::NotSetUp => (
            "Not set up".to_string(),
            "no Wi-Fi in this build".to_string(),
        ),
    };
    local(
        "no-hub",
        "calm",
        "black",
        &format!(
            r#"{{"key":"value","type":"Value","props":{{"text":"No hub"}}}},
               {{"key":"label","type":"Label","props":{{"text":"{label}"}}}},
               {{"key":"shrimp","type":"Shrimp","props":{{"state":"asleep"}}}},
               {{"key":"detail","type":"Detail","props":{{"text":"{detail}"}}}}"#
        ),
    )
}
