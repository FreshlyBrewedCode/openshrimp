//! The byline the OS draws on every pane: the kind icon with its state badge, the name (the
//! Label) and the time (the root's `since`): `iconDraws`, `fitByline` and `bylineDraws` in the
//! lab. The icon, the badge and the time are keyed by [`BYLINE`], so they morph across sizes.

use alloc::vec::Vec;

use super::text::{Run, Str};
use super::{key, Ctx, Draw, El, Keyed, Part, BYLINE};
use crate::tokens::{metrics, type_scale, Color, ColorRole, GlyphId};
use crate::widget::{Badge, Kind, WidgetKind};

/// A glyph's colours in the order of its roles (`GlyphId::roles`), by role name.
pub(crate) fn glyph_colors(g: GlyphId, by_role: &[(&str, Color)]) -> [Color; 3] {
    let mut out = [Color(0); 3];
    for (i, role) in g.roles().iter().enumerate().take(3) {
        if let Some((_, c)) = by_role.iter().find(|(r, _)| r == role) {
            out[i] = *c;
        }
    }
    out
}

/// The glyph of a kind icon at a size: the shrimp takes its heavier cut below `heavyBelow`.
pub(crate) fn kind_glyph(kind: WidgetKind, size: f32) -> GlyphId {
    match kind {
        WidgetKind::Agent if size < metrics::ICON.heavy_below => GlyphId::KindAgent,
        WidgetKind::Agent => GlyphId::KindAgentLarge,
        WidgetKind::Timer => GlyphId::KindTimer,
        WidgetKind::Reminder => GlyphId::KindReminder,
        WidgetKind::Mail => GlyphId::KindMail,
        WidgetKind::Battery => GlyphId::KindBattery,
        WidgetKind::Device => GlyphId::KindDevice,
        WidgetKind::App => GlyphId::KindApp,
    }
}

pub(crate) fn badge_glyph(b: Badge) -> GlyphId {
    match b {
        Badge::Check => GlyphId::BadgeCheck,
        Badge::Cross => GlyphId::BadgeCross,
        Badge::Warning => GlyphId::BadgeWarning,
        Badge::Info => GlyphId::BadgeInfo,
        Badge::Question => GlyphId::BadgeQuestion,
    }
}

/// The kind icon at (x, y) with its state badge at its lower right. The badge is ringed in the
/// surface colour and overhangs the icon's box by `Badge.right` and `Badge.below`; the large
/// icon (the full-screen outcome) takes the large badge. With a cross the icon is pale (the dim
/// colour): it did not make it. The cross's badge is the orange disc, and so is the question's
/// where the surface is not orange. All fills are opaque.
pub(crate) fn icon(ctx: &Ctx, x: f32, y: f32, large: bool) -> Vec<Keyed> {
    let size = if large {
        metrics::ICON.large
    } else {
        metrics::ICON.size
    };
    let cross = ctx.badge == Some(Badge::Cross);
    let bg = ctx.color(ColorRole::Background);
    let g = kind_glyph(ctx.kind, size);
    let body = ctx.color(if cross {
        ColorRole::Dim
    } else {
        ColorRole::Text
    });
    let mut out = alloc::vec![Keyed {
        key: key(BYLINE, Part::Icon),
        draw: Draw::Glyph {
            glyph: g,
            x,
            y,
            w: size,
            h: size,
            colors: glyph_colors(g, &[("body", body), ("cut", bg)]),
        },
    }];
    if let Some(mark) = ctx.badge {
        let m = metrics::BADGE;
        let (b, right, below) = if large {
            (m.large, m.large_right, m.large_below)
        } else {
            (m.size, m.right, m.below.get(ctx.step))
        };
        // The glyph is the badge's core (48) with its ring (6 a side) around it: 60 / 48.
        let ring = b * 6.0 / 48.0;
        let g = badge_glyph(mark);
        // The cross, and the question off the orange surface (a grid's opened item that asks,
        // #222), take the orange disc, as in the grid's roster.
        let loud = cross || (mark == Badge::Question && ctx.color(ColorRole::Accent) != bg);
        let (fill, ink) = if loud {
            (ColorRole::Accent, ColorRole::OnAccent)
        } else {
            (ColorRole::Text, ColorRole::Background)
        };
        out.push(Keyed {
            key: key(BYLINE, Part::Badge),
            draw: Draw::Glyph {
                glyph: g,
                x: x + size + right - b - ring,
                y: y + size + below - b - ring,
                w: b + 2.0 * ring,
                h: b + 2.0 * ring,
                colors: glyph_colors(
                    g,
                    &[
                        ("ring", bg),
                        ("badge", ctx.color(fill)),
                        ("ink", ctx.color(ink)),
                    ],
                ),
            },
        });
    }
    out
}

