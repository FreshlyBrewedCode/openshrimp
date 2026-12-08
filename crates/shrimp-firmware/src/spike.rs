//! Spike #83 (never merges): Noise (`snow`) on the C6, measured against mbedTLS.
//!
//! - `noise-bench [n]`: in memory, both roles on the board: NX and NK with SHA-256 and BLAKE2s
//!   (`n` handshakes each, default 20), heap per side, transport cost for 200 B and 4 KB, and the
//!   primitives (X25519, SHA-256 and AES-GCM in software and on the accelerator).
//! - `noise-listen <port> [count]`: a TCP listener for a test peer on the LAN (the firewall in
//!   front of the hub's machine admits the board only on the hub's port, so the peer connects to
//!   the board). The first byte picks the run: `P` pairs (NX, commit, nonces, the code), `C`
//!   connects (NK with the hub key from the last `P`), `T` runs a TLS client (the `tls` feature).
//!   Every run then echoes a 200 B and a 4 KB message.

use std::alloc::{GlobalAlloc, Layout, System};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use esp_idf_svc::sys;
#[cfg(feature = "bench")]
use link::snow::params::{CipherChoice, DHChoice, HashChoice};
#[cfg(feature = "bench")]
use link::snow::resolvers::{CryptoResolver, DefaultResolver};
use noise_spike_link as link;

// ---- a counting allocator: what Rust allocates (snow's states), current and peak ----

pub struct Counting;
static CUR: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = System.alloc(l);
        if !p.is_null() {
            let c = CUR.fetch_add(l.size(), Ordering::Relaxed) + l.size();
            PEAK.fetch_max(c, Ordering::Relaxed);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        CUR.fetch_sub(l.size(), Ordering::Relaxed);
        System.dealloc(p, l)
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        let q = System.realloc(p, l, n);
        if !q.is_null() {
            if n >= l.size() {
                let c = CUR.fetch_add(n - l.size(), Ordering::Relaxed) + n - l.size();
                PEAK.fetch_max(c, Ordering::Relaxed);
            } else {
                CUR.fetch_sub(l.size() - n, Ordering::Relaxed);
            }
        }
        q
    }
}

fn cur() -> usize {
    CUR.load(Ordering::Relaxed)
}
fn reset_peak() -> usize {
    let c = cur();
    PEAK.store(c, Ordering::Relaxed);
    c
}
fn peak() -> usize {
    PEAK.load(Ordering::Relaxed)
}

fn now() -> f64 {
    unsafe { sys::esp_timer_get_time() as f64 }
}

fn free() -> usize {
    unsafe { sys::heap_caps_get_free_size(sys::MALLOC_CAP_8BIT) }
}

/// The system-wide low point of free heap between `start` and `stop` (C allocations included).
struct LocalMin;
impl LocalMin {
    fn start() -> Self {
        unsafe { sys::heap_caps_monitor_local_minimum_free_size_start() };
        LocalMin
    }
    fn stop(self) -> usize {
        let m = unsafe { sys::heap_caps_get_minimum_free_size(sys::MALLOC_CAP_8BIT) };
        unsafe { sys::heap_caps_monitor_local_minimum_free_size_stop() };
        m
    }
}

fn stack_left() -> u32 {
    unsafe { sys::uxTaskGetStackHighWaterMark(core::ptr::null_mut()) as u32 }
}

const STACK: usize = 24 * 1024;

/// Takes a console line; true if it was a spike command (it then runs on its own thread).
pub fn handle(cmd: &str) -> bool {
    let mut w = cmd.split_whitespace();
    let job: Box<dyn FnOnce() + Send> = match w.next() {
        #[cfg(feature = "bench")]
        Some("noise-bench") => {
            let n = w.next().and_then(|s| s.parse().ok()).unwrap_or(20usize);
            Box::new(move || bench(n))
        }
        Some("noise-listen") => {
            let port = w.next().and_then(|s| s.parse().ok()).unwrap_or(7971u16);
            let count = w.next().and_then(|s| s.parse().ok()).unwrap_or(60usize);
            Box::new(move || listen(port, count))
        }
        _ => return false,
    };
    let r = std::thread::Builder::new()
        .name("spike".into())
        .stack_size(STACK)
        .spawn(move || {
            job();
            log::info!(
                "NUM|spike|stack_used={}|stack={STACK}",
                STACK as u32 - stack_left()
            );
        });
    if let Err(e) = r {
        log::warn!("spike: no thread: {e}");
    }
    true
}

