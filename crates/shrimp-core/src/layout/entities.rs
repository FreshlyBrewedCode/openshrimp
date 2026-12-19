//! The multi-entity grid (`Entities`, #215; design round 5, G2 · Hero and roster): the lab's
//! `layoutEntities`. Every number is a token (`metrics.Entities`); the forms:
//!
//! - **Text rows** (up to `textUpTo`: three at full screen, two in a half): the state shrimp (an
//!   agent) or the kind icon beside the name and the headline. One alone is a column (the icon
//!   over the name over the headline); in a half one takes the two-row size and two the half's
//!   own (the fourth entry of the `text*` lists).
//! - **Hero and roster** (more than that, full and half): the pointed item as the hero (its
//!   byline and its headline), then the roster: an icon of 22 with the 12 badge per item, six to
//!   a row, the pointer bar under the pointed one. "+N" (14, dim) holds the last place when
//!   more items come than places (18 at full, 12 in a half). At full screen the hero is a half
//!   pane's headline widget (`heroHeight` 87), the headline at 22 once a third row is needed;
//!   in a half it is a third's (58) up to `halfHeadlineUpTo`, then the byline strip alone (26).
//! - **Count** (below a half): one row: the kind icon, "N agents", and per state that matters
//!   (asks, failed, done) a badge with its number.
//!
//! Each item's ink says its state, with colours the base has: asks orange with the question,
//! failed dim with the cross, done with the check, at work in the text colour, quiet muted.
//! The roster's draws are keyed by place (`item3`): a re-sort is a cut, not a move by `id`.

pub mod questions;

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use super::byline::{glyph_colors, kind_glyph};
use super::column::{place, total, Block};
use super::text::{Run, Str};
use super::{key, Arranged, Arrangement, Ctx, Draw, El, Keyed, Part, Shown, BYLINE};
use crate::num::{floor, round};
use crate::tokens::{metrics, type_scale, Color, ColorRole, Form, GlyphId, Status, Step};
use crate::widget::{Badge, EntityItem, GridCount, Kind, WidgetKind};

const M: metrics::Entities = metrics::ENTITIES;

/// How an item is drawn: its icon's ink, its badge and the badge's colours.
struct Ink {
    kind: WidgetKind,
    body: Color,
    badge: Option<(Badge, Color, Color)>,
}

/// The badge an item wears: its mark, or the question of one that needs you.
fn badge_of(item: &EntityItem) -> Option<Badge> {
    item.mark
        .or((item.status == Status::NeedsYou).then_some(Badge::Question))
}

fn ink(ctx: &Ctx, item: &EntityItem) -> Ink {
    let badge = badge_of(item);
    let body = ctx.color(match (item.status, badge) {
        (Status::NeedsYou, _) => ColorRole::Accent,
        (_, Some(Badge::Cross)) => ColorRole::Dim,
        (Status::Calm, _) => ColorRole::Muted,
        _ => ColorRole::Text,
    });
    Ink {
        kind: item.kind.unwrap_or(ctx.kind),
        body,
        badge: badge.map(|b| {
            let (fill, ink) = match b {
                Badge::Question | Badge::Cross => (ColorRole::Accent, ColorRole::OnAccent),
                _ => (ColorRole::Text, ColorRole::Background),
            };
            (b, ctx.color(fill), ctx.color(ink))
        }),
    }
}

/// A badge's glyph box: the core `b` with its ring (6/48 of it on each side), its lower right
/// `right` and `below` beyond the icon's box (`x`, `y`, `size`).
#[allow(clippy::too_many_arguments)]
fn badge_draw(
    ctx: &Ctx,
    k: super::Key,
    b: Badge,
    fill: Color,
    ink: Color,
    core: f32,
    x: f32,
    y: f32,
) -> Keyed {
    let ring = core * 6.0 / 48.0;
    let g = super::byline::badge_glyph(b);
    Keyed {
        key: k,
        draw: Draw::Glyph {
            glyph: g,
            x: x - ring,
            y: y - ring,
            w: core + 2.0 * ring,
            h: core + 2.0 * ring,
            colors: glyph_colors(
                g,
                &[
                    ("ring", ctx.color(ColorRole::Background)),
                    ("badge", fill),
                    ("ink", ink),
                ],
            ),
        },
    }
}

