//! Spike #110: the board's side on the host, for testing the peers before the board:
//! `cargo run --release -p noise-spike-link --example device -- 127.0.0.1:7975 <code> [count]`.
//! The first byte of each connection picks the PAKE: `S` SPAKE2, `K` CPace.

use std::io::Read;
use std::net::TcpListener;

use ed25519_dalek::SigningKey;
use noise_spike_link::pair;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let l = TcpListener::bind(&a[1]).unwrap();
    let code = a[2].clone();
    let count: usize = a.get(3).and_then(|s| s.parse().ok()).unwrap_or(4);
    let key = SigningKey::from_bytes(&[7u8; 32]);
    let c = std::time::Instant::now();
    let now = || c.elapsed().as_secs_f64() * 1e6;
    eprintln!("device listening, code {code}");
    for _ in 0..count {
        let (mut s, _) = l.accept().unwrap();
        let mut m = [0u8; 1];
        if s.read_exact(&mut m).is_err() {
            continue;
        }
        let Some(p) = pair::pake_from_mode(m[0]) else {
            break;
        };
        match pair::device_session(&mut s, p, &code, &key, &now) {
            Ok(r) => println!("NUM|pair|{}", r.line()),
            Err(e) => println!("NUM|pair|error|{e}"),
        }
    }
}
