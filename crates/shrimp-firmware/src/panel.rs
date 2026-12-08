//! CO5300 AMOLED over QSPI through ESP-IDF's esp_lcd SPI panel IO (raw esp-idf-sys bindings; the
//! vendor sh8601/co5300 C component is not needed: we send the commands ourselves).
//! QSPI framing: a 32-bit "command" word = opcode << 24 | DCS command << 8, sent on one line;
//! opcode 0x02 writes parameters (one line), 0x32 writes pixels (four lines), 0x03 reads.

// The ESP-IDF config structs are bindgen structs with unions and many fields: filled field by
// field after `Default::default()`, as ESP-IDF's own examples do.
#![allow(clippy::field_reassign_with_default)]

use core::{
    ffi::c_void,
    ptr,
    sync::atomic::{AtomicU32, Ordering},
};
use esp_idf_svc::sys::{self, esp, EspError};

pub const H: i32 = 480;

/// CS is GPIO 15. Waveshare's ESP-IDF demo has a stale `BSP_LCD_CS (GPIO_NUM_5)` define in
/// user_config.h, but its DisplayPort constructor defaults to cs = 15 (and touch INT = 5), as do the
/// Arduino demos and XiaoZhi's board config. Phase 1 used 5: the panel never saw a command.
const PIN_CS: i32 = 15;
const PIN_CLK: i32 = 0;
const PIN_D: [i32; 4] = [1, 2, 3, 4];

static DONE: AtomicU32 = AtomicU32::new(0);

unsafe extern "C" fn on_color_done(
    _io: sys::esp_lcd_panel_io_handle_t,
    _ev: *mut sys::esp_lcd_panel_io_event_data_t,
    _ctx: *mut c_void,
) -> bool {
    DONE.fetch_add(1, Ordering::Release);
    false
}

/// Init sequence from Waveshare's ESP-IDF demo for this board: (cmd, params, delay ms after).
const INIT: &[(u8, &[u8], u32)] = &[
    (0x01, &[], 200),   // software reset (the panel has no reset GPIO)
    (0x11, &[], 600),   // sleep out
    (0xFE, &[0x20], 0), // vendor page 0x20
    (0x19, &[0x10], 0),
    (0x1C, &[0xA0], 0),
    (0xFE, &[0x00], 0), // back to the user command page
    (0xC4, &[0x80], 0), // SPI mode control
    (0x3A, &[0x55], 0), // COLMOD: 16 bpp RGB565
    (0x35, &[0x00], 0), // tearing effect line on (V-blank)
    (0x36, &[0x30], 0), // MADCTL as in the demo
    (0x53, &[0x20], 0), // brightness control on
    (0x51, &[0xFF], 0), // brightness
    (0x63, &[0xFF], 0), // HBM brightness
    (0x2A, &[0x00, 0x00, 0x01, 0xDF], 0),
    (0x2B, &[0x00, 0x00, 0x01, 0xDF], 0),
    (0x29, &[], 100), // display on
];

pub struct Panel {
    io: sys::esp_lcd_panel_io_handle_t,
    queued: u32,
}

impl Panel {
    /// Creates the SPI bus and panel IO. `max_transfer` is the largest single pixel push in bytes.
    pub fn new(pclk_hz: u32, max_transfer: usize) -> Result<Self, EspError> {
        let mut bus: sys::spi_bus_config_t = Default::default();
        bus.sclk_io_num = PIN_CLK;
        bus.__bindgen_anon_1.data0_io_num = PIN_D[0];
        bus.__bindgen_anon_2.data1_io_num = PIN_D[1];
        bus.__bindgen_anon_3.data2_io_num = PIN_D[2];
        bus.__bindgen_anon_4.data3_io_num = PIN_D[3];
        bus.data4_io_num = -1;
        bus.data5_io_num = -1;
        bus.data6_io_num = -1;
        bus.data7_io_num = -1;
        bus.max_transfer_sz = max_transfer as i32;
        esp!(unsafe {
            sys::spi_bus_initialize(
                sys::spi_host_device_t_SPI2_HOST,
                &bus,
                sys::spi_common_dma_t_SPI_DMA_CH_AUTO,
            )
        })?;
        Ok(Self {
            io: Self::open(pclk_hz)?,
            queued: 0,
        })
    }