/// An item's kind icon at (x, y) in its ink, the badge at its lower right (`Badge.right`,
/// `Badge.below`), keyed `icon` / `badge` as given.
#[allow(clippy::too_many_arguments)]
fn icon(
    ctx: &Ctx,
    i: Ink,
    x: f32,
    y: f32,
    size: f32,
    badge: f32,
    keys: (super::Key, super::Key),
) -> Vec<Keyed> {
    let g = kind_glyph(i.kind, size);
    let mut out = alloc::vec![Keyed {
        key: keys.0,
        draw: Draw::Glyph {
            glyph: g,
            x,
            y,
            w: size,
            h: size,
            colors: glyph_colors(
                g,
                &[("body", i.body), ("cut", ctx.color(ColorRole::Background))]
            ),
        },
    }];
    if let Some((b, fill, k)) = i.badge {
        let m = metrics::BADGE;
        let below = m.below.get(ctx.step);
        out.push(badge_draw(
            ctx,
            keys.1,
            b,
            fill,
            k,
            badge,
            x + size + m.right - badge,
            y + size + below - badge,
        ));
    }
    out
}

/// The count line's words with a title (#316): "openshrimp 2"; too long, the title is cut with
/// "…" (by characters, as the lab), down to one character; past that the number alone, then cut.
fn titled_count(ctx: &Ctx, words: &Run, title: &str, n: usize, room: f32) -> Run {
    let whole = words.with(Str::plain(&format!("{title} {n}")));
    if ctx.width(&whole) <= room {
        return whole;
    }
    let chars: Vec<char> = title.chars().collect();
    for k in (1..chars.len()).rev() {
        let head: String = chars[..k].iter().collect();
        let r = words.with(Str::plain(&format!("{head}… {n}")));
        if ctx.width(&r) <= room {
            return r;
        }
    }
    ctx.fit(&words.with(Str::plain(&format!("{n}"))), room)
}

/// The kind word of the count: "agents", "devices", else "items".
fn count_words(kind: WidgetKind, n: usize) -> String {
    let word = match kind {
        WidgetKind::Agent => "agent",
        WidgetKind::Device | WidgetKind::Battery => "device",
        _ => "item",
    };
    format!("{n} {word}{}", if n == 1 { "" } else { "s" })
}

/// Lays out the grid: the text rows, the hero and the roster, or the count. A `roster` grid
/// (the shelf) takes the hero and the roster from the first item; a `title` is a caption over
/// the hero (the shelf's "Shelf"), in that form only. A grid's `name` names it in the count line
/// ("webapp 2", #316), its `count` the number and the states there.
pub(crate) fn entities(ctx: &Ctx, el: &El) -> Arranged {
    let Kind::Entities {
        items,
        pointer,
        roster,
        title,
        name,
        count: total,
    } = el.kind
    else {
        unreachable!("entities() lays out an Entities element")
    };
    let (items, pointer, roster, title, name, total) = (
        items.as_slice(),
        *pointer,
        *roster,
        title.as_deref(),
        name.as_deref(),
        *total,
    );
    let n = items.len();
    let pointer = pointer.min(n.saturating_sub(1));
    let draws = if let Some(cols) = column_cols(ctx) {
        column_roster(ctx, el.index, items, cols)
    } else {
        match el.form {
            Form::Roster => {
                let up_to = if roster {
                    0
                } else {
                    M.text_up_to.get(ctx.step) as usize
                };
                if n <= up_to {
                    text_rows(ctx, el.index, items)
                } else {
                    roster_form(ctx, el.index, items, pointer, title)
                }
            }
            _ => count(ctx, el.index, items, name.filter(|_| !roster), total),
        }
    };
    Arranged {
        arrangement: Arrangement::Entities,
        shown: alloc::vec![Shown {
            element: el.index,
            form: el.form,
        }],
        draws,
        hits: Vec::new(),
    }
}

