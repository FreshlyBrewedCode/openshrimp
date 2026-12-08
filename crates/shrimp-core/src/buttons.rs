//! The three buttons on a device's top edge: one table from the physical button to what it
//! does, for navigating and for answering alike.
//!
//! | Physical (from the front) | C6 board pin | Protocol name | Navigates                | Answers           |
//! | ------------------------- | ------------ | ------------- | ------------------------ | ----------------- |
//! | left                      | BOOT         | `top`         | up: the pane above       | the first option  |
//! | middle                    | PWR          | `middle`      | select / back; long: dismiss a notice | nothing |
//! | right                     | KEY          | `bottom`      | down: the pane below     | the second option |
//!
//! The simulator draws the same three buttons left to right (`packages/lab/src/sim/Device.tsx`:
//! up, select, down). The first board playtest (#58) confirmed the pins: the left button is
//! BOOT, and with an ask it chose the first option.
//!
//! **One place where the hub's OS reads `top` differently:** with nothing open in a stack of
//! equal panes, its `top` opens the *last* pane and `bottom` the *first* (the design README's
//! table, `packages/os/src/reduce.ts`: "up" enters the stack from below). On the board that
//! reads as mirrored: the left button expanded the bottom pane. Until the OS changes, the device
//! sends the other name in exactly that state ([`to_hub`]), so the left button opens the pane
//! above (the first) and the right one the pane below (the last), as everywhere else.

use crate::protocol::{Layout, Scene};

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
    /// Select, back; long: dismiss a notice.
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

    fn other(self) -> Button {
        match self {
            Button::Top => Button::Bottom,
            Button::Middle => Button::Middle,
            Button::Bottom => Button::Top,
        }
    }
}

/// The name the hub gets for a short press of `b` while `scene` is on screen. The same button,
/// except in a stack of equal panes with nothing open (layout `stack`, two or more panes, no
/// peek), where the hub's OS opens the last pane on `top`: there the device sends the other
/// name, so up opens the first pane and down the last (see the module's note).
pub fn to_hub(b: Button, scene: Option<&Scene>) -> Button {
    match scene {
        Some(s) if s.layout == Layout::Stack && s.panes.len() >= 2 && s.peek.is_none() => b.other(),
        _ => b,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::format;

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

    fn scene(layout: &str, n: usize, open: Option<usize>, peek: bool) -> Scene {
        let panes: alloc::vec::Vec<_> = (0..n)
            .map(|i| {
                format!(
                    r#"{{"widget":"w{i}","size":"half","length":119,"surface":"black"{}}}"#,
                    if open == Some(i) {
                        r#","open":true"#
                    } else {
                        ""
                    }
                )
            })
            .collect();
        let peek = if peek {
            r#","peek":{"widget":"p","edge":"bottom","size":"strip","length":34,"surface":"white"}"#
        } else {
            ""
        };
        Scene::parse(&format!(
            r#"{{"profile":"square-240","layout":"{layout}","direction":"vertical","panes":[{}]{peek}}}"#,
            panes.join(",")
        ))
        .unwrap()
    }

    #[test]
    fn an_even_split_takes_up_as_the_first_pane() {
        // Nothing open in a split: the hub opens the last pane on `top`, so the device sends
        // `bottom` for up (and `top` for down).
        let split = scene("stack", 2, None, false);
        assert_eq!(to_hub(Button::Top, Some(&split)), Button::Bottom);
        assert_eq!(to_hub(Button::Bottom, Some(&split)), Button::Top);
        assert_eq!(to_hub(Button::Middle, Some(&split)), Button::Middle);
        // Everywhere else the names go as they are: a pane open (accordion), focus, a peek, a
        // single pane, no scene.
        for s in [
            scene("accordion", 3, Some(1), false),
            scene("focus", 1, None, false),
            scene("focus", 1, None, true),
            scene("stack", 1, None, false),
        ] {
            for b in [Button::Top, Button::Middle, Button::Bottom] {
                assert_eq!(to_hub(b, Some(&s)), b, "{:?} {b:?}", s.layout);
            }
        }
        assert_eq!(to_hub(Button::Top, None), Button::Top);
    }
}
