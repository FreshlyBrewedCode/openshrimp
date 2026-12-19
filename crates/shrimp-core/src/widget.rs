//! A compiled widget as the device holds it: the protocol's `define`, its elements in keep-order
//! with typed props, and `patch` applied on top. Elements this core does not draw yet are kept
//! as [`Kind::Other`] (the hub replaces them by their fallbacks when the device's `hello` says
//! so, see [`DRAWN`]); the layout skips them.
//!
//! Adding an element: a variant of [`Kind`], its props in [`Kind::parse`], its type in
//! [`DRAWN`], and its place in the layout (`layout/`).

use alloc::boxed::Box;
use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt;

use serde::de::{self, Deserialize, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::value::RawValue;
use serde_json::{Map, Value};

use crate::time::{parse_timestamp, Ms, Progress, TimeFormat, TimeText};
use crate::tokens::{Status, Surface};

/// The catalog's element types (`ELEMENT_TYPES` in `packages/schema`, catalog version 2).
pub const ELEMENT_TYPES: [&str; 18] = [
    "Label",
    "Headline",
    "Value",
    "Unit",
    "Detail",
    "Bar",
    "EdgeGauge",
    "Steps",
    "List",
    "Toggle",
    "Choice",
    "Trend",
    "Celebrate",
    "ScanCode",
    "ShortCode",
    "Handoff",
    "PhoneOption",
    "Entities",
];

/// The catalog version this core implements (`SCHEMA_VERSION` in `packages/schema`): the
/// device's `hello` announces it, and a hub on another version refuses the device.
pub const CATALOG: u32 = 2;

/// The elements this core draws, for the device's `hello`: what agent status and asks use. The
/// byline (kind icon, badge, time) is the root's and needs no element.
pub const DRAWN: [&str; 8] = [
    "Label", "Headline", "Value", "Detail", "Bar", "List", "Choice", "Entities",
];

/// A text prop that may tick.
#[derive(Clone, Debug, PartialEq)]
pub enum Text {
    Plain(String),
    Time(TimeText),
}

impl Text {
    pub fn at(&self, now: Ms) -> String {
        match self {
            Text::Plain(s) => s.clone(),
            Text::Time(t) => t.text(now),
        }
    }
}

/// A fraction prop (0…1) that may move with time.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Fraction {
    Plain(f32),
    Progress(Progress),
}

impl Fraction {
    pub fn at(&self, now: Ms) -> f32 {
        match *self {
            Fraction::Plain(v) => v.clamp(0.0, 1.0),
            Fraction::Progress(p) => p.value(now),
        }
    }
}

/// A row of a List: its text and whether it is done, the current one or still to do.
#[derive(Clone, Debug, PartialEq)]
pub struct ListRow {
    pub text: String,
    pub state: RowState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RowState {
    Done,
    Current,
    Todo,
}

/// A row index is meaningful only if every wire row survived intact. Ordinary
/// read-only Lists keep their lenient parser, which can skip malformed rows.
pub(crate) fn checklist(props: &RawValue) -> Result<Kind, String> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct List<'a> {
        #[serde(borrow, deserialize_with = "crate::protocol::bounded_list::<_, _, 8>")]
        rows: Vec<&'a RawValue>,
    }
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Row {
        text: String,
        state: String,
    }

    let list: List = crate::protocol::object(props)?;
    if list.rows.is_empty() {
        return Err("empty checklist".into());
    }
    let mut rows = Vec::with_capacity(list.rows.len());
    let mut current = false;
    for raw in list.rows {
        let Row { text, state } = crate::protocol::object(raw)?;
        if text.is_empty() || text.encode_utf16().count() > 20 {
            return Err("invalid checklist text".into());
        }
        let state = match state.as_str() {
            "done" => RowState::Done,
            "todo" => RowState::Todo,
            "current" if !current => {
                current = true;
                RowState::Current
            }
            _ => return Err("invalid checklist state".into()),
        };
        rows.push(ListRow { text, state });
    }
    Ok(Kind::List { rows })
}

/// One item of an Entities element (`EntityItem` in `packages/schema`): a widget folded to its
/// fields. Its five states: asks (`NeedsYou`), failed (`Notice` with a cross), done (`Notice`
/// with a check), at work (`Working`), quiet (`Calm`).
#[derive(Clone, Debug, PartialEq)]
pub struct EntityItem {
    /// Stable for the life of the entity, unique in its element: the key of its icon's morph.
    pub id: String,
    pub name: String,
    pub headline: String,
    pub status: Status,
    pub mark: Option<Badge>,
    /// Its byline time: a short text or an `$elapsed`.
    pub since: Option<Text>,
    /// Its icon; None: the widget's kind.
    pub kind: Option<WidgetKind>,
}

impl EntityItem {
    /// An item as the wire spells it, or None when a field it cannot be drawn without does not
    /// read (the hub validated it; a newer hub's status or kind drops the item, not the widget).
    fn parse(v: &Value) -> Option<EntityItem> {
        let s = |k: &str| v.get(k).and_then(Value::as_str);
        Some(EntityItem {
            id: s("id")?.to_string(),
            name: s("name")?.to_string(),
            headline: s("headline")?.to_string(),
            status: Status::from_name(s("status")?)?,
            mark: s("mark").and_then(Badge::from_mark),
            since: text_of(v.get("since")),
            kind: s("kind").and_then(WidgetKind::from_name),
        })
    }
}

// --- reading the wire without a `Value` tree (#215: the device's heap) ------------------------
//
// A grid's items are most of a large message. Read through `serde_json::Value` every item is a
// map of seven entries (on the C6 a B-tree node of about 300 bytes, and a string per key); read
// here they go straight into their typed fields. As lenient as `EntityItem::parse`: a field of
// another type reads as missing, and an item without a field it needs is dropped, not the widget.

/// Visits what a lenient reader does not take: any other JSON value reads as `default`.
macro_rules! otherwise {
    ($t:ty, $default:expr) => {
        fn visit_bool<E: de::Error>(self, _: bool) -> Result<$t, E> {
            Ok($default)
        }
        fn visit_i64<E: de::Error>(self, _: i64) -> Result<$t, E> {
            Ok($default)
        }
        fn visit_u64<E: de::Error>(self, _: u64) -> Result<$t, E> {
            Ok($default)
        }
        fn visit_f64<E: de::Error>(self, _: f64) -> Result<$t, E> {
            Ok($default)
        }
        fn visit_unit<E: de::Error>(self) -> Result<$t, E> {
            Ok($default)
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<$t, A::Error> {
            while a.next_element::<IgnoredAny>()?.is_some() {}
            Ok($default)
        }
    };
}

/// A string, or None for any other value.
struct WireStr(Option<String>);

impl<'de> Deserialize<'de> for WireStr {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = WireStr;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any value")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<WireStr, E> {
                Ok(WireStr(Some(v.to_string())))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<WireStr, E> {
                Ok(WireStr(Some(v)))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<WireStr, A::Error> {
                while a.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(WireStr(None))
            }
            otherwise!(WireStr, WireStr(None));
        }
        d.deserialize_any(V)
    }
}

/// A text prop as [`text_of`] reads it (a string, a number, `$countdown` or `$elapsed`), or None.
struct WireText(Option<Text>);

