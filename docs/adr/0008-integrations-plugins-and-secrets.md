# 0008: Integrations, plugins and secrets on the hub

- Status: accepted (2026-12-07)

## Context

Apps ([ADR 0007](0007-apps-on-the-hub.md)) need data from services the user already uses (mail,
calendar, a home), and so will the built-in agent later. Today those integrations live in the
user's harness: a Gmail MCP server configured in Claude Code is out of reach for the hub, and an
assistant whose brain is swapped would have to be set up again. Some domains also need more than
an app can give: something that listens all the time (agent hooks, a door sensor), entities shared
by several apps, behaviour of the OS itself. Every one of these is a capability that acts on the
user's behalf (principle 5), and each needs credentials stored somewhere.

## Decision

### The hub as MCP client and gateway

- The hub **connects to MCP servers the user adds**, and holds those connections. Apps use them
  through the sandbox's `mcp` tool; the built-in agent will use them the same way.
- **Our MCP server is also a gateway** to them, so an external shrimp assistant gets the same
  integrations without configuring each one in its harness. Switching the shrimp's brain needs no
  reconfiguration.
- The gateway offers **two tools, not one per upstream tool:** `search` (find tools by what they
  do, with their schemas) and `call` (call one by name). The description of `call` lists the tool
  names available to the caller. Both only see what the caller's grant allows, so a model is not
  swamped by twenty servers' tools.
- **Grants per client and per app:** per server, and per tool where it matters. Write tools are
  allowed when granted (not only read-only ones). Every grant is visible and revocable; an app's
  grants are approved when it is kept. A watched agent's token has none by default.
- **Configured in the companion app** (the PWA first): adding a server, signing in to it (OAuth)
  and granting it happen there, never by editing files.

### Secrets

- Credentials for those servers (OAuth tokens, API keys) live **in the hub, encrypted at rest**.
- The key: the **OS keychain** where there is one (GNOME Keyring, macOS Keychain, Windows
  Credential Manager); on a machine without one (a home server) a **key file** readable only by
  its owner, kept apart from the encrypted data; on a phone as controller, Keychain or Keystore.
- This protects against copies (backups, synced dotfiles), not against someone who already has
  the user's account. The real fence is the grants: narrow by default, per client and per app.
- The device holds none of these secrets
  ([ADR 0009](0009-device-identity-and-pairing.md)).

### Plugins

- A **plugin** is a module on the hub behind a defined plugin interface. It can add: an intake API
  (reports from outside, like today's agents API), entity kinds, widget templates, MCP tools (for
  watched agents and for the assistant), and behaviour the scene policy relies on.
- **A plugin is needed only when something must happen without a model and an app can't do it
  well:** a connection that stays open, entities shared by several apps, OS behaviour (an agent's
  approval request, dropping a silent session), a sign-in flow, native speed. Everything else is
  an app or a one-off.
- **Built-in plugins use the same interface** as third-party ones. The agents domain becomes the
  first one; its intake stays `PUT/DELETE /api/agents/:id`.
- **Trust tiers:**
  1. **Built-in:** shipped with the hub.
  2. **Official / verified:** from a curated marketplace, installed with one tap and their grants
     shown. Fine for people who have never heard of MCP.
  3. **Any:** installed by technical users, or written by them, with a clear warning.
- A plugin that is not built in runs with only the capabilities it declared, approved at install,
  revocable.

### Order

The plugin interface is extracted when a second domain needs it (the home, likely). Until then the
agents API keeps working as it is. The MCP client, gateway and secrets come after apps wave 1.

## Consequences

- The hub becomes the most valuable target on the machine: it holds every integration. Encryption
  at rest, narrow grants and audit lines (who called what) matter from the first version.
- How third-party plugins are isolated (a worker, a separate process, the app sandbox) is open and
  decided before tier 2 or 3 exists.
- OAuth through a hub on a home server needs a reachable redirect; the companion app does the
  sign-in and hands the result to the hub.
- Tool overload through the gateway is measured once it exists (how many tool names fit in the
  `call` description before `search` has to carry them alone).

