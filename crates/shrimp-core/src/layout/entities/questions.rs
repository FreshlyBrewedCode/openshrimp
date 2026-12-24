//! Round 12 B. A trusted host supplies a snapshot of one project's visible agents, in
//! reading order. Nothing in Widget, define or patch constructs this input. The caller owns
//! the pointer, timing and shortening. Only the short display line belongs here.

use alloc::{format, vec::Vec};

use super::{icon, roster, Ink, M};
use crate::font::Measure;
use crate::layout::text::{sized, Run, Str};
use crate::layout::{
    corner_shift, key, Arrangement, Ctx, Draw, Keyed, Pane, PaneLayout, Part, BYLINE,
};
use crate::tokens::{color, metrics, profile, type_scale, Step, Surface};
use crate::widget::{Badge, WidgetKind};

const Q: metrics::QuestionGrid = metrics::QUESTION_GRID;
// Round 12 A changes the roster palette only. No sender option.
const WHOLE_ORANGE: bool = false;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum State {
    Asking,
    Deferred,
    Failed,
    Done,
    Working,
    Quiet,
    /// Ordinary attention, including permissions. Never counted as a question.
    Attention,
}

pub struct Agent<'a> {
    pub state: State,
    pub headline: &'a str,
    pub since: &'a str,
}

pub struct QuestionGrid<'a> {
    pub project: &'a str,
    pub agents: &'a [Agent<'a>],
    /// Index in this snapshot. By default point at the first (oldest) waiting agent.
    pub pointer: Option<usize>,
}

fn ink(ctx: &Ctx, state: State) -> Ink {
    let c = ctx.colors;
    let (body, badge) = match state {
        State::Asking => (c.accent, Some((Badge::Question, c.accent, c.on_accent))),
        State::Deferred => (c.text, Some((Badge::Question, c.text, c.background))),
        State::Failed => (c.dim, Some((Badge::Cross, c.accent, c.on_accent))),
        State::Done => (c.text, Some((Badge::Check, c.text, c.background))),
        State::Working => (c.text, None),
        State::Quiet => (c.muted, None),
        State::Attention => (c.accent, None),
    };
    Ink {
        kind: WidgetKind::Agent,
        body,
        badge,
    }
}

/// The pane surface is the bottom colour, with an orange head drawn over black where
/// the two differ. No action targets. Use touch::target::roster_in on the returned draws.
pub fn layout(grid: &QuestionGrid, pane: &Pane, measure: &dyn Measure) -> Option<PaneLayout> {
    let agents = grid.agents;
    if agents.is_empty() || agents.len() > M.places.get(Step::Half) as usize {
        return None;
    }
    let waiting = |a: &&Agent| a.state == State::Asking;
    let count = agents.iter().filter(waiting).count();
    let pointer = grid.pointer.unwrap_or_else(|| {
        agents
            .iter()
            .position(|a| a.state == State::Asking)
            .unwrap_or(0)
    });
    let agent = agents.get(pointer)?;
    let asking = agent.state == State::Asking;
    let surface = if asking {
        Surface::Orange
    } else {
        Surface::Black
    };
    let size = pane.size;
    let step = Step::for_size(size.w, size.h);
    let mut ctx = Ctx {
        step,
        size,
        corners: pane.corners,
        colors: surface.colors(),
        measure,
        now: 0,
        pad_x: profile::PADDING_X,
        pad_y: metrics::PANE.padding_y.get(step),
        shift: corner_shift(pane.corners, step),
        answer: None,
        kind: WidgetKind::Agent,
        badge: None,
        times: Vec::new(),
    };
    let tail = if asking && count > 1 {
        if step == Step::Strip {
            format!("{count} ask")
        } else {
            let at = agents[..=pointer].iter().filter(waiting).count();
            format!("{at} of {count}")
        }
    } else {
        agent.since.into()
    };
    let mut base = surface;
    let mut head = size.h;
    let mut shift = ctx.shift;
    let mut draws = Vec::new();
    let per_row = M.per_row as usize;
    let wide = size.w >= M.column * M.per_row;
    let fits_roster = size.w - 2.0 * ctx.pad_x >= M.column * M.per_row;
    let full = step == Step::Full;
    let open = size.h > Q.open_above;
    if fits_roster && agents.len() > 1 && matches!(step, Step::Full | Step::Half) {
        let two = usize::from(agents.len() > per_row);
        let (inset, places) = if full {
            head = Q.head_height[two];
            shift = Q.head_inset[two] / 2.0;
            (Q.roster_inset[two], 2 * per_row)
        } else {
            // Keep space for the question. A crowded half uses the existing +N cell.
            let (height, inset) = if open {
                (Q.open_roster, Q.open_inset)
            } else {
                (Q.half_roster, Q.half_inset)
            };
            let extra = (M.icon + M.pointer_gap + M.pointer_height + M.row_gap) * two as f32;
            let second = size.h - height - extra >= M.hero_height.get(Step::Full);
            head = size.h - height - profile::PANE_GAP - if second { extra } else { 0.0 };
            shift = shift.max(0.0);
            (inset, if second { 2 * per_row } else { per_row })
        };
        base = if WHOLE_ORANGE {
            surface
        } else {
            Surface::Black
        };
        // Painting orange under the roster leaves an orange fringe at the curved bottom.
        if base != surface {
            draws.push(Keyed {
                key: key(0, Part::Fill),
                draw: Draw::Rect {
                    x: 0.0,
                    y: 0.0,
                    w: size.w,
                    h: head,
                    r: 0.0,
                    fill: Some(ctx.colors.background),
                    stroke: None,
                },
            });
        }
        ctx.colors = base.colors();
        let icons = agents.iter().map(|a| {
            let mut i = ink(&ctx, a.state);
            if base == Surface::Orange && a.state != State::Asking {
                i.body = if a.state == State::Quiet {
                    color::TRACK
                } else {
                    color::ORANGE_HALF
                };
                i.badge = i.badge.map(|(b, _, _)| (b, i.body, ctx.colors.background));
            }
            i
        });
        let block = roster(&ctx, 0, icons, Some(pointer), places, per_row, ctx.pad_x);
        draws.extend(block.draws.into_iter().map(|mut d| {
            d.draw.shift(0.0, head + profile::PANE_GAP + inset);
            d
        }));
        ctx.colors = surface.colors();
    }
    draws.extend(hero(&ctx, grid.project, agent, &tail, head, shift, wide));
    Some(PaneLayout {
        step,
        arrangement: Arrangement::Entities,
        badge: ink(&ctx, agent.state).badge.map(|b| b.0),
        surface: base,
        colors: base.colors(),
        shown: Vec::new(),
        draws,
        hits: Vec::new(),
    })
}