// --- one to three: text rows ------------------------------------------------------------------

/// The state shrimp of an agent (the body and the eye of `shrimpStates`), or the kind icon of
/// another kind at 0.62 of the box (at most `Icon.large`), centred; the badge in the box's lower
/// right corner, at the outcome's proportion (`Badge.large` to `Icon.large`, at most that).
fn big_icon(ctx: &Ctx, el: u8, i: u8, item: &EntityItem, x: f32, y: f32, size: f32) -> Vec<Keyed> {
    let b = metrics::BADGE;
    let ic = metrics::ICON;
    let inks = ink(ctx, item);
    let bg = ctx.color(ColorRole::Background);
    let kind = item.kind.unwrap_or(ctx.kind);
    let mut out = Vec::new();
    let (gx, gy, gs) = if kind == WidgetKind::Agent {
        let (body, eye) = match (item.status, badge_of(item)) {
            (Status::NeedsYou, _) => (ColorRole::Accent, GlyphId::ShrimpEyeAsks),
            (_, Some(Badge::Cross)) => (ColorRole::Dim, GlyphId::ShrimpEyeOpen),
            (_, Some(Badge::Check)) => (ColorRole::Text, GlyphId::ShrimpEyeHappy),
            (Status::Calm, _) => (ColorRole::Muted, GlyphId::ShrimpEyeAsleep),
            _ => (ColorRole::Text, GlyphId::ShrimpEyeOpen),
        };
        out.push(Keyed {
            key: key(el, Part::ItemIcon(i)),
            draw: Draw::Glyph {
                glyph: GlyphId::Shrimp,
                x,
                y,
                w: size,
                h: size,
                colors: glyph_colors(GlyphId::Shrimp, &[("body", ctx.color(body))]),
            },
        });
        out.push(Keyed {
            key: key(el, Part::ItemEye(i)),
            draw: Draw::Glyph {
                glyph: eye,
                x,
                y,
                w: size,
                h: size,
                colors: glyph_colors(eye, &[("eye", bg)]),
            },
        });
        (x, y, size)
    } else {
        let s = ic.large.min(round(size * 0.62));
        let (gx, gy) = (x + (size - s) / 2.0, y + (size - s) / 2.0);
        let g = kind_glyph(kind, s);
        out.push(Keyed {
            key: key(el, Part::ItemIcon(i)),
            draw: Draw::Glyph {
                glyph: g,
                x: gx,
                y: gy,
                w: s,
                h: s,
                colors: glyph_colors(g, &[("body", inks.body), ("cut", bg)]),
            },
        });
        (gx, gy, s)
    };
    if let Some((badge, fill, k)) = inks.badge {
        // In the icon's box (its lower right corner), so it never reaches the text beside it.
        let core = b.large.min(round(gs * b.large / ic.large));
        out.push(badge_draw(
            ctx,
            key(el, Part::ItemBadge(i)),
            badge,
            fill,
            k,
            core,
            gx + gs - core,
            gy + gs - core,
        ));
    }
    out
}

/// The name (one line, cut) and the headline (dim, wrapped to its lines, the last one cut) of
/// item `i` in the text form `f`.
fn texts(ctx: &Ctx, item: &EntityItem, f: usize) -> (Run, Vec<Run>) {
    let width = M.text_width[f];
    let name = ctx.fit(
        &Run::new(
            type_scale::ENTITY_NAME,
            M.text_name[f],
            ctx.color(ColorRole::Text),
            Str::plain(&item.name),
        ),
        width,
    );
    let size = M.text_headline[f];
    let fitted = ctx.fit_text(
        type_scale::ENTITY_TEXT,
        &Str::plain(&item.headline),
        &[(size, M.text_headline_lines[f] as usize)],
        width,
    );
    let dim = ctx.color(ColorRole::Dim);
    let lines = fitted
        .lines
        .into_iter()
        .map(|mut r| {
            r.color = dim;
            r
        })
        .collect();
    (name, lines)
}

