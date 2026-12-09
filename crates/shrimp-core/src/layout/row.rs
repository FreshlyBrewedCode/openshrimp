//! Row: third, quarter and strip (`layoutRow` in the lab). With a headline (not in a strip): the
//! byline over the headline. With a List (third, quarter): the byline over its next row, the
//! Headline or Value at the row's right end while the row's text shows whole beside it (#95).
//! Else one line: icon, name … and at the right a value, or in a strip the headline while
//! enough of it shows, else the time; the badge alone says the state when
//! nothing else fits. A thin bar below at a third, the bar as the bottom edge below that. And
//! the narrow column of a horizontal stack: value over label, centred (`layoutNarrow`).

use alloc::vec::Vec;

use super::column::row_value_sizes;
use super::text::{sized, Run, Str};
use super::{
    byline, key, parts, shown_in_order, Arranged, Arrangement, Ctx, El, Keyed, Part, BYLINE,
};
use crate::tokens::{metrics, profile, type_scale, ColorRole, Form, Step, TypeStyle};
use crate::widget::{Kind, RowState};

pub(crate) fn row(ctx: &Ctx, all: &[El]) -> Arranged {
    let step = ctx.step;
    let w = ctx.size.w - 2.0 * ctx.pad_x;
    let x = ctx.pad_x;
    let find = |t: &str| all.iter().find(|e| e.kind.type_name() == t).copied();
    let label = find("Label");
    let headline = find("Headline");
    let value = find("Value");
    let bar = find("Bar");
    let list = find("List");
    let icon = metrics::ICON.size;
    let icon_gap = metrics::ICON.gap;
    let text = ctx.color(ColorRole::Text);
    let mut shown: Vec<El> = Vec::new();
    let mut draws: Vec<Keyed> = Vec::new();

    let below = bar.filter(|b| b.form == Form::Thin);
    let below_h = if below.is_some() {
        metrics::BAR.height.get(step)
    } else {
        0.0
    };
    let below_gap = if below.is_some() {
        metrics::BAR.gap_above.get(step)
    } else {
        0.0
    };
    let frac = |b: &El| match b.kind {
        Kind::Bar { value } => value.at(ctx.now),
        _ => 0.0,
    };
    let str_of = |e: &El| match e.kind {
        Kind::Headline { text } | Kind::Value { text } => Str::of(text, ctx.now),
        _ => Str::default(),
    };

    // The next row of a list: the first not done, else the last.
    let next = list.and_then(|l| match l.kind {
        Kind::List { rows } => {
            let i = rows
                .iter()
                .position(|r| r.state != RowState::Done)
                .unwrap_or(rows.len().saturating_sub(1));
            rows.get(i).map(|r| (l, r, i))
        }
        _ => None,
    });

    // A value rides at the row's right end, beside icon and name.
    let two_lines = step != Step::Strip && value.is_none() && headline.is_some();

    if let (true, Some((l, row, i))) = (step != Step::Strip, next) {
        // The byline over the list's next row, its caption at the right while the row's text
        // shows whole beside it.
        let gap = metrics::BYLINE.gap_below.get(step);
        let size = type_scale::LIST_ROW.first(step, 17.0);
        let lh = type_scale::LIST_ROW.line_box(size);
        let hero = value.or(headline);
        let cs = type_scale::HEADLINE_SMALL.first(step, 15.0);
        let cap = hero.map(|h| Run::new(type_scale::HEADLINE_SMALL, cs, text, str_of(&h)));
        let row_w = metrics::LIST.dot
            + metrics::LIST.dot_gap
            + ctx.width(&Run::new(
                type_scale::LIST_ROW,
                size,
                text,
                Str::plain(&row.text),
            ));
        let cap = cap.filter(|c| row_w + metrics::PANE.row_gap + ctx.width(c) <= w);
        let bh = metrics::BYLINE.height;
        let group_h = bh
            + gap
            + lh
            + if below.is_some() {
                below_gap + below_h
            } else {
                0.0
            };
        let mut y = (ctx.size.h - group_h) / 2.0 + ctx.shift;
        draws.extend(byline::draws(ctx, label.as_ref(), x, y, w));
        if let Some(lb) = label {
            show(&mut shown, lb);
        }
        y += bh + gap;
        draws.extend(parts::list_row(ctx, l.index, row, i, x, y, w, size));
        show(&mut shown, l);
        if let (Some(c), Some(h)) = (&cap, hero) {
            let clh = c.line_box();
            draws.extend(ctx.lines(
                h.index,
                core::slice::from_ref(c),
                x,
                y + (lh - clh) / 2.0,
                w,
                clh,
                1.0,
            ));
            show(&mut shown, h);
        }
        y += lh;
        if let Some(b) = below {
            y += below_gap;
            draws.extend(parts::bar(ctx, b.index, frac(&b), x, y, w, below_h));
            show(&mut shown, b);
        }
    } else if let (true, Some(hl)) = (two_lines, headline) {
        // The byline over the headline.
        let gap = metrics::BYLINE.gap_below.get(step);
        let usable = ctx.size.h - 2.0 * ctx.pad_y;
        let style: TypeStyle = if step == Step::Third {
            type_scale::HEADLINE
        } else {
            type_scale::HEADLINE_SMALL
        };
        let room = usable
            - metrics::BYLINE.height
            - gap
            - if below.is_some() {
                below_gap + below_h
            } else {
                0.0
            };
        let all_sizes = sized(style, step, &[1.0]);
        let n = all_sizes.len();
        let sizes: Vec<(f32, usize)> = all_sizes
            .into_iter()
            .enumerate()
            .filter(|(i, (s, _))| *i + 1 == n || style.line_box(*s) <= room)
            .map(|(_, o)| o)
            .collect();
        let f = ctx.fit_text(style, &str_of(&hl), &sizes, w);
        let bh = metrics::BYLINE.height;
        let group_h = bh
            + gap
            + f.lh
            + if below.is_some() {
                below_gap + below_h
            } else {
                0.0
            };
        let mut y = (ctx.size.h - group_h) / 2.0 + ctx.shift;
        draws.extend(byline::draws(ctx, label.as_ref(), x, y, w));
        if let Some(l) = label {
            show(&mut shown, l);
        }
        show(&mut shown, hl);
        y += bh + gap;
        draws.extend(ctx.lines(hl.index, &f.lines, x, y, w, f.lh, 0.0));
        y += f.lh;
        if let Some(b) = below {
            y += below_gap;
            draws.extend(parts::bar(ctx, b.index, frac(&b), x, y, w, below_h));
            show(&mut shown, b);
        }
    } else {
        // One row: icon, name … the right slot.
        let room = w - icon - icon_gap;
        let mut right: Option<(Run, u8, Part)> = None;
        let mut name = byline::name_run(ctx, label.as_ref());
        let nw = name.as_ref().map_or(0.0, |n| ctx.width(n));
        if let Some(v) = value {
            // The value is the hero: it shrinks to the strip's sizes before the name is cut.
            let t = str_of(&v);
            let gap = metrics::PANE.row_gap;
            let sizes = row_value_sizes(step);
            let run_at = |vs: f32| Run::new(type_scale::VALUE, vs, text, t.clone());
            let r = sizes
                .iter()
                .map(|vs| run_at(*vs))
                .find(|r| nw + gap + ctx.width(r) <= room)
                .unwrap_or_else(|| run_at(sizes.last().copied().unwrap_or(14.0)));
            let rw = ctx.width(&r);
            if let Some(n) = name.as_ref().filter(|_| nw + gap + rw > room) {
                name = Some(ctx.fit(n, (room - gap - rw).max(0.0)));
            }
            right = Some((r, v.index, Part::Line(0)));
            show(&mut shown, v);
        } else if step == Step::Strip {
            // The headline stays while at least `stripMinChars` of it show beside the whole
            // name; else the time takes its place; else the badge alone says the state.
            if let Some(n) = name.as_ref().filter(|_| nw > room) {
                name = Some(ctx.fit(n, room));
            }
            let left = room - nw.min(room) - metrics::HEADLINE.strip_gap;
            if let Some(hl) = headline {
                let size = type_scale::HEADLINE_SMALL.first(Step::Strip, 15.0);
                let r = Run::new(type_scale::HEADLINE_SMALL, size, text, str_of(&hl));
                let whole = ctx.width(&r) <= left;
                let cut = if whole {
                    Some(r.clone())
                } else if left > 0.0 {
                    Some(ctx.fit(&r, left))
                } else {
                    None
                };
                if let Some(c) = cut {
                    let kept = c.text.shown().chars().count() - if whole { 0 } else { 1 };
                    if ctx.width(&c) <= left
                        && (whole || kept as f32 >= metrics::HEADLINE.strip_min_chars)
                    {
                        right = Some((c, hl.index, Part::Line(0)));
                        show(&mut shown, hl);
                    }
                }
            }
            if right.is_none() {
                if let Some(t) = ctx.times.last() {
                    let tr = byline::time_run(ctx, Step::Strip, t);
                    if ctx.width(&tr) <= left {
                        right = Some((tr, BYLINE, Part::Time));
                    }
                }
            }
        } else if let Some(n) = name.as_ref().filter(|_| nw > room) {
            name = Some(ctx.fit(n, room));
        }
        let right_lh = right.as_ref().map_or(0.0, |(r, el, _)| {
            if *el == BYLINE {
                r.line_box()
            } else {
                // The lab sizes the row by the value style's line box, also for a headline.
                type_scale::VALUE.line_box(r.size)
            }
        });
        let row_h = icon.max(right_lh);
        let group_h = row_h
            + if below.is_some() {
                below_gap + below_h
            } else {
                0.0
            };
        let y0 = (ctx.size.h - group_h) / 2.0 + ctx.shift;
        let cy = y0 + row_h / 2.0;
        draws.extend(byline::icon(ctx, x, cy - icon / 2.0, false));
        if let (Some(n), Some(l)) = (&name, label) {
            let lh = n.line_box();
            draws.push(byline::name_draw(
                ctx,
                l.index,
                n,
                x + icon + icon_gap,
                cy - lh / 2.0,
                lh,
            ));
            show(&mut shown, l);
        }
        if let Some((r, el, part)) = &right {
            let rw = ctx.width(r);
            let lh = r.line_box();
            draws.push(Keyed {
                key: key(*el, *part),
                draw: ctx.line(r, x + w - rw - 1.0, cy - lh / 2.0, rw + 1.0, lh, 1.0),
            });
        }
        if let Some(b) = below {
            let by = y0 + row_h + below_gap;
            draws.extend(parts::bar(ctx, b.index, frac(&b), x, by, w, below_h));
            show(&mut shown, b);
        }
    }
    if let Some(b) = bar.filter(|b| b.form == Form::Edge) {
        draws.push(parts::edge(ctx, b.index, frac(&b)));
        show(&mut shown, b);
    }
    Arranged {
        arrangement: Arrangement::Row,
        shown: shown_in_order(shown),
        draws,
        hits: Vec::new(),
    }
}

