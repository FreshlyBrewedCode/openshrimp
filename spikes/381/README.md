# S3 tailnet experiment (#381)

Can a paired S3 drive its normal display and encrypted device connection from a
second Wi-Fi network using [MicroLink 2.3.0](https://github.com/CamM2325/microlink/releases/tag/v2.3.0)?
Keep the verdict on #381. This is a throwaway branch. The regular builds on
this branch still produce the saved-network firmware for comparison.

## Build from a clean checkout

From the repository root, with the firmware prerequisites in
[the firmware guide](../../docs/agents/firmware.md) installed, run

```sh
cd crates/shrimp-firmware
nix develop .#s3 -c bash ../../spikes/381/build.sh
```

The script verifies the upstream archive, patches a temporary source copy, checks
the stacks and produces `.local/spike-381/probe-s3.bin`. It never flashes a board.
The probe uses a MicroLink internal API to queue the peer handshake while the
main loop keeps rendering. It then uses the existing ESP WebSocket client on the
lwIP route. Relay certificate checks and packet filtering stay on. ShrimpOS alone
decides whether to confirm an update.

The four tunnel tasks need 42 KiB of internal stack space plus task metadata.
Keep the standard dynamic Wi-Fi transmit buffers. On the S3, enabling
`SPIRAM_TRY_ALLOCATE_WIFI_LWIP` also selected larger static Wi-Fi buffer pools
and left only 36,535 bytes of internal memory before tunnel startup. The probe
uses external RAM for TLS and prefers it for ordinary allocations above 512
bytes. Check the internal heap again after joining Wi-Fi and before enrollment.

## Trial

1. Check the S3 chip, device identity and pairing against the installation record.
   Protect a backup and have a known-good recovery image ready. Keep the existing
   update safeguards. Use the regular firmware first to record idle current,
   frame timing, internal heap, largest free block and stack margins. Try a second
   saved network and a return to the first.
2. Use an isolated test tailnet or a restricted device policy. Before approval,
   check the effective grants limit `tag:shrimp` to the intended device port.
   The build requests this tag during registration and map updates.
   The control plane decides whether to
   grant it. Verify the node has exactly that tag with `tailscale whois` before
   opening the forward and again after each reconnect. If the device is owned
   by a user or the tag is missing, reboot it and revoke the node. Provide
   a device-only listener at the hub's tailnet IPv4, or a temporary source-limited
   TCP forward from that address to the device listener. Keep administration and
   owner endpoints private. Do not enable the microphone.
3. On the experimental image, with Wi-Fi up and the hub pinned, send
   `tailnet <tailnet-IPv4>:<device-port>` over USB. Scan the login QR privately.
   The display accepts the Tailscale HTTPS login site and a URL of up to 106 bytes.
   Treat the code, device logs and flash backups as private. Enrollment persists
   keys in unencrypted NVS. A reboot resets the route override only.
4. Record `NUM|probe`, `NUM|internal` and stack minima at startup, enrollment,
   link establishment and reconnect. State 1 means waiting for login, 2 means
   the peer tunnel is up. Other nonnegative states are 10 plus MicroLink's state
   number. Confirm traffic at the tailnet listener while the LAN path is unavailable.
   Require a live pinned, encrypted session, a scene change and a button round trip.
   Check direct and relayed paths, Wi-Fi changes, repeated drops and a second
   activation after reboot. Compare latency, idle current and frame timing with
   the baseline. The static stack checker cannot measure the four MicroLink tasks.
5. Remove the temporary listener, revoke the test identity and restore the
   original installation. Confirm pairing, settings and the encrypted LAN link.
   Record the measurements, any residual state and the recommendation on #381.

The experiment forces the remote route for one boot. Automatic fallback and
production enrollment depend on the result.
