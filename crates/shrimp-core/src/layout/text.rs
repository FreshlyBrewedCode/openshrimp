//! Text for the layout: runs, measuring, word wrap and cutting with an ellipsis.
//!
//! A text is a list of pieces. A ticking time is a piece that also carries its **shape**
//! (`time_shape`: `3m 5s` is `#m ##s`). Every decision (which size, whether it fits, where to
//! cut) measures the shape with each `#` at the style's widest digit, so a ticking value keeps
//! its size and its cut every second (#26), as the lab's `widest` does. The drawn text is the
//! shown form, its digits at their own widths. A time is one word (it never wraps), and a text
//! that ends with one is cut before it, the time whole (`… 3m 12s`).

use alloc::string::String;
use alloc::vec::Vec;

use super::{key, Ctx, Draw, Keyed, Part, TextLine};
use crate::font::TextStyle;
use crate::time::{time_shape, Ms};
use crate::tokens::{Color, Step, TypeStyle};
use crate::widget::Text;

#[derive(Clone, Debug, PartialEq)]
struct Piece {
    shown: String,
    /// A time's shape: `#` per digit place.
    shape: Option<String>,
}

impl Piece {
    fn plain(s: String) -> Piece {
        Piece {
            shown: s,
            shape: None,
        }
    }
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
            pieces: alloc::vec![Piece::plain(s.into())],
        }
    }

    pub fn of(t: &Text, now: Ms) -> Str {
        Str::parts(core::slice::from_ref(t), now)
    }

    /// The byline time's forms, longest first: `2m 14s`, then its first unit `2m` (the lab's
    /// `timeForms`). A ticking time's short form ticks too (measured as its shape, `#m`).
    pub fn time_forms(t: &Text, now: Ms) -> Vec<Str> {
        let full = Str::of(t, now);
        let shown = full.shown();
        let mut out = alloc::vec![full];
        if let Some(short) = short_time(&shown) {
            out.push(Str {
                pieces: alloc::vec![Piece {
                    shown: short.into(),
                    shape: matches!(t, Text::Time(_)).then(|| time_shape(short)),
                }],
            });
        }
        out
    }

    /// Parts joined with " · " (a Detail).
    pub fn parts(parts: &[Text], now: Ms) -> Str {
        let mut pieces = Vec::new();
        for (i, p) in parts.iter().enumerate() {
            if i > 0 {
                pieces.push(Piece::plain(SEP.into()));
            }
            pieces.push(match p {
                Text::Plain(s) => Piece::plain(s.clone()),
                Text::Time(t) => {
                    let shown = t.text(now);
                    Piece {
                        shape: Some(time_shape(&shown)),
                        shown,
                    }
                }
            });
        }
        Str { pieces }
    }

    /// The text as drawn.
    pub fn shown(&self) -> String {
        self.pieces.iter().map(|p| p.shown.as_str()).collect()
    }

    /// The text as measured: each time as its shape with every digit place at `digit`.
    fn sizing(&self, digit: char) -> String {
        let mut out = String::new();
        for p in &self.pieces {
            match &p.shape {
                Some(shape) => out.extend(shape.chars().map(|c| if c == '#' { digit } else { c })),
                None => out.push_str(&p.shown),
            }
        }
        out
    }

    /// Whether a piece is a time value (measured in its widest form).
    pub fn ticks(&self) -> bool {
        self.pieces.iter().any(|p| p.shape.is_some())
    }

    /// Without a character (the lab's zero-width space that keeps a cut off a trailing time).
    fn without(&self, c: char) -> Str {
        self.map(|s| s.chars().filter(|x| *x != c).collect())
    }

    pub fn is_empty(&self) -> bool {
        self.pieces.iter().all(|p| p.shown.is_empty())
    }

    fn len(&self) -> usize {
        self.pieces.iter().map(|p| p.shown.chars().count()).sum()
    }

    fn map(&self, f: impl Fn(&str) -> String) -> Str {
        Str {
            pieces: self
                .pieces
                .iter()
                .map(|p| Piece {
                    shown: f(&p.shown),
                    shape: p.shape.as_deref().map(&f),
                })
                .collect(),
        }
    }

    /// Appends a piece, merging plain text into plain text.
    fn push(&mut self, p: Piece) {
        if p.shown.is_empty() {
            return;
        }
        if p.shape.is_none() {
            if let Some(last) = self.pieces.last_mut() {
                if last.shape.is_none() {
                    last.shown.push_str(&p.shown);
                    return;
                }
            }
        }
        self.pieces.push(p);
    }

    /// The first `n` characters: whole pieces keep their kind, a time cut into becomes text
    /// (its digits measured as they are, as the lab does).
    fn prefix(&self, n: usize) -> Str {
        let mut out = Str::default();
        let mut left = n;
        for p in &self.pieces {
            if left == 0 {
                break;
            }
            let len = p.shown.chars().count();
            if len <= left {
                out.push(p.clone());
                left -= len;
            } else {
                out.push(Piece::plain(p.shown.chars().take(left).collect()));
                left = 0;
            }
        }
        out
    }

    /// Without trailing whitespace, then with an ellipsis.
    fn ellipsis(mut self) -> Str {
        while let Some(last) = self.pieces.last_mut() {
            if last.shape.is_some() {
                break;
            }
            let t = last.shown.trim_end().len();
            last.shown.truncate(t);
            if !last.shown.is_empty() {
                break;
            }
            self.pieces.pop();
        }
        self.push(Piece::plain(ELLIPSIS.into()));
        self
    }

    /// The words: plain text split at whitespace, a time one word (`3m 30s` never breaks).
    fn words(&self) -> Vec<Str> {
        let mut out = Vec::new();
        for p in &self.pieces {
            if p.shape.is_some() {
                out.push(Str {
                    pieces: alloc::vec![p.clone()],
                });
            } else {
                for w in p.shown.split_whitespace() {
                    out.push(Str::plain(w));
                }
            }
        }
        out
    }

    fn join_word(&self, word: &Str) -> Str {
        let mut out = self.clone();
        if !out.pieces.is_empty() {
            out.push(Piece::plain(" ".into()));
        }
        for p in &word.pieces {
            out.push(p.clone());
        }
        out
    }
}

