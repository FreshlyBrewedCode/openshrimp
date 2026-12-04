# Architecture decision records

| #                                              | Decision                                                               | Status   |
| ---------------------------------------------- | ---------------------------------------------------------------------- | -------- |
| [0001](0001-renderer.md)                       | Our own Rust renderer behind a display list, plus a React design lab   | accepted |
| [0002](0002-widget-format.md)                  | json-render specs with a strict device catalog; the OS owns layout     | accepted |
| [0003](0003-device-protocol-and-controller.md) | Transport-independent device protocol; the controller is a role        | accepted |
| [0004](0004-licence-split.md)                  | FSL-1.1-ALv2 for the project, Apache-2.0 for schema, protocol and SDKs | accepted |
| [0005](0005-hardware-and-firmware-base.md)     | ESP32-S3 main target, C6 for bring-up; ESP-IDF under Rust              | proposed |

New ADR: next number, `NNNN-short-title.md`, sections Context / Decision / Consequences.
