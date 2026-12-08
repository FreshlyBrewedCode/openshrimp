//! Commands over the USB serial port (the one `flash.sh` logs from), one per line. The log
//! itself stays on ESP-IDF's console; this only reads what the host types.
//!
//! - `forget-hub`: forget the hub this board is bound to (the key stays), so it can be paired
//!   with another hub. The same as holding KEY for 3 s at boot.
//! - `key`: print the public key line again (the one `flash.sh` reads).
//! - `press <button> [long]`: a press of `top`, `middle` or `bottom` (also `left`, `right`, `up`,
//!   `down`, `select`, or the pins `boot`, `pwr`, `key`), exactly as if the button had been
//!   pressed (`top` is the left button): for testing asks without hands. Like a real press, the
//!   first one on a dimmed or dark screen only wakes it.
//! - `wifi-drop <seconds>`: disconnect the Wi-Fi station for that long (1 to 600 s), then let it
//!   rejoin: for testing link loss without touching the network.
//! - `status`: one `NUM|status|…` line (link, screen, clock, events waiting, idle state,
//!   battery).
//! - `tune key=value …`: the settings a person keeps (`speed`, `ease`, `dim_after`,
//!   `off_after`, `bright`, `dim`, `fade`: `shrimp_core::settings`, saved in NVS, kept over a
//!   reboot; `tune reset` goes back to the defaults) and drawing switches for measuring motion
//!   (`nearest`, `fill`, `paced`, `fps`, `slow_fps`, `strip`: not kept). `tune` alone logs them.
//! - `bench`: render what is on screen again (not to the panel), timed by kind of command.
//!
//! All of them stay in release builds: they are harmless, and the playtest guide uses them.

use std::sync::mpsc::Sender;

use esp_idf_svc::sys;

use shrimp_core::buttons::Button;

use crate::{now_us, Event};

/// Starts a thread that reads lines from the USB serial port and sends the known commands.
pub fn start(tx: Sender<Event>) -> anyhow::Result<()> {
    let mut cfg = sys::usb_serial_jtag_driver_config_t {
        tx_buffer_size: 256,
        rx_buffer_size: 256,
    };
    sys::esp!(unsafe { sys::usb_serial_jtag_driver_install(&mut cfg) })?;
    std::thread::Builder::new()
        .name("console".into())
        .stack_size(4096)
        .spawn(move || {
            let mut line = Vec::<u8>::new();
            let mut buf = [0u8; 32];
            loop {
                let n = unsafe {
                    sys::usb_serial_jtag_read_bytes(
                        buf.as_mut_ptr().cast(),
                        buf.len() as u32,
                        u32::MAX, // portMAX_DELAY
                    )
                };
                for &b in &buf[..n.max(0) as usize] {
                    if b == b'\n' || b == b'\r' {
                        let cmd = String::from_utf8_lossy(&line).trim().to_string();
                        line.clear();
                        let Some(ev) = parse(&cmd) else {
                            if !cmd.is_empty() {
                                log::warn!("console: unknown command ({} bytes)", cmd.len());
                            }
                            continue;
                        };
                        if tx.send(ev).is_err() {
                            return;
                        }
                    } else if line.len() < 64 {
                        line.push(b);
                    }
                }
            }
        })?;
    Ok(())
}

/// One command line as an event; None if it is not a command.
fn parse(cmd: &str) -> Option<Event> {
    let mut words = cmd.split_whitespace();
    let ev = match words.next()? {
        "forget-hub" => Event::ForgetHub,
        "key" => Event::PrintKey,
        "status" => Event::Status,
        "bench" => Event::Bench,
        "tune" => return Some(Event::Tune(words.collect::<Vec<_>>().join(" "))),
        "press" => {
            let b = Button::parse(words.next()?)?;
            let long = match words.next() {
                None | Some("short") => false,
                Some("long") => true,
                Some(_) => return None,
            };
            log::info!(
                "console: press {} {}",
                b.name(),
                if long { "long" } else { "short" }
            );
            Event::Button(b, long, now_us())
        }
        "wifi-drop" => {
            let s: u32 = words.next()?.parse().ok()?;
            Event::WifiDrop(s.clamp(1, 600))
        }
        _ => return None,
    };
    words.next().is_none().then_some(ev)
}
