# 0019. Taking a shrimp to another network

Proposed for [#379](https://github.com/FreshlyBrewedCode/openshrimp/issues/379).
Extends [device pairing](0010-device-pairing-flow-and-link-encryption.md) and
[the phone's owner role](0014-the-phone-app-and-the-hub.md).

## Context

A shrimp has two separate jobs when it leaves home. It needs a Wi-Fi address, then
a route to its paired hub. A hotspot can supply the first while the hub's private
LAN address is unreachable. The owner should be able to prepare for this before
leaving, without changing the shrimp's identity or giving a widget access to passwords.

In [the S3 trial](https://github.com/FreshlyBrewedCode/openshrimp/issues/381) the device
received a scene and got an acknowledgment for a button event over a private tailnet.
The initial build had less internal RAM available than the four new task stacks
alone needed. Even with revised allocation settings, internal headroom fell to about
6 KiB during reconnect. The C6 has no comparable result.

## Decision

**Configure one online shrimp at a time from a paired owner phone.** The hub
terminates both encrypted links. It can see the password while forwarding the
request. Never copy it into the device directory, a subscription, telemetry, app
storage, an offline queue or a retry on a new session. Return names and status
only. A lost reply leaves the outcome uncertain. Read the device again before
trying another edit. Never fall back to plaintext management on an older device.

**Prepare Wi-Fi before travelling.** The phone can store up to eight profiles,
including networks out of range. Saving a password does not prove it works. Keep
the current network during remote edits, even when the list is full. Use USB
for initial setup, for a deliberate change to the network in use, or if the
shrimp can no longer reach the hub. Keep the last joined network in the
single-network record for rollback. A hub outage alone must not trigger Wi-Fi
rotation. A captive portal still needs another way to connect.

**Make remote access optional and S3-only.** Prefer the ordinary LAN connection.
A paired hub may offer a separate device listener on its own tailnet IPv4 address.
The owner opts a particular S3 in. The phone cannot choose an arbitrary host or
port. Show the login QR on the shrimp. Keep its credentials on the device.
No shared enrollment secret ships in the image. Keep the pinned, encrypted
device protocol on the remote path, including after a reconnect or reboot.
Never expose owner, simulator, pairing or administration endpoints there.

Use a dedicated [Tailscale device tag](https://tailscale.com/docs/features/tags)
and limit its effective access to the hub's device port. Check for broader grants
before enrollment. A tag request is not proof of the assigned identity. The hub
must independently check the incoming peer and still authenticate the paired
device. Fail closed if identity cannot be checked. Keep local recovery available
if login, the control service or the relay fails.

## Consequences

- The PWA needs both links for a change. Prepare the second network and complete
  enrollment while the shrimp is still reachable at home.
- Somebody with physical access can read unencrypted flash. Protect the board
  and backups. Removing a record is not a secure erase. If a board is lost,
  revoke both its hub pairing and its tailnet identity. Turning off the route
  and deleting the local identity are distinct operations.
- The S3 uses an independent client, [MicroLink](https://github.com/CamM2325/microlink).
  Review updates to that dependency separately. Retain the device's update
  checks, restrict memory use, and measure low-water marks on actual hardware.
  A successful build or ping alone is insufficient release evidence.
