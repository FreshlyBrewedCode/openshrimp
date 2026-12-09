//! Column: full and half. The byline, then the hero (the headline steps down its sizes, a value
//! with it), then the rest by type (`layoutColumn` and `columnBlocks` in the lab). Details give
//! way first and come back only where room is left. A List is the content (#95): it keeps its
//! place, its rows take the room there is, and a Headline or Value beside it is a one-line
//! caption in the small headline style.

use alloc::vec::Vec;

use super::text::{sized, Run, Str};
use super::{byline, parts, shown_in_order, Arranged, Arrangement, Ctx, El, Hit, Keyed};
use crate::tokens::{metrics, type_scale, ColorRole, Step};
use crate::widget::{Kind, ListRow, RowState};

/// A block of a column: its height, the gaps it wants, its draws at y = 0.
pub(crate) struct Block {
    pub h: f32,
    pub above: f32,
    pub below: f32,
    pub draws: Vec<Keyed>,
    pub hits: Vec<Hit>,
    /// The list's block: how many rows it shows.
    pub rows: Option<usize>,
}

impl Block {
    pub fn new(h: f32, above: f32, below: f32, draws: Vec<Keyed>) -> Block {
        Block {
            h,
            above,
            below,
            draws,
            hits: Vec::new(),
            rows: None,
        }
    }
}

fn rows_of(blocks: &[Block]) -> usize {
    blocks.iter().find_map(|b| b.rows).unwrap_or(0)
}

pub(crate) fn total(blocks: &[Block]) -> f32 {
    let mut t = 0.0;
    for (i, b) in blocks.iter().enumerate() {
        t += b.h;
        if i > 0 {
            t += blocks[i - 1].below.max(b.above);
        }
    }
    t
}

/// The blocks stacked, centred in the pane (moved away from a rounded edge).
pub(crate) fn place(ctx: &Ctx, blocks: Vec<Block>) -> (Vec<Keyed>, Vec<Hit>) {
    let mut y = (ctx.size.h - total(&blocks)) / 2.0 + ctx.shift;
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
    (draws, hits)
}

/// The hero, the name and a List keep their place; the rest gives way from the back.
fn is_hero(e: &El) -> bool {
    matches!(
        e.kind,
        Kind::Headline { .. } | Kind::Value { .. } | Kind::Label { .. } | Kind::List { .. }
    )
}

fn drop_last_non_hero(set: &mut Vec<El>) -> bool {
    match set.iter().rposition(|e| !is_hero(e)) {
        Some(i) => {
            set.remove(i);
            true
        }
        None => false,
    }
}

fn arranged(ctx: &Ctx, shown: Vec<El>, blocks: Vec<Block>) -> Arranged {
    let (draws, hits) = place(ctx, blocks);
    Arranged {
        arrangement: Arrangement::Column,
        shown: shown_in_order(shown),
        draws,
        hits,
    }
}

pub(crate) fn column(ctx: &Ctx, all: &[El]) -> Arranged {
    let cap = metrics::PANE
        .max_elements
        .at(ctx.step)
        .map_or(all.len(), |n| n as usize);
    let budget = ctx.size.h - 2.0 * ctx.pad_y;
    let details: Vec<El> = all
        .iter()
        .filter(|e| matches!(e.kind, Kind::Detail { .. }))
        .copied()
        .collect();
    let mut set: Vec<El> = all
        .iter()
        .filter(|e| !matches!(e.kind, Kind::Detail { .. }))
        .copied()
        .collect();
    while set.len() > cap && drop_last_non_hero(&mut set) {}
    let options = if set.iter().any(|e| matches!(e.kind, Kind::List { .. })) {
        sized(type_scale::HEADLINE_SMALL, ctx.step, &[1.0])
    } else {
        sized(
            type_scale::HEADLINE,
            ctx.step,
            metrics::HEADLINE.lines.get(ctx.step),
        )
    };
    let last = options.len().saturating_sub(1);
    loop {
        for h in 0..options.len() {
            let blocks = blocks(ctx, &set, &options, h);
            if total(&blocks) <= budget || (h == last && !set.iter().any(|e| !is_hero(e))) {
                // Details while the room lasts (and the cap allows), never at the cost of a
                // list row.
                let mut shown = set.clone();
                for d in &details {
                    if shown.len() >= cap {
                        break;
                    }
                    let mut next = shown.clone();
                    next.push(*d);
                    let nb = self::blocks(ctx, &next, &options, h);
                    if total(&nb) > budget || rows_of(&nb) < rows_of(&blocks) {
                        break;
                    }
                    shown = next;
                }
                let fin = self::blocks(ctx, &shown, &options, h);
                return arranged(ctx, shown, fin);
            }
        }
        if !drop_last_non_hero(&mut set) {
            break;
        }
    }
    let fin = blocks(ctx, &set, &options, last);
    arranged(ctx, set, fin)
}

