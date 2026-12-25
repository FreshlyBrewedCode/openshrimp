//! The device protocol (`packages/protocol`): hub messages parsed from the wire JSON, device
//! messages written to it. `no_std + alloc` (serde_json without std). Lenient as the protocol
//! asks: unknown fields and unknown message types are ignored, so a newer hub works with an
//! older device inside one protocol version.

use alloc::string::{String, ToString};
use alloc::vec::Vec;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use serde_json::{Map, Value};

use crate::tokens::{Status, Step, Surface};
use crate::widget::{json_error, text_of, Badge, Element, PatchSet, Widget, WidgetKind, WireProps};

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
    /// Widgets on the shelf (ADR 0017): put away while alive. The hint shows for it.
    #[serde(default)]
    pub shelf: Option<u32>,
    /// What the control centre's tile "Clear" takes (#255): the widgets a `clear` puts away (all
    /// but the open questions). None at 0 and from an older hub: the tile is muted and no `clear`
    /// is sent (an older hub would refuse the event).
    #[serde(default)]
    pub clearable: Option<u32>,
    #[serde(default, deserialize_with = "lenient_dots")]
    pub dots: Option<SceneDots>,
}

impl Scene {
    pub fn parse(json: &str) -> Result<Scene, String> {
        serde_json::from_str(json).map_err(json_error)
    }

    /// The widgets on the screen for the tile "Clear" (#255): those drawn (a focus with dots
    /// counts every widget its dots step through, the panes of a stack or an accordion, never the
    /// open shelf's own widget) and those waiting for room (`overflow`), which Clear takes too.
    pub fn on_screen(&self) -> u32 {
        let drawn = match &self.dots {
            Some(d) => d.statuses.len() as u32,
            None => {
                self.panes
                    .iter()
                    .filter(|p| p.widget != crate::shelf::SHELF_WIDGET)
                    .count() as u32
                    + self
                        .peek
                        .as_ref()
                        .filter(|k| self.panes.iter().all(|p| p.widget != k.widget))
                        .map_or(0, |_| 1)
            }
        };
        drawn + self.overflow.unwrap_or(0)
    }

    /// The widget the screen shows alone, full screen, with nothing rising over it: where a
    /// grid's pointer takes left and right (#215). A focus shows one pane; so does a widget
    /// alone. The open shelf (#252) stays the buttons' under a peek: a question waiting there
    /// peeks over it for as long as it is open, and the shelf keeps its bar and its choice.
    pub fn alone_full(&self) -> Option<&str> {
        match self.panes.as_slice() {
            [p] if p.size == Step::Full
                && (self.peek.is_none() || p.widget == crate::shelf::SHELF_WIDGET) =>
            {
                Some(&p.widget)
            }
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Hub → device

#[derive(Deserialize)]
struct RawElement<'a> {
    key: String,
    #[serde(rename = "type")]
    ty: String,
    /// JSON text until the type says how to read it ([`Element::from_wire`]), borrowed from the
    /// message (no copy).
    #[serde(default, borrow)]
    props: Option<&'a RawValue>,
}

/// A `define` as the wire has it. `define` and `patch` (the large messages) are read as plain
/// structs: through the tagged [`Raw`] serde would first copy the whole message into a buffer
/// of its own (the device's heap, #215).
#[derive(Deserialize)]
struct RawDefine<'a> {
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
    #[serde(borrow)]
    elements: Vec<RawElement<'a>>,
}

#[derive(Deserialize)]
struct RawPatch {
    id: String,
    rev: u32,
    set: PatchSet,
}

/// Serde also accepts positional arrays for structs. Editable rows and
/// offers must arrive as named fields, exactly as the protocol specifies.
pub(crate) fn object<'a, T: Deserialize<'a>>(raw: &'a RawValue) -> Result<T, String> {
    if !raw.get().starts_with('{') {
        return Err("expected an object".into());
    }
    serde_json::from_str(raw.get()).map_err(json_error)
}

/// Same bound as the catalog's ENTITIES_MAX and the protocol's grids message.
pub(crate) const ENTITIES_MAX: usize = 32;

/// Reject the 33rd entry before decoding it. A length check after collecting
/// thousands of tiny values in a single frame can already exhaust the heap.
fn bounded<'de, D, T>(d: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    bounded_list::<_, _, ENTITIES_MAX>(d)
}

