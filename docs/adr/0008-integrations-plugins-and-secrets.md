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
