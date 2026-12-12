# The shrimp does something for you: MCP, the assistant and a first slice

> **Status: the direction for Iteration 3, decided by the user on 2026-12-09.** The section
> "Decided" below is the record; the sections after it are the proposal of 2026-12-08, kept as
> the reasoning, with corrections where spikes #83, #88 and #93 disproved something. Where a
> decision differs from the proposal's recommendation, the decision wins. Lasting decisions
> also live in ADRs: [0012](../adr/0012-the-brain-over-acp.md) (the brain you bring over ACP)
> and [0013](../adr/0013-the-secret-store.md) (the secret store); ADR 0010 (pairing and link
> encryption, draft PR #80) is still proposed. Where this note conflicts with
> `docs/architecture.md` or `docs/adr/`, those win.

## Decided (2026-12-09)

Planned by the user with the driver. "Recommended" marks a driver's recommendation the user has
not confirmed yet; everything else is the user's decision.

### The theme

- **"The shrimp does something for you"**, with **voice as the main way in.**
- **Direct talk between you and the shrimp is its own category:** the **shrimp overlay** with
  speech bubbles (limited text). The **widget screen** becomes the surface for apps, scheduled
  content and content from integrations, "like a notification centre"; it is no longer the
  direct channel between you and the shrimp.
- **The gate sentences** (the user's, replacing the two test sentences below):
  1. "Remind me about X later today."
  2. "Start my Pomodoro app."
  3. "How will the weather be tomorrow?" → a weather widget.
  4. Simple questions (general knowledge, "did I receive that important email yet?") →
     answered, compressed, in the bubble.
- **Building apps with the shrimp already works** (the user built a Pomodoro app). The UX of
  that whole lifecycle (where it starts, what the screen shows while the agent works, feedback
  rounds) gets its own design round **after a first voice version exists**, not now.

### The brain ([ADR 0012](../adr/0012-the-brain-over-acp.md))

- **Bring your own brain, no lock-in.** The assistant is **the user's own harness, driven by
  the hub over ACP**, Claude Code first. _Differs from the proposal_, which recommended a
  built-in agent on an API key first: most people have a subscription to an assistant, not an
  API key. A built-in API-key agent is **not the default**.
- **Our own provider abstraction with two roles:** the **assistant** (the persistent session
  you talk to) and a **cheap model** for one-off compress, rephrase and headline jobs (session
  headlines, any incoming text that must fit the small screen). Each role is either an **ACP
  agent** or **a model directly through an API** (any OpenAI-compatible address, local ones
  included). Later the user picks provider and model per role in the phone app.
- **The login belongs to the harness** (decided 2026-12-09, replacing the recommended "API key
  by default"): you need a signed-in harness (Claude Code) to use it with OpenShrimp; the hub
  uses whatever the harness is signed in with and never handles a login or a key for it. No
  claim either way; nothing depends on Claude specifically.
- **The harness's own tools are configurable, and on by default** (decided 2026-12-09,
  replacing "no shell, no built-in tools"): "Most harnesses' default tools are very useful … If
  you bring Claude Code we assume you know what you are doing." Security is not micro-managed
  for a brought harness: it runs in its own default permission mode, and what it asks for
  becomes the overlay's approval through the hub's policy table (looking up and reading run;
  the rest asks). Stricter defaults are for the built-in (direct API) agent only. Weather and
  look-it-up questions may use the harness's own web search.
- **The brain's session is still fenced** (spike #93): the account's connectors, the user's
  settings, plugins, hooks and MCP servers, and the automatic approval modes stay off for
  every role; the hub asserts exactly that plus the configured tools.
- **"I'll report back later" needs no turn scheduled by the hub** (decided 2026-12-09):
  `reply(done: true)` closes the overlay, also when the brain plans longer work first; the
  harness's own background and scheduling tools bring it back; a general **`say`** tool lets
  the brain open the overlay later, on demand (only when a direct word is needed, otherwise a
  widget); the hub accepts turns the agent starts by itself.
- **The cheap role starts over ACP** (decided 2026-12-09): Claude Code with a small model, all
  tools and MCP off, behind the generic provider interface so a direct API can replace it.
- **The persistent session rotates daily, with a summary handed over** (decided 2026-12-09).
- **What leaves the machine:** text goes to the brain the user chose; that is said once at
  setup and visible in a log. **Audio never leaves the hub.** Local models are welcome (the
  direct provider takes any OpenAI-compatible address); a local model being a good assistant
  is not a gate.

### Voice

- **Everything spoken goes to the agent** for now. _Differs from the proposal and the voice
  spike:_ no phrase grammar or intent matcher; one comes later only if latency hurts.
- **No hosted speech to text.** Speech to text runs on the hub, Parakeet through sherpa-onnx
  (spike #88: ~0.25 s per 5 s clip). The 1.1 GB model is fine: loaded on the first double
  press, unloaded after some idle minutes (recommended, not objected).
- **From the voice spike:** this board listens (two microphones; ~3 % CPU, ~16 KB heap, +36 KB
  flash, ~21 ms to the hub, no audio lost); the gain at its maximum (37.5 dB) fits; English
  was exact at 50 cm, German weaker (wrong and added words); a **voice detector** is needed
  before transcription; the device protocol needs **binary frames**. It cannot speak without a
  soldered speaker: **talking back stays in bubbles.**

### The overlay and the talk flow (basic now, a design round after a few days of use)

- **Double press of the middle button** opens the overlay, **listening** (no transcript shown
  yet). A **single middle press sends**; **left dismisses**. The 250–300 ms that a double-press
  check adds to a single middle press is accepted.
- While the sentence is on its way, a **thinking bubble**.
- The agent session is **persistent**: started or resumed, not one per sentence; rotated daily
  with a summary handed over.
- A reply that awaits shows for a message's time (4 s + 1.5 s per further line), then the
  shrimp listens again without a press; listening with no speech closes after about 8 s (on
  the device; typed, the hub keeps the exchange open 30 s).
- The brain gets a dedicated MCP **reply** tool: it shows a **character-limited bubble** (the
  tool's description and the tool itself hold the limit) and either **ends the interaction**
  (the overlay closes after a short time, e.g. "I'm on it and will report back") or **awaits
  your reply** (listening again).
- A **basic approval** is a bubble with **Yes / No on the side buttons**.
- The overlay is its own element in the design system and **ranks above a regular ask**
  (design review of round 5).

### Approvals

- **Per tool, configurable.** Most tools run without approval (what the user does today);
  specific ones (sending email) need a Yes. _Differs from the proposal_, which asked on every
  write to an outside service.
- The approval settings are also exposed through the hub's MCP server, so you can ask the
  shrimp "what may you do?" and ask it to change that; **the change itself needs your
  approval.**

### The MCP proxy starts now

- **The hub as MCP proxy starts this iteration** ("rather sooner than later": it is central to
  approvals, apps and how the shrimp shows information). _Differs from the proposal_, which
  put the gateway in the next iteration.
- First servers through it: **Gmail and a calendar**; which concrete integrations is decided
  later.
- The slice: one or two real servers through the proxy, approvals enforced at the hub, one app
  using one of them.

### Credentials ([ADR 0013](../adr/0013-the-secret-store.md))

- **One secret-store interface on the hub, a backend per platform;** the hub picks the
  strongest available and says which at setup: macOS Keychain; Linux desktop Secret Service;
  a server with systemd `systemd-creds` (bound to a TPM where there is one); Docker and the
  rest an encrypted file with its key from outside.
- **This iteration:** the interface, the encrypted file, and `systemd-creds` in host-key mode
  (the hub runs on a Linux VM, likely without a TPM).

### Link encryption first

- **Link encryption ([ADR 0010](https://github.com/FreshlyBrewedCode/openshrimp/pull/80)) comes
  before a device Yes may approve a write to an outside service, and before audio crosses the
  link.** ADR 0010's six answers are the driver's recommendations (Noise, measured in spike
  #83); the user has not confirmed them yet, so it stays proposed.

### In and out of Iteration 3

- **In:** pairing and encryption; touch basics, in parallel (a foundation: designing without
  touch means revisiting every decision once it arrives); a basic PWA shell (pairing, MCP
  server setup, sign-in flows; polish later).
- **Out:** plugins, the S3 port, a speaker.
- **Design rounds:** touch basics early, together with the splash and boot screen ("ShrimpOS"
  as the main text, a prominent shrimp, a connecting state instead of the brief "No hub", the
  way into first-time setup and pairing); the overlay and speech bubbles (pacing, answer
  length, the approval in the overlay) after a few days of real use. The PWA shell stays plain.

### Still open

- **The right button** in the overlay, and **auto-send after a pause** (the ~1.5 s silence the
  voice spike suggested).
- **How `say` looks and paces on the board** (built in #115 as a plain bubble from idle;
  designed in the overlay round), and a cap on the turns the brain starts by itself per hour.
- **ADR 0010's six answers** (recommended, not confirmed).
- Spike #93's last question: which `claude` runs (the adapter's bundled one, recommended).
- **Which Gmail and calendar integrations**, and how they sign in from a hub on a server
  (researched with #129: [gmail-and-calendar-for-a-hub.md](gmail-and-calendar-for-a-hub.md)).
- **The provider interface itself** (spike #93 sketched one) and the phone settings for it.

---

_The rest of this note is the proposal of 2026-12-08, kept as the reasoning behind the
decisions above. Notes marked **Corrected** or **Decided** were added on 2026-12-09._

## Why this note

After a day with the board on the desk, the user's verdict was: _"it is not super useful in this
passive, no assistant, status notification only mode."_ The working theme for Iteration 3 is
**"the shrimp does something for you"**, with two test sentences:

1. You double-press, say _"remind me to call the dentist at three"_, and the reminder is there.
2. _"What's on my calendar this afternoon?"_ and the shrimp shows it.

The user named two directions: **voice / push-to-talk** (spike
[#88](https://github.com/FreshlyBrewedCode/openshrimp/issues/88)) and **"the MCP
direction"**. This note is about the second, and about the question underneath both: **who hears
the sentence?**

### The short answer

- Neither test sentence is blocked on MCP first. Sentence 1 needs nothing new from MCP at all:
  the Reminders app and its `reminders_add` action exist. Both sentences are blocked on **a brain
  that is there when you speak**. Today the assistant is whatever harness holds the `compose`
  grant; it only acts when you type into an open session, and it cannot receive an unprompted
  sentence.
- Sentence 2 also needs **calendar access from the hub**, which is the MCP client of ADR 0008.
- So the recommended first slice is: **a small built-in agent in the hub, a minimal MCP client
  with one calendar, and a text intake that voice plugs into**. The gateway for an external
  assistant and the `mcp` tool for apps come right after, on the same MCP client.

> **Decided otherwise (2026-12-09):** the brain is the user's own harness over ACP (spike #93
> showed it is there when you speak, through a persistent session the hub holds), not a
> built-in agent; and the proxy (gateway) starts in this iteration, with Gmail and a calendar.

## What exists today (the baseline)

- **The hub is an MCP server** (`packages/hub/src/mcp.ts`): Streamable HTTP, stateless, a bearer
  token per client. A token with the `compose` grant (the assistant role, ADR 0006) gets `show`,
  `update`, `ask`, `dismiss`, `list`, `guide` and the app tools (`app_list`, `app_call`,
  `app_define`, `app_test`, `app_keep`, `app_edit`, `app_pause`, `app_remove`) plus running apps'
  actions as tools of their own (`reminders_add`, …), about 2,500 tokens per session. A watched
  token (the Claude Code hooks) sees no tools and reports through `PUT /api/agents/:id`.
- **Apps run without a model** (ADR 0007, `packages/hub/src/apps/`): a manifest of widget
  templates and small JavaScript functions in a QuickJS sandbox, acting only through
  `tools.store`, `tools.screen`, `tools.schedule` and `tools.call`. Grants are derived from the
  code; `screen`, `store` and `schedule` are approved automatically, anything else waits for
  `openshrimp app approve`. Reminders is the first built-in app.
- **A note on names:** `tools.call` in an app today runs _the app's own functions_. The thing
  ADR 0007 reserved for outside services is a sandbox tool called **`mcp`**; the thing ADR 0008
  calls **`call`** is a _gateway MCP tool_ for an external assistant (`search` + `call`). Neither
  exists yet. `runtime.ts` says it in one line: "`mcp` comes with ADR 0008".
- **ADR 0008 is already accepted**: the hub as MCP client and gateway, secrets encrypted at rest
  (OS keychain, or a key file kept apart), grants per client and per app, configured in the
  companion app. Its stated order: "The MCP client, gateway and secrets come after apps wave 1."
  Apps wave 1 is done. So "the MCP direction" is decided in principle; what is open is **what to
  build first, and how small**.
- **Secrets today:** `~/.config/openshrimp/tokens.json` (hashed tokens, mode 0600) and
  `devices.json` (public keys only). Nothing in the hub holds a credential it has to _use_ yet.

## 1. What "the MCP direction" can mean

Three distinct options. (a) and (b) are what ADR 0008 accepted; (c) is today.

### (a) The hub as an MCP client

The user adds MCP servers to the hub (a calendar, mail, the home, notes). The hub holds the
connections and the credentials. Apps reach them through a sandbox tool (`tools.mcp`), and a
built-in agent reaches them in-process.

```
 calendar server   mail server   Home Assistant
        ▲               ▲              ▲
        └───────── MCP ─┴──────────────┘
                        │ credentials stay here
 ┌──────────────────── hub ─────────────────────┐
 │  MCP client ── grants ──┬── apps (tools.mcp) │──► device: widgets
 │                         └── built-in agent   │
 └──────────────────────────────────────────────┘
```

What it makes possible on the desk:

- **"Calendar glance"**: an app loads today's events every 10 minutes and shows the next one
  ("Dentist · 15:00 · in 40 min", with a countdown the device runs itself). No model, no cost per
  refresh, keeps working when no session is open.
- **"Mail count"**: an app asks the mail server for unread messages in the inbox every 5 minutes
  and keeps a Value on the screen; a needs-you card when a message from a chosen sender arrives.

What it costs: a credential store that is encrypted for real (the hub becomes the most valuable
target on the machine, as ADR 0008 says), sign-in flows from a hub that may have no browser
(section 3), an approval flow for per-server and per-tool grants, and app validation that can
test-run code which calls the outside world (section 4). It does nothing for an external
assistant on its own.

### (b) The hub as a gateway

On top of (a): our MCP server re-exports the hub's integrations to whatever harness is the
assistant, through two tools (`search` to find a tool, `call` to call it), filtered by that
token's grants.

```
 Claude Code / Codex / … (the assistant, compose grant)
        │ MCP: show, ask, app_*, search, call
        ▼
 ┌──────────────────── hub ─────────────────────┐
 │ gateway ── grants per token ── MCP client ───┼──► calendar, mail, home
 └──────────────────────────────────────────────┘
```

What it makes possible:

- In Claude Code: _"what's on my calendar this afternoon, show it on the shrimp"_ works without
  adding a calendar server to Claude Code: one `call`, one `show`.
- Switching brains (Claude Code today, Codex tomorrow, the built-in agent for a guest) needs no
  reconfiguration: every brain sees the same calendar through the same grants.

What it costs: everything in (a), plus a proxy in the middle of every call (an audit line each,
timeouts, errors to pass through), per-token grants, and measuring how many tool names fit into
`call`'s description before `search` has to carry them. It also duplicates something the user's
harness already does well (Claude Code has its own MCP config and its own OAuth), so its value is
"configure once", not "possible at all". **It does not make the assistant hear a sentence**: the
harness still only acts when a session is open and someone types.

### (c) Nothing new in the hub

The user's harness keeps its own MCP servers; the hub only composes the screen. This is today.

```
 calendar, mail ◄── MCP ── Claude Code (session open) ── MCP ──► hub ──► device
```

What it makes possible:

- In an open Claude Code session: _"look at my calendar and put the next meeting on the
  shrimp"_ works now (if Claude Code has a calendar server).
- _"Keep this"_ cannot use the calendar: an app has no way to reach Claude Code's servers, so a
  kept "Calendar glance" would need the model every time, against principle 4.

What it costs: nothing to build. But nothing keeps going without a session, and nothing works
for someone without a harness, which is most of the people the vision is for (principle 8).

### In one table

|                                         | (a) client | (b) gateway | (c) today |
| --------------------------------------- | :--------: | :---------: | :-------: |
| Apps keep live data without a model     |    yes     |     yes     |    no     |
| An external assistant gets integrations |     no     |     yes     |  its own  |
| Works with no session open              |    yes     |     yes     |    no     |
| Lets the shrimp **hear** a sentence     |     no     |     no      |    no     |
| Holds credentials in the hub            |    yes     |     yes     |    no     |
| Rough size                              |    M–L     |  M on (a)   |     0     |

The fourth row is the point: none of the three answers the user's verdict alone. That is the job
of the next section.

## 2. Who the assistant is

Today the assistant is any harness holding the `compose` grant. Two limits matter for the test
sentences: it **cannot receive an unprompted sentence** (MCP has no way for a server to start a
turn in a client), and it **is not there when no session is open**.

### What MCP itself offers (checked against the current spec, revision 2026-07-28)

- No server-initiated turns. The new revision makes MCP stateless and replaces server-initiated
  requests with _multi round-trip requests_: a server can ask for more input only while answering
  a request the client made.
- **Sampling** (a server asking the client's model to complete something) is **deprecated** in
  2026-07-28: "integrate directly with LLM provider APIs instead of Sampling". So the hub cannot
  borrow the harness's brain through MCP. (Our stateless server already matches the new
  revision's shape.)
- `subscriptions/listen` carries change notifications (a tool list changed), not prompts.

### Option A: the user's own harness, woken by the hub

Ways to wake Claude Code that exist today (fetched from the current docs, not from memory):

| Way                                                                      | How the hub would use it                                                                                                                                | Limits                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Channels** (`notifications/claude/channel`)                            | Our Claude Code plugin ships a small stdio channel server that holds a link to the hub; the hub pushes "remind me to call the dentist at three" into it | **Research preview.** Claude Code spawns the channel as a stdio subprocess, so the hub cannot be one directly. Only plugins on Anthropic's allowlist register with `--channels`; ours would need `--dangerously-load-development-channels`. Events arrive **only while a session started with the flag is open**. Needs claude.ai or Console auth. On the v2 MCP runtime a channel must stay on the older protocol handshake. |
| **Headless** (`claude -p`, the Agent SDK, or ACP via `claude-agent-acp`) | The hub starts a fresh session per sentence, with our MCP server configured                                                                             | A new process and a full Claude Code context per sentence (seconds of start-up, Claude Code's own prompt on top of ours). Which login it may use is the open question below.                                                                                                                                                                                                                                                  |
| **Cloud scheduled task, API trigger** (`POST …/fire` with `text`)        | The hub posts the sentence; a cloud session runs                                                                                                        | Runs in Anthropic's cloud and cannot reach a hub on loopback; the text arrives wrapped as untrusted; counts against the plan's usage. Against "no cloud required" (principle 7).                                                                                                                                                                                                                                              |
| **Remote Control**                                                       | none                                                                                                                                                    | For a person driving a local session from claude.ai or the app; there is no API for another program to send a turn.                                                                                                                                                                                                                                                                                                           |
| **Session `/loop` and cron tools**                                       | none on its own                                                                                                                                         | Polling inside an open session (expires after 30 days); it could poll the hub for new sentences, but only while that session is open.                                                                                                                                                                                                                                                                                         |

**The login question.** The Agent SDK docs say: _"Unless previously approved, Anthropic does not
allow third party developers to offer claude.ai login or rate limits for their products,
including agents built on the Claude Agent SDK."_ A hub that launches the user's own installed
`claude` CLI with the user's own login is not clearly addressed by that sentence. Until that is
clear, a headless harness launched by the hub should run on an API key (bare mode), not on the
subscription.

Channels have one more gift worth noting: a channel that declares `claude/channel/permission`
receives Claude Code's **tool approval prompts**. Relayed to the shrimp, "Claude wants to run
`git push`" could be answered with the device buttons. That is valuable for the watched-agents
domain, independent of the assistant question.

**Verdict on A:** good for people who live in Claude Code, and worth a small spike (a channel in
our plugin). Not a foundation: it is a research preview, needs a development flag for our own
channel, and is absent whenever no session is open, which is exactly when the shrimp on the desk
should still be useful.

> **Corrected by spike #93 (2026-12-09):** ACP is the way, and it is better than this table
> says. The Claude Code adapter (`@agentclientprotocol/claude-agent-acp`) runs as a long-lived
> process the hub starts: one **persistent session**, resumed after a restart, not a new process
> per sentence. A warm turn shows the first bubble in **0.6–1 s**, a cold start in ~1.3 s; an
> idle session costs nearly nothing (~390 MB RSS). Our MCP server attaches over HTTP with a
> bearer token, approvals arrive as `session/request_permission`, and model, instructions and
> tools are set per session. No channel and no development flag are needed. It runs on the
> existing login; the user decided that the login belongs to the harness (see "Decided").

### Option B: a small built-in agent in the hub

A short tool loop in the hub over a model API, with the hub's own tools in-process: the screen
tools, `list`, the app actions (`reminders_add`), and the integrations from (a). It is the
"simple built-in agent" the vision and principle 6 already promise ("a default, not a
dependency").

```
 device: double-press, speak ──► hub: speech to text ──► utterance
                                                          │
                     ┌──────────── built-in agent ────────┘
                     │ model API (your key)  ◄── text, tool results
                     │ tools in-process: reminders_add, show, ask, calendar (MCP client)
                     ▼
                device: a widget answers; an orange ask when it needs your yes
```

- **Which model, called how:** the Anthropic Messages API with the user's own API key, through
  the official TypeScript SDK's tool runner (no Claude Code process, no subscription login). The
  default model is a decision for the user (decision 2). Other providers and a local model (an
  OpenAI-compatible endpoint such as a local server) can come later behind the same small
  interface: a local model keeps everything on the machine but tool calling on small models is
  weaker, and a laptop hub may have no GPU.
- **Cost per sentence, estimated, not measured** (list prices from Anthropic's model table cached
  2026-11-03; assumed turn: two model calls, about 8,500 input tokens for the system prompt,
  tools, sentence and one tool result, about 800 output tokens; no prompt caching, so an upper
  bound):

  | Model             | Input / output per 1M tokens | Per sentence | 30 sentences a day, per month |
  | ----------------- | ---------------------------: | -----------: | ----------------------------: |
  | Claude Haiku 5.5  |                $0.10 / $0.50 |     ~$0.0013 |                         ~$1.2 |
  | Claude Sonnet 5.5 |                     $2 / $10 |      ~$0.025 |                          ~$22 |
  | Claude Opus 5.5   |                     $4 / $20 |       ~$0.05 |                          ~$45 |

  Prompt caching of the fixed prefix would cut the input share a lot; a run of the real tool list
  through `count_tokens` and 30 recorded desk sentences would replace these guesses.

- **What it may do without asking** (proposal, decision 3): read the screen, show and dismiss its
  own widgets, call actions of the hub's own apps (add, list, remove a reminder), and call
  **read** tools of integrations the user granted to it. Anything that **writes** to an outside
  service (add a calendar event, send or archive mail, switch a light) is an orange ask on the
  device first: "Add to calendar: Dentist 15:00?" Yes / No. Per sentence a budget (turns, tokens,
  wall time), and an audit line per tool call.
- **Handing off to a "real" session:** the built-in agent is for the desk, not for coding.
  When a sentence needs more ("ask Claude to look at the failing build"), it keeps the sentence in
  a small **inbox** on the hub and says so on the screen. The external assistant gets it through
  our MCP server: its instructions say to read the inbox at the start of a session (or, with the
  channel spike, it is pushed into an open session). No research-preview dependency for the basic
  path.
- **What it costs us:** a model provider setting and its key (the first credential the hub must
  use, section 3), a system prompt that is the shrimp's persona (today's MCP instructions are a
  start), and a small agent loop with budgets. Size: M.

### Option C: no model for the common cases

A small intent matcher in the hub: "remind me to X at T", "timer N minutes", "what's next", mapped
straight to app actions. Instant, free, private and works offline, in the spirit of principle 4
("a saved widget keeps working without another model call"). But spoken language is varied, each
language needs its own patterns, and a wrong guess (a reminder at 3 a.m.) is worse than a slow
right answer.

**Verdict on C:** a later optimisation in front of B, built from real sentences (with consent),
not the first thing.

> **Decided (2026-12-09):** no phrase grammar for now; everything spoken goes to the agent.

### What the principles say

- **Principle 6 (bring your own brain):** the built-in agent is promised and must not become a
  dependency: the same tools and grants for it as for an external harness. B fits, as long as
  its tools are the MCP server's tools, not a private set.
- **Principle 7 and the vision ("not a cloud service, no managed backend")**: a model API called
  with the user's own key is not a backend of ours; nothing in A, B or C needs a server we run.
  The cloud-task API trigger (A) is the one option that needs the cloud to reach the hub.
- **Data leaving the machine:** the principles do not say it outright; the vision's
  "Trustworthy: it never surprises you with what it shares" and principle 5 do. With B, the
  sentence's **text** and the tool results it needs (calendar entries) go to the model provider;
  the same is true today for anything Claude Code reads. Audio should not leave the hub if speech
  to text runs there (the architecture says it does). The setup must say this once, plainly
  (decision 7).
- **Principle 4 (the model writes, the hub runs):** apps on a schedule (Calendar glance, Mail
  count) must not need a model per refresh. That is (a)'s `tools.mcp`, not the agent.

## 3. Secrets and consent

### Where credentials live

ADR 0008 decided the shape: encrypted at rest, the key in the OS keychain or, without one, in a
key file only the owner can read, kept apart from the data. Applied to what the hub has today:

- **What is new:** the hub must _use_ these credentials (an API key, an OAuth refresh token, a
  server's bearer token), so they cannot be hashed like `tokens.json`.
- **Proposal for the first slice:** `~/.config/openshrimp/integrations.json` (servers, which tools,
  grants: no secrets in it) and `secrets.enc` next to it (one encrypted JSON document, written
  atomically, mode 0600), with the key in a key file in a **different** directory (for example
  `$XDG_STATE_HOME/openshrimp/secret.key`, mode 0600), so a copy of the config dir alone is
  useless. The OS keychain (Secret Service on Linux, Keychain on macOS) is a second step: a hub
  that runs as a background service (a user service, a home server) often has no unlocked
  keyring.

> **Decided otherwise (2026-12-09), [ADR 0013](../adr/0013-the-secret-store.md):** one
> interface with a backend per platform, the strongest available picked at setup. This
> iteration builds the encrypted file and `systemd-creds` (host-key mode); the keychains come
> when a hub runs where they are.

- **The sandbox never sees a credential.** `tools.mcp` calls go out of the sandbox to the hub's
  client, which adds the credential.
- **CLI first, PWA later:** `openshrimp integration add <name> --url … | --command …`,
  `integration login <name>`, `integration grant <name> --to agent|app:<id>|token:<name>`,
  `integration list / remove`. The companion app takes these over (ADR 0008), never by editing
  files.

### Signing in to a remote MCP server from a headless hub

The MCP authorization spec (2026-07-28) is OAuth 2.1. For a client like the hub:

- **Client registration:** the preferred way is now a **Client ID Metadata Document** (the
  client's id is an HTTPS URL serving a small JSON document with its redirect URIs); Dynamic
  Client Registration is deprecated but still used by servers that lack the new way;
  pre-registration (a client id from the provider's console) is the fallback, and too fiddly for
  principle 8.
- **A hub on the same machine as the browser** (the laptop case, and the desk today): the
  redirect goes to the hub's own loopback address (`http://127.0.0.1:7970/oauth/callback`), which
  the hub already serves. This works now. A metadata document for OpenShrimp would be a static file
  the project hosts (a fixed list of loopback redirect URIs), which is not a backend.
- **A hub on a home server:** a loopback redirect lands on the user's own machine, not on the hub.
  Three ways: paste the final URL from the browser into the CLI (what Claude Code does when its
  redirect fails); the PWA served by the hub over HTTPS as the redirect target (needs a stable
  HTTPS name, such as a tailnet name, and registration that accepts it); or the companion app
  signs in and hands the tokens to the hub (ADR 0008's plan).
- **Servers that need no OAuth** (a token in a header, or a local stdio server with an
  environment variable) need none of this, which is a reason to start the first slice with one.

### Grants, extended from ADR 0006

| Holder                      | Gets by default                                  | Can be granted                                                     |
| --------------------------- | ------------------------------------------------ | ------------------------------------------------------------------ |
| Watched agent token         | nothing                                          | nothing new (its own widget note, later)                           |
| Assistant token (`compose`) | screen, apps                                     | integrations through the gateway: per server, per tool             |
| The built-in agent          | screen, apps                                     | integrations: per server, read tools and write tools apart         |
| An app                      | `screen`, `store`, `schedule` (approved at keep) | `mcp:<server>/<tool>`, derived from its code, approved by the user |

A tool is **read** or **write** by the server's own annotation (`readOnlyHint`) where present,
and by the user's choice where not; unknown counts as write.

### What may run without the user being asked

A proposal for decision 3:

- **No ask:** reads from granted servers; the hub's own apps (reminders, timers); anything an app
  does because **you pressed a button on its widget** (pressing "Mark read" is the consent).
- **Ask on the device, every time:** writes to an outside service started by the agent or by an
  app's schedule. The ask is the existing orange widget with two options and a timeout; no answer
  means no.
- **Ask on the phone or the CLI, once:** adding a server, signing in, granting a server or tool
  to an app or a token. Not on the device: a three-button screen cannot show what is being
  granted.

### The device as the consent surface, and its limits

- The ask is already built (`ask`, `choose` events, the "got it" beat), and the hub knows which
  paired device answered (ADR 0009).
- Anyone at the desk can press Yes. For "add a calendar event" that is fine; for "send this
  mail" or "unlock the door" it is not, and those tools should not be grantable for device-only
  consent in the first slice.
- **The link has to be trustworthy before a Yes authorizes anything outside.** Today a device
  signs in, but the LAN link is plain WebSocket and the device cannot verify the hub (ADR 0009,
  known limits). Someone on the network could forge or replay a `choose`. That is why ADR 0010's
  link encryption (designed and measured, not built) should land before device asks can approve
  writes to outside services, and before voice audio crosses the LAN (decision 8).

## 4. What apps gain

ADR 0007 reserved a sandbox tool for outside services; ADR 0008 decided the client behind it.
What exists and what is missing for an app like "Calendar glance" or "Mail count" to run on a
schedule without a model:

**Exists:** schedules and `loads` (run a function every N, put the result at a state path),
widget templates bound to `$state`, time values the device counts down by itself, the derived
grants and the `app approve` flow, all-or-nothing runs, at-least-once firing with retries, and
validation at save with test runs.

**Missing:**

1. **`tools.mcp.call(server, tool, args)`** in the sandbox, bridged out to the hub's MCP client,
   with the credential added outside. Server and tool names must be string literals so the grant
   can be derived from the code (the validator already refuses `tools[name]`).
2. **A grant per server and tool** (`mcp:calendar/list_events`), shown in words when the app is
   kept ("read your calendar"), never auto-approved.
3. **Time:** the 5 s wall time per run includes awaited tool calls; a remote call can take longer.
   A per-call timeout plus a longer wall time for runs that call `mcp` (and a cap on calls per
   run and per hour per server) is needed.
4. **Test runs at save without touching the world:** a test run must not send mail. Proposal:
   test runs call **read** tools for real when the grant is already approved, otherwise use a
   `sample` result the manifest gives for each call; **write** tools are never called in a test
   run (recorded as effects, like `screen.show` today).
5. **Data shape:** the function has to read the tool's result. Servers that return
   `structuredContent` with an output schema are easy; text-only results mean parsing in
   JavaScript, which is brittle. The app guide should prefer structured tools and show how to
   look at a result (`app_test` with `console.log`).
6. **Failures that a person can fix:** an expired sign-in or a revoked grant should show up as a
   stale widget plus one line in `app_list` ("calendar: sign in again"), not as a run that fails
   forever. The hub, not each app, owns that state.
7. **Caching and politeness:** a per-server rate limit in the hub, so five apps polling one mail
   server do not get the user's account throttled.

None of these needs a model at run time. With them, "Calendar glance" is a manifest the
assistant writes once (`load` every 10 minutes → `tools.mcp.call("calendar", "list_events", {
from: today })` → the next event into the store → a Value with a `$countdown`), and the same
calendar answers sentence 2 when the built-in agent calls it.

## 5. A first slice for Iteration 3

Two shapes, sharing the same foundation (the secret store and the MCP client). Sizes: S about a
day, M a few days, L a week or more, for one agent.

### Shape 1: built-in agent first (recommended)

| #   | Task                                                                                                                                                                                  | Size | Needs                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--: | --------------------------------- |
| 1   | **Utterance intake:** `POST /api/say` (compose grant), `openshrimp say "…"`, a text field in the simulator; the shrimp shows "listening" and "thinking" states                        | S–M  | a design check for the two states |
| 2   | **Secret store:** encrypted file plus key file, `openshrimp secret set/list/remove`, model provider setting                                                                           |  M   | —                                 |
| 3   | **Built-in agent:** the tool loop over the hub's own tools (screen, `list`, app actions), the persona prompt from today's MCP instructions, budgets, audit lines, a cost counter      |  M   | the user's API key and decision 2 |
| 4   | **MCP client, minimal:** stdio and Streamable HTTP servers with a header or environment secret, `openshrimp integration add/list/remove/grant`, tool list cached, read/write per tool |  M   | —                                 |
| 5   | **One calendar:** connect the chosen source, grant it to the agent; sentence 2 works in text                                                                                          | S–M  | the user's account, decision 4    |
| 6   | **Asks as consent:** write tools ask on the device; the inbox hand-off to an external assistant                                                                                       |  S   | —                                 |
| 7   | **Voice in:** the spike's verdict built: the gesture, audio to the hub, speech to text, into task 1                                                                                   |  L   | the board, the voice spike        |
| 8   | **Playtest** of both test sentences on the board                                                                                                                                      |  S   | the user and the board            |

Order and parallel work: 1 first (everything plugs into it). Then 2 and 4 in parallel with 3
(3 starts on screen and app tools only). 5 after 2 and 4. 6 after 3. 7 runs on its own track from
the start (firmware audio and the hub's speech-to-text), joining at 1. Sentence 1 works in text
after 1 and 3; sentence 2 after 5; both by voice after 7.

### Shape 2: gateway and apps first

| #   | Task                                                                                                                   | Size | Needs                           |
| --- | ---------------------------------------------------------------------------------------------------------------------- | :--: | ------------------------------- |
| 1   | Secret store (as above)                                                                                                |  M   | —                               |
| 2   | MCP client, minimal (as above)                                                                                         |  M   | —                               |
| 3   | Apps: `tools.mcp`, grants per tool, test runs with samples, longer wall time, failure states (section 4)               | M–L  | —                               |
| 4   | Gateway: `search` and `call` for compose tokens, grants per token, audit lines                                         |  M   | —                               |
| 5   | "Calendar glance" and "Mail count" as example apps                                                                     |  M   | the user's accounts, decision 4 |
| 6   | **Spike:** a channel in our Claude Code plugin that pushes a sentence into an open session (and relays tool approvals) | S–M  | the development flag            |
| 7   | Utterance intake and voice (as tasks 1 and 7 above), routed to the channel                                             |  L   | the board, the voice spike      |
| 8   | Playtest                                                                                                               |  S   | the user and the board          |

This makes the screen much more useful **passively** (the next meeting and unread mail, always
there, at no cost per refresh), and makes Claude Code a better assistant. But both test
sentences then work **only while a Claude Code session started with the channel flag is open**,
and not at all for someone without Claude Code.

> **Decided (2026-12-09):** neither shape as drawn. Iteration 3 has six tracks: pairing and
> encryption; the brain over ACP and the talk flow; voice capture and speech to text; the MCP
> proxy, secret store and approvals; touch basics; the PWA shell (tracker #1).

### Which, and why

**Shape 1.** The user's verdict is about the shrimp not doing anything when spoken to, and the
test sentences are exactly that. Only a brain that is always there answers them, and the built-in
agent is the only option that is always there, runs on the user's own machine and key, and does
not depend on a research preview. It is also the piece the vision already promises for people
without a harness. Nothing is thrown away: tasks 2 and 4 are the foundation of Shape 2, and
Shape 2's tasks 3 and 4 (apps with `tools.mcp`, the gateway) are the natural next step,
Iteration 4 or a stretch goal. The channel spike (Shape 2, task 6) is small and can run in
parallel in either shape if someone has room.

### How voice and pairing fit around it

- **Voice** is the input; this slice is where its words go. The intake (task 1) takes text, so
  the agent is built and tested before audio works, and the voice track only has to deliver text
  to it. The voice spike (#88) had posted no findings when this note was written (section 7);
  if it proposes a different destination for the words ("where the words go"), task 1 is the
  place to reconcile it.
- **Pairing and link encryption (ADR 0010)** become a precondition, not a nice-to-have, the
  moment a device answer can approve a write to an outside service or audio crosses the LAN. The
  pairing task (D4 in epic #30) should be in Iteration 3, in parallel, finished before task 6
  allows any write through a device ask, or task 6 ships with reads and the hub's own apps only.

> **Corrected by spike #88 (2026-12-09):** voice does not wait for the S3. The C6 captures,
> compresses and streams audio for ~3 % CPU, ~16 KB heap and +36 KB flash, with nothing lost.
> The S3 port is out of Iteration 3.

- **The S3 board** (arriving mid-December) has PSRAM, which audio buffers may need; the voice
  spike decides whether voice waits for it.

## 6. Decisions for the user

Each answered on 2026-12-09; the answers are added under the recommendations.

1. **Who hears the sentence first?**
   (a) the built-in agent in the hub, (b) your Claude Code through a channel (research preview,
   only while a session is open), (c) both, behind a setting.
   **Recommendation:** (a) now; (b) as a small spike, and (c) once both exist.
   **Answer:** none of these: the user's own harness over **ACP** (Claude Code first), not
   through a channel; a built-in API-key agent is not the default.

2. **How is the built-in agent paid for, and with which model?**
   (a) your Anthropic API key, per use, default model Claude Opus 5.5 at low effort (~~$0.05 a
   sentence, estimated), (b) the same key with Claude Sonnet 5.5 (~$0.025) or Claude Haiku 5.5
   (~~$0.0013), (c) your installed `claude` CLI with your subscription (terms unclear for a
   third-party program launching it), (d) a local model (expert option, later).
   **Recommendation:** (a) to start, then measure the same 30 recorded desk sentences on each
   model and let you pick the default from the results; not (c) until the terms are clear.
   **Answer:** our own provider abstraction with two roles (assistant, cheap model), each an
   ACP agent or a model through an OpenAI-compatible API. For Claude Code: the login belongs to
   the harness; the hub uses whatever it is signed in with (decided 2026-12-09).

3. **What may the shrimp do without asking?**
   (a) reads from granted services and the hub's own apps without asking; every write to an
   outside service asks on the device, (b) ask the first time per tool, then remember, (c) read
   only in Iteration 3: no writes to outside services at all.
   **Recommendation:** (a), with (c) as the fallback if pairing (decision 8) slips.
   **Answer:** per tool and configurable; most tools run without asking, specific ones (sending
   email) need a Yes. The settings are readable and changeable through the hub's MCP server;
   a change needs approval.

4. **Which calendar for the first slice?**
   (a) an ICS or CalDAV address through a small built-in MCP server (read only, no OAuth, works on
   a home server), (b) your calendar provider's remote MCP server with OAuth, (c) the calendar
   server you already use in Claude Code, added to the hub as well.
   **Recommendation:** (a) for the slice (sentence 2 is read only), then (b) when writing events
   ("add the dentist to my calendar") is wanted. Needs your account either way.
   **Answer:** superseded: outside data comes through the MCP proxy, first Gmail and a
   calendar; the concrete integrations are decided later.

5. **Iteration 3's shape?**
   (a) built-in agent first, (b) gateway and apps first.
   **Recommendation:** (a); the gateway and `tools.mcp` for apps in the next iteration.
   **Answer:** neither: the proxy starts now (one or two servers, approvals at the hub, one
   app using one), next to the brain over ACP.

6. **Where do credentials live in the first slice?**
   (a) an encrypted file with its key file in another directory, keychain later, (b) the OS
   keychain from the start, (c) a plain 0600 file during development.
   **Recommendation:** (a); a hub running as a background service often finds no unlocked
   keychain.
   **Answer:** one interface, a backend per platform ([ADR 0013](../adr/0013-the-secret-store.md)).

7. **May the hub send your sentences and the data they need to a cloud model?**
   (a) yes, text only, said once at setup and visible in the audit log; audio stays on the hub,
   (b) yes, including audio (cloud speech to text), (c) no: local models only.
   **Recommendation:** (a).
   **Answer:** (a), extended: the brain may be any model, local ones included.

8. **Must ADR 0010's link encryption be built before device asks approve outside writes?**
   (a) yes: the pairing task joins Iteration 3, and writes wait for it, (b) no: allow writes on
   the current link during development, with a warning.
   **Recommendation:** (a).
   **Answer:** (a): encryption comes before a device Yes approves an outside write and before
   audio crosses the link.

## 7. What I could not verify

> **Since then (2026-12-09):** the voice spike's findings are in (#88: the C6 listens, Parakeet
> transcribes locally); spike #93 settled that a third-party hub can drive Claude Code over ACP
> on the existing login, but not whether the terms allow it; ADR 0010's Noise was measured on the
> C6 (#83). Still unverified: the cost and latency of an API brain, the calendar and mail
> providers' MCP servers and their sign-in, local models' tool calling.

- **The voice spike's findings** (#88), including its question 4, "where the words go": the
  spike was filed but had posted no findings when this was written. Its three options there (the
  compose-grant assistant, a built-in agent, apps via intents) are options A, B and C of section 2
  here. The intake in task 1 is designed to take whatever text the voice path delivers.
- **Whether a third-party hub may launch the user's own `claude` CLI or the Agent SDK on the
  user's subscription.** The docs forbid third-party products offering claude.ai login unless
  approved; a user-installed CLI started by our hub is not explicitly addressed.
- **Channels:** when they leave the research preview, whether our own channel could get on the
  allowlist, and whether Claude Code's `ws` MCP transport ("suits remote MCP servers that push
  events to Claude unprompted") can carry prompts into a session without a stdio channel. The
  docs were not clear on the last point.
- **The cost figures** are arithmetic on list prices with assumed token counts, not a
  measurement. Neither is the latency of a built-in agent's turn (a guess: a few seconds) nor the
  start-up cost of a headless Claude Code session.
- **Which calendar and mail providers offer remote MCP servers today**, and which registration
  (Client ID Metadata Document, Dynamic Client Registration) their authorization servers accept
  for a self-hosted client.
- **Local models:** how well a model that runs on the user's hardware calls tools.
- **Audio on the C6** next to rendering (memory, the task budget): the voice spike's question.

## Sources

Fetched 2026-12-08:

- Claude Code channels: https://code.claude.com/docs/en/channels and
  https://code.claude.com/docs/en/channels-reference
- Claude Code MCP (runtimes, channels on v2, OAuth, `ws` transport, tasks):
  https://code.claude.com/docs/en/mcp
- Running Claude Code programmatically (bare mode, API key): https://code.claude.com/docs/en/headless
- Agent SDK overview (the login sentence): https://code.claude.com/docs/en/agent-sdk/overview
- Scheduling options (`/loop`, Desktop, cloud): https://code.claude.com/docs/en/scheduled-tasks
- Cloud scheduled tasks and the API trigger: https://code.claude.com/docs/en/routines
- Remote Control: https://code.claude.com/docs/en/remote-control
- MCP specification 2026-07-28, key changes and deprecations:
  https://modelcontextprotocol.io/specification/2026-07-28/changelog
- MCP client registration (Client ID Metadata Documents):
  https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration
- Agent Client Protocol, agents and transports: https://agentclientprotocol.com/get-started/agents
  and https://agentclientprotocol.com/protocol/v1/transports
- Model prices: Anthropic's model table as cached on 2026-11-03 (first-party API rates).
