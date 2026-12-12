//! The device protocol (`packages/protocol`): hub messages parsed from the wire JSON, device
//! messages written to it. `no_std + alloc` (serde_json without std). Lenient as the protocol
//! asks: unknown fields and unknown message types are ignored, so a newer hub works with an
//! older device inside one protocol version.

use alloc::string::{String, ToString};
use alloc::vec::Vec;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use crate::tokens::{Status, Step, Surface};
use crate::widget::{text_of, Badge, Element, Widget, WidgetKind};

/// The protocol version this core speaks (`PROTOCOL_VERSION`).
pub const PROTOCOL_VERSION: u32 = 2;

fn by_name<'de, D, T>(d: D, f: fn(&str) -> Option<T>, what: &str) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
{
    let s = String::deserialize(d)?;
    f(&s).ok_or_else(|| serde::de::Error::custom(alloc::format!("unknown {what} {s:?}")))
}

impl<'de> Deserialize<'de> for Step {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        by_name(d, Step::from_name, "pane size")
    }
}
impl<'de> Deserialize<'de> for Surface {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        by_name(d, Surface::from_name, "surface")
    }
}
impl<'de> Deserialize<'de> for Status {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        by_name(d, Status::from_name, "status")
    }
}

// ---------------------------------------------------------------------------------------------
// The scene

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Layout {
    Focus,
    Stack,
    Accordion,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Vertical,
    Horizontal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Bottom,
    Top,
    Left,
    Right,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct ScenePane {
    pub widget: String,
    /// The size class the widget collapses to.
    pub size: Step,
    /// Extent along the stack axis, design units.
    pub length: f32,
    pub surface: Surface,
    #[serde(default)]
    pub open: bool,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct ScenePeek {
    pub widget: String,
    pub edge: Edge,
    pub size: Step,
    pub length: f32,
    pub surface: Surface,
}

/// The position dots (`SceneDots` in `packages/protocol`, #81): in focus, the widgets left and
/// right page through by status, and which one is in view. Drawn and timed by [`crate::dots`].
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct SceneDots {
    /// Index into `statuses` of the widget in view.
    pub at: u32,
    pub statuses: Vec<Status>,
}

/// The dots, or None when they do not read (a newer hub's status, a broken field): the scene
/// itself still shows.
fn lenient_dots<'de, D: Deserializer<'de>>(d: D) -> Result<Option<SceneDots>, D::Error> {
    let v = Value::deserialize(d)?;
    Ok(serde_json::from_value::<SceneDots>(v)
        .ok()
        .filter(|s| (s.at as usize) < s.statuses.len()))
}

/// What is on screen (`Scene` in `packages/protocol`).
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Scene {
    pub profile: String,
    pub layout: Layout,
    #[serde(default)]
    pub direction: Option<Direction>,
    pub panes: Vec<ScenePane>,
    #[serde(default)]
    pub peek: Option<ScenePeek>,
    #[serde(default)]
    pub overflow: Option<u32>,
    #[serde(default, deserialize_with = "lenient_dots")]
    pub dots: Option<SceneDots>,
}

impl Scene {
    pub fn parse(json: &str) -> Result<Scene, String> {
        serde_json::from_str(json).map_err(|e| e.to_string())
    }
}

// ---------------------------------------------------------------------------------------------
// Hub → device

#[derive(Deserialize)]
struct RawElement {
    key: String,
    #[serde(rename = "type")]
    ty: String,
    #[serde(default)]
    props: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
enum Raw {
    Challenge {
        v: u32,
        #[serde(rename = "hubId")]
        hub_id: String,
        nonce: String,
    },
    Welcome {
        v: u32,
        hub: String,
        now: i64,
        #[serde(default, rename = "utcOffset")]
        utc_offset: Option<i32>,
        #[serde(default)]
        name: Option<String>,
        #[serde(default, deserialize_with = "lenient_talk")]
        talk: Option<Talk>,
    },
    Define {
        id: String,
        rev: u32,
        status: Status,
        #[serde(default)]
        surface: Option<Surface>,
        #[serde(default)]
        kind: Option<String>,
        #[serde(default)]
        mark: Option<String>,
        #[serde(default)]
        since: Option<Value>,
        elements: Vec<RawElement>,
    },
    Patch {
        id: String,
        rev: u32,
        set: Map<String, Value>,
    },
    Scene {
        scene: Scene,
    },
    Forget {
        id: String,
    },
    Ack {
        n: u32,
    },
    Error {
        code: String,
        message: String,
        #[serde(default)]
        fatal: bool,
    },
    Talk(RawTalk),
    Stop {
        reason: String,
    },
    Pairing {
        open: bool,
    },
    /// A firmware update over the air (ADR 0015): the offer, with the signed manifest.
    Update {
        id: u32,
        #[serde(default)]
        manifest: String,
        #[serde(default)]
        origin: String,
    },
    #[serde(rename = "update-cancel")]
    UpdateCancel {
        id: u32,
    },
    /// The hub's firmware key, offered over the pinned link (`crate::update::trust`).
    #[serde(rename = "firmware-key")]
    FirmwareKey {
        #[serde(default)]
        key: String,
    },
    #[serde(other)]
    Unknown,
}

/// Why the hub tells the device to stop capturing audio (`stop`, voice, epic #102).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StopReason {
    /// 30 s reached: the audio so far is kept, the press still sends it.
    Cap,
    /// This link may not talk (`--remote-talk`, until the link is encrypted).
    Refused,
    /// Voice is not set up on the hub.
    Unavailable,
    /// The shrimp is still on the last sentence (the hub's talk state says what to show).
    Busy,
}

impl StopReason {
    pub fn from_name(s: &str) -> Option<StopReason> {
        Some(match s {
            "cap" => StopReason::Cap,
            "refused" => StopReason::Refused,
            "unavailable" => StopReason::Unavailable,
            "busy" => StopReason::Busy,
            _ => return None,
        })
    }
}

/// What the shrimp overlay shows, as the hub's `talk` message says (the talk flow, #108;
/// drawn by [`crate::overlay`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum TalkState {
    /// No overlay.
    #[default]
    Idle,
    /// The shrimp waits for the person's sentence (the level of their voice).
    Listening,
    /// The sentence is with the brain (the dots).
    Thinking,
    /// The shrimp answers: it ends the exchange, or `awaits` the person's next sentence.
    Reply,
    /// The shrimp asks before it acts: No / Yes.
    Approval,
    /// A short calm bubble (no brain, resting, a refusal).
    Error,
}

impl TalkState {
    pub fn from_name(s: &str) -> Option<TalkState> {
        Some(match s {
            "idle" => TalkState::Idle,
            "listening" => TalkState::Listening,
            "thinking" => TalkState::Thinking,
            "reply" => TalkState::Reply,
            "approval" => TalkState::Approval,
            "error" => TalkState::Error,
            _ => return None,
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            TalkState::Idle => "idle",
            TalkState::Listening => "listening",
            TalkState::Thinking => "thinking",
            TalkState::Reply => "reply",
            TalkState::Approval => "approval",
            TalkState::Error => "error",
        }
    }
}

/// The hub's `talk` message: the overlay's state, one per hub.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Talk {
    pub state: TalkState,
    /// The reply, the approval's question or the error.
    pub text: Option<String>,
    /// A reply that waits for the person's next sentence (listening follows).
    pub awaits: bool,
    /// The approval's id: an answer names it.
    pub approval: Option<String>,
    /// The approval's two labels (No / Yes when absent).
    pub no: Option<String>,
    pub yes: Option<String>,
    /// Whether this device owns the exchange (talk ownership, #100): the hub says so per
    /// device. None from a hub before that (the overlay then guesses from what it sent last).
    pub mine: Option<bool>,
    /// The talk state's revision (#100): answers name it. None from a hub before that.
    pub rev: Option<u32>,
    /// The device runs this bubble's clock (design round 8): it tells the hub when the reply
    /// has been shown (`talk` `shown`) and when a person holds it (`talk` `hold`). False from a
    /// hub before that, which reads neither: the hub's own timer closes the bubble then.
    pub paced: bool,
    /// Who asks for an approval (design round 8, S2): the server ("Gmail") and its tool ("send
    /// mail"), the bubble's header. None from a hub before that.
    pub server: Option<String>,
    pub tool: Option<String>,
    /// An approval's labelled lines (the hub's `detail`): the detail view.
    pub detail: Vec<DetailLine>,
    /// An error's dim line under its words (design round 8: where to fix it, "openshrimp voice
    /// setup"). None from a hub before that.
    pub note: Option<String>,
}

/// One labelled line of an approval's detail (`talk.detail`).
#[derive(Clone, Debug, PartialEq, Eq, Default, Deserialize)]
pub struct DetailLine {
    pub label: String,
    pub value: String,
}

/// A `talk` as it comes (also inside `welcome`).
#[derive(Deserialize)]
struct RawTalk {
    state: String,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    awaits: bool,
    #[serde(default)]
    approval: Option<String>,
    #[serde(default)]
    no: Option<String>,
    #[serde(default)]
    yes: Option<String>,
    #[serde(default)]
    mine: Option<bool>,
    #[serde(default)]
    rev: Option<u32>,
    #[serde(default)]
    paced: bool,
    #[serde(default)]
    server: Option<String>,
    #[serde(default)]
    tool: Option<String>,
    #[serde(default)]
    detail: Vec<DetailLine>,
    #[serde(default)]
    note: Option<String>,
}

impl RawTalk {
    /// The talk state, or None in a state this core does not know.
    fn talk(self) -> Option<Talk> {
        Some(Talk {
            state: TalkState::from_name(&self.state)?,
            text: self.text,
            awaits: self.awaits,
            approval: self.approval,
            no: self.no,
            yes: self.yes,
            mine: self.mine,
            rev: self.rev,
            paced: self.paced,
            server: self.server,
            tool: self.tool,
            detail: self.detail,
            note: self.note,
        })
    }
}

/// `welcome`'s talk state, or None when it does not read (a newer hub's state, a broken field):
/// the welcome itself still counts.
fn lenient_talk<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Talk>, D::Error> {
    let v = Value::deserialize(d)?;
    Ok(serde_json::from_value::<RawTalk>(v)
        .ok()
        .and_then(RawTalk::talk))
}

impl Talk {
    pub fn idle() -> Talk {
        Talk::default()
    }

    pub fn of(state: TalkState) -> Talk {
        Talk {
            state,
            ..Talk::default()
        }
    }

    pub fn with_text(state: TalkState, text: &str) -> Talk {
        Talk {
            state,
            text: Some(text.into()),
            ..Talk::default()
        }
    }
}

/// A message from the hub.
#[derive(Clone, Debug, PartialEq)]
pub enum HubMessage {
    /// The first message on every connection (version 2): what a signed `hello` signs. The ids
    /// are unpadded base64url, as on the wire.
    Challenge {
        v: u32,
        hub_id: String,
        nonce: String,
    },
    Welcome {
        v: u32,
        hub: String,
        now: i64,
        /// The hub's time zone at `now`, minutes east of UTC (#94); None from an older hub.
        utc_offset: Option<i32>,
        /// The device's name in the hub's device list (#147); None from an older hub.
        name: Option<String>,
        /// The talk state now, for this device (#100), also when idle: a device that comes back
        /// shows the truth at once. Its presence says the hub reads `rev` on answers. None from
        /// an older hub.
        talk: Option<Talk>,
    },
    Define(Widget),
    Patch {
        id: String,
        rev: u32,
        set: Map<String, Value>,
    },
    Scene(Scene),
    Forget {
        id: String,
    },
    Ack {
        n: u32,
    },
    Error {
        code: String,
        message: String,
        fatal: bool,
    },
    /// What the shrimp overlay shows (a `talk` in a state this core does not know is
    /// [`HubMessage::Unknown`]).
    Talk(Talk),
    /// Stop capturing audio (voice, epic #102; a reason this core does not know is
    /// [`HubMessage::Unknown`]).
    Stop(StopReason),
    /// A pairing window opened (`open`) or closed on the hub (#132): sent on a version 2 link
    /// only, so a device paired the old way (no pinned hub key) asks to pair now (ADR 0010).
    Pairing {
        open: bool,
    },
    /// A firmware update over the air (ADR 0015, [`crate::update`]): the hub's offer. It is
    /// always answered: a manifest that is not base64url reads as no manifest (refused
    /// `manifest`), an origin this core does not know as `auto` ([`crate::update::Origin::from_wire`]).
    Update(crate::update::Offer),
    /// The hub withdrew the offer `id`.
    UpdateCancel {
        id: u32,
    },
    /// The hub offers its firmware key (ADR 0015, section 2; `crate::update::trust`): heard only
    /// on the encrypted link to the pinned hub, answered only by a press on the device. A key
    /// that is not 32 bytes of base64url reads as [`HubMessage::Unknown`].
    FirmwareKey([u8; 32]),
    /// A message type this core does not know (a newer hub): ignore it.
    Unknown,
}

impl HubMessage {
    /// Parses one frame from the hub.
    pub fn parse(json: &str) -> Result<HubMessage, String> {
        let raw: Raw = serde_json::from_str(json).map_err(|e| e.to_string())?;
        Ok(match raw {
            Raw::Challenge { v, hub_id, nonce } => HubMessage::Challenge { v, hub_id, nonce },
            Raw::Welcome {
                v,
                hub,
                now,
                utc_offset,
                name,
                talk,
            } => HubMessage::Welcome {
                v,
                hub,
                now,
                // Out of the zones there are: as if none were sent.
                utc_offset: utc_offset.filter(|m| (-720..=840).contains(m)),
                // A name the screens can carry: at most 64 characters, none empty.
                name: name.filter(|n| !n.trim().is_empty() && n.chars().count() <= 64),
                talk,
            },
            Raw::Define {
                id,
                rev,
                status,
                surface,
                kind,
                mark,
                since,
                elements,
            } => HubMessage::Define(Widget {
                id,
                rev,
                status,
                surface,
                // A kind or mark this core does not know (a newer catalog) draws as the default.
                kind: kind
                    .as_deref()
                    .and_then(WidgetKind::from_name)
                    .unwrap_or_default(),
                mark: mark.as_deref().and_then(Badge::from_mark),
                since: since
                    .as_ref()
                    .map(|v| text_of(Some(v)).ok_or("since is not a text"))
                    .transpose()?,
                elements: elements
                    .into_iter()
                    .map(|e| Element::new(&e.key, &e.ty, e.props))
                    .collect::<Result<_, _>>()?,
            }),
            Raw::Patch { id, rev, set } => HubMessage::Patch { id, rev, set },
            Raw::Scene { scene } => HubMessage::Scene(scene),
            Raw::Forget { id } => HubMessage::Forget { id },
            Raw::Ack { n } => HubMessage::Ack { n },
            Raw::Error {
                code,
                message,
                fatal,
            } => HubMessage::Error {
                code,
                message,
                fatal,
            },
            Raw::Talk(t) => t.talk().map_or(HubMessage::Unknown, HubMessage::Talk),
            Raw::Stop { reason } => StopReason::from_name(&reason)
                .map(HubMessage::Stop)
                .unwrap_or(HubMessage::Unknown),
            Raw::Pairing { open } => HubMessage::Pairing { open },
            Raw::Update {
                id,
                manifest,
                origin,
            } => HubMessage::Update(crate::update::Offer {
                id,
                manifest: crate::sign_in::from_base64url(&manifest).unwrap_or_default(),
                origin: crate::update::Origin::from_wire(&origin),
            }),
            Raw::UpdateCancel { id } => HubMessage::UpdateCancel { id },
            Raw::FirmwareKey { key } => crate::sign_in::decode_exact::<32>(&key)
                .map(HubMessage::FirmwareKey)
                .unwrap_or(HubMessage::Unknown),
            Raw::Unknown => HubMessage::Unknown,
        })
    }
}

// ---------------------------------------------------------------------------------------------
// Device → hub

/// The first message on every connection.
#[derive(Clone, Debug, Serialize)]
pub struct Hello<'a> {
    t: &'static str,
    pub v: u32,
    pub device: &'a str,
    pub profile: &'a str,
    pub catalog: u32,
    /// The elements the device draws; the hub sends fallbacks for the rest.
    pub elements: &'a [&'a str],
    pub touch: bool,
    pub audio: bool,
    pub buttons: u8,
    pub firmware: &'a str,
    /// The device's public key and its signature of the challenge (unpadded base64url); both
    /// or neither. Unsigned devices get in on the hub's loopback listener only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sig: Option<&'a str>,
}

