//! Device setup over USB, the firmware's half (`shrimp_core::setup` has the rules): the setup
//! record in NVS and the migration at boot.
//!
//! **The migration** (the desk board's): a firmware built with `OPENSHRIMP_WIFI_SSID`,
//! `OPENSHRIMP_WIFI_PASS` and `OPENSHRIMP_WS_URL` (`with-env.sh`, today's private builds) writes
//! them into the record on the first boot that finds none, and from then on the record wins. A
//! firmware built without them (the default: CI, shared images) reads the record, or shows "Set
//! me up over USB" when there is none. Only the keys `setup` and `wifi` (the saved networks) are
//! written; the device key, the version 2 binding, the pinned hub and the settings are never
//! touched.

use esp_idf_svc::nvs::{EspDefaultNvsPartition, EspNvs, NvsDefault};
use shrimp_core::link::store::NAMESPACE;
use shrimp_core::setup::{self, Boot, List, Net, Wifi};

use crate::keys::Nvs;

/// This build's own values, if it was built with any (the migration build).
const BUILD_SSID: Option<&str> = option_env!("OPENSHRIMP_WIFI_SSID");
const BUILD_PASS: Option<&str> = option_env!("OPENSHRIMP_WIFI_PASS");
const BUILD_URL: Option<&str> = option_env!("OPENSHRIMP_WS_URL");

/// Whether this build carries values of its own, as a marker in the image: `image.sh` refuses an
/// image that says `baked` (an update image leaves the machine; build-time Wi-Fi and hub values
/// must never go with it) and wants to find the marker at all. The same length either way.
static BUILD_SETUP_MARK: [u8; 24] =
    if BUILD_SSID.is_some() || BUILD_PASS.is_some() || BUILD_URL.is_some() {
        *b"shrimp-build-setup:baked"
    } else {
        *b"shrimp-build-setup:empty"
    };

pub struct Record {
    nvs: EspNvs<NvsDefault>,
}

impl Record {
    pub fn open(partition: EspDefaultNvsPartition) -> anyhow::Result<Record> {
        Ok(Record {
            nvs: EspNvs::new(partition, NAMESPACE, true)?,
        })
    }

    /// The values to start with, after the migration rule (and its write). Also whether this
    /// build carries values of its own, and the saved networks. Nothing here logs a value: only
    /// where it came from.
    pub fn boot(&mut self) -> (Boot, bool, List) {
        // Keeps the marker in the image (the linker drops what nothing reads).
        core::hint::black_box(&BUILD_SETUP_MARK);
        let baked = baked();
        let has_baked = baked.is_some();
        let loaded = setup::load(&Nvs(&self.nvs));
        let what = match &loaded {
            setup::Loaded::None => "none",
            setup::Loaded::Some(_) => "a record",
            setup::Loaded::Malformed => "a damaged record",
            setup::Loaded::Unreadable => "nothing readable",
        };
        let list = setup::load_list_for(&mut Nvs(&self.nvs), &loaded).unwrap_or_else(|e| {
            log::warn!("setup: the saved networks were not cleared ({e})");
            List::Unreadable
        });
        let saved = match &list {
            List::None => "none".into(),
            List::Some(l) => l.len().to_string(),
            List::Malformed => "damaged".into(),
            List::Unreadable => "unreadable".into(),
        };
        let b = setup::boot(loaded, baked);
        if b.write {
            if let Some(n) = &b.net {
                match setup::save(&mut Nvs(&self.nvs), n) {
                    Ok(()) => log::info!("setup: this build's Wi-Fi and hub written to NVS (the migration); NVS wins from now on"),
                    Err(e) => log::warn!("setup: writing this build's values failed ({e}); used for this boot only"),
                }
            }
        }
        log::info!(
            "NUM|setup|boot|nvs={what}|source={}|baked={has_baked}|set_up={}|list={saved}",
            b.source.name(),
            b.net.is_some()
        );
        (b, has_baked, list)
    }

    /// The values to start with when there is no record to read (storage is off in safe mode,
    /// or the namespace did not open): this build's own, for this boot only, never written.
    pub fn boot_without() -> (Boot, bool, List) {
        let baked = baked();
        let has_baked = baked.is_some();
        let b = setup::boot(setup::Loaded::Unreadable, baked);
        log::info!(
            "NUM|setup|boot|nvs=off|source={}|baked={has_baked}|set_up={}",
            b.source.name(),
            b.net.is_some()
        );
        (b, has_baked, List::Unreadable)
    }

    pub fn save(&mut self, n: &Net, list: Option<&[Wifi]>) -> anyhow::Result<()> {
        setup::save_all(&mut Nvs(&self.nvs), n, list)?;
        Ok(())
    }

    /// What is left after a network was forgotten.
    pub fn save_forgotten(&mut self, n: Option<&Net>, list: &[Wifi]) -> anyhow::Result<()> {
        setup::save_forgotten(&mut Nvs(&self.nvs), n, list)?;
        Ok(())
    }

    pub fn clear(&mut self) -> anyhow::Result<()> {
        setup::clear(&mut Nvs(&self.nvs))?;
        Ok(())
    }
}

/// This build's own values, if it carries usable ones (the migration build).
fn baked() -> Option<Net> {
    match Net::from_build(BUILD_SSID, BUILD_PASS, BUILD_URL) {
        None => None,
        Some(Ok(n)) => Some(n),
        Some(Err(e)) => {
            log::warn!("setup: this build's values are not usable ({})", e.code());
            None
        }
    }
}
