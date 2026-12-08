//! The settings a person tunes (`shrimp_core::settings`: speed, easing, idle times, brightness),
//! kept in NVS as their `key=value` line so a reboot keeps them.

use esp_idf_svc::nvs::{EspDefaultNvsPartition, EspNvs, NvsDefault};
use shrimp_core::settings::Settings;

const NAMESPACE: &str = "shrimp";
const KEY: &str = "settings";

pub struct Store {
    nvs: EspNvs<NvsDefault>,
}

impl Store {
    pub fn open(partition: EspDefaultNvsPartition) -> anyhow::Result<Store> {
        Ok(Store {
            nvs: EspNvs::new(partition, NAMESPACE, true)?,
        })
    }

    /// The stored settings, or the defaults (nothing stored, or a line that does not read).
    pub fn load(&self) -> Settings {
        let mut buf = [0u8; 160];
        match self.nvs.get_str(KEY, &mut buf) {
            Ok(Some(line)) => Settings::from_line(line),
            Ok(None) => Settings::default(),
            Err(e) => {
                log::warn!("settings: not readable ({e}); defaults");
                Settings::default()
            }
        }
    }

    pub fn save(&mut self, s: &Settings) -> anyhow::Result<()> {
        self.nvs.set_str(KEY, &s.line())?;
        Ok(())
    }

    /// Back to the defaults: the stored line goes.
    pub fn reset(&mut self) -> anyhow::Result<()> {
        self.nvs.remove(KEY)?;
        Ok(())
    }
}
