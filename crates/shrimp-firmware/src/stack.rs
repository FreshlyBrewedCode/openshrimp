//! Stacks (#283): the deep calls' own short-lived stack, and the tasks' stack high-water marks.
//!
//! The main task's stack (`CONFIG_ESP_MAIN_TASK_STACK_SIZE`) holds `main`'s own frame for as long
//! as the device runs, so whatever `main` calls has only the rest. The elliptic-curve arithmetic
//! of the keys (`Identity::from_seed`: a signature and its strict check, about 6.4 KB deep), of
//! the sign-in (`Identity::sign`) and of an update's signed manifest (`Manifest::verify`) does
//! not run there: [`deep`] runs it on a thread of its own and waits for it. That thread's stack
//! is taken from the heap while it runs ([`DEEP`] bytes plus the task's few hundred) and freed
//! when it ends. `stack-check.py` (CI's firmware job) fails a build whose `main` reaches that
//! arithmetic by direct calls, or whose frames on the main task are over their budget
//! (docs/agents/firmware.md, "Stacks").
//!
//! [`log_marks`]: the least stack each long-lived task has had left since boot (FreeRTOS's
//! high-water mark, bytes), for `status`, the line after start-up and the line once healthy,
//! with a warning for any task with less than [`LOW`] left.

use std::sync::Mutex;

use esp_idf_svc::sys;

/// The stack of a [`deep`] call: the deepest one measured is the keys' (`from_seed` with
/// `verify_strict`, about 6.4 KB of frames below the closure) plus room for the log line.
pub const DEEP: usize = 10 * 1024;

/// Runs `f` on a thread with its own stack of [`DEEP`] bytes (taken from the heap while it
/// runs) and waits for it. None: the thread could not start (no heap for its stack); `f` did
/// not run, and the caller fails soft (never runs it on the main task instead).
pub fn deep<T: Send>(what: &'static str, f: impl FnOnce() -> T + Send) -> Option<T> {
    let t0 = crate::now_us();
    std::thread::scope(|s| {
        let spawned = std::thread::Builder::new()
            .name(format!("deep-{what}"))
            .stack_size(DEEP)
            .spawn_scoped(s, move || {
                let r = f();
                (r, left_here())
            });
        match spawned {
            // panic = abort: a panic on that thread never comes back as an error.
            Ok(h) => h.join().ok().map(|(r, left)| {
                if left < LOW {
                    log::warn!("NUM|stack|low|task=deep-{what}|left={left}|at=deep");
                }
                log::info!(
                    "NUM|stack|deep|what={what}|used={}|stack={DEEP}|us={}",
                    DEEP.saturating_sub(left as usize),
                    crate::now_us() - t0
                );
                r
            }),
            Err(e) => {
                let (free, largest, _) = crate::net::heap();
                log::warn!(
                    "NUM|stack|deep_refused|what={what}|err={e}|free={free}|largest={largest}"
                );
                None
            }
        }
    })
}

/// The least stack the calling task has had left (bytes; ESP-IDF counts stacks in bytes).
pub fn left_here() -> u32 {
    unsafe { sys::uxTaskGetStackHighWaterMark(core::ptr::null_mut()) }
}

/// ESP-IDF's own long-lived tasks, by their FreeRTOS names (one missing is left out).
const IDF_TASKS: [(&str, &core::ffi::CStr); 6] = [
    ("main", c"main"),
    ("sys_evt", c"sys_evt"),
    ("tiT", c"tiT"),
    ("wifi", c"wifi"),
    ("ws", c"websocket_task"),
    ("esp_timer", c"esp_timer"),
];

/// The tailnet client's tasks, while it runs (their sizes are MicroLink's; `stack-check.py` does
/// not see them).
#[cfg(esp32s3)]
const TAILNET_TASKS: [(&str, &core::ffi::CStr); 4] = [
    ("ml_net_io", c"ml_net_io"),
    ("ml_derp_tx", c"ml_derp_tx"),
    ("ml_coord", c"ml_coord"),
    ("ml_wg_mgr", c"ml_wg_mgr"),
];
#[cfg(not(esp32s3))]
const TAILNET_TASKS: [(&str, &core::ffi::CStr); 0] = [];

/// Our own threads that live as long as the device (their std name is not their FreeRTOS
/// name: each says who it is with [`register`] when it starts).
const OURS: &[&str] = &[
    "console",
    "buttons",
    "touch",
    #[cfg(esp32s3)]
    "link",
];
/// Their task handles (as numbers; 0: not running). Under the lock while a mark is read, so a
/// thread that ends ([`Registered`]'s drop) is never read after it is gone.
static HANDLES: Mutex<[usize; OURS.len()]> = Mutex::new([0; OURS.len()]);

/// Keeps a long-lived thread in [`log_marks`] until it is dropped (before the thread ends).
pub struct Registered(Option<usize>);

impl Drop for Registered {
    fn drop(&mut self) {
        if let (Some(i), Ok(mut h)) = (self.0, HANDLES.lock()) {
            h[i] = 0;
        }
    }
}

/// Called by a long-lived thread of ours (one of [`OURS`]) when it starts; keep the guard
/// until the thread ends.
pub fn register(name: &str) -> Registered {
    let i = OURS.iter().position(|n| *n == name);
    if let (Some(i), Ok(mut h)) = (i, HANDLES.lock()) {
        h[i] = unsafe { sys::xTaskGetCurrentTaskHandle() } as usize;
    }
    Registered(i)
}

/// Less stack left than this (bytes) at a high-water mark is reported as a warning,
/// `NUM|stack|low|…`: ESP-IDF's own tasks are checked by nothing else (`stack-check.py` sees
/// only our code).
pub const LOW: u32 = 512;

/// The least stack left (bytes) of every long-lived task since boot, by name.
fn all() -> Vec<(&'static str, u32)> {
    let mut out = Vec::new();
    // Not while they are created or deleted.
    let tailnet = TAILNET_TASKS
        .into_iter()
        .filter(|_| !crate::tailnet::busy());
    for (name, task) in IDF_TASKS.into_iter().chain(tailnet) {
        let h = unsafe { sys::xTaskGetHandle(task.as_ptr()) };
        if !h.is_null() {
            out.push((name, unsafe { sys::uxTaskGetStackHighWaterMark(h) }));
        }
    }
    if let Ok(handles) = HANDLES.lock() {
        for (name, &h) in OURS.iter().zip(handles.iter()) {
            if h != 0 {
                out.push((*name, unsafe {
                    sys::uxTaskGetStackHighWaterMark(h as sys::TaskHandle_t)
                }));
            }
        }
    }
    out
}

/// Logs `NUM|<what>|main=…|sys_evt=…|…` (the least stack left of every long-lived task since
/// boot), and a warning `NUM|stack|low|task=…|left=…|at=<what>` for each with less than [`LOW`].
pub fn log_marks(what: &str) {
    let all = all();
    let line: Vec<String> = all.iter().map(|(n, left)| format!("{n}={left}")).collect();
    log::info!("NUM|{what}|{}", line.join("|"));
    for (name, left) in all.iter().filter(|(_, left)| *left < LOW) {
        log::warn!("NUM|stack|low|task={name}|left={left}|at={what}");
    }
}