/// The column's blocks with the headline at option `h` of `options` (cut at the last).
fn blocks(ctx: &Ctx, set: &[El], options: &[(f32, usize)], h: usize) -> Vec<Block> {
    let step = ctx.step;
    let content_w = ctx.size.w - 2.0 * ctx.pad_x;
    let x = ctx.pad_x;
    let find = |t: &str| set.iter().find(|e| e.kind.type_name() == t);
    let label = find("Label");
    let headline = find("Headline");
    let value = find("Value");
    let bar = find("Bar");
    let list = find("List");
    let choice = find("Choice");
    let dim = ctx.color(ColorRole::Dim);
    let mut blocks: Vec<Block> = Vec::new();

    blocks.push(Block::new(
        metrics::BYLINE.height,
        0.0,
        if value.is_some() && list.is_none() {
            metrics::VALUE.gap_above.get(step)
        } else {
            metrics::BYLINE.gap_below.get(step)
        },
        byline::draws(ctx, label, x, 0.0, content_w),
    ));

    if let Some(
        e @ El {
            kind: Kind::Headline { text },
            ..
        },
    ) = headline
    {
        let f = ctx.fit_text(
            type_scale::HEADLINE,
            &Str::of(text, ctx.now),
            &options[h.min(options.len())..],
            content_w,
        );
        blocks.push(Block::new(
            f.lines.len() as f32 * f.lh,
            0.0,
            0.0,
            ctx.lines(e.index, &f.lines, x, 0.0, content_w, f.lh, 0.0),
        ));
    } else if let (
        Some(
            e @ El {
                kind: Kind::Value { text },
                ..
            },
        ),
        Some(_),
    ) = (value, list)
    {
        // The value as the list's caption: one line in the small headline style.
        let t = Str::of(text, ctx.now);
        let color = ctx.color(ColorRole::Text);
        let sizes: Vec<f32> = options[h.min(options.len())..]
            .iter()
            .map(|o| o.0)
            .collect();
        let run_at = |s: f32| Run::new(type_scale::HEADLINE_SMALL, s, color, t.clone());
        let s = sizes
            .iter()
            .copied()
            .find(|&s| ctx.width(&run_at(s)) <= content_w)
            .or(sizes.last().copied())
            .unwrap_or(15.0);
        let lh = type_scale::HEADLINE_SMALL.line_box(s);
        blocks.push(Block::new(
            lh,
            0.0,
            0.0,
            ctx.lines(e.index, &[run_at(s)], x, 0.0, content_w, lh, 0.0),
        ));
    } else if let Some(
        e @ El {
            kind: Kind::Value { text },
            ..
        },
    ) = value
    {
        // The value steps down like the headline: option h picks how far.
        let sizes = type_scale::VALUE.sizes(step);
        let from = h.min(sizes.len().saturating_sub(1));
        let (r, lh) = fit_value(ctx, &Str::of(text, ctx.now), &sizes[from..], content_w);
        blocks.push(Block::new(
            lh,
            0.0,
            0.0,
            ctx.lines(e.index, &[r], x, 0.0, content_w, lh, 0.0),
        ));
    }

    if let Some(
        b @ El {
            kind: Kind::Bar { value: frac },
            ..
        },
    ) = bar
    {
        let bh = metrics::BAR.height.get(step);
        let w = if value.is_some() {
            content_w.min(metrics::BAR.full_width)
        } else {
            content_w
        };
        blocks.push(Block::new(
            bh,
            metrics::BAR.gap_above.get(step),
            metrics::BAR.gap_below,
            parts::bar(ctx, b.index, frac.at(ctx.now), x, 0.0, w, bh),
        ));
    }

    for d in set.iter().filter(|e| matches!(e.kind, Kind::Detail { .. })) {
        let Kind::Detail { parts: p } = d.kind else {
            unreachable!()
        };
        let size = type_scale::DETAIL.first(step, 16.0);
        let r = Run::new(type_scale::DETAIL, size, dim, Str::parts(p, ctx.now));
        let lh = r.line_box();
        let r = ctx.fit(&r, content_w);
        blocks.push(Block::new(
            lh,
            if headline.is_some() {
                metrics::HEADLINE.detail_gap
            } else {
                metrics::DETAIL.gap_above
            },
            0.0,
            ctx.lines(d.index, &[r], x, 0.0, content_w, lh, 0.0),
        ));
    }

    let list_at = list.map(|_| blocks.len());
    if let Some(
        l @ El {
            kind: Kind::List { rows },
            ..
        },
    ) = list
    {
        let max = (metrics::LIST.rows.get(step) as usize).clamp(1, rows.len().max(1));
        blocks.push(list_block(ctx, l.index, rows, max, x, content_w));
    }

    if let Some(c) = choice {
        let bh = metrics::CHOICE.height.get(step);
        blocks.push(choice_block(
            ctx,
            c,
            bh,
            metrics::CHOICE.gap_above.get(step),
            content_w,
        ));
    }

    // The list gives up rows until the column fits (one stays; the rest give way around it).
    if let (
        Some(i),
        Some(El {
            kind: Kind::List { rows },
            index,
            ..
        }),
    ) = (list_at, list)
    {
        let budget = ctx.size.h - 2.0 * ctx.pad_y;
        // Right under the byline (no caption), the list first gives up its own gap above: the
        // byline's gap stays (two rows fit at half so).
        if i == 1 && total(&blocks) > budget {
            blocks[i].above = 0.0;
        }
        let mut n = blocks[i].rows.unwrap_or(1);
        while n > 1 && total(&blocks) > budget {
            n -= 1;
            let above = blocks[i].above;
            blocks[i] = list_block(ctx, *index, rows, n, x, content_w);
            blocks[i].above = above.min(blocks[i].above);
        }
    }
    blocks
}

