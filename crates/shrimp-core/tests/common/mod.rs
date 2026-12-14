//! Shared helpers of the integration tests: the scenario fixtures (written by the lab, see
//! `packages/lab/src/core-fixtures.ts`), keys in the lab's spelling, snapshot files.
#![allow(dead_code)]

use serde_json::Value;
use shrimp_core::layout::{Draw, Key, PaneLayout, Part};
use shrimp_core::protocol::{HubMessage, Scene};
use shrimp_core::widget::Widget;
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::PathBuf;

pub fn dir(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join(name)
}

/// Every fixture, by scenario id.
pub fn fixtures() -> BTreeMap<String, Value> {
    let mut out = BTreeMap::new();
    for e in std::fs::read_dir(dir("fixtures")).unwrap() {
        let p = e.unwrap().path();
        if p.extension().is_some_and(|x| x == "json") {
            let v: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
            out.insert(v["id"].as_str().unwrap().to_string(), v);
        }
    }
    assert!(
        out.len() >= 10,
        "fixtures missing: run `bun run core:fixtures`"
    );
    out
}

pub fn scene_of(v: &Value) -> Scene {
    Scene::parse(&v.to_string()).unwrap()
}

/// The widgets a fixture scene defines, parsed as the device parses `define` messages.
pub fn widgets_of(scene: &Value) -> BTreeMap<String, Widget> {
    scene["defines"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(id, d)| match HubMessage::parse(&d.to_string()).unwrap() {
            HubMessage::Define(w) => (id.clone(), w),
            other => panic!("not a define: {other:?}"),
        })
        .collect()
}

/// A draw's key as the lab writes it (`byline/icon`, `headline@0`, `choice/option1/text@0`).
pub fn lab_key(w: &Widget, k: &Key) -> String {
    let el = k.element_key(w);
    match k.part {
        Part::Line(i) => format!("{el}@{i}"),
        Part::Icon => format!("{el}/icon"),
        Part::Badge => format!("{el}/badge"),
        Part::Time => format!("{el}/time@0"),
        Part::Track => format!("{el}/track"),
        Part::Fill => format!("{el}/fill"),
        Part::Edge => format!("{el}/edge"),
        Part::Button(i) => format!("{el}/option{i}/button"),
        Part::ButtonText(i) => format!("{el}/option{i}/text@0"),
        Part::ButtonCheck(i) => format!("{el}/option{i}/check"),
        Part::RowDot(i) => format!("{el}/row{i}/dot"),
        Part::RowText(i) => format!("{el}/row{i}/text@0"),
        Part::ItemIcon(i) => format!("{el}/item{i}/icon"),
        Part::ItemBadge(i) => format!("{el}/item{i}/badge"),
        Part::ItemEye(i) => format!("{el}/item{i}/eye"),
        Part::ItemName(i) => format!("{el}/item{i}/name@0"),
        Part::ItemText(i, l) => format!("{el}/item{i}/text@{l}"),
        Part::More => format!("{el}/more@0"),
        Part::Pointer => format!("{el}/pointer"),
        Part::Name => format!("{el}/name@0"),
        Part::Title => format!("{el}/title@0"),
        Part::Count => format!("{el}/count@0"),
        Part::CountBadge(i) => format!("{el}/count{i}/badge"),
        Part::CountNumber(i) => format!("{el}/count{i}/number@0"),
    }
}

fn n(v: f32) -> String {
    let r = (v * 100.0).round() / 100.0;
    if r == r.trunc() {
        format!("{}", r as i64)
    } else {
        format!("{r}")
    }
}

/// A pane layout as text, for snapshots: design units, two decimals.
pub fn describe(w: &Widget, l: &PaneLayout) -> String {
    let mut s = String::new();
    let shown: Vec<String> = l
        .shown
        .iter()
        .map(|x| {
            let e = &w.elements[x.element as usize];
            format!("{}:{}", e.kind.type_name(), x.form.name())
        })
        .collect();
    writeln!(
        s,
        "{} {:?} on {} · {}",
        l.step.name(),
        l.arrangement,
        l.surface.name(),
        shown.join(" ")
    )
    .unwrap();
    for d in &l.draws {
        let key = lab_key(w, &d.key);
        match &d.draw {
            Draw::Text(t) => writeln!(
                s,
                "  {key}: text {},{} w{} lh{} {}@{} #{:06X} {:?}",
                n(t.x),
                n(t.y),
                n(t.w),
                n(t.line_height),
                n(t.size),
                t.weight,
                t.color.0,
                t.text
            ),
            Draw::Rect {
                x,
                y,
                w,
                h,
                r,
                fill,
                stroke,
            } => writeln!(
                s,
                "  {key}: rect {},{} {}x{} r{}{}{}",
                n(*x),
                n(*y),
                n(*w),
                n(*h),
                n(*r),
                fill.map(|c| format!(" fill #{:06X}", c.0))
                    .unwrap_or_default(),
                stroke
                    .map(|(c, w)| format!(" stroke #{:06X} {}", c.0, n(w)))
                    .unwrap_or_default()
            ),
            Draw::Glyph {
                glyph,
                x,
                y,
                w,
                h,
                colors,
            } => writeln!(
                s,
                "  {key}: glyph {} {},{} {}x{} #{:06X}",
                glyph.name(),
                n(*x),
                n(*y),
                n(*w),
                n(*h),
                colors[0].0
            ),
        }
        .unwrap();
    }
    for h in &l.hits {
        writeln!(
            s,
            "  hit {} {:?}: {},{} {}x{}",
            w.elements[h.element as usize].key,
            h.value,
            n(h.x),
            n(h.y),
            n(h.w),
            n(h.h)
        )
        .unwrap();
    }
    s
}