/// Text lines of item `i`'s headline as keyed draws.
fn text_lines(ctx: &Ctx, el: u8, i: u8, lines: &[Run], x: f32, y: f32, w: f32) -> Vec<Keyed> {
    lines
        .iter()
        .enumerate()
        .map(|(l, r)| {
            let lh = r.line_box();
            Keyed {
                key: key(el, Part::ItemText(i, l as u8)),
                draw: ctx.line(r, x, y + l as f32 * lh, w, lh, 0.0),
            }
        })
        .collect()
}

fn text_rows(ctx: &Ctx, el: u8, items: &[EntityItem]) -> Vec<Keyed> {
    let n = items.len();
    let x = ctx.pad_x;
    // The form: at full screen by the count; in a half one takes the two-row size, two the
    // half's own.
    let f = match (ctx.step, n) {
        (Step::Full, n) => n - 1,
        (_, 1) => 1,
        _ => 3,
    };
    let size = M.text_icon[f];
    let mut blocks = Vec::new();
    if f == 0 {
        let item = &items[0];
        let (name, lines) = texts(ctx, item, f);
        let nlh = name.line_box();
        let hlh = lines.first().map_or(0.0, |r| r.line_box());
        blocks.push(Block::new(
            size,
            0.0,
            0.0,
            big_icon(ctx, el, 0, item, x, 0.0, size),
        ));
        blocks.push(Block::new(
            nlh,
            M.text_name_gap,
            0.0,
            alloc::vec![Keyed {
                key: key(el, Part::ItemName(0)),
                draw: ctx.line(&name, x, 0.0, M.text_width[f], nlh, 0.0),
            }],
        ));
        blocks.push(Block::new(
            hlh * lines.len() as f32,
            M.text_headline_gap,
            0.0,
            text_lines(ctx, el, 0, &lines, x, 0.0, M.text_width[f]),
        ));
    } else {
        let tx = x + size + M.text_icon_gap;
        for (i, item) in items.iter().enumerate() {
            let iu = i as u8;
            let (name, lines) = texts(ctx, item, f);
            let nlh = name.line_box();
            let hlh = lines.first().map_or(0.0, |r| r.line_box());
            let th = nlh + hlh * lines.len() as f32;
            let h = size.max(th);
            let ty = (h - th) / 2.0;
            let mut draws = big_icon(ctx, el, iu, item, x, (h - size) / 2.0, size);
            draws.push(Keyed {
                key: key(el, Part::ItemName(iu)),
                draw: ctx.line(&name, tx, ty, M.text_width[f], nlh, 0.0),
            });
            draws.extend(text_lines(
                ctx,
                el,
                iu,
                &lines,
                tx,
                ty + nlh,
                M.text_width[f],
            ));
            blocks.push(Block::new(h, M.text_row_gap[f], 0.0, draws));
        }
    }
    place(ctx, blocks).0
}

// --- four and more: the hero and the roster -------------------------------------------------