fn pause() {
    // Let the idle task and the main loop run between runs (the task watchdog watches idle).
    std::thread::sleep(std::time::Duration::from_millis(5));
}

#[cfg(feature = "bench")]
fn bench(n: usize) {
    log::info!("NUM|spike|bench|n={n}|free={}", free());
    for name in [
        link::NX_SHA256,
        link::NK_SHA256,
        link::NX_BLAKE2S,
        link::NK_BLAKE2S,
    ] {
        let hub = link::keypair(name);
        let (mut dev, mut devw, mut hubw) = (vec![], vec![], vec![]);
        for _ in 0..n {
            let (s, _, _, _) = link::handshake(name, &hub, &now);
            dev.push(s.init_build + s.init_work);
            devw.push(s.init_work);
            hubw.push(s.resp_build + s.resp_work);
            pause();
        }
        log::info!(
            "NUM|noise|shake|{name}|n={n}|device_ms={}|device_work_ms={}|hub_side_ms={}",
            link::mmm(&mut dev),
            link::mmm(&mut devw),
            link::mmm(&mut hubw)
        );
        heap(name, &hub);
        pause();
    }
    for len in [200usize, 4096] {
        log::info!(
            "NUM|noise|transport|{}",
            link::bench_transport(link::NK_SHA256, len, n * 5, &now)
        );
        log::info!(
            "NUM|noise|transport|{}",
            link::bench_transport(link::NK_BLAKE2S, len, n * 5, &now)
        );
        pause();
    }
    primitives(n);
}

/// Heap of one handshake: the device's states alone, then the pair's peak.
#[cfg(feature = "bench")]
fn heap(name: &str, hub: &link::snow::Keypair) {
    let nk = name.contains("_NK_");
    let base = reset_peak();
    let i = link::initiator(name, nk.then_some(&hub.public[..]));
    let init_state = cur() - base;
    drop(i);
    let base = reset_peak();
    let fb = free();
    let lm = LocalMin::start();
    let (_, it, rt, _) = link::handshake(name, &hub, &now);
    let pair_peak = peak() - base;
    let pair_low = fb.saturating_sub(lm.stop());
    let both_transport = cur() - base;
    drop(rt);
    let one_transport = cur() - base;
    drop(it);
    log::info!(
        "NUM|noise|heap|{name}|device_handshake_state={init_state}|pair_peak_rust={pair_peak}|pair_peak_system={pair_low}|transport_pair={both_transport}|transport_one={one_transport}"
    );
}