impl<'de> Deserialize<'de> for WireText {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = WireText;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a text")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<WireText, E> {
                Ok(WireText(Some(Text::Plain(v.to_string()))))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<WireText, E> {
                Ok(WireText(Some(Text::Plain(v))))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<WireText, E> {
                Ok(WireText(Some(Text::Plain(number_text(v as f64)))))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<WireText, E> {
                Ok(WireText(Some(Text::Plain(number_text(v as f64)))))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<WireText, E> {
                Ok(WireText(Some(Text::Plain(number_text(v)))))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<WireText, E> {
                Ok(WireText(None))
            }
            fn visit_unit<E: de::Error>(self) -> Result<WireText, E> {
                Ok(WireText(None))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<WireText, A::Error> {
                while a.next_element::<IgnoredAny>()?.is_some() {}
                Ok(WireText(None))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<WireText, A::Error> {
                let (mut countdown, mut elapsed, mut format) = (None, None, None);
                while let Some(k) = a.next_key::<WireStr>()? {
                    match k.0.as_deref() {
                        Some("$countdown") => countdown = a.next_value::<WireStr>()?.0,
                        Some("$elapsed") => elapsed = a.next_value::<WireStr>()?.0,
                        Some("format") => format = a.next_value::<WireStr>()?.0,
                        _ => {
                            a.next_value::<IgnoredAny>()?;
                        }
                    }
                }
                Ok(WireText(time_text(
                    countdown.as_deref(),
                    elapsed.as_deref(),
                    format.as_deref(),
                )))
            }
        }
        d.deserialize_any(V)
    }
}

/// One item of a grid as the wire has it: the item, or None when it does not read.
struct WireItem(Option<EntityItem>);

impl<'de> Deserialize<'de> for WireItem {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = WireItem;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an item")
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<WireItem, E> {
                Ok(WireItem(None))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<WireItem, A::Error> {
                let (mut id, mut name, mut headline, mut status, mut mark, mut kind) =
                    (None, None, None, None, None, None);
                let mut since = None;
                while let Some(k) = a.next_key::<WireStr>()? {
                    let s = |w: WireStr| w.0;
                    match k.0.as_deref() {
                        Some("id") => id = s(a.next_value()?),
                        Some("name") => name = s(a.next_value()?),
                        Some("headline") => headline = s(a.next_value()?),
                        Some("status") => status = s(a.next_value()?),
                        Some("mark") => mark = s(a.next_value()?),
                        Some("kind") => kind = s(a.next_value()?),
                        Some("since") => since = a.next_value::<WireText>()?.0,
                        _ => {
                            a.next_value::<IgnoredAny>()?;
                        }
                    }
                }
                let item = (|| {
                    Some(EntityItem {
                        id: id?,
                        name: name?,
                        headline: headline?,
                        status: Status::from_name(status.as_deref()?)?,
                        mark: mark.as_deref().and_then(Badge::from_mark),
                        since,
                        kind: kind.as_deref().and_then(WidgetKind::from_name),
                    })
                })();
                Ok(WireItem(item))
            }
            otherwise!(WireItem, WireItem(None));
        }
        d.deserialize_any(V)
    }
}

/// A grid's props as the wire has them: its items, those that read.
#[derive(serde::Deserialize)]
struct WireEntities {
    #[serde(default)]
    items: Option<Vec<WireItem>>,
    #[serde(default, deserialize_with = "lenient_bool")]
    roster: Option<bool>,
    #[serde(default, deserialize_with = "lenient_string")]
    title: Option<String>,
    #[serde(default, deserialize_with = "lenient_string")]
    name: Option<String>,
    #[serde(default, deserialize_with = "lenient_count")]
    count: Option<GridCount>,
}

/// How many entities a grid stands for and how many of them ask, failed and are done (#316's
/// review: the hub's shared cap may send fewer items than its project has). The count line
/// draws these, not the items'.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct GridCount {
    pub n: u16,
    pub question: u16,
    pub cross: u16,
    pub check: u16,
}

#[derive(serde::Deserialize)]
struct WireCount {
    n: u32,
    #[serde(default)]
    question: u32,
    #[serde(default)]
    cross: u32,
    #[serde(default)]
    check: u32,
}

impl GridCount {
    fn of(w: WireCount) -> Option<GridCount> {
        let c = |v: u32| v.min(u16::MAX as u32) as u16;
        (w.n >= 1).then(|| GridCount {
            n: c(w.n),
            question: c(w.question),
            cross: c(w.cross),
            check: c(w.check),
        })
    }

    fn parse(v: &Value) -> Option<GridCount> {
        GridCount::of(serde_json::from_value(v.clone()).ok()?)
    }
}

/// A count that does not read (not an object, `n` under 1) reads as absent.
fn lenient_count<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<GridCount>, D::Error> {
    let v: Option<&RawValue> = serde::Deserialize::deserialize(d)?;
    Ok(
        v.and_then(|v| serde_json::from_str::<WireCount>(v.get()).ok())
            .and_then(GridCount::of),
    )
}

/// A prop that is not a boolean reads as absent (as an unknown item field does).
fn lenient_bool<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<bool>, D::Error> {
    let v: Option<&RawValue> = serde::Deserialize::deserialize(d)?;
    Ok(v.and_then(|v| serde_json::from_str::<bool>(v.get()).ok()))
}

/// A prop that is not a string reads as absent; an empty one too.
fn lenient_string<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let v: Option<&RawValue> = serde::Deserialize::deserialize(d)?;
    Ok(v.and_then(|v| serde_json::from_str::<String>(v.get()).ok())
        .filter(|t| !t.is_empty()))
}

/// A grid's props as read: its items (None when the props have none), `roster` and `title`.
struct GridProps {
    items: Option<Vec<EntityItem>>,
    roster: Option<bool>,
    title: Option<String>,
    name: Option<String>,
    count: Option<GridCount>,
}

impl WireEntities {
    fn read(props: &RawValue) -> Result<GridProps, String> {
        let w: WireEntities = serde_json::from_str(props.get()).map_err(json_error)?;
        Ok(GridProps {
            items: w.items.map(|v| v.into_iter().filter_map(|i| i.0).collect()),
            roster: w.roster,
            title: w.title,
            name: w.name,
            count: w.count,
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ChoiceOption {
    pub label: String,
    pub value: String,
}

/// The kind icon a widget wears (the root's `kind`; default `app`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum WidgetKind {
    Agent,
    Timer,
    Reminder,
    Mail,
    Battery,
    Device,
    #[default]
    App,
}

impl WidgetKind {
    pub fn from_name(s: &str) -> Option<WidgetKind> {
        Some(match s {
            "agent" => WidgetKind::Agent,
            "timer" => WidgetKind::Timer,
            "reminder" => WidgetKind::Reminder,
            "mail" => WidgetKind::Mail,
            "battery" => WidgetKind::Battery,
            "device" => WidgetKind::Device,
            "app" => WidgetKind::App,
            _ => return None,
        })
    }
}

/// The state badge on the kind icon: a mark the widget sets (the root's `mark`, validated
/// against the status by the hub), or the question the OS adds to an ask.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Badge {
    Check,
    Cross,
    Warning,
    Info,
    /// Never on the wire: the OS adds it (`Widget::badge`).
    Question,
}

impl Badge {
    /// A mark as the root's `mark` spells it (not the question).
    pub fn from_mark(s: &str) -> Option<Badge> {
        Some(match s {
            "check" => Badge::Check,
            "cross" => Badge::Cross,
            "warning" => Badge::Warning,
            "info" => Badge::Info,
            _ => return None,
        })
    }
}

/// An element's type and typed props.
#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    /// The byline's name.
    Label {
        text: String,
    },
    /// The hero of a widget without a Value: a phrase that steps down its sizes, cut last.
    Headline {
        text: Text,
    },
    /// A number, a time or one word.
    Value {
        text: Text,
    },
    /// Parts drawn joined with " · ".
    Detail {
        parts: Vec<Text>,
    },
    Bar {
        value: Fraction,
    },
    /// Checklist rows: as many as fit in a column, the next one below a half.
    List {
        rows: Vec<ListRow>,
    },
    Choice {
        options: Vec<ChoiceOption>,
        primary: usize,
    },
    /// Several entities in one widget, in the sender's order (most urgent first; the OS never
    /// re-sorts). `pointer` is device state, never on the wire: the item the hero shows and the
    /// bar sits under (an index into `items`). It starts on the item that changed last
    /// ([`Widget::carry_pointer`]) and steps with left and right ([`Widget::step_pointer`]).
    ///
    /// `roster` (the shelf, round 9 point 5): the hero and the roster from the first item, never
    /// text rows, so the bar is always there to step. `title`: with `roster`, a caption over the
    /// grid (the shelf's "Shelf", ADR 0017); else the grid's name in the count line below a half
    /// (a project's grid, #316). Both are the hub's own.
    Entities {
        items: Vec<EntityItem>,
        pointer: usize,
        roster: bool,
        title: Option<String>,
        /// The grid's name in the count line below a half (#316: its project); a device from
        /// before ignores it.
        name: Option<String>,
        /// What the grid stands for (#316's review), for the count line; None: its items.
        count: Option<GridCount>,
    },
    /// An element the core does not draw (yet), by its type name.
    Other(String),
}

impl Kind {
    /// The catalog name of the element's type.
    pub fn type_name(&self) -> &str {
        match self {
            Kind::Label { .. } => "Label",
            Kind::Headline { .. } => "Headline",
            Kind::Value { .. } => "Value",
            Kind::Detail { .. } => "Detail",
            Kind::Bar { .. } => "Bar",
            Kind::List { .. } => "List",
            Kind::Choice { .. } => "Choice",
            Kind::Entities { .. } => "Entities",
            Kind::Other(t) => t,
        }
    }