/// The hero's byline for `item`: its icon (keyed as the byline's, so it morphs like one), its
/// name and its time; the name is cut last, the time takes its short form, then drops. With
/// `headline`, the strip's form: the headline after the name when ten of its characters show,
/// else the time.
fn hero_byline(ctx: &Ctx, el: u8, item: &EntityItem, y: f32, h: f32, strip: bool) -> Vec<Keyed> {
    let x = ctx.pad_x;
    let w = ctx.size.w - 2.0 * ctx.pad_x;
    let isz = metrics::ICON.size;
    let gap = metrics::ICON.gap;
    let iy = y + (h - isz) / 2.0;
    let mut out = icon(
        ctx,
        ink(ctx, item),
        x,
        iy,
        isz,
        metrics::BADGE.size,
        (key(BYLINE, Part::Icon), key(BYLINE, Part::Badge)),
    );
    let room = w - isz - gap;
    let text = ctx.color(ColorRole::Text);
    let name = Run::new(
        type_scale::LABEL,
        type_scale::LABEL.first(ctx.step, 15.0),
        text,
        Str::plain(&item.name),
    );
    let nw = ctx.width(&name);
    let times = item
        .since
        .as_ref()
        .map(|t| Str::time_forms(t, ctx.now))
        .unwrap_or_default();
    let time_run = |t: &Str| {
        Run::new(
            type_scale::TIME,
            type_scale::TIME.first(ctx.step, 14.0),
            ctx.color(ColorRole::Dim),
            t.clone(),
        )
    };
    let right = x + w;
    let mut tail: Option<(Run, Part)> = None;
    let name = if nw > room {
        ctx.fit(&name, room)
    } else {
        let left = room - nw;
        if strip {
            let hd = metrics::HEADLINE;
            let head = Run::new(
                type_scale::HEADLINE_SMALL,
                15.0,
                text,
                Str::plain(&item.headline),
            );
            let left = left - hd.strip_gap;
            let cut = ctx.fit(&head, left);
            let shown = cut.text.shown();
            let whole = ctx.width(&head) <= left;
            if whole || shown.chars().count() > hd.strip_min_chars as usize {
                tail = Some((cut, Part::Line(0)));
            }
        }
        if tail.is_none() {
            let tg = metrics::BYLINE.time_gap;
            tail = times
                .iter()
                .map(time_run)
                .find(|t| ctx.width(t) + tg <= left)
                .map(|t| (t, Part::Time));
        }
        name
    };
    let lh = name.line_box();
    out.push(Keyed {
        key: key(el, Part::Name),
        draw: ctx.line(
            &name,
            x + isz + gap,
            y + (h - lh) / 2.0,
            ctx.width(&name) + 1.0,
            lh,
            0.0,
        ),
    });
    if let Some((r, part)) = tail {
        let lh = r.line_box();
        let tw = ctx.width(&r);
        let k = if part == Part::Time {
            key(BYLINE, Part::Time)
        } else {
            key(el, part)
        };
        out.push(Keyed {
            key: k,
            draw: ctx.line(&r, right - tw - 1.0, y + (h - lh) / 2.0, tw + 1.0, lh, 1.0),
        });
    }
    out
}

/// The hero: the byline, then the headline at the first of `sizes` it fits whole in `lines`
/// (each size at most as many lines as fit in the hero's height), else cut at the last.
fn hero(
    ctx: &Ctx,
    el: u8,
    item: &EntityItem,
    h: f32,
    gap: f32,
    sizes: &[f32],
    lines: usize,
) -> Vec<Keyed> {
    let bh = metrics::BYLINE.height;
    let mut out = hero_byline(ctx, el, item, 0.0, bh, false);
    let room = h - bh - gap;
    let with_lines: Vec<(f32, usize)> = sizes
        .iter()
        .map(|&s| {
            let fit = (room / type_scale::HEADLINE.line_box(s)) as usize;
            (s, lines.min(fit).max(1))
        })
        .collect();
    let w = ctx.size.w - 2.0 * ctx.pad_x;
    let f = ctx.fit_text(
        type_scale::HEADLINE,
        &Str::plain(&item.headline),
        &with_lines,
        w,
    );
    out.extend(ctx.lines(el, &f.lines, ctx.pad_x, bh + gap, w, f.lh, 0.0));
    out
}

