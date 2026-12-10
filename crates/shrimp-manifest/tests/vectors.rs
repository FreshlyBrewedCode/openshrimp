//! The manifest's test vectors (`vectors.json`): fixed keys, fixed fields; the crate must
//! reproduce every value, and `packages/protocol` (TypeScript, node:crypto's Ed25519) checks the
//! same file independently. Ed25519 is deterministic, so a signature is a vector too.
//! After a deliberate change of the format: `SHRIMP_MANIFEST_WRITE_VECTORS=1 cargo test -p
//! shrimp-manifest --test vectors`.

use ed25519_dalek::SigningKey;
use serde_json::{json, Value};
use shrimp_manifest::{key_id, Manifest, NAME};

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn vectors() -> Value {
    // Made-up keys: nothing here is real.
    let release = SigningKey::from_bytes(&core::array::from_fn(|i| 0x40 + i as u8));
    let owner = SigningKey::from_bytes(&core::array::from_fn(|i| 0x60 + i as u8));
    let base = Manifest {
        name: NAME,
        version: "0.1.1+4792e6f",
        replaces: "0.1.0",
        board: "c6-amoled-2.16",
        layout: "ota-7m-v1",
        chip: 13,
        epoch: 1,
        size: 5_238_000,
        sha256: core::array::from_fn(|i| 0xa0 + i as u8),
        key_id: [0; 8],
        signature: [0; 64],
    };
    let mut r = base.clone();
    let signed_release = r.sign(&release).unwrap();
    let mut o = base.clone();
    o.version = "0.2.0+0000000";
    o.replaces = "";
    o.epoch = 2;
    let signed_owner = o.sign(&owner).unwrap();
    let unsigned = base.encode().unwrap();
    json!({
        "release": {
            "seed": hex(release.as_bytes()),
            "public": hex(release.verifying_key().as_bytes()),
            "keyId": hex(&key_id(release.verifying_key().as_bytes())),
        },
        "owner": {
            "seed": hex(owner.as_bytes()),
            "public": hex(owner.verifying_key().as_bytes()),
            "keyId": hex(&key_id(owner.verifying_key().as_bytes())),
        },
        "fields": {
            "name": base.name, "version": base.version, "replaces": base.replaces,
            "board": base.board, "layout": base.layout, "chip": base.chip, "epoch": base.epoch,
            "size": base.size, "sha256": hex(&base.sha256),
        },
        "signedByRelease": hex(&signed_release),
        "signedByOwner": { "version": o.version, "replaces": "", "epoch": 2, "manifest": hex(&signed_owner) },
        "unsigned": hex(&unsigned),
    })
}

#[test]
fn the_crate_reproduces_every_vector() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors.json");
    let now = vectors();
    if std::env::var("SHRIMP_MANIFEST_WRITE_VECTORS").is_ok() {
        std::fs::write(path, serde_json::to_string_pretty(&now).unwrap() + "\n").unwrap();
    }
    let kept: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(kept, now);
    // And they verify (and the unsigned one does not).
    let unhex = |s: &str| -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    };
    let pk = |k: &str| -> [u8; 32] {
        unhex(kept[k]["public"].as_str().unwrap())
            .try_into()
            .unwrap()
    };
    let r = unhex(kept["signedByRelease"].as_str().unwrap());
    assert!(Manifest::parse(&r).unwrap().verify(&pk("release")));
    assert!(!Manifest::parse(&r).unwrap().verify(&pk("owner")));
    let o = unhex(kept["signedByOwner"]["manifest"].as_str().unwrap());
    assert!(Manifest::parse(&o).unwrap().verify(&pk("owner")));
    let u = unhex(kept["unsigned"].as_str().unwrap());
    assert!(Manifest::parse(&u).unwrap().unsigned());
}
