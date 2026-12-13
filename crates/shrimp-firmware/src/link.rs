//! The link thread (#132, ADR 0010 "Which task runs the handshake"): the version 3 handshakes
//! run here, not on the main task (it draws) and not on the WebSocket client's event task (4 KB
//! of stack). One short-lived thread per version 3 connection, with a 12 KB stack taken from
//! the heap only while it lives (spike #110: the whole pairing session used 8.8 KB of it).
//!
//! - **Connect** (`NK`): frame 1, then frame 2 from the main loop, the `hello` signed over `h`
//!   and sealed; the link and the sealed `hello` go back to the main loop ([`Event::LinkUp`]),
//!   which sends the `hello` and seals and opens everything after it. The thread ends there.
//! - **Pair** (`NX`): frame 1, then every frame of the session; the screens (the code,
//!   "Checking…") go to the main loop as they change ([`Event::PairShow`]); the end
//!   ([`Event::LinkEnd`], with the pin after `paired`). The thread lives as long as the session
//!   (it waits for the person to type the code).
//!
//! The thread sends its frames itself (`net::send_raw`, on its generation's socket only). When
//! the socket closes the main loop drops the thread's channel, and the thread ends.

use std::sync::mpsc::{channel, Receiver, Sender};

use esp_idf_svc::sys;
use shrimp_core::link::{Connect, Ending, Pair, Pin};

use crate::{heap, net, now_us, Event};

/// The thread's stack (ADR 0010; #83 measured 7.3 KB for `NK`, #110 8.8 KB for pairing).
pub const STACK: usize = 12 * 1024;
/// A handshake frame may wait this long (ms) for room in the socket's buffer.
const SEND_MS: u32 = 1000;

/// What a version 3 connection is for.
pub enum Job {
    Connect(Pin),
    Pair,
}

/// A running link thread: frames from the hub go in here.
pub struct Thread {
    frames: Sender<Vec<u8>>,
}

impl Thread {
    /// A frame from the hub for the handshake or the pairing session. False if the thread ended.
    pub fn frame(&self, f: Vec<u8>) -> bool {
        self.frames.send(f).is_ok()
    }
}

/// What the thread needs from the main loop.
pub struct Setup {
    pub seed: [u8; 32],
    pub device: &'static str,
    pub firmware: String,
    /// The `hello` on the encrypted link from the key, the signature and the hub's `hub` message.
    pub hello: fn(&str, &str, &shrimp_core::protocol::HubIntro) -> String,
}

fn stack_left() -> u32 {
    // ESP-IDF counts the high-water mark in bytes.
    unsafe { sys::uxTaskGetStackHighWaterMark(core::ptr::null_mut()) as u32 }
}

/// Starts the thread for connection `g`. None if it could not start (no heap for its stack):
/// the caller ends the connection.
pub fn start(g: u32, job: Job, setup: Setup, events: Sender<Event>) -> Option<Thread> {
    let (frames, rx) = channel();
    let r = std::thread::Builder::new()
        .name("link".into())
        .stack_size(STACK)
        .spawn(move || {
            let (_, min0) = heap();
            match job {
                Job::Connect(pin) => connect(g, &pin, &setup, &rx, &events),
                Job::Pair => pair(g, &setup, &rx, &events),
            }
            let (free, min) = heap();
            log::info!(
                "NUM|link|thread_end|stack_used={}|stack={STACK}|free={free}|min_free={min}|min_free_before={min0}",
                STACK as u32 - stack_left()
            );
        });
    match r {
        Ok(_) => Some(Thread { frames }),
        Err(e) => {
            log::warn!("link: no thread ({e})");
            None
        }
    }
}

fn connect(g: u32, pin: &Pin, setup: &Setup, rx: &Receiver<Vec<u8>>, events: &Sender<Event>) {
    let t0 = now_us();
    let (c, f1) = match Connect::start(pin) {
        Ok(x) => x,
        Err(e) => {
            log::warn!("link: frame 1 failed ({e})");
            let _ = events.send(Event::LinkEnd(g, Ending::Lost, None));
            return;
        }
    };
    let frame1_us = now_us() - t0;
    if !net::send_raw(g, &f1, SEND_MS) {
        return; // the socket is gone: the main loop knows
    }
    let Ok(f2) = rx.recv() else { return };
    let t1 = now_us();
    match c.finish(&f2, &setup.seed, setup.hello) {
        Ok(done) => {
            log::info!(
                "NUM|link|nk|frame1_us={frame1_us}|frame2_and_hello_us={}|since_open_ms={}",
                now_us() - t1,
                (now_us() - t0) / 1000
            );
            let _ = events.send(Event::LinkUp(g, Box::new(done)));
        }
        Err(e) => {
            log::warn!("link: the hub's frame 2 did not verify against the pinned key");
            let _ = events.send(Event::LinkEnd(g, e, None));
        }
    }
}

fn pair(g: u32, setup: &Setup, rx: &Receiver<Vec<u8>>, events: &Sender<Event>) {
    let t0 = now_us();
    let (mut p, f1) = match Pair::start(setup.device, &setup.firmware) {
        Ok(x) => x,
        Err(e) => {
            log::warn!("link: frame 1 failed ({e})");
            let _ = events.send(Event::LinkEnd(g, Ending::Lost, None));
            return;
        }
    };
    log::info!("NUM|link|nx|frame1_us={}", now_us() - t0);
    if !net::send_raw(g, &f1, SEND_MS) {
        return;
    }
    // Each frame: the hub's frame 2, pake-start, pake-confirm, paired.
    let mut n = 0;
    while let Ok(f) = rx.recv() {
        n += 1;
        let t = now_us();
        let step = p.frame(&f, &setup.seed);
        log::info!("NUM|link|pair_step|n={n}|us={}", now_us() - t);
        if let Some(send) = step.send {
            if !net::send_raw(g, &send, SEND_MS) {
                return;
            }
        }
        if let Some(show) = step.show {
            let _ = events.send(Event::PairShow(g, show));
        }
        if let Some(end) = step.end {
            log::info!(
                "NUM|link|pair_end|{end:?}|session_ms={}",
                (now_us() - t0) / 1000
            );
            // With the pin: the hub's firmware key from `paired`, if it sent one (ADR 0015).
            let fw_key = step.fw_key;
            let _ = events.send(Event::LinkEnd(g, end, step.pin.map(|p| (p, fw_key))));
            return;
        }
    }
}