fn show<'a>(shown: &mut Vec<El<'a>>, e: El<'a>) {
    if !shown.iter().any(|s| s.index == e.index) {
        shown.push(e);
    }
}

pub(crate) fn narrow(ctx: &Ctx, all: &[El]) -> Arranged {
    let find = |t: &str| all.iter().find(|e| e.kind.type_name() == t).copied();
    let value = find("Value").or(find("Headline"));
    let label = find("Label");
    let w = ctx.size.w;
    let inner = w - 2.0 * profile::narrow::INSET;
    let text = ctx.color(ColorRole::Text);
    let dim = ctx.color(ColorRole::Dim);
    let mut shown = Vec::new();
    let mut run: Option<Run> = None;
    if let Some(v) = value {
        let (t, sizes) = match v.kind {
            Kind::Value { text } => (Str::of(text, ctx.now), profile::narrow::VALUE),
            Kind::Headline { text } => (Str::of(text, ctx.now), profile::narrow::LABEL),
            _ => unreachable!(),
        };
        for &vs in sizes {
            let r = Run::new(type_scale::VALUE, vs, text, t.clone());
            let fits = ctx.width(&r) <= inner;
            run = Some(r);
            if fits {
                break;
            }
        }
        run = run.map(|r| ctx.fit(&r, inner));
        shown.push(v);
    }
    let vh = run.as_ref().map_or(0.0, |r| r.line_box());
    let mut label_run: Option<Run> = None;
    if let Some(Kind::Label { text: t }) = label.map(|l| l.kind) {
        let size = profile::narrow::LABEL.first().copied().unwrap_or(14.0);
        label_run = Some(ctx.fit(
            &Run::new(type_scale::LABEL, size, dim, Str::plain(t)),
            inner,
        ));
        shown.push(label.unwrap());
    }
    let lh = label_run.as_ref().map_or(0.0, |r| r.line_box());
    let h = vh
        + if label_run.is_some() {
            profile::narrow::GAP + lh
        } else {
            0.0
        };
    let y = (ctx.size.h - h) / 2.0 + ctx.shift;
    let mut draws = Vec::new();
    if let (Some(r), Some(v)) = (&run, value) {
        draws.extend(ctx.lines(v.index, core::slice::from_ref(r), 0.0, y, w, vh, 0.5));
    }
    if let (Some(r), Some(l)) = (&label_run, label) {
        draws.extend(ctx.lines(
            l.index,
            core::slice::from_ref(r),
            0.0,
            y + vh + profile::narrow::GAP,
            w,
            lh,
            0.5,
        ));
    }
    Arranged {
        arrangement: Arrangement::Narrow,
        // In the lab's push order (value, label), not the column's.
        shown: shown
            .into_iter()
            .map(|e| super::Shown {
                element: e.index,
                form: e.form,
            })
            .collect(),
        draws,
        hits: Vec::new(),
    }
}
