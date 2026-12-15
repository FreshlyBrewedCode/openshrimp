//! The board's identity (ADR 0009): an Ed25519 seed drawn once from the hardware RNG and kept in
//! NVS, and the id of the hub it is bound to (the first hub that let it in, version 2). The seed
//! is never logged or sent; the public key goes to the log once per boot (the line `flash.sh`
//! turns into a `device add` command and redacts) and in every `hello`.
//!
//! Since #132 also **the pinned hub** (ADR 0010): its id, link key and name, learned by pairing,
//! in the keys `h0_id`, `h0_key`, `h0_name` next to the old ones (`shrimp_core::link::store`:
//! the layout, and why a downgrade still boots and connects the old way).
//!
//! The key is readable with physical access (no flash encryption, no eFuses): ADR 0009 accepts
//! that; the identity is a login, not a vault.

use esp_idf_svc::{
    nvs::{EspDefaultNvsPartition, EspNvs, NvsDefault},
    sys,
};
use shrimp_core::link::store::{self, Pin, Store};
use shrimp_core::sign_in::{HubId, Identity, Weak, HUB_ID_LEN};

const NAMESPACE: &str = store::NAMESPACE;
const SEED: &str = store::SEED;
const HUB: &str = store::HUB_ID;

/// `EspNvs` as the core's [`Store`] (blobs by key).
pub(crate) struct Nvs<'a>(pub(crate) &'a EspNvs<NvsDefault>);

impl Store for Nvs<'_> {
    type Error = sys::EspError;
    fn get(&self, key: &str, buf: &mut [u8]) -> Result<Option<usize>, Self::Error> {
        Ok(self.0.get_blob(key, buf)?.map(|b| b.len()))
    }
    fn set(&mut self, key: &str, value: &[u8]) -> Result<(), Self::Error> {
        self.0.set_blob(key, value)
    }
    fn remove(&mut self, key: &str) -> Result<(), Self::Error> {
        self.0.remove(key).map(|_| ())
    }
}
/// The key from its seed, checked (a signature and its strict verification): about 6.4 KB of
/// elliptic-curve frames, so on a stack of its own (`stack::deep`, #283), never on the main
/// task's. An error: no heap for that stack.
fn from_seed(seed: &[u8; 32]) -> anyhow::Result<Result<Identity, Weak>> {
    crate::stack::deep("keys", || Identity::from_seed(seed))
        .ok_or_else(|| anyhow::anyhow!("keys: no memory for the key's stack"))
}

/// Fresh seeds tried before giving up (a working RNG never needs a second).
const ATTEMPTS: usize = 8;