impl<'a> Hello<'a> {
    /// A `hello` for this core: its protocol version, profile and the elements it draws.
    pub fn new(device: &'a str, firmware: &'a str) -> Hello<'a> {
        Hello {
            t: "hello",
            v: PROTOCOL_VERSION,
            device,
            profile: crate::tokens::profile::ID,
            catalog: crate::widget::CATALOG,
            elements: &crate::widget::DRAWN,
            touch: true,
            audio: false,
            buttons: 3,
            firmware,
            key: None,
            sig: None,
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
}

/// The audio a `listen-start` announces: the frames' payload format and its sample rate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AudioFormat {
    pub format: &'static str,
    pub rate: u32,
}

impl AudioFormat {
    /// Raw PCM, the device's format so far ([`crate::audio`]).
    pub const PCM16: AudioFormat = AudioFormat {
        format: crate::audio::FORMAT,
        rate: crate::audio::RATE,
    };
}

/// Something the user did.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    Button {
        button: &'static str,
        long: bool,
    },
    /// An ask answered. `rev`: the widget's revision the device showed when the finger landed
    /// or the button went down (#100); sent only to a hub that reads it (its `welcome` carried
    /// `talk`): an older hub refuses an event with a field it does not know.
    Choose {
        widget: String,
        element: String,
        value: String,
        rev: Option<u32>,
    },
    Toggle {
        widget: String,
        element: String,
        value: bool,
    },
    Dismiss {
        widget: String,
    },
    /// A tap on a pane, a strip or a peek (touch, #145): the middle button on the thing touched
    /// (it opens; the open pane goes full screen; full screen goes back to the stack).
    Tap {
        widget: String,
    },
    /// The shrimp overlay opened, listening (the double press, or the middle button on a reply
    /// that awaits): the hub can warm up speech to text. `audio`: the device streams audio
    /// frames in this format until `listen-end` (voice, #119; [`crate::audio`]); without it the
    /// device types (the simulator's stand-in).
    ListenStart {
        audio: Option<AudioFormat>,
    },
    /// The middle button sent what was said. `text`: the typed stand-in for speech (the
    /// simulator); without it and without audio nothing was said.
    ListenEnd {
        text: Option<String>,
    },
    /// The overlay was answered: `dismiss` closes it (and cancels the shrimp's work), `yes` /
    /// `no` answer the approval `approval` names; `shown` (the reply's bar ran out) and `hold`
    /// (a person holds the bubble) go only to a hub whose `talk` said `paced`. `rev`: the hub's talk state the device showed
    /// (#100; None when the hub sent none).
    Talk {
        answer: &'static str,
        approval: Option<String>,
        rev: Option<u32>,
    },
    /// The approval `approval` came while a card above approvals shows (`why`: `safe` mode,
    /// an `update` under way; [`crate::screen::Above`]): this device cannot show it until that
    /// goes, so the hub lets the phone or the CLI answer it. A `talk` event with the answer
    /// `unshown` on the wire; once per approval.
    Unshown {
        approval: Option<String>,
        why: &'static str,
        rev: Option<u32>,
    },
}

