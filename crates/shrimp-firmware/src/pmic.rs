//! AXP2101 PMIC over I2C: the panel's supply (ALDO3) must be on, and Waveshare's demo power-cycles
//! it as the panel's reset (the panel has no reset GPIO). Only volatile PMIC registers are touched.

use esp_idf_svc::hal::{delay::FreeRtos, i2c::I2cDriver};

const ADDR: u8 = 0x34;
const REG_CHIP_ID: u8 = 0x03;
const REG_DC1_VOL: u8 = 0x82;
const REG_LDO_ONOFF0: u8 = 0x90;
const REG_ALDO1_VOL: u8 = 0x92; // ALDO1..4 are 0x92..0x95, 500 mV + 100 mV steps
const TIMEOUT: u32 = 100;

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

    /// Same rails as Waveshare's demo: DCDC1 and ALDO1..4 at 3.3 V (only written if different).
    pub fn init(&mut self) -> anyhow::Result<()> {
        let id = self.read(REG_CHIP_ID)?;
        log::info!("pmic: AXP2101 chip id 0x{id:02x} (expect 0x4a)");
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
        log::info!("pmic: LDO on/off 0x{:02x}", self.read(REG_LDO_ONOFF0)?);
        Ok(())
    }

    fn aldo3(&mut self, on: bool) -> anyhow::Result<()> {
        let v = self.read(REG_LDO_ONOFF0)?;
        self.write(REG_LDO_ONOFF0, if on { v | 0x04 } else { v & !0x04 })
    }

    /// Panel "reset": ALDO3 on, off, on, 100 ms apart (as in the reference demo).
    pub fn panel_power_cycle(&mut self) -> anyhow::Result<()> {
        self.aldo3(true)?;
        FreeRtos::delay_ms(100);
        self.aldo3(false)?;
        FreeRtos::delay_ms(100);
        self.aldo3(true)?;
        FreeRtos::delay_ms(100);
        Ok(())
    }
}
