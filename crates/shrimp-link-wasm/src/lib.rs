//! `shrimp-link` for JavaScript: the hub (Bun) and the lab's simulator (the browser). A thin
//! layer of wasm-bindgen classes over the crate's state machines; every byte layout and every
//! check stays in `shrimp-link`. The TypeScript wrapper is `packages/link`.
//!
//! Errors become thrown `Error`s whose message is the crate's (`"noise message did not verify"`):
//! they say what failed, never anything secret.

use shrimp_link as link;
use wasm_bindgen::prelude::*;

fn err(e: link::Error) -> JsError {
    JsError::new(&e.to_string())
}

fn key32(bytes: &[u8]) -> Result<[u8; 32], JsError> {
    bytes.try_into().map_err(|_| err(link::Error::Key))
}

fn hash32(bytes: &[u8]) -> Result<[u8; 32], JsError> {
    bytes
        .try_into()
        .map_err(|_| JsError::new("the handshake hash is 32 bytes"))
}

fn mode(byte: u8) -> Result<link::Mode, JsError> {
    link::Mode::from_byte(byte).map_err(err)
}

/// The protocol version of the link (3).
#[wasm_bindgen(js_name = linkVersion)]
pub fn link_version() -> u8 {
    link::VERSION
}

/// The longest body one frame carries.
#[wasm_bindgen(js_name = maxBody)]
pub fn max_body() -> usize {
    link::MAX_BODY
}

// ---------- keys ----------

/// A new hub link key pair: 32 bytes private ‖ 32 bytes public.
#[wasm_bindgen(js_name = generateHubKey)]
pub fn generate_hub_key() -> Result<Vec<u8>, JsError> {
    let k = link::HubKeyPair::generate().map_err(err)?;
    Ok([k.private, k.public].concat())
}

/// The public half of a hub link key.
#[wasm_bindgen(js_name = hubPublicKey)]
pub fn hub_public_key(private: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(link::HubKeyPair::from_private(private)
        .map_err(err)?
        .public
        .to_vec())
}

/// A new device seed (Ed25519, 32 bytes): the simulator's identity.
#[wasm_bindgen(js_name = generateSeed)]
pub fn generate_seed() -> Result<Vec<u8>, JsError> {
    Ok(link::sign::generate_seed().map_err(err)?.to_vec())
}

/// The device's public key for its seed.
#[wasm_bindgen(js_name = devicePublicKey)]
pub fn device_public_key(seed: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(link::sign::public_key(&key32(seed)?).to_vec())
}

/// The 110 bytes a device signs (mode 1: `hello`, 2: `pair`).
#[wasm_bindgen(js_name = signedPayload)]
pub fn signed_payload(
    mode_byte: u8,
    hub_id: &[u8],
    hash: &[u8],
    public: &[u8],
) -> Result<Vec<u8>, JsError> {
    let hub_id: [u8; 16] = hub_id
        .try_into()
        .map_err(|_| JsError::new("the hub id is 16 bytes"))?;
    Ok(link::sign::payload(mode(mode_byte)?, &hub_id, &hash32(hash)?, &key32(public)?).to_vec())
}

/// The device's signature (64 bytes) over this connection's payload.
#[wasm_bindgen]
pub fn sign(seed: &[u8], mode_byte: u8, hub_id: &[u8], hash: &[u8]) -> Result<Vec<u8>, JsError> {
    let hub_id: [u8; 16] = hub_id
        .try_into()
        .map_err(|_| JsError::new("the hub id is 16 bytes"))?;
    let (_, sig) = link::sign::sign(&key32(seed)?, mode(mode_byte)?, &hub_id, &hash32(hash)?);
    Ok(sig.to_vec())
}

// ---------- the pairing address (#147) ----------

/// The pairing address the shrimp's QR code carries: `openshrimp:pair?v=1&k=…&s=…` for the
/// device's public key (32 bytes) and the QR secret (16 bytes).
#[wasm_bindgen(js_name = pairingAddress)]
pub fn pairing_address(key: &[u8], secret: &[u8]) -> Result<String, JsError> {
    let secret: [u8; 16] = secret
        .try_into()
        .map_err(|_| JsError::new("the QR secret is 16 bytes"))?;
    Ok(link::address::address(&key32(key)?, &secret))
}

/// A new QR secret (16 bytes) from the system's randomness, one per pairing session.
#[wasm_bindgen(js_name = drawQrSecret)]
pub fn draw_qr_secret() -> Vec<u8> {
    link::address::draw_secret_system().to_vec()
}

