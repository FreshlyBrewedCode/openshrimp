//! Commands over the USB serial port (the one `flash.sh` logs from), one per line. The log
//! itself stays on ESP-IDF's console; this only reads what the host types.
//!
//! - `forget-hub`: forget the hub this board is bound to (the key stays), so it can be paired
//!   with another hub. The same as holding KEY for 3 s at boot.
//! - `key`: print the public key line again (the one `flash.sh` reads).

use std::sync::mpsc::Sender;

use esp_idf_svc::sys;

use crate::Event;

/// Starts a thread that reads lines from the USB serial port and sends the known commands.
pub fn start(tx: Sender<Event>) -> anyhow::Result<()> {
    let mut cfg = sys::usb_serial_jtag_driver_config_t {
        tx_buffer_size: 256,
        rx_buffer_size: 256,
    };
    sys::esp!(unsafe { sys::usb_serial_jtag_driver_install(&mut cfg) })?;
    std::thread::Builder::new()
        .name("console".into())
        .stack_size(3072)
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
                        let ev = match cmd.as_str() {
                            "" => continue,
                            "forget-hub" => Event::ForgetHub,
                            "key" => Event::PrintKey,
                            _ => {
                                log::warn!("console: unknown command ({} bytes)", cmd.len());
                                continue;
                            }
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