> **Amended 2026-12-09 (planning Iteration 3):** the proxy (client and gateway) starts in
> Iteration 3, first with Gmail and a calendar: one or two servers through it, approvals enforced
> at the hub, one app using one of them. **Approvals are per tool and configurable:** most tools
> run without asking, specific ones (sending email) need a Yes; the settings are also readable
> and changeable through the hub's MCP server, and a change needs the user's approval. A device
> Yes approves an outside write only once the link is encrypted (ADR 0010). Secrets: see
> [ADR 0013](0013-the-secret-store.md), which replaces "the OS keychain or a key file" with one
> interface and the strongest backend per platform.

> **Amended 2026-12-10 (#129, the MCP client and the proxy for the brain, as built).** Where
> the build differs from the decision above, this wins. Guide:
> [agents/hub.md](../agents/hub.md#connections-openshrimp-connection).
>
> - **Connections, set up at the hub's shell first:** `openshrimp connection …` (add, list,
>   tools, allow, ask, remove) writes `connections.json` in the config dir (secret _names_ only;
>   the values in the secret store). "Configured in the companion app, never by editing files"
>   stands for people; until the PWA exists the CLI is that place. A change from the hub's shell
>   needs no second approval: whoever is at the hub's shell is the owner.
> - **Transports:** Streamable HTTP (a bearer or other headers from secrets) and stdio. A stdio
>   server is a program the owner names, run **without a shell**, with **`PATH` plus the
>   environment it declares** only (secrets injected from the store), in **its own process
>   group**, stopped with the hub. The client is the official TypeScript SDK's v2 client,
>   following the 2026-07-28 revision with the fallback to older servers. **OAuth is the next
>   subtask:** a connection carries an auth kind (`none`, `secret`, `oauth`) as the seam.
> - **Read or changes things** by the server's `readOnlyHint`, unknown as changes things;
>   **reading runs, changing asks**, written down the first time the hub sees a tool and frozen
>   (a server that later calls a tool read-only does not loosen it).
> - **The brain's proxy is three tools, not two:** `connection_tools` (search, with the input
>   schemas and each tool's setting: also "what may you do?"), `connection_call` (its
>   description names every connection's tools) and `connection_set` (the setting as a tool).
>   Measured with a 16-tool fake server: one namespaced tool per upstream tool ~990 tokens per
>   server, the three ~400 and ~4 more per tool name. Claude Code hides most of the difference
>   behind its tool search, a direct-API brain would not. Only the hub's own brain sees them;
>   **the gateway for other tokens and grants per token are not built** (a compose token sees
>   none of them), nor `tools.mcp` for apps (subtask 4).
> - **Approvals are enforced at the hub,** not by the harness: for a tool set to ask, the hub
>   shows the overlay's approval itself and waits (no answer in 120 s is a No). **A Yes for an
>   outside action** (a connection's tool, loosening a setting) **counts only from the hub's
>   CLI key** (`openshrimp say --yes`) **and from a device on an encrypted (version 3), paired
>   link** (ADR 0010, #121, #125). One predicate decides (`mayApproveOutside`); `--remote-talk`
>   does not open it, nor does `--dev`. A device whose Yes does not count gets a calm bubble
>   ("I can't take a Yes over this link.") and the question stays open. Tightening applies at once; loosening by the brain needs
>   that Yes. The phone app will not be able to confirm loosening instead.
> - **An audit line per proxied call** in the hub log (connection and tool, runs or asked and the
>   answer, the outcome and its time); arguments and results only in the brain log. Errors a
>   person fixes (a missing secret, a refused credential, a server down) are told apart from a
>   tool's own error.
> - **Untrusted content:** a connection's result is data (one line in the brain's
>   instructions), and once a session has read one, the harness's web fetch asks for the rest
>   of that session (ADR 0012: a brain that reads untrusted content must not hold an outbound
>   tool that runs without approval). A changing tool the owner set to run is the owner's call.
> - **Gmail and Google Calendar** (research for the next subtask,
>   [the note](../research/gmail-and-calendar-for-a-hub.md)): Google's own remote MCP servers,
>   signed in with a pre-registered "Personal mode" OAuth client of the user's (no dynamic
>   registration there), are the recommended first real connection. They ask for
>   human-in-the-loop confirmation of sensitive calls through MCP form elicitation, which the
>   hub's client must map to the overlay.