#[cfg(feature = "bench")]
fn primitives(n: usize) {
    let r = DefaultResolver;
    let mut rng = r.resolve_rng().unwrap();
    // X25519: a key pair (fixed base) and a DH (variable base).
    let (mut gen, mut dh) = (vec![], vec![]);
    let mut other = r.resolve_dh(&DHChoice::Curve25519).unwrap();
    other.generate(&mut *rng).unwrap();
    for _ in 0..n {
        let mut k = r.resolve_dh(&DHChoice::Curve25519).unwrap();
        let t = now();
        k.generate(&mut *rng).unwrap();
        gen.push(now() - t);
        let mut out = [0u8; 32];
        let t = now();
        k.dh(other.pubkey(), &mut out).unwrap();
        dh.push(now() - t);
        pause();
    }
    log::info!(
        "NUM|noise|x25519|keygen_ms={}|dh_ms={}",
        link::mmm(&mut gen),
        link::mmm(&mut dh)
    );

    let data = vec![0xa5u8; 4096];
    for (label, len) in [("64", 64usize), ("4096", 4096)] {
        let (mut sw, mut b2, mut hw) = (vec![], vec![], vec![]);
        for _ in 0..n {
            let mut out = [0u8; 32];
            let mut h = r.resolve_hash(&HashChoice::SHA256).unwrap();
            let t = now();
            h.input(&data[..len]);
            h.result(&mut out);
            sw.push(now() - t);
            let mut h = r.resolve_hash(&HashChoice::Blake2s).unwrap();
            let t = now();
            h.input(&data[..len]);
            h.result(&mut out);
            b2.push(now() - t);
            let t = now();
            unsafe { sys::mbedtls_sha256(data.as_ptr(), len, out.as_mut_ptr(), 0) };
            hw.push(now() - t);
        }
        log::info!(
            "NUM|noise|hash|bytes={label}|sha256_rust_ms={}|blake2s_rust_ms={}|sha256_hw_ms={}",
            link::mmm(&mut sw),
            link::mmm(&mut b2),
            link::mmm(&mut hw)
        );
    }

    for len in [200usize, 4096] {
        let (mut cp, mut gs, mut gh) = (vec![], vec![], vec![]);
        let mut out = vec![0u8; len + 16];
        let mut c = r.resolve_cipher(&CipherChoice::ChaChaPoly).unwrap();
        c.set(&[7u8; 32]);
        let mut g = r.resolve_cipher(&CipherChoice::AESGCM);
        if let Some(g) = g.as_mut() {
            g.set(&[7u8; 32]);
        }
        let mut ctx: sys::esp_gcm_context = unsafe { core::mem::zeroed() };
        unsafe {
            sys::esp_aes_gcm_init(&mut ctx);
            sys::esp_aes_gcm_setkey(
                &mut ctx,
                sys::mbedtls_cipher_id_t_MBEDTLS_CIPHER_ID_AES,
                [7u8; 32].as_ptr(),
                256,
            );
        }
        for k in 0..n as u64 {
            let t = now();
            c.encrypt(k, &[], &data[..len], &mut out);
            cp.push(now() - t);
            if let Some(g) = g.as_ref() {
                let t = now();
                g.encrypt(k, &[], &data[..len], &mut out);
                gs.push(now() - t);
            }
            let iv = [k as u8; 12];
            let mut tag = [0u8; 16];
            let t = now();
            unsafe {
                sys::esp_aes_gcm_crypt_and_tag(
                    &mut ctx,
                    1,
                    len,
                    iv.as_ptr(),
                    12,
                    core::ptr::null(),
                    0,
                    data.as_ptr(),
                    out.as_mut_ptr(),
                    16,
                    tag.as_mut_ptr(),
                )
            };
            gh.push(now() - t);
        }
        unsafe { sys::esp_aes_gcm_free(&mut ctx) };
        let gsw = if gs.is_empty() {
            "-".into()
        } else {
            link::mmm(&mut gs)
        };
        log::info!(
            "NUM|noise|cipher|bytes={len}|chachapoly_rust_ms={}|aesgcm_rust_ms={gsw}|aes256gcm_hw_ms={}",
            link::mmm(&mut cp),
            link::mmm(&mut gh)
        );
    }
}

// ---- the network runs ----

/// The hub's static key, learned in the last pairing (`P`), used by `C`.
static HUB_KEY: Mutex<Option<Vec<u8>>> = Mutex::new(None);

fn read_frame(s: &mut TcpStream) -> std::io::Result<Vec<u8>> {
    let mut len = [0u8; 2];
    s.read_exact(&mut len)?;
    let mut v = vec![0u8; u16::from_be_bytes(len) as usize];
    s.read_exact(&mut v)?;
    Ok(v)
}

fn write_frame(s: &mut TcpStream, p: &[u8]) -> std::io::Result<()> {
    s.write_all(&link::frame(p))
}

fn listen(port: u16, count: usize) {
    let l = match TcpListener::bind(("0.0.0.0", port)) {
        Ok(l) => l,
        Err(e) => return log::warn!("spike: listen {port}: {e}"),
    };
    log::info!("NUM|spike|listen|port={port}|count={count}|free={}", free());
    for _ in 0..count {
        let Ok((mut s, _)) = l.accept() else { continue };
        let _ = s.set_nodelay(true);
        let mut mode = [0u8; 1];
        if s.read_exact(&mut mode).is_err() {
            continue;
        }
        let r = match mode[0] {
            b'P' => pair(&mut s),
            b'C' => connect(&mut s),
            #[cfg(feature = "tls")]
            b'T' => tls::run(s),
            b'Q' => break,
            m => Err(anyhow::anyhow!("mode {m}")),
        };
        if let Err(e) = r {
            log::warn!("NUM|spike|error|{e}");
        }
        pause();
    }
    log::info!("NUM|spike|listen|done|free={}", free());
}

