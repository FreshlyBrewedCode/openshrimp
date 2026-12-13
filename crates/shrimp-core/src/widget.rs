//! A compiled widget as the device holds it: the protocol's `define`, its elements in keep-order
//! with typed props, and `patch` applied on top. Elements this core does not draw yet are kept
//! as [`Kind::Other`] (the hub replaces them by their fallbacks when the device's `hello` says
//! so, see [`DRAWN`]); the layout skips them.
//!
//! Adding an element: a variant of [`Kind`], its props in [`Kind::parse`], its type in
//! [`DRAWN`], and its place in the layout (`layout/`).

use alloc::string::{String, ToString};
use alloc::vec::Vec;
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
pub const DRAWN: [&str; 7] = [
    "Label", "Headline", "Value", "Detail", "Bar", "List", "Choice",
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
    /// Several entities in one widget, in the sender's order (most urgent first). Parsed, not
    /// yet laid out: the layout skips it until the roster lands (#215).
    Entities {
        items: Vec<EntityItem>,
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
                Kind::Entities { items }
            }
            other => Kind::Other(other.to_string()),
        })
    }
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
            let format = |default| match o.get("format").and_then(Value::as_str) {
                Some("clock") => TimeFormat::Clock,
                Some("short") => TimeFormat::Short,
                _ => default,
            };
            if let Some(at) = o.get("$countdown").and_then(Value::as_str) {
                Some(Text::Time(TimeText::Countdown {
                    at: parse_timestamp(at)?,
                    format: format(TimeFormat::Clock),
                }))
            } else if let Some(since) = o.get("$elapsed").and_then(Value::as_str) {
                Some(Text::Time(TimeText::Elapsed {
                    since: parse_timestamp(since)?,
                    format: format(TimeFormat::Short),
                }))
            } else {
                None
            }
        }
        _ => None,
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

/// One element of a widget.
#[derive(Clone, Debug, PartialEq)]
pub struct Element {
    pub key: String,
    pub kind: Kind,
    /// The props as sent, so a patch can replace single values.
    props: Map<String, Value>,
}

impl Element {
    pub fn new(key: &str, ty: &str, props: Map<String, Value>) -> Result<Element, String> {
        Ok(Element {
            key: key.to_string(),
            kind: Kind::parse(ty, &props)?,
            props,
        })
    }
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

    /// Applies a `patch` (`set[elementKey][prop]` = new whole value). A patch for another rev
    /// is ignored (a define follows). Values that do not read leave the element as it was.
    pub fn patch(&mut self, rev: u32, set: &Map<String, Value>) -> Result<(), String> {
        if rev != self.rev {
            return Ok(());
        }
        for (key, props) in set {
            let Some(el) = self.elements.iter_mut().find(|e| &e.key == key) else {
                continue;
            };
            let Some(props) = props.as_object() else {
                continue;
            };
            let mut next = el.props.clone();
            for (k, v) in props {
                next.insert(k.clone(), v.clone());
            }
            el.kind = Kind::parse(el.kind.type_name(), &next)?;
            el.props = next;
        }
        Ok(())
    }

    /// When the next time value of the widget changes after `now`, if any ticks: a time text's
    /// next second, a moving bar's next pixel ([`crate::time::Progress::next_change`]).
    pub fn next_change(&self, now: Ms) -> Option<Ms> {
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
                Kind::Entities { items } => {
                    for i in items {
                        if let Some(Text::Time(tt)) = &i.since {
                            at(tt.next_change(now));
                        }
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
