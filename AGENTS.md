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

## Layout (planned; it grows with the first epic)

- `packages/schema`: tokens, device catalog, widget rules, scenarios (Apache-2.0)
- `packages/protocol`: device ⇄ controller messages (Apache-2.0)
- `packages/link`: the device link (`crates/shrimp-link`, Noise) as WebAssembly (Apache-2.0)
- `packages/hub`: the controller as a Bun process: device link, MCP server, scene policy
- `packages/lab`: the React design lab and OS simulator
- `packages/app`: the phone app (a PWA), served by the hub under `/app/`; on a mock of the hub for now
- `packages/app`: the phone app (a PWA), served by the hub under `/app/`; on a mock of the hub for now
- `integrations/`: harness integrations (`claude-code`: the plugin whose hooks report sessions to the hub)
- `crates/`: the Rust core (layout, collapse, display list, rasterizer) and firmware
- `docs/design/rounds/`: the four design rounds (boards, html, png; `render.sh` re-renders)
- `docs/research/`: earlier explorations that inform the design (not decisions)

## Stack

- TypeScript on Bun (workspace), React for the design lab and later the PWA; Zod for schemas;
  json-render for the widget envelope (pinned exact version, pre-1.0)
- Rust for the device core, compiled to WebAssembly for the browser; ESP-IDF via `esp-idf-svc`
  underneath the firmware (confirmed by the C6 spike, ADR 0005)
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