pub struct Keys {
    /// None: a key for this boot only (no storage: safe mode with storage or the network off,
    /// #105); nothing is bound, pinned or kept.
    nvs: Option<EspNvs<NvsDefault>>,
    pub identity: Identity,
    /// The hub this board signs in to; None until the first hub lets it in.
    pub hub: Option<HubId>,
    /// The hub this board paired with (version 3): it connects to that one only.
    pub pin: Option<Pin>,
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
        // The length first (the device review): a blob longer than the buffer is an error from
        // NVS, and that error used to end `main`: a reboot, and the same at every boot.
        let stored = match nvs.blob_len(SEED)? {
            Some(32) => match nvs.get_blob(SEED, &mut buf)? {
                Some(b) if b.len() == 32 => match from_seed(&buf)? {
                    Ok(id) => Some(id),
                    Err(e) => {
                        log::warn!("keys: the stored seed is unusable ({e:?}); drawing a new key");
                        None
                    }
                },
                _ => None,
            },
            Some(n) => {
                log::warn!("keys: the stored seed has the wrong length ({n}); drawing a new key");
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
                store::forget(&mut Nvs(&nvs))?;
                log::info!(
                    "keys: new device key generated and stored (radio on: {radio_on}, {} ms)",
                    (crate::now_us() - t) / 1000
                );
                id
            }
        };
        // A binding that does not read (another length, a read error) counts as none: the
        // board then binds to the next hub that lets it in, instead of failing to boot.
        let mut hub = [0u8; HUB_ID_LEN];
        let hub = match nvs.blob_len(HUB) {
            Ok(Some(HUB_ID_LEN)) => match nvs.get_blob(HUB, &mut hub) {
                Ok(Some(b)) if b.len() == HUB_ID_LEN => Some(hub),
                _ => None,
            },
            Ok(None) => None,
            Ok(Some(n)) => {
                log::warn!("keys: the stored hub id has the wrong length ({n}); none");
                None
            }
            Err(e) => {
                log::warn!("keys: the stored hub id does not read ({e}); none");
                None
            }
        };
        let pin = store::load(&Nvs(&nvs));
        Ok(Self {
            nvs: Some(nvs),
            identity,
            hub,
            pin,
        })
    }

    /// A key for this boot only, never stored (safe mode without storage or the network, #105:
    /// the device connects to nothing, the key only names it in `status` and the tiles).
    pub fn none() -> anyhow::Result<Self> {
        Ok(Self {
            nvs: None,
            identity: Self::generate(false)?,
            hub: None,
            pin: None,
        })
    }

    fn nvs(&self) -> anyhow::Result<&EspNvs<NvsDefault>> {
        self.nvs
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("no storage this boot"))
    }

    fn generate(radio_on: bool) -> anyhow::Result<Identity> {
        if !radio_on {
            unsafe { sys::bootloader_random_enable() };
        }
        let mut result = Err(anyhow::anyhow!("keys: no usable seed from the RNG"));
        for attempt in 1..=ATTEMPTS {
            let mut seed = random_seed();
            let r = from_seed(&seed);
            seed.fill(0);
            match r {
                Ok(Ok(id)) => {
                    result = Ok(id);
                    break;
                }
                Ok(Err(e)) => log::warn!("keys: seed {attempt} refused ({e:?}), drawing again"),
                // No memory for the check's stack: no key now (the entropy source is switched
                // off below all the same).
                Err(e) => {
                    result = Err(e);
                    break;
                }
            }
        }
        if !radio_on {
            unsafe { sys::bootloader_random_disable() };
        }
        result
    }

    /// Binds the board to this hub (the first one that let it in).
    pub fn bind(&mut self, hub: &HubId) -> anyhow::Result<()> {
        self.nvs()?.set_blob(HUB, hub)?;
        self.hub = Some(*hub);
        Ok(())
    }

    /// Pins the hub this board just paired with (`paired`).
    pub fn pin(&mut self, pin: Pin) -> anyhow::Result<()> {
        store::save(&mut Nvs(self.nvs()?), &pin)?;
        self.pin = Some(pin);
        Ok(())
    }

    /// The firmware key kept for the pinned hub (ADR 0015; `h0_fwkey`), if any.
    pub fn fw_key(&self) -> Option<[u8; 32]> {
        let pin = self.pin.as_ref()?;
        store::load_fw_key(&Nvs(self.nvs().ok()?), pin)
    }

    /// Keeps `key` as the pinned hub's firmware key, after a Yes on the panel
    /// (`shrimp_core::update::trust`). `hub_id`: the hub that asked; nothing is kept for another.
    pub fn keep_fw_key(&mut self, hub_id: &[u8; 16], key: &[u8; 32]) -> anyhow::Result<()> {
        let pin = self
            .pin
            .as_ref()
            .filter(|p| &p.hub_id == hub_id)
            .ok_or_else(|| anyhow::anyhow!("the hub that asked is not the pinned one"))?;
        store::save_fw_key(&mut Nvs(self.nvs()?), pin, key)?;
        Ok(())
    }

    /// Forgets the pinned hub only (the hub removed this device: `not-paired` over `NK`).
    pub fn unpin(&mut self) -> anyhow::Result<bool> {
        self.pin = None;
        Ok(store::forget(&mut Nvs(self.nvs()?))?)
    }

    /// Forgets the hub: the pinned one and the version 2 binding. The board goes back to
    /// version 2 and the next hub that lets it in becomes its hub. The key stays.
    pub fn forget_hub(&mut self) -> anyhow::Result<bool> {
        let had = self.hub.take().is_some();
        self.nvs()?.remove(HUB)?;
        let pinned = self.unpin()?;
        Ok(had || pinned)
    }
}

/// A short, public name for a hub id in the log (the first 4 bytes in hex); not a secret, but
/// shorter to read than the whole id.
pub fn hub_name(id: &HubId) -> String {
    id[..4].iter().map(|b| format!("{b:02x}")).collect()
}
