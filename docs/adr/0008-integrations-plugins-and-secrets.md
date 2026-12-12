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
>   that Yes. The phone app will not be able to confirm loosening instead. _Amended 2026-12-10:_
>   loosening needs **a Yes on a shrimp**: a paired device on the encrypted link counts only if
>   its record trusts it (`device trust <name> on|off`, `mayConfirmLoosening`); one action's Yes
>   stays as above. _Amended again 2026-12-10 (the user's decision on epic #104, built in #147):_
>   **a paired device is a trusted device**, the board, the simulator and later the phone, so
>   `trusted` is on by default for every paired device and `device trust <name> off` is the
>   owner's way to take it back for one. The guard is against the **agent** loosening its own
>   rules through the hub's MCP server (for example after a prompt injection): a loosening the
>   agent requests stays an ordinary ask, answerable on any paired device; a device the owner
>   set to off gets "Say Yes on your shrimp.".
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

> **Amended 2026-12-10 (#137, signing in with OAuth, token renewal, a server's confirmations, as
> built).** Guides: [agents/hub.md](../agents/hub.md#signing-in-oauth) and the walkthrough
> [agents/connect-gmail-and-calendar.md](../agents/connect-gmail-and-calendar.md).
>
> - **The sign-in follows the MCP authorization spec (2026-07-28):** the resource's metadata
>   (RFC 9728) names the authorization server (RFC 8414 / OpenID discovery); the resource
>   indicator (RFC 8707) in both requests; PKCE `S256` required (a server that does not list it
>   is refused); the response's `iss` checked (RFC 9207). The SDK's building blocks
>   (`discoverOAuthServerInfo`, `startAuthorization`, `exchangeAuthorization`,
>   `refreshAuthorization`, `registerClient`), not its `auth()` orchestrator: the hub needs its
>   own pending-sign-in store, one value per connection and a cross-process renewal lock.
> - **Which client, behind one seam:** a client the owner registered with the provider
>   (`--oauth-client <client>`: its id and secret in the secret store by name, shared by
>   connections), else a client ID metadata document (where the server supports them and the
>   owner gives its HTTPS address), else dynamic registration. Google's servers offer neither
>   of the last two (checked 2026-12-10), so a registered client it is.
> - **The redirect, without a reachable address:** "the companion app does the sign-in" above is
>   not needed for one owner. The redirect lands on the hub's **own loopback listener**
>   (`/oauth/callback`), accepted from this machine only, bound to one waiting sign-in by its
>   state, once, for 10 minutes. A hub reached over SSH: the person opens the address anywhere
>   and pastes the address the browser ended on into `openshrimp connection login` (no echo,
>   in a request body). A provider's "desktop app" client takes a loopback redirect on any port
>   (Google's does); a web client needs `http://127.0.0.1:<port>/oauth/callback` registered.
>   The PWA may still do sign-ins for people later.
> - **Tokens:** one value per connection in the secret store (`mcp/<name>/oauth`), replaced
>   whole; renewed before expiry and once on a 401, one renewal at a time per connection (in
>   process, and a lock file across the hub and the CLI; a newer stored set wins). **A renewal
>   the server refuses marks the connection "sign in again"** (the tokens removed; shown in
>   `connection list`, `/health` on this machine, and to the brain as a problem the person
>   fixes); never a retry loop. An unreachable sign-in server is "try again later". Logout
>   revokes where the server offers revocation.
> - **Scopes:** the connection's, else the hub's defaults for servers it knows (Google's Gmail
>   and Calendar: the scopes Google's setup pages name, not the metadata's whole list, which
>   includes `https://mail.google.com/`), else the spec's order; shown in plain words before
>   the browser opens.
> - **A server's confirmation mid-call** (MCP form elicitation; Google's servers confirm
>   sensitive calls this way, in the 2026-07-28 stateless form): a yes/no is an approval on the
>   overlay by `mayApproveOutside`, its text the server's words as data in the hub's frame,
>   cut to the bubble; only a counted Yes accepts, and it picks the server's "once" choice,
>   never a standing "always" there. Anything richer is declined, and the brain is told why.
>   A tool set to ask on such a server asks twice for now (the hub's question, then the
>   server's); whether to merge them is decided after the first real use. (Decided: one Yes,
>   see the amendment after the first real account below.)
> - **A fix to #129:** the client's protocol negotiation was passed to `connect`, which ignores
>   it: every connection spoke 2025-11-25. It is now in the client's options; Google's servers
>   answer 2026-07-28, which their confirmations need (a client that declares no elicitation
>   gets -32021 for a sensitive call).
> - **Open until the first real sign-in:** whether a Personal-mode client's refresh token
>   expires after 7 days (Google Auth Platform → Audience: "Testing" and "External" means it
>   does); either way an expiry shows as "sign in again". Whether Google's authorization server
>   accepts the `resource` parameter the spec requires (Claude and Antigravity connect, so it is
>   expected to).

> **Amended 2026-12-10 (#139, apps reach connections, as built).** "Apps use them through the
> sandbox's `mcp` tool" is `tools.mcp.call(connection, tool, args)` with **a grant per tool**
> (`mcp:mail/list_unread`), read from the code, approved only by the user and revocable
> ([ADR 0007](0007-apps-on-the-hub.md)'s amendment, [agents/apps.md](../agents/apps.md#connections-toolsmcp)).
> The per-tool setting applies to apps as to the brain: a tool that asks asks, on the app's own
> orange card rather than the overlay (an app's request is not a talk exchange), with the same
> rule for whose Yes counts (`mayApproveOutside`); a press on the app's own widget on a paired,
> encrypted shrimp is the consent for one call. **Politeness:** besides per-app caps, a
> per-connection limit of 120 calls an hour shared by all apps, so several apps polling one
> mail server do not get the account throttled. Each app call gets an audit line like the
> brain's (`app <id> (<why>)` in it). `connections/` gained one entry point for this
> (`Connections.callForApp`, `for-apps.ts`); the decisions live in `apps/mcp.ts`.

> **Amended 2026-12-10 (#140's review, before the first real account).** The brain's harness
> tools never reach the hub's own files (the app requests, the local key, the secret store),
> not even with a Yes; the "web fetch asks after a connection's content" mark survives a restart
> and the daily rotation, and holds while an app is approved to call a connection's tool; a
> press is an app's consent only on its widget as the app drew it; a Google sign-in only with
> Google's servers, a pre-registered client's secret only to its own issuer, a token only to the
> address it was issued for, and never `https://mail.google.com/` from a server's own list.
> Details: [agents/hub.md](../agents/hub.md), [agents/apps.md](../agents/apps.md).

> **Amended 2026-12-11 (after the first real account: Gmail and Calendar on the desk hub).**
>
> - **One Yes, not two** (the user's decision): Google's servers confirm a create or a delete,
>   and a read of many items, with their own question, which came after the hub's own question
>   was answered; the second question was awkward and its text long. Now a Yes that counts to
>   the hub's question for a call answers a yes/no question of the server's during **that same
>   call**, once; the server's full text goes to the brain log. The binding is by the call: the
>   question must come in the reply to that call's own request (2026-07-28 rounds, which the
>   hub's client drives per call), never by the tool's name; an older server's question, or one
>   in another request's reply, is asked, and it uses up the Yes of every call running on that
>   connection. **The automatic answer is an allow-list of one known shape** (#181's second
>   review): one string choice whose values all come from `ALLOW_ONCE`, `DENY_ONCE` and
>   `ALLOW_<scope>_ALWAYS` (Google's, as it sent it), with `ALLOW_ONCE` and a deny among them;
>   the answer is `ALLOW_ONCE`. Every other question is asked: an empty form, a checkbox, a
>   label saying "once", unknown values. A list of words ("always", "until revoked", "nicht mehr
>   fragen", …) only declines a question whose yes would be a lasting permission, or warns in an
>   asked question's frame; it never makes one automatic. A checkbox without a title is
>   declined. Only the call's first question, and only while nothing the server asked during it
>   was answered No, declined or timed out: a No is never followed by an automatic Yes. A No to
>   the hub's question never reaches the server. The hub's note to the brain about a declined
>   question is in the hub's words only and goes to that question's call; one with no call is
>   dropped.
> - **The residual risk:** even `ALLOW_ONCE` may confirm a side effect the hub's own question
>   did not show (for example, sharing an attached file with the recipient), since the
>   server's question can say more than the call's arguments. So the server's full question
>   text stays in the brain log, where the person can read what the Yes answered.
>   When the hub did not ask (a tool on `runs`), the server's question is asked once: its own
>   words quoted (its title first, where "always" would show), then the call in the hub's words.
> - **The brain's three connection tools are always listed:** the hub's MCP server is stateless
>   (no stream for `notifications/tools/list_changed`) and a harness keeps a session's tool list,
>   so a session opened before the first `connection add` never saw them until a restart.
> - **A thing named by id is named in the question** from what the brain's results showed of it
>   lately (in memory, per connection), never by an extra call to the service.
> - **Times:** a calendar's zone may be UTC; `connection_tools` gives the user's zone, day and
>   offset, and the brain's instructions say to send times with the offset.
> - **Answered:** Google's authorization server accepts the `resource` parameter. A personal-mode
>   client's Audience page shows type "personal" and no Testing or Production status; whether
>   its refresh token lasts 7 days is still to be seen (a "sign in again" a week after the first
>   sign-in would say so).
