//! The ask and the outcome (round 5): `layoutAsk` and `layoutOutcome` in the lab.
//!
//! - **The ask**: a Choice with its question keeps its two buttons down to a third. At full
//!   screen and in an opened pane the byline, the question (a headline that steps down, then
//!   takes more lines and shorter buttons) and the buttons; in a half and a third the icon with
//!   the question beside it (no name, no time) over the buttons.
//! - **The outcome**: a check, cross, warning or info at full screen takes the big icon with its
//!   big badge, the name and the time under it, the hero below, the detail if room is left.

use alloc::vec::Vec;

use super::column::{choice_block, fit_value, place, Block};
use super::text::{sized, Run, Str};
use super::{byline, shown_in_order, Arranged, Arrangement, Ctx, El};
use crate::tokens::{metrics, type_scale, ColorRole, Step};
use crate::widget::{Badge, Kind};

fn text_of(e: &El, now: crate::time::Ms) -> Str {
    match e.kind {
        Kind::Headline { text } | Kind::Value { text } => Str::of(text, now),
        Kind::Label { text } => Str::plain(text),
        _ => Str::default(),
    }
}

/// The question an ask asks: its Headline, else its Value, else its Label.
fn question_of<'a>(all: &[El<'a>]) -> Option<El<'a>> {
    let find = |t: &str| all.iter().find(|e| e.kind.type_name() == t).copied();
    find("Headline").or(find("Value")).or(find("Label"))
}

pub(crate) fn ask(ctx: &Ctx, all: &[El], choice: &El) -> Arranged {
    let step = ctx.step;
    let x = ctx.pad_x;
    let w = ctx.size.w - 2.0 * ctx.pad_x;
    let usable = ctx.size.h - 2.0 * ctx.pad_y;
    let a = metrics::ASK;
    let label = all
        .iter()
        .find(|e| matches!(e.kind, Kind::Label { .. }))
        .copied();
    let question = question_of(all);
    let q_text = question.map_or(Str::default(), |q| text_of(&q, ctx.now));
    let mut blocks: Vec<Block> = Vec::new();
    let mut shown: Vec<El> = alloc::vec![*choice];
    if step == Step::Full || usable >= a.opened_min {
        let full = step == Step::Full;
        blocks.push(Block::new(
            metrics::BYLINE.height,
            0.0,
            if full { a.gap_full } else { a.gap_opened },
            byline::draws(ctx, label.as_ref(), x, 0.0, w),
        ));
        if let Some(l) = label {
            shown.push(l);
        }
        let mut bh = metrics::CHOICE
            .height
            .get(if full { Step::Full } else { Step::Half });
        let mut gap = if full {
            a.buttons_gap_full
        } else {
            a.buttons_gap_opened
        };
        if let Some(q) = question.filter(|q| Some(q.index) != label.map(|l| l.index)) {
            let sizes: Vec<(f32, usize)> = if full {
                a.full_sizes
                    .iter()
                    .enumerate()
                    .map(|(i, s)| (*s, a.full_lines.get(i).copied().unwrap_or(1.0) as usize))
                    .collect()
            } else {
                a.opened_sizes
                    .iter()
                    .map(|s| (*s, a.opened_lines as usize))
                    .collect()
            };
            let mut f = ctx.fit_text(type_scale::HEADLINE, &q_text, &sizes, w);
            if f.cut && full {
                // A question still cut takes the smallest size on more lines and the shorter
                // buttons.
                f = ctx.fit_text(
                    type_scale::HEADLINE,
                    &q_text,
                    &[(f.size, a.cut_lines as usize)],
                    w,
                );
                bh = metrics::CHOICE.height_cut;
                gap = a.buttons_gap_cut;
            }
            blocks.push(Block::new(
                f.lines.len() as f32 * f.lh,
                0.0,
                0.0,
                ctx.lines(q.index, &f.lines, x, 0.0, w, f.lh, 0.0),
            ));
            shown.push(q);
        }
        blocks.push(choice_block(ctx, choice, bh, gap, w));
    } else {
        // Compact: no name, no time; the icon and beside it the question.
        let half = step != Step::Third;
        let icon = metrics::ICON.size;
        let qx = x + icon + a.compact_gap;
        let qw = w - (qx - x);
        let lines = if half { a.compact_lines } else { 1.0 };
        let f = ctx.fit_text(
            type_scale::HEADLINE_SMALL,
            &q_text,
            &sized(type_scale::HEADLINE_SMALL, step, &[lines]),
            qw,
        );
        let row_h = if half { a.compact_height } else { icon };
        let mut draws = byline::icon(ctx, x, (row_h - icon) / 2.0, false);
        if let Some(q) = question {
            let qy = (row_h - f.lines.len() as f32 * f.lh) / 2.0;
            draws.extend(ctx.lines(q.index, &f.lines, qx, qy, qw, f.lh, 0.0));
            shown.push(q);
        }
        blocks.push(Block::new(
            row_h,
            0.0,
            if half {
                a.buttons_gap_half
            } else {
                a.buttons_gap_third
            },
            draws,
        ));
        blocks.push(choice_block(
            ctx,
            choice,
            metrics::CHOICE.height.get(step),
            0.0,
            w,
        ));
    }
    let (draws, hits) = place(ctx, blocks);
    Arranged {
        arrangement: Arrangement::Ask,
        shown: shown_in_order(shown),
        draws,
        hits,
    }
}