/// The roster: up to `places` cells, `per_row` to a row from `x0`, an icon per item, "+N" in
/// the last place when more items come; with a `pointer`, the bar under the pointed item's
/// cell (under "+N" for an item without an icon). Its height: whole rows of icon, bar gap and
/// bar; without a pointer, rows of icons a column apart (square cells).
fn roster(
    ctx: &Ctx,
    el: u8,
    items: impl ExactSizeIterator<Item = Ink>,
    pointer: Option<usize>,
    places: usize,
    per_row: usize,
    x0: f32,
) -> Block {
    let n = items.len();
    let more = n > places;
    let icons = if more { places - 1 } else { n };
    let cells = if more { places } else { n };
    let rows = cells.div_ceil(per_row);
    let (row_h, row_gap) = match pointer {
        Some(_) => (M.icon + M.pointer_gap + M.pointer_height, M.row_gap),
        None => (M.icon, M.column - M.icon),
    };
    let h = rows as f32 * row_h + (rows.saturating_sub(1)) as f32 * row_gap;
    let cell = |c: usize| -> (f32, f32) {
        (
            x0 + (c % per_row) as f32 * M.column,
            (c / per_row) as f32 * (row_h + row_gap),
        )
    };
    let mut draws = Vec::new();
    for (i, item) in items.take(icons).enumerate() {
        let (cx, cy) = cell(i);
        draws.extend(icon(
            ctx,
            item,
            cx + (M.column - M.icon) / 2.0,
            cy,
            M.icon,
            M.badge,
            (
                key(el, Part::ItemIcon(i as u8)),
                key(el, Part::ItemBadge(i as u8)),
            ),
        ));
    }
    if more {
        let (cx, cy) = cell(places - 1);
        let r = Run::new(
            type_scale::ENTITY_MORE,
            M.more,
            ctx.color(ColorRole::Dim),
            Str::plain(&format!("+{}", n - icons)),
        );
        let lh = r.line_box();
        draws.push(Keyed {
            key: key(el, Part::More),
            draw: ctx.line(&r, cx, cy + (M.icon - lh) / 2.0, M.column, lh, 0.5),
        });
    }
    if let Some(pointer) = pointer {
        let (cx, cy) = cell(pointer.min(cells - 1));
        draws.push(Keyed {
            key: key(el, Part::Pointer),
            draw: Draw::Rect {
                x: cx + (M.column - M.pointer_width) / 2.0,
                y: cy + M.icon + M.pointer_gap,
                w: M.pointer_width,
                h: M.pointer_height,
                r: M.pointer_radius,
                fill: Some(ctx.color(ColorRole::Text)),
                stroke: None,
            },
        });
    }
    // Under the hero; the column form has none.
    let above = pointer.map_or(0.0, |_| M.roster_gap.get(ctx.step));
    Block::new(h, above, 0.0, draws)
}

fn roster_form(
    ctx: &Ctx,
    el: u8,
    items: &[EntityItem],
    pointer: usize,
    title: Option<&str>,
) -> Vec<Keyed> {
    let n = items.len();
    let places = M.places.get(ctx.step) as usize;
    let per_row = M.per_row as usize;
    let item = &items[pointer];
    let gap_below = metrics::BYLINE.gap_below;
    let head = if ctx.step == Step::Full {
        let rows = n.min(places).div_ceil(per_row);
        let lines = M.hero_lines.get(Step::Full) as usize;
        if rows >= 3 {
            // A third roster row: the headline at 22, the hero only as high as its lines.
            let sizes = M.hero_sizes_three_rows;
            let lh = type_scale::HEADLINE.line_box(sizes[sizes.len() - 1]);
            let h = metrics::BYLINE.height + gap_below.get(Step::Half) + lines as f32 * lh;
            Block::new(
                h,
                0.0,
                0.0,
                hero(ctx, el, item, h, gap_below.get(Step::Half), sizes, lines),
            )
        } else {
            let h = M.hero_height.get(Step::Full);
            let sizes = M.hero_sizes.get(Step::Full);
            Block::new(
                h,
                0.0,
                0.0,
                hero(ctx, el, item, h, gap_below.get(Step::Half), sizes, lines),
            )
        }
    } else if n <= M.half_headline_up_to as usize {
        let h = M.hero_height.get(Step::Half);
        let sizes = M.hero_sizes.get(Step::Half);
        let lines = M.hero_lines.get(Step::Half) as usize;
        Block::new(
            h,
            0.0,
            0.0,
            hero(ctx, el, item, h, gap_below.get(Step::Third), sizes, lines),
        )
    } else {
        let h = M.hero_strip_height;
        Block::new(h, 0.0, 0.0, hero_byline(ctx, el, item, 0.0, h, true))
    };
    let r = roster(
        ctx,
        el,
        items.iter().map(|item| ink(ctx, item)),
        Some(pointer),
        places,
        M.per_row as usize,
        ctx.pad_x,
    );
    let blocks = alloc::vec![head, r];
    let Some(t) = title else {
        return place(ctx, blocks).0;
    };
    // The caption stands at the top whatever the count (round 9); hero and roster are centred
    // in the room below it.
    let top = ctx.pad_y + ctx.shift;
    let cap = caption(ctx, el, t);
    let free = top + cap.h + cap.below;
    let bottom = ctx.size.h - ctx.pad_y + ctx.shift;
    let h = total(&blocks);
    let at = free + ((bottom - free - h) / 2.0).max(0.0);
    let dy = at - ((ctx.size.h - h) / 2.0 + ctx.shift);
    let mut out: Vec<Keyed> = cap
        .draws
        .into_iter()
        .map(|mut d| {
            d.draw.shift(0.0, top);
            d
        })
        .collect();
    out.extend(place(ctx, blocks).0.into_iter().map(|mut d| {
        d.draw.shift(0.0, dy);
        d
    }));
    out
}

