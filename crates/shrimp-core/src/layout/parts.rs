//! Draws of single elements, shared by the arrangements: the bar (and the bar as the pane's
//! bottom edge), the choice buttons, a list row.

use alloc::vec::Vec;

use super::byline::glyph_colors;
use super::text::{Run, Str};
use super::{key, Ctx, Draw, Hit, Keyed, Part};
use crate::tokens::{metrics, type_scale, Color, ColorRole, GlyphId};
use crate::widget::{ChoiceOption, ListRow, RowState};

fn rect(k: super::Key, x: f32, y: f32, w: f32, h: f32, r: f32, fill: Color) -> Keyed {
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

/// A list row (`index` in its List) at `size`: the dot (filled dim when done, a ring otherwise,
/// the accent on the current row) and the text, cut to `w` (the lab's `listRowDraw`).
#[allow(clippy::too_many_arguments)]
pub fn list_row(
    ctx: &Ctx,
    el: u8,
    row: &ListRow,
    index: usize,
    x: f32,
    y: f32,
    w: f32,
    size: f32,
) -> Vec<Keyed> {
    let m = metrics::LIST;
    let lh = type_scale::LIST_ROW.line_box(size);
    let dy = y + (lh - m.dot) / 2.0;
    let done = row.state == RowState::Done;
    let i = index.min(u8::MAX as usize) as u8;
    let dot = list_dot(ctx, row, x, dy);
    let tx = x + m.dot + m.dot_gap;
    let color = ctx.color(if done {
        ColorRole::Dim
    } else {
        ColorRole::Text
    });
    let r = ctx.fit(
        &Run::new(type_scale::LIST_ROW, size, color, Str::plain(&row.text)),
        w - (tx - x),
    );
    alloc::vec![
        Keyed {
            key: key(el, Part::RowDot(i)),
            draw: dot,
        },
        Keyed {
            key: key(el, Part::RowText(i)),
            draw: ctx.line(&r, tx, y, w - (tx - x), lh, 0.0),
        },
    ]
}

pub(super) fn list_dot(ctx: &Ctx, row: &ListRow, x: f32, y: f32) -> Draw {
    let m = metrics::LIST;
    let done = row.state == RowState::Done;
    Draw::Rect {
        x,
        y,
        w: m.dot,
        h: m.dot,
        r: m.dot / 2.0,
        fill: done.then(|| ctx.color(ColorRole::Dim)),
        stroke: (!done).then(|| {
            let role = if row.state == RowState::Current {
                ColorRole::Accent
            } else {
                ColorRole::Muted
            };
            (ctx.color(role), m.ring)
        }),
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

/// The two buttons. Labels take the step's first button size (17; 15 in a third); when the
/// longer one does not fit its button with `labelPad` each side, both step down. Answered
/// (`chosen`, an option index), the chosen one is filled and wears a check before its label (the
/// check alone when both do not fit), the other one is drawn in the surface's opaque `off`
/// colour, and neither takes touches any more (the lab's `choiceDraw`).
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
    let gap = m.gap.get(ctx.step);
    let bw = (w - gap) / 2.0;
    let inner = bw - 2.0 * m.border - 2.0 * m.label_pad;
    let text = ctx.color(ColorRole::Text);
    let sizes = type_scale::BUTTON.sizes(ctx.step);
    let size = sizes
        .iter()
        .copied()
        .find(|&s| {
            options.iter().all(|o| {
                ctx.width(&Run::new(type_scale::BUTTON, s, text, Str::plain(&o.label))) <= inner
            })
        })
        .or(sizes.last().copied())
        .unwrap_or(15.0);
    let lh = type_scale::BUTTON.line_box(size);
    let icon = m.icon.min(crate::num::round(size * 1.05));
    let ig = m.icon_gap;
    let chosen = chosen.filter(|&i| i < options.len());
    let primary = chosen.unwrap_or(primary);
    let accent = ctx.color(ColorRole::Accent);
    let off = ctx.color(ColorRole::Off);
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
        out.push(Keyed {
            key: key(el, Part::Button(i as u8)),
            draw: Draw::Rect {
                x: bx,
                y,
                w: bw,
                h,
                r: h / 2.0,
                fill: is_primary.then_some(accent),
                stroke: Some((
                    if is_primary {
                        accent
                    } else if dimmed {
                        off
                    } else {
                        text
                    },
                    m.border,
                )),
            },
        });
        let color = if is_primary {
            ctx.color(ColorRole::Background)
        } else if dimmed {
            off
        } else {
            text
        };
        let r = Run::new(type_scale::BUTTON, size, color, Str::plain(&o.label));
        let ty = y + (h - lh) / 2.0;
        if chosen == Some(i) {
            let tw = ctx.width(&r);
            let alone = icon + ig + tw > inner;
            let gx = bx + (bw - if alone { icon } else { icon + ig + tw }) / 2.0;
            out.push(Keyed {
                key: key(el, Part::ButtonCheck(i as u8)),
                draw: Draw::Glyph {
                    glyph: GlyphId::MarkCheck,
                    x: gx,
                    y: y + (h - icon) / 2.0,
                    w: icon,
                    h: icon,
                    colors: glyph_colors(GlyphId::MarkCheck, &[("mark", color)]),
                },
            });
            if !alone {
                out.push(Keyed {
                    key: key(el, Part::ButtonText(i as u8)),
                    draw: ctx.line(&r, gx + icon + ig, ty, tw + 1.0, lh, 0.0),
                });
            }
        } else {
            out.push(Keyed {
                key: key(el, Part::ButtonText(i as u8)),
                draw: ctx.line(&r, bx, ty, bw, lh, 0.5),
            });
        }
    }
    out
}
