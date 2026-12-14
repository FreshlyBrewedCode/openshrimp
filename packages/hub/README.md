# @openshrimp/hub

The controller as a local Bun process: `openshrimp serve`. It holds the widgets, compiles them
for each device, runs the scene policy (`@openshrimp/os`) and talks to devices over the device
protocol (`@openshrimp/protocol`), to harnesses over MCP, and to integrations over a small HTTP
API. FSL-1.1-ALv2, like the rest of the project.

How to run it, the HTTP and MCP surface and the security model: [docs/agents/hub.md](../../docs/agents/hub.md).

## Inside

- `hub.ts`: the core, transport-free. Widget store (in memory; each entry is plain JSON so it
  can be persisted later), widget owners and the rule who may change a widget, validate → compile → `define`/`patch` per device, the OS reducer and
  its ticks, device sessions and events, waits for answers (`ask`).
- `compile.ts`: spec + state → the `define` for a device: `$state` resolved, fallbacks applied
  (Steps → Bar, List → Detail, …), the shape check that decides patch or new `rev`.
- `agents.ts`: agent reports (`PUT /api/agents/:id`) → the agent widget.
- `mcp.ts`: the MCP tools `show`, `update`, `ask`, `dismiss`, `list`, `guide` (stateless
  streamable HTTP), all behind the token's compose grant; `show`'s brief and the `guide` manuals;
  `list`'s compact answer; the instructions that make a client the shrimp assistant.
- `mcp-apps.ts`: the app tools (`app_list`, `app_call`, `app_define`, `app_test`,
  `app_keep`, `app_edit`, `app_pause`, `app_remove`) and running apps' actions as tools of their
  own (`reminders_add`), up to a budget.
- `server.ts`: `Bun.serve` on 127.0.0.1 (plus the LAN listener, when asked): `/device`, `/mcp`, `/api/agents/:id`, `/health`, and the
  built lab at `/` (`static.ts`); host, origin (plus the opt-in `--allow-host` names) and token checks.
