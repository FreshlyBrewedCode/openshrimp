//! The pinned hub in NVS (ADR 0010, "Firmware"): namespace `shrimp`, the slot `h0_` (the prefix
//! leaves room for a list: the reef, pocket mode).
//!
//! **Keys are only added.** Pairing writes `h0_id`, `h0_key` and `h0_name` and nothing else: the
//! device key (`seed`), the version 2 binding (`hub_id`), the settings (`settings`) and the Wi-Fi
//! driver's own namespace stay as they are. Firmware from before #132 reads none of the new keys,
//! so a downgrade boots, finds its old keys and connects the old way (version 2).
//!
//! **Torn writes.** `h0_id` is written last and removed first: a pin counts only when the id and
//! the key are both there and well formed, so a power cut in the middle leaves the device
//! unpaired (it pairs again), never half paired.

use alloc::string::String;

/// The NVS namespace (earlier firmware's, shared).
pub const NAMESPACE: &str = "shrimp";

/// Earlier firmware's keys: read by the firmware, never written by pairing.
pub const SEED: &str = "seed";
pub const HUB_ID: &str = "hub_id";
pub const SETTINGS: &str = "settings";

/// The pinned hub: its id (16 bytes), its link key (32 bytes), its name (UTF-8).
pub const PIN_ID: &str = "h0_id";
pub const PIN_KEY: &str = "h0_key";
pub const PIN_NAME: &str = "h0_name";

/// The Wi-Fi network and the hub's address, set over USB (`crate::setup`).
pub const SETUP: &str = "setup";

/// The saved Wi-Fi networks (`crate::setup`). Firmware from before them does not read the key.
pub const WIFI: &str = "wifi";

/// The pinned hub's **firmware key** (ADR 0015, section 2): the Ed25519 key the hub signs its
/// owner's builds with, trusted after a Yes on the panel and kept with the hub binding. 48
/// bytes: the hub's id (16) and the key (32). It counts only while the hub with that id is the
/// one pinned ([`load_fw_key`]), so a key left behind by an earlier binding never signs for
/// another hub, whatever order a forget, a pairing or a torn write leaves the keys in.
///
/// Written only after the panel's Yes (`crate::update::trust`, [`save_fw_key`] the layout); the
/// hub offers the key in `paired` or, over `NK`, in `firmware-key`.
pub const PIN_FW_KEY: &str = "h0_fwkey";

/// Every key this firmware writes or reads in the namespace (NVS keys are at most 15 bytes).
/// The update keys are `crate::update`'s (`NVS_*`).
pub const KEYS: [&str; 9] = [
    SEED, HUB_ID, SETTINGS, PIN_ID, PIN_KEY, PIN_NAME, SETUP, WIFI, PIN_FW_KEY,
];

/// The hub's name is kept to this many bytes (the protocol allows 64).
pub const NAME_MAX: usize = 64;

/// Blobs by key: what the firmware's `EspNvs` and the tests' map both offer.
pub trait Store {
    type Error: core::fmt::Debug;
    /// The blob under `key` into `buf`: its length, or None when there is none. A blob longer
    /// than `buf` is an error.
    fn get(&self, key: &str, buf: &mut [u8]) -> Result<Option<usize>, Self::Error>;
    fn set(&mut self, key: &str, value: &[u8]) -> Result<(), Self::Error>;
    fn remove(&mut self, key: &str) -> Result<(), Self::Error>;
}

/// The hub this device paired with: the only hub it connects to (`NK`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pin {
    pub hub_id: [u8; 16],
    /// The hub's static X25519 key, learned in `NX` and checked by every `NK` handshake.
    pub key: [u8; 32],
    /// The hub's name from its `hub` message (for the screens).
    pub name: String,
}

