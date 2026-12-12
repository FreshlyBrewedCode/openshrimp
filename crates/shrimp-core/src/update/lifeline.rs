//! Versions and the lifeline, the device's side (ADR 0015, section 5; epic #174's task 5;
//! `packages/protocol/src/lifeline.ts`).
//!
//! - **The link** (`NK`, frame 1's version byte, the signed payload) is version 3 and frozen; the
//!   **messages** inside have their own version. The hub says its newest in its `hub` message
//!   (frame 2), before `hello`; this core speaks its own and the one before, and says the hub's
//!   in `hello` when that is its own N−1 ([`crate::protocol::hello_version`]).
//! - **A hub that announced `lifeline`** reads `hello`'s `image` and `order` (the running image's
//!   SHA-256 and order); an older hub's `hello` is strict, so it gets neither.
//! - **A hub that does not serve the device's version fully** answers `hello` with a non-fatal
//!   `version` error and a [`Lifeline`] message, never `welcome`: only the update messages travel.
//!   An image that runs there never proves itself ([`super::Proof`] needs a full `welcome`), and
//!   goes back by itself.
//! - **The screen** ([`Older`], drawn by [`crate::control::older_widget`]): "Your hub is older
//!   (0.2.0) than this shrimp (0.3.0)", with two ways out: update the hub (words only, the screen
//!   is dismissed), or go back to the hub's firmware (the question after it,
//!   [`crate::control::go_back_widget`], an explicit Yes; offered only when the hub has an image
//!   for this board, at or above the floor, that is not the one running). The Yes
//!   sends `update-request` ([`request_json`]); the hub then offers that image as the owner's
//!   command, and every check of an offer runs as ever ([`super::check_offer`]).

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use super::Running;

/// One image the hub can offer, as the `lifeline` message lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HubImage {
    pub board: String,
    /// The release it belongs to (shown, never compared).
    pub version: String,
    pub order: u32,
    pub image: [u8; 32],
}

/// The hub's `lifeline` message: its newest protocol version `v`, its oldest full one, its
/// release, and the firmware it can offer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Lifeline {
    pub v: u32,
    pub oldest: u32,
    pub hub: String,
    pub images: Vec<HubImage>,
}

/// Which side is behind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Behind {
    /// The hub speaks an older protocol than this shrimp: "Your hub is older".
    Hub,
    /// The shrimp speaks an older protocol than the hub serves: its hub updates it.
    Shrimp,
}

/// What the screen says, and whether going back is possible.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Older {
    pub behind: Behind,
    /// The hub's release, in plain characters.
    pub hub: String,
    /// This shrimp's release, in plain characters; None for an image flashed by cable (it has
    /// no release, and its hash would not fit the headline).
    pub shrimp: Option<String>,
    /// The hub's firmware for this board to go back to, when there is one at or above the
    /// floor that is not the image running.
    pub back: Option<HubImage>,
}

/// At most this many characters of a version on the screen.
pub const VERSION_CHARS: usize = 10;

/// A version for the screen: the release without its build part (after `+`), in plain
/// characters (letters, digits, `.`, `-`), at most
/// [`VERSION_CHARS`], "?" when nothing is left.
pub fn plain_version(v: &str) -> String {
    let s: String = v
        .split('+')
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
        .take(VERSION_CHARS)
        .collect();
    if s.is_empty() {
        "?".into()
    } else {
        s
    }
}

/// The screen for a `lifeline` from the device's own hub. `spoken`: the protocol version this
/// core said in `hello`; `release`: the running image's release (its kept manifest's; None for a
/// cable image); `floor`: the floor it never goes below.
pub fn older(
    l: &Lifeline,
    spoken: u32,
    board: &str,
    running: &Running,
    release: Option<&str>,
    floor: u32,
) -> Older {
    let behind = if l.v < spoken {
        Behind::Hub
    } else {
        Behind::Shrimp
    };
    let back = match behind {
        Behind::Hub => l
            .images
            .iter()
            .find(|i| i.board == board && i.order >= floor && i.image != running.sha256)
            .cloned(),
        Behind::Shrimp => None,
    };
    Older {
        behind,
        hub: plain_version(&l.hub),
        shrimp: release.filter(|r| !r.is_empty()).map(plain_version),
        back,
    }
}