/// `2m 14s` → `2m`: a time of two units, its first (`/^(\d+[a-z]+) \d+[a-z]+$/`).
fn short_time(s: &str) -> Option<&str> {
    let (a, b) = s.split_once(' ')?;
    let unit = |x: &str| {
        let d = x.find(|c: char| !c.is_ascii_digit())?;
        (d > 0 && x[d..].chars().all(|c| c.is_ascii_lowercase())).then_some(())
    };
    unit(a)?;
    unit(b)?;
    Some(a)
}

/// The zero-width space the lab appends to a line it must cut at its end.
const ZWSP: char = '\u{200B}';

/// A text fitted at a size: its lines (one run each), the size, the line box, and whether it
/// had to be cut.
pub(crate) struct Fitted {
    pub lines: Vec<Run>,
    pub size: f32,
    pub lh: f32,
    pub cut: bool,
}

/// The sizes of a type style at a step, each with its line count (`linesOf[i]`, else the last
/// one, else 1): the lab's `sized`.
pub(crate) fn sized(style: TypeStyle, step: Step, lines: &[f32]) -> Vec<(f32, usize)> {
    style
        .sizes(step)
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let n = lines.get(i).or(lines.last()).copied().unwrap_or(1.0);
            (*s, n as usize)
        })
        .collect()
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
        }
    }

    pub fn line_box(&self) -> f32 {
        self.style.line_box(self.size)
    }
}

