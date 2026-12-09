# 0009: Device identity and pairing

- Status: accepted (2026-12-07). Step 2's flow and the link encryption are decided in
  [ADR 0010](0010-device-pairing-flow-and-link-encryption.md) (2026-12-09): the user types the
  shrimp's code (or scans its QR code) instead of comparing two codes, and the link runs inside
  Noise.

## Context

Wave 1's device socket is unauthenticated: any local process can connect as a device, see every
widget and answer every ask. That was fine while the hub listened on loopback only. A real board
on the desk talks to the hub over Wi-Fi, so the hub has to listen on the LAN, and the architecture
already said pairing comes before that. Pairing is also part of the product (QR code plus short
code, `R4Handoff`), not a formality to skip because a shortcut is easier now. The C6 board has no
flash encryption, and eFuses are never burnt during development, so anything stored on it can be
read out with physical access.

## Decision

- **Each device has its own key pair,** generated on the device at first boot (Ed25519) and kept
  in its non-volatile storage. The **public key is the device's identity.** The hub stores the
  public keys of paired devices, and no shared secret.
- **Every connection proves the key:** the hub sends a challenge, the device signs it. This is an
  addition to the device protocol (`packages/protocol`, Apache-2.0), so other firmware can
  implement it.
- **Step 1, pairing by hand (now):** the flash script reads the board's public key and registers
  it with the hub (`openshrimp device add <name> <public key>`). The hub listens beyond loopback
  only with an explicit opt-in, and there it lets in paired devices only.
  `openshrimp device list` and `device remove` show and revoke them.
- **Step 2, the pairing flow (designed now, built soon after step 1):** an unpaired device finds
  the hub (mDNS on the LAN, or a configured address), connects, and shows a **QR code plus a short
  code**. The QR code carries the device's key fingerprint and a one-time code. The user scans it
  in the companion app (or confirms the short code in the CLI); the hub registers the key, both
  sides show the same short code to compare, and the shrimp celebrates.
- Step 1 is the same identity and the same sign-in as step 2, registered by hand: nothing from
  step 1 is thrown away.
- **The identity is a login, not a vault.** The device holds no hub secrets and no integration
  credentials ([ADR 0008](0008-integrations-plugins-and-secrets.md)). A key read out of a stolen
  board lets someone pose as that device until it is removed, nothing more.
- **Per device:** the hub knows which device answered an ask, can revoke one device, and can later
  give devices different views (a shrimp lent out in "the reef" does not see your coding agents).
- **The simulator pairs too,** with a key kept in the browser, once step 2 exists. Until then the
  simulator on loopback (and behind `--allow-host`, with its warning) works as today.

## Consequences

- Still open, decided in the pairing tasks: **encrypting the LAN link** (TLS with the hub's
  certificate pinned during pairing, or a lighter handshake such as Noise). Until then a paired
  device signs in, but the traffic on the LAN is not encrypted: acceptable on a home network
  during development, listed as a known limit.
- Wi-Fi credentials are baked in at build time for now; setup over Bluetooth from the companion
  app comes later.
- Firmware needs key generation, key storage and a signature at connect time; the hub needs a
  device store next to `tokens.json`.
- The pairing boards in the design rounds (`R4Handoff`) are the user-facing flow.