impl Older {
    /// The headline.
    pub fn headline(&self) -> String {
        let shrimp = self
            .shrimp
            .as_deref()
            .map_or(String::new(), |v| format!(" ({v})"));
        match self.behind {
            Behind::Hub => format!("Your hub is older ({}) than this shrimp{shrimp}", self.hub),
            Behind::Shrimp => format!("This shrimp{shrimp} is older than your hub ({})", self.hub),
        }
    }

    /// The line under it: the way out in words (going back to the hub's firmware is the
    /// question after it, [`crate::control::go_back_widget`]).
    pub fn detail(&self) -> &'static str {
        match self.behind {
            Behind::Hub => "Update the hub",
            Behind::Shrimp => "Your hub updates it",
        }
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// `update-request`: the owner said Yes on the panel to going back to the hub's firmware.
pub fn request_json(image: &[u8; 32]) -> String {
    format!(r#"{{"t":"update-request","image":"{}"}}"#, hex(image))
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn lifeline(v: u32, images: Vec<HubImage>) -> Lifeline {
        Lifeline {
            v,
            oldest: v - 1,
            hub: "0.2.0".into(),
            images,
        }
    }

    fn image(order: u32, b: u8) -> HubImage {
        HubImage {
            board: "c6-amoled-2.16".into(),
            version: "0.2.0".into(),
            order,
            image: [b; 32],
        }
    }

    const RUNNING: Running = Running {
        order: 9,
        sha256: [0x5c; 32],
    };

    #[test]
    fn a_hub_older_than_the_shrimp_offers_its_firmware_at_or_above_the_floor() {
        let l = lifeline(3, vec![image(4, 1)]);
        let o = older(&l, 5, "c6-amoled-2.16", &RUNNING, Some("0.3.0"), 0);
        assert_eq!(o.behind, Behind::Hub);
        assert_eq!(
            o.headline(),
            "Your hub is older (0.2.0) than this shrimp (0.3.0)"
        );
        assert_eq!(o.detail(), "Update the hub");
        assert_eq!(o.back, Some(image(4, 1)));
        // Never below the floor: the way back is not offered at all.
        let o = older(&l, 5, "c6-amoled-2.16", &RUNNING, Some("0.3.0"), 5);
        assert_eq!(o.back, None);
        // Not for another board, not the image that runs, not when the hub has none.
        assert_eq!(older(&l, 5, "s3", &RUNNING, None, 0).back, None);
        let same = lifeline(3, vec![image(4, 0x5c)]);
        assert_eq!(
            older(&same, 5, "c6-amoled-2.16", &RUNNING, None, 0).back,
            None
        );
        assert_eq!(
            older(&lifeline(3, vec![]), 5, "c6-amoled-2.16", &RUNNING, None, 0).back,
            None
        );
    }

    #[test]
    fn a_cable_image_names_no_release_and_a_shrimp_behind_its_hub_waits() {
        let l = lifeline(9, vec![image(4, 1)]);
        let o = older(&l, 3, "c6-amoled-2.16", &RUNNING, None, 0);
        assert_eq!(o.behind, Behind::Shrimp);
        assert_eq!(o.headline(), "This shrimp is older than your hub (0.2.0)");
        assert_eq!(o.detail(), "Your hub updates it");
        assert_eq!(o.back, None);
        let o = older(
            &lifeline(3, vec![]),
            5,
            "c6-amoled-2.16",
            &RUNNING,
            Some(""),
            0,
        );
        assert_eq!(o.headline(), "Your hub is older (0.2.0) than this shrimp");
    }

    #[test]
    fn versions_are_kept_plain_and_short() {
        assert_eq!(plain_version("0.3.0-rc.1+build.77"), "0.3.0-rc.1");
        assert_eq!(plain_version("0.3.0-nightly.2026"), "0.3.0-nigh");
        assert_eq!(plain_version("<b>\"x\"</b>"), "bxb");
        assert_eq!(plain_version("  "), "?");
    }

    #[test]
    fn the_request_names_the_image() {
        assert_eq!(
            request_json(&[0xab; 32]),
            format!(r#"{{"t":"update-request","image":"{}"}}"#, "ab".repeat(32))
        );
    }
}
