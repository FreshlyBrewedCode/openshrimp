//! ShrimpOS core. Runs on the device and, compiled to WebAssembly, in the browser,
//! so it stays `no_std` and only needs an allocator.
#![no_std]

extern crate alloc;

use alloc::string::String;

/// Placeholder so the crate has something to test; replaced by the real core.
pub fn name() -> String {
    String::from("shrimp-core")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_itself() {
        assert_eq!(name(), "shrimp-core");
    }
}
