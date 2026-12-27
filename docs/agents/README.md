# Agent guides

Task-oriented guides for agents working on OpenShrimp. Each guide answers "how do I do X here"
in a few steps. Add one when you find yourself explaining the same thing twice; keep them short
and current (a wrong guide is worse than none).

Before anything else: `LOCAL.md` in the main checkout (git-ignored) says how to reach the device
on this machine, which ports are free and what must not be touched.

| Guide                                                                              | Status                                     |
| ---------------------------------------------------------------------------------- | ------------------------------------------ |
| [Dev shell and the gate](dev-shell.md)                                             | written                                    |
| [Design lab: run, screenshots, add an element](lab.md)                             | written (the simulator part comes with it) |
| [The phone app: run it on the mock, the HubClient, screenshots](app.md)            | written (#153)                             |
| [Run the hub](hub.md)                                                              | written                                    |
| [Test saved Wi-Fi and S3 remote access](networks.md)                               | written (#383)                             |
| [Apps: manifest, tools, limits, validation, debugging](apps.md)                    | written (#39)                              |
| [Claude Code on the desk (plugin, connect)](claude-code.md)                        | written (#8)                               |
| [Build and flash firmware, back up and restore stock](firmware.md)                 | written (C6 spike, #9)                     |
| [The Rust core: layout, scenes, display list, tests](core.md)                      | written (#31)                              |
| [The link crate: Noise, the PAKE, the WebAssembly build](link.md)                  | written (#121)                             |
| [Connect Gmail and Google Calendar (with the user)](connect-gmail-and-calendar.md) | written (#137), not yet followed           |
| [Home: devices and sensors, Home Assistant, Hue, and adding a provider](home.md)   | written (#395, #396, #397, #402)           |
| [Releases: versions, the index, signing, guardrails, firmware](releases.md)        | in progress (epic #227)                    |

## Rules that apply everywhere

- Never burn eFuses on a board (no Secure Boot, flash encryption or download-mode changes).
- One agent at a time on the serial port.
- Servers on 127.0.0.1, on the ports `LOCAL.md` allows; tests use temp dirs and free ports.
- Screenshots: look at them yourself before claiming something looks right; the boards in
  `docs/design/rounds/png/` are the reference.
