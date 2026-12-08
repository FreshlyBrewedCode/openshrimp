//! Column: full and half. Elements stack top to bottom in an order set by their type; the value
//! takes the largest size that fits with everything that keeps a place (`layoutColumn` and
//! `columnBlocks` in the lab).

use alloc::vec::Vec;

use super::parts;
use super::text::{Run, Str};
use super::{Arranged, Arrangement, Ctx, El, Hit, Key, Keyed, Part, Shown};
use crate::tokens::{metrics, profile, type_scale, ColorRole, Form, Step};
use crate::widget::{Kind, Mark};

/// Where an element goes in the column (`columnOrder`): keep-order decides who stays, this
/// decides where.
fn order(e: &El) -> usize {
    let order = profile::COLUMN_ORDER;
    order
        .iter()
        .position(|t| *t == e.kind.type_name())
        .unwrap_or(order.len())
}

/// A block of the column: its height, the gaps it wants, its draws at y = 0.
struct Block {
    h: f32,
    above: f32,
    below: f32,
    draws: Vec<Keyed>,
    hits: Vec<Hit>,
}

impl Block {
    fn new(h: f32, above: f32, below: f32, draws: Vec<Keyed>) -> Block {
        Block {
            h,
            above,
            below,
            draws,
            hits: Vec::new(),
        }
    }
}

fn is_value(e: &El) -> bool {
    matches!(e.kind, Kind::Value { .. })
}

fn total(blocks: &[Block]) -> f32 {
    let mut t = 0.0;
    for (i, b) in blocks.iter().enumerate() {
        t += b.h;
        if i > 0 {
            t += blocks[i - 1].below.max(b.above);
        }
    }
    t
}

fn drop_last_non_value(set: &mut Vec<El>) -> bool {
    match set.iter().rposition(|e| !is_value(e)) {
        Some(i) => {
            set.remove(i);
            true
        }
        None => false,
    }
}

pub(crate) fn column(ctx: &Ctx, all: &[El]) -> Arranged {
    let cap = metrics::PANE
        .max_elements
        .at(ctx.step)
        .map_or(all.len(), |n| n as usize);
    let mut set: Vec<El> = all.to_vec();
    // Keep-order: past the cap, drop from the back (the value never drops).
    while set.len() > cap && drop_last_non_value(&mut set) {}
    let budget = ctx.size.h - 2.0 * ctx.pad_y;
    let value_sizes = type_scale::VALUE.sizes(ctx.step);
    // A value of a word or two ("Needs you") takes a smaller size on one line before it wraps;
    // wrapping is for questions and sentences.
    let words = set
        .iter()
        .find_map(|e| match e.kind {
            Kind::Value { text, .. } => Some(Str::of(text, ctx.now).shown()),
            _ => None,
        })
        .map_or(0, |t| t.split_whitespace().count());
    let passes: &[usize] = if words > 1 && words as f32 <= metrics::VALUE.one_line_words {
        &[1, 0]
    } else {
        &[0]
    };
    loop {
        let discs = disc_candidates(ctx, &set);
        let sizes: &[f32] = if set.iter().any(is_value) {
            value_sizes
        } else {
            &[0.0]
        };
        for &lines in passes {
            for &vs in sizes {
                for &ds in &discs {
                    if let Some(blocks) = blocks(ctx, &set, vs, ds, false, lines) {
                        if total(&blocks) <= budget {
                            return place(ctx, &set, blocks);
                        }
                    }
                }
            }
        }
        if !drop_last_non_value(&mut set) {
            break;
        }
    }
    // Nothing fits (a tiny in-between pane): the value alone at the smallest size, clipped.
    let last: Vec<El> = set.into_iter().filter(is_value).collect();
    let smallest = value_sizes.last().copied().unwrap_or(14.0);
    let blocks = blocks(ctx, &last, smallest, 0.0, true, 0).unwrap_or_default();
    place(ctx, &last, blocks)
}

fn disc_candidates(ctx: &Ctx, set: &[El]) -> Vec<f32> {
    let has_disc = set
        .iter()
        .any(|e| matches!(e.kind, Kind::Result { .. }) && e.form == Form::Disc);
    if !has_disc {
        return alloc::vec![0.0];
    }
    let main = metrics::RESULT.disc.get(ctx.step);
    if ctx.step == Step::Full {
        alloc::vec![main, metrics::RESULT.disc_small]
    } else {
        alloc::vec![main]
    }
}