    fn open(pclk_hz: u32) -> Result<sys::esp_lcd_panel_io_handle_t, EspError> {
        let mut cfg: sys::esp_lcd_panel_io_spi_config_t = Default::default();
        cfg.cs_gpio_num = PIN_CS;
        cfg.dc_gpio_num = -1;
        cfg.spi_mode = 0;
        cfg.pclk_hz = pclk_hz;
        cfg.trans_queue_depth = 4;
        cfg.on_color_trans_done = Some(on_color_done);
        cfg.lcd_cmd_bits = 32;
        cfg.lcd_param_bits = 8;
        cfg.flags.set_quad_mode(1);
        let mut io = ptr::null_mut();
        esp!(unsafe {
            sys::esp_lcd_new_panel_io_spi(
                sys::spi_host_device_t_SPI2_HOST as sys::esp_lcd_spi_bus_handle_t,
                &cfg,
                &mut io,
            )
        })?;
        Ok(io)
    }

    pub fn cmd(&mut self, c: u8, params: &[u8]) -> Result<(), EspError> {
        let p = if params.is_empty() {
            ptr::null()
        } else {
            params.as_ptr() as *const c_void
        };
        esp!(unsafe {
            sys::esp_lcd_panel_io_tx_param(
                self.io,
                (0x02 << 24) | ((c as i32) << 8),
                p,
                params.len(),
            )
        })
    }

    pub fn init(&mut self) -> Result<(), EspError> {
        for (c, p, d) in INIT {
            self.cmd(*c, p)?;
            if *d > 0 {
                esp_idf_svc::hal::delay::FreeRtos::delay_ms(*d);
            }
        }
        Ok(())
    }

    /// The brightness (DCS 0x51, 0…255): one short command, cheap enough to fade with.
    pub fn brightness(&mut self, v: u8) -> Result<(), EspError> {
        self.cmd(0x51, &[v])
    }

    /// The panel off, as spike #9 did it (confirmed on the board): brightness 0, display off
    /// (0x28), sleep in (0x10).
    pub fn sleep(&mut self) -> Result<(), EspError> {
        self.brightness(0)?;
        self.cmd(0x28, &[])?;
        self.cmd(0x10, &[])
    }

    /// Out of sleep (0x11) and the 130 ms the spike waited before drawing; the display stays
    /// off until [`Panel::display_on`], so the redraw is not seen half-way.
    pub fn sleep_out(&mut self) -> Result<(), EspError> {
        self.cmd(0x11, &[])?;
        esp_idf_svc::hal::delay::FreeRtos::delay_ms(130);
        Ok(())
    }

    /// Display on (0x29).
    pub fn display_on(&mut self) -> Result<(), EspError> {
        self.cmd(0x29, &[])
    }

    /// Queue a pixel push into the window (x, y, w, h). Returns before the DMA finishes; the next
    /// `cmd` (the next window) blocks until it has. The buffer must stay untouched until then.
    /// The CO5300 wants even window starts and sizes.
    pub fn push(&mut self, x: i32, y: i32, w: i32, h: i32, px: &[u16]) -> Result<(), EspError> {
        self.window(x, y, w, h)?;
        self.color(0x2C, px)
    }

    /// Sets the write window (column and row address).
    pub fn window(&mut self, x: i32, y: i32, w: i32, h: i32) -> Result<(), EspError> {
        let (x1, y1) = (x + w - 1, y + h - 1);
        self.cmd(0x2A, &[(x >> 8) as u8, x as u8, (x1 >> 8) as u8, x1 as u8])?;
        self.cmd(0x2B, &[(y >> 8) as u8, y as u8, (y1 >> 8) as u8, y1 as u8])
    }

    /// Queues pixel data for the current window: `cmd` 0x2C (memory write, starts at the window's
    /// first pixel) or 0x3C (memory continuous write: carries on after the last pixel written; the
    /// CO5300 datasheet lists it, and Waveshare's SH8601 sibling driver uses it for chunked
    /// writes). With 0x3C a window can be filled by several pushes without a new window command in
    /// between, and without the wait for the previous DMA that a command forces.
    pub fn color(&mut self, cmd: u8, px: &[u16]) -> Result<(), EspError> {
        self.queued = self.queued.wrapping_add(1);
        esp!(unsafe {
            sys::esp_lcd_panel_io_tx_color(
                self.io,
                (0x32 << 24) | ((cmd as i32) << 8),
                px.as_ptr() as *const c_void,
                px.len() * 2,
            )
        })
    }

    /// Wait until every queued pixel push has left the wire.
    pub fn wait_idle(&self) {
        while DONE.load(Ordering::Acquire) != self.queued {
            core::hint::spin_loop();
        }
    }
}
