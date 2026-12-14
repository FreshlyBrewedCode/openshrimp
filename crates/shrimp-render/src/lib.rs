//! Host renders of the device core (std only, so `shrimp-core` stays `no_std`): plays a shared
//! scenario's scenes (the fixtures the lab writes, `crates/shrimp-core/tests/fixtures/`: the
//! compiled widgets and the scene of every step) through `compose` and the rasterizer, **strip by
//! strip as the device draws them**, and writes PNGs.
//!
//! - `cargo run -p shrimp-render -- <scenario>|all [--out DIR] [--columns N | --bands N]
//!   [--nearest] [--motion [--snap] [--crisp]] [--move I MS,MS,…]`: one PNG per scene
//!   (`<scenario>-<i>.png`); with `--motion` also frames of every transition with the content
//!   morphing (`--snap`: snapping as before the morph); `--move` frames of one transition at
//!   given times.
//! - `cargo run --release -p shrimp-render --bin bench`: time per frame in strips, peak stack
//!   and heap, flash of the baked bitmaps.
//! - `scripts/core-vs-lab.sh`: the core's PNGs next to the lab's screenshots of the same scenes;
//!   `scripts/morph-vs-lab.sh`: strips of morph frames next to the lab's of the same moves.
//! - `cargo run --release -p shrimp-render --bin shrimp-preview -- <image> --port <port>`: any
//!   PNG or JPEG on the board's panel over USB ([`preview`]; `crates/shrimp-firmware/preview.sh`).

pub mod c6;
pub mod preview;

use serde_json::Value;
use shrimp_core::display::LayoutCache;
use shrimp_core::display::{compose_answered, DisplayList};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::{frame_of, interpolate, transition_ms, Frame};
use shrimp_core::layout::Answer;
use shrimp_core::morph::{self, Content, Morph};
use shrimp_core::protocol::{HubMessage, Scene, SceneDots};
use shrimp_core::raster::{draw, from_wire, Area, Options};
use shrimp_core::widget::{Kind, Widget};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The fixtures the lab writes (`bun run core:fixtures`).
pub fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../shrimp-core/tests/fixtures")
}

/// Every scenario id with a fixture.
pub fn scenario_ids() -> Vec<String> {
    let mut ids: Vec<String> = std::fs::read_dir(fixtures_dir())
        .expect("fixtures: run `bun run core:fixtures`")
        .filter_map(|e| {
            let p = e.ok()?.path();
            if p.extension()? != "json" {
                return None;
            }
            Some(p.file_stem()?.to_string_lossy().into_owned())
        })
        .collect();
    ids.sort();
    ids
}

/// One step of a scenario at rest.
#[derive(Clone)]
pub struct Step {
    /// Scenario time, ms (the lab's `seek`).
    pub at: i64,
    /// The clock, ms since the epoch.
    pub now: i64,
    pub frame: Frame,
    pub widgets: BTreeMap<String, Widget>,
    /// The answers the device shows (an answered Choice during its "got it"), by widget.
    pub answers: BTreeMap<String, Answer>,
    /// The scene's position dots (focus with two or more widgets).
    pub dots: Option<SceneDots>,
}

impl Step {
    pub fn list(&self) -> DisplayList {
        compose_answered(
            &self.frame,
            &|id| self.widgets.get(id),
            &|id| self.answers.get(id).copied(),
            self.now,
            &FontMeasure,
        )
    }

    /// [`Step::list`] with the position dots over it as they show right after a move (all of
    /// them, as the lab's simulator shows a scene it was seeked to).
    pub fn list_with_dots(&self) -> DisplayList {
        let mut l = self.list();
        with_dots(&mut l, self.dots.as_ref(), &self.frame);
        l
    }
}

/// Pushes the scene's dots, all of them whole, on the surface under them in `frame`.
pub fn with_dots(l: &mut DisplayList, dots: Option<&SceneDots>, frame: &Frame) {
    if let Some(d) = dots {
        shrimp_core::dots::push(l, d, shrimp_core::dots::surface_under(frame), &[1.0; 6]);
    }
}

/// A scenario's steps, from its fixture.
pub fn scenario(id: &str) -> Vec<Step> {
    let path = fixtures_dir().join(format!("{id}.json"));
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("{}: {e} (ids: {:?})", path.display(), scenario_ids()));
    let v: Value = serde_json::from_str(&text).unwrap();
    v["scenes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|sc| {
            let widgets: BTreeMap<String, Widget> = sc["defines"]
                .as_object()
                .unwrap()
                .iter()
                .map(|(id, d)| match HubMessage::parse(&d.to_string()).unwrap() {
                    HubMessage::Define(w) => (id.clone(), w),
                    other => panic!("not a define: {other:?}"),
                })
                .collect();
            let answers = sc["panes"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|p| {
                    let id = p["widget"].as_str()?;
                    Some((
                        id.to_string(),
                        answer(widgets.get(id)?, p["chosen"].as_str()?)?,
                    ))
                })
                .collect();
            let scene = Scene::parse(&sc["scene"].to_string()).unwrap();
            Step {
                at: sc["at"].as_i64().unwrap(),
                now: sc["now"].as_i64().unwrap(),
                frame: frame_of(&scene),
                widgets,
                answers,
                dots: scene.dots,
            }
        })
        .collect()
}

