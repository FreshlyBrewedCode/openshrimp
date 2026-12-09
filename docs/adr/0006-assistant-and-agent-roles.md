# 0006: The shrimp is an assistant; agents have roles

- Status: accepted (2026-12-07)

## Context

The first playtest of the hub and the simulator's Hub mode (2026-12-05) worked end to end: agent
status from the HTTP API and from real Claude Code sessions, widgets from the four MCP tools, an
`ask` answered on the simulator. It also showed where the model was thin:

- The vision called OpenShrimp "the face of an agent, not the brain". In use it reads as an
  assistant of its own, and that is the framing that works for people who have never heard of
  MCP.
- Every MCP client could put anything on the screen. With the plugin installed at user scope,
  every Claude Code session on the machine carried the `show` tool (about 1,500 tokens) and could
  compose widgets on its own.
- Agents came in through a separate path (the agents API), and an agent could not change what its
  own agent widget says.
- No tool could read the screen: a model that had not created a widget could not see it, and one
  that forgot its widget ids could not find them again. Any local process could read everything
  by connecting as a device.
- `update` and `dismiss` work on any widget, whoever showed it.

## Decision

- **OpenShrimp is an AI assistant on your desk.** The **shrimp assistant** is a persona: one
  assistant you talk to, which looks after your screen. We shape it through our core MCP server
  (instructions and tools) and, later, through the built-in agent.
- **Bring your own brain.** The assistant's brain is the agent you already use (any harness that
  speaks MCP) or our built-in agent (later; the default for people without one). An external
  agent becomes the shrimp assistant by getting the same MCP server and the same grant the
  built-in agent has: no lock-in for people who know what they are doing.
- **Two roles:**
  - **The assistant composes the screen:** `show`, `update`, `ask`, `dismiss`, building and
    running apps ([ADR 0007](0007-apps-on-the-hub.md)), reading the screen, and the integrations
    the hub holds ([ADR 0008](0008-integrations-plugins-and-secrets.md)).
  - **Watched agents report.** Coding agents and other agents doing their own work barely know the
    shrimp exists. They report status into their domain (today the agents API, fed by the Claude
    Code plugin's hooks), and get at most one or two tools to report progress or leave a note on
    _their own_ agent widget. They do not compose the screen.
- **The role is a grant on the token** ("compose the screen"), visible and revocable like every
  grant. Several assistants at once are allowed. `openshrimp connect claude-code` asks which role
  Claude Code gets: the shrimp assistant, or watched.
- **Other agents are one domain** among others (reminders and timers, the home, …), not the
  centre of the product.
- **Widgets have owners** (a token, an app, a plugin). `update` and `dismiss` work for the owner
  and for a token with the compose grant; everyone else gets an error.
- **The assistant can read the screen:** a `list` tool returns what is live (ids, owners, status,
  the elements) and the current scene.

## Consequences

- Principle 6 changes from "the face of an agent, not the agent" to "bring your own brain"; the
  vision's "not another agent" becomes "an assistant, not another harness".
- Today's MCP endpoint, where any token may `show`, becomes the compose grant. Tokens without it
  (watched agents) see only their domain's tools.
- A watched agent writing a note on its own widget needs to know which session its MCP call comes
  from. Claude Code's MCP header helper does not obviously know the session id: a spike before
  this is built.
- How widgets from several sources are told apart on a small screen is a question for design round
  5 (information hierarchy), as is how much of the agent widget a note may change.
- The agents API stays the intake for watched agents and becomes the first intake of the agents
  plugin once plugins exist ([ADR 0008](0008-integrations-plugins-and-secrets.md)).

> **Amended 2026-12-07 (#54):** the compose grant's fixed cost per session is kept small. `show`
> takes the widget as a plain object with a brief generated from the catalog (elements, props,
> text limits, the main rules), and a `guide` tool returns the whole catalog (and the app
> manual) only when called. An assistant session went from about 9,550 to 2,500 tokens; a test
> holds the tool list to a byte budget. `--mcp-full-schema` puts the whole schema back for
> clients that want it. Details: [agents/hub.md](../agents/hub.md#what-a-session-carries).

> **Amended 2026-12-09 ([ADR 0012](0012-the-brain-over-acp.md)):** the brain is the harness the
> user already uses, driven by the hub over ACP (Claude Code first), or a model through an API;
> a built-in agent on an API key is no longer the default for people without a harness. Two
> roles for models on the hub: the assistant and a cheap model for short rewrites.