pub(crate) fn bounded_list<'de, D, T, const MAX: usize>(d: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    use serde::de::{Error, IgnoredAny, SeqAccess, Visitor};
    struct List<T, const MAX: usize>(core::marker::PhantomData<T>);
    impl<'de, T: Deserialize<'de>, const MAX: usize> Visitor<'de> for List<T, MAX> {
        type Value = Vec<T>;
        fn expecting(&self, f: &mut core::fmt::Formatter) -> core::fmt::Result {
            write!(f, "at most {MAX} entries")
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
            let mut list = Vec::new();
            while list.len() < MAX {
                match seq.next_element()? {
                    Some(v) => list.push(v),
                    None => return Ok(list),
                }
            }
            if seq.next_element::<IgnoredAny>()?.is_some() {
                return Err(A::Error::invalid_length(MAX + 1, &self));
            }
            Ok(list)
        }
    }
    d.deserialize_seq(List::<T, MAX>(core::marker::PhantomData))
}

// Keep explicit null ("clear") distinct from an absent field ("leave alone").
fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<&'de str>, D::Error> {
    <&RawValue>::deserialize(d).map(|v| Some(v.get()))
}

/// A change to one Entities element (#285). The item JSON borrows the frame until
/// the widget has applied it. Even a burst changing every item needs no second grid.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct GridChange<'a> {
    pub id: String,
    pub rev: u32,
    #[serde(rename = "nextRev")]
    pub next_rev: Option<u32>,
    pub key: String,
    #[serde(default, borrow, deserialize_with = "present")]
    pub name: Option<&'a str>,
    #[serde(default, borrow, deserialize_with = "present")]
    pub count: Option<&'a str>,
    #[serde(borrow, deserialize_with = "raw_items")]
    pub upsert: Vec<&'a str>,
    #[serde(default, borrow, deserialize_with = "present")]
    order: Option<&'a str>,
}

impl GridChange<'_> {
    /// Borrow the order until this change is applied. Only one grid's ids are live at once.
    pub(crate) fn read_order(&self) -> Result<Option<Vec<String>>, &'static str> {
        self.order
            .map(|raw| {
                bounded(&mut serde_json::Deserializer::from_str(raw)).map_err(|_| "invalid order")
            })
            .transpose()
    }
}

fn raw_items<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<&'de str>, D::Error> {
    let items: Vec<&RawValue> = bounded(d)?;
    Ok(items.into_iter().map(RawValue::get).collect())
}

#[derive(Deserialize)]
struct Grids<'a> {
    #[serde(borrow, deserialize_with = "bounded")]
    changes: Vec<GridChange<'a>>,
}

/// Only the message's type, read first (nothing else is kept).
#[derive(Deserialize)]
struct Tag<'a> {
    #[serde(borrow)]
    t: alloc::borrow::Cow<'a, str>,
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
        #[serde(default, deserialize_with = "lenient_level")]
        shelf: u8,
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
    /// The lifeline (`crate::update::lifeline`): the hub does not serve this version fully.
    Lifeline {
        v: u32,
        oldest: u32,
        hub: String,
        #[serde(default)]
        firmware: Vec<RawImage>,
    },
    #[serde(other)]
    Unknown,
}

/// One image of a `lifeline` message, as on the wire.
#[derive(Deserialize)]
struct RawImage {
    board: String,
    version: String,
    order: u32,
    image: String,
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
/// `welcome`'s `shelf`: a small whole number; anything else reads as 0 (an older hub's).
fn lenient_level<'de, D: Deserializer<'de>>(d: D) -> Result<u8, D::Error> {
    let v = Value::deserialize(d)?;
    Ok(v.as_u64().and_then(|n| u8::try_from(n).ok()).unwrap_or(0))
}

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
pub enum HubMessage<'a> {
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
        /// What the hub's shelf takes from a device (ADR 0017): 1, a `dismiss` on a living widget
        /// hides it (#251). 0 from an older hub: only a notice is sent away.
        shelf: u8,
    },
    Define(Widget),
    Patch {
        id: String,
        rev: u32,
        set: PatchSet,
    },
    Grids(Vec<GridChange<'a>>),
    InvalidGrids,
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
    /// The hub does not serve this core's protocol version fully: the lifeline
    /// (`crate::update::lifeline`). Images whose hash does not read are left out.
    Lifeline(crate::update::lifeline::Lifeline),
    /// The owner's phone asks about the networks (ADR 0019, [`crate::setup::NetworkRequest`]):
    /// heard only on the encrypted link to the pinned hub. One without a usable id reads as
    /// [`HubMessage::Unknown`].
    #[cfg(feature = "link")]
    Networks(crate::setup::NetworkRequest),
    /// A message type this core does not know (a newer hub): ignore it.
    Unknown,
}

