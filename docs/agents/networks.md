# Test a shrimp away from home

Use a test hub, a paired phone, two 2.4 GHz networks and a board you can recover over USB.
For the S3, use a test tailnet or a dedicated device tag restricted to one port. Before
changing an existing installation, read the main checkout's `LOCAL.md` and agree with
the owner on downtime, a backup and what to restore. Keep the backup private. Flash
contains readable keys and passwords. Never post a login QR, a network name or a raw log.

For a screen review without hardware, use the [Networks fixture](app.md#networks-383).
For a release candidate, record the board, firmware and hub versions, the outcomes below,
reconnect times and the **lowest** internal heap and stack headroom. Distinguish a skipped
test from a pass. A relay seen during discovery doesn't establish a working relay-only link.

## Before leaving

1. [Connect and pair](firmware.md#setup-over-usb) at home. In the PWA, open **Shrimps**,
   choose the board and open **Networks**. The first network should say **Connected now**.
   An older hub, an older board or an unpaired link cannot take these requests.
2. With the second network switched off, add it. Close and reopen the page. Confirm the
   name is saved, the password is absent and the first network is still connected.
   Replace the second password and try forgetting and adding the second network again.
   Check that the first cannot be changed here. An empty field alone must never save an
   open network. Fill all eight slots with test profiles and check that none is evicted.
3. On the C6, check that only Wi-Fi controls appear. Test switching between two networks
   that can both reach the same LAN hub. For the S3, make the second network an isolated
   hotspot with internet access and no route to the home LAN.
4. For S3 remote access, [configure the device listener and verify the tag's effective
   policy](hub.md#on-the-tailnet---tailnet). This is separate from the phone's HTTPS
   connection. Keep a working LAN address. Enable remote access on the phone and scan
   the code **on the board** privately. Verify the device and tag before approval.
   Check that the home session still uses the LAN.

## Away and back

- Turn off the first network. With neither network available, check that the phone cannot
  edit. Bring up the second network. Verify its connected status and the route in the app.
  Deliver a fresh scene, press a button and verify the hub acknowledges the event.
  A stale scene on the screen is insufficient evidence.
- Restart on the second network without a USB command. Repeat the scene and button check.
  On the S3, expect the existing sign-in to work. Repeat with direct UDP unavailable on
  the test network and verify delivery over a relay. Exercise repeated Wi-Fi drops, hub
  restarts and an extended idle period on battery. Record power use, memory minima and
  any unexpected restart or stack warning.
- Restore the first network, turn off the second and check that a new connection uses the
  LAN. On the S3, turn remote access off, restart and verify it stays off. Turn it back on
  and check that the identity is retained. On a disposable test node, remove the tag and
  verify the hub drops the remote session. Restore LAN access before removing the sign-in.
  Restart and check that signing in again needs a new approval.
- Remove any temporary devices from the tailnet and hub, and restore the agreed configuration.
  If a change lost its reply, refresh the list before trying again. For a stranded board,
  use USB to supply a reachable network and hub. Avoid clearing the pairing as a first step.