impl Event {
    /// The event as it goes on the wire; `n` numbers it for re-sending.
    pub fn to_json(&self, n: Option<u32>) -> String {
        let mut m = Map::new();
        m.insert("t".into(), "event".into());
        if let Some(n) = n {
            m.insert("n".into(), n.into());
        }
        let mut put = |k: &str, v: Value| {
            m.insert(k.into(), v);
        };
        match self {
            Event::Button { button, long } => {
                put("kind", "button".into());
                put("button", (*button).into());
                put("press", if *long { "long" } else { "short" }.into());
            }
            Event::Choose {
                widget,
                element,
                value,
                rev,
            } => {
                put("kind", "choose".into());
                put("widget", widget.as_str().into());
                put("element", element.as_str().into());
                put("value", value.as_str().into());
                if let Some(r) = rev {
                    put("rev", (*r).into());
                }
            }
            Event::Toggle {
                widget,
                element,
                value,
            } => {
                put("kind", "toggle".into());
                put("widget", widget.as_str().into());
                put("element", element.as_str().into());
                put("value", (*value).into());
            }
            Event::Dismiss { widget } => {
                put("kind", "dismiss".into());
                put("widget", widget.as_str().into());
            }
            Event::Tap { widget } => {
                put("kind", "tap".into());
                put("widget", widget.as_str().into());
            }
            Event::ListenStart { audio } => {
                put("kind", "listen-start".into());
                if let Some(a) = audio {
                    put("format", a.format.into());
                    put("rate", a.rate.into());
                }
            }
            Event::ListenEnd { text } => {
                put("kind", "listen-end".into());
                if let Some(t) = text {
                    put("text", t.as_str().into());
                }
            }
            Event::Talk {
                answer,
                approval,
                rev,
            } => {
                put("kind", "talk".into());
                put("answer", (*answer).into());
                if let Some(a) = approval {
                    put("approval", a.as_str().into());
                }
                if let Some(r) = rev {
                    put("rev", (*r).into());
                }
            }
            Event::Unshown { approval, why, rev } => {
                put("kind", "talk".into());
                put("answer", "unshown".into());
                if let Some(a) = approval {
                    put("approval", a.as_str().into());
                }
                put("why", (*why).into());
                if let Some(r) = rev {
                    put("rev", (*r).into());
                }
            }
        }
        Value::Object(m).to_string()
    }
}