/// The list's `n` rows from the first one not done (fewer before it when they run out; all
/// done: the last ones, as a third and a quarter show the last row), as a block of a column.
fn list_block(ctx: &Ctx, el: u8, rows: &[ListRow], n: usize, x: f32, w: f32) -> Block {
    let step = ctx.step;
    let cur = rows
        .iter()
        .position(|r| r.state != RowState::Done)
        .unwrap_or(rows.len());
    let start = cur.min(rows.len().saturating_sub(n));
    let size = type_scale::LIST_ROW.first(step, 20.0);
    let lh = type_scale::LIST_ROW.line_box(size);
    let gap = metrics::LIST.row_gap.get(step);
    let mut draws = Vec::new();
    for (i, row) in rows.iter().enumerate().skip(start).take(n) {
        let y = (i - start) as f32 * (lh + gap);
        draws.extend(parts::list_row(ctx, el, row, i, x, y, w, size));
    }
    let shown = n.min(rows.len() - start);
    let mut b = Block::new(
        shown as f32 * lh + (shown as f32 - 1.0) * gap,
        metrics::LIST.gap_above.get(step),
        0.0,
        draws,
    );
    b.rows = Some(n);
    b
}

/// The two buttons as a block of a column (`h` high, `above` the gap before them).
pub(crate) fn choice_block(ctx: &Ctx, c: &El, h: f32, above: f32, w: f32) -> Block {
    let Kind::Choice { options, primary } = c.kind else {
        unreachable!()
    };
    let chosen = ctx
        .answer
        .filter(|a| a.element == c.index)
        .map(|a| a.option as usize);
    let mut hits = Vec::new();
    let draws = parts::choice(
        ctx, c.index, options, *primary, chosen, ctx.pad_x, 0.0, w, h, &mut hits,
    );
    let mut b = Block::new(h, above, 0.0, draws);
    b.hits = hits;
    b
}

/// A one-line value at the largest of `sizes` that fits `max_w`; else the smallest, cut (the
/// lab's `fitValue`, without a unit: the core does not draw Units). The run and its line box.
pub(crate) fn fit_value(ctx: &Ctx, text: &Str, sizes: &[f32], max_w: f32) -> (Run, f32) {
    let color = ctx.color(ColorRole::Text);
    for &vs in sizes {
        let r = Run::new(type_scale::VALUE, vs, color, text.clone());
        if ctx.width(&r) <= max_w {
            return (r, type_scale::VALUE.line_box(vs));
        }
    }
    let vs = sizes.last().copied().unwrap_or(14.0);
    let r = Run::new(type_scale::VALUE, vs, color, text.clone());
    (ctx.fit(&r, max_w), type_scale::VALUE.line_box(vs))
}

/// The step's sizes of the value style followed by the strip's smaller ones (a row's value
/// shrinks to the strip's sizes before the name is cut).
pub(crate) fn row_value_sizes(step: Step) -> Vec<f32> {
    let own = type_scale::VALUE.sizes(step);
    let smallest = own.iter().copied().fold(f32::INFINITY, f32::min);
    let mut sizes = own.to_vec();
    sizes.extend(
        type_scale::VALUE
            .sizes(Step::Strip)
            .iter()
            .filter(|s| **s < smallest),
    );
    sizes
}