// ---------- the link ----------

/// An established link: seal and open frames 3 and after.
#[wasm_bindgen]
pub struct Link {
    inner: link::Link,
    buf: Vec<u8>,
}

#[wasm_bindgen]
impl Link {
    /// One frame: `kind` (1 text, 2 binary) and the body.
    pub fn seal(&mut self, kind: u8, body: &[u8]) -> Result<Vec<u8>, JsError> {
        self.inner
            .seal(link::Kind::from_byte(kind), body, &mut self.buf)
            .map_err(err)?;
        Ok(self.buf.clone())
    }

    /// One frame's plaintext: the kind byte, then the body. A failure closes the link for good.
    pub fn open(&mut self, frame: &[u8]) -> Result<Vec<u8>, JsError> {
        let kind = self.inner.open(frame, &mut self.buf).map_err(err)?;
        let mut out = Vec::with_capacity(1 + self.buf.len());
        out.push(kind.byte());
        out.extend_from_slice(&self.buf);
        Ok(out)
    }

    #[wasm_bindgen(getter)]
    pub fn closed(&self) -> bool {
        self.inner.is_closed()
    }
}

/// The end of a handshake.
#[wasm_bindgen]
pub struct Established {
    frame: Vec<u8>,
    payload: Vec<u8>,
    hash: Vec<u8>,
    hub_key: Vec<u8>,
    link: Option<Link>,
}

#[wasm_bindgen]
impl Established {
    /// The hub's frame 2 to send (empty on the device's side).
    #[wasm_bindgen(getter)]
    pub fn frame(&self) -> Vec<u8> {
        self.frame.clone()
    }

    /// The hub's payload from frame 2 (empty on the hub's side).
    #[wasm_bindgen(getter)]
    pub fn payload(&self) -> Vec<u8> {
        self.payload.clone()
    }

    /// The handshake hash `h`.
    #[wasm_bindgen(getter)]
    pub fn hash(&self) -> Vec<u8> {
        self.hash.clone()
    }

    /// The hub's static key, as the device received it (empty on the hub's side).
    #[wasm_bindgen(getter, js_name = hubKey)]
    pub fn hub_key(&self) -> Vec<u8> {
        self.hub_key.clone()
    }

    /// The link (once).
    #[wasm_bindgen(js_name = takeLink)]
    pub fn take_link(&mut self) -> Result<Link, JsError> {
        self.link
            .take()
            .ok_or_else(|| JsError::new("the link was taken"))
    }
}

fn wrap(frame: Vec<u8>, payload: Vec<u8>, e: link::Established, device: bool) -> Established {
    Established {
        frame,
        payload,
        hash: e.hash.to_vec(),
        hub_key: if device {
            e.hub_key.to_vec()
        } else {
            Vec::new()
        },
        link: Some(Link {
            inner: e.link,
            buf: Vec::new(),
        }),
    }
}

/// The hub's side: frame 1 read, frame 2 to write.
#[wasm_bindgen]
pub struct HubHandshake {
    inner: link::Accepted,
}

#[wasm_bindgen]
impl HubHandshake {
    /// Read frame 1 with the hub's private link key. Throws on another version (the message
    /// names it), an unknown mode, or a message 1 that does not verify.
    pub fn accept(hub_private: &[u8], frame1: &[u8]) -> Result<HubHandshake, JsError> {
        Ok(HubHandshake {
            inner: link::Accepted::read(&key32(hub_private)?, frame1).map_err(err)?,
        })
    }

    /// 1: connect (NK), 2: pair (NX).
    #[wasm_bindgen(getter)]
    pub fn mode(&self) -> u8 {
        self.inner.mode() as u8
    }

    /// Frame 2 with `payload` (the JSON `hub` message), and the link. Consumes the handshake.
    pub fn respond(self, payload: &[u8]) -> Result<Established, JsError> {
        let (frame, e) = self.inner.respond(payload).map_err(err)?;
        Ok(wrap(frame, Vec::new(), e, false))
    }
}

/// The device's side: frame 1 written, frame 2 to read.
#[wasm_bindgen]
pub struct DeviceHandshake {
    inner: link::DeviceHandshake,
    frame1: Vec<u8>,
}

#[wasm_bindgen]
impl DeviceHandshake {
    /// Connect (NK) to the hub with this link key.
    pub fn connect(hub_key: &[u8]) -> Result<DeviceHandshake, JsError> {
        let (inner, frame1) = link::DeviceHandshake::connect(&key32(hub_key)?).map_err(err)?;
        Ok(DeviceHandshake { inner, frame1 })
    }

