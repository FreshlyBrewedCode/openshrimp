//! Text for the layout: runs, measuring, word wrap and cutting with an ellipsis.
//!
//! A text is a list of pieces. A ticking time is a piece with a **sizing** form (its widest
//! form, `TimeText::widest`): every decision (which size, whether it fits, where to cut) is
//! made on the sizing forms, drawn with tabular digits, so the layout of a ticking value is the
//! same every second. The drawn text is the shown form.

use alloc::string::String;
use alloc::vec::Vec;

use super::{Ctx, Draw, TextLine};
use crate::font::TextStyle;
use crate::time::Ms;
use crate::tokens::{Color, TypeStyle};
use crate::widget::Text;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PieceKind {
    Text,
    Sep,
    Time,
}

#[derive(Clone, Debug, PartialEq)]
struct Piece {
    kind: PieceKind,
    shown: String,
    sizing: Option<String>,
}

/// A text as the layout handles it (see the module).
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Str {
    pieces: Vec<Piece>,
}

const SEP: &str = " · ";
const ELLIPSIS: char = '…';

impl Str {
    pub fn plain(s: &str) -> Str {
        Str {
            pieces: alloc::vec![Piece {
                kind: PieceKind::Text,
                shown: s.into(),
                sizing: None,
            }],
        }
    }

    pub fn of(t: &Text, now: Ms) -> Str {
        Str::parts(core::slice::from_ref(t), now)
    }

    /// Parts joined with " · " (a Detail).
    pub fn parts(parts: &[Text], now: Ms) -> Str {
        let mut pieces = Vec::new();
        for (i, p) in parts.iter().enumerate() {
            if i > 0 {
                pieces.push(Piece {
                    kind: PieceKind::Sep,
                    shown: SEP.into(),
                    sizing: None,
                });
            }
            pieces.push(match p {
                Text::Plain(s) => Piece {
                    kind: PieceKind::Text,
                    shown: s.clone(),
                    sizing: None,
                },
                Text::Time(t) => Piece {
                    kind: PieceKind::Time,
                    shown: t.text(now),
                    sizing: Some(t.widest(now)),
                },
            });
        }
        Str { pieces }
    }

    /// The text as drawn.
    pub fn shown(&self) -> String {
        self.pieces.iter().map(|p| p.shown.as_str()).collect()
    }

    /// The text as measured: ticking pieces in their widest form.
    pub fn sizing(&self) -> String {
        self.pieces
            .iter()
            .map(|p| p.sizing.as_deref().unwrap_or(&p.shown))
            .collect()
    }

    /// Whether a piece ticks (then digits are tabular).
    pub fn ticks(&self) -> bool {
        self.pieces.iter().any(|p| p.kind == PieceKind::Time)
    }

    pub fn is_empty(&self) -> bool {
        self.pieces.iter().all(|p| p.shown.is_empty())
    }

    fn map(&self, f: impl Fn(&str) -> String) -> Str {
        Str {
            pieces: self
                .pieces
                .iter()
                .map(|p| Piece {
                    kind: p.kind,
                    shown: f(&p.shown),
                    sizing: p.sizing.as_deref().map(&f),
                })
                .collect(),
        }
    }

    /// The words of a one-piece text, each with its sizing form.
    fn words(&self) -> Vec<Str> {
        let shown = self.shown();
        let sizing = self.sizing();
        let a: Vec<&str> = shown.split_whitespace().collect();
        let b: Vec<&str> = sizing.split_whitespace().collect();
        let ticks = self.ticks();
        a.iter()
            .enumerate()
            .map(|(i, w)| Str {
                pieces: alloc::vec![Piece {
                    kind: if ticks {
                        PieceKind::Time
                    } else {
                        PieceKind::Text
                    },
                    shown: (*w).into(),
                    sizing: if ticks && a.len() == b.len() {
                        Some(b[i].into())
                    } else {
                        None
                    },
                }],
            })
            .collect()
    }

