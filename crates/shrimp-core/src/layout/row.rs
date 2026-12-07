//! Row: third, quarter and strip. One line: [shrimp] [label] … [mark] value, a thin bar below
//! at a third, the bar as the bottom edge below that (`layoutRow` in the lab). And the narrow
//! column of a horizontal stack: value over label, centred (`layoutNarrow`).

use alloc::vec::Vec;

use super::parts;
use super::text::{Run, Str};
use super::{Arranged, Arrangement, Ctx, El, Key, Keyed, Part, Shown};
use crate::tokens::{metrics, profile, type_scale, ColorRole, Form, Step};
use crate::widget::{Kind, Mark};

// How well a text shows: whole (its text or its short form), cut with an ellipsis but keeping
// enough to recognise it, cut to a stub, or not at all. Plans compare these in keep-order.
const WHOLE: f32 = 4.0;
/// Whole, but in the short form where the full text was preferred.
const SHORT: f32 = 3.0;
const CUT: f32 = 2.0;
const STUB: f32 = 1.0;

fn key(element: u8, part: Part) -> Key {
    Key { element, part }
}

struct Plan {
    value: Vec<Run>,
    vs: f32,
    label: Option<Run>,
    shrimp: bool,
    /// How well each left element shows, in keep-order.
    score: Vec<f32>,
}

/// Keep-order first: the plan whose earliest differing element shows better wins.
fn better(a: &Plan, b: &Plan) -> bool {
    for (x, y) in a.score.iter().zip(&b.score) {
        if x != y {
            return x > y;
        }
    }
    false
}