    /// Ask to pair (NX).
    pub fn pair() -> Result<DeviceHandshake, JsError> {
        let (inner, frame1) = link::DeviceHandshake::pair().map_err(err)?;
        Ok(DeviceHandshake { inner, frame1 })
    }

    /// Frame 1 to send.
    #[wasm_bindgen(getter)]
    pub fn frame1(&self) -> Vec<u8> {
        self.frame1.clone()
    }

    /// Read frame 2. Consumes the handshake.
    pub fn finish(self, frame2: &[u8]) -> Result<Established, JsError> {
        let (payload, e) = self.inner.finish(frame2).map_err(err)?;
        Ok(wrap(Vec::new(), payload, e, true))
    }
}

// ---------- pairing: the PAKE seam (shrimp_link::pake) ----------

fn secret<'a>(kind: &str, bytes: &'a [u8]) -> Result<link::pake::Secret<'a>, JsError> {
    match kind {
        "code" => Ok(link::pake::Secret::Code(bytes)),
        "qr" => Ok(link::pake::Secret::Qr(bytes)),
        "join" => Ok(link::pake::Secret::Join(bytes)),
        _ => Err(JsError::new(
            "a pairing secret is \"code\", \"qr\" or \"join\"",
        )),
    }
}

/// The hub's side of the code's PAKE (side A).
#[wasm_bindgen]
pub struct HubPake {
    inner: link::pake::HubPake,
    message: Vec<u8>,
}

#[wasm_bindgen]
impl HubPake {
    /// Start with the secret the user brought (`kind` "code": six ASCII digits; "qr": 16 bytes;
    /// "join": a phone's 16-byte enrolment secret, ADR 0014).
    pub fn start(kind: &str, secret_bytes: &[u8], hash: &[u8]) -> Result<HubPake, JsError> {
        let (inner, message) =
            link::pake::HubPake::start(secret(kind, secret_bytes)?, &hash32(hash)?).map_err(err)?;
        Ok(HubPake { inner, message })
    }

    /// `pake-start`'s `m`.
    #[wasm_bindgen(getter)]
    pub fn message(&self) -> Vec<u8> {
        self.message.clone()
    }

    /// Check `pake-reply`; returns the hub's mac for `pake-confirm`. Throws
    /// "confirmation did not match" on a wrong code.
    pub fn finish(self, device_message: &[u8], device_mac: &[u8]) -> Result<Vec<u8>, JsError> {
        Ok(self
            .inner
            .finish(device_message, device_mac)
            .map_err(err)?
            .to_vec())
    }
}

/// The device's side of the code's PAKE (side B): the simulator's, once it pairs.
#[wasm_bindgen]
pub struct DevicePake {
    inner: link::pake::DevicePake,
    message: Vec<u8>,
    mac: Vec<u8>,
}

#[wasm_bindgen]
impl DevicePake {
    pub fn reply(
        kind: &str,
        secret_bytes: &[u8],
        hash: &[u8],
        hub_message: &[u8],
    ) -> Result<DevicePake, JsError> {
        let (inner, r) =
            link::pake::DevicePake::reply(secret(kind, secret_bytes)?, &hash32(hash)?, hub_message)
                .map_err(err)?;
        Ok(DevicePake {
            inner,
            message: r.message,
            mac: r.mac.to_vec(),
        })
    }

    #[wasm_bindgen(getter)]
    pub fn message(&self) -> Vec<u8> {
        self.message.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn mac(&self) -> Vec<u8> {
        self.mac.clone()
    }

    /// Check `pake-confirm`. Throws "confirmation did not match".
    pub fn confirm(self, hub_mac: &[u8]) -> Result<(), JsError> {
        self.inner.confirm(hub_mac).map_err(err)
    }
}

/// A fresh six-digit code (ASCII digits, leading zeros kept).
#[wasm_bindgen(js_name = drawCode)]
pub fn draw_code() -> String {
    String::from_utf8_lossy(&link::pake::draw_code_system()).into_owned()
}

/// The test vectors as JSON (name → value), computed by this build: the hub's tests compare
/// them with `crates/shrimp-link/tests/vectors.json`. Fixed keys inside; never for a link.
#[wasm_bindgen(js_name = testVectors)]
pub fn test_vectors() -> Result<String, JsError> {
    link::vectors::json().map_err(err)
}