/// The caption over the hero (the shelf's "Shelf"): one line in the label's type and the dim
/// ink, centred, at the pane's top padding; the hero keeps `titleGap` below it.
fn caption(ctx: &Ctx, el: u8, title: &str) -> Block {
    let w = ctx.size.w - 2.0 * ctx.pad_x;
    let run = Run::new(
        type_scale::LABEL,
        type_scale::LABEL.first(ctx.step, 15.0),
        ctx.color(ColorRole::Dim),
        Str::plain(title),
    );
    let run = ctx.fit(&run, w);
    let lh = run.line_box();
    let draw = Keyed {
        key: key(el, Part::Title),
        draw: ctx.line(&run, ctx.pad_x, 0.0, w, lh, 0.5),
    };
    Block::new(lh, 0.0, M.title_gap, alloc::vec![draw])
}

// --- a column of a horizontal stack ---------------------------------------------------------

/// How many roster cells a row has in a column (a pane taller than wide that a row of six
/// does not fit): as many as fit beside each other (the last cell's trailing gap may reach
/// into the padding), at least one. None for any other pane.
pub(crate) fn column_cols(ctx: &Ctx) -> Option<usize> {
    column_cols_in(ctx.size.w, ctx.size.h)
}

pub(crate) fn column_cols_in(w: f32, h: f32) -> Option<usize> {
    let inner = w - 2.0 * crate::tokens::profile::PADDING_X;
    let cols = (floor((inner + M.column - M.icon) / M.column) as usize).max(1);
    (w < h && cols < M.per_row as usize).then_some(cols)
}

/// Whether a grid of `n` items draws a time in a pane of `w` × `h`: only the hero's byline does
/// (the roster form; the half's strip may show the headline there instead). The text rows, the
/// count line and a column draw none, so the pointed item's time ticks nothing there.
pub(crate) fn draws_time(n: usize, roster: bool, w: f32, h: f32) -> bool {
    if column_cols_in(w, h).is_some() {
        return false;
    }
    let step = Step::for_size(w, h);
    match crate::tokens::drop_form("Entities", step) {
        Some(Form::Roster) => roster || n > M.text_up_to.get(step) as usize,
        // A grid of one in the count line's place is drawn as the agent's own widget (#316).
        Some(_) => n == 1 && !roster,
        None => false,
    }
}

/// A grid in a column: no room for a hero or for words, so the roster alone, `cols` to a row,
/// centred, in as many rows as the column holds, "+N" in the last place; no bar (nothing is
/// pointed at outside full screen).
fn column_roster(ctx: &Ctx, el: u8, items: &[EntityItem], cols: usize) -> Vec<Keyed> {
    let inner_h = ctx.size.h - 2.0 * ctx.pad_y;
    let rows = floor((inner_h - M.icon) / M.column).max(0.0) as usize + 1;
    let inner_w = ctx.size.w - 2.0 * ctx.pad_x;
    let x0 = ctx.pad_x + (inner_w - cols as f32 * M.column) / 2.0;
    let r = roster(
        ctx,
        el,
        items.iter().map(|item| ink(ctx, item)),
        None,
        rows * cols,
        cols,
        x0,
    );
    place(ctx, alloc::vec![r]).0
}

// --- below a half: the count ---------------------------------------------------------------