struct Timer {
    t0: f64,
    work: f64,
}
impl Timer {
    fn new() -> Self {
        Timer {
            t0: now(),
            work: 0.0,
        }
    }
    fn work<T>(&mut self, f: impl FnOnce() -> T) -> T {
        let t = now();
        let r = f();
        self.work += now() - t;
        r
    }
    fn wall(&self) -> f64 {
        now() - self.t0
    }
}

/// NX as the device: msg 1 out, msg 2 in, transport.
fn handshake(
    s: &mut TcpStream,
    name: &str,
    hub: Option<&[u8]>,
) -> anyhow::Result<(link::snow::TransportState, Vec<u8>, Vec<u8>)> {
    let base = reset_peak();
    let fb = free();
    let lm = LocalMin::start();
    let mut t = Timer::new();
    let mut buf = [0u8; 256];
    let mut hs = t.work(|| link::initiator(name, hub));
    let n = t.work(|| hs.write_message(&[], &mut buf))?;
    write_frame(s, &buf[..n])?;
    let m2 = read_frame(s)?;
    t.work(|| hs.read_message(&m2, &mut buf))?;
    let h = hs.get_handshake_hash().to_vec();
    let remote = hs
        .get_remote_static()
        .map(|k| k.to_vec())
        .unwrap_or_default();
    let tr = t.work(|| hs.into_transport_mode())?;
    let wall = t.wall();
    let low = fb.saturating_sub(lm.stop());
    log::info!(
        "NUM|noise|net|{name}|wall_ms={:.2}|device_work_ms={:.2}|peak_rust={}|peak_system={low}|steady_rust={}",
        wall / 1000.0,
        t.work / 1000.0,
        peak() - base,
        cur() - base
    );
    Ok((tr, h, remote))
}

fn send(s: &mut TcpStream, tr: &mut link::snow::TransportState, p: &[u8]) -> anyhow::Result<f64> {
    let mut out = vec![0u8; p.len() + 16];
    let t = now();
    let n = tr.write_message(p, &mut out)?;
    let e = now() - t;
    write_frame(s, &out[..n])?;
    Ok(e)
}

fn recv(s: &mut TcpStream, tr: &mut link::snow::TransportState) -> anyhow::Result<(Vec<u8>, f64)> {
    let m = read_frame(s)?;
    let mut out = vec![0u8; m.len()];
    let t = now();
    let n = tr.read_message(&m, &mut out)?;
    let d = now() - t;
    out.truncate(n);
    Ok((out, d))
}

fn echo(s: &mut TcpStream, tr: &mut link::snow::TransportState, tag: &str) -> anyhow::Result<()> {
    for len in [200usize, 4096] {
        let msg: Vec<u8> = (0..len).map(|i| i as u8).collect();
        let t = now();
        let e = send(s, tr, &msg)?;
        let (back, d) = recv(s, tr)?;
        let rtt = now() - t;
        anyhow::ensure!(back == msg, "echo differs");
        log::info!(
            "NUM|noise|echo|{tag}|bytes={len}|encrypt_ms={:.3}|decrypt_ms={:.3}|rtt_ms={:.2}",
            e / 1000.0,
            d / 1000.0,
            rtt / 1000.0
        );
    }
    Ok(())
}

fn pair(s: &mut TcpStream) -> anyhow::Result<()> {
    let (mut tr, h, hub) = handshake(s, link::NX_SHA256, None)?;
    // ADR 0010's `pair {key, sig over h}` stands in as 96 bytes here (the signature is measured
    // on its own: 28 ms).
    send(s, &mut tr, &[0u8; 96])?;
    let (c, _) = recv(s, &mut tr)?;
    let mut nd = [0u8; 16];
    unsafe { sys::esp_fill_random(nd.as_mut_ptr().cast(), 16) };
    send(s, &mut tr, &nd)?;
    let (nh, _) = recv(s, &mut tr)?;
    let ok = link::commit(&h, &nh)[..] == c[..];
    let code = link::code(&h, &nd, &nh);
    log::info!("NUM|noise|code|device={code:06}|commit_ok={ok}");
    send(s, &mut tr, format!("{code:06}").as_bytes())?;
    anyhow::ensure!(ok, "commitment does not match");
    *HUB_KEY.lock().unwrap() = Some(hub);
    echo(s, &mut tr, "NX")
}