/// The answer `value` on the widget's Choice, as the device holds it.
fn answer(w: &Widget, value: &str) -> Option<Answer> {
    w.elements
        .iter()
        .enumerate()
        .find_map(|(i, e)| match &e.kind {
            Kind::Choice { options, .. } => Some(Answer {
                element: i as u8,
                option: options.iter().position(|o| o.value == value)? as u8,
            }),
            _ => None,
        })
}

/// The frame `t` (0…1, linear) of the way from step `a` to `b`, with both steps' widgets.
pub fn between(a: &Step, b: &Step, t: f32) -> DisplayList {
    let mid = interpolate(&a.frame, &b.frame, t, transition_ms(&a.frame, &b.frame));
    compose_answered(
        &mid,
        &|id| b.widgets.get(id).or_else(|| a.widgets.get(id)),
        &|id| b.answers.get(id).or_else(|| a.answers.get(id)).copied(),
        b.now,
        &FontMeasure,
    )
}

impl Content for Step {
    fn widget(&self, id: &str) -> Option<&Widget> {
        self.widgets.get(id)
    }
    fn answer(&self, id: &str) -> Option<Answer> {
        self.answers.get(id).copied()
    }
}

/// The move from step `a` to `b` with its content morphing: both steps' widgets, laid out at
/// `b`'s clock. The same scene twice is a widget changing in place, over the content duration.
pub fn morph(a: &Step, b: &Step, options: morph::Options) -> Morph {
    Morph::new(
        a.frame.clone(),
        b.frame.clone(),
        move_ms(a, b),
        a,
        b,
        b.now,
        &FontMeasure,
        options,
        None,
    )
}

/// How long the move from `a` to `b` takes (ms).
pub fn move_ms(a: &Step, b: &Step) -> u32 {
    if a.frame == b.frame {
        shrimp_core::tokens::motion::CONTENT_MS
    } else {
        transition_ms(&a.frame, &b.frame)
    }
}

/// The frame `t` (0…1, linear) of a prepared morph from `a` to `b`.
pub fn morph_at(m: &mut Morph, a: &Step, b: &Step, t: f32) -> DisplayList {
    let frame = m.frame_at(t);
    m.compose(
        &frame,
        t,
        b.now,
        a,
        b,
        &FontMeasure,
        &mut LayoutCache::default(),
    )
}

/// How a frame is cut up for drawing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cut {
    /// Column strips this wide, right to left (the C6's way).
    Columns(i32),
    /// Bands this high, top to bottom (the fallback).
    Bands(i32),
}

impl Cut {
    pub fn areas(self) -> Box<dyn Iterator<Item = Area>> {
        match self {
            Cut::Columns(w) => Box::new(Area::screen().columns(w)),
            Cut::Bands(h) => Box::new(Area::screen().bands(h)),
        }
    }

    /// The largest strip, in pixels: the device's buffer.
    pub fn buffer_pixels(self) -> usize {
        let s = Area::screen();
        match self {
            Cut::Columns(w) => (w.min(s.w) * s.h) as usize,
            Cut::Bands(h) => (h.min(s.h) * s.w) as usize,
        }
    }
}

/// A whole frame (wire-order RGB565), drawn strip by strip into one strip buffer.
pub fn render(list: &DisplayList, cut: Cut, opts: &Options) -> Vec<u16> {
    let s = Area::screen();
    let mut frame = vec![0u16; s.pixels()];
    let mut strip = vec![0u16; cut.buffer_pixels()];
    for a in cut.areas() {
        draw(list, a, &mut strip, opts);
        for y in 0..a.h {
            let at = ((a.y + y) * s.w + a.x) as usize;
            frame[at..at + a.w as usize]
                .copy_from_slice(&strip[(y * a.w) as usize..((y + 1) * a.w) as usize]);
        }
    }
    frame
}

/// A frame as 8-bit RGB.
pub fn rgb(frame: &[u16]) -> Vec<u8> {
    frame
        .iter()
        .flat_map(|p| {
            let c = from_wire(*p);
            [c.r(), c.g(), c.b()]
        })
        .collect()
}

pub fn write_png(path: &Path, rgb: &[u8], w: u32, h: u32) {
    let file = std::fs::File::create(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let mut enc = png::Encoder::new(std::io::BufWriter::new(file), w, h);
    enc.set_color(png::ColorType::Rgb);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().unwrap().write_image_data(rgb).unwrap();
}

/// 8-bit RGB pixels of a PNG (RGB or RGBA) and its size.
pub fn read_png(path: &Path) -> (Vec<u8>, u32, u32) {
    let dec = png::Decoder::new(std::fs::File::open(path).unwrap());
    let mut r = dec.read_info().unwrap();
    let mut buf = vec![0; r.output_buffer_size()];
    let info = r.next_frame(&mut buf).unwrap();
    let px = match info.color_type {
        png::ColorType::Rgb => buf[..info.buffer_size()].to_vec(),
        png::ColorType::Rgba => buf[..info.buffer_size()]
            .chunks(4)
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect(),
        other => panic!("{}: {other:?}", path.display()),
    };
    (px, info.width, info.height)
}