impl<'a> HubMessage<'a> {
    /// A `define` from the wire: each element read for its type ([`Element::from_wire`]).
    fn define(d: RawDefine<'_>, checklist: bool) -> Result<Self, String> {
        let RawDefine {
            id,
            rev,
            status,
            surface,
            kind,
            mark,
            since,
            elements,
        } = d;
        let empty = WireProps::from_json("{}")?;
        let mut els = Vec::with_capacity(elements.len());
        for e in elements {
            let props = e.props.unwrap_or(&empty.0);
            if checklist && e.ty == "List" {
                els.push(Element {
                    key: e.key,
                    kind: crate::widget::checklist(props)?,
                });
            } else {
                els.push(Element::from_wire(e.key, &e.ty, props)?);
            }
        }
        Ok(HubMessage::Define(Widget {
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
            elements: els,
        }))
    }

    /// Parses one frame from the hub.
    pub fn parse(json: &'a str) -> Result<Self, String> {
        let tag: Tag = serde_json::from_str(json).map_err(json_error)?;
        Self::parse_tagged(json, &tag.t, false)
    }

    pub(crate) fn parse_tagged(json: &'a str, tag: &str, checklist: bool) -> Result<Self, String> {
        match tag {
            "define" => {
                let d: RawDefine = serde_json::from_str(json).map_err(json_error)?;
                return HubMessage::define(d, checklist);
            }
            "grids" => {
                return Ok(match serde_json::from_str::<Grids>(json) {
                    Ok(grids) if !grids.changes.is_empty() => Self::Grids(grids.changes),
                    _ => Self::InvalidGrids,
                });
            }
            "patch" => {
                let RawPatch { id, rev, set } = serde_json::from_str(json).map_err(json_error)?;
                return Ok(HubMessage::Patch { id, rev, set });
            }
            // Its errors never carry the frame's words: it may hold a password.
            #[cfg(feature = "link")]
            "networks" => {
                return Ok(crate::setup::NetworkRequest::parse(json)
                    .map_or(HubMessage::Unknown, HubMessage::Networks));
            }
            _ => {}
        }
        let raw: Raw = serde_json::from_str(json).map_err(json_error)?;
        Ok(match raw {
            Raw::Challenge { v, hub_id, nonce } => HubMessage::Challenge { v, hub_id, nonce },
            Raw::Welcome {
                v,
                hub,
                now,
                utc_offset,
                name,
                talk,
                shelf,
            } => HubMessage::Welcome {
                v,
                hub,
                now,
                // Out of the zones there are: as if none were sent.
                utc_offset: utc_offset.filter(|m| (-720..=840).contains(m)),
                // A name the screens can carry: at most 64 characters, none empty.
                name: name.filter(|n| !n.trim().is_empty() && n.chars().count() <= 64),
                talk,
                shelf,
            },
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
            Raw::Lifeline {
                v,
                oldest,
                hub,
                firmware,
            } => HubMessage::Lifeline(crate::update::lifeline::Lifeline {
                v,
                oldest,
                hub,
                images: firmware
                    .into_iter()
                    .filter_map(|i| {
                        Some(crate::update::lifeline::HubImage {
                            image: from_hex(&i.image)?,
                            board: i.board,
                            version: i.version,
                            order: i.order,
                        })
                    })
                    .collect(),
            }),
            Raw::Unknown => HubMessage::Unknown,
        })
    }
}

