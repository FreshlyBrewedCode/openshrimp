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

/// The catalog's element types (`ELEMENT_TYPES` in `packages/schema`).
pub const ELEMENT_TYPES: [&str; 18] = [
    "Label",
    "Value",
    "Unit",
    "Detail",
    "Bar",
    "EdgeGauge",
    "Steps",
    "List",
    "Toggle",
    "Choice",
    "Shrimp",
    "Trend",
    "Result",
    "Celebrate",
    "ScanCode",
    "ShortCode",
    "Handoff",
    "PhoneOption",
];

/// The elements this core draws, for the device's `hello`: what agent status and asks use.
pub const DRAWN: [&str; 7] = [
    "Label", "Value", "Detail", "Bar", "Choice", "Shrimp", "Result",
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

#[derive(Clone, Debug, PartialEq)]
pub struct ChoiceOption {
    pub label: String,
    pub value: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mark {
    Check,
    Cross,
}

/// An element's type and typed props.
#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    Value {
        text: Text,
        short: Option<String>,
    },
    Label {
        text: String,
        short: Option<String>,
    },
    /// Parts drawn joined with " · ".
    Detail {
        parts: Vec<Text>,
    },
    Bar {
        value: Fraction,
    },
    Shrimp {
        state: String,
    },
    Choice {
        options: Vec<ChoiceOption>,
        primary: usize,
    },
    Result {
        mark: Mark,
    },
    /// An element the core does not draw (yet), by its type name.
    Other(String),
}

impl Kind {
    /// The catalog name of the element's type.
    pub fn type_name(&self) -> &str {
        match self {
            Kind::Value { .. } => "Value",
            Kind::Label { .. } => "Label",
            Kind::Detail { .. } => "Detail",
            Kind::Bar { .. } => "Bar",
            Kind::Shrimp { .. } => "Shrimp",
            Kind::Choice { .. } => "Choice",
            Kind::Result { .. } => "Result",
            Kind::Other(t) => t,
        }
    }

    /// Typed props of an element of type `ty`. Lenient where the hub already validated: a
    /// prop that does not read is an error only when the element cannot be drawn without it.
    pub fn parse(ty: &str, props: &Map<String, Value>) -> Result<Kind, String> {
        let s = |k: &str| props.get(k).and_then(Value::as_str).map(String::from);
        let need = |k: &str| s(k).ok_or_else(|| alloc::format!("{ty}.{k} is missing"));
        Ok(match ty {
            "Value" => Kind::Value {
                text: text_of(props.get("text")).ok_or("Value.text is not a text")?,
                short: s("short"),
            },
            "Label" => Kind::Label {
                text: need("text")?,
                short: s("short"),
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
            "Shrimp" => Kind::Shrimp {
                state: need("state")?,
            },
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
            "Result" => Kind::Result {
                mark: match s("mark").as_deref() {
                    Some("cross") => Mark::Cross,
                    Some("check") => Mark::Check,
                    _ => return Err("Result.mark is check or cross".into()),
                },
            },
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

fn text_of(v: Option<&Value>) -> Option<Text> {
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
    /// Keep-order: most important first.
    pub elements: Vec<Element>,
}

impl Widget {
    /// The surface the widget asks for: its own, else its status's.
    pub fn own_surface(&self) -> Surface {
        self.surface.unwrap_or(self.status.surface())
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
        for e in &self.elements {
            match &e.kind {
                Kind::Value {
                    text: Text::Time(tt),
                    ..
                } => at(tt.next_change(now)),
                Kind::Detail { parts } => {
                    for p in parts {
                        if let Text::Time(tt) = p {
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