fn count(
    ctx: &Ctx,
    el: u8,
    items: &[EntityItem],
    title: Option<&str>,
    total: Option<GridCount>,
) -> Vec<Keyed> {
    // What the grid stands for: the hub's count (#316's review: its shared cap may send fewer
    // items than the project has), else the items.
    let n = total.map_or(items.len(), |c| c.n as usize);
    let x = ctx.pad_x;
    let w = ctx.size.w - 2.0 * ctx.pad_x;
    let isz = metrics::ICON.size;
    let y = (ctx.size.h - isz) / 2.0 + ctx.shift;
    let text = ctx.color(ColorRole::Text);
    let bg = ctx.color(ColorRole::Background);
    let g = kind_glyph(ctx.kind, isz);
    let mut out = alloc::vec![Keyed {
        key: key(BYLINE, Part::Icon),
        draw: Draw::Glyph {
            glyph: g,
            x,
            y,
            w: isz,
            h: isz,
            colors: glyph_colors(g, &[("body", text), ("cut", bg)]),
        },
    }];
    // The states that matter, in the order of attention: asks, failed, done.
    let accent = ctx.color(ColorRole::Accent);
    let on_accent = ctx.color(ColorRole::OnAccent);
    let states: [(Badge, Color, Color); 3] = [
        (Badge::Question, accent, on_accent),
        (Badge::Cross, accent, on_accent),
        (Badge::Check, text, bg),
    ];
    let mut pairs = Vec::new();
    for (b, fill, ink) in states {
        let k = match (total, b) {
            (Some(c), Badge::Question) => c.question as usize,
            (Some(c), Badge::Cross) => c.cross as usize,
            (Some(c), Badge::Check) => c.check as usize,
            _ => items.iter().filter(|i| badge_of(i) == Some(b)).count(),
        };
        if k > 0 {
            let r = Run::new(
                type_scale::HEADLINE_SMALL,
                M.count_number,
                text,
                Str::plain(&format!("{k}")),
            );
            pairs.push((b, fill, ink, r));
        }
    }
    let ring = M.count_badge * 6.0 / 48.0;
    let pair_w = |r: &Run| M.count_badge + ring + M.count_pair_gap + ctx.width(r);
    let all: f32 = pairs.iter().map(|p| pair_w(&p.3)).sum::<f32>()
        + pairs.len().saturating_sub(1) as f32 * M.count_gap;
    let mut px = x + w - all;
    for (i, (b, fill, ink, r)) in pairs.iter().enumerate() {
        let i = i as u8;
        out.push(badge_draw(
            ctx,
            key(el, Part::CountBadge(i)),
            *b,
            *fill,
            *ink,
            M.count_badge,
            px,
            y + (isz - M.count_badge) / 2.0,
        ));
        let nx = px + M.count_badge + ring + M.count_pair_gap;
        let lh = r.line_box();
        let nw = ctx.width(r);
        out.push(Keyed {
            key: key(el, Part::CountNumber(i)),
            draw: ctx.line(r, nx, y + (isz - lh) / 2.0, nw + 1.0, lh, 0.0),
        });
        px = nx + nw + M.count_gap;
    }
    let nx = x + isz + metrics::ICON.gap;
    let room = x + w - all - if pairs.is_empty() { 0.0 } else { M.count_gap } - nx;
    let words = Run::new(
        type_scale::LABEL,
        type_scale::LABEL.first(ctx.step, 15.0),
        text,
        Str::plain(&count_words(ctx.kind, n)),
    );
    let name = match title {
        // "openshrimp 2" (#316): which grid first, cut to make room, the number never cut.
        Some(t) => titled_count(ctx, &words, t, n, room),
        // "6 agents"; where that does not fit beside the badges, the number alone, then cut.
        None if ctx.width(&words) <= room => words,
        None => ctx.fit(&words.with(Str::plain(&format!("{n}"))), room),
    };
    let lh = name.line_box();
    out.push(Keyed {
        key: key(el, Part::Count),
        draw: ctx.line(
            &name,
            nx,
            y + (isz - lh) / 2.0,
            ctx.width(&name) + 1.0,
            lh,
            0.0,
        ),
    });
    out
}
