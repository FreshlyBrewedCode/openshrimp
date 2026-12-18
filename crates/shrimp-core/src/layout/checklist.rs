//! Resting, full-screen shared checklist. A page keeps its slots even when
//! the current ring advances. Only the receiver can select this layout.

use alloc::format;
use alloc::vec::Vec;

use super::text::Run;
use super::{byline, context, key, parts, El, Keyed, Pane, Part, Str, BYLINE};
use crate::font::Measure;
use crate::tokens::{metrics, type_scale, ColorRole, Form, Step};
use crate::touch::TARGET;
use crate::widget::{Kind, RowState, Widget};

pub(crate) const PAGE: usize = metrics::LIST.rows.at(Step::Full).unwrap() as usize;

pub(crate) fn rows_top(height: f32) -> f32 {
    height - metrics::PANE.padding_y.get(Step::Half) - PAGE as f32 * TARGET
}

pub(crate) fn draws(
    widget: &Widget,
    pane: &Pane,
    first: usize,
    feedback: Option<[&str; 2]>,
    measure: &dyn Measure,
) -> Option<Vec<Keyed>> {
    let mut ctx = context(widget, pane, 0, measure);
    let (el, rows) = widget
        .elements
        .iter()
        .enumerate()
        .find_map(|(i, e)| match &e.kind {
            Kind::List { rows } => Some((i as u8, rows)),
            _ => None,
        })?;
    let label = widget.elements.iter().enumerate().find_map(|(i, e)| {
        matches!(e.kind, Kind::Label { .. }).then_some(El {
            index: i as u8,
            kind: &e.kind,
            form: Form::Show,
        })
    });
    let end = (first + PAGE).min(rows.len());
    let x = ctx.pad_x;
    let w = ctx.size.w - 2.0 * x;
    let top = rows_top(ctx.size.h);
    let mut draws = if let Some(lines) = feedback {
        // Borrow only the byline. No row moves or becomes covered.
        let style = type_scale::TIME;
        let size = style.first(Step::Full, 14.0);
        let lh = style.line_box(size);
        let runs = lines.map(|s| Run::new(style, size, ctx.color(ColorRole::Text), Str::plain(s)));
        ctx.lines(BYLINE, &runs, x, (top - 2.0 * lh) / 2.0, w, lh, 0.5)
    } else {
        let start = first + 1;
        let range = if start == end {
            format!("{start}/{}", rows.len())
        } else {
            format!("{start}–{end}/{}", rows.len())
        };
        // A range is essential even when a long name would drop the time.
        ctx.times.clear();
        let range = byline::time_run(&ctx, Step::Full, &Str::plain(&range));
        let room = w - ctx.width(&range) - metrics::BYLINE.time_gap;
        let h = metrics::BYLINE.height;
        let y = top - h - metrics::BYLINE.gap_below.get(Step::Full);
        let mut header = byline::draws(&ctx, label.as_ref(), x, y, room);
        let lh = range.line_box();
        header.push(byline::time_draw(
            &ctx,
            &range,
            x + w,
            y + (h - lh) / 2.0,
            lh,
        ));
        header
    };

    let m = metrics::LIST;
    let tx = x + m.dot + m.dot_gap;
    let room = w - (tx - x);
    let style = type_scale::LIST_ROW;
    let sizes = [
        (style.first(Step::Full, 20.0), 1),
        (style.first(Step::Quarter, 17.0), 1),
        (type_scale::LABEL.first(Step::Full, 15.0), 2),
    ];
    for (i, row) in rows.iter().enumerate().take(end).skip(first) {
        let cy = top + (i - first) as f32 * TARGET + TARGET / 2.0;
        let index = i as u8;
        draws.push(Keyed {
            key: key(el, Part::RowDot(index)),
            draw: parts::list_dot(&ctx, row, x, cy - m.dot / 2.0),
        });
        let mut fit = ctx.fit_text(style, &Str::plain(&row.text), &sizes, room);
        // Keep even the end of a single wide word when the two halves fit.
        if fit.cut {
            let at = row.text.chars().count().div_ceil(2);
            if let Some((mid, _)) = row.text.char_indices().nth(at) {
                let (a, b) = row.text.split_at(mid);
                let lines = [a, b]
                    .map(|s| Run::new(style, fit.size, ctx.color(ColorRole::Text), Str::plain(s)));
                if lines.iter().all(|l| ctx.width(l) <= room) {
                    fit.lines = lines.into();
                }
            }
        }
        let y = cy - fit.lines.len() as f32 * fit.lh / 2.0;
        for (line, mut run) in fit.lines.into_iter().enumerate() {
            if row.state == RowState::Done {
                run.color = ctx.color(ColorRole::Dim);
            }
            // The List's Line(i) is the continuation of RowText(i).
            let part = if line == 0 {
                Part::RowText(index)
            } else {
                Part::Line(index)
            };
            draws.push(Keyed {
                key: key(el, part),
                draw: ctx.line(&run, tx, y + line as f32 * fit.lh, room, fit.lh, 0.0),
            });
        }
    }
    Some(draws)
}
