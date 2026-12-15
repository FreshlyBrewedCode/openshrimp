use super::*;
pub use shrimp_core::update::{BOARD_C6 as BOARD, CHIP_C6 as CHIP};
pub const DEVICE: &str = "shrimp-c6";

pub const BOOT: i32 = 9;
pub const PWR: i32 = 18;
pub const KEY: i32 = 10;
// The C6 demo's stale CS define says 5. That's touch INT.
pub const LCD_CS: i32 = 15;
pub const LCD_CLK: i32 = 0;
pub const LCD_DATA: [i32; 4] = [1, 2, 3, 4];
pub const MADCTL: u8 = 0x30;
pub const MCLK: i32 = 19;
pub const BCLK: i32 = 20;
pub const LRCK: i32 = 22;
pub const DIN: i32 = 21;

pub fn pins(p: gpio::Pins) -> Pins {
    Pins {
        sda: p.gpio8.into(),
        scl: p.gpio7.into(),
        touch_int: p.gpio5.into(),
        touch_rst: p.gpio11.into(),
    }
}

// Stack budgets in bytes. Checked against the ELF by stack-check.py.
pub const LINK_STACK: usize = 12 * 1024;
pub const CONSOLE_STACK: usize = 4 * 1024;
pub const TOUCH_STACK: usize = 4 * 1024;