/// The name and the time as they fit beside each other.
pub(crate) struct BylineFit {
    pub name: Option<Run>,
    pub time: Option<Run>,
}

/// The name's run: the Label at its size, in the text colour.
pub(crate) fn name_run(ctx: &Ctx, label: Option<&El>) -> Option<Run> {
    match label?.kind {
        Kind::Label { text } => Some(Run::new(
            type_scale::LABEL,
            type_scale::LABEL.first(ctx.step, 15.0),
            ctx.color(ColorRole::Text),
            Str::plain(text),
        )),
        _ => None,
    }
}

/// The time's run in one of its forms, dim.
pub(crate) fn time_run(ctx: &Ctx, step: crate::tokens::Step, t: &Str) -> Run {
    Run::new(
        type_scale::TIME,
        type_scale::TIME.first(step, 14.0),
        ctx.color(ColorRole::Dim),
        t.clone(),
    )
}

/// Name and time beside each other in `room`: the time takes its short form, then drops, and
/// only then the name is cut (round 5's drop order). A ticking time is measured in its widest
/// form.
pub(crate) fn fit(ctx: &Ctx, label: Option<&El>, room: f32) -> BylineFit {
    let name = name_run(ctx, label);
    let nw = name.as_ref().map_or(0.0, |n| ctx.width(n));
    let gap = metrics::BYLINE.time_gap;
    for t in &ctx.times {
        let time = time_run(ctx, ctx.step, t);
        let need = nw + if name.is_some() { gap } else { 0.0 } + ctx.width(&time);
        if need <= room {
            return BylineFit {
                name,
                time: Some(time),
            };
        }
    }
    match name {
        Some(n) if nw > room => BylineFit {
            name: Some(ctx.fit(&n, room)),
            time: None,
        },
        name => BylineFit { name, time: None },
    }
}

/// The name's draw: left at `x`, in a box of its width.
pub(crate) fn name_draw(ctx: &Ctx, el: u8, r: &Run, x: f32, y: f32, lh: f32) -> Keyed {
    Keyed {
        key: key(el, Part::Line(0)),
        draw: ctx.line(r, x, y, ctx.width(r) + 1.0, lh, 0.0),
    }
}

/// The time's draw: right-aligned so it ends at `right - 1`.
pub(crate) fn time_draw(ctx: &Ctx, r: &Run, right: f32, y: f32, lh: f32) -> Keyed {
    let tw = ctx.width(r);
    Keyed {
        key: key(BYLINE, Part::Time),
        draw: ctx.line(r, right - tw - 1.0, y, tw + 1.0, lh, 1.0),
    }
}

/// The byline at the top of a column or a row: icon, name, time; `Byline.height` high.
pub(crate) fn draws(ctx: &Ctx, label: Option<&El>, x: f32, y: f32, w: f32) -> Vec<Keyed> {
    let icon_size = metrics::ICON.size;
    let gap = metrics::ICON.gap;
    let h = metrics::BYLINE.height;
    let f = fit(ctx, label, w - icon_size - gap);
    let mut out = icon(ctx, x, y, false);
    if let (Some(n), Some(l)) = (&f.name, label) {
        let lh = n.line_box();
        out.push(name_draw(
            ctx,
            l.index,
            n,
            x + icon_size + gap,
            y + (h - lh) / 2.0,
            lh,
        ));
    }
    if let Some(t) = &f.time {
        let lh = t.line_box();
        out.push(time_draw(ctx, t, x + w, y + (h - lh) / 2.0, lh));
    }
    out
}
