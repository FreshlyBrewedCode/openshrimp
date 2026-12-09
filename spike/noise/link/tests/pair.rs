//! Spike #110: the pairing exchange end to end in memory (NX, then the PAKE inside the channel),
//! the failure cases, and the test vectors in `spike/noise/vectors.json`.

use ed25519_dalek::SigningKey;
use link::pair::{self, Error, Pake};
use link::snow::TransportState;
use noise_spike_link as link;

fn now() -> f64 {
    0.0
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn pakes() -> Vec<Pake> {
    vec![Pake::Spake2, Pake::CPace]
}

/// Sends `m` from `a` to `b` through the Noise transports.
fn carry(a: &mut TransportState, b: &mut TransportState, m: &[u8]) -> Vec<u8> {
    let mut ct = vec![0u8; m.len() + 16];
    let n = a.write_message(m, &mut ct).unwrap();
    let mut pt = vec![0u8; n];
    let k = b.read_message(&ct[..n], &mut pt).unwrap();
    pt.truncate(k);
    pt
}

/// The whole flow of ADR 0010 section 3: NX, pake-start, pake-reply, pake-confirm, pair, paired.
/// Returns the device key the hub learned, or the error and whether `pair` was ever sent.
fn pairing(pake: Pake, shown: &str, typed: &str) -> (Result<[u8; 32], Error>, bool) {
    let hub_static = link::keypair(link::NX_SHA256);
    let (_, mut dev, mut hub, h) = link::handshake(link::NX_SHA256, &hub_static, &now);
    let (hs, start) = pair::Hub::start(pake, typed, &h);
    let start = carry(&mut hub, &mut dev, &start);
    let (d, reply) = pair::device_reply(pake, shown, &h, &start).unwrap();
    let reply = carry(&mut dev, &mut hub, &reply);
    let confirm = hs.finish(&reply).unwrap_or_else(|e| {
        assert_eq!(e, Error::Mac);
        vec![pair::FAIL]
    });
    let confirm = carry(&mut hub, &mut dev, &confirm);
    if let Err(e) = d.check(&confirm) {
        return (Err(e), false);
    }
    let key = SigningKey::from_bytes(&[7u8; 32]);
    let m = carry(&mut dev, &mut hub, &pair::pair_message(&key, &h));
    (pair::verify_pair(&m, &h), true)
}

#[test]
fn the_right_code_pairs() {
    for p in pakes() {
        let (r, sent) = pairing(p, "481516", "481516");
        assert!(sent);
        assert_eq!(
            r.unwrap(),
            *SigningKey::from_bytes(&[7u8; 32])
                .verifying_key()
                .as_bytes()
        );
    }
}

#[test]
fn a_wrong_code_fails_before_the_identity() {
    for p in pakes() {
        for typed in ["481517", "000000", "518481"] {
            let (r, sent) = pairing(p, "481516", typed);
            assert_eq!(r, Err(Error::Refused), "{p:?} {typed}");
            assert!(!sent, "the device sent its identity after a wrong code");
        }
    }
}

#[test]
fn a_rogue_hub_gets_no_identity() {
    // A hub that guessed wrong but answers with a made-up confirmation instead of FAIL.
    for p in pakes() {
        let h = [3u8; 32];
        let (_, start) = pair::Hub::start(p, "123456", &h);
        let (d, _) = pair::device_reply(p, "654321", &h, &start).unwrap();
        let mut fake = vec![pair::CONFIRM];
        fake.extend_from_slice(&[0u8; 32]);
        assert_eq!(d.check(&fake), Err(Error::Mac));
        assert_eq!(d.check(&[pair::CONFIRM]), Err(Error::Message));
    }
}

#[test]
fn a_man_in_the_middle_has_two_hashes() {
    // Same code, but the two sides finished different Noise sessions (h differs): no match.
    for p in pakes() {
        let (hub, start) = pair::Hub::start(p, "481516", &[1u8; 32]);
        let (_, reply) = pair::device_reply(p, "481516", &[2u8; 32], &start).unwrap();
        assert_eq!(hub.finish(&reply).err(), Some(Error::Mac));
    }
}

#[test]
fn malformed_messages_are_refused() {
    for p in pakes() {
        let h = [9u8; 32];
        assert_eq!(
            pair::device_reply(p, "1", &h, &[pair::START]).err(),
            Some(Error::Message)
        );
        let mut bad = vec![pair::START];
        bad.extend(vec![0xffu8; pair::start_len(p)]);
        // Not a point (or, for SPAKE2, a wrong side byte): the PAKE refuses it.
        assert!(pair::device_reply(p, "481516", &h, &bad).is_err());
    }
}

#[test]
fn codes_are_uniform_by_rejection() {
    let mut v = [u32::MAX, 4_294_000_000, 4_293_999_999].into_iter();
    assert_eq!(pair::draw_code(|| v.next().unwrap()), 999_999);
    let mut v = [7u32].into_iter();
    assert_eq!(pair::draw_code(|| v.next().unwrap()), 7);
}

#[test]
fn bench_runs() {
    for p in pakes() {
        let c = std::time::Instant::now();
        let now = || c.elapsed().as_secs_f64() * 1e6;
        println!("{}", pair::bench(p, 5, &now));
    }
}

/// The SPAKE2 vector: fixed scalars, h and code. `VECTORS_WRITE=1` rewrites the file.
#[test]
fn spake2_vector() {
    let h = [0x11u8; 32];
    let code = "481516";
    let x_seed = [0x01u8; 64];
    let y_seed = [0x02u8; 64];
    let (hub, start) = pair::Hub::start_spake2_with(code, &h, pair::Fixed(x_seed));
    let (dev, reply) =
        pair::device_reply_spake2_with(code, &h, &start, pair::Fixed(y_seed)).unwrap();
    let confirm = hub.finish(&reply).unwrap();
    dev.check(&confirm).unwrap();
    let key = SigningKey::from_bytes(&[7u8; 32]);
    let pm = pair::pair_message(&key, &h);
    // A wrong code typed on the hub, same scalars: the device's mac does not verify.
    let (bad_hub, bad_start) = pair::Hub::start_spake2_with("481517", &h, pair::Fixed(x_seed));
    let (_, bad_reply) =
        pair::device_reply_spake2_with(code, &h, &bad_start, pair::Fixed(y_seed)).unwrap();
    assert_eq!(bad_hub.finish(&bad_reply).err(), Some(Error::Mac));
    let json = format!(
        "{{\n  \"about\": \"Spike #110: ADR 0010 section 3, SPAKE2 (spake2 0.4.0, Ed25519) inside NX. Scalars come from 64-byte seeds read as little-endian and reduced mod l. All bytes are hex.\",\n  \"h\": \"{}\",\n  \"code\": \"{code}\",\n  \"password\": \"{}\",\n  \"id_a\": \"{}\",\n  \"id_b\": \"{}\",\n  \"x_seed\": \"{}\",\n  \"y_seed\": \"{}\",\n  \"pake_start\": \"{}\",\n  \"pake_reply\": \"{}\",\n  \"pake_confirm\": \"{}\",\n  \"device_seed\": \"{}\",\n  \"pair\": \"{}\",\n  \"wrong_code\": \"481517\",\n  \"wrong_pake_start\": \"{}\",\n  \"wrong_pake_reply\": \"{}\"\n}}\n",
        hex(&h),
        hex(&pair::password(code)),
        hex(&pair::identity(pair::ID_HUB, &h)),
        hex(&pair::identity(pair::ID_DEVICE, &h)),
        hex(&x_seed),
        hex(&y_seed),
        hex(&start),
        hex(&reply),
        hex(&confirm),
        hex(&[7u8; 32]),
        hex(&pm),
        hex(&bad_start),
        hex(&bad_reply),
    );
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../vectors.json");
    if std::env::var("VECTORS_WRITE").is_ok() {
        std::fs::write(path, &json).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string(path).unwrap(),
        json,
        "vectors.json is stale"
    );
}
