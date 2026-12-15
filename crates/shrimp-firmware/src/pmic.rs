//! AXP2101 PMIC over I2C. Only the C6 resets its panel through ALDO3.
//! The S3 has a reset line and different supply voltages. Keep its rails as set at power-up.
//!
//! The battery ([`Pmic::battery`]) is read only: status, charger state, the fuel gauge's percent
//! and the battery voltage. Nothing here changes a charging or power setting; a measurement the
//! PMIC has not switched on (its ADC channel, its gauge) is reported as such, not switched on.
//!
//! The power key (#69, AXP2101 datasheet V1.4, 6.5.4.3 and 6.13.2): the PMIC's PWRON is the
//! middle button. REG 27H bits 3:2 are OFFLEVEL, how long a press of it powers the board off
//! (00: 4 s, 01: 6 s, the power-on default, 10: 8 s, 11: 10 s; bits 5:4 IRQLEVEL, 1:0
//! ONLEVEL); REG 22H bit 1 enables that power-off, bit 0 picks power-off (0) or restart (1).
//! [`Pmic::power_key`] reads them (never writes). The firmware's own power-off is REG 10H bit 0,
//! "Soft PWROFF" (write 1, self-clearing), set read-modify-write ([`Pmic::power_off`]): the
//! one write this module makes besides the rails.

use esp_idf_svc::hal::{delay::FreeRtos, i2c::I2cDriver};

const ADDR: u8 = 0x34;
const REG_STATUS1: u8 = 0x00;
const REG_STATUS2: u8 = 0x01;
const REG_CHIP_ID: u8 = 0x03;
const REG_GAUGE_CTRL: u8 = 0x18;
const REG_ADC_CTRL: u8 = 0x30;
const REG_VBAT_H: u8 = 0x34;
const REG_VBAT_L: u8 = 0x35;
const REG_BAT_PERCENT: u8 = 0xA4;
#[cfg(esp32c6)]
const REG_DC1_VOL: u8 = 0x82;
const REG_LDO_ONOFF0: u8 = 0x90;
#[cfg(esp32c6)]
const REG_ALDO1_VOL: u8 = 0x92; // ALDO1..4 are 0x92..0x95, 500 mV + 100 mV steps
const REG_COMMON: u8 = 0x10;
const REG_PWROFF_EN: u8 = 0x22;
const REG_KEY_LEVELS: u8 = 0x27;
const TIMEOUT: u32 = 100;

/// The power key as the PMIC is set up.
#[derive(Clone, Copy, Debug)]
pub struct PowerKey {
    /// OFFLEVEL: a press this long powers the board off (if enabled).
    pub off_ms: i64,
    /// The PMIC cuts the power itself on that long press (REG 22H bit 1).
    pub off_enabled: bool,
    /// … and restarts instead of staying off (REG 22H bit 0).
    pub restarts: bool,
    pub reg27: u8,
    pub reg22: u8,
}

/// What the PMIC says about the battery and the USB supply.
#[derive(Clone, Copy, Debug)]
pub struct Battery {
    /// USB (VBUS) present and good.
    pub usb: bool,
    /// A battery is connected.
    pub present: bool,
    /// The charger: "charging", "done", "idle" (not charging) and the like.
    pub charge: &'static str,
    /// The fuel gauge's percent (None: no battery, or the gauge is off).
    pub percent: Option<u8>,
    /// The battery voltage in mV (None: no battery, or its ADC channel is off).
    pub mv: Option<u16>,
}

impl Battery {
    /// `usb=1|battery=1|charge=charging|percent=83|mv=4012` (`-` for an unknown value).
    pub fn fields(&self) -> String {
        let opt = |v: Option<u32>| v.map_or("-".to_string(), |v| v.to_string());
        format!(
            "usb={}|battery={}|charge={}|percent={}|mv={}",
            self.usb as u8,
            self.present as u8,
            self.charge,
            opt(self.percent.map(u32::from)),
            opt(self.mv.map(u32::from))
        )
    }
}

pub struct Pmic<'d> {
    i2c: I2cDriver<'d>,
}

impl<'d> Pmic<'d> {
    pub fn new(i2c: I2cDriver<'d>) -> Self {
        Self { i2c }
    }

    pub fn read(&mut self, reg: u8) -> anyhow::Result<u8> {
        let mut b = [0u8];
        self.i2c.write_read(ADDR, &[reg], &mut b, TIMEOUT)?;
        Ok(b[0])
    }

    fn write(&mut self, reg: u8, v: u8) -> anyhow::Result<()> {
        self.i2c.write(ADDR, &[reg, v], TIMEOUT)?;
        Ok(())
    }

    pub fn init(&mut self) -> anyhow::Result<()> {
        let id = self.read(REG_CHIP_ID)?;
        log::info!("pmic: AXP2101 chip id 0x{id:02x} (expect 0x4a)");
        #[cfg(esp32c6)]
        self.init_rails()?;
        log::info!("pmic: LDO on/off 0x{:02x}", self.read(REG_LDO_ONOFF0)?);
        Ok(())
    }