// ---------------------------------------------------------------------------------------------
// Version 3 (ADR 0010; packages/protocol/README.md, "Link" and "Pairing")

/// The protocol version of the encrypted link (`shrimp_link::VERSION`).
pub const LINK_PROTOCOL_VERSION: u32 = 3;

/// The payload of the hub's handshake message (frame 2): who the hub is. `hub_id` is unpadded
/// base64url, as on the wire.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct HubIntro {
    t: String,
    pub v: u32,
    #[serde(rename = "hubId")]
    pub hub_id: String,
    pub name: String,
}

impl HubIntro {
    /// Parses frame 2's payload; None unless it is a `hub` message with a name.
    pub fn parse(bytes: &[u8]) -> Option<HubIntro> {
        let m: HubIntro = serde_json::from_slice(bytes).ok()?;
        (m.t == "hub" && !m.name.is_empty()).then_some(m)
    }
}

/// A pairing message from the hub, inside a pair-mode (`NX`) link. Binary fields are unpadded
/// base64url, as on the wire.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "t", rename_all = "kebab-case")]
pub enum PairHubMessage {
    /// SPAKE2 side A, from the code the person typed (`via` is `code` or `qr`).
    PakeStart { via: String, m: String },
    /// The hub checked the device's mac: its own.
    PakeConfirm { mac: String },
    /// The device's mac did not check out: a wrong code.
    PakeFail,
    /// The hub stored the device under this name: pin the hub and reconnect. `fwkey`: the hub's
    /// firmware key (32 bytes, base64url), for the question "Trust firmware from <hub>?" (ADR
    /// 0015, section 2); absent from a hub before that.
    Paired {
        name: String,
        #[serde(default)]
        fwkey: Option<String>,
    },
}