fn connect(s: &mut TcpStream) -> anyhow::Result<()> {
    let hub = HUB_KEY
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| anyhow::anyhow!("not paired"))?;
    let (mut tr, _, _) = handshake(s, link::NK_SHA256, Some(&hub))?;
    echo(s, &mut tr, "NK")
}

#[cfg(feature = "tls")]
mod tls {
    //! ESP-IDF's own TLS client (esp-tls on mbedTLS, as `wss://` would use it), over the
    //! accepted socket: the CA is the peer's self-signed certificate (pinned).
    use super::*;
    use std::os::fd::IntoRawFd;

    static CA: &[u8] = concat!(include_str!(env!("SPIKE_TLS_CA")), "\0").as_bytes();
    const CN: &str = "openshrimp-spike-hub\0";

    fn write_all(tls: *mut sys::esp_tls, mut p: &[u8]) -> anyhow::Result<()> {
        while !p.is_empty() {
            let n = unsafe { sys::esp_tls_conn_write(tls, p.as_ptr().cast(), p.len()) };
            anyhow::ensure!(n > 0, "tls write {n}");
            p = &p[n as usize..];
        }
        Ok(())
    }

    fn read_exact(tls: *mut sys::esp_tls, mut p: &mut [u8]) -> anyhow::Result<()> {
        while !p.is_empty() {
            let n = unsafe { sys::esp_tls_conn_read(tls, p.as_mut_ptr().cast(), p.len()) };
            anyhow::ensure!(n > 0, "tls read {n}");
            p = &mut p[n as usize..];
        }
        Ok(())
    }

    pub fn run(s: TcpStream) -> anyhow::Result<()> {
        let fb = free();
        let lm = LocalMin::start();
        let t = now();
        let tls = unsafe { sys::esp_tls_init() };
        anyhow::ensure!(!tls.is_null(), "esp_tls_init");
        let mut cfg: sys::esp_tls_cfg_t = unsafe { core::mem::zeroed() };
        cfg.__bindgen_anon_1.cacert_buf = CA.as_ptr();
        cfg.__bindgen_anon_2.cacert_bytes = CA.len() as u32;
        cfg.common_name = CN.as_ptr().cast();
        cfg.timeout_ms = 10_000;
        let fd = s.into_raw_fd();
        let r = unsafe {
            sys::esp_tls_set_conn_sockfd(tls, fd);
            sys::esp_tls_set_conn_state(tls, sys::esp_tls_conn_state_ESP_TLS_CONNECTING);
            sys::esp_tls_conn_new_sync(CN.as_ptr().cast(), (CN.len() - 1) as i32, 0, &cfg, tls)
        };
        let wall = now() - t;
        let low = fb.saturating_sub(lm.stop());
        let steady = fb.saturating_sub(free());
        let res = (|| {
            anyhow::ensure!(r == 1, "tls handshake {r}");
            log::info!(
                "NUM|tls|net|wall_ms={:.2}|peak_system={low}|steady_system={steady}",
                wall / 1000.0
            );
            for len in [200usize, 4096] {
                let msg: Vec<u8> = (0..len).map(|i| i as u8).collect();
                let mut back = vec![0u8; len];
                let t = now();
                write_all(tls, &msg)?;
                let w = now() - t;
                read_exact(tls, &mut back)?;
                let rtt = now() - t;
                anyhow::ensure!(back == msg, "echo differs");
                log::info!(
                    "NUM|tls|echo|bytes={len}|write_ms={:.3}|rtt_ms={:.2}",
                    w / 1000.0,
                    rtt / 1000.0
                );
            }
            Ok(())
        })();
        unsafe { sys::esp_tls_conn_destroy(tls) };
        res
    }
}
