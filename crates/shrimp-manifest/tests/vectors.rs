//! The manifest's test vectors (`vectors.json`): fixed keys, fixed fields. The crate must
//! reproduce every value, and `packages/protocol` (TypeScript) and `packages/hub` (node:crypto's
//! Ed25519) check the same file independently. Ed25519 is deterministic, so a signature is a
//! vector too. After a deliberate change of the format:
//! `SHRIMP_MANIFEST_WRITE_VECTORS=1 cargo test -p shrimp-manifest --test vectors`.

use ed25519_dalek::SigningKey;
use serde_json::{json, Value};
use shrimp_manifest::{key_id, Error, Manifest, BYTES, NAME};

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn key_json(k: &SigningKey) -> Value {
    json!({
        "seed": hex(k.as_bytes()),
        "public": hex(k.verifying_key().as_bytes()),
        "keyId": hex(&key_id(k.verifying_key().as_bytes())),
    })
}

fn vectors() -> Value {
    // Made-up keys: nothing here is real.
    let release = SigningKey::from_bytes(&core::array::from_fn(|i| 0x40 + i as u8));
    let hub = SigningKey::from_bytes(&core::array::from_fn(|i| 0x60 + i as u8));
    let base = Manifest {
        name: NAME,
        version: "0.3.0",
        order: 30,
        min_order: 10,
        floor: 20,
        protocol: 3,
        chip: 13,
        board: "c6-amoled-2.16",
        layout: "ota-7m-v1",
        size: 5_406_464,
        sha256: core::array::from_fn(|i| 0xa0 + i as u8),
        key_id: [0; 8],
        signature: [0; 64],
    };
    let draft = base.encode().unwrap();
    let mut r = base.clone();
    let by_release = r.sign(&release).unwrap();
    // The hub's own build: the order of the release it is based on (ADR 0015, open 9), any
    // running image, no floor of its own.
    let mut h = base.clone();
    h.version = "0.3.0-dev";
    h.min_order = 0;
    h.floor = 0;
    let by_hub = h.sign(&hub).unwrap();

    let mut tampered = by_release;
    tampered[80] ^= 1; // the order: 31 instead of 30
    let mut short = by_release.to_vec();
    short.pop();
    let mut context = by_release;
    context[15] = b'2'; // openshrimp/fw-v2
    let mut text = by_release;
    text[16 + 20] = b'x'; // text after the name's NUL
    let mut reserved = by_release;
    reserved[170] = 1;
    json!({
        "release": key_json(&release),
        "hub": key_json(&hub),
        "fields": {
            "name": base.name, "version": base.version, "order": base.order,
            "minOrder": base.min_order, "floor": base.floor, "protocol": base.protocol,
            "chip": base.chip, "board": base.board, "layout": base.layout, "size": base.size,
            "sha256": hex(&base.sha256),
        },
        "draft": hex(&draft),
        "signedByRelease": hex(&by_release),
        "signedByHub": {
            "fields": { "version": h.version, "minOrder": h.min_order, "floor": h.floor },
            "manifest": hex(&by_hub),
        },
        "notManifests": [
            { "why": "length", "bytes": hex(&short) },
            { "why": "context", "bytes": hex(&context) },
            { "why": "text", "bytes": hex(&text) },
            { "why": "reserved", "bytes": hex(&reserved) },
        ],
        "doNotVerify": [
            { "why": "a changed byte (the order)", "manifest": hex(&tampered), "key": "release" },
            { "why": "another key", "manifest": hex(&by_hub), "key": "release" },
            { "why": "a draft: no signature", "manifest": hex(&draft), "key": "release" },
        ],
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
}

#[test]
fn the_vectors_verify_or_are_refused() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors.json");
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let pk = |k: &str| -> [u8; 32] { unhex(v[k]["public"].as_str().unwrap()).try_into().unwrap() };
    let r = unhex(v["signedByRelease"].as_str().unwrap());
    let m = Manifest::parse(&r).unwrap();
    assert!(m.verify(&pk("release")));
    assert_eq!((m.order, m.min_order, m.floor, m.protocol), (30, 10, 20, 3));
    let h = unhex(v["signedByHub"]["manifest"].as_str().unwrap());
    assert!(Manifest::parse(&h).unwrap().verify(&pk("hub")));
    for case in v["doNotVerify"].as_array().unwrap() {
        let b = unhex(case["manifest"].as_str().unwrap());
        let m = Manifest::parse(&b).unwrap();
        assert!(!m.verify(&pk(case["key"].as_str().unwrap())), "{case}");
    }
    for case in v["notManifests"].as_array().unwrap() {
        let b = unhex(case["bytes"].as_str().unwrap());
        let want = match case["why"].as_str().unwrap() {
            "length" => Error::Length,
            "context" => Error::Context,
            "text" => Error::Text,
            "reserved" => Error::Reserved,
            other => panic!("{other}"),
        };
        assert_eq!(Manifest::parse(&b), Err(want));
    }
    assert_eq!(r.len(), BYTES);
}