/// The pinned hub, if a whole one is stored. A read error counts as none (the device then
/// pairs again rather than trust half a pin).
pub fn load<S: Store>(s: &S) -> Option<Pin> {
    let mut id = [0u8; 16];
    let mut key = [0u8; 32];
    if s.get(PIN_ID, &mut id).ok()?? != id.len() || s.get(PIN_KEY, &mut key).ok()?? != key.len() {
        return None;
    }
    let mut name = [0u8; NAME_MAX];
    let name = match s.get(PIN_NAME, &mut name) {
        Ok(Some(n)) => core::str::from_utf8(&name[..n]).unwrap_or("hub").into(),
        _ => "hub".into(),
    };
    Some(Pin {
        hub_id: id,
        key,
        name,
    })
}

/// Stores the pin: a firmware key left from an earlier binding goes first (a pin is only ever
/// written by a pairing, which asks about the key again), then the name and the key, the id
/// last (it makes the pin count).
pub fn save<S: Store>(s: &mut S, pin: &Pin) -> Result<(), S::Error> {
    s.remove(PIN_FW_KEY)?;
    let mut end = pin.name.len().min(NAME_MAX);
    while !pin.name.is_char_boundary(end) {
        end -= 1;
    }
    s.set(PIN_NAME, &pin.name.as_bytes()[..end])?;
    s.set(PIN_KEY, &pin.key)?;
    s.set(PIN_ID, &pin.hub_id)
}

/// Forgets the firmware key kept for the pinned hub, then the pinned hub (the id first: from
/// then on the pin does not count): trust in a hub's firmware goes with the binding (ADR 0015,
/// open point 3, following its recommendation). The key goes first, so a power cut part way
/// never leaves it behind for the next pairing with the same hub ([`save`] drops it too). True if
/// a pin was stored. The other keys stay.
pub fn forget<S: Store>(s: &mut S) -> Result<bool, S::Error> {
    let had = load(s).is_some();
    s.remove(PIN_FW_KEY)?;
    s.remove(PIN_ID)?;
    s.remove(PIN_KEY)?;
    s.remove(PIN_NAME)?;
    Ok(had)
}

/// The pinned hub's firmware key, if one is kept for **this** pin (the same hub id). A key kept
/// for another hub, one that does not read, or one of the wrong length counts as none: the
/// device then trusts the release keys alone.
pub fn load_fw_key<S: Store>(s: &S, pin: &Pin) -> Option<[u8; 32]> {
    let mut b = [0u8; 48];
    if s.get(PIN_FW_KEY, &mut b).ok()?? != b.len() || b[..16] != pin.hub_id {
        return None;
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&b[16..]);
    Some(key)
}