fn place(ctx: &Ctx, set: &[El], blocks: Vec<Block>) -> Arranged {
    let h = total(&blocks);
    let mut y = (ctx.size.h - h) / 2.0 + ctx.shift;
    let mut draws = Vec::new();
    let mut hits = Vec::new();
    for (i, b) in blocks.iter().enumerate() {
        if i > 0 {
            y += blocks[i - 1].below.max(b.above);
        }
        for d in &b.draws {
            let mut d = d.clone();
            d.draw.shift(0.0, y);
            draws.push(d);
        }
        for hit in &b.hits {
            let mut hit = hit.clone();
            hit.y += y;
            hits.push(hit);
        }
        y += b.h;
    }
    let mut shown: Vec<&El> = set.iter().collect();
    shown.sort_by_key(|e| order(e));
    Arranged {
        arrangement: Arrangement::Column,
        shown: shown
            .into_iter()
            .map(|e| Shown {
                element: e.index,
                form: e.form,
            })
            .collect(),
        draws,
        hits,
    }
}

fn key(element: u8, part: Part) -> Key {
    Key { element, part }
}

/// The value's lines at one size.
struct ValueLines {
    lines: Vec<Run>,
    lh: f32,
}

#[derive(Clone, Copy, PartialEq)]
enum ShrimpBy {
    /// At full: on its own above the text.
    None,
    /// Beside label and value (half).
    Text,
    /// Beside the value alone (half, when the label needs the width).
    Value,
}