/// Elements the outcome form draws; a widget with anything else keeps the ordinary column.
const OUTCOME_ELEMENTS: [&str; 6] = ["Label", "Headline", "Value", "Unit", "Detail", "EdgeGauge"];

pub(crate) fn is_outcome(ctx: &Ctx, els: &[El]) -> bool {
    ctx.step == Step::Full
        && ctx.badge.is_some_and(|b| b != Badge::Question)
        && els
            .iter()
            .all(|e| OUTCOME_ELEMENTS.contains(&e.kind.type_name()))
        && els
            .iter()
            .any(|e| matches!(e.kind, Kind::Headline { .. } | Kind::Value { .. }))
}

pub(crate) fn outcome(ctx: &Ctx, all: &[El]) -> Arranged {
    let x = ctx.pad_x;
    let w = ctx.size.w - 2.0 * ctx.pad_x;
    let budget = ctx.size.h - 2.0 * ctx.pad_y;
    let o = metrics::OUTCOME;
    let find = |t: &str| all.iter().find(|e| e.kind.type_name() == t).copied();
    let label = find("Label");
    let hero = all
        .iter()
        .find(|e| matches!(e.kind, Kind::Headline { .. } | Kind::Value { .. }))
        .copied()
        .expect("an outcome has a hero");
    let detail = find("Detail");
    let big = metrics::ICON.large;
    let gap = metrics::ICON.large_gap;
    let name_lh = type_scale::LABEL.line_box(type_scale::LABEL.first(Step::Full, 15.0));
    let text = text_of(&hero, ctx.now);
    let (lines, lh): (Vec<Run>, f32) = match hero.kind {
        Kind::Headline { .. } => {
            let sizes: Vec<(f32, usize)> = o
                .sizes
                .iter()
                .enumerate()
                .map(|(i, s)| (*s, o.lines.get(i).copied().unwrap_or(1.0) as usize))
                .collect();
            let f = ctx.fit_text(type_scale::HEADLINE, &text, &sizes, w);
            (f.lines, f.lh)
        }
        _ => {
            let (r, lh) = fit_value(ctx, &text, o.sizes, w);
            (alloc::vec![r], lh)
        }
    };
    let hero_h = lines.len() as f32 * lh;
    let head = big + gap + name_lh + o.name_gap + hero_h;
    let detail_lh = type_scale::DETAIL.line_box(type_scale::DETAIL.first(Step::Full, 16.0));
    let with_detail = detail.is_some() && budget - head >= o.detail_room;
    let total = head
        + if with_detail {
            o.detail_gap + detail_lh
        } else {
            0.0
        };
    let mut y = (ctx.size.h - total) / 2.0 + ctx.shift;
    let mut draws = byline::icon(ctx, x, y, true);
    y += big + gap;
    // The name with the time at the right: the time gives way first, then the name is cut.
    let f = byline::fit(ctx, label.as_ref(), w);
    if let (Some(n), Some(l)) = (&f.name, label) {
        draws.push(byline::name_draw(ctx, l.index, n, x, y, name_lh));
    }
    if let Some(t) = &f.time {
        draws.push(byline::time_draw(ctx, t, x + w, y, name_lh));
    }
    y += name_lh + o.name_gap;
    draws.extend(ctx.lines(hero.index, &lines, x, y, w, lh, 0.0));
    y += hero_h;
    let mut shown: Vec<El> = label.into_iter().chain([hero]).collect();
    if let (true, Some(d)) = (with_detail, detail) {
        y += o.detail_gap;
        let Kind::Detail { parts } = d.kind else {
            unreachable!()
        };
        let r = Run::new(
            type_scale::DETAIL,
            detail_lh / type_scale::DETAIL.line_height,
            ctx.color(ColorRole::Dim),
            Str::parts(parts, ctx.now),
        );
        let r = ctx.fit(&r, w);
        draws.extend(ctx.lines(d.index, &[r], x, y, w, detail_lh, 0.0));
        shown.push(d);
    }
    Arranged {
        arrangement: Arrangement::Outcome,
        shown: shown_in_order(shown),
        draws,
        hits: Vec::new(),
    }
}
