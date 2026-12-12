//! What the device tries next, and what it shows while it is not connected (ADR 0010; #132).
//! No I/O and no cryptography: the firmware reports how each connection ended
//! ([`Plan::ended`]), and the plan answers with the next attempt, when, and the screen.
//!
//! **The migration** (the desk board: paired the old way, its key in the hub's device list, no
//! pinned hub key):
//!
//! 1. **No pin: version 2, exactly as before.** Flashing this firmware changes nothing on the
//!    wire until a hub opens a pairing window.
//! 2. **A window opens:** the hub tells its version 2 devices (`pairing {open: true}`); the
//!    device leaves version 2 and asks to pair (`NX`) a few times ([`ASKED_PROBES`]). No
//!    answer (another shrimp holds the window, or it closed): back to version 2, and notices
//!    are ignored for [`QUIET_MS`].
//! 3. **Paired:** the pin is stored (`store`), and from then on the device connects with `NK`
//!    only. Three wrong codes in a row: back to version 2 ([`MAX_FAILURES`]).
//! 4. **Pinned, the hub cannot prove its key** (no frame 2, or one that does not verify):
//!    "Can't verify the hub", and it keeps trying `NK`. **It never falls back to clear text:**
//!    that would undo the pin. A hub that answers in clear text is "Hub too old", the same
//!    way. Only forgetting the hub (the serial command `forget-hub`, or KEY held at boot)
//!    goes back to step 1.
//! 5. **The hub removed the device** (`not-paired` over a verified `NK` link): the pin goes, and
//!    the device looks for a window.
//!
//! A device whose version 2 sign-in is refused (its key is not in the hub's list) **looks**:
//! it asks to pair every [`LOOKING_MS`] (calmer after a minute), and tries version 2 again
//! every [`PLAIN_EVERY`] asks, so a key added by hand still gets in.

/// What a connection asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Attempt {
    /// Version 2: the hub's `challenge`, a signed `hello`, clear text (`/device`).
    Plain,
    /// Version 3 to the pinned hub: `NK`, then a `hello` signed over `h` (`/device?v=3`).
    Connect,
    /// Version 3, ask to pair: `NX`, the code (`/device?v=3`).
    Pair,
}

/// How a connection ended (or why it never started).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ending {
    /// The socket never opened (no hub at the address), or a live link dropped.
    Lost,
    /// Version 2: the hub refused the sign-in with a fatal `error` (or, pinned, version 3 did
    /// with another code than `not-paired`).
    Refused,
    /// `NK`: the socket opened but no frame 2 came, or frame 2 did not verify, or it named
    /// another hub id: the hub could not prove it holds the pinned key.
    CantVerify,
    /// Version 3 asked, a text frame came back: a hub from before version 3.
    TooOld,
    /// `not-paired` over a verified `NK` link: the hub removed this device.
    Removed,
    /// `NX`: no frame 2 (no window open, or another shrimp holds it).
    NoWindow,
    /// `NX`: the code was shown, then the link ended without an outcome (the window closed,
    /// the person gave up, a step timed out).
    Dropped,
    /// `NX`: a wrong code (`pake-fail`), a hub whose mac did not check out, or a frame that did
    /// not verify after frame 2.
    Failed,
    /// `NX`: `paired`; the pin is stored.
    Paired,
}

/// What the screen says while there is no live link (beyond what the firmware shows anyway:
/// joining Wi-Fi, the hub not answering, a refusal).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shows {
    /// Nothing of the plan's own.
    Nothing,
    /// "Looking for a hub": no window open (yet).
    Looking,
    /// "Can't verify the hub": the pinned hub did not prove its key.
    CantVerify,
    /// "Hub too old": a hub without version 3 answered.
    TooOld,
    /// "Pairing failed" (wrong codes in a row so far), a new code at `until` (ms).
    Failed { failures: u8, until: i64 },
    /// "Pairing failed · press to try again": three wrong codes, waiting for a press.
    Stopped,
    /// "Paired": connecting with `NK` next.
    Paired,
}

/// The plan's answer: what to try next (None: nothing until a press), after how long (None:
/// the transport's own backoff), and what the screen says meanwhile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Next {
    pub attempt: Option<Attempt>,
    pub after_ms: Option<i64>,
    pub shows: Shows,
}

