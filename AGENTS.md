# OpenShrimp

A small square screen within arm's reach that shows what your AI is doing and asks you when it
needs you. An LLM composes **widgets** from one design language; **ShrimpOS** (our firmware on an
ESP32 AMOLED board) lays them out and draws them; a self-hosted **hub** connects the device to
the agent harness you already use. Early prototype stage: nothing ships yet.

Read before changing anything:

- [docs/vision.md](docs/vision.md): the why. [docs/principles.md](docs/principles.md): the
  rules every change is checked against (earlier ones win).
- [docs/architecture.md](docs/architecture.md): the parts and how they talk.
- [docs/design/README.md](docs/design/README.md): the design language and element catalog. The
  rendered boards in `docs/design/rounds/png/` win over prose on how things look.
- [docs/adr/](docs/adr/): why things are the way they are. New decisions go into an ADR or the
  docs, never only into a chat or a PR thread.
- [docs/agents/](docs/agents/): task guides for agents (running things, flashing the device).

**Machine setup lives in `LOCAL.md`** (main checkout root, git-ignored): how to reach the device,
which ports are free, what must not be touched. Read it first; in a worktree, read it from the
main checkout. Never copy anything from it into the repo.

## Layout

- `packages/schema`: tokens, device catalog, widget rules, scenarios (Apache-2.0)
- `packages/protocol`: device ⇄ controller messages (Apache-2.0)
- `packages/link`: the device link (`crates/shrimp-link`, Noise) as WebAssembly (Apache-2.0)
- `packages/os`: the scene policy, a pure reducer that decides what is on screen (runs in the hub and the lab)
- `packages/hub`: the controller as a Bun process: device link, MCP server, apps, the brain over ACP,
  voice, connections, the secret store, pairing
- `packages/lab`: the React design lab and OS simulator
- `packages/app`: the phone app (a PWA), served by the hub under `/app/`; on the real hub over the owner role (`packages/owner-client`), or a mock (`?fixture=`)
- `website/`: static Astro landing page for GitHub Pages
- `integrations/`: `claude-code` (the plugin whose hooks report sessions to the hub) and `home-assistant` (the custom integration that shares chosen lights, switches and sensors with it)
- `crates/`: `shrimp-core` (the Rust core: layout, collapse, display list, rasterizer, touch, overlay),
  `shrimp-link` and `shrimp-link-wasm` (the encrypted link), `shrimp-render` (host renders and
  benchmarks), `shrimp-firmware` (ShrimpOS on ESP32-C6 and ESP32-S3; outside the root workspace and the gate,
  built by its own CI job, see [docs/agents/firmware.md](docs/agents/firmware.md))
- `docs/design/rounds/`: the design rounds (boards, html, png; `render.sh` re-renders)
- `docs/research/`: earlier explorations that inform the design (not decisions)

## Stack

- TypeScript on Bun (workspace), React and Vite for the design lab and the phone app; Zod for
  schemas; json-render for the widget envelope (pinned exact version, pre-1.0)
- Rust for the device core and the link (Noise), compiled to WebAssembly for the browser and the
  hub; ESP-IDF via `esp-idf-svc` underneath the firmware (confirmed by the C6 spike, ADR 0005)
- On the hub: MCP (the official SDK), ACP for the brain, QuickJS-NG in WebAssembly for app
  functions, sherpa-onnx for speech to text
- Nix flake for the dev shell (NixOS machine: no global toolchains)

## Ways of working

- Features follow the `playbook` skill: brainstorm, an epic with subtasks, a stack of PRs
  (`gh-stack` skill). Planning lives on GitHub issues, using the `issue-tracker` skill's
  conventions (tracker / epic / task / spike / bug, iterations as milestones).
- The gate: `nix develop -c bun run check` (format check, lint, typecheck and tests for TypeScript
  and Rust; see [docs/agents/dev-shell.md](docs/agents/dev-shell.md)) must pass before every
  commit and in CI.
- Visual changes: render them, look at the screenshots yourself, and put them in the PR.
- Spikes never merge: they live on `spike/<n>-<topic>` and end with a verdict on the issue.

## Licence

FSL-1.1-ALv2 ([LICENSE.md](LICENSE.md)) for the project. The schema, protocol and SDK packages
are Apache-2.0, each with its own `LICENSE` file, so others can build integrations and firmware
freely. See [ADR 0004](docs/adr/0004-licence-split.md).

## Privacy

The repo is public. No real names, emails, hostnames, tokens, serial numbers or MAC addresses in
code, docs, issues, PRs or commits. No photos of people.
