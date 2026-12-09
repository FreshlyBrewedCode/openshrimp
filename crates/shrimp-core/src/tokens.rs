//! The design tokens, generated at build time from `packages/schema/tokens.json` and
//! `glyphs.json` (see `build.rs`). Every size, colour, gap and drop rule the core uses comes from
//! here, so a change to the tokens (design round 5) needs no change to Rust code unless a token
//! the code reads is renamed or removed, which then fails to compile.

/// A colour, `0xRRGGBB`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Color(pub u32);

impl Color {
    pub const fn r(self) -> u8 {
        (self.0 >> 16) as u8
    }
    pub const fn g(self) -> u8 {
        (self.0 >> 8) as u8
    }
    pub const fn b(self) -> u8 {
        self.0 as u8
    }
    /// The two colours mixed in sRGB at `t` (0: `self`, 1: `other`), as the lab mixes them.
    pub fn mix(self, other: Color, t: f32) -> Color {
        if t <= 0.0 || self == other {
            return self;
        }
        if t >= 1.0 {
            return other;
        }
        let ch = |a: u8, b: u8| -> u32 {
            let v = a as f32 + (b as f32 - a as f32) * t;
            crate::num::round(v).clamp(0.0, 255.0) as u32
        };
        Color(
            (ch(self.r(), other.r()) << 16)
                | (ch(self.g(), other.g()) << 8)
                | ch(self.b(), other.b()),
        )
    }
}

/// A token that varies by pane step; None where the tokens leave it unset.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PerStep(pub [Option<f32>; STEP_COUNT]);

impl PerStep {
    /// The value at `step`, if set.
    pub const fn at(&self, step: Step) -> Option<f32> {
        self.0[step as usize]
    }
    /// The value at `step`, or 0 where it is unset (the layout only asks where it is set).
    pub fn get(&self, step: Step) -> f32 {
        self.at(step).unwrap_or(0.0)
    }
}

/// A list token that varies by pane step (e.g. a headline's lines per size); empty where unset.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PerStepList(pub [&'static [f32]; STEP_COUNT]);

impl PerStepList {
    /// The list at `step` (empty where the tokens leave it unset).
    pub const fn get(&self, step: Step) -> &'static [f32] {
        self.0[step as usize]
    }
}

/// A text role of the type scale.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TypeStyle {
    pub weight: u16,
    /// In em.
    pub letter_spacing: f32,
    /// Line box height as a multiple of the size.
    pub line_height: f32,
    pub uppercase: bool,
    /// Candidate sizes per step, largest first (empty where the role has none).
    pub sizes: [&'static [f32]; STEP_COUNT],
}

impl TypeStyle {
    pub const fn sizes(&self, step: Step) -> &'static [f32] {
        self.sizes[step as usize]
    }
    /// The first (largest) size at a step, or `or` where there is none.
    pub fn first(&self, step: Step, or: f32) -> f32 {
        self.sizes(step).first().copied().unwrap_or(or)
    }
    /// The line box of this role at `size`, rounded to whole design units as the lab does.
    pub fn line_box(&self, size: f32) -> f32 {
        crate::num::round(size * self.line_height)
    }
}

include!(concat!(env!("OUT_DIR"), "/tokens.rs"));
include!(concat!(env!("OUT_DIR"), "/glyphs.rs"));

pub use profile::metrics;
pub use profile::type_scale;
pub use profile::{drop_form, Form};

impl Step {
    /// The step whose rules apply to a pane of this size (design units): the largest step not
    /// larger than it, the strip below that. The gaps of a full stack count towards the pane,
    /// so four equal panes (58.5 units each) are quarters. Columns go by their width.
    pub fn for_size(w: f32, h: f32) -> Step {
        let s = w.min(h) + profile::PANE_GAP * (profile::STACK_MAX_EQUAL_PANES as f32 - 1.0);
        for step in Step::ALL {
            if s >= step.size() {
                return step;
            }
        }
        Step::ALL[STEP_COUNT - 1]
    }
}