/// Asking to pair while no window is open: every 2 s at first (the person just opened one)…
pub const LOOKING_MS: i64 = 2_000;
/// … every 6 s once [`CALM_AFTER`] asks found none.
pub const LOOKING_CALM_MS: i64 = 6_000;
pub const CALM_AFTER: u32 = 30;
/// While looking, a version 2 try after this many asks (a key added by hand gets in).
pub const PLAIN_EVERY: u32 = 10;
/// A pairing link that ended without an outcome: ask again this soon (a new code).
pub const DROPPED_MS: i64 = 500;
/// After a wrong code: "Wrong code" this long (time to read it), then the new code at once
/// (ADR 0010 as amended by design round 7, #147: 2 s, not 10). The security rests on one guess
/// per code and the stop after [`MAX_FAILURES`], not on the pause.
pub const FAILURE_PAUSE_MS: i64 = crate::splash::WRONG_MS;
/// Wrong codes in a row before the device stops asking (ADR 0010: three per press).
pub const MAX_FAILURES: u8 = 3;
/// "Paired" shows this long before the first `NK` connection.
pub const PAIRED_MS: i64 = 1_500;
/// After a window notice: asks before going back to version 2.
pub const ASKED_PROBES: u8 = 5;
/// After a notice that led to no pairing: notices are ignored this long (no loop between
/// version 2 and asking while another shrimp holds the window).
pub const QUIET_MS: i64 = 20_000;
/// After three wrong codes on a device that has version 2: notices are ignored this long.
pub const QUIET_AFTER_FAILURES_MS: i64 = 60_000;
/// "Can't verify the hub" / "Hub too old": try again this often.
pub const CANT_VERIFY_MS: i64 = 2_000;
pub const TOO_OLD_MS: i64 = 5_000;

#[derive(Clone, Debug)]
pub struct Plan {
    pinned: bool,
    /// Version 2 does not let this key in: ask to pair (and try version 2 now and then).
    looking: bool,
    /// Asks left after a window notice (0: none pending).
    asked: u8,
    /// Notices count again from this time (ms).
    quiet_until: i64,
    /// Wrong codes in a row.
    failures: u8,
    /// Three wrong codes while looking: nothing until a press.
    stopped: bool,
    /// Asks that found no window since the last code (the calmer pace).
    probes: u32,
    /// Asks since the last version 2 try (while looking).
    since_plain: u32,
}

impl Plan {
    /// A plan for a device with (`pinned`) or without a pinned hub.
    pub fn new(pinned: bool) -> Plan {
        Plan {
            pinned,
            looking: false,
            asked: 0,
            quiet_until: 0,
            failures: 0,
            stopped: false,
            probes: 0,
            since_plain: 0,
        }
    }

    pub fn pinned(&self) -> bool {
        self.pinned
    }

    /// Wrong codes in a row so far (the code screen's byline counts the try under way: "2 of 3").
    pub fn failures(&self) -> u8 {
        self.failures
    }

    /// Asking to pair after a window notice (the device had version 2).
    pub fn asked(&self) -> bool {
        self.asked > 0
    }

    /// Asking to pair: looking for a window, or after a notice.
    pub fn pairing(&self) -> bool {
        !self.pinned && (self.looking || self.asked > 0) && !self.stopped
    }

    /// What the next connection asks for (None: stopped, waiting for a press).
    pub fn next(&self) -> Option<Attempt> {
        if self.pinned {
            return Some(Attempt::Connect);
        }
        if self.stopped {
            return None;
        }
        if self.asked > 0 {
            return Some(Attempt::Pair);
        }
        if self.looking {
            return Some(if self.since_plain >= PLAIN_EVERY {
                Attempt::Plain
            } else {
                Attempt::Pair
            });
        }
        Some(Attempt::Plain)
    }

    fn after(&self, after_ms: Option<i64>, shows: Shows) -> Next {
        Next {
            attempt: self.next(),
            after_ms,
            shows,
        }
    }

    fn looking_pace(&self) -> i64 {
        if self.probes > CALM_AFTER {
            LOOKING_CALM_MS
        } else {
            LOOKING_MS
        }
    }

    /// The link is live (`welcome`): version 2 lets this key in, or `NK` worked.
    pub fn welcomed(&mut self) {
        self.looking = false;
        self.probes = 0;
        self.since_plain = 0;
    }

