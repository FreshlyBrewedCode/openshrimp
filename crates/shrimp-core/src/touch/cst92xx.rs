//! The C6 board's touch controller: a Hynitron **CST9220** (it says so itself; Waveshare's board
//! code names it CST9217, the same CST92xx protocol, and both ids are known here). Pure: the bytes
//! the firmware's driver reads become a [`Report`], and a report a [`super::Sample`] on the
//! screen. The bus (I2C at [`ADDR`] on the PMIC's bus, the interrupt on GPIO 5, reset on GPIO
//! 11) is the firmware's (`crates/shrimp-firmware/src/touch.rs`).
//!
//! **Sources** (no datasheet is public): Waveshare's own board code for this board,
//! `02_Example/XiaoZhi-v2.2.5/main/boards/waveshare/esp32-c6-touch-amoled-2.16/` in
//! `waveshareteam/ESP32-C6-Touch-AMOLED-2.16` (`esp_lcd_touch_cst9217`, INT 5, RST 11, `swap_xy`
//! and `mirror_y`); its Arduino example `08_LVGL_V8_Test/lcd_touch.cpp` (the same report, the
//! same mapping written out); Waveshare's component `esp_lcd_touch_cst9217`
//! (`waveshareteam/Waveshare-ESP32-components`); LilyGo's `SensorLib` `TouchDrvCST92xx` (the
//! command registers, sleep, the read acknowledge, both chip ids). Spike #88 found the chip
//! answering at 0x5A on the board.
//!
//! **The report** (16-bit register `0xD000`, 5 bytes per point plus 5, the first point at byte
//! 0, a further point `i` at `5·i + 2`): byte 6 is `0xAB` in a valid report; byte 5's low seven
//! bits count the points; a point's first byte holds the finger id (high nibble) and its event
//! (low nibble, `0x06` while it touches); x is `b1 << 4 | b3 >> 4`, y `b2 << 4 | b3 & 0x0F`, in
//! the panel's 480 pixels, in the controller's own orientation.
//!
//! **To verify on the board** (the night window's list, `docs/agents/firmware.md`): the
//! orientation ([`Map::BOARD`]), whether the read wants the acknowledge write, how often it
//! reports while a finger rests and whether a lift always reports (none of the sources says).

use super::Sample;

/// The chip's I2C address.
pub const ADDR: u8 = 0x5A;
/// The report's register.
pub const REG_REPORT: [u8; 2] = [0xD0, 0x00];
/// What a valid report carries at byte 6, and the acknowledge written after a read
/// (`[0xD0, 0x00, ACK]`, SensorLib's way; Waveshare's drivers do without).
pub const ACK: u8 = 0xAB;
/// One point and the header: enough to count the contacts.
pub const REPORT_LEN: usize = 10;
/// Into the command mode (the registers below answer there; a reset leaves it).
pub const CMD_MODE: [u8; 2] = [0xD1, 0x01];
/// Sleep (in the command mode); only a reset wakes it.
pub const CMD_SLEEP: [u8; 2] = [0xD1, 0x05];
/// Four bytes: the check code (`0xCACA` in the high half when the firmware is good).
pub const REG_CHECKCODE: [u8; 2] = [0xD1, 0xFC];
/// Four bytes: the resolution, x then y, little-endian.
pub const REG_RESOLUTION: [u8; 2] = [0xD1, 0xF8];
/// Four bytes: the project id, then the chip type (little-endian at bytes 2 and 3).
pub const REG_PROJECT: [u8; 2] = [0xD2, 0x04];
pub const CHIP_CST9217: u16 = 0x9217;
pub const CHIP_CST9220: u16 = 0x9220;
/// The event of a point that touches.
const TOUCHING: u8 = 0x06;
/// The panel's pixels on each side.
pub const PANEL_PX: u16 = 480;

/// A report: how many contacts, and the first one in the controller's coordinates (pixels).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Report {
    pub contacts: u8,
    pub x: u16,
    pub y: u16,
}

/// The bytes of a read at [`REG_REPORT`] as a report; None when they are no report (byte 6 is
/// not [`ACK`]: the controller had nothing, or the read came too early).
pub fn parse(b: &[u8; REPORT_LEN]) -> Option<Report> {
    if b[6] != ACK || b[0] == ACK {
        return None;
    }
    let count = b[5] & 0x7F;
    let x = ((b[1] as u16) << 4) | (b[3] >> 4) as u16;
    let y = ((b[2] as u16) << 4) | (b[3] & 0x0F) as u16;
    // A first point that lifted while another still touches counts as two (a palm, not a tap).
    let contacts = match count {
        0 => 0,
        1 if b[0] & 0x0F != TOUCHING => 0,
        n => n,
    };
    Some(Report { contacts, x, y })
}

/// The chip type in the four bytes of [`REG_PROJECT`].
pub fn chip(project: &[u8; 4]) -> u16 {
    u16::from_le_bytes([project[2], project[3]])
}

/// How the controller's axes sit on the screen: swap x and y first, then mirror.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Map {
    pub swap: bool,
    pub mirror_x: bool,
    pub mirror_y: bool,
}

impl Map {
    /// This board, from both of Waveshare's sources: the screen's x is the controller's y
    /// mirrored, the screen's y its x (XiaoZhi's `swap_xy` + `mirror_y`, applied mirror first;
    /// the Arduino example's `x = 480 - y_raw`, `y = x_raw`). To verify on the board.
    pub const BOARD: Map = Map {
        swap: true,
        mirror_x: true,
        mirror_y: false,
    };

    /// From three bits (`tune touch_map=`, for the board): 1 swap, 2 mirror x, 4 mirror y.
    pub fn from_bits(b: u8) -> Map {
        Map {
            swap: b & 1 != 0,
            mirror_x: b & 2 != 0,
            mirror_y: b & 4 != 0,
        }
    }

    pub fn bits(self) -> u8 {
        self.swap as u8 | (self.mirror_x as u8) << 1 | (self.mirror_y as u8) << 2
    }

    /// A report on the screen, in design units (two pixels each).
    pub fn sample(self, r: &Report) -> Sample {
        let max = (PANEL_PX - 1) as f32;
        let (mut x, mut y) = (r.x.min(PANEL_PX - 1) as f32, r.y.min(PANEL_PX - 1) as f32);
        if self.swap {
            core::mem::swap(&mut x, &mut y);
        }
        if self.mirror_x {
            x = max - x;
        }
        if self.mirror_y {
            y = max - y;
        }
        Sample {
            contacts: r.contacts,
            x: x / 2.0,
            y: y / 2.0,
        }
    }
}
