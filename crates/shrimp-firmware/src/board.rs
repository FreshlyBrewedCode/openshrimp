//! Waveshare Touch AMOLED 2.16 wiring. ESP-IDF supplies the chip cfg from the
//! Cargo target. Keep the identity used to accept updates beside that wiring.

use esp_idf_svc::hal::gpio::{self, AnyIOPin};

pub struct Pins {
    pub sda: AnyIOPin<'static>,
    pub scl: AnyIOPin<'static>,
    pub touch_int: AnyIOPin<'static>,
    pub touch_rst: AnyIOPin<'static>,
}

#[cfg(esp32c6)]
mod c6;
#[cfg(esp32c6)]
pub use c6::*;

#[cfg(esp32s3)]
mod s3;
#[cfg(esp32s3)]
pub use s3::*;
