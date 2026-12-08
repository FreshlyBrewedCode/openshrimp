//! The three buttons on the board's top edge, read by polling (spike #9's `buttons.rs`).
//!
//! What each one does is the core's one table ([`shrimp_core::buttons::TABLE`]): seen from the
//! front (screen towards you, USB-C at the bottom), left to right **BOOT, PWR, KEY** are
//! **top** (up, the pane above, the first option), **middle** (select, back; long: dismiss),
//! **bottom** (down, the pane below, the second option). The first playtest (#58) confirmed the
//! order: the log said `boot` for the left button, and an ask answered with it took the first
//! option.
//!
//! | Button | Where  | Wired to                                  | Pressed reads | Action |
//! | ------ | ------ | ----------------------------------------- | ------------- | ------ |
//! | BOOT   | left   | GPIO 9, 10 K pull-up (a strapping pin)    | 0             | top    |
//! | PWR    | middle | the AXP2101's PWRON, inverted onto GPIO 18 | 1             | middle |
//! | KEY    | right  | GPIO 10, 10 K pull-up                     | 0             | bottom |
//!
//! A 5 ms poll, a 20 ms debounce (four equal samples). A press held for [`LONG_PRESS_MS`] fires
//! as long while still held (the release then does nothing); a shorter one fires as short on
//! the release: the lab's `useButtonKeys`. Every edge is logged (`button: boot (left) down`), so
//! the physical order can be checked in the log. The PMIC keeps PWR's own long press (power off,
//! seconds); a button held at start (KEY, the right one, for the boot gesture) counts only after
//! its release.

use std::sync::mpsc::Sender;

use esp_idf_svc::{hal::delay::FreeRtos, sys};

use shrimp_core::buttons::{Button, Physical, TABLE};

use crate::{now_us, Event};

/// The lab's `LONG_PRESS_MS` (`packages/lab/src/sim/Device.tsx`); not a token yet.
pub const LONG_PRESS_MS: i64 = 500;
const DEBOUNCE_SAMPLES: u8 = 4;
const POLL_MS: u32 = 5;

struct Pin {
    name: &'static str,
    place: Physical,
    gpio: i32,
    /// The level that means pressed.
    pressed_level: i32,
    button: Button,
    pressed: bool,
    candidate: bool,
    stable: u8,
    /// Held since this time (µs); None if released or held since start.
    down_at: Option<i64>,
    long_fired: bool,
}

impl Pin {
    fn new(physical: Physical, gpio: i32, pressed_level: i32) -> Pin {
        let row = TABLE.iter().find(|r| r.physical == physical).unwrap();
        Pin {
            name: row.pin,
            place: physical,
            button: row.button,
            gpio,
            pressed_level,
            pressed: false,
            candidate: false,
            stable: 0,
            down_at: None,
            long_fired: false,
        }
    }

    fn read(&self) -> bool {
        unsafe { sys::gpio_get_level(self.gpio) == self.pressed_level }
    }
}

/// Starts the polling thread; presses reach the main loop as [`Event::Button`].
pub fn start(tx: Sender<Event>) -> anyhow::Result<()> {
    let mut pins = [
        Pin::new(Physical::Left, 9, 0),    // BOOT
        Pin::new(Physical::Middle, 18, 1), // PWR
        Pin::new(Physical::Right, 10, 0),  // KEY
    ];
    for p in &pins {
        unsafe {
            sys::gpio_reset_pin(p.gpio);
            sys::gpio_set_direction(p.gpio, sys::gpio_mode_t_GPIO_MODE_INPUT);
            // BOOT and KEY have external pull-ups, PWR is driven by the buffer.
            sys::gpio_set_pull_mode(p.gpio, sys::gpio_pull_mode_t_GPIO_FLOATING);
        }
    }
    std::thread::Builder::new()
        .name("buttons".into())
        .stack_size(3072)
        .spawn(move || {
            FreeRtos::delay_ms(20);
            // A button held now (KEY after the boot gesture) is pressed, but not a press.
            for p in pins.iter_mut() {
                p.pressed = p.read();
                p.candidate = p.pressed;
            }
            log::info!(
                "buttons: boot={} pwr={} key={} held at start (left to right: boot, pwr, key = top, middle, bottom)",
                pins[0].pressed,
                pins[1].pressed,
                pins[2].pressed
            );
            loop {
                let t = now_us();
                for p in pins.iter_mut() {
                    if let Some(t0) = p.down_at {
                        if !p.long_fired && t - t0 >= LONG_PRESS_MS * 1000 {
                            p.long_fired = true;
                            let _ = tx.send(Event::Button(p.button, true, t));
                        }
                    }
                    let level = p.read();
                    if level == p.pressed {
                        p.candidate = level;
                        p.stable = 0;
                        continue;
                    }
                    if level != p.candidate {
                        p.candidate = level;
                        p.stable = 0;
                    }
                    p.stable += 1;
                    if p.stable < DEBOUNCE_SAMPLES {
                        continue;
                    }
                    p.pressed = level;
                    p.stable = 0;
                    log::info!(
                        "button: {} ({}) {}",
                        p.name,
                        p.place.name(),
                        if level { "down" } else { "up" }
                    );
                    if level {
                        p.down_at = Some(t);
                        p.long_fired = false;
                    } else {
                        if p.down_at.is_some() && !p.long_fired {
                            let _ = tx.send(Event::Button(p.button, false, t));
                        }
                        p.down_at = None;
                    }
                }
                FreeRtos::delay_ms(POLL_MS);
            }
        })?;
    Ok(())
}