- `device-auth.ts`: the sign-in, transport-free: the challenge, the signature check, paired or
  not, unsigned on loopback only; fingerprints. `devices.ts`: the device store (`devices.json`,
  written by the CLI only; the hub's last-seen times go in `devices-seen.json`) and the hub id
  (`hub.json`). `refusal-log.ts`: the throttled log line for refused connections. `device-cli.ts`: `openshrimp device add|list|remove`.
- `lan.ts`: the opt-in LAN listener (`--lan`): `/device` only, no browsers.
- `secure-link.ts`: protocol version 3 on a socket that asked for `/device?v=3`: the Noise
  handshake through `@openshrimp/link` (WebAssembly), silent refusals, then the hub core over the
  sealed link. `link-key.ts`: the hub's link key (`hub-link.key`, 0600, never logged).
- `connect.ts`: `openshrimp connect|disconnect claude-code` (token, client file, MCP entry, plugin
  via the `claude` CLI).
- `data.ts`, `store.ts`, `schedule.ts`, `wallclock.ts`: the data dir (what survives a restart):
  atomic, capped JSON documents (app stores, the runtime's record per app, reported agents in
  `agents.ts`), versioned ones (app
  manifests), and the schedule store with its single timer and wall-clock times in the hub's zone.

Third-party notices (the sandbox's engine): [NOTICE.md](NOTICE.md).

- `apps/`: the apps runtime (ADR 0007, guide: [docs/agents/apps.md](../../docs/agents/apps.md)).
  `runtime.ts` (`AppRuntime`: keep, versions, pause, remove, call, the per-app queue, restart),
  `run.ts` (one run: the store copy, the tools, all-or-nothing effects), `validate.ts` (validation
  at save and test runs on a draft), `sandbox.ts` + `quickjs.ts` (the sandbox: QuickJS-NG via
  `quickjs-wasi`, a fresh instance per run, limits, errors as data), `pointer.ts` (JSON Pointers
  into a store), `builtins.ts` + `builtin/reminders.json` (the built-in apps, installed and
  upgraded at start), `admin.ts` (the CLI's reading of the data dir and its requests to a running
  hub), `guide.ts` (what `guide {"topic": "app"}` teaches). `test-apps.ts`: the apps the tests use.
- `brain/`: the brain (ADR 0012, guide: [docs/agents/hub.md](../../docs/agents/hub.md#the-brain-the-assistant-over-acp)).
  `brain.ts` (the `Brain` interface, its events, the turn stream, approvals), `roles.ts`
  (`brain.json`: provider and model per role), `acp.ts` (`AcpBrain`: the adapter as a child
  process, one persistent session, resume, the fence check, approvals, cancel), `claude-code.ts`
  (the pinned adapter, its environment, the lean session options and the checks),
  `process-tree.ts` (stop a process with its children), `api.ts` (the direct-API provider, not
  built yet), `fake.ts` (`FakeBrain`, scripted turns for tests), `index.ts` (`Brains`: the roles
  at start, the status, the brain's in-memory MCP token), `policy.ts` (the one table: which tools
  run without asking, which ask), `instructions.md` (the brain's persona, one file), `log.ts`
  (the brain log). `test-acp-agent.ts`: a fake ACP agent for the tests; `smoke.test.ts`: the
  opt-in test of the real one.
- `talk.ts`: the talk flow (#108): a sentence to the brain, the talk state (thinking, reply that
  ends or awaits, approval, error) to the devices, the `reply` tool's rules. `cli-talk.ts`:
  `openshrimp say` and `openshrimp brain log | status`.
- `voice/`: voice (epic #102, guide: [docs/agents/hub.md](../../docs/agents/hub.md#voice-speech-to-text)).
  `voice.ts` (`Voice`: listen-start, audio chunks, listen-end per device connection into the talk
  flow), `intake.ts` (an utterance's chunks in order: gaps, repeats, the
  30 s cap), `speech.ts` (the `SpeechToText` interface and `WorkerSpeech`: the warm worker
  process, its load on the first listen and its idle stop), `worker.ts` (the worker itself:
  Silero VAD and Parakeet through sherpa-onnx), `model.ts` (the model files, their checksums,
  `voice setup`), `fake.ts` (`FakeSpeech` for tests) and `fake-worker.ts` (a stand-in worker
  process for the life-cycle tests), `wav.ts` (WAV files in and out). `cli-voice.ts`:
  `openshrimp voice setup | status | transcribe | say`.
- `secrets/`: the secret store (ADR 0013, guide: [docs/agents/hub.md](../../docs/agents/hub.md#secrets-openshrimp-secret)).
  `store.ts` (the `SecretStore` interface, names), `document.ts` (one JSON document per
  backend, the lock, atomic writes), `file.ts` (the encrypted file: AES-256-GCM, where its key
  comes from), `systemd-creds.ts` (user scope, host key; the probe), `index.ts` (choosing a
  backend), `redact.ts` (values kept out of logs), `memory.ts` (`MemorySecretStore` for tests),
  `fake-creds.ts` (a stand-in `systemd-creds`), `cli.ts` (`openshrimp secret …`).
- `connections/`: the hub as an MCP client and the brain's proxy (#129, guide:
  [docs/agents/hub.md](../../docs/agents/hub.md#connections-openshrimp-connection)). `store.ts`
  (`connections.json`: how to reach each, its secrets by name, each tool's setting),
  `tools.ts` (the kept tool lists, read or changes things, the defaults), `client.ts`
  (`Upstream`: one connection's SDK client, `ConnectionProblem` for what a person fixes),
  `transport.ts` (stdio: no shell, a minimal environment, its own process group),
  `proxy.ts` (`Connections`: the brain's three tools, approvals, the audit line),
  `approver.ts` (who may approve an outside action: `mayApproveOutside`, the seam for the
  encrypted link), `cli.ts` (`openshrimp connection …`), `fake-server.ts` (the fake MCP server
  for tests and runs).
- `tokens.ts`, `config.ts`, `cli.ts`, `cli-apps.ts`: tokens (hashed, in the config dir, with
  their grants and roles), paths, the CLI (`openshrimp app …` in `cli-apps.ts`).
- `version.ts`: the hub's own version, order and install kind (release, checkout, nix, unknown;
  `openshrimp --version`), see [docs/agents/releases.md](../../docs/agents/releases.md#versions).
- `selfcheck.ts`: `openshrimp selfcheck`, whether an install has every part it runs on (the link,
  QuickJS, speech, the brain's adapter, the bundles, the plugin; a release's Bun and its
  TEST key, trusted by a checkout only), starting none of them, see
  [docs/agents/releases.md](../../docs/agents/releases.md#the-hubs-release-tarball).
- `update/`: releases. Finding and checking them (`releases.ts`, `checks.ts`, `fetch-verify.ts`,
  `verified.ts`, `openshrimp update …` in `cli-updates.ts`), see
  [The hub's update check](../../docs/agents/releases.md#the-hubs-update-check); installing one
  (`install.ts` the steps, `install-root.ts` the layout, trial and pruning, `zip.ts` Bun's zip,
  `health.ts` the health mark, `openshrimp hub install` in `cli-hub.ts`), see
  [Installing a release](../../docs/agents/releases.md#installing-a-release).
- `launcher/launcher.sh`: the release install's launcher (POSIX sh): runs `current`, goes back
  to `previous` when a new release is not healthy; `fake-hub.ts` and `fake-root.ts` for its
  tests, see [The launcher](../../docs/agents/releases.md#the-launcher).
- `format.ts`: stored data stays readable by the version before (a newer format is left as it
  is), see [docs/agents/hub.md](../../docs/agents/hub.md#the-data-dir).
