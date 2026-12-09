//! The test vectors (`tests/vectors.json`, also in packages/protocol/README.md): this crate must
//! give every byte of them. `SHRIMP_LINK_WRITE_VECTORS=1 cargo test -p shrimp-link --test
//! vectors` rewrites the file after a deliberate change to the wire format (and the README's
//! copy must follow by hand).

use std::{env, fs, path::PathBuf};

#[test]
fn the_crate_reproduces_the_vectors() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/vectors.json");
    let now = shrimp_link::vectors::json().expect("the vectors compute");
    if env::var_os("SHRIMP_LINK_WRITE_VECTORS").is_some() {
        fs::write(&path, &now).unwrap();
    }
    let expected = fs::read_to_string(&path).expect("tests/vectors.json");
    let expected: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(&expected).unwrap();
    let got: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&now).unwrap();
    for (k, v) in &expected {
        assert_eq!(got.get(k), Some(v), "{k}");
    }
    assert_eq!(got.len(), expected.len());
}

#[test]
fn the_vectors_frames_are_read_by_the_other_side() {
    // From the file alone: the hub reads the device's frame 1 with its private key (both modes),
    // and the vector's NK signature verifies over the vector's payload.
    let v: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(include_str!("vectors.json")).unwrap();
    let hex = |k: &str| -> Vec<u8> {
        let s = v[k].as_str().unwrap();
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    };
    let private: [u8; 32] = hex("hub static private").try_into().unwrap();
    let a = shrimp_link::Accepted::read(&private, &hex("nk frame 1")).unwrap();
    assert_eq!(a.mode(), shrimp_link::Mode::Connect);
    let a = shrimp_link::Accepted::read(&private, &hex("nx frame 1")).unwrap();
    assert_eq!(a.mode(), shrimp_link::Mode::Pair);
    let mut wrong = private;
    wrong[5] ^= 1; // not byte 0's low bits: X25519 clamps them away
    assert!(shrimp_link::Accepted::read(&wrong, &hex("nk frame 1")).is_err());

    use ed25519_dalek::{Signature, Verifier, VerifyingKey};
    let key = VerifyingKey::from_bytes(&hex("device public key").try_into().unwrap()).unwrap();
    let sig = Signature::from_bytes(&hex("nk signature").try_into().unwrap());
    assert!(key.verify(&hex("nk signed payload"), &sig).is_ok());
    let sig = Signature::from_bytes(&hex("pair signature").try_into().unwrap());
    assert!(key.verify(&hex("pair signed payload"), &sig).is_ok());
}