pub(crate) fn row(ctx: &Ctx, all: &[El]) -> Arranged {
    let step = ctx.step;
    let w_all = ctx.size.w - 2.0 * ctx.pad_x;
    let find = |t: &str| all.iter().find(|e| e.kind.type_name() == t);
    let value = find("Value");
    let result = find("Result");
    let bar = find("Bar");
    let shrimp = find("Shrimp");
    let label = find("Label");
    let gap = metrics::PANE.row_gap;
    let mark_gap = metrics::RESULT.mark_gap;
    let text = ctx.color(ColorRole::Text);
    let dim = ctx.color(ColorRole::Dim);

    let mark_size = if result.is_some() {
        metrics::RESULT.mark
    } else {
        0.0
    };
    let (value_text, value_short) = match value.map(|v| v.kind) {
        Some(Kind::Value { text, short }) => (
            Str::of(text, ctx.now),
            short.as_deref().map(Str::plain).unwrap_or_default(),
        ),
        _ => (Str::default(), Str::default()),
    };
    // In a row the value may step down through the row sizes the tokens define, to the strip's:
    // the label is what tells agents apart, a word like "Working" reads at any of them.
    let own = type_scale::VALUE.sizes(step);
    let smallest = own.iter().copied().fold(f32::INFINITY, f32::min);
    let mut sizes: Vec<f32> = own.to_vec();
    sizes.extend(
        type_scale::VALUE
            .sizes(Step::Strip)
            .iter()
            .filter(|s| **s < smallest),
    );

    let inner_h = ctx.size.h - 2.0 * ctx.pad_y;
    let shrimp_size = match (shrimp, metrics::SHRIMP.size.at(step)) {
        (Some(_), Some(s)) if s <= inner_h => s,
        _ => 0.0,
    };
    let label_sizes = type_scale::LABEL.sizes(step);
    let (label_full, label_short) = match label.map(|l| l.kind) {
        Some(Kind::Label { text, short }) => (text.as_str(), short.as_deref().unwrap_or("")),
        _ => ("", ""),
    };
    let label_run = |size: f32, short: bool| -> Option<Run> {
        let t = if short { label_short } else { label_full };
        (!t.is_empty()).then(|| Run::new(type_scale::LABEL, size, dim, Str::plain(t)))
    };
    let min_chars = metrics::LABEL.min_chars;
    let cut_level = |full: &str, cut: &Run| -> f32 {
        let kept = cut.text.shown().chars().count() as f32 - 1.0;
        let need = min_chars.min(full.chars().count() as f32 - 1.0);
        // The characters kept break ties inside a level: more of the label wins.
        (if kept >= need { CUT } else { STUB }) + kept / 1000.0
    };

    // Keep-order of the left side: the label and the shrimp.
    let mut left: Vec<&El> = [label, (shrimp_size > 0.0).then_some(shrimp).flatten()]
        .into_iter()
        .flatten()
        .collect();
    left.sort_by_key(|e| e.index);

    let right_width = |runs: &[Run]| -> f32 {
        runs.iter().map(|r| ctx.width(r)).sum::<f32>()
            + if mark_size > 0.0 {
                mark_size + mark_gap
            } else {
                0.0
            }
    };

    let plan = |vs: f32, t: &Str| -> Option<Plan> {
        let runs: Vec<Run> = if t.is_empty() {
            Vec::new()
        } else {
            alloc::vec![Run::new(type_scale::VALUE, vs, text, t.clone())]
        };
        let mut room = w_all
            - if t.is_empty() {
                0.0
            } else {
                right_width(&runs)
            };
        if room < 0.0 {
            return None;
        }
        let mut chosen_label = None;
        let mut use_shrimp = false;
        let mut score = Vec::new();
        // Keep-order decides who gets the room first, and an element only gets room while every
        // element before it shows whole: nothing later takes the place of an earlier one.
        let mut open = true;
        for e in &left {
            let mut level = 0.0;
            let avail = room - gap;
            match e.kind {
                Kind::Shrimp { .. } if open => {
                    // A leading shrimp may sit in the row's left padding (the glyph is round).
                    let need = shrimp_size + metrics::SHRIMP.gap_side - metrics::SHRIMP.row_inset;
                    if avail >= need {
                        use_shrimp = true;
                        room -= need;
                        level = WHOLE;
                    }
                }
                Kind::Label { text: full, short } if open => {
                    // The short text first at the strip (not for "project · branch" labels:
                    // the full text is what tells them apart), else the full text if it fits,
                    // else the short; a label that fits in neither is cut, never dropped for a
                    // later element.
                    let prefer_short = step == Step::Strip
                        && short.as_deref().is_some_and(|s| !s.is_empty())
                        && !full.contains(" · ");
                    let mut chosen: Option<Run> = None;
                    'forms: for short in if prefer_short {
                        [true, false]
                    } else {
                        [false, true]
                    } {
                        for &size in label_sizes {
                            if let Some(r) = label_run(size, short) {
                                if avail >= ctx.width(&r) {
                                    chosen = Some(r);
                                    level = if short == prefer_short { WHOLE } else { SHORT };
                                    break 'forms;
                                }
                            }
                        }
                    }
                    if chosen.is_none() {
                        let first = label_sizes.first().copied().unwrap_or(15.0);
                        if let (Some(r0), true) = (label_run(first, false), avail > 0.0) {
                            let r = ctx.fit(&r0, avail);
                            if ctx.width(&r) <= avail {
                                level = cut_level(label_full, &r);
                                chosen = Some(r);
                            }
                        }
                    }
                    if let Some(r) = chosen {
                        room -= ctx.width(&r);
                        chosen_label = Some(r);
                    }
                }
                _ => {}
            }
            if level < SHORT {
                open = false;
            }
            score.push(level);
        }
        Some(Plan {
            value: runs,
            vs,
            label: chosen_label,
            shrimp: use_shrimp,
            score,
        })
    };

    // The value shrinks before anything on the left is cut or dropped: its sizes from the
    // largest to the strip's, then its short form (at the strip the short form comes first: a
    // question becomes "asks"). Of the plans, the best in keep-order wins.
    let mut best: Option<Plan> = None;
    let texts = if step == Step::Strip {
        [&value_short, &value_text]
    } else {
        [&value_text, &value_short]
    };
    for t in texts.into_iter().filter(|t| !t.is_empty()) {
        for &vs in &sizes {
            if let Some(p) = plan(vs, t) {
                if best.as_ref().is_none_or(|b| better(&p, b)) {
                    best = Some(p);
                }
            }
        }
    }
    if value_text.is_empty() {
        best = plan(0.0, &Str::default());
    }
    let last = sizes.last().copied().unwrap_or(14.0);
    let best = best.unwrap_or_else(|| {
        let t = if value_short.is_empty() {
            value_text.clone()
        } else {
            value_short.clone()
        };
        Plan {
            value: alloc::vec![ctx.fit(&Run::new(type_scale::VALUE, last, text, t), w_all)],
            vs: last,
            label: None,
            shrimp: false,
            score: Vec::new(),
        }
    });

    // Vertical: the row, and below it a thin bar at a third.
    let value_lh = if best.value.is_empty() {
        0.0
    } else {
        type_scale::VALUE.line_box(best.vs)
    };
    let left_lh = best.label.as_ref().map_or(0.0, |r| r.line_box());
    let row_h = value_lh
        .max(left_lh)
        .max(if best.shrimp { shrimp_size } else { 0.0 })
        .max(mark_size);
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
    let group_h = row_h + below_gap + below_h;
    let y0 = (ctx.size.h - group_h) / 2.0 + ctx.shift;
    let cy = y0 + row_h / 2.0;
    let mut draws = Vec::new();

    let mut lx = ctx.pad_x;
    if let (Some(s), true) = (shrimp, best.shrimp) {
        lx -= metrics::SHRIMP.row_inset;
        let state = match s.kind {
            Kind::Shrimp { state } => state.as_str(),
            _ => "idle",
        };
        draws.extend(parts::shrimp(
            ctx,
            s.index,
            state,
            lx,
            cy - shrimp_size / 2.0,
            shrimp_size,
        ));
        lx += shrimp_size + metrics::SHRIMP.gap_side;
    }
    if let (Some(r), Some(l)) = (&best.label, label) {
        draws.push(Keyed {
            key: key(l.index, Part::Line(0)),
            draw: ctx.line(r, lx, cy - left_lh / 2.0, ctx.width(r) + 1.0, left_lh, 0.0),
        });
    }

    let right = ctx.pad_x + w_all;
    if let (Some(r), Some(v)) = (best.value.first(), value) {
        // The value's box is its widest form, so the mark beside it stays put while it ticks;
        // the text is right-aligned in it at its drawn width (the lab's `textDraw`, "right").
        let vw = ctx.width(r);
        draws.push(Keyed {
            key: key(v.index, Part::Line(0)),
            draw: ctx.line(
                r,
                right - vw - 1.0,
                cy - value_lh / 2.0,
                vw + 1.0,
                value_lh,
                1.0,
            ),
        });
        if let (Some(res), true) = (result, mark_size > 0.0) {
            let m = match res.kind {
                Kind::Result { mark } => *mark,
                _ => Mark::Check,
            };
            let mx = right - vw - mark_gap - mark_size;
            draws.push(parts::mark(
                ctx,
                res.index,
                m,
                mx,
                cy - mark_size / 2.0,
                mark_size,
            ));
        }
    }

    let frac = |b: &El| match b.kind {
        Kind::Bar { value } => value.at(ctx.now),
        _ => 0.0,
    };
    if let Some(b) = below {
        let by = y0 + row_h + below_gap;
        draws.extend(parts::bar(
            ctx,
            b.index,
            frac(b),
            ctx.pad_x,
            by,
            w_all,
            below_h,
        ));
    }
    if let Some(b) = bar.filter(|b| b.form == Form::Edge) {
        draws.push(parts::edge(ctx, b.index, frac(b)));
    }

    let shown = all
        .iter()
        .filter(|e| match e.kind {
            Kind::Value { .. } => !best.value.is_empty(),
            Kind::Result { .. } => mark_size > 0.0,
            Kind::Shrimp { .. } => best.shrimp,
            Kind::Label { .. } => best.label.is_some(),
            Kind::Bar { .. } => true,
            _ => false,
        })
        .map(|e| Shown {
            element: e.index,
            form: e.form,
        })
        .collect();
    Arranged {
        arrangement: Arrangement::Row,
        shown,
        draws,
        hits: Vec::new(),
    }
}