/// A fixed number of bytes from lowercase hex digits.
pub(crate) fn from_hex<const N: usize>(s: &str) -> Option<[u8; N]> {
    let b = s.as_bytes();
    if b.len() != 2 * N {
        return None;
    }
    let digit = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    };
    let mut out = [0u8; N];
    for (i, o) in out.iter_mut().enumerate() {
        *o = digit(b[2 * i])? << 4 | digit(b[2 * i + 1])?;
    }
    Some(out)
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
    /// Echoed only to a hub offering grid patches. Older hubs read hello strictly.
    #[serde(rename = "gridPatches", skip_serializing_if = "Option::is_none")]
    pub grid_patches: Option<bool>,
    #[serde(skip)]
    rows_offered: bool,
    #[serde(rename = "rowEdits", skip_serializing_if = "Option::is_none")]
    row_edits: Option<bool>,
    /// The device takes `networks` requests (ADR 0019). Echoed only to a hub offering them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub networks: Option<bool>,
    pub touch: bool,
    pub audio: bool,
    /// The device plays the hub's speech ([`crate::speaker`]; [`Hello::echo_speaker`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker: Option<bool>,
    pub buttons: u8,
    pub firmware: &'a str,
    /// The device's public key and its signature of the challenge (unpadded base64url); both
    /// or neither. Unsigned devices get in on the hub's loopback listener only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sig: Option<&'a str>,
    /// The running image's SHA-256 (lowercase hex) and its order (ADR 0015): sent only to a hub
    /// whose `hub` message carried `lifeline` (an older hub's `hello` is strict).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<u32>,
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
            grid_patches: None,
            rows_offered: false,
            row_edits: None,
            networks: None,
            touch: true,
            audio: false,
            speaker: None,
            buttons: 3,
            firmware,
            key: None,
            sig: None,
            image: None,
            order: None,
        }
    }

    /// Speak the version and optional extensions both peers understand. The
    /// clear-text link has no intro. Older hubs reject extra fields in hello.
    pub fn for_link(
        device: &'a str,
        firmware: &'a str,
        intro: Option<&HubIntro>,
        grid_patches: bool,
    ) -> Self {
        let mut hello = Self::new(device, firmware);
        if let Some(hub) = intro {
            hello.v = hello_version(hub.v);
            hello.rows_offered = hub.v >= 3 && hub.row_edits;
            hello.grid_patches = (grid_patches && hub.grid_patches).then_some(true);
            // An intro comes only from the pinned hub's handshake.
            hello.networks = (cfg!(feature = "link") && hub.v >= 3 && hub.networks).then_some(true);
        }
        hello
    }

    /// Says that this device can speak, only to a hub that offered it in the encrypted
    /// handshake (an older hub reads `hello` strictly).
    pub fn echo_speaker(&mut self, intro: Option<&HubIntro>) {
        self.speaker = intro
            .is_some_and(|hub| hub.v >= 3 && hub.speaker)
            .then_some(true);
    }

    /// Opt in only from the pinned, encrypted handshake when the caller can handle
    /// checklist input. Pass the receipt once to [`crate::hub::Hub::begin_rows`]
    /// on that same connection. The ordinary `to_json` always stays read-only.
    pub fn to_json_with_rows(mut self) -> (String, Option<RowLink>) {
        let ready = self.rows_offered
            && self.v == 3
            && self.catalog == 2
            && self.touch
            && self.elements.contains(&"List")
            && self.key.is_some()
            && self.sig.is_some();
        self.row_edits = ready.then_some(true);
        (self.to_json(), ready.then_some(RowLink(())))
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
}

/// Evidence that this link's signed hello echoed the checklist capability.
pub struct RowLink(());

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
    /// The shelf (#252), only to a hub whose `welcome` carried `shelf` 2 or more. `open`: open
    /// it (the ladder's second step, the hold on an even split, the edge swipe), or, while it is
    /// open, it is in use (its pointer stepped: the hub's calm time starts again; at most every
    /// [`crate::shelf::IN_USE_EVERY_MS`]). Not `open`: the device covered it (the tiles opened),
    /// the hub closes it. On the wire `open` is written only when false.
    Shelf {
        open: bool,
    },
    /// The control centre's tile "Clear" (#255): the hub puts everything away (what is finished
    /// is dismissed, what is alive hidden, an open question spared). Sent only while the hub's
    /// last scene carried `clearable`.
    Clear,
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
            Event::Shelf { open } => {
                put("kind", "shelf".into());
                if !open {
                    put("open", false.into());
                }
            }
            Event::Clear => put("kind", "clear".into()),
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

/// The protocol version of the encrypted link (`shrimp_link::VERSION`): frame 1's version byte
/// and the signed payload's version. Frozen (the lifeline, `crate::update::lifeline`).
pub const LINK_PROTOCOL_VERSION: u32 = 3;

/// The message version this core speaks inside the encrypted link (N; `PROTOCOL_VERSION` in
/// `packages/protocol`). It speaks N−1 too.
pub const MESSAGES_VERSION: u32 = 3;

