//! The three buttons on a device's top edge: one table from the physical button to what it
//! does, for navigating and for answering alike.
//!
//! | Physical (from the front) | C6 board pin | Protocol name | Navigates                | Answers           |
//! | ------------------------- | ------------ | ------------- | ------------------------ | ----------------- |
//! | left                      | BOOT         | `top`         | up: the pane above       | held: the first option  |
//! | middle                    | PWR          | `middle`      | select / back; held: the control centre (`press`) | nothing |
//! | right                     | KEY          | `bottom`      | down: the pane below     | held: the second option |
//!
//! The simulator draws the same three buttons left to right (`packages/lab/src/sim/Device.tsx`:
//! up, select, down). The first board playtest (#58) confirmed the pins: the left button is
//! BOOT, and with an ask it chose the first option.
//!
//! The names go to the hub as they are, in every state. From an even split (nothing open in a
//! stack) the hub's OS opens the first pane on `bottom` and the last on `top`, so one button steps
//! through every pane (the user's rule, 2026-12-11; #60's opposite rule made each button toggle
//! the pane at its own end). The rule lives in the hub's OS alone: the device never swaps names.

/// A button as it sits on the case, seen from the front (screen towards you).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Physical {
    Left,
    Middle,
    Right,
}

/// A button by what it does, as the protocol names it (`button` events).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Button {
    /// Up, the pane above, the first option.
    Top,
    /// Select, back; held: the device's control centre, then power off (`press`).
    Middle,
    /// Down, the pane below, the second option.
    Bottom,
}

/// One row of the table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Row {
    pub physical: Physical,
    /// The C6 board's name for it (silkscreen), as `button: <pin> down` logs it.
    pub pin: &'static str,
    pub button: Button,
}

/// The table, left to right.
pub const TABLE: [Row; 3] = [
    Row {
        physical: Physical::Left,
        pin: "boot",
        button: Button::Top,
    },
    Row {
        physical: Physical::Middle,
        pin: "pwr",
        button: Button::Middle,
    },
    Row {
        physical: Physical::Right,
        pin: "key",
        button: Button::Bottom,
    },
];

impl Physical {
    pub fn button(self) -> Button {
        TABLE.iter().find(|r| r.physical == self).unwrap().button
    }

    pub fn name(self) -> &'static str {
        match self {
            Physical::Left => "left",
            Physical::Middle => "middle",
            Physical::Right => "right",
        }
    }
}

impl Button {
    pub fn name(self) -> &'static str {
        match self {
            Button::Top => "top",
            Button::Middle => "middle",
            Button::Bottom => "bottom",
        }
    }

    pub fn physical(self) -> Physical {
        TABLE.iter().find(|r| r.button == self).unwrap().physical
    }

    /// From a serial command: the protocol name (`top`), the place on the case (`left`), what
    /// it does (`up`) or the board's pin (`boot`).
    pub fn parse(s: &str) -> Option<Button> {
        let by_place = |p: Physical| Some(p.button());
        match s {
            "top" | "up" => Some(Button::Top),
            "middle" | "select" => Some(Button::Middle),
            "bottom" | "down" => Some(Button::Bottom),
            "left" => by_place(Physical::Left),
            "right" => by_place(Physical::Right),
            _ => TABLE.iter().find(|r| r.pin == s).map(|r| r.button),
        }
    }

    /// Which option of a Choice this button picks (the first is the upper or the left one on
    /// screen, `input::button_choice`); None for middle.
    pub fn option(self) -> Option<usize> {
        match self {
            Button::Top => Some(0),
            Button::Middle => None,
            Button::Bottom => Some(1),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn left_is_up_and_the_first_option_right_is_down_and_the_second() {
        assert_eq!(Physical::Left.button(), Button::Top);
        assert_eq!(Physical::Middle.button(), Button::Middle);
        assert_eq!(Physical::Right.button(), Button::Bottom);
        assert_eq!(Physical::Left.button().option(), Some(0));
        assert_eq!(Physical::Right.button().option(), Some(1));
        assert_eq!(Button::Middle.option(), None);
        // Left to right, as the simulator draws them.
        let names: alloc::vec::Vec<_> = TABLE.iter().map(|r| r.button.name()).collect();
        assert_eq!(names, ["top", "middle", "bottom"]);
        for r in TABLE {
            assert_eq!(r.button.physical(), r.physical);
        }
    }

    #[test]
    fn serial_names() {
        for (s, b) in [
            ("top", Button::Top),
            ("up", Button::Top),
            ("left", Button::Top),
            ("boot", Button::Top),
            ("middle", Button::Middle),
            ("select", Button::Middle),
            ("pwr", Button::Middle),
            ("bottom", Button::Bottom),
            ("down", Button::Bottom),
            ("right", Button::Bottom),
            ("key", Button::Bottom),
        ] {
            assert_eq!(Button::parse(s), Some(b), "{s}");
        }
        assert_eq!(Button::parse("centre"), None);
    }
}