    /// Typed props of an element of type `ty`. Lenient where the hub already validated: a
    /// prop that does not read is an error only when the element cannot be drawn without it.
    pub fn parse(ty: &str, props: &Map<String, Value>) -> Result<Kind, String> {
        let s = |k: &str| props.get(k).and_then(Value::as_str).map(String::from);
        let need = |k: &str| s(k).ok_or_else(|| alloc::format!("{ty}.{k} is missing"));
        Ok(match ty {
            "Label" => Kind::Label {
                text: need("text")?,
            },
            "Headline" => Kind::Headline {
                text: text_of(props.get("text")).ok_or("Headline.text is not a text")?,
            },
            "Value" => Kind::Value {
                text: text_of(props.get("text")).ok_or("Value.text is not a text")?,
            },
            "Detail" => {
                let parts = match props.get("text") {
                    Some(Value::Array(a)) => a.iter().map(|p| text_of(Some(p))).collect(),
                    other => text_of(other).map(|t| alloc::vec![t]),
                };
                Kind::Detail {
                    parts: parts.ok_or("Detail.text is not a text")?,
                }
            }
            "Bar" => Kind::Bar {
                value: fraction_of(props.get("value")).ok_or("Bar.value is not a fraction")?,
            },
            "List" => {
                let rows: Vec<ListRow> = props
                    .get("rows")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(|r| {
                                Some(ListRow {
                                    text: r.get("text")?.as_str()?.to_string(),
                                    state: match r.get("state").and_then(Value::as_str) {
                                        Some("done") => RowState::Done,
                                        Some("current") => RowState::Current,
                                        _ => RowState::Todo,
                                    },
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                if rows.is_empty() {
                    return Err("List needs rows".into());
                }
                Kind::List { rows }
            }
            "Choice" => {
                let options: Vec<ChoiceOption> = props
                    .get("options")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(|o| {
                                Some(ChoiceOption {
                                    label: o.get("label")?.as_str()?.to_string(),
                                    value: o.get("value")?.as_str()?.to_string(),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                if options.len() != 2 {
                    return Err("Choice needs two options".into());
                }
                let primary = props.get("primary").and_then(Value::as_u64).unwrap_or(1) as usize;
                Kind::Choice {
                    options,
                    primary: primary.min(1),
                }
            }
            "Entities" => {
                let items: Vec<EntityItem> = props
                    .get("items")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(EntityItem::parse).collect())
                    .unwrap_or_default();
                if items.is_empty() {
                    return Err("Entities needs items".into());
                }
                Kind::Entities {
                    items,
                    pointer: 0,
                    roster: props
                        .get("roster")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    title: props
                        .get("title")
                        .and_then(Value::as_str)
                        .filter(|t| !t.is_empty())
                        .map(String::from),
                    name: props
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|t| !t.is_empty())
                        .map(String::from),
                    count: props.get("count").and_then(GridCount::parse),
                }
            }
            other => Kind::Other(other.to_string()),
        })
    }
}

impl Kind {
    /// An element of type `ty` from its props as the wire has them (JSON text): a grid's
    /// items straight into their fields, any other element through [`Kind::parse`].
    pub fn from_wire(ty: &str, props: &RawValue) -> Result<Kind, String> {
        if ty == "Entities" {
            let g = WireEntities::read(props)?;
            let items = g.items.unwrap_or_default();
            if items.is_empty() {
                return Err("Entities needs items".into());
            }
            return Ok(Kind::Entities {
                items,
                pointer: 0,
                roster: g.roster.unwrap_or(false),
                title: g.title,
                name: g.name,
                count: g.count,
            });
        }
        let props: Map<String, Value> = serde_json::from_str(props.get()).map_err(json_error)?;
        Kind::parse(ty, &props)
    }

    /// The element after a `patch` that sets `props` (whole values by prop name), or None when
    /// the patch sets none of its props. The props the patch leaves out keep their values (a
    /// Choice's `primary` when only its `options` change). A grid's pointer is carried to the
    /// item that changed last ([`Widget::carry_pointer`]).
    pub fn patched(&self, props: &RawValue) -> Result<Option<Kind>, String> {
        // Props that are not an object set nothing (as a patch always read them).
        if !props.get().trim_start().starts_with('{') {
            return Ok(None);
        }
        if let Kind::Entities {
            items,
            pointer,
            roster,
            title,
            name,
            count,
        } = self
        {
            let g = WireEntities::read(props)?;
            if g.items.is_none()
                && g.roster.is_none()
                && g.title.is_none()
                && g.name.is_none()
                && g.count.is_none()
            {
                return Ok(None);
            }
            let new = g.items.unwrap_or_else(|| items.clone());
            if new.is_empty() {
                return Err("Entities needs items".into());
            }
            let roster = g.roster.unwrap_or(*roster);
            let pointer = carried(items, *pointer, &new, roster);
            return Ok(Some(Kind::Entities {
                items: new,
                pointer,
                roster,
                title: g.title.or_else(|| title.clone()),
                name: g.name.or_else(|| name.clone()),
                count: g.count.or(*count),
            }));
        }
        let names: &[&str] = match self {
            Kind::Other(_) | Kind::Entities { .. } => return Ok(None),
            Kind::Bar { .. } => &["value"],
            Kind::List { .. } => &["rows"],
            Kind::Choice { .. } => &["options", "primary"],
            Kind::Label { .. }
            | Kind::Headline { .. }
            | Kind::Value { .. }
            | Kind::Detail { .. } => &["text"],
        };
        let mut set: Map<String, Value> = serde_json::from_str(props.get()).map_err(json_error)?;
        if !names.iter().any(|n| set.contains_key(*n)) {
            return Ok(None);
        }
        if let Kind::Choice { options, primary } = self {
            if !set.contains_key("options") {
                let o = options
                    .iter()
                    .map(|o| serde_json::json!({ "label": o.label, "value": o.value }))
                    .collect();
                set.insert("options".into(), Value::Array(o));
            }
            if !set.contains_key("primary") {
                set.insert("primary".into(), Value::from(*primary as u64));
            }
        }
        Kind::parse(self.type_name(), &set).map(Some)
    }
}

/// A count pane shows neither the individual words nor their times.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum GridEdit {
    Same,
    Words,
    Other,
}

// A time change alone never pulls the pointer away.
fn moves_pointer(w: &EntityItem, i: &EntityItem) -> bool {
    (w.status, w.mark, &w.name, &w.headline, w.kind)
        != (i.status, i.mark, &i.name, &i.headline, i.kind)
}

/// Where a grid's pointer goes when items `was` (pointed at `at`) became `items`: the item that
/// changed last (see [`Widget::carry_pointer`]). On a `roster` grid (the shelf, #252) the user
/// is choosing: the pointer stays on its item by id, and with that item gone it goes to the
/// first. It never follows a change there, or middle would bring back what just changed.
fn carried(was: &[EntityItem], at: usize, items: &[EntityItem], roster: bool) -> usize {
    if roster {
        let id = was.get(at).map(|w| &w.id);
        return items.iter().position(|i| Some(&i.id) == id).unwrap_or(0);
    }
    let changed = items.iter().position(|i| {
        was.iter()
            .find(|w| w.id == i.id)
            .is_none_or(|w| moves_pointer(w, i))
    });
    let to = changed
        .or_else(|| {
            let id = &was.get(at)?.id;
            items.iter().position(|i| &i.id == id)
        })
        .unwrap_or(0);
    to.min(items.len().saturating_sub(1))
}

/// The most items any pane shows as text rows (`Entities.textUpTo`): up to this many, every
/// item's text may be on screen.
fn text_rows_up_to() -> usize {
    let t = crate::tokens::metrics::ENTITIES.text_up_to;
    crate::tokens::Step::ALL
        .iter()
        .map(|s| t.get(*s) as usize)
        .max()
        .unwrap_or(0)
}

/// The most items a grid shows as text rows at full screen: past this it has a pointer.
fn full_text_rows() -> usize {
    crate::tokens::metrics::ENTITIES
        .text_up_to
        .get(crate::tokens::Step::Full) as usize
}

/// The key of an opened grid item's name ([`Widget::opened`]): the device's own (`~`), so it
/// never meets a key the hub chose.
pub const OPENED_NAME: &str = "~name";

/// A JSON error as the device may log it: its category and where, never the hub's content
/// (serde's own words can quote it: `invalid type: string "…"`). A missing field names only one
/// of ours, so it stays.
pub(crate) fn json_error(e: serde_json::Error) -> String {
    use serde_json::error::Category;
    let what = match e.classify() {
        Category::Io => "unreadable",
        Category::Syntax => "not JSON",
        Category::Eof => "cut short",
        Category::Data => "not the shape expected",
    };
    let text = e.to_string();
    if text.starts_with("missing field") {
        return text;
    }
    alloc::format!("{what} (line {}, column {})", e.line(), e.column())
}

/// A plain value as JavaScript's `String()` writes it (whole numbers without a fraction).
fn number_text(n: f64) -> String {
    if n.abs() < 1e15 && (n as i64) as f64 == n {
        alloc::format!("{}", n as i64)
    } else {
        alloc::format!("{n}")
    }
}

pub(crate) fn text_of(v: Option<&Value>) -> Option<Text> {
    match v? {
        Value::String(s) => Some(Text::Plain(s.clone())),
        Value::Number(n) => Some(Text::Plain(number_text(n.as_f64()?))),
        Value::Object(o) => {
            let s = |k: &str| o.get(k).and_then(Value::as_str);
            time_text(s("$countdown"), s("$elapsed"), s("format"))
        }
        _ => None,
    }
}

/// A `$countdown` or `$elapsed` text (the countdown first), in its `format`.
fn time_text(countdown: Option<&str>, elapsed: Option<&str>, format: Option<&str>) -> Option<Text> {
    let format = |default| match format {
        Some("clock") => TimeFormat::Clock,
        Some("short") => TimeFormat::Short,
        _ => default,
    };
    if let Some(at) = countdown {
        Some(Text::Time(TimeText::Countdown {
            at: parse_timestamp(at)?,
            format: format(TimeFormat::Clock),
        }))
    } else if let Some(since) = elapsed {
        Some(Text::Time(TimeText::Elapsed {
            since: parse_timestamp(since)?,
            format: format(TimeFormat::Short),
        }))
    } else {
        None
    }
}

fn fraction_of(v: Option<&Value>) -> Option<Fraction> {
    match v? {
        Value::Number(n) => Some(Fraction::Plain(n.as_f64()? as f32)),
        Value::Object(o) => Some(Fraction::Progress(Progress {
            from: parse_timestamp(o.get("$progress")?.as_str()?)?,
            to: parse_timestamp(o.get("to")?.as_str()?)?,
            remaining: o.get("remaining").and_then(Value::as_bool).unwrap_or(false),
        })),
        _ => None,
    }
}

/// One element of a widget: its typed props only (the JSON is not kept: a patch replaces whole
/// prop values, [`Kind::patched`]).
#[derive(Clone, Debug, PartialEq)]
pub struct Element {
    pub key: String,
    pub kind: Kind,
}

impl Element {
    pub fn new(key: &str, ty: &str, props: Map<String, Value>) -> Result<Element, String> {
        Ok(Element {
            key: key.to_string(),
            kind: Kind::parse(ty, &props)?,
        })
    }

    /// An element from its props as the wire has them (JSON text, [`Kind::from_wire`]).
    pub fn from_wire(key: String, ty: &str, props: &RawValue) -> Result<Element, String> {
        Ok(Element {
            key,
            kind: Kind::from_wire(ty, props)?,
        })
    }
}

/// An element's props as the wire has them: JSON text, read once the element's type is known.
#[derive(Clone, Debug)]
pub struct WireProps(pub Box<RawValue>);

impl WireProps {
    /// Props from JSON text (tests and tools).
    pub fn from_json(json: &str) -> Result<WireProps, String> {
        RawValue::from_string(json.to_string())
            .map(WireProps)
            .map_err(json_error)
    }
}

impl PartialEq for WireProps {
    fn eq(&self, other: &WireProps) -> bool {
        self.0.get() == other.0.get()
    }
}

impl<'de> Deserialize<'de> for WireProps {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Box::<RawValue>::deserialize(d).map(WireProps)
    }
}

/// A `patch`'s `set`: element key → its props to replace.
pub type PatchSet = BTreeMap<String, WireProps>;

/// A repeated drawing may retransmit its rows, but cannot change them.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum RowPatch {
    Ordinary,
    New,
    Repeat,
}

/// A defined widget: the protocol's `define`.
#[derive(Clone, Debug, PartialEq)]
pub struct Widget {
    pub id: String,
    pub rev: u32,
    pub status: Status,
    /// The widget's own surface, overriding its status's.
    pub surface: Option<Surface>,
    /// The kind icon of the byline.
    pub kind: WidgetKind,
    /// The mark the widget sets on its icon (check, cross, warning, info).
    pub mark: Option<Badge>,
    /// The byline's time: a short text or an `$elapsed`.
    pub since: Option<Text>,
    /// Keep-order: most important first.
    pub elements: Vec<Element>,
}

impl Widget {
    /// The surface the widget asks for: its own, else its status's.
    pub fn own_surface(&self) -> Surface {
        self.surface.unwrap_or(self.status.surface())
    }

    /// The badge on the kind icon: the widget's mark, else the question the OS adds to a
    /// widget that needs you and asks a question (its Headline, else its Value, ends in `?`)
    /// with a Choice (the lab's `asksAQuestion`).
    pub fn badge(&self) -> Option<Badge> {
        if self.mark.is_some() {
            return self.mark;
        }
        if self.status != Status::NeedsYou {
            return None;
        }
        let choice = self
            .elements
            .iter()
            .any(|e| matches!(e.kind, Kind::Choice { .. }));
        let q = self
            .elements
            .iter()
            .find_map(|e| match &e.kind {
                Kind::Headline { text } => Some(text),
                _ => None,
            })
            .or_else(|| {
                self.elements.iter().find_map(|e| match &e.kind {
                    Kind::Value { text } => Some(text),
                    _ => None,
                })
            });
        let asks = q.is_some_and(|t| t.at(0).trim().ends_with('?'));
        (choice && asks).then_some(Badge::Question)
    }

    /// The Entities element's items and pointer, if the widget is a grid (#215).
    pub fn entities(&self) -> Option<(&[EntityItem], usize)> {
        self.elements.iter().find_map(|e| match &e.kind {
            Kind::Entities { items, pointer, .. } => Some((items.as_slice(), *pointer)),
            _ => None,
        })
    }

    /// How many items the grid shows as text rows at full screen: none for a `roster` grid
    /// (the shelf: the bar is always there), else `Entities.textUpTo` at full.
    fn rows_up_to(&self) -> usize {
        let roster = self
            .elements
            .iter()
            .any(|e| matches!(e.kind, Kind::Entities { roster: true, .. }));
        if roster {
            0
        } else {
            full_text_rows()
        }
    }

    fn pointer_mut(&mut self) -> Option<(&[EntityItem], &mut usize)> {
        self.elements.iter_mut().find_map(|e| match &mut e.kind {
            Kind::Entities { items, pointer, .. } => Some((items.as_slice(), pointer)),
            _ => None,
        })
    }

    /// Where the grid's pointer goes now that `old` (the version on screen) became this one: on
    /// the item that changed last (round 5, G2). An item changed when it is new or its status,
    /// mark, name, headline or kind differs (its time ticks by itself and is no change); of
    /// several, the first in the sender's order (the most urgent). Nothing changed: the pointer
    /// stays on the item it was on (by `id`, so a re-sort does not move it to another one); that
    /// item gone: the first. A first version (no grid before) starts on the first item.
    pub fn carry_pointer(&mut self, old: &Widget) {
        let before = old.entities();
        let roster = self
            .elements
            .iter()
            .any(|e| matches!(e.kind, Kind::Entities { roster: true, .. }));
        let Some((items, pointer)) = self.pointer_mut() else {
            return;
        };
        *pointer = match before {
            None => 0,
            Some((was, at)) => carried(was, at, items, roster),
        };
    }

    /// What the content morph needs of this version (its "before", kept until the next frame):
    /// the widget as it is, but a grid of more items than text rows show keeps the words of the
    /// pointed item only (the hero's); the roster draws the others' state, never their words.
    /// It lays out exactly as this version does, at a fraction of the heap.
    pub fn before(&self) -> Widget {
        let lean = |e: &Element| match &e.kind {
            Kind::Entities {
                items,
                pointer,
                roster,
                title,
                name,
                count,
            } if *roster || items.len() > text_rows_up_to() => Element {
                key: e.key.clone(),
                kind: Kind::Entities {
                    roster: *roster,
                    title: title.clone(),
                    name: name.clone(),
                    count: *count,
                    items: items
                        .iter()
                        .enumerate()
                        .map(|(i, it)| {
                            if i == *pointer {
                                it.clone()
                            } else {
                                EntityItem {
                                    id: String::new(),
                                    name: String::new(),
                                    headline: String::new(),
                                    since: None,
                                    ..*it
                                }
                            }
                        })
                        .collect(),
                    pointer: *pointer,
                },
            },
            _ => e.clone(),
        };
        Widget {
            id: self.id.clone(),
            rev: self.rev,
            status: self.status,
            surface: self.surface,
            kind: self.kind,
            mark: self.mark,
            since: self.since.clone(),
            elements: self.elements.iter().map(lean).collect(),
        }
    }

    /// The grid's pointed item, when it has a pointer at full screen: more items than text rows
    /// (`Entities.textUpTo` at full; up to that every name is on screen and nothing is pointed
    /// at). What the middle button opens (#222).
    pub fn pointed(&self) -> Option<&EntityItem> {
        let (items, pointer) = self.entities()?;
        (items.len() > self.rows_up_to()).then(|| items.get(pointer))?
    }

    /// Puts the grid's pointer on the item `id` (an opened item holds it, #222): false when no
    /// item has that id.
    pub fn point_at(&mut self, id: &str) -> bool {
        let Some((items, pointer)) = self.pointer_mut() else {
            return false;
        };
        match items.iter().position(|i| i.id == id) {
            Some(i) => {
                *pointer = i;
                true
            }
            None => false,
        }
    }

    /// Puts the grid's pointer on the item at `index` (a tap on the roster, #223): false when
    /// the grid has no pointer (text rows), no such item, or the pointer is there already.
    pub fn point_to(&mut self, index: usize) -> bool {
        let up_to = self.rows_up_to();
        let Some((items, pointer)) = self.pointer_mut() else {
            return false;
        };
        if items.len() <= up_to || index >= items.len() || index == *pointer {
            return false;
        }
        *pointer = index;
        true
    }

    /// Whether [`Widget::point_to`] would move the pointer.
    pub fn points_to(&self, index: usize) -> bool {
        let up_to = self.rows_up_to();
        self.entities().is_some_and(|(items, pointer)| {
            items.len() > up_to && index < items.len() && index != pointer
        })
    }

    /// The pointed item opened full screen (#222; round 5, G2: "the ordinary single-agent
    /// widget"; ADR 0002 amendment 3: an item is the root's vocabulary, so the device opens it
    /// without a round trip): a widget of this id and rev with the item's status, kind, mark and
    /// since, and its headline (keyed as the grid's element, so the hero's lines morph into it)
    /// and its name (a Label, [`OPENED_NAME`]). An item that asks wears the question badge, as
    /// in the roster and the hero. None without a pointed item ([`Widget::pointed`]).
    pub fn opened(&self) -> Option<Widget> {
        self.item_widget(self.pointed()?)
    }

    /// One item of the grid as the ordinary widget (what [`Widget::opened`] opens; a grid of
    /// one in a third is drawn as it, #316). None without an `Entities` element.
    pub fn item_widget(&self, item: &EntityItem) -> Option<Widget> {
        let key = self
            .elements
            .iter()
            .find(|e| matches!(e.kind, Kind::Entities { .. }))?
            .key
            .clone();
        let mark = item
            .mark
            .or((item.status == Status::NeedsYou).then_some(Badge::Question));
        Some(Widget {
            id: self.id.clone(),
            rev: self.rev,
            status: item.status,
            surface: None,
            kind: item.kind.unwrap_or(self.kind),
            mark,
            since: item.since.clone(),
            elements: alloc::vec![
                Element {
                    key,
                    kind: Kind::Headline {
                        text: Text::Plain(item.headline.clone()),
                    },
                },
                Element {
                    key: OPENED_NAME.to_string(),
                    kind: Kind::Label {
                        text: item.name.clone(),
                    },
                },
            ],
        })
    }

    /// Left (`forward` false) or right steps the grid's pointer along the items, past the last
    /// icon through the items without one ("+N"). False at either end, and when the grid shows
    /// its items as text rows (up to `Entities.textUpTo` at full screen: every name is on
    /// screen, there is nothing to point at): the press then goes on to the hub, which pages to
    /// the previous or next widget.
    pub fn step_pointer(&mut self, forward: bool) -> bool {
        let up_to = self.rows_up_to();
        let Some((items, pointer)) = self.pointer_mut() else {
            return false;
        };
        if items.len() <= up_to {
            return false;
        }
        let to = if forward {
            *pointer + 1
        } else {
            match pointer.checked_sub(1) {
                Some(p) => p,
                None => return false,
            }
        };
        if to >= items.len() {
            return false;
        }
        *pointer = to;
        true
    }

    /// Validate one change before mutating anything. Decode items one at a time,
    /// twice for a real change, to bound live text to one extra item.
    pub(crate) fn patch_grid(
        &mut self,
        change: &crate::protocol::GridChange<'_>,
        before: impl FnOnce(&Self, GridEdit),
    ) -> Result<GridEdit, &'static str> {
        let index = self
            .elements
            .iter()
            .position(|e| e.key == change.key)
            .ok_or("missing grid")?;
        let Kind::Entities {
            items,
            pointer,
            roster,
            name,
            count,
            ..
        } = &self.elements[index].kind
        else {
            return Err("not a grid");
        };
        let new_name = change
            .name
            .map(serde_json::from_str::<Option<String>>)
            .transpose()
            .map_err(|_| "invalid name")?;
        let new_count = change
            .count
            .map(
                |json| match serde_json::from_str::<Option<WireCount>>(json) {
                    Ok(None) => Ok(None),
                    Ok(Some(w)) => GridCount::of(w).map(Some).ok_or("invalid count"),
                    Err(_) => Err("invalid count"),
                },
            )
            .transpose()?;
        let order = change.read_order()?;
        let order = order.as_deref();
        let position = |id: &str| match order {
            Some(ids) => ids.iter().position(|v| v == id),
            None => items.iter().position(|i| i.id == id),
        };
        let read = |raw: &str| {
            serde_json::from_str::<WireItem>(raw)
                .ok()
                .and_then(|i| i.0)
                .ok_or("invalid item")
        };
        let mut changed = new_name.as_ref().is_some_and(|v| v != name)
            || new_count.as_ref().is_some_and(|v| v != count)
            || change.next_rev.is_some_and(|r| r != self.rev);
        // Even a compact pane may show a lone item as its own widget (#316).
        let mut words_only = !changed && order.is_none() && items.len() > 1;
        let mut first = usize::MAX;
        let mut destinations = Vec::with_capacity(change.upsert.len());
        for raw in &change.upsert {
            let item = read(raw)?;
            let at = position(&item.id).ok_or("item missing from order")?;
            if destinations.contains(&at) {
                return Err("duplicate item");
            }
            destinations.push(at);
            let old = items.iter().find(|i| i.id == item.id);
            changed |= old != Some(&item);
            words_only &= old
                .is_some_and(|w| (w.status, w.mark, w.kind) == (item.status, item.mark, item.kind));
            if !*roster && old.is_none_or(|w| moves_pointer(w, &item)) {
                first = first.min(at);
            }
        }
        if let Some(ids) = order {
            if ids.is_empty() || ids.len() > crate::protocol::ENTITIES_MAX {
                return Err("invalid order length");
            }
            for (at, id) in ids.iter().enumerate() {
                if ids[..at].contains(id) {
                    return Err("duplicate id in order");
                }
                if !destinations.contains(&at) && !items.iter().any(|i| &i.id == id) {
                    return Err("missing new item");
                }
            }
            changed |= items.iter().map(|i| &i.id).ne(ids);
        }
        if !changed {
            return Ok(GridEdit::Same);
        }
        // Same rule as carried: the first changed item in final display order,
        // otherwise the old pointer by id (always by id on the shelf).
        let next = if first != usize::MAX {
            first
        } else {
            items
                .get(*pointer)
                .and_then(|i| position(&i.id))
                .unwrap_or(0)
        };
        let edit = if words_only {
            GridEdit::Words
        } else {
            GridEdit::Other
        };
        before(self, edit);
        let Kind::Entities {
            items,
            pointer,
            name,
            count,
            ..
        } = &mut self.elements[index].kind
        else {
            unreachable!("validated above")
        };
        if let Some(value) = new_name {
            *name = value;
        }
        if let Some(value) = new_count {
            *count = value;
        }
        if let Some(rev) = change.next_rev {
            self.rev = rev;
        }
        if let Some(ids) = order {
            items.retain(|i| ids.contains(&i.id));
        }
        for raw in &change.upsert {
            let item = read(raw)?;
            if let Some(slot) = items.iter_mut().find(|i| i.id == item.id) {
                *slot = item;
            } else {
                items.push(item);
            }
        }
        if let Some(ids) = order {
            for (at, id) in ids.iter().enumerate() {
                if let Some(from) = items.iter().position(|i| &i.id == id) {
                    items.swap(at, from);
                }
            }
        }
        *pointer = next;
        Ok(edit)
    }

    /// Applies a `patch` (`set[elementKey][prop]` = new whole value) in place: true when the
    /// widget changed. A patch for another rev is ignored (a define follows). All or nothing: when
    /// a value does not read the widget stays as it was. An element the widget does not have, or
    /// props that are not an object, set nothing.
    pub fn patch(&mut self, rev: u32, set: &PatchSet) -> Result<bool, String> {
        self.patch_with_rows(rev, set, RowPatch::Ordinary)
    }

    pub(crate) fn patch_with_rows(
        &mut self,
        rev: u32,
        set: &PatchSet,
        drawing: RowPatch,
    ) -> Result<bool, String> {
        if rev != self.rev {
            return Ok(false);
        }
        let mut next = Vec::new();
        for (key, props) in set {
            let Some(i) = self.elements.iter().position(|e| &e.key == key) else {
                continue;
            };
            let replacement = if drawing != RowPatch::Ordinary && key == "list" {
                Some(checklist(&props.0)?)
            } else {
                self.elements[i].kind.patched(&props.0)?
            };
            if let Some(kind) = replacement {
                if kind != self.elements[i].kind {
                    next.push((i, kind));
                }
            }
        }
        let changed = !next.is_empty();
        if changed && drawing == RowPatch::Repeat {
            return Err("changed rows under the same drawing".into());
        }
        for (i, kind) in next {
            self.elements[i].kind = kind;
        }
        Ok(changed)
    }

    /// When the next time value of the widget changes after `now`, if any ticks: a time text's
    /// next second, a moving bar's next pixel ([`crate::time::Progress::next_change`]).
    /// A grid's pointed item ticks only when some pane can draw its time (more items than text
    /// rows hold); [`Widget::next_change_in`] knows the pane.
    pub fn next_change(&self, now: Ms) -> Option<Ms> {
        self.next_change_where(now, |n, roster| roster || n > text_rows_up_to())
    }

    /// When the next time value changes that the widget draws in a pane of `size`: as
    /// [`Widget::next_change`], but a grid's pointed item ticks only where its form draws a time
    /// (the hero's byline; not the text rows, the count line or a column).
    pub fn next_change_in(&self, now: Ms, size: crate::layout::Size) -> Option<Ms> {
        self.next_change_where(now, |n, roster| {
            crate::layout::entities::draws_time(n, roster, size.w, size.h)
        })
    }

    fn next_change_where(&self, now: Ms, grid_time: impl Fn(usize, bool) -> bool) -> Option<Ms> {
        let mut next: Option<Ms> = None;
        let mut at = |n: Ms| next = Some(next.map_or(n, |m: Ms| m.min(n)));
        if let Some(Text::Time(tt)) = &self.since {
            at(tt.next_change(now));
        }
        for e in &self.elements {
            match &e.kind {
                Kind::Value {
                    text: Text::Time(tt),
                }
                | Kind::Headline {
                    text: Text::Time(tt),
                } => at(tt.next_change(now)),
                Kind::Detail { parts } => {
                    for p in parts {
                        if let Text::Time(tt) = p {
                            at(tt.next_change(now));
                        }
                    }
                }
                // Only the pointed item's time is on screen (the hero's byline), where drawn.
                Kind::Entities {
                    items,
                    pointer,
                    roster,
                    ..
                } if grid_time(items.len(), *roster) => {
                    if let Some(Text::Time(tt)) = items.get(*pointer).and_then(|i| i.since.as_ref())
                    {
                        at(tt.next_change(now));
                    }
                }
                Kind::Bar {
                    value: Fraction::Progress(p),
                } => {
                    if let Some(n) = p.next_change(now) {
                        at(n);
                    }
                }
                _ => {}
            }
        }
        next
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::HubMessage;
    use alloc::format;

    /// A grid of `items` given as (id, status, mark).
    fn grid(items: &[(&str, &str, Option<&str>)]) -> Widget {
        let items: Vec<String> = items
            .iter()
            .map(|(id, status, mark)| {
                let mark = mark.map_or(String::new(), |m| format!(r#","mark":"{m}""#));
                format!(
                    r#"{{"id":"{id}","name":"{id}","headline":"On it","status":"{status}"{mark}}}"#
                )
            })
            .collect();
        let json = format!(
            r#"{{"t":"define","id":"g","rev":1,"status":"working","kind":"agent","elements":[{{"key":"g","type":"Entities","props":{{"items":[{}]}}}}]}}"#,
            items.join(",")
        );
        match HubMessage::parse(&json).unwrap() {
            HubMessage::Define(w) => w,
            other => panic!("not a define: {other:?}"),
        }
    }

    fn pointed(w: &Widget) -> &str {
        let (items, p) = w.entities().unwrap();
        &items[p].id
    }

    /// The grid's own element (its only one).
    fn grid_props(w: &Widget) -> (Option<String>, Option<GridCount>, usize) {
        match &w.elements[0].kind {
            Kind::Entities {
                name, count, items, ..
            } => (name.clone(), *count, items.len()),
            other => panic!("not a grid: {other:?}"),
        }
    }

    #[test]
    fn a_grids_name_and_count_read_change_without_the_items_and_bad_ones_are_absent() {
        // #316: `name` and `count`, which a device from before ignores (it reads items, roster
        // and title only). A patch may set either alone (#321: item patches), the rest stays.
        let json = r#"{"t":"define","id":"g","rev":1,"status":"working","kind":"agent","elements":[{"key":"g","type":"Entities","props":{"items":[{"id":"a","name":"webapp","headline":"On it","status":"working"}],"name":"webapp","count":{"n":4,"cross":1}}}]}"#;
        let HubMessage::Define(w) = HubMessage::parse(json).unwrap() else {
            panic!("not a define")
        };
        let four = GridCount {
            n: 4,
            question: 0,
            cross: 1,
            check: 0,
        };
        assert_eq!(grid_props(&w), (Some("webapp".into()), Some(four), 1));
        let patch = |k: &Kind, p: &str| {
            k.patched(&RawValue::from_string(p.into()).unwrap())
                .unwrap()
        };
        let k = &w.elements[0].kind;
        let Some(Kind::Entities {
            name, count, items, ..
        }) = patch(k, r#"{"count":{"n":5}}"#)
        else {
            panic!("a count alone is a change")
        };
        assert_eq!(
            (name.as_deref(), count.map(|c| c.n), items.len()),
            (Some("webapp"), Some(5), 1)
        );
        let Some(Kind::Entities { name, count, .. }) = patch(k, r#"{"name":"api"}"#) else {
            panic!("a name alone is a change")
        };
        assert_eq!((name.as_deref(), count), (Some("api"), Some(four)));
        // A count that does not read (n under 1, not an object, a negative state) is absent.
        for bad in [r#"{"n":0}"#, r#""4""#, r#"{"n":2,"cross":-1}"#] {
            let j = json.replace(r#"{"n":4,"cross":1}"#, bad);
            let HubMessage::Define(w) = HubMessage::parse(&j).unwrap() else {
                panic!("not a define")
            };
            assert_eq!(grid_props(&w).1, None, "{bad}");
        }
    }

    const FIVE: [(&str, &str, Option<&str>); 5] = [
        ("a", "notice", Some("check")),
        ("b", "working", None),
        ("c", "working", None),
        ("d", "working", None),
        ("e", "calm", None),
    ];

    #[test]
    fn the_pointer_starts_on_the_item_that_changed_last() {
        let mut first = grid(&FIVE);
        assert!(first.step_pointer(true));
        first.carry_pointer(&grid(&FIVE).clone_without_grid());
        assert_eq!(pointed(&first), "a", "no grid before: the first item");

        // c starts to ask: the hub sorts it to the front; the pointer follows it.
        let mut next = grid(&[
            ("c", "needs-you", None),
            ("a", "notice", Some("check")),
            ("b", "working", None),
            ("d", "working", None),
            ("e", "calm", None),
        ]);
        next.carry_pointer(&first);
        assert_eq!(pointed(&next), "c");

        // A new item (f) is a change too.
        let mut more = grid(&[
            ("c", "needs-you", None),
            ("a", "notice", Some("check")),
            ("b", "working", None),
            ("d", "working", None),
            ("f", "working", None),
            ("e", "calm", None),
        ]);
        more.carry_pointer(&next);
        assert_eq!(pointed(&more), "f");
    }

    #[test]
    fn without_a_change_the_pointer_stays_on_its_item_by_id() {
        let mut w = grid(&FIVE);
        assert!(w.step_pointer(true) && w.step_pointer(true));
        assert_eq!(pointed(&w), "c");
        // The same items in another order (nothing changed): still on c.
        let mut again = grid(&[
            ("c", "working", None),
            ("a", "notice", Some("check")),
            ("b", "working", None),
            ("d", "working", None),
            ("e", "calm", None),
        ]);
        again.carry_pointer(&w);
        assert_eq!(pointed(&again), "c");
        // c gone, nothing else changed: the first.
        let mut gone = grid(&[
            ("a", "notice", Some("check")),
            ("b", "working", None),
            ("d", "working", None),
            ("e", "calm", None),
        ]);
        gone.carry_pointer(&again);
        assert_eq!(pointed(&gone), "a");
    }

    #[test]
    fn left_and_right_step_along_the_order_and_stop_at_the_ends() {
        let mut w = grid(&FIVE);
        assert!(
            !w.step_pointer(false),
            "left of the first: the press goes on"
        );
        for id in ["b", "c", "d", "e"] {
            assert!(w.step_pointer(true));
            assert_eq!(pointed(&w), id);
        }
        assert!(
            !w.step_pointer(true),
            "right of the last: the press goes on"
        );
        assert!(w.step_pointer(false));
        assert_eq!(pointed(&w), "d");
        // Three or fewer are text rows: nothing to point at, every press goes on.
        let mut few = grid(&FIVE[..3]);
        assert!(!few.step_pointer(true) && !few.step_pointer(false));
    }

    /// The pointer lands on the item that changed even when it is neither first nor where it was.
    #[test]
    fn the_pointer_goes_to_a_changed_item_at_its_new_place() {
        let mut w = grid(&FIVE);
        // d (index 3) starts to ask, nothing is re-sorted: the pointer goes to 3.
        let mut asks = grid(&[
            ("a", "notice", Some("check")),
            ("b", "working", None),
            ("c", "working", None),
            ("d", "needs-you", None),
            ("e", "calm", None),
        ]);
        asks.carry_pointer(&w);
        assert_eq!(asks.entities().unwrap().1, 3);
        assert_eq!(pointed(&asks), "d");
        // The hub sorts d up to index 1: the pointer follows it there, not to the first.
        let mut sorted = grid(&[
            ("a", "notice", Some("check")),
            ("d", "needs-you", None),
            ("b", "working", None),
            ("c", "working", None),
            ("e", "calm", None),
        ]);
        sorted.carry_pointer(&w);
        assert_eq!(sorted.entities().unwrap().1, 1);
        assert_eq!(pointed(&sorted), "d");
        // A first version is no change of an item: the first.
        w.carry_pointer(&grid(&FIVE).clone_without_grid());
        assert_eq!(w.entities().unwrap().1, 0);
    }

    /// Without a change the pointer keeps its item, from a place that is not the first to
    /// another that is not the first, through a re-sort and through a removal before it.
    #[test]
    fn a_re_sort_or_a_removal_moves_the_pointer_with_its_item() {
        let mut w = grid(&FIVE);
        assert!(w.step_pointer(true) && w.step_pointer(true));
        assert_eq!(w.entities().unwrap().1, 2, "on c");
        // The same items, c sorted from index 2 to index 4.
        let mut resorted = grid(&[
            ("a", "notice", Some("check")),
            ("b", "working", None),
            ("d", "working", None),
            ("e", "calm", None),
            ("c", "working", None),
        ]);
        resorted.carry_pointer(&w);
        assert_eq!(resorted.entities().unwrap().1, 4);
        assert_eq!(pointed(&resorted), "c");
        // b (before c) goes: c moves up from 4 to 3, the pointer with it.
        let mut fewer = grid(&[
            ("a", "notice", Some("check")),
            ("d", "working", None),
            ("e", "calm", None),
            ("c", "working", None),
        ]);
        fewer.carry_pointer(&resorted);
        assert_eq!(fewer.entities().unwrap().1, 3);
        assert_eq!(pointed(&fewer), "c");
    }

    /// A patch of a grid's items carries the pointer in place, as a define does.
    #[test]
    fn on_a_roster_grid_the_pointer_stays_on_its_item_and_goes_first_when_it_is_gone() {
        // The shelf (#252): the user is choosing, so a change must not move the pointer to the
        // item that changed (middle would bring back that one).
        let shelf = |items: &[(&str, &str)]| {
            let items: Vec<String> = items
                .iter()
                .map(|(id, status)| {
                    format!(
                        r#"{{"id":"{id}","name":"{id}","headline":"On it","status":"{status}"}}"#
                    )
                })
                .collect();
            let json = format!(
                r#"{{"t":"define","id":"os:shelf","rev":1,"status":"calm","elements":[{{"key":"items","type":"Entities","props":{{"items":[{}],"roster":true,"title":"Shelf"}}}}]}}"#,
                items.join(",")
            );
            match HubMessage::parse(&json).unwrap() {
                HubMessage::Define(w) => w,
                other => panic!("not a define: {other:?}"),
            }
        };
        let mut first = shelf(&[("w1", "working"), ("w2", "calm"), ("w3", "working")]);
        assert!(first.step_pointer(true));
        assert_eq!(pointed(&first), "w2");
        // w3 reports (it changed and comes first): the pointer stays on w2.
        let mut next = shelf(&[("w3", "notice"), ("w1", "working"), ("w2", "calm")]);
        next.carry_pointer(&first);
        assert_eq!(pointed(&next), "w2");
        // w2 is gone (it came back by itself): the first item.
        let mut gone = shelf(&[("w3", "working"), ("w1", "working")]);
        gone.carry_pointer(&next);
        assert_eq!(pointed(&gone), "w3");
        // The same through a patch.
        let mut set = PatchSet::new();
        set.insert(
            "items".into(),
            WireProps::from_json(
                r#"{"items":[{"id":"w1","name":"w1","headline":"Done","status":"notice"},{"id":"w2","name":"w2","headline":"On it","status":"calm"},{"id":"w3","name":"w3","headline":"On it","status":"working"}]}"#,
            )
            .unwrap(),
        );
        assert!(first.patch(1, &set).unwrap());
        assert_eq!(pointed(&first), "w2", "w1 changed; the pointer stays");
    }

    #[test]
    fn a_patch_carries_the_pointer_in_place() {
        let mut w = grid(&FIVE);
        assert!(w.step_pointer(true) && w.step_pointer(true));
        let patch = |json: &str| {
            let mut set = PatchSet::new();
            set.insert("g".into(), WireProps::from_json(json).unwrap());
            set
        };
        let item = |id: &str, status: &str, mark: &str| {
            alloc::format!(
                r#"{{"id":"{id}","name":"{id}","headline":"On it","status":"{status}"{mark}}}"#
            )
        };
        // Re-sorted, nothing changed: still on c, now at index 3.
        let order = ["a", "b", "d", "c", "e"].map(|id| match id {
            "a" => item("a", "notice", r#","mark":"check""#),
            "e" => item("e", "calm", ""),
            id => item(id, "working", ""),
        });
        let json = alloc::format!(r#"{{"items":[{}]}}"#, order.join(","));
        assert!(w.patch(1, &patch(&json)).unwrap());
        assert_eq!(w.entities().unwrap().1, 3);
        assert_eq!(pointed(&w), "c");
        // e starts to work (index 4): the pointer goes there.
        let json = json.replace(
            r#""e","name":"e","headline":"On it","status":"calm""#,
            r#""e","name":"e","headline":"On it","status":"working""#,
        );
        assert!(w.patch(1, &patch(&json)).unwrap());
        assert_eq!(w.entities().unwrap().1, 4);
        // The same patch again changes nothing.
        assert!(!w.patch(1, &patch(&json)).unwrap());
        // A patch that sets no items leaves the grid; one for another rev is ignored.
        assert!(!w.patch(1, &patch(r#"{"other":1}"#)).unwrap());
        assert!(!w.patch(2, &patch(r#"{"items":[]}"#)).unwrap());
        assert!(w.patch(1, &patch(r#"{"items":[]}"#)).is_err());
    }

    /// The morph's "before" of a grid keeps the words of the pointed item only, and lays out
    /// exactly as the whole version does, in every pane a grid gets.
    #[test]
    fn a_grids_before_lays_out_as_the_grid_does() {
        use crate::font::EstimateMeasure;
        use crate::layout::{layout, Corners, Pane, Size};
        let many: Vec<(String, &str, Option<&str>)> = (0..25)
            .map(|i| {
                let (st, m) = match i % 5 {
                    0 => ("needs-you", None),
                    1 => ("notice", Some("cross")),
                    2 => ("notice", Some("check")),
                    3 => ("working", None),
                    _ => ("calm", None),
                };
                (alloc::format!("item-{i}"), st, m)
            })
            .collect();
        for n in [1, 2, 3, 4, 7, 12, 18, 25] {
            let items: Vec<(&str, &str, Option<&str>)> = many[..n]
                .iter()
                .map(|(i, s, m)| (i.as_str(), *s, *m))
                .collect();
            let mut w = grid(&items);
            for _ in 0..(n / 2) {
                w.step_pointer(true);
            }
            let lean = w.before();
            if n > 3 {
                let (li, p) = lean.entities().unwrap();
                assert!(li
                    .iter()
                    .enumerate()
                    .all(|(i, it)| (i == p) != it.name.is_empty()));
            } else {
                assert_eq!(lean, w, "text rows keep every word");
            }
            for (wd, h) in [
                (240.0, 240.0),
                (240.0, 119.0),
                (240.0, 78.0),
                (240.0, 58.0),
                (119.0, 240.0),
                (78.0, 240.0),
            ] {
                let pane = Pane {
                    size: Size { w: wd, h },
                    corners: Corners::all(12.0),
                    surface: None,
                    step: None,
                    answer: None,
                };
                let a = layout(&w, &pane, 0, &EstimateMeasure);
                let b = layout(&lean, &pane, 0, &EstimateMeasure);
                assert_eq!(a.draws, b.draws, "{n} items in {wd}x{h}");
            }
        }
    }

    /// The pointed item's time ticks only in a pane whose form draws it: the hero's byline.
    #[test]
    fn a_grids_time_ticks_only_where_it_is_drawn() {
        use crate::layout::Size;
        let with_time = |n: usize| {
            let mut w = grid(&FIVE[..n]);
            if let Kind::Entities { items, .. } = &mut w.elements[0].kind {
                items[0].since = Some(Text::Time(TimeText::Elapsed {
                    since: 0,
                    format: TimeFormat::Short,
                }));
            }
            w
        };
        let size = |w: f32, h: f32| Size { w, h };
        let five = with_time(5);
        assert!(five.next_change(0).is_some());
        assert!(
            five.next_change_in(0, size(240.0, 240.0)).is_some(),
            "the hero, full"
        );
        assert!(
            five.next_change_in(0, size(240.0, 119.0)).is_some(),
            "the hero, a half"
        );
        assert!(
            five.next_change_in(0, size(240.0, 78.0)).is_none(),
            "the count line"
        );
        assert!(
            five.next_change_in(0, size(240.0, 58.0)).is_none(),
            "the count line"
        );
        assert!(
            five.next_change_in(0, size(113.0, 240.0)).is_none(),
            "a column"
        );
        let three = with_time(3);
        assert!(three.next_change(0).is_none(), "text rows everywhere");
        assert!(three.next_change_in(0, size(240.0, 240.0)).is_none());
    }

    /// Props that are not an object set nothing, and the rest of the patch applies (as before
    /// the props were read typed); a value that does not read leaves the whole widget as it was.
    #[test]
    fn a_patch_skips_what_is_not_props_and_is_all_or_nothing() {
        let define = r#"{"t":"define","id":"w","rev":1,"status":"working","elements":[{"key":"a","type":"Label","props":{"text":"api"}},{"key":"e","type":"Headline","props":{"text":"On it"}},{"key":"l","type":"Label","props":{"text":"web"}}]}"#;
        let HubMessage::Define(mut w) = HubMessage::parse(define).unwrap() else {
            panic!("not a define")
        };
        let set = |json: &str| match HubMessage::parse(json).unwrap() {
            HubMessage::Patch { set, .. } => set,
            other => panic!("not a patch: {other:?}"),
        };
        let text = |w: &Widget, i: usize| match &w.elements[i].kind {
            Kind::Label { text } => text.clone(),
            Kind::Headline { text } => text.at(0),
            other => panic!("{other:?}"),
        };
        // `e` is not an object: skipped; `l` applies.
        let s = set(r#"{"t":"patch","id":"w","rev":1,"set":{"e":5,"l":{"text":"x"}}}"#);
        assert_eq!(w.patch(1, &s), Ok(true));
        assert_eq!((text(&w, 1), text(&w, 2)), ("On it".into(), "x".into()));
        for odd in [r#""text""#, "[1]", "null", "true"] {
            let s = set(&format!(
                r#"{{"t":"patch","id":"w","rev":1,"set":{{"e":{odd}}}}}"#
            ));
            assert_eq!(w.patch(1, &s), Ok(false), "{odd}");
        }
        // `a` (first in key order) reads, `e` does not: nothing changes, `a` included.
        let s = set(
            r#"{"t":"patch","id":"w","rev":1,"set":{"a":{"text":"cli"},"e":{"text":{"bad":1}}}}"#,
        );
        assert!(w.patch(1, &s).is_err());
        assert_eq!(text(&w, 0), "api");
        assert_eq!(text(&w, 1), "On it");
    }

    /// An error never quotes the hub's content (the device logs it): its category and place.
    #[test]
    fn a_json_error_names_no_content() {
        let set = r#"{"t":"patch","id":"w","rev":1,"set":{"g":{"items":"secret words"}}}"#;
        let HubMessage::Patch { set, .. } = HubMessage::parse(set).unwrap() else {
            panic!()
        };
        let mut g = grid(&FIVE);
        g.id = "w".into();
        let mut s = PatchSet::new();
        s.insert("g".into(), set["g"].clone());
        let e = g.patch(1, &s).unwrap_err();
        assert!(!e.contains("secret"), "{e}");
        let e = HubMessage::parse(r#"{"t":"define","id":"w","rev":"secret words"}"#).unwrap_err();
        assert!(!e.contains("secret"), "{e}");
        let e = HubMessage::parse(r#"{"t":"define","id":"w"}"#).unwrap_err();
        assert!(e.starts_with("missing field"), "{e}");
    }

    impl Widget {
        /// The widget with its grid taken out (a widget that was not a grid before).
        fn clone_without_grid(&self) -> Widget {
            let mut w = self.clone();
            w.elements.clear();
            w
        }
    }
}
