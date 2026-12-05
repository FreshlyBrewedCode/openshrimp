//! The three buttons on the board's top edge, read as plain GPIO inputs (schematic page "KEYS" and
//! Waveshare's pin diagram):
//!
//! - BOOT = GPIO 9: 10 K pull-up to 3V3, switch to GND, so it reads 0 while pressed. A strapping
//!   pin: held at reset it enters the ROM download mode; once running it is an ordinary input.
//! - KEY (silkscreen "IO10") = GPIO 10: 10 K pull-up, switch to GND, 0 while pressed.
//! - PWR = the AXP2101's PWRON pin. A BSS138 buffers PWRON onto GPIO 18 *inverted*: PWRON is high
//!   when idle, so GPIO 18 reads 0 idle and 1 while PWR is pressed. The PMIC itself handles the
//!   long press (power off); we only read the level and never touch its PEK settings.
//!
//! There is no reset button. A 5 ms poll with a 20 ms debounce (four equal samples) logs every
//! edge as `button: <name> down|up` and sends the KEY presses (the screen toggle) to the render
//! loop.

use esp_idf_svc::{hal::delay::FreeRtos, sys};

struct Button {
    name: &'static str,
    gpio: i32,
    /// Level (0/1) at which the button counts as pressed.
    pressed_level: i32,
    pressed: bool,
    candidate: bool,
    stable_samples: u8,
}

const DEBOUNCE_SAMPLES: u8 = 4;
const POLL_MS: u32 = 5;

/// Starts the polling thread. `on_key` is called (on the button thread) for every button event
/// press with the time in microseconds; it should only hand the event on.
pub enum ButtonEvent {
    /// KEY released before the long-press time.
    KeyShort,
    /// KEY held for `LONG_MS` (fires while still held).
    KeyLong,
    /// BOOT pressed (on the press).
    Boot,
}

const LONG_MS: i64 = 700;

pub fn spawn<F: Fn(ButtonEvent, i64) + Send + 'static>(on_key: F) {
    let mut buttons = [
        Button { name: "boot", gpio: 9, pressed_level: 0, pressed: false, candidate: false, stable_samples: 0 },
        Button { name: "key", gpio: 10, pressed_level: 0, pressed: false, candidate: false, stable_samples: 0 },
        Button { name: "pwr", gpio: 18, pressed_level: 1, pressed: false, candidate: false, stable_samples: 0 },
    ];
    for b in &buttons {
        unsafe {
            sys::gpio_reset_pin(b.gpio);
            sys::gpio_set_direction(b.gpio, sys::gpio_mode_t_GPIO_MODE_INPUT);
            // BOOT and KEY have external pull-ups, PWR is driven by the buffer: no internal pulls.
            sys::gpio_set_pull_mode(b.gpio, sys::gpio_pull_mode_t_GPIO_FLOATING);
        }
    }
    std::thread::Builder::new()
        .name("buttons".into())
        .stack_size(6144)
        .spawn(move || {
            FreeRtos::delay_ms(20);
            let idle: Vec<String> =
                buttons.iter().map(|b| format!("{}={}", b.name, unsafe { sys::gpio_get_level(b.gpio) })).collect();
            log::info!(
                "buttons: idle levels (raw GPIO) {} (expected boot=1 key=1 pwr=0; pressed is boot=0 key=0 pwr=1)",
                idle.join(" ")
            );
            let mut key_down_at: Option<i64> = None;
            let mut long_fired = false;
            loop {
                if let Some(t0) = key_down_at {
                    let now = unsafe { sys::esp_timer_get_time() };
                    if !long_fired && now - t0 >= LONG_MS * 1000 {
                        long_fired = true;
                        on_key(ButtonEvent::KeyLong, now);
                    }
                }
                for b in buttons.iter_mut() {
                    let now = unsafe { sys::gpio_get_level(b.gpio) } == b.pressed_level;
                    if now == b.pressed {
                        b.candidate = now;
                        b.stable_samples = 0;
                        continue;
                    }
                    if now != b.candidate {
                        b.candidate = now;
                        b.stable_samples = 0;
                    }
                    b.stable_samples += 1;
                    if b.stable_samples >= DEBOUNCE_SAMPLES {
                        b.pressed = now;
                        b.stable_samples = 0;
                        log::info!("button: {} {}", b.name, if now { "down" } else { "up" });
                        let t = unsafe { sys::esp_timer_get_time() };
                        if b.name == "key" {
                            if now {
                                key_down_at = Some(t);
                                long_fired = false;
                            } else {
                                if key_down_at.is_some() && !long_fired {
                                    on_key(ButtonEvent::KeyShort, t);
                                }
                                key_down_at = None;
                            }
                        } else if now && b.name == "boot" {
                            on_key(ButtonEvent::Boot, t);
                        }
                    }
                }
                FreeRtos::delay_ms(POLL_MS);
            }
        })
        .expect("buttons thread");
}