/// Compares `actual` with the snapshot file `tests/snapshots/<name>.txt`; with
/// `UPDATE_SNAPSHOTS=1` it (re)writes the file instead.
pub fn snapshot(name: &str, actual: &str) {
    let path = dir("snapshots").join(format!("{name}.txt"));
    if std::env::var("UPDATE_SNAPSHOTS").is_ok_and(|v| v == "1") {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, actual).unwrap();
        return;
    }
    let expected = std::fs::read_to_string(&path).unwrap_or_else(|_| {
        panic!(
            "no snapshot {}: run with UPDATE_SNAPSHOTS=1 and review it",
            path.display()
        )
    });
    if expected != actual {
        let diff: Vec<String> = expected
            .lines()
            .zip(actual.lines())
            .filter(|(a, b)| a != b)
            .take(8)
            .map(|(a, b)| format!("- {a}\n+ {b}"))
            .collect();
        panic!(
            "snapshot {name} changed (UPDATE_SNAPSHOTS=1 to accept, after looking):\n{}\n(lines: {} → {})",
            diff.join("\n"),
            expected.lines().count(),
            actual.lines().count()
        );
    }
}

/// The answers a fixture scene's device shows (the lab's `chosen`), by widget.
pub fn answers_of(
    scene: &Value,
    widgets: &BTreeMap<String, Widget>,
) -> BTreeMap<String, shrimp_core::layout::Answer> {
    scene["panes"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| {
            let id = p["widget"].as_str()?;
            let value = p["chosen"].as_str()?;
            let w = widgets.get(id)?;
            w.elements
                .iter()
                .enumerate()
                .find_map(|(i, e)| match &e.kind {
                    shrimp_core::widget::Kind::Choice { options, .. } => Some((
                        id.to_string(),
                        shrimp_core::layout::Answer {
                            element: i as u8,
                            option: options.iter().position(|o| o.value == value)? as u8,
                        },
                    )),
                    _ => None,
                })
        })
        .collect()
}

/// A morph item's key as the lab writes it, without the line (`state`, `shrimp/body`,
/// `choice/option1/text`).
pub fn item_key(k: &shrimp_core::morph::ItemKey) -> String {
    let el = &k.element;
    match k.part {
        Part::Line(_) => el.clone(),
        Part::ButtonText(i) => format!("{el}/option{i}/text"),
        Part::Icon => format!("{el}/icon"),
        Part::Badge => format!("{el}/badge"),
        Part::Time => format!("{el}/time"),
        Part::Track => format!("{el}/track"),
        Part::Fill => format!("{el}/fill"),
        Part::Edge => format!("{el}/edge"),
        Part::Button(i) => format!("{el}/option{i}/button"),
        Part::ButtonCheck(i) => format!("{el}/option{i}/check"),
        Part::RowDot(i) => format!("{el}/row{i}/dot"),
        Part::RowText(i) => format!("{el}/row{i}/text"),
        Part::ItemIcon(i) => format!("{el}/item{i}/icon"),
        Part::ItemBadge(i) => format!("{el}/item{i}/badge"),
        Part::ItemEye(i) => format!("{el}/item{i}/eye"),
        Part::ItemName(i) => format!("{el}/item{i}/name"),
        Part::ItemText(i, _) => format!("{el}/item{i}/text"),
        Part::More => format!("{el}/more"),
        Part::Pointer => format!("{el}/pointer"),
        Part::Name => format!("{el}/name"),
        Part::Title => format!("{el}/title"),
        Part::Count => format!("{el}/count"),
        Part::CountBadge(i) => format!("{el}/count{i}/badge"),
        Part::CountNumber(i) => format!("{el}/count{i}/number"),
    }
}