pub(crate) fn narrow(ctx: &Ctx, all: &[El]) -> Arranged {
    let value = all.iter().find(|e| matches!(e.kind, Kind::Value { .. }));
    let label = all.iter().find(|e| matches!(e.kind, Kind::Label { .. }));
    let w = ctx.size.w;
    let inner = w - 2.0 * profile::narrow::INSET;
    let text = ctx.color(ColorRole::Text);
    let dim = ctx.color(ColorRole::Dim);
    let mut shown = Vec::new();
    let mut run: Option<Run> = None;
    if let Some(Kind::Value { text: t, short }) = value.map(|v| v.kind) {
        let s = match short {
            Some(s) if !s.is_empty() => Str::plain(s),
            _ => Str::of(t, ctx.now),
        };
        for &vs in profile::narrow::VALUE {
            let r = Run::new(type_scale::VALUE, vs, text, s.clone());
            let fits = ctx.width(&r) <= inner;
            run = Some(r);
            if fits {
                break;
            }
        }
        shown.push(value.unwrap());
    }
    let vh = run.as_ref().map_or(0.0, |r| r.line_box());
    let mut label_run: Option<Run> = None;
    if let Some(Kind::Label { text: t, short }) = label.map(|l| l.kind) {
        let size = profile::narrow::LABEL.first().copied().unwrap_or(14.0);
        let s = match short {
            Some(s) if !s.is_empty() => s.as_str(),
            _ => t.as_str(),
        };
        label_run = Some(ctx.fit(
            &Run::new(type_scale::LABEL, size, dim, Str::plain(s)),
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
        draws.push(Keyed {
            key: key(v.index, Part::Line(0)),
            draw: ctx.line(r, 0.0, y, w, vh, 0.5),
        });
    }
    if let (Some(r), Some(l)) = (&label_run, label) {
        draws.push(Keyed {
            key: key(l.index, Part::Line(0)),
            draw: ctx.line(r, 0.0, y + vh + profile::narrow::GAP, w, lh, 0.5),
        });
    }
    Arranged {
        arrangement: Arrangement::Narrow,
        shown: shown
            .into_iter()
            .map(|e| Shown {
                element: e.index,
                form: e.form,
            })
            .collect(),
        draws,
        hits: Vec::new(),
    }
}