    fn join_word(&self, word: &Str) -> Str {
        let mut out = self.clone();
        if out.pieces.is_empty() {
            return word.clone();
        }
        let last = out.pieces.last_mut().unwrap();
        let w = &word.pieces[0];
        last.shown.push(' ');
        last.shown.push_str(&w.shown);
        if let Some(s) = &mut last.sizing {
            s.push(' ');
            s.push_str(w.sizing.as_deref().unwrap_or(&w.shown));
        }
        if last.kind != PieceKind::Time {
            last.kind = w.kind;
        }
        out
    }
}

/// A run of text in one style.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Run {
    pub text: Str,
    pub size: f32,
    pub style: TypeStyle,
    pub color: Color,
}

impl Run {
    pub fn new(style: TypeStyle, size: f32, color: Color, text: Str) -> Run {
        let text = if style.uppercase {
            text.map(|s| s.to_uppercase())
        } else {
            text
        };
        Run {
            text,
            size,
            style,
            color,
        }
    }

    pub fn with(&self, text: Str) -> Run {
        Run {
            text,
            ..self.clone()
        }
    }

    fn text_style(&self) -> TextStyle {
        TextStyle {
            size: self.size,
            weight: self.style.weight,
            letter_spacing: self.style.letter_spacing,
            tabular: self.text.ticks(),
        }
    }

    pub fn line_box(&self) -> f32 {
        self.style.line_box(self.size)
    }
}