impl PairHubMessage {
    pub fn parse(json: &str) -> Result<PairHubMessage, String> {
        serde_json::from_str(json).map_err(|e| e.to_string())
    }
}

/// `pake-reply`: the device's SPAKE2 message and its confirmation (base64url).
pub fn pake_reply_json(m: &str, mac: &str) -> String {
    let mut o = Map::new();
    o.insert("t".into(), "pake-reply".into());
    o.insert("m".into(), m.into());
    o.insert("mac".into(), mac.into());
    Value::Object(o).to_string()
}

/// `pair`: the device's identity, after it checked the hub's mac (`key` and `sig` base64url).
pub fn pair_json(device: &str, firmware: &str, key: &str, sig: &str) -> String {
    let mut o = Map::new();
    o.insert("t".into(), "pair".into());
    o.insert("v".into(), LINK_PROTOCOL_VERSION.into());
    o.insert("device".into(), device.into());
    o.insert("profile".into(), crate::tokens::profile::ID.into());
    o.insert("firmware".into(), firmware.into());
    o.insert("key".into(), key.into());
    o.insert("sig".into(), sig.into());
    Value::Object(o).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::{TimeFormat, TimeText};
    use crate::widget::{Kind, Text};

    #[test]
    fn parses_the_pairing_notice_and_the_version_3_messages() {
        assert_eq!(
            HubMessage::parse(r#"{"t":"pairing","open":true}"#).unwrap(),
            HubMessage::Pairing { open: true }
        );
        let intro =
            HubIntro::parse(br#"{"t":"hub","v":3,"hubId":"AAECAwQFBgcICQoLDA0ODw","name":"Den"}"#)
                .unwrap();
        assert_eq!((intro.v, intro.name.as_str()), (3, "Den"));
        assert_eq!(intro.hub_id, "AAECAwQFBgcICQoLDA0ODw");
        assert!(HubIntro::parse(br#"{"t":"welcome","v":3,"hubId":"x","name":"Den"}"#).is_none());
        assert!(HubIntro::parse(b"not json").is_none());
        assert_eq!(
            PairHubMessage::parse(r#"{"t":"pake-start","via":"code","m":"AA"}"#).unwrap(),
            PairHubMessage::PakeStart {
                via: "code".into(),
                m: "AA".into()
            }
        );
        assert_eq!(
            PairHubMessage::parse(r#"{"t":"pake-fail"}"#).unwrap(),
            PairHubMessage::PakeFail
        );
        assert_eq!(
            PairHubMessage::parse(r#"{"t":"paired","name":"desk"}"#).unwrap(),
            PairHubMessage::Paired {
                fwkey: None,
                name: "desk".into()
            }
        );
        // The hub's firmware key rides in `paired` (ADR 0015); an older hub sends none.
        assert_eq!(
            PairHubMessage::parse(r#"{"t":"paired","name":"desk","fwkey":"Kw"}"#).unwrap(),
            PairHubMessage::Paired {
                fwkey: Some("Kw".into()),
                name: "desk".into()
            }
        );
        assert!(PairHubMessage::parse(r#"{"t":"welcome"}"#).is_err());
        // Over the pinned link: `firmware-key`, 32 bytes or nothing at all.
        let key = crate::sign_in::to_base64url(&[9; 32]);
        assert_eq!(
            HubMessage::parse(&alloc::format!(
                r#"{{"t":"firmware-key","key":"{key}","more":1}}"#
            ))
            .unwrap(),
            HubMessage::FirmwareKey([9; 32])
        );
        for bad in [
            r#"{"t":"firmware-key","key":"AAAA"}"#,
            r#"{"t":"firmware-key"}"#,
            r#"{"t":"firmware-key","key":"not base64url!"}"#,
        ] {
            assert_eq!(
                HubMessage::parse(bad).unwrap(),
                HubMessage::Unknown,
                "{bad}"
            );
        }
        let v: Value =
            serde_json::from_str(&pair_json("shrimp-c6", "0.1.0+abc", "K", "S")).unwrap();
        assert_eq!(v["t"], "pair");
        assert_eq!(v["v"], 3);
        assert_eq!(v["profile"], crate::tokens::profile::ID);
        let v: Value = serde_json::from_str(&pake_reply_json("M", "C")).unwrap();
        assert_eq!(
            (v["t"].as_str(), v["m"].as_str(), v["mac"].as_str()),
            (Some("pake-reply"), Some("M"), Some("C"))
        );
    }

    #[test]
    fn parses_the_talk_state() {
        let m = HubMessage::parse(
            r#"{"t":"talk","state":"approval","text":"Run git push?","approval":"a1","no":"No","yes":"Yes"}"#,
        )
        .unwrap();
        assert_eq!(
            m,
            HubMessage::Talk(Talk {
                state: TalkState::Approval,
                text: Some("Run git push?".into()),
                awaits: false,
                approval: Some("a1".into()),
                no: Some("No".into()),
                yes: Some("Yes".into()),
                mine: None,
                rev: None,
                paced: false,
                server: None,
                tool: None,
                detail: alloc::vec![],
                note: None,
            })
        );
        // Design round 8: who asks (server · tool) and the detail lines.
        assert_eq!(
            HubMessage::parse(
                r#"{"t":"talk","state":"approval","text":"Send mail?","server":"Gmail","tool":"send mail","detail":[{"label":"To","value":"robin@example.com"}],"headline":"Send mail?"}"#
            )
            .unwrap(),
            HubMessage::Talk(Talk {
                server: Some("Gmail".into()),
                tool: Some("send mail".into()),
                detail: alloc::vec![DetailLine {
                    label: "To".into(),
                    value: "robin@example.com".into()
                }],
                ..Talk::with_text(TalkState::Approval, "Send mail?")
            })
        );
        // Design round 8: the device runs a reply's clock for a hub that says so.
        assert_eq!(
            HubMessage::parse(r#"{"t":"talk","state":"reply","text":"Hi.","paced":true}"#).unwrap(),
            HubMessage::Talk(Talk {
                paced: true,
                ..Talk::with_text(TalkState::Reply, "Hi.")
            })
        );
        // Talk ownership (#100): whose exchange it is, and the revision answers name.
        assert_eq!(
            HubMessage::parse(r#"{"t":"talk","state":"listening","mine":true,"rev":4000000000}"#)
                .unwrap(),
            HubMessage::Talk(Talk {
                mine: Some(true),
                rev: Some(4_000_000_000),
                ..Talk::of(TalkState::Listening)
            })
        );
        let m = HubMessage::parse(r#"{"t":"talk","state":"reply","text":"Hm?","awaits":true}"#);
        assert!(matches!(m, Ok(HubMessage::Talk(Talk { awaits: true, .. }))));
        assert_eq!(
            HubMessage::parse(r#"{"t":"talk","state":"idle"}"#).unwrap(),
            HubMessage::Talk(Talk::idle())
        );
        // A state a newer hub knows: ignored, like any message this core does not know.
        assert_eq!(
            HubMessage::parse(r#"{"t":"talk","state":"singing"}"#).unwrap(),
            HubMessage::Unknown
        );
    }

    #[test]
    fn parses_the_hubs_stop() {
        for (name, reason) in [
            ("cap", StopReason::Cap),
            ("refused", StopReason::Refused),
            ("unavailable", StopReason::Unavailable),
            ("busy", StopReason::Busy),
        ] {
            let json = alloc::format!(r#"{{"t":"stop","reason":"{name}"}}"#);
            assert_eq!(HubMessage::parse(&json).unwrap(), HubMessage::Stop(reason));
        }
        // A reason a newer hub knows: ignored.
        assert_eq!(
            HubMessage::parse(r#"{"t":"stop","reason":"tired"}"#).unwrap(),
            HubMessage::Unknown
        );
    }

    #[test]
    fn writes_the_talk_events() {
        assert_eq!(
            Event::ListenStart { audio: None }.to_json(Some(3)),
            r#"{"kind":"listen-start","n":3,"t":"event"}"#
        );
        assert_eq!(
            Event::ListenStart {
                audio: Some(AudioFormat::PCM16)
            }
            .to_json(Some(4)),
            r#"{"format":"pcm16","kind":"listen-start","n":4,"rate":16000,"t":"event"}"#
        );
        assert_eq!(
            Event::ListenEnd { text: None }.to_json(None),
            r#"{"kind":"listen-end","t":"event"}"#
        );
        assert_eq!(
            Event::ListenEnd {
                text: Some("hi".into())
            }
            .to_json(None),
            r#"{"kind":"listen-end","t":"event","text":"hi"}"#
        );
        assert_eq!(
            Event::Talk {
                answer: "yes",
                approval: Some("a1".into()),
                rev: None,
            }
            .to_json(None),
            r#"{"answer":"yes","approval":"a1","kind":"talk","t":"event"}"#
        );
        assert_eq!(
            Event::Talk {
                answer: "dismiss",
                approval: None,
                rev: Some(12),
            }
            .to_json(None),
            r#"{"answer":"dismiss","kind":"talk","rev":12,"t":"event"}"#
        );
    }

    #[test]
    fn parses_a_define_with_time_values_and_unknown_elements() {
        let m = HubMessage::parse(
            r#"{"t":"define","id":"agent-1","rev":2,"status":"working","kind":"agent","since":{"$elapsed":"2026-12-04T17:58:10Z"},"elements":[
              {"key":"headline","type":"Headline","props":{"text":"Fixing the login redirect"}},
              {"key":"name","type":"Label","props":{"text":"api"}},
              {"key":"detail","type":"Detail","props":{"text":["cargo test",{"$elapsed":"2026-12-04T17:58:10Z"}]}},
              {"key":"trend","type":"Trend","props":{"values":[1,2]}}]}"#,
        )
        .unwrap();
        let HubMessage::Define(w) = m else {
            panic!("not a define")
        };
        assert_eq!(w.id, "agent-1");
        assert_eq!(w.status, Status::Working);
        assert_eq!(w.own_surface(), Surface::Grey);
        assert_eq!(w.kind, WidgetKind::Agent);
        assert_eq!(w.mark, None);
        assert!(matches!(
            w.since,
            Some(Text::Time(TimeText::Elapsed { .. }))
        ));
        assert_eq!(w.elements.len(), 4);
        let Kind::Detail { parts } = &w.elements[2].kind else {
            panic!()
        };
        assert!(matches!(
            parts[1],
            Text::Time(TimeText::Elapsed {
                format: TimeFormat::Short,
                ..
            })
        ));
        assert_eq!(w.elements[3].kind, Kind::Other("Trend".into()));
    }

    #[test]
    fn applies_a_patch_to_its_rev_only() {
        let HubMessage::Define(mut w) = HubMessage::parse(
            r#"{"t":"define","id":"w","rev":1,"status":"calm","elements":[{"key":"v","type":"Value","props":{"text":"21"}}]}"#,
        )
        .unwrap() else {
            panic!()
        };
        let HubMessage::Patch { rev, set, .. } =
            HubMessage::parse(r#"{"t":"patch","id":"w","rev":1,"set":{"v":{"text":22.5}}}"#)
                .unwrap()
        else {
            panic!()
        };
        w.patch(rev, &set).unwrap();
        assert_eq!(
            w.elements[0].kind,
            Kind::Value {
                text: Text::Plain("22.5".into()),
            }
        );
        let mut other = set.clone();
        other.insert("v".into(), serde_json::json!({"text": "old"}));
        w.patch(0, &other).unwrap();
        assert_eq!(w.elements[0].kind.type_name(), "Value");
        assert!(
            matches!(&w.elements[0].kind, Kind::Value { text: Text::Plain(t), .. } if t == "22.5")
        );
    }

    #[test]
    fn parses_scenes_and_the_rest() {
        let m = HubMessage::parse(
            r#"{"t":"scene","scene":{"profile":"square-240","layout":"stack","direction":"vertical","panes":[
              {"widget":"a","size":"half","length":119,"surface":"black"},
              {"widget":"b","size":"half","length":119,"surface":"orange"}]}}"#,
        )
        .unwrap();
        let HubMessage::Scene(s) = m else { panic!() };
        assert_eq!(s.layout, Layout::Stack);
        assert_eq!(s.panes[1].surface, Surface::Orange);
        assert_eq!(s.panes[0].size, Step::Half);
        assert_eq!(s.dots, None);
        // The position dots; a field that does not read leaves the scene as it is.
        let focus = |dots: &str| {
            Scene::parse(&alloc::format!(
                r#"{{"profile":"square-240","layout":"focus","panes":[{{"widget":"a","size":"full","length":240,"surface":"black"}}],"dots":{dots}}}"#
            ))
            .unwrap()
            .dots
        };
        assert_eq!(
            focus(r#"{"at":1,"statuses":["calm","needs-you","notice"]}"#),
            Some(SceneDots {
                at: 1,
                statuses: alloc::vec![Status::Calm, Status::NeedsYou, Status::Notice]
            })
        );
        assert_eq!(focus(r#"{"at":1,"statuses":["calm","dancing"]}"#), None);
        assert_eq!(focus(r#"{"at":2,"statuses":["calm","calm"]}"#), None);
        assert_eq!(focus(r#""soon""#), None);
        assert_eq!(
            HubMessage::parse(r#"{"t":"welcome","v":1,"hub":"0.1","now":5}"#).unwrap(),
            HubMessage::Welcome {
                v: 1,
                hub: "0.1".into(),
                now: 5,
                utc_offset: None,
                name: None,
                talk: None,
            }
        );
        // #100: the talk state now, for this device; one that does not read is none (the
        // welcome still counts).
        assert!(matches!(
            HubMessage::parse(
                r#"{"t":"welcome","v":3,"hub":"0.1","now":5,"talk":{"t":"talk","state":"reply","text":"Hi","mine":true,"rev":9}}"#
            ),
            Ok(HubMessage::Welcome { talk: Some(t), .. })
                if t.state == TalkState::Reply && t.mine == Some(true) && t.rev == Some(9)
        ));
        for odd in [
            r#""thinking""#,
            r#"{"t":"talk","state":"singing"}"#,
            r#"{"t":"talk","state":"idle","rev":-1}"#,
        ] {
            let json =
                alloc::format!(r#"{{"t":"welcome","v":3,"hub":"0.1","now":5,"talk":{odd}}}"#);
            assert!(
                matches!(
                    HubMessage::parse(&json),
                    Ok(HubMessage::Welcome { talk: None, .. })
                ),
                "{odd}"
            );
        }
        // #94: the hub's time zone; one out of range counts as none.
        assert_eq!(
            HubMessage::parse(r#"{"t":"welcome","v":2,"hub":"0.1","now":5,"utcOffset":60}"#)
                .unwrap(),
            HubMessage::Welcome {
                v: 2,
                hub: "0.1".into(),
                now: 5,
                utc_offset: Some(60),
                name: None,
                talk: None,
            }
        );
        // #147: the device's name in the hub's list, for its own screens; an empty one is none.
        assert!(matches!(
            HubMessage::parse(r#"{"t":"welcome","v":3,"hub":"0.1","now":5,"name":"kitchen"}"#),
            Ok(HubMessage::Welcome { name: Some(n), .. }) if n == "kitchen"
        ));
        assert!(matches!(
            HubMessage::parse(r#"{"t":"welcome","v":3,"hub":"0.1","now":5,"name":" "}"#),
            Ok(HubMessage::Welcome { name: None, .. })
        ));
        assert!(matches!(
            HubMessage::parse(r#"{"t":"welcome","v":2,"hub":"0.1","now":5,"utcOffset":9999}"#),
            Ok(HubMessage::Welcome {
                utc_offset: None,
                ..
            })
        ));
        assert_eq!(
            HubMessage::parse(
                r#"{"t":"challenge","v":2,"hubId":"oKGio6SlpqeoqaqrrK2urw","nonce":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}"#
            )
            .unwrap(),
            HubMessage::Challenge {
                v: 2,
                hub_id: "oKGio6SlpqeoqaqrrK2urw".into(),
                nonce: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8".into()
            }
        );
        assert_eq!(
            HubMessage::parse(r#"{"t":"audio","x":1}"#).unwrap(),
            HubMessage::Unknown
        );
        assert!(HubMessage::parse(r#"{"t":"define","id":"w"}"#).is_err());
        assert!(HubMessage::parse("not json").is_err());
    }

    #[test]
    fn writes_hello_and_events() {
        let h = Hello::new("desk", "0.0.0").to_json();
        assert!(h.starts_with(r#"{"t":"hello","v":2,"device":"desk","profile":"square-240""#));
        assert!(h.contains(r#""catalog":2"#));
        assert!(
            h.contains(r#""elements":["Label","Headline","Value","Detail","Bar","List","Choice"]"#)
        );
        assert!(
            !h.contains("key") && !h.contains("sig"),
            "unsigned: no key, no sig"
        );
        let signed = Hello {
            key: Some("k"),
            sig: Some("s"),
            ..Hello::new("desk", "0.0.0")
        };
        assert!(signed.to_json().ends_with(r#""key":"k","sig":"s"}"#));
        let e = Event::Choose {
            widget: "w".into(),
            element: "choice".into(),
            value: "yes".into(),
            rev: None,
        };
        assert_eq!(
            e.to_json(Some(7)),
            r#"{"element":"choice","kind":"choose","n":7,"t":"event","value":"yes","widget":"w"}"#
        );
        // #100: the widget's revision the device answered, to a hub that reads it.
        let e = Event::Choose {
            widget: "w".into(),
            element: "choice".into(),
            value: "yes".into(),
            rev: Some(3),
        };
        assert_eq!(
            e.to_json(None),
            r#"{"element":"choice","kind":"choose","rev":3,"t":"event","value":"yes","widget":"w"}"#
        );
    }
}