/// The column's blocks with the value at size `vs` (and a result disc at `ds`); None when it
/// doesn't fit that way. `lines` caps the value's lines (0: as many as the step allows).
fn blocks(
    ctx: &Ctx,
    set: &[El],
    vs: f32,
    ds: f32,
    force: bool,
    lines: usize,
) -> Option<Vec<Block>> {
    let step = ctx.step;
    let full = step == Step::Full;
    let content_w = ctx.size.w - 2.0 * ctx.pad_x;
    let x = ctx.pad_x;
    let find = |t: &str| set.iter().find(|e| e.kind.type_name() == t);
    let value = find("Value");
    let label = find("Label");
    let result = find("Result");
    let shrimp = find("Shrimp");
    let bar = find("Bar");
    let choice = find("Choice");
    let details: Vec<&El> = set
        .iter()
        .filter(|e| matches!(e.kind, Kind::Detail { .. }))
        .collect();

    let has_disc = result.is_some_and(|r| r.form == Form::Disc);
    let disc_inline = has_disc && !full;
    let result_row = has_disc && full;
    let gap_side = metrics::SHRIMP.gap_side;
    let text = ctx.color(ColorRole::Text);
    let dim = ctx.color(ColorRole::Dim);
    let mark = result.map(|r| match r.kind {
        Kind::Result { mark } => *mark,
        _ => Mark::Check,
    });

    // The value: largest size whose words fit in the lines this step allows.
    let value_of = |text_w: f32| -> Option<ValueLines> {
        let Some(v) = value else {
            return Some(ValueLines {
                lines: Vec::new(),
                lh: 0.0,
            });
        };
        let Kind::Value { text: t, .. } = v.kind else {
            return None;
        };
        let value_w = text_w
            - if disc_inline {
                ds + metrics::RESULT.inline_gap
            } else {
                0.0
            };
        let proto = Run::new(type_scale::VALUE, vs, text, Str::of(t, ctx.now));
        let max_lines = if force {
            1
        } else if lines > 0 {
            lines
        } else {
            metrics::VALUE.max_lines.get(step) as usize
        };
        let wrapped = match ctx.wrap(&proto, value_w, max_lines) {
            Some(w) => w,
            None if force => alloc::vec![proto.text.clone()],
            None => return None,
        };
        Some(ValueLines {
            lines: wrapped.into_iter().map(|l| proto.with(l)).collect(),
            lh: proto.line_box(),
        })
    };

    // The shrimp at half sits beside the text, never taking width the label (earlier in
    // keep-order) needs: beside label and value when the label fits next to it (R3Ladder's
    // half), else beside the value alone, as large as the value's lines allow (its size at this
    // step or a smaller one's), else it doesn't fit this way.
    let label_size = type_scale::LABEL.first(step, 15.0);
    let label_text = |short: bool| -> Str {
        match label.map(|l| l.kind) {
            Some(Kind::Label { text, short: s }) => Str::plain(if short {
                s.as_deref().unwrap_or("")
            } else {
                text
            }),
            _ => Str::default(),
        }
    };
    let label_w = if label.is_some() {
        ctx.width(&Run::new(
            type_scale::LABEL,
            label_size,
            dim,
            label_text(false),
        ))
    } else {
        0.0
    };
    let mut shrimp_size = shrimp.map_or(0.0, |_| metrics::SHRIMP.size.get(step));
    let mut shrimp_by = if shrimp.is_some() && !full {
        ShrimpBy::Text
    } else {
        ShrimpBy::None
    };
    let mut text_w = content_w
        - if shrimp_by == ShrimpBy::Text {
            shrimp_size + gap_side
        } else {
            0.0
        };
    let mut value_w = text_w;
    let v = if shrimp_by == ShrimpBy::Text && label_w > text_w {
        shrimp_by = ShrimpBy::Value;
        text_w = content_w;
        let mut found = None;
        let from = Step::ALL.iter().position(|s| *s == step).unwrap_or(0);
        for s in &Step::ALL[from..] {
            let Some(size) = metrics::SHRIMP.size.at(*s) else {
                continue;
            };
            if let Some(got) = value_of(content_w - size - gap_side) {
                if !got.lines.is_empty() && got.lines.len() as f32 * got.lh >= size {
                    shrimp_size = size;
                    value_w = content_w - size - gap_side;
                    found = Some(got);
                    break;
                }
            }
        }
        found?
    } else {
        value_of(value_w)?
    };
    let value_lines = v.lines;
    let value_lh = v.lh;

    let overline = label.is_some() && (value_lines.len() > 1 || result_row);
    let mut blocks: Vec<Block> = Vec::new();
    let overline_size = type_scale::OVERLINE.first(step, 12.0);
    let overline_run = |t: Str| Run::new(type_scale::OVERLINE, overline_size, dim, t);

    if let (true, Some(r)) = (result_row, result) {
        let mut draws = parts::disc(ctx, r.index, mark.unwrap(), x, 0.0, ds);
        if let (Some(l), true) = (label, overline) {
            let lh = type_scale::OVERLINE.line_box(overline_size);
            let lx = x + ds + metrics::RESULT.inline_gap;
            let w = content_w - (lx - x);
            let run = ctx.fit(&overline_run(label_text(false)), w);
            draws.push(Keyed {
                key: key(l.index, Part::Line(0)),
                draw: ctx.line(&run, lx, (ds - lh) / 2.0, w, lh, 0.0),
            });
        }
        blocks.push(Block::new(ds, 0.0, metrics::RESULT.gap_below, draws));
    }

    // A disc without a value to sit before: it stands on its own.
    if let (true, Some(r), true) = (disc_inline, result, value_lines.is_empty()) {
        let draws = parts::disc(ctx, r.index, mark.unwrap(), x, 0.0, ds);
        blocks.push(Block::new(ds, 0.0, metrics::RESULT.gap_below, draws));
    }

    fn shrimp_state<'a>(s: &El<'a>) -> &'a str {
        match s.kind {
            Kind::Shrimp { state } => state.as_str(),
            _ => "idle",
        }
    }
    if let (Some(s), ShrimpBy::None) = (shrimp, shrimp_by) {
        let draws = parts::shrimp(ctx, s.index, shrimp_state(s), x, 0.0, shrimp_size);
        blocks.push(Block::new(
            shrimp_size,
            0.0,
            metrics::SHRIMP.gap_below,
            draws,
        ));
    }

    // Label (or overline) and value; with the shrimp beside them at half.
    let mut label_block: Option<(f32, Run)> = None;
    if label.is_some() && !(result_row && overline) {
        if overline {
            let lh = type_scale::OVERLINE.line_box(overline_size);
            label_block = Some((lh, ctx.fit(&overline_run(label_text(false)), text_w)));
        } else {
            let mut r = Run::new(type_scale::LABEL, label_size, dim, label_text(false));
            let short = label_text(true);
            if !short.is_empty() && ctx.width(&r) > text_w {
                r = r.with(short);
            }
            label_block = Some((r.line_box(), ctx.fit(&r, text_w)));
        }
    }

    let value_block_h = if value_lines.is_empty() {
        0.0
    } else {
        (value_lines.len() as f32 * value_lh).max(if disc_inline { ds } else { 0.0 })
    };
    let render_value = |y: f32| -> Vec<Keyed> {
        let mut out = Vec::new();
        if value_lines.is_empty() {
            return out;
        }
        let mut vx = x;
        if let (true, Some(r)) = (disc_inline, result) {
            out.extend(parts::disc(
                ctx,
                r.index,
                mark.unwrap(),
                x,
                y + (value_block_h - ds) / 2.0,
                ds,
            ));
            vx += ds + metrics::RESULT.inline_gap;
        }
        let vy = y + (value_block_h - value_lines.len() as f32 * value_lh) / 2.0;
        let el = value.unwrap().index;
        for (i, line) in value_lines.iter().enumerate() {
            out.push(Keyed {
                key: key(el, Part::Line(i as u8)),
                draw: ctx.line(
                    line,
                    vx,
                    vy + i as f32 * value_lh,
                    value_w - (vx - x),
                    value_lh,
                    0.0,
                ),
            });
        }
        out
    };

    if let (Some(s), true) = (shrimp, shrimp_by != ShrimpBy::None) {
        let lb_h = label_block.as_ref().map_or(0.0, |b| b.0);
        let text_h = lb_h + value_block_h;
        let h = text_h.max(shrimp_size);
        let ty = (h - text_h) / 2.0;
        let sy = if shrimp_by == ShrimpBy::Text {
            (h - shrimp_size) / 2.0
        } else {
            ty + lb_h + (value_block_h - shrimp_size) / 2.0
        };
        let mut draws = Vec::new();
        if let (Some((lh, run)), Some(l)) = (&label_block, label) {
            draws.push(Keyed {
                key: key(l.index, Part::Line(0)),
                draw: ctx.line(run, x, ty, text_w, *lh, 0.0),
            });
        }
        draws.extend(render_value(ty + lb_h));
        draws.extend(parts::shrimp(
            ctx,
            s.index,
            shrimp_state(s),
            x + content_w - shrimp_size,
            sy,
            shrimp_size,
        ));
        blocks.push(Block::new(h, 0.0, 0.0, draws));
    } else {
        if let (Some((lh, run)), Some(l)) = (&label_block, label) {
            let draws = alloc::vec![Keyed {
                key: key(l.index, Part::Line(0)),
                draw: ctx.line(run, x, 0.0, text_w, *lh, 0.0),
            }];
            let below = if overline {
                metrics::OVERLINE.gap_below
            } else {
                0.0
            };
            blocks.push(Block::new(*lh, metrics::LABEL.gap_above, below, draws));
        }
        if !value_lines.is_empty() {
            blocks.push(Block::new(value_block_h, 0.0, 0.0, render_value(0.0)));
        }
    }

    if let Some(b) = bar {
        let Kind::Bar { value: frac } = b.kind else {
            unreachable!()
        };
        let h = metrics::BAR.height.get(step);
        let w = if value.is_some() {
            content_w.min(metrics::BAR.full_width)
        } else {
            content_w
        };
        let draws = parts::bar(ctx, b.index, frac.at(ctx.now), x, 0.0, w, h);
        blocks.push(Block::new(
            h,
            metrics::BAR.gap_above.get(step),
            metrics::BAR.gap_below,
            draws,
        ));
    }

    for d in details {
        let Kind::Detail { parts: p } = d.kind else {
            unreachable!()
        };
        let size = type_scale::DETAIL.first(step, 15.0);
        let r = Run::new(type_scale::DETAIL, size, dim, Str::parts(p, ctx.now));
        let lh = r.line_box();
        let r = ctx.fit(&r, content_w);
        let draws = alloc::vec![Keyed {
            key: key(d.index, Part::Line(0)),
            draw: ctx.line(&r, x, 0.0, content_w, lh, 0.0),
        }];
        blocks.push(Block::new(lh, metrics::DETAIL.gap_above, 0.0, draws));
    }

    if let Some(c) = choice {
        let Kind::Choice { options, primary } = c.kind else {
            unreachable!()
        };
        // Catalog version 2 gives the buttons a height per pane; the core keeps the full
        // screen's until it follows the headline layout (#68).
        let h = metrics::CHOICE.height.get(Step::Full);
        let mut hits = Vec::new();
        let chosen = ctx
            .answer
            .filter(|a| a.element == c.index)
            .map(|a| a.option as usize);
        let draws = parts::choice(
            ctx, c.index, options, *primary, chosen, x, 0.0, content_w, h, &mut hits,
        );
        let mut b = Block::new(h, metrics::CHOICE.gap_above.get(step), 0.0, draws);
        b.hits = hits;
        blocks.push(b);
    }

    Some(blocks)
}