/// The `hello.v` to say to a hub whose `hub` message said `hub` (its newest version): the hub's
/// own when it is this core's N−1 (this core speaks it too), else this core's N (a hub serves its
/// N and N−1 fully, and keeps the lifeline for any other).
pub fn hello_version(hub: u32) -> u32 {
    // Checked: a hub that says u32::MAX is not this core's N−1 (and must not overflow).
    if hub.checked_add(1) == Some(MESSAGES_VERSION) {
        hub
    } else {
        MESSAGES_VERSION
    }
}

/// The payload of the hub's handshake message (frame 2): who the hub is. `hub_id` is unpadded
/// base64url, as on the wire.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct HubIntro {
    t: String,
    pub v: u32,
    #[serde(rename = "hubId")]
    pub hub_id: String,
    pub name: String,
    /// The lifeline's revision: this hub serves N and N−1, keeps the lifeline for any other
    /// version, and reads `hello`'s `image` and `order`. None from an older hub.
    #[serde(default)]
    pub lifeline: Option<u32>,
    /// This hub can send patches by item id and accepts hello.gridPatches.
    #[serde(default, rename = "gridPatches")]
    pub grid_patches: bool,
    #[serde(default, rename = "rowEdits")]
    pub row_edits: bool,
    /// This hub can ask about the device's networks and reads `hello.networks`.
    #[serde(default)]
    pub networks: bool,
    /// This hub can send speech and reads `hello.speaker`.
    #[serde(default)]
    pub speaker: bool,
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
        serde_json::from_str(json).map_err(json_error)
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
    fn writes_the_clear_event_and_reads_the_count() {
        assert_eq!(
            Event::Clear.to_json(Some(9)),
            r#"{"kind":"clear","n":9,"t":"event"}"#
        );
        let scene = |extra: &str| {
            Scene::parse(&alloc::format!(
                r#"{{"profile":"square-240","layout":"stack","direction":"vertical","panes":[
                    {{"widget":"a","size":"half","length":118,"surface":"grey"}},
                    {{"widget":"b","size":"half","length":118,"surface":"orange"}}]{extra}}}"#
            ))
            .unwrap()
        };
        let s = scene(r#","clearable":1,"overflow":2"#);
        assert_eq!((s.clearable, s.on_screen()), (Some(1), 4));
        // An older hub's scene: none.
        assert_eq!(scene("").clearable, None);
        // A focus counts what its dots step through; the open shelf is not a widget on screen.
        let focus = Scene::parse(
            r#"{"profile":"square-240","layout":"focus","panes":[
                {"widget":"a","size":"full","length":240,"surface":"grey"}],
                "peek":{"widget":"q","edge":"bottom","size":"strip","length":34,"surface":"orange"},
                "dots":{"at":0,"statuses":["working","needs-you","calm"]},"clearable":2}"#,
        )
        .unwrap();
        assert_eq!(focus.on_screen(), 3);
        let shelf = Scene::parse(
            r#"{"profile":"square-240","layout":"focus","panes":[
                {"widget":"os:shelf","size":"full","length":240,"surface":"black"}],
                "peek":{"widget":"q","edge":"bottom","size":"strip","length":34,"surface":"orange"}}"#,
        )
        .unwrap();
        assert_eq!(shelf.on_screen(), 1);
    }

    #[test]
    fn writes_the_shelf_event() {
        assert_eq!(
            Event::Shelf { open: true }.to_json(Some(7)),
            r#"{"kind":"shelf","n":7,"t":"event"}"#
        );
        assert_eq!(
            Event::Shelf { open: false }.to_json(Some(8)),
            r#"{"kind":"shelf","n":8,"open":false,"t":"event"}"#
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
    fn parses_entities_and_drops_an_item_it_cannot_read() {
        let HubMessage::Define(mut w) = HubMessage::parse(
            r#"{"t":"define","id":"agents","rev":1,"status":"working","kind":"agent","elements":[{"key":"agents","type":"Entities","props":{"items":[
              {"id":"s-1","name":"docs","headline":"Delete the dist folder?","status":"needs-you","since":"40s"},
              {"id":"s-2","name":"infra","headline":"Deploy stopped at migrate","status":"notice","mark":"cross","kind":"device","since":{"$elapsed":"2026-12-04T17:56:48Z"}},
              {"id":"s-3","name":"web","headline":"Updating the dependencies","status":"busy"}
            ]}}]}"#,
        )
        .unwrap() else {
            panic!("not a define")
        };
        let Kind::Entities { items, pointer, .. } = &w.elements[0].kind else {
            panic!("not Entities")
        };
        assert_eq!(w.elements[0].kind.type_name(), "Entities");
        assert_eq!(items.len(), 2, "the item with an unknown status is dropped");
        assert_eq!(items[0].id, "s-1");
        assert_eq!(items[0].status, Status::NeedsYou);
        assert_eq!(items[0].mark, None);
        assert_eq!(items[0].kind, None);
        assert_eq!(items[1].mark, Some(Badge::Cross));
        assert_eq!(items[1].kind, Some(WidgetKind::Device));
        assert!(matches!(
            items[1].since,
            Some(Text::Time(TimeText::Elapsed { .. }))
        ));
        assert_eq!(*pointer, 0, "a first version points at the first item");
        assert!(
            w.next_change(0).is_none(),
            "only the pointed item's time is on screen"
        );
        if let Kind::Entities { pointer, .. } = &mut w.elements[0].kind {
            *pointer = 1;
        }
        assert!(
            w.next_change(0).is_none(),
            "two items are text rows: no time is drawn (`Widget::next_change_in`)"
        );
        assert!(HubMessage::parse(
            r#"{"t":"define","id":"a","rev":1,"status":"calm","elements":[{"key":"a","type":"Entities","props":{"items":[]}}]}"#
        )
        .is_err());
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
        other.insert(
            "v".into(),
            WireProps::from_json(r#"{"text":"old"}"#).unwrap(),
        );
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
                shelf: 0,
            }
        );
        // #251: the hub's shelf level; anything but a small number reads as an older hub's.
        for (field, level) in [
            (r#","shelf":1"#, 1),
            (r#","shelf":2"#, 2),
            (r#","shelf":"yes""#, 0),
            (r#","shelf":999"#, 0),
            ("", 0),
        ] {
            let text = alloc::format!(r#"{{"t":"welcome","v":3,"hub":"0.1","now":5{field}}}"#);
            let m = HubMessage::parse(&text);
            assert!(
                matches!(m, Ok(HubMessage::Welcome { shelf, .. }) if shelf == level),
                "{field}"
            );
        }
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
                shelf: 0,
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
    fn only_a_hub_that_offers_grid_patches_gets_the_echo() {
        let hello = |intro| Hello::for_link("device", "test", intro, true).to_json();
        let old = HubIntro::parse(br#"{"t":"hub","v":3,"hubId":"test","name":"Hub","lifeline":1}"#)
            .unwrap();
        let new = HubIntro::parse(
            br#"{"t":"hub","v":3,"hubId":"test","name":"Hub","lifeline":1,"gridPatches":true}"#,
        )
        .unwrap();
        assert!(!hello(None).contains("gridPatches"));
        assert!(!hello(Some(&old)).contains("gridPatches"));
        assert!(hello(Some(&new)).contains(r#""gridPatches":true"#));
    }

    #[test]
    fn only_a_hub_that_offers_networks_gets_the_echo() {
        let hello = |v: u32, more: &str| {
            let json = alloc::format!(r#"{{"t":"hub","v":{v},"hubId":"test","name":"Hub"{more}}}"#);
            let intro = HubIntro::parse(json.as_bytes()).unwrap();
            Hello::for_link("device", "test", Some(&intro), true).to_json()
        };
        let offer = r#","networks":true"#;
        assert_eq!(
            hello(3, offer).contains(r#""networks":true"#),
            cfg!(feature = "link")
        );
        assert!(!hello(3, "").contains("networks"));
        assert!(!hello(3, r#","networks":false"#).contains("networks"));
        assert!(!hello(2, offer).contains("networks"));
        // The clear-text link has no intro.
        let plain = Hello::for_link("device", "test", None, true).to_json();
        assert!(!plain.contains("networks"));
    }

    #[test]
    fn only_a_hub_that_offers_speech_hears_of_the_speaker() {
        let hello = |v: u32, more: &str, speaks: bool| {
            let json = alloc::format!(r#"{{"t":"hub","v":{v},"hubId":"test","name":"Hub"{more}}}"#);
            let intro = HubIntro::parse(json.as_bytes()).unwrap();
            let mut h = Hello::for_link("device", "test", Some(&intro), true);
            if speaks {
                h.echo_speaker(Some(&intro));
            }
            h.to_json()
        };
        let offer = r#","speaker":true"#;
        assert!(hello(3, offer, true).contains(r#""audio":false,"speaker":true"#));
        assert!(!hello(3, offer, false).contains("speaker"));
        assert!(!hello(3, "", true).contains("speaker"));
        assert!(!hello(3, r#","speaker":false"#, true).contains("speaker"));
        assert!(!hello(2, offer, true).contains("speaker"));
        let mut plain = Hello::for_link("device", "test", None, true);
        plain.echo_speaker(None);
        assert!(!plain.to_json().contains("speaker"));
    }

    #[test]
    fn writes_hello_and_events() {
        let h = Hello::new("desk", "0.0.0").to_json();
        assert!(h.starts_with(r#"{"t":"hello","v":2,"device":"desk","profile":"square-240""#));
        assert!(h.contains(r#""catalog":2"#));
        assert!(h.contains(
            r#""elements":["Label","Headline","Value","Detail","Bar","List","Choice","Entities"]"#
        ));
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

    /// ADR 0015's frozen lifeline core (open point 4: its recommendation, not decided):
    /// `packages/protocol/lifeline.frozen.json`, which the protocol package's test also reads.
    const FROZEN: &str = include_str!("../../../packages/protocol/lifeline.frozen.json");

    /// The keys of one JSON object message.
    fn keys(json: &str) -> alloc::vec::Vec<String> {
        match serde_json::from_str::<Value>(json).unwrap() {
            Value::Object(o) => o.keys().cloned().collect(),
            _ => panic!("not an object: {json}"),
        }
    }

    #[test]
    fn the_frozen_lifeline_reads() {
        let frozen: Value = serde_json::from_str(FROZEN).unwrap();
        // The link and the sign-in this core signs with stay as frozen.
        assert_eq!(frozen["link"]["version"], LINK_PROTOCOL_VERSION);
        #[cfg(feature = "link")]
        assert_eq!(
            frozen["signIn"]["version"],
            u32::from(crate::link::shrimp_link::VERSION)
        );
        assert_eq!(frozen["imageChunk"]["kind"], crate::update::CHUNK_FRAME);
        assert_eq!(
            frozen["imageChunk"]["headerBytes"],
            crate::update::CHUNK_HEADER
        );
        assert_eq!(frozen["imageChunk"]["maxData"], crate::update::CHUNK_MAX);
        assert_eq!(frozen["manifest"]["bytes"], shrimp_manifest::BYTES);
        assert_eq!(
            frozen["manifest"]["context"],
            core::str::from_utf8(shrimp_manifest::CONTEXT).unwrap()
        );
        assert_eq!(
            frozen["manifest"]["signedBytes"],
            shrimp_manifest::SIGNED_BYTES
        );
        // The sign-in: its separator, its length, and one payload byte for byte.
        let si = &frozen["signIn"];
        assert_eq!(
            si["context"],
            core::str::from_utf8(crate::sign_in::DOMAIN).unwrap()
        );
        assert_eq!(si["payloadBytes"], crate::sign_in::PAYLOAD_LEN);
        let bytes = |k: &str| -> Vec<u8> {
            let h = si["vector"][k]
                .as_str()
                .unwrap_or_else(|| panic!("signIn.vector.{k}"));
            (0..h.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&h[i..i + 2], 16).unwrap())
                .collect()
        };
        let payload = crate::sign_in::payload(
            si["vector"]["v"].as_u64().unwrap() as u32,
            &bytes("hubId").try_into().unwrap(),
            &bytes("nonce").try_into().unwrap(),
            &bytes("key").try_into().unwrap(),
        );
        assert_eq!(payload.to_vec(), bytes("payload"));
        // Every frozen message is in the file: one that went missing fails, never skips.
        const HUB_SENDS: [&str; 6] = [
            "hub",
            "error",
            "lifeline",
            "update",
            "update-cancel",
            "firmware-key",
        ];
        const DEVICE_SENDS: [&str; 4] =
            ["hello", "update-state", "update-request", "firmware-trust"];
        for t in HUB_SENDS.iter().chain(DEVICE_SENDS.iter()) {
            assert!(
                frozen["messages"][t]["required"].is_array()
                    && frozen["messages"][t]["properties"].is_object(),
                "the frozen message {t} is missing from lifeline.frozen.json"
            );
        }
        let vectors = frozen["vectors"].as_array().unwrap();
        for t in HUB_SENDS {
            assert!(
                vectors.iter().any(|v| v["t"] == t),
                "no frozen vector for {t}"
            );
        }
        // Every hub → device vector reads as what it is, a field nobody knows yet included.
        for v in vectors {
            let t = v["t"].as_str().unwrap();
            let text = v.to_string();
            if !HUB_SENDS.contains(&t) {
                continue;
            }
            if t == "hub" {
                let intro = HubIntro::parse(text.as_bytes()).expect("the hub message reads");
                assert_eq!(intro.lifeline, Some(1));
                continue;
            }
            let m = HubMessage::parse(&text).unwrap_or_else(|e| panic!("{text}: {e}"));
            let ok = match (t, &m) {
                ("error", HubMessage::Error { code, fatal, .. }) => code == "version" && !fatal,
                ("lifeline", HubMessage::Lifeline(l)) => {
                    l.v == 3 && l.oldest == 2 && l.images.len() == 1 && l.images[0].order == 7
                }
                ("update", HubMessage::Update(o)) => o.id == 7,
                ("update-cancel", HubMessage::UpdateCancel { id }) => *id == 7,
                ("firmware-key", HubMessage::FirmwareKey(_)) => true,
                _ => false,
            };
            assert!(ok, "{t} read as {m:?}");
        }
        // What this core writes on the lifeline carries the frozen fields and nothing else.
        let image = Some("5c".repeat(32));
        let hello = Hello {
            key: Some("k"),
            sig: Some("s"),
            image: image.clone(),
            order: Some(4),
            ..Hello::new("desk", "0.3.0+5c5c5c5")
        }
        .to_json();
        let written = [
            (
                "update-request",
                crate::update::lifeline::request_json(&[0x5c; 32]),
            ),
            (
                "update-state",
                crate::update::Out::Pull {
                    id: 1,
                    offset: 0,
                    credit: 8,
                }
                .to_json()
                .unwrap(),
            ),
            (
                "update-state",
                crate::update::Report::RolledBack {
                    id: Some(1),
                    order: 4,
                    image: [1; 32],
                    reason: crate::update::Reason::Timeout,
                }
                .to_json(),
            ),
            (
                "firmware-trust",
                crate::update::trust::Reply {
                    key: [2; 32],
                    answer: crate::update::trust::Answer::Trusted,
                }
                .to_json(),
            ),
        ];
        for (t, json) in written {
            let m = &frozen["messages"][t];
            for k in keys(&json) {
                assert!(m["properties"].get(&k).is_some(), "{t}: {k} is not frozen");
            }
            for r in m["required"].as_array().unwrap() {
                assert!(
                    keys(&json).contains(&r.as_str().unwrap().into()),
                    "{t}: no {r}"
                );
            }
        }
        // `hello`: every frozen field it carries is frozen as it is; the rest is version N's.
        let frozen_hello = &frozen["messages"]["hello"];
        for r in frozen_hello["required"].as_array().unwrap() {
            assert!(
                keys(&hello).contains(&r.as_str().unwrap().into()),
                "hello: no {r}"
            );
        }
        assert!(hello.contains(r#""image":"5c5c"#) && hello.contains(r#""order":4"#));
    }

    #[test]
    fn the_version_said_in_hello_follows_the_hub() {
        // Its own N to a hub of N or newer, or of N−2 and older (the lifeline); N−1 to a hub of N−1.
        assert_eq!(hello_version(MESSAGES_VERSION), MESSAGES_VERSION);
        assert_eq!(hello_version(MESSAGES_VERSION + 1), MESSAGES_VERSION);
        assert_eq!(hello_version(MESSAGES_VERSION - 1), MESSAGES_VERSION - 1);
        assert_eq!(hello_version(MESSAGES_VERSION - 2), MESSAGES_VERSION);
        assert_eq!(hello_version(u32::MAX), MESSAGES_VERSION);
        assert_eq!(hello_version(0), MESSAGES_VERSION);
        // Without the lifeline the hub hears neither `image` nor `order` (an older hub's `hello`
        // is strict): the fields are left out when unset.
        let h = Hello::new("desk", "0.0.0").to_json();
        assert!(!h.contains("image") && !h.contains("order"));
    }

    #[test]
    fn an_unknown_message_and_a_lifeline_image_that_does_not_read_are_ignored() {
        assert_eq!(
            HubMessage::parse(r#"{"t":"from-the-future","x":{"y":1}}"#),
            Ok(HubMessage::Unknown)
        );
        let l = HubMessage::parse(
            r#"{"t":"lifeline","v":3,"oldest":2,"hub":"0.2.0","firmware":[{"board":"b","version":"1","order":1,"image":"nothex"}]}"#,
        )
        .unwrap();
        assert!(matches!(l, HubMessage::Lifeline(ref l) if l.images.is_empty()));
    }
}
