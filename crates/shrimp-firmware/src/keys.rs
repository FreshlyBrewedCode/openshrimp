//! The board's identity (ADR 0009): an Ed25519 seed drawn once from the hardware RNG and kept in
//! NVS, and the id of the hub it is bound to (the first hub that let it in). The seed is never
//! logged or sent; the public key goes to the log once per boot (the line `flash.sh` turns into
//! a `device add` command and redacts) and in every `hello`.
//!
//! The key is readable with physical access (no flash encryption, no eFuses): ADR 0009 accepts
//! that; the identity is a login, not a vault.

use esp_idf_svc::{
    nvs::{EspDefaultNvsPartition, EspNvs, NvsDefault},
    sys,
};
use shrimp_core::sign_in::{HubId, Identity, HUB_ID_LEN};

const NAMESPACE: &str = "shrimp";
const SEED: &str = "seed";
const HUB: &str = "hub_id";
/// Fresh seeds tried before giving up (a working RNG never needs a second).
const ATTEMPTS: usize = 8;

pub struct Keys {
    nvs: EspNvs<NvsDefault>,
    pub identity: Identity,
    /// The hub this board signs in to; None until the first hub lets it in.
    pub hub: Option<HubId>,
}

/// 32 bytes from the hardware RNG. Callers make sure the RNG has entropy: Wi-Fi is started
/// (the radio feeds it), or `bootloader_random_enable` runs around the call.
fn random_seed() -> [u8; 32] {
    let mut seed = [0u8; 32];
    unsafe { sys::esp_fill_random(seed.as_mut_ptr().cast(), seed.len()) };
    seed
}

impl Keys {
    /// Loads the seed, or draws and stores a new one. `radio_on`: Wi-Fi is started, so the RNG
    /// is a true RNG; otherwise the SAR ADC entropy source is switched on for the draw.
    pub fn load(partition: EspDefaultNvsPartition, radio_on: bool) -> anyhow::Result<Self> {
        let nvs = EspNvs::new(partition, NAMESPACE, true)?;
        let mut buf = [0u8; 32];
        let stored = match nvs.get_blob(SEED, &mut buf)? {
            Some(b) if b.len() == 32 => match Identity::from_seed(&buf) {
                Ok(id) => Some(id),
                Err(e) => {
                    log::warn!("keys: the stored seed is unusable ({e:?}); drawing a new key");
                    None
                }
            },
            Some(_) => {
                log::warn!("keys: the stored seed has the wrong length; drawing a new key");
                None
            }
            None => None,
        };
        buf.fill(0);
        let identity = match stored {
            Some(id) => id,
            None => {
                let t = crate::now_us();
                let id = Self::generate(radio_on)?;
                nvs.set_blob(SEED, id.seed())?;
                // A new key is a new identity: whatever hub the old one knew is gone with it.
                nvs.remove(HUB)?;
                log::info!(
                    "keys: new device key generated and stored (radio on: {radio_on}, {} ms)",
                    (crate::now_us() - t) / 1000
                );
                id
            }
        };
        let mut hub = [0u8; HUB_ID_LEN];
        let hub = match nvs.get_blob(HUB, &mut hub)? {
            Some(b) if b.len() == HUB_ID_LEN => Some(hub),
            _ => None,
        };
        Ok(Self { nvs, identity, hub })
    }

    fn generate(radio_on: bool) -> anyhow::Result<Identity> {
        if !radio_on {
            unsafe { sys::bootloader_random_enable() };
        }
        let mut result = Err(anyhow::anyhow!("keys: no usable seed from the RNG"));
        for attempt in 1..=ATTEMPTS {
            let mut seed = random_seed();
            let r = Identity::from_seed(&seed);
            seed.fill(0);
            match r {
                Ok(id) => {
                    result = Ok(id);
                    break;
                }
                Err(e) => log::warn!("keys: seed {attempt} refused ({e:?}), drawing again"),
            }
        }
        if !radio_on {
            unsafe { sys::bootloader_random_disable() };
        }
        result
    }

    /// Binds the board to this hub (the first one that let it in).
    pub fn bind(&mut self, hub: &HubId) -> anyhow::Result<()> {
        self.nvs.set_blob(HUB, hub)?;
        self.hub = Some(*hub);
        Ok(())
    }

    /// Forgets the hub: the next hub that lets the board in becomes its hub. The key stays.
    pub fn forget_hub(&mut self) -> anyhow::Result<bool> {
        let had = self.hub.take().is_some();
        self.nvs.remove(HUB)?;
        Ok(had)
    }
}

/// A short, public name for a hub id in the log (the first 4 bytes in hex); not a secret, but
/// shorter to read than the whole id.
pub fn hub_name(id: &HubId) -> String {
    id[..4].iter().map(|b| format!("{b:02x}")).collect()
}
