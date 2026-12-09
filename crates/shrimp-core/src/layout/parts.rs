//! Draws of single elements, shared by the arrangements: the shrimp, the result disc and mark,
//! the bar (and the bar as the pane's bottom edge), the choice buttons.

use alloc::vec::Vec;

use super::text::{Run, Str};
use super::{Ctx, Draw, Hit, Key, Keyed, Part};
use crate::tokens::{metrics, shrimp_look, type_scale, ColorRole, GlyphId, Step};
use crate::widget::{ChoiceOption, Mark};

fn key(element: u8, part: Part) -> Key {
    Key { element, part }
}

fn glyph(k: Key, g: GlyphId, x: f32, y: f32, size: f32, c0: crate::tokens::Color) -> Keyed {
    Keyed {
        key: k,
        draw: Draw::Glyph {
            glyph: g,
            x,
            y,
            w: size,
            h: size,
            colors: [c0, c0],
        },
    }
}

/// The shrimp in a state: its body, and its eye cut in the background colour.
pub fn shrimp(ctx: &Ctx, el: u8, state: &str, x: f32, y: f32, size: f32) -> Vec<Keyed> {
    let look = shrimp_look(state)
        .or_else(|| shrimp_look("idle"))
        .expect("glyphs.json has an idle shrimp");
    alloc::vec![
        glyph(
            key(el, Part::Body),
            GlyphId::Shrimp,
            x,
            y,
            size,
            ctx.color(look.body)
        ),
        glyph(
            key(el, Part::Eye(look.eye)),
            look.eye,
            x,
            y,
            size,
            ctx.color(ColorRole::Background)
        ),
    ]
}

/// The result disc with its mark: a check on the text colour, a cross on the accent.
pub fn disc(ctx: &Ctx, el: u8, mark: Mark, x: f32, y: f32, size: f32) -> Vec<Keyed> {
    let check = mark == Mark::Check;
    let m = if check {
        GlyphId::DiscCheck
    } else {
        GlyphId::DiscCross
    };
    let fill = ctx.color(if check {
        ColorRole::Text
    } else {
        ColorRole::Accent
    });
    alloc::vec![
        glyph(key(el, Part::Disc), GlyphId::Disc, x, y, size, fill),
        glyph(
            key(el, Part::DiscMark(m)),
            m,
            x,
            y,
            size,
            ctx.color(ColorRole::Background)
        ),
    ]
}

/// The result mark alone (rows).
pub fn mark(ctx: &Ctx, el: u8, mark: Mark, x: f32, y: f32, size: f32) -> Keyed {
    let (g, role) = match mark {
        Mark::Check => (GlyphId::MarkCheck, ColorRole::Text),
        Mark::Cross => (GlyphId::MarkCross, ColorRole::Accent),
    };
    glyph(key(el, Part::Mark(g)), g, x, y, size, ctx.color(role))
}

fn rect(k: Key, x: f32, y: f32, w: f32, h: f32, r: f32, fill: crate::tokens::Color) -> Keyed {
    Keyed {
        key: k,
        draw: Draw::Rect {
            x,
            y,
            w,
            h,
            r,
            fill: Some(fill),
            stroke: None,
        },
    }
}

/// A progress bar: the track, and the fill when there is progress.
pub fn bar(ctx: &Ctx, el: u8, value: f32, x: f32, y: f32, w: f32, h: f32) -> Vec<Keyed> {
    let v = value.clamp(0.0, 1.0);
    let mut out = alloc::vec![rect(
        key(el, Part::Track),
        x,
        y,
        w,
        h,
        h / 2.0,
        ctx.color(ColorRole::Track)
    )];
    if v > 0.0 {
        out.push(rect(
            key(el, Part::Fill),
            x,
            y,
            h.max(w * v),
            h,
            h / 2.0,
            ctx.color(ColorRole::Fill),
        ));
    }
    out
}

/// The bar as the pane's bottom edge: along the straight part of the edge, between the corner
/// radii, so a rounded corner never clips it.
pub fn edge(ctx: &Ctx, el: u8, value: f32) -> Keyed {
    let h = metrics::BAR.height.get(ctx.step);
    let v = value.clamp(0.0, 1.0);
    let w = (ctx.size.w - ctx.corners.bl - ctx.corners.br) * v;
    rect(
        key(el, Part::Edge),
        ctx.corners.bl,
        ctx.size.h - h,
        w,
        h,
        0.0,
        ctx.color(ColorRole::Fill),
    )
}

/// Two buttons side by side; the primary one filled in the accent. Adds their touch targets.
/// Answered (`chosen`, an option index), the chosen one is drawn confirmed, filled with a check
/// before its label, the other one dimmed, and neither takes touches any more (the lab's
/// `choiceDraw`).
#[allow(clippy::too_many_arguments)]
pub fn choice(
    ctx: &Ctx,
    el: u8,
    options: &[ChoiceOption],
    primary: usize,
    chosen: Option<usize>,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    hits: &mut Vec<Hit>,
) -> Vec<Keyed> {
    let m = metrics::CHOICE;
    // The gap per pane is catalog version 2's; the core keeps the full screen's until #68.
    let gap = m.gap.get(Step::Full);
    let bw = (w - gap) / 2.0;
    let size = type_scale::BUTTON.first(ctx.step, 17.0);
    let lh = type_scale::BUTTON.line_box(size);
    let chosen = chosen.filter(|&i| i < options.len());
    let primary = chosen.unwrap_or(primary);
    let mut out = Vec::new();
    for (i, o) in options.iter().enumerate().take(2) {
        let bx = x + i as f32 * (bw + gap);
        let is_primary = i == primary;
        let dimmed = chosen.is_some() && !is_primary;
        if chosen.is_none() {
            hits.push(Hit {
                element: el,
                option: i as u8,
                value: o.value.clone(),
                x: bx,
                y,
                w: bw,
                h,
            });
        }
        let accent = ctx.color(ColorRole::Accent);
        let role = if is_primary {
            ColorRole::Background
        } else if dimmed {
            ColorRole::Dim
        } else {
            ColorRole::Text
        };
        out.push(Keyed {
            key: key(el, Part::Button(i as u8)),
            draw: Draw::Rect {
                x: bx,
                y,
                w: bw,
                h,
                r: h / 2.0,
                fill: is_primary.then_some(accent),
                stroke: Some((if is_primary { accent } else { ctx.color(role) }, m.border)),
            },
        });
        let color = ctx.color(role);
        let r = Run::new(type_scale::BUTTON, size, color, Str::plain(&o.label));
        let ty = y + (h - lh) / 2.0;
        if chosen == Some(i) {
            let tw = ctx.width(&r);
            let gx = bx + (bw - (m.icon + m.icon_gap + tw)) / 2.0;
            out.push(glyph(
                key(el, Part::ButtonCheck(i as u8)),
                GlyphId::MarkCheck,
                gx,
                y + (h - m.icon) / 2.0,
                m.icon,
                color,
            ));
            out.push(Keyed {
                key: key(el, Part::ButtonText(i as u8)),
                draw: ctx.line(&r, gx + m.icon + m.icon_gap, ty, tw + 1.0, lh, 0.0),
            });
        } else {
            out.push(Keyed {
                key: key(el, Part::ButtonText(i as u8)),
                draw: ctx.line(&r, bx, ty, bw, lh, 0.5),
            });
        }
    }
    out
}