    /// C6 only. DCDC1 and ALDO1..4 at 3.3 V, as in the demo.
    #[cfg(esp32c6)]
    fn init_rails(&mut self) -> anyhow::Result<()> {
        let dc1 = self.read(REG_DC1_VOL)?;
        if dc1 & 0x1f != 18 {
            log::warn!("pmic: DCDC1 reg 0x{dc1:02x}, setting 3.3 V");
            self.write(REG_DC1_VOL, (dc1 & 0xe0) | 18)?;
        }
        for i in 0..4u8 {
            let reg = REG_ALDO1_VOL + i;
            let v = self.read(reg)?;
            if v & 0x1f != 28 {
                log::warn!("pmic: ALDO{} reg 0x{v:02x}, setting 3.3 V", i + 1);
                self.write(reg, (v & 0xe0) | 28)?;
            }
        }
        // ALDO1..4 feed the panel, touch and the rest of the board: make sure they are on (the
        // demo relies on the power-on default; the panel's own ALDO3 is pulsed below).
        let on = self.read(REG_LDO_ONOFF0)?;
        if on & 0x0f != 0x0f {
            log::warn!("pmic: LDO on/off 0x{on:02x}, turning ALDO1..4 on");
            self.write(REG_LDO_ONOFF0, on | 0x0f)?;
        }
        Ok(())
    }

    /// Reads the battery state (registers as in the AXP2101 datasheet and XPowersLib: status 1
    /// bit 5 VBUS good, bit 3 battery present; status 2 bits 6:5 the current's direction and
    /// 2:0 the charger's phase; 0xA4 the gauge's percent; 0x34/0x35 VBAT in mV, 13 bits).
    pub fn battery(&mut self) -> anyhow::Result<Battery> {
        let s1 = self.read(REG_STATUS1)?;
        let s2 = self.read(REG_STATUS2)?;
        let present = s1 & 0x08 != 0;
        let charge = match (s2 >> 5) & 0x03 {
            0b01 => match s2 & 0x07 {
                0b000 => "trickle",
                0b001 => "pre-charge",
                0b010 => "charging",
                0b011 => "topping-up",
                _ => "charging",
            },
            _ => match s2 & 0x07 {
                0b100 => "done",
                _ if (s2 >> 5) & 0x03 == 0b10 => "discharging",
                _ => "idle",
            },
        };
        let gauge_on = self.read(REG_GAUGE_CTRL)? & 0x08 != 0;
        let percent = if present && gauge_on {
            Some(self.read(REG_BAT_PERCENT)?.min(100))
        } else {
            None
        };
        let vbat_on = self.read(REG_ADC_CTRL)? & 0x01 != 0;
        let mv = if present && vbat_on {
            let h = self.read(REG_VBAT_H)? & 0x1f;
            let l = self.read(REG_VBAT_L)?;
            Some(((h as u16) << 8) | l as u16)
        } else {
            None
        };
        Ok(Battery {
            usb: s1 & 0x20 != 0,
            present,
            charge,
            percent,
            mv,
        })
    }

    /// Reads the power key's settings (REG 27H, 22H).
    pub fn power_key(&mut self) -> anyhow::Result<PowerKey> {
        let reg27 = self.read(REG_KEY_LEVELS)?;
        let reg22 = self.read(REG_PWROFF_EN)?;
        Ok(PowerKey {
            off_ms: [4000, 6000, 8000, 10_000][((reg27 >> 2) & 0x03) as usize],
            off_enabled: reg22 & 0x02 != 0,
            restarts: reg22 & 0x01 != 0,
            reg27,
            reg22,
        })
    }

    /// Switches the power off: REG 10H bit 0 set, the other bits as read. `dry`: reads the
    /// register and says what it would write, writes nothing. Returns (read, to write).
    pub fn power_off(&mut self, dry: bool) -> anyhow::Result<(u8, u8)> {
        let v = self.read(REG_COMMON)?;
        let w = v | 0x01;
        if dry {
            log::info!("NUM|power_off|dry|reg10_read=0x{v:02x}|would_write=0x{w:02x}");
        } else {
            log::info!("NUM|power_off|real|reg10_read=0x{v:02x}|write=0x{w:02x}");
            self.write(REG_COMMON, w)?;
        }
        Ok((v, w))
    }

    #[cfg(esp32c6)]
    fn aldo3(&mut self, on: bool) -> anyhow::Result<()> {
        let v = self.read(REG_LDO_ONOFF0)?;
        self.write(REG_LDO_ONOFF0, if on { v | 0x04 } else { v & !0x04 })
    }

    /// Panel "reset": ALDO3 on, off, on, 100 ms apart (as in the reference demo).
    #[cfg(esp32c6)]
    pub fn reset_panel(&mut self) -> anyhow::Result<()> {
        self.aldo3(true)?;
        FreeRtos::delay_ms(100);
        self.aldo3(false)?;
        FreeRtos::delay_ms(100);
        self.aldo3(true)?;
        FreeRtos::delay_ms(100);
        Ok(())
    }

    #[cfg(esp32s3)]
    pub fn reset_panel(&mut self) -> anyhow::Result<()> {
        use crate::board::LCD_RESET;
        use esp_idf_svc::sys::{self, esp};
        // Keep RESET driven high after the pulse, including while the display sleeps.
        unsafe {
            esp!(sys::gpio_set_direction(
                LCD_RESET,
                sys::gpio_mode_t_GPIO_MODE_OUTPUT
            ))?;
            esp!(sys::gpio_set_level(LCD_RESET, 0))?;
            FreeRtos::delay_ms(20);
            esp!(sys::gpio_set_level(LCD_RESET, 1))?;
            FreeRtos::delay_ms(120);
        }
        Ok(())
    }
}
