//! Randomness as `rand_core` 0.6 wants it (the PAKE), from the system: `getrandom` uses the
//! hardware RNG on the board (`esp_fill_random`) and `crypto.getRandomValues` in WebAssembly.
//! An adapter, not a generator: every byte comes from `getrandom`.

use rand_core::{CryptoRng, RngCore};

/// The system's randomness. A failure of the system's source is a panic here, as in
/// `rand_core::OsRng`: there is nothing safe to fall back to.
pub struct SystemRng;

impl RngCore for SystemRng {
    fn next_u32(&mut self) -> u32 {
        let mut b = [0u8; 4];
        self.fill_bytes(&mut b);
        u32::from_le_bytes(b)
    }

    fn next_u64(&mut self) -> u64 {
        let mut b = [0u8; 8];
        self.fill_bytes(&mut b);
        u64::from_le_bytes(b)
    }

    fn fill_bytes(&mut self, dest: &mut [u8]) {
        getrandom::fill(dest).expect("the system's randomness")
    }

    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), rand_core::Error> {
        getrandom::fill(dest).map_err(|_| {
            rand_core::Error::from(
                core::num::NonZeroU32::new(rand_core::Error::CUSTOM_START).unwrap(),
            )
        })
    }
}

impl CryptoRng for SystemRng {}

/// Fixed bytes posing as randomness: the test vectors' scalars. Never for a real exchange.
#[cfg(any(test, feature = "test-vectors"))]
pub struct FixedRng<'a> {
    bytes: &'a [u8],
    at: usize,
}

#[cfg(any(test, feature = "test-vectors"))]
impl<'a> FixedRng<'a> {
    pub fn new(bytes: &'a [u8]) -> FixedRng<'a> {
        FixedRng { bytes, at: 0 }
    }
}

#[cfg(any(test, feature = "test-vectors"))]
impl RngCore for FixedRng<'_> {
    fn next_u32(&mut self) -> u32 {
        let mut b = [0u8; 4];
        self.fill_bytes(&mut b);
        u32::from_le_bytes(b)
    }

    fn next_u64(&mut self) -> u64 {
        let mut b = [0u8; 8];
        self.fill_bytes(&mut b);
        u64::from_le_bytes(b)
    }

    fn fill_bytes(&mut self, dest: &mut [u8]) {
        for d in dest {
            *d = self.bytes[self.at % self.bytes.len()];
            self.at += 1;
        }
    }

    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), rand_core::Error> {
        self.fill_bytes(dest);
        Ok(())
    }
}

#[cfg(any(test, feature = "test-vectors"))]
impl CryptoRng for FixedRng<'_> {}
