//! The device clock: what time values (`$countdown`, `$elapsed`, `$progress`) count on.
//!
//! The board has no battery-backed clock. Two sources set it, as an offset from the monotonic
//! timer (`esp_timer`), so it never jumps backwards by itself and keeps running while the link
//! is down:
//! - the hub's clock from `welcome.now`: the first source, and the fallback;
//! - SNTP (`pool.ntp.org`, ESP-IDF's lwIP client, started once Wi-Fi is up): once it answers it
//!   wins, and a later `welcome` only logs how far the hub's clock is off.

use esp_idf_svc::sntp::{EspSntp, SyncStatus};
use shrimp_core::time::Ms;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    None,
    Hub,
    Sntp,
}

pub struct Clock {
    /// Epoch ms minus monotonic ms.
    offset: Option<Ms>,
    pub source: Source,
    sntp: Option<EspSntp<'static>>,
}

/// Monotonic ms since boot.
fn mono_ms() -> Ms {
    crate::now_us() / 1000
}

impl Clock {
    pub fn new() -> Clock {
        Clock {
            offset: None,
            source: Source::None,
            sntp: None,
        }
    }

    /// Epoch ms now, once a source set the clock.
    pub fn now(&self) -> Option<Ms> {
        self.at(mono_ms())
    }

    /// Epoch ms at monotonic ms `mono`.
    pub fn at(&self, mono: Ms) -> Option<Ms> {
        self.offset.map(|o| mono + o)
    }

    /// Monotonic µs at epoch ms `t`; None when there is no clock yet or `t` lies beyond what
    /// the timer counts (`Ms::MAX`: a countdown that has ended never changes again; wrapping
    /// that around made it due at once, and the loop redrew without pause).
    pub fn local_us(&self, t: Ms) -> Option<i64> {
        t.checked_sub(self.offset?)?.checked_mul(1000)
    }

    /// The hub's clock (`welcome.now`, received at monotonic ms `mono`).
    pub fn hub_says(&mut self, now: Ms, mono: Ms) {
        let offset = now - mono;
        match (self.source, self.offset) {
            (Source::Sntp, Some(o)) => {
                log::info!("NUM|clock|hub_minus_sntp_ms={}", offset - o);
            }
            _ => {
                self.offset = Some(offset);
                self.source = Source::Hub;
                log::info!("clock: from the hub");
            }
        }
    }

    /// Starts SNTP (once Wi-Fi is up; it retries by itself).
    pub fn start_sntp(&mut self) {
        if self.sntp.is_some() {
            return;
        }
        match EspSntp::new_default() {
            Ok(s) => self.sntp = Some(s),
            Err(e) => log::warn!("clock: SNTP did not start: {e}"),
        }
    }

    /// Takes SNTP's time once it has answered (and again on every call: lwIP resyncs hourly).
    pub fn poll(&mut self) {
        let Some(s) = &self.sntp else { return };
        if s.get_sync_status() != SyncStatus::Completed {
            return;
        }
        let Ok(d) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) else {
            return;
        };
        let offset = d.as_millis() as Ms - mono_ms();
        if self.source != Source::Sntp {
            log::info!(
                "NUM|clock|sntp|was={:?}|step_ms={}",
                self.source,
                self.offset.map_or(0, |o| offset - o)
            );
            self.source = Source::Sntp;
        }
        self.offset = Some(offset);
    }
}