impl Ctx<'_> {
    /// The width the layout decides with (ticking pieces at their widest).
    pub fn width(&self, r: &Run) -> f32 {
        self.measure.width(&r.text.sizing(), &r.text_style())
    }

    /// The width of the text as drawn.
    pub fn shown_width(&self, r: &Run) -> f32 {
        self.measure.width(&r.text.shown(), &r.text_style())
    }

    /// Greedy word wrap of a one-piece text; None when a word is wider than the line or it
    /// needs more than `max_lines` lines.
    pub fn wrap(&self, proto: &Run, max_w: f32, max_lines: usize) -> Option<Vec<Str>> {
        let mut lines: Vec<Str> = Vec::new();
        let mut line: Option<Str> = None;
        for word in proto.text.words() {
            let next = match &line {
                Some(l) => l.join_word(&word),
                None => word.clone(),
            };
            if self.width(&proto.with(next.clone())) <= max_w {
                line = Some(next);
                continue;
            }
            lines.push(line.take()?);
            if self.width(&proto.with(word.clone())) > max_w {
                return None;
            }
            line = Some(word);
        }
        if let Some(l) = line {
            lines.push(l);
        }
        (lines.len() <= max_lines).then_some(lines)
    }

    /// Shortens a text with an ellipsis until it fits. A text with a ticking piece is cut in
    /// its words before the time, never in the time (#26); else from its end, as the lab does.
    pub fn fit(&self, r: &Run, max_w: f32) -> Run {
        if self.width(r) <= max_w {
            return r.clone();
        }
        if r.text.ticks() {
            if let Some(cut) = self.fit_before_time(r, max_w) {
                return cut;
            }
        }
        let full: Vec<char> = r.text.shown().chars().collect();
        let mut n = full.len();
        let plain = |n: usize| -> Run {
            let mut t: String = full[..n].iter().collect();
            t.push(ELLIPSIS);
            r.with(Str::plain(&t))
        };
        while n > 1 && self.width(&plain(n)) > max_w {
            n -= 1;
        }
        let mut t: String = full[..n].iter().collect::<String>().trim_end().into();
        t.push(ELLIPSIS);
        Run {
            text: Str::plain(&t),
            ..r.clone()
        }
    }

    fn fit_before_time(&self, r: &Run, max_w: f32) -> Option<Run> {
        let mut text = r.text.clone();
        loop {
            // The last text piece is cut first: the one nearest the time.
            let i = text
                .pieces
                .iter()
                .rposition(|p| p.kind == PieceKind::Text)?;
            let piece = &mut text.pieces[i];
            let mut chars: Vec<char> = piece.shown.chars().collect();
            if chars.last() == Some(&ELLIPSIS) {
                chars.pop();
            }
            chars.pop();
            let kept: String = chars.iter().collect::<String>().trim_end().into();
            if kept.is_empty() {
                // Nothing left of it: the piece and its separator go.
                text.pieces.remove(i);
                if i < text.pieces.len() && text.pieces[i].kind == PieceKind::Sep {
                    text.pieces.remove(i);
                } else if i > 0 && text.pieces[i - 1].kind == PieceKind::Sep {
                    text.pieces.remove(i - 1);
                }
            } else {
                piece.shown = kept;
                piece.shown.push(ELLIPSIS);
            }
            let run = r.with(text.clone());
            if self.width(&run) <= max_w {
                return Some(run);
            }
        }
    }

    /// One line of a run in a box: `align` 0 left, 0.5 centre, 1 right.
    pub fn line(&self, r: &Run, box_x: f32, y: f32, box_w: f32, lh: f32, align: f32) -> Draw {
        let w = self.shown_width(r);
        Draw::Text(TextLine {
            x: box_x + (box_w - w) * align,
            y,
            w,
            line_height: lh,
            size: r.size,
            weight: r.style.weight,
            letter_spacing: r.style.letter_spacing,
            tabular: r.text.ticks(),
            color: r.color,
            text: r.text.shown(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::font::{EstimateMeasure, FontMeasure, Measure};
    use crate::layout::{Corners, Size};
    use crate::time::{TimeFormat, TimeText};
    use crate::tokens::{type_scale, Step, Surface};

    fn ctx(m: &dyn Measure) -> Ctx<'_> {
        Ctx {
            step: Step::Full,
            size: Size { w: 240.0, h: 240.0 },
            corners: Corners::default(),
            colors: Surface::Black.colors(),
            measure: m,
            now: 0,
            pad_x: 30.0,
            pad_y: 30.0,
            shift: 0.0,
        }
    }

    fn run(t: Str) -> Run {
        Run::new(type_scale::DETAIL, 16.0, Color(0), t)
    }

    #[test]
    fn cuts_with_an_ellipsis_like_the_lab() {
        let m = EstimateMeasure;
        let c = ctx(&m);
        let r = c.fit(&run(Str::plain("Waiting for the migration")), 100.0);
        assert!(r.text.shown().ends_with('…'));
        assert!(c.width(&r) <= 100.0);
        let whole = c.fit(&run(Str::plain("short")), 100.0);
        assert_eq!(whole.text.shown(), "short");
    }

    #[test]
    fn a_detail_is_cut_before_its_time_and_the_cut_does_not_tick() {
        let m = FontMeasure;
        let c = ctx(&m);
        let t = Text::Time(TimeText::Elapsed {
            since: 0,
            format: TimeFormat::Short,
        });
        let parts = [
            Text::Plain("Bash".into()),
            Text::Plain("git push origin".into()),
            t,
        ];
        let max = 150.0;
        let mut seen = alloc::collections::BTreeSet::new();
        for s in 200..260 {
            let r = c.fit(&run(Str::parts(&parts, s * 1000)), max);
            let shown = r.text.shown();
            assert!(shown.ends_with('s'), "the time stays whole: {shown}");
            assert!(c.width(&r) <= max);
            let cut: String = shown.rsplit_once(" · ").unwrap().0.into();
            seen.insert(cut);
        }
        // Every second of the minute is cut the same way.
        assert_eq!(seen.len(), 1, "{seen:?}");
        assert!(seen.iter().next().unwrap().contains('…'));
    }

    #[test]
    fn wraps_words_and_refuses_what_does_not_fit() {
        let m = EstimateMeasure;
        let c = ctx(&m);
        let r = Run::new(
            type_scale::VALUE,
            28.0,
            Color(0),
            Str::plain("Run the migration on staging?"),
        );
        let lines = c.wrap(&r, 180.0, 3).unwrap();
        assert!(lines.len() > 1);
        assert!(c.wrap(&r, 180.0, 1).is_none());
        assert!(c
            .wrap(&r.with(Str::plain("Unbelievably")), 20.0, 3)
            .is_none());
    }
}