    /// The hub said a pairing window opened (or closed) over version 2. True: leave the
    /// version 2 link now and ask to pair.
    pub fn notice(&mut self, open: bool, now_ms: i64) -> bool {
        if !open || self.pinned || self.stopped || self.asked > 0 || now_ms < self.quiet_until {
            return false;
        }
        self.asked = ASKED_PROBES;
        self.probes = 0;
        true
    }

    /// A press after three wrong codes: ask again. True if it was stopped.
    pub fn press(&mut self) -> bool {
        if !self.stopped {
            return false;
        }
        self.stopped = false;
        self.failures = 0;
        self.probes = 0;
        true
    }

    /// "Pair" in "This shrimp" on a shrimp that is not paired (#147): look for a pairing window
    /// now (and keep trying version 2 now and then, as looking does). Nothing for a pinned one.
    pub fn look(&mut self) {
        if self.pinned {
            return;
        }
        self.looking = true;
        self.stopped = false;
        self.failures = 0;
        self.probes = 0;
        self.since_plain = 0;
    }

    /// The person forgot the hub (serial `forget-hub`, KEY held at boot): no pin, version 2.
    pub fn forget(&mut self) {
        *self = Plan::new(false);
    }

    /// How the last connection (of kind `attempt`) ended; the answer says what comes next.
    pub fn ended(&mut self, attempt: Attempt, e: Ending, now_ms: i64) -> Next {
        if attempt == Attempt::Plain {
            self.since_plain = 0;
        }
        match e {
            Ending::Lost => {
                if attempt == Attempt::Pair {
                    self.asked = self.asked.saturating_sub(1);
                }
                let shows = if self.pairing() {
                    Shows::Looking
                } else {
                    Shows::Nothing
                };
                self.after(None, shows)
            }
            Ending::Refused => {
                if self.pinned || attempt != Attempt::Plain {
                    return self.after(None, Shows::Nothing);
                }
                // Version 2 does not let this key in: look for a window instead.
                self.looking = true;
                self.since_plain = 0;
                self.after(Some(LOOKING_MS), Shows::Looking)
            }
            Ending::CantVerify => self.after(Some(CANT_VERIFY_MS), Shows::CantVerify),
            Ending::TooOld => self.after(Some(TOO_OLD_MS), Shows::TooOld),
            Ending::Removed => {
                self.pinned = false;
                self.looking = true;
                self.asked = 0;
                self.since_plain = 0;
                self.after(Some(0), Shows::Looking)
            }
            Ending::NoWindow | Ending::Dropped => {
                if e == Ending::Dropped {
                    self.probes = 0;
                } else {
                    self.probes += 1;
                }
                if self.looking {
                    self.since_plain += 1;
                }
                if self.asked > 0 {
                    self.asked -= 1;
                    if self.asked == 0 {
                        // The notice led nowhere: back to version 2 (at once), quiet a while.
                        self.quiet_until = now_ms + QUIET_MS;
                        if !self.looking {
                            return self.after(Some(0), Shows::Nothing);
                        }
                    }
                }
                let wait = if e == Ending::Dropped {
                    DROPPED_MS
                } else {
                    self.looking_pace()
                };
                self.after(Some(wait), Shows::Looking)
            }
            Ending::Failed => {
                self.failures += 1;
                self.probes = 0;
                if self.failures >= MAX_FAILURES {
                    self.failures = 0;
                    self.asked = 0;
                    if self.looking {
                        self.stopped = true;
                        return self.after(None, Shows::Stopped);
                    }
                    // Version 2 still works: back to it after the pause, quiet a while.
                    self.quiet_until = now_ms + QUIET_AFTER_FAILURES_MS;
                    return self.after(
                        Some(FAILURE_PAUSE_MS),
                        Shows::Failed {
                            failures: MAX_FAILURES,
                            until: now_ms + FAILURE_PAUSE_MS,
                        },
                    );
                }
                // A new code after the pause (with a fresh set of asks).
                if !self.looking {
                    self.asked = ASKED_PROBES;
                }
                self.after(
                    Some(FAILURE_PAUSE_MS),
                    Shows::Failed {
                        failures: self.failures,
                        until: now_ms + FAILURE_PAUSE_MS,
                    },
                )
            }
            Ending::Paired => {
                *self = Plan::new(true);
                self.after(Some(PAIRED_MS), Shows::Paired)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_a_pin_it_stays_on_version_2() {
        let mut p = Plan::new(false);
        assert_eq!(p.next(), Some(Attempt::Plain));
        // Drops, hub restarts, a refused connect while the hub restarts: still version 2.
        for _ in 0..5 {
            let n = p.ended(Attempt::Plain, Ending::Lost, 0);
            assert_eq!(
                (n.attempt, n.after_ms, n.shows),
                (Some(Attempt::Plain), None, Shows::Nothing)
            );
            p.welcomed();
        }
        // A closed window's notice means nothing.
        assert!(!p.notice(false, 0));
        assert_eq!(p.next(), Some(Attempt::Plain));
    }

    #[test]
    fn a_notice_asks_to_pair_then_the_pin_means_nk_only() {
        let mut p = Plan::new(false);
        assert!(p.notice(true, 1000));
        assert!(!p.notice(true, 1000), "one notice at a time");
        assert_eq!(p.next(), Some(Attempt::Pair));
        assert!(p.pairing());
        let n = p.ended(Attempt::Pair, Ending::Paired, 2000);
        assert_eq!(
            n,
            Next {
                attempt: Some(Attempt::Connect),
                after_ms: Some(PAIRED_MS),
                shows: Shows::Paired
            }
        );
        assert!(p.pinned());
        // Pinned: whatever happens, never version 2 again, never pair mode by itself.
        for e in [
            Ending::Lost,
            Ending::CantVerify,
            Ending::TooOld,
            Ending::Refused,
        ] {
            let n = p.ended(Attempt::Connect, e, 3000);
            assert_eq!(n.attempt, Some(Attempt::Connect), "{e:?}");
        }
        assert!(!p.notice(true, 100_000));
        assert_eq!(
            p.ended(Attempt::Connect, Ending::CantVerify, 0).shows,
            Shows::CantVerify
        );
        assert_eq!(
            p.ended(Attempt::Connect, Ending::CantVerify, 0).after_ms,
            Some(CANT_VERIFY_MS)
        );
        assert_eq!(
            p.ended(Attempt::Connect, Ending::TooOld, 0).shows,
            Shows::TooOld
        );
    }

    #[test]
    fn a_notice_without_a_window_goes_back_to_version_2_and_stays_quiet() {
        let mut p = Plan::new(false);
        assert!(p.notice(true, 0));
        for i in 1..ASKED_PROBES {
            let n = p.ended(Attempt::Pair, Ending::NoWindow, i as i64);
            assert_eq!(
                (n.attempt, n.after_ms, n.shows),
                (Some(Attempt::Pair), Some(LOOKING_MS), Shows::Looking)
            );
        }
        let n = p.ended(Attempt::Pair, Ending::NoWindow, 10);
        assert_eq!(
            (n.attempt, n.after_ms, n.shows),
            (Some(Attempt::Plain), Some(0), Shows::Nothing)
        );
        // The hub repeats its notice on the next welcome: ignored for a while.
        p.welcomed();
        assert!(!p.notice(true, 10 + QUIET_MS - 1));
        assert!(p.notice(true, 10 + QUIET_MS));
    }

    #[test]
    fn a_hub_that_is_down_while_asking_also_ends_the_asks() {
        let mut p = Plan::new(false);
        assert!(p.notice(true, 0));
        for _ in 0..ASKED_PROBES {
            p.ended(Attempt::Pair, Ending::Lost, 0);
        }
        assert_eq!(p.next(), Some(Attempt::Plain));
    }

    #[test]
    fn pair_in_this_shrimp_looks_for_a_window() {
        let mut p = Plan::new(false);
        p.look();
        assert!(p.pairing());
        assert_eq!(p.next(), Some(Attempt::Pair));
        // Stopped after three wrong codes: Pair asks again, like a press.
        p.stopped = true;
        p.look();
        assert_eq!(p.next(), Some(Attempt::Pair));
        let mut pinned = Plan::new(true);
        pinned.look();
        assert_eq!(pinned.next(), Some(Attempt::Connect));
    }

    #[test]
    fn the_pause_after_a_wrong_code_is_about_two_seconds() {
        // Design round 7: "Wrong code" stays 2 s, then the new code at once (ADR 0010 amended).
        assert_eq!(FAILURE_PAUSE_MS, 2_000);
    }

    #[test]
    fn wrong_codes_pause_then_three_send_it_back_to_version_2() {
        let mut p = Plan::new(false);
        assert!(p.notice(true, 0));
        for f in 1..MAX_FAILURES {
            let n = p.ended(Attempt::Pair, Ending::Failed, 100);
            assert_eq!(n.attempt, Some(Attempt::Pair));
            assert_eq!(n.after_ms, Some(FAILURE_PAUSE_MS));
            assert_eq!(
                n.shows,
                Shows::Failed {
                    failures: f,
                    until: 100 + FAILURE_PAUSE_MS
                }
            );
            // The link to the new code: a dropped attempt keeps asking.
            let n = p.ended(Attempt::Pair, Ending::Dropped, 200);
            assert_eq!(
                (n.attempt, n.after_ms),
                (Some(Attempt::Pair), Some(DROPPED_MS))
            );
        }
        let n = p.ended(Attempt::Pair, Ending::Failed, 300);
        assert_eq!(
            n.attempt,
            Some(Attempt::Plain),
            "the desk board is never stranded"
        );
        assert!(matches!(
            n.shows,
            Shows::Failed {
                failures: MAX_FAILURES,
                ..
            }
        ));
        assert!(!p.notice(true, 300 + QUIET_AFTER_FAILURES_MS - 1));
        assert!(p.notice(true, 300 + QUIET_AFTER_FAILURES_MS));
    }

    #[test]
    fn refused_on_version_2_it_looks_and_tries_version_2_now_and_then() {
        let mut p = Plan::new(false);
        let n = p.ended(Attempt::Plain, Ending::Refused, 0);
        assert_eq!(
            (n.attempt, n.after_ms, n.shows),
            (Some(Attempt::Pair), Some(LOOKING_MS), Shows::Looking)
        );
        let mut plain_at = None;
        for i in 1..=PLAIN_EVERY {
            let n = p.ended(Attempt::Pair, Ending::NoWindow, 0);
            if n.attempt == Some(Attempt::Plain) {
                plain_at = Some(i);
                break;
            }
        }
        assert_eq!(plain_at, Some(PLAIN_EVERY));
        // Still refused: looking again; let in (a key added by hand): version 2 as before.
        p.ended(Attempt::Plain, Ending::Refused, 0);
        assert_eq!(p.next(), Some(Attempt::Pair));
        p.welcomed();
        assert_eq!(p.next(), Some(Attempt::Plain));
    }

    #[test]
    fn looking_calms_down_and_stops_after_three_wrong_codes_until_a_press() {
        let mut p = Plan::new(false);
        p.ended(Attempt::Plain, Ending::Refused, 0);
        let mut last = 0;
        // As the firmware runs it: each attempt the plan asked for, ending as it would.
        while p.probes <= CALM_AFTER {
            let a = p.next().unwrap();
            let e = if a == Attempt::Plain {
                Ending::Refused
            } else {
                Ending::NoWindow
            };
            let n = p.ended(a, e, 0);
            if a == Attempt::Pair {
                last = n.after_ms.unwrap();
            }
        }
        assert_eq!(last, LOOKING_CALM_MS);
        for _ in 0..MAX_FAILURES {
            p.ended(Attempt::Pair, Ending::Failed, 0);
        }
        assert_eq!(p.next(), None);
        assert!(!p.pairing());
        assert!(p.press());
        assert!(!p.press());
        assert_eq!(p.next(), Some(Attempt::Pair));
    }

    #[test]
    fn removed_by_the_hub_it_forgets_and_looks() {
        let mut p = Plan::new(true);
        let n = p.ended(Attempt::Connect, Ending::Removed, 0);
        assert!(!p.pinned());
        assert_eq!((n.attempt, n.shows), (Some(Attempt::Pair), Shows::Looking));
    }

    #[test]
    fn forgetting_goes_back_to_version_2() {
        let mut p = Plan::new(true);
        p.forget();
        assert_eq!(p.next(), Some(Attempt::Plain));
        assert!(!p.pinned());
    }
}