/// Keeps `key` as the firmware key of the hub pinned now (epic #174's task 4, after the Yes).
pub fn save_fw_key<S: Store>(s: &mut S, pin: &Pin, key: &[u8; 32]) -> Result<(), S::Error> {
    let mut b = [0u8; 48];
    b[..16].copy_from_slice(&pin.hub_id);
    b[16..].copy_from_slice(key);
    s.set(PIN_FW_KEY, &b)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use alloc::collections::BTreeMap;
    use alloc::vec::Vec;

    /// NVS as a map, with an optional failure after `fail_after` writes (a power cut).
    #[derive(Default)]
    pub struct Map {
        pub blobs: BTreeMap<String, Vec<u8>>,
        pub fail_after: Option<usize>,
        pub writes: usize,
    }

    impl Store for Map {
        type Error = &'static str;
        fn get(&self, key: &str, buf: &mut [u8]) -> Result<Option<usize>, Self::Error> {
            match self.blobs.get(key) {
                None => Ok(None),
                Some(v) if v.len() > buf.len() => Err("too long"),
                Some(v) => {
                    buf[..v.len()].copy_from_slice(v);
                    Ok(Some(v.len()))
                }
            }
        }
        fn set(&mut self, key: &str, value: &[u8]) -> Result<(), Self::Error> {
            if self.fail_after.is_some_and(|n| self.writes >= n) {
                return Err("power cut");
            }
            self.writes += 1;
            self.blobs.insert(key.into(), value.to_vec());
            Ok(())
        }
        fn remove(&mut self, key: &str) -> Result<(), Self::Error> {
            if self.fail_after.is_some_and(|n| self.writes >= n) {
                return Err("power cut");
            }
            self.writes += 1;
            self.blobs.remove(key);
            Ok(())
        }
    }

    /// What the desk board's NVS holds before #132: the key, the version 2 binding, settings.
    pub fn desk_board() -> Map {
        let mut m = Map::default();
        m.blobs.insert(SEED.into(), [7u8; 32].to_vec());
        m.blobs.insert(HUB_ID.into(), [1u8; 16].to_vec());
        m.blobs
            .insert(SETTINGS.into(), b"speed=3 bright=191".to_vec());
        m
    }

    fn pin() -> Pin {
        Pin {
            hub_id: [1; 16],
            key: [9; 32],
            name: "OpenShrimp hub".into(),
        }
    }

    #[test]
    fn keys_fit_nvs_and_the_old_ones_are_kept() {
        for k in KEYS {
            assert!(k.len() <= 15, "{k} is too long for an NVS key");
        }
        // The names earlier firmware uses (crates/shrimp-firmware keys.rs, store.rs) must not move.
        assert_eq!(
            (NAMESPACE, SEED, HUB_ID, SETTINGS),
            ("shrimp", "seed", "hub_id", "settings")
        );
    }

    #[test]
    fn pairing_adds_three_keys_and_touches_nothing_else() {
        let mut m = desk_board();
        let before = m.blobs.clone();
        assert_eq!(load(&m), None, "a board paired the old way has no pin");
        save(&mut m, &pin()).unwrap();
        assert_eq!(load(&m), Some(pin()));
        for (k, v) in &before {
            assert_eq!(m.blobs.get(k), Some(v), "{k} changed");
        }
        let added: Vec<_> = m
            .blobs
            .keys()
            .filter(|k| !before.contains_key(*k))
            .cloned()
            .collect();
        assert_eq!(added, ["h0_id", "h0_key", "h0_name"]);
        // Forgetting takes the pin and nothing else: the old firmware's view is what it was.
        assert!(forget(&mut m).unwrap());
        assert_eq!(m.blobs, before);
        assert!(!forget(&mut m).unwrap());
    }

    #[test]
    fn a_torn_write_leaves_no_pin() {
        for cut in 0..4 {
            let mut m = desk_board();
            m.fail_after = Some(cut);
            assert!(save(&mut m, &pin()).is_err());
            assert_eq!(load(&m), None, "cut after {cut} writes");
        }
        // A torn forget: the firmware key went first, then the id, so what is left is the whole
        // pin without its key, or nothing that counts.
        let mut m = desk_board();
        save(&mut m, &pin()).unwrap();
        m.fail_after = Some(m.writes + 2);
        assert!(forget(&mut m).is_err());
        assert_eq!(load(&m), None);
    }

    #[test]
    fn malformed_pins_do_not_count_and_long_names_are_cut() {
        let mut m = desk_board();
        m.blobs.insert(PIN_ID.into(), [1; 15].to_vec());
        m.blobs.insert(PIN_KEY.into(), [9; 32].to_vec());
        assert_eq!(load(&m), None);
        m.blobs.insert(PIN_ID.into(), [1; 16].to_vec());
        m.blobs.insert(PIN_KEY.into(), [9; 31].to_vec());
        assert_eq!(load(&m), None);
        let long = Pin {
            name: "é".repeat(40),
            ..pin()
        };
        save(&mut m, &long).unwrap();
        let back = load(&m).unwrap();
        assert!(back.name.len() <= NAME_MAX && long.name.starts_with(&back.name));
        // No name stored (or not UTF-8): the pin still counts.
        m.blobs.remove(PIN_NAME);
        assert_eq!(load(&m).unwrap().name, "hub");
    }

    #[test]
    fn the_firmware_key_counts_only_for_the_hub_it_was_kept_for() {
        let mut m = desk_board();
        save(&mut m, &pin()).unwrap();
        assert_eq!(load_fw_key(&m, &pin()), None, "none kept yet");
        save_fw_key(&mut m, &pin(), &[5; 32]).unwrap();
        assert_eq!(load_fw_key(&m, &pin()), Some([5; 32]));
        // Another hub pinned since (forgotten, paired elsewhere): the old key does not count.
        let other = Pin {
            hub_id: [2; 16],
            ..pin()
        };
        assert_eq!(load_fw_key(&m, &other), None);
        // A blob of another length does not count.
        m.blobs.insert(PIN_FW_KEY.into(), [1u8; 47].to_vec());
        assert_eq!(load_fw_key(&m, &pin()), None);
        m.blobs.insert(PIN_FW_KEY.into(), [1u8; 49].to_vec());
        assert_eq!(load_fw_key(&m, &pin()), None);
        // Keeping it touches nothing else.
        let mut m = desk_board();
        save(&mut m, &pin()).unwrap();
        let before = m.blobs.clone();
        save_fw_key(&mut m, &pin(), &[5; 32]).unwrap();
        let added: Vec<_> = m
            .blobs
            .keys()
            .filter(|k| !before.contains_key(*k))
            .collect();
        assert_eq!(added, ["h0_fwkey"]);
    }

    // Review of #194: `forget` removed the pin's id first and the firmware key last, and `save`
    // left `h0_fwkey` alone: a power cut in between left the key bound to the old hub id while the
    // board booted unpinned, and pairing again with the same hub (the ADR's remedy for a suspected
    // key compromise) trusted it again without a Yes. Now the key goes first in `forget` and
    // `save` drops it: whatever the cut, the next pairing starts with no firmware key.
    #[test]
    fn a_torn_forget_leaves_no_firmware_key_for_the_next_pairing() {
        for cut in 0..5 {
            let mut m = desk_board();
            save(&mut m, &pin()).unwrap();
            save_fw_key(&mut m, &pin(), &[5; 32]).unwrap();
            // The power goes after `cut` of forget's removals.
            m.fail_after = Some(m.writes + cut);
            let torn = forget(&mut m).is_err();
            assert_eq!(torn, cut < 4, "cut after {cut}");
            // Booted again: once forget removed anything, a pin that still counts has no
            // firmware key left (cut after 0: nothing changed, and forget said it failed).
            if let Some(p) = load(&m).filter(|_| cut > 0) {
                assert_eq!(
                    load_fw_key(&m, &p),
                    None,
                    "cut after {cut}: the key outlived forget"
                );
            }
            // The person pairs again with the same hub.
            m.fail_after = None;
            save(&mut m, &pin()).unwrap();
            assert_eq!(
                load_fw_key(&m, &pin()),
                None,
                "cut after {cut}: a firmware key from the forgotten binding is trusted without a Yes"
            );
        }
        // A key left by older firmware (written before `save` dropped it) goes at the pairing too.
        let mut m = desk_board();
        save_fw_key(&mut m, &pin(), &[5; 32]).unwrap();
        save(&mut m, &pin()).unwrap();
        assert_eq!(load_fw_key(&m, &pin()), None);
    }

    #[test]
    fn forgetting_the_hub_forgets_its_firmware_key() {
        let mut m = desk_board();
        save(&mut m, &pin()).unwrap();
        save_fw_key(&mut m, &pin(), &[5; 32]).unwrap();
        assert!(forget(&mut m).unwrap());
        assert!(!m.blobs.contains_key(PIN_FW_KEY));
        // Paired again with the same hub: no key until it is trusted again.
        save(&mut m, &pin()).unwrap();
        assert_eq!(load_fw_key(&m, &pin()), None);
    }
}
