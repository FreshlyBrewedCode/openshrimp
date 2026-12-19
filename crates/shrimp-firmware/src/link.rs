//! The link thread (#132, ADR 0010 "Which task runs the handshake"): the version 3 handshakes
//! run here, not on the main task (it draws) and not on the WebSocket client's event task (4 KB
//! of stack). The C6 creates a task per connection. On S3, reserve a task
//! before Wi-Fi starts so a reconnect needs no new 16 KiB internal stack.
//!
//! - **Connect** (`NK`): frame 1, then frame 2 from the main loop, the `hello` signed over `h`
//!   and sealed; the link and the sealed `hello` go back to the main loop ([`Event::LinkUp`]),
//!   which sends the `hello` and seals and opens everything after it. The job ends there.
//! - **Pair** (`NX`): frame 1, then every frame of the session; the screens (the code,
//!   "Checking…") go to the main loop as they change ([`Event::PairShow`]); the end
//!   ([`Event::LinkEnd`], with the pin after `paired`). The job lives as long as the session
//!   (it waits for the person to type the code).
//!
//! The thread sends its frames itself (`net::send_raw`, on its generation's socket only). When
//! the socket closes the main loop drops the session's channel, and the job ends.

use std::sync::mpsc::{channel, Receiver, Sender};

use esp_idf_svc::sys;
use shrimp_core::link::{Connect, Ending, Pair, Pin};

use crate::{heap, net, now_us, Event};

pub use crate::board::LINK_STACK as STACK;
/// A handshake frame may wait this long (ms) for room in the socket's buffer.
const SEND_MS: u32 = 1000;

/// What a version 3 connection is for.
pub enum Job {
    Connect(Pin),
    Pair,
}

/// The frame channel of one handshake.
pub struct Session {
    frames: Sender<Vec<u8>>,
}

impl Session {
    /// A frame from the hub for the handshake or the pairing session. False if the handshake ended.
    pub fn frame(&self, f: Vec<u8>) -> bool {
        self.frames.send(f).is_ok()
    }
}

/// What the thread needs from the main loop.
pub struct Setup {
    pub seed: [u8; 32],
    pub device: &'static str,
    pub firmware: String,
    /// The main loop may have turned grid changes off after a rejected edit.
    pub grid_patches: bool,
    pub touch: bool,
}

fn stack_left() -> u32 {
    // ESP-IDF counts the high-water mark in bytes.
    unsafe { sys::uxTaskGetStackHighWaterMark(core::ptr::null_mut()) as u32 }
}

/// Each socket gets its own frame channel and generation, including when
/// the task is reused. Dropping Session ends a wait for a pairing frame.
struct Handshake {
    g: u32,
    job: Job,
    setup: Setup,
    rx: Receiver<Vec<u8>>,
}

#[cfg(esp32c6)]
type Requests = std::iter::Once<Handshake>;
#[cfg(esp32s3)]
type Requests = Receiver<Handshake>;

pub struct Worker {
    events: Sender<Event>,
    #[cfg(esp32s3)]
    jobs: Option<std::sync::mpsc::SyncSender<Handshake>>,
}

impl Worker {
    pub fn new(events: Sender<Event>) -> Self {
        Self {
            #[cfg(esp32s3)]
            jobs: reserve(events.clone()),
            events,
        }
    }

    /// Never block the drawing loop on a previous socket. If a job cannot
    /// start, the caller abandons this generation and backs off.
    pub fn open(&mut self, g: u32, job: Job, setup: Setup) -> Option<Session> {
        let (frames, rx) = channel();
        let request = Handshake { g, job, setup, rx };
        #[cfg(esp32c6)]
        start(std::iter::once(request), self.events.clone())?;
        #[cfg(esp32s3)]
        {
            // Retry a failed boot allocation on the next connection.
            if self.jobs.is_none() {
                self.jobs = reserve(self.events.clone());
            }
            if self.jobs.as_ref()?.try_send(request).is_err() {
                log::warn!("link: previous handshake still queued");
                return None;
            }
        }
        Some(Session { frames })
    }
}

/// Keep room for one new request while the previous socket winds down.
#[cfg(esp32s3)]
fn reserve(events: Sender<Event>) -> Option<std::sync::mpsc::SyncSender<Handshake>> {
    let (jobs, requests) = std::sync::mpsc::sync_channel(1);
    start(requests, events)?;
    Some(jobs)
}

fn start(requests: Requests, events: Sender<Event>) -> Option<()> {
    let r = std::thread::Builder::new()
        .name("link".into())
        .stack_size(STACK)
        .spawn(move || {
            #[cfg(esp32s3)]
            let _mark = crate::stack::register("link");
            for Handshake { g, job, setup, rx } in requests {
                let (_, min0) = heap();
                match job {
                    Job::Connect(pin) => connect(g, &pin, &setup, &rx, &events),
                    Job::Pair => pair(g, &setup, &rx, &events),
                }
                let (free, min) = heap();
                let end = if cfg!(esp32s3) { "handshake_end" } else { "thread_end" };
                log::info!(
                    "NUM|link|{end}|stack_used={}|stack={STACK}|free={free}|min_free={min}|min_free_before={min0}",
                    STACK as u32 - stack_left()
                );
            }
        });
    match r {
        Ok(_) => Some(()),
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
    let mut rows = None;
    match c.finish(&f2, &setup.seed, |key, sig, intro| {
        let (text, receipt) = crate::hello_json(
            key,
            sig,
            Some(intro),
            setup.grid_patches,
            setup.touch && crate::touch::ready(),
        );
        rows = receipt;
        text
    }) {
        Ok(done) => {
            log::info!(
                "NUM|link|nk|frame1_us={frame1_us}|frame2_and_hello_us={}|since_open_ms={}",
                now_us() - t1,
                (now_us() - t0) / 1000
            );
            let _ = events.send(Event::LinkUp(g, Box::new(done), rows));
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
