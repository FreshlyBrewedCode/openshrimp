# 0004: FSL-1.1-ALv2 for the project, Apache-2.0 for schema, protocol and SDKs

- Status: accepted (2026-12-04)

## Context

OpenShrimp is public and meant to be open and extensible, but the author wants to keep others
from selling it as a competing product. Harness integrations, widgets and alternative firmware
should be unencumbered.

## Decision

- The project is licensed under the **Functional Source License, FSL-1.1-ALv2**
  ([LICENSE.md](../../LICENSE.md)): use, modify and redistribute for any purpose except a
  competing commercial use; each version becomes Apache-2.0 two years after release.
- The **widget schema, device protocol and client SDK packages** (`packages/schema`,
  `packages/protocol`, and future SDKs) are **Apache-2.0**, each with its own `LICENSE` file
  and `license` field.

## Consequences

- FSL is not OSI-approved; a project named *Open*Shrimp may draw comments. The split keeps
  everything others build against fully open.
- GPL dependencies (e.g. Slint) can't go into the project.
- Third-party code keeps its own licence (json-render: Apache-2.0; ESP-IDF: Apache-2.0).