impl Ctx<'_> {
    /// The width the layout decides with: each time in its widest form.
    pub fn width(&self, r: &Run) -> f32 {
        let digit = if r.text.ticks() {
            self.widest_digit(r)
        } else {
            '0'
        };
        self.measure.width(&r.text.sizing(digit), &r.text_style())
    }

    /// The digit with the largest advance in this run's style (proportional figures differ).
    fn widest_digit(&self, r: &Run) -> char {
        let style = r.text_style();
        let mut best = ('0', -1.0);
        for d in '0'..='9' {
            let mut buf = [0u8; 4];
            let w = self.measure.width(d.encode_utf8(&mut buf), &style);
            if w > best.1 {
                best = (d, w);
            }
        }
        best.0
    }

    /// The width of the text as drawn.
    pub fn shown_width(&self, r: &Run) -> f32 {
        self.measure.width(&r.text.shown(), &r.text_style())
    }

    /// Greedy word wrap; None when a word is wider than the line or it needs more than
    /// `max_lines` lines. A time is one word.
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

    /// Shortens a text with an ellipsis until it fits. A time at the end stays whole and the text
    /// before it is cut, keeping the separator (`Bash · git pu… · 3m 30s`, `Waiting… 3m 12s`), as
    /// long as some of that text still shows; else the text is cut from its end (the lab's
    /// `fit`).
    pub fn fit(&self, r: &Run, max_w: f32) -> Run {
        if self.width(r) <= max_w {
            return r.clone();
        }
        if let Some(cut) = self.fit_before_time(r, max_w) {
            return cut;
        }
        let mut n = r.text.len();
        while n > 1 && self.width(&r.with(r.text.prefix(n).ellipsis())) > max_w {
            n -= 1;
        }
        r.with(r.text.prefix(n).ellipsis())
    }

    fn fit_before_time(&self, r: &Run, max_w: f32) -> Option<Run> {
        let (time, before) = r.text.pieces.split_last()?;
        if time.shape.is_none() || before.is_empty() {
            return None;
        }
        let before: String = before.iter().map(|p| p.shown.as_str()).collect();
        let sep = if before.ends_with(SEP) {
            SEP
        } else if before.ends_with(' ') {
            " "
        } else {
            ""
        };
        let head: Vec<char> = before[..before.len() - sep.len()].chars().collect();
        let cut = |n: usize| -> Run {
            let mut t: String = head[..n].iter().collect::<String>().trim_end().into();
            t.push(ELLIPSIS);
            t.push_str(sep);
            let mut text = Str::plain(&t);
            text.push(time.clone());
            r.with(text)
        };
        let mut n = head.len();
        while n > 1 && self.width(&cut(n)) > max_w {
            n -= 1;
        }
        (n > 1 || self.width(&cut(n)) <= max_w).then(|| cut(n))
    }

    /// The largest of `sizes` (each with its line count) at which `text` fits whole; else the
    /// smallest, its last line cut at its end (the lab's `fitText`).
    pub fn fit_text(
        &self,
        style: TypeStyle,
        text: &Str,
        sizes: &[(f32, usize)],
        max_w: f32,
    ) -> Fitted {
        let color = self.color(crate::tokens::ColorRole::Text);
        for &(size, lines) in sizes {
            let proto = Run::new(style, size, color, text.clone());
            if let Some(got) = self.wrap(&proto, max_w, lines) {
                return Fitted {
                    lines: got.into_iter().map(|l| proto.with(l)).collect(),
                    size,
                    lh: style.line_box(size),
                    cut: false,
                };
            }
        }
        let (size, lines) = sizes.last().copied().unwrap_or((14.0, 1));
        let proto = Run::new(style, size, color, text.clone());
        let got = self.wrap_cut(&proto, max_w, lines.max(1));
        Fitted {
            lines: got
                .into_iter()
                .map(|l| proto.with(l.without(ZWSP)))
                .collect(),
            size,
            lh: style.line_box(size),
            cut: true,
        }
    }

    /// Greedy wrap into at most `max_lines`; beyond them the last line is cut with an
    /// ellipsis, and a word wider than the line is cut too (the lab's `wrapCut`).
    fn wrap_cut(&self, proto: &Run, max_w: f32, max_lines: usize) -> Vec<Str> {
        if let Some(whole) = self.wrap(proto, max_w, max_lines) {
            return whole;
        }
        let mut lines: Vec<Str> = Vec::new();
        let mut line: Option<Str> = None;
        for word in proto.text.words() {
            line = Some(match line.take() {
                None => word,
                Some(l) => {
                    let next = l.join_word(&word);
                    if self.width(&proto.with(next.clone())) <= max_w {
                        next
                    } else {
                        lines.push(l);
                        word
                    }
                }
            });
        }
        if let Some(l) = line {
            lines.push(l);
        }
        let n = lines.len();
        if n > max_lines {
            let mut last = lines[max_lines - 1].clone();
            for w in &lines[max_lines..] {
                last = last.join_word(w);
            }
            lines.truncate(max_lines);
            lines[max_lines - 1] = last;
        }
        lines
            .into_iter()
            .enumerate()
            .map(|(i, l)| {
                let r = proto.with(l.clone());
                if self.width(&r) <= max_w && (i + 1 < max_lines || n <= max_lines) {
                    return l;
                }
                // Cut at its end even when it ends in a time (the lab appends a zero-width
                // space, so `fit` sees no trailing time).
                let mut t = l;
                t.push(Piece::plain(ZWSP.into()));
                self.fit(&proto.with(t), max_w).text
            })
            .collect()
    }

    /// Text lines of one element as keyed draws: line `i` at `y + i * lh` in a box of `box_w`.
    #[allow(clippy::too_many_arguments)]
    pub fn lines(
        &self,
        el: u8,
        lines: &[Run],
        x: f32,
        y: f32,
        box_w: f32,
        lh: f32,
        align: f32,
    ) -> Vec<Keyed> {
        lines
            .iter()
            .enumerate()
            .map(|(i, r)| Keyed {
                key: key(el, Part::Line(i as u8)),
                draw: self.line(r, x, y + i as f32 * lh, box_w, lh, align),
            })
            .collect()
    }

    /// One line of a run in a box: `align` 0 left, 0.5 centre, 1 right. The text is placed by
    /// its drawn width, so a right-aligned time keeps its right edge while its digits change.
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
            color: r.color,
            text: r.text.shown(),
            align,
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
            answer: None,
            kind: Default::default(),
            badge: None,
            times: Vec::new(),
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
    fn a_time_is_measured_in_its_widest_form_and_never_wraps() {
        let m = FontMeasure;
        let c = ctx(&m);
        let t = Text::Time(TimeText::Elapsed {
            since: 0,
            format: TimeFormat::Short,
        });
        let r = |s: i64| Run::new(type_scale::VALUE, 40.0, Color(0), Str::of(&t, s * 1000));
        // 3m 11s and 3m 58s: drawn at their own widths, measured alike (`#m ##s`).
        let (a, b) = (r(191), r(238));
        assert!(c.shown_width(&a) < c.shown_width(&b));
        assert_eq!(c.width(&a), c.width(&b));
        assert!(c.width(&a) >= c.shown_width(&b));
        // Too narrow for "3m 11s" on one line: it does not break into "3m" / "11s".
        assert!(c.wrap(&a, c.width(&a) - 1.0, 3).is_none());
        assert_eq!(c.wrap(&a, c.width(&a), 1).unwrap().len(), 1);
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
