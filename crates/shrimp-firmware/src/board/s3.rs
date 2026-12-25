use super::*;
pub use shrimp_core::update::{BOARD_S3 as BOARD, CHIP_S3 as CHIP};
pub const DEVICE: &str = "shrimp-s3";

pub const BOOT: i32 = 0;
pub const PWR: i32 = 16; // SYS_OUT, inverted PWRON
pub const KEY: i32 = 18;
pub const LCD_CS: i32 = 12;
pub const LCD_CLK: i32 = 38;
pub const LCD_DATA: [i32; 4] = [4, 5, 6, 7];
pub const LCD_RESET: i32 = 39;
pub const MADCTL: u8 = 0xa0; // Waveshare's 01_HelloWorld
pub const MCLK: i32 = 42;
pub const BCLK: i32 = 9;
pub const LRCK: i32 = 45;
pub const DIN: i32 = 10; // ES7210 ASDOUT, not the speaker's DSDIN
pub const SPEAKER_DOUT: i32 = 8; // ES8311 DSDIN
pub const SPEAKER_AMP: i32 = 46; // NS4150B CTRL, high is on

pub fn pins(p: gpio::Pins) -> Pins {
    Pins {
        sda: p.gpio15.into(),
        scl: p.gpio14.into(),
        touch_int: p.gpio11.into(),
        touch_rst: p.gpio40.into(),
    }
}

// Stack budgets in bytes. Checked against the ELF by stack-check.py.
// With the tailnet client running one login left 516 bytes of 16 KB (spike #381).
pub const LINK_STACK: usize = 20 * 1024;
pub const CONSOLE_STACK: usize = 6 * 1024;
pub const TOUCH_STACK: usize = 6 * 1024;
