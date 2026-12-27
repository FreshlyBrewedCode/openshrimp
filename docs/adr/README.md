# Architecture decision records

| #                                                       | Decision                                                                                      | Status                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------- |
| [0001](0001-renderer.md)                                | Our own Rust renderer behind a display list, plus a React design lab                          | accepted                         |
| [0002](0002-widget-format.md)                           | json-render specs with a strict device catalog; the OS owns layout                            | accepted                         |
| [0003](0003-device-protocol-and-controller.md)          | Transport-independent device protocol; the controller is a role                               | accepted                         |
| [0004](0004-licence-split.md)                           | FSL-1.1-ALv2 for the project, Apache-2.0 for schema, protocol and SDKs                        | accepted                         |
| [0005](0005-hardware-and-firmware-base.md)              | ESP32-S3 main target, C6 first desk device; ESP-IDF under Rust                                | accepted                         |
| [0006](0006-assistant-and-agent-roles.md)               | The shrimp is an assistant; the assistant composes the screen, watched agents report          | accepted                         |
| [0007](0007-apps-on-the-hub.md)                         | Apps on the hub: a manifest of widget templates and sandboxed functions, run without a model  | accepted                         |
| [0008](0008-integrations-plugins-and-secrets.md)        | The hub as MCP client and gateway, plugins with trust tiers, secrets encrypted at rest        | accepted                         |
| [0009](0009-device-identity-and-pairing.md)             | A key pair per device; pairing by hand first, then QR plus short code                         | accepted                         |
| [0010](0010-device-pairing-flow-and-link-encryption.md) | The device link encrypted with Noise; pairing by a QR code or a typed six-digit code          | accepted (amended 2026-12-10)    |
| [0011](0011-widget-order-per-owner.md)                  | Widget order per owner; the agents ordered by attention by default                            | accepted                         |
| [0012](0012-the-brain-over-acp.md)                      | The brain you bring, over ACP; a provider abstraction with two roles                          | accepted                         |
| [0013](0013-the-secret-store.md)                        | The secret store: one interface, the strongest backend per platform                           | accepted                         |
| [0014](0014-the-phone-app-and-the-hub.md)               | The phone app: a paired, trusted peer in the owner role on the encrypted link, over HTTPS     | proposed (partly decided, built) |
| [0015](0015-firmware-updates-over-the-air.md)           | Firmware over the air: two slots, trust in the release keys and your hub, one system update   | accepted (amended 2026-12-14)    |
| [0016](0016-hub-releases-and-self-update.md)            | The hub as a release: one tarball, a pinned runtime, a launcher that goes back                | accepted                         |
| [0017](0017-the-shelf-put-away-and-bring-back.md)       | The shelf: put away dismisses what is finished and hides what is alive; state in the hub's OS | accepted                         |
| [0018](0018-pages-and-widgets.md)                       | Reading pages and glanceable widgets share typed data and have separate lifetimes             | accepted                         |
| [0019](0019-networks.md)                                | Saved Wi-Fi and opt-in S3 remote access from a paired phone                                   | proposed                         |
| [0020](0020-home.md)                                    | Share selected devices with the assistant and apps                                            | proposed                         |

New ADR: next number, `NNNN-short-title.md`, sections Context / Decision / Consequences.