fn hero(
    ctx: &Ctx,
    project: &str,
    agent: &Agent,
    tail: &str,
    head: f32,
    shift: f32,
    wide: bool,
) -> Vec<Keyed> {
    let size = ctx.size;
    let ic = metrics::ICON;
    let bh = metrics::BYLINE.height;
    let byline = |x, y| {
        icon(
            ctx,
            ink(ctx, agent.state),
            x,
            y,
            ic.size,
            metrics::BADGE.size,
            (key(BYLINE, Part::Icon), key(BYLINE, Part::Badge)),
        )
    };
    // A horizontal stack has no room for a question. Centre the pointed state.
    if !wide {
        let overhang = metrics::BADGE.right + metrics::BADGE.size * 6.0 / 48.0;
        return byline(
            (size.w - ic.size - overhang) / 2.0,
            (size.h - ic.size) / 2.0,
        );
    }
    let x = ctx.pad_x;
    let w = size.w - 2.0 * x;
    let large = size.h > Q.open_above;
    let gap = metrics::BYLINE
        .gap_below
        .get(if large { Step::Half } else { Step::Third });
    let room = head - bh - gap;
    let text = Str::plain(agent.headline);
    let fitted = if ctx.step == Step::Strip {
        None
    } else {
        let sizes = if large {
            sized(type_scale::HEADLINE, Step::Half, Q.head_lines)
        } else {
            sized(
                type_scale::HEADLINE,
                Step::Third,
                metrics::HEADLINE.lines.get(Step::Third),
            )
        };
        let sizes: Vec<_> = sizes
            .into_iter()
            .filter(|(s, n)| type_scale::HEADLINE.line_box(*s) * *n as f32 <= room)
            .collect();
        let big = (!sizes.is_empty() && ctx.step != Step::Quarter)
            .then(|| ctx.fit_text(type_scale::HEADLINE, &text, &sizes, w));
        let lines = if ctx.step == Step::Quarter {
            1
        } else {
            Q.small_lines as usize
        };
        Some(big.filter(|f| !f.cut).unwrap_or_else(|| {
            ctx.fit_text(
                type_scale::HEADLINE_SMALL,
                &text,
                &[(Q.small_size, lines)],
                w,
            )
        }))
    };
    let height = bh
        + fitted
            .as_ref()
            .map_or(0.0, |f| gap + f.lh * f.lines.len() as f32);
    let free = (head - height) / 2.0;
    let y = free + shift.clamp(-free.max(0.0), free.max(0.0));
    let mut out = byline(x, y);
    let nx = x + ic.size + ic.gap;
    let mut room = x + w - nx;
    if !tail.is_empty() {
        let r = Run::new(
            type_scale::TIME,
            type_scale::TIME.first(ctx.step, 14.0),
            ctx.colors.dim,
            Str::plain(tail),
        );
        let tw = ctx.width(&r);
        if tw + metrics::BYLINE.time_gap + ic.size <= room {
            room -= tw + metrics::BYLINE.time_gap;
            out.push(Keyed {
                key: key(BYLINE, Part::Time),
                draw: ctx.line(&r, x + w - tw, y, tw, bh, 1.0),
            });
        }
    }
    let name = ctx.fit(
        &Run::new(
            type_scale::LABEL,
            type_scale::LABEL.first(ctx.step, 15.0),
            ctx.colors.text,
            Str::plain(project),
        ),
        room,
    );
    out.push(Keyed {
        key: key(0, Part::Name),
        draw: ctx.line(&name, nx, y, room, bh, 0.0),
    });
    if let Some(f) = fitted {
        out.extend(ctx.lines(0, &f.lines, x, y + bh + gap, w, f.lh, 0.0));
    }
    out
}
