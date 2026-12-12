# 0012: The brain you bring, over ACP; a provider abstraction with two roles

- Status: accepted (2026-12-09), the user's decision when planning Iteration 3. Reworded on
  2026-12-09 with the user's decisions on the points it had left proposed or open (the login,
  the harness's tools, "report back later", the cheap role, the session's lifetime; epic
  [#100](https://github.com/FreshlyBrewedCode/openshrimp/issues/100), built in
  [#115](https://github.com/FreshlyBrewedCode/openshrimp/issues/115)). Amends
  [ADR 0006](0006-assistant-and-agent-roles.md) where it differs. Evidence: spike
  [#93](https://github.com/FreshlyBrewedCode/openshrimp/issues/93); the reasoning:
  [the shrimp does something for you](../research/the-shrimp-does-things.md).

## Context

After a day with the board on the desk the user found it "not super useful" as a status screen
only. Iteration 3's theme is "the shrimp does something for you", with voice as the main way
in: you speak, and something happens. That needs a brain that is there when you speak.

ADR 0006 made the assistant "the agent you already use (any harness that speaks MCP) or our
built-in agent (later; the default for people without one)". Two things stood in the way:

- **An MCP client cannot be woken by a server.** A harness holding the compose grant only acts
  when someone types into an open session.
- **A built-in agent needs an API key**, and most people have a subscription to an assistant
  (Claude, ChatGPT, Gemini), not a key. Making it the default would lock most people out or
  into paying twice.

Spike #93 drove Claude Code from a Bun script over the Agent Client Protocol (ACP), through
the adapter `@agentclientprotocol/claude-agent-acp`: a sentence in, our MCP server's `reply`
tool called, the bubble's text out, with a persistent session resumed after a restart, a
cancel, approvals routed to Yes/No, and the model, instructions and tools set per session.
The first bubble came 0.6–1 s into a warm turn, ~1.3 s after a cold start; an idle session
cost nearly nothing. It ran on the machine's existing Claude Code login.

## Decision

- **The assistant's brain is the harness you already use, driven by the hub over ACP.**
  Claude Code first; any agent that speaks ACP (Codex, Gemini CLI, …) fits the same slot. The
  hub starts the agent, holds **one persistent session** (started or resumed, its id kept in
  the hub's data), sends it what you say, and gives it the hub's tools through our MCP server.
  We shape it through the instructions, the tools and the messages we send, without owning the
  harness.
- **A built-in agent on an API key is not the default.** It remains possible as the direct
  provider below; nothing is built around it.
- **Our own provider abstraction, with two roles:**
  - **the assistant:** the persistent session you talk to;
  - **the cheap model:** one-off jobs that compress, rephrase or write headlines (a session's
    headline, any incoming text that must fit the small screen).

  Each role is either an **ACP agent** or **a model directly through an API** (any
  OpenAI-compatible address, local ones such as a model server on the same machine included),
  behind one interface, so either can replace the other. Tools and approvals always belong to
  the hub: an ACP agent gets the hub's tools as our MCP server; a direct model gets them in the
  hub's own tool loop. Until the phone app has a settings page, the roles are configured in a
  file on the hub; API keys never go in it (they live in the secret store,
  [ADR 0013](0013-the-secret-store.md)).

- **The cheap role starts over ACP:** Claude Code with a small model (`haiku` by default), **all
  tools and every MCP server off**, a fresh short session per job on a warm process, no
  transcript kept. A direct API can take its place later behind the same interface.

- **The login belongs to the harness.** To use Claude Code with OpenShrimp you need Claude Code
  signed in on the hub's computer; the brain runs on whatever it is signed in with. The hub
  never offers, asks for, stores, copies or touches a login or a key for it, and makes no claim
  either way about which login that should be. Nothing here depends on Claude specifically.
- **The harness's own tools are the user's choice, and on by default.** "Most harnesses'
  default tools are very useful … If you bring Claude Code we assume you know what you are
  doing." Per ACP role, `tools` is `default` (the harness's tools as it ships them), `none` or
  a list. The hub does not micro-manage a brought harness's security: it runs in its own
  permission mode `default`, and what the harness asks for arrives at the hub as an approval
  that goes through one policy table (looking things up runs; reading and writing files run
  inside the brain's own folder; anything else asks, as Yes / No on the device). Stricter
  defaults apply to a built-in agent on a direct API, when there is one. Reading stays inside
  the folder because a fetch runs without asking: together they would let any page the brain
  reads talk it into sending the user's files out (#117's review).
- **The fence, always on for every role:** none of the account's claude.ai connectors, none of
  the user's settings sources, plugins, hooks or MCP servers, no automatic approval mode (auto,
  bypass), and none of the harness's tools that act through the user's account or outlive the
  session (`deny`, overridable in `brain.json`: cloud routines, push notifications, claude.ai
  projects and pages, messages to the account's other sessions; #117's review). The hub asserts exactly that plus the configured tools after every new and resumed
  session and on every turn, and refuses the turn otherwise. Outside services reach the brain
  through the hub's proxy (epic #104), not through the account. The brain runs in its own
  working directory under the hub's data, so its transcripts stay out of the user's projects,
  and its file tools work there without asking.
- **The hub talks to you through tools, not through the brain's text.** A dedicated **`reply`**
  tool shows a bubble with a character limit (in its description and enforced by the tool) and
  says whether the exchange **ends** (the overlay closes after a moment) or **waits for your
  answer** (the bubble stays for a message's time, then the shrimp listens again). Plain text
  the model writes besides is a fallback only. An approval the brain needs arrives at the hub
  and is shown as Yes / No on the device.
- **"I'll report back" needs no turn scheduled by the hub.** `reply(done: true)` closes the
  overlay, also when the brain plans more work before reporting back. The harness's own
  background and scheduling tools bring it back, and **the hub accepts turns the agent starts
  by itself**: the same policy for their tool calls; they reach you through a widget or the
  **`say`** tool, which opens the overlay on demand (its description says to use it only when a
  direct word is needed; otherwise a widget may suffice). While you are in an exchange, a
  `say` waits its turn.
- **One persistent session, rotated daily.** At the first sentence after the hub's local day
  changed (never mid-exchange) the hub asks the old session for a short summary of what you
  would want remembered (open promises, preferences, running things), opens a new session and
  hands the summary over with that sentence. The summary is kept in the hub's data and log; a
  failed summary still rotates.
- **What leaves the machine:** the text of what you say, and the tool results the brain needs,
  go to the brain you chose, and from there to whatever its own tools reach (a web search). The
  hub keeps it visible in a log. Audio never leaves the hub (speech to text runs there).

## Consequences

- **Amends ADR 0006:** "bring your own brain" now means a harness reached over ACP, not only
  one that connects to our MCP server; the built-in agent is no longer "the default for people
  without one". [Principle 6](../principles.md) and the [vision](../vision.md) are reworded to
  match. The roles of ADR 0006 stand: the brain holds the compose grant; watched agents report.
- The hub gains a long-lived child process per ACP role (~390 MB for Claude Code). Fine on a
  laptop or home server; on a small machine the direct provider fits better.
- With the harness's tools on, the brain can read files anywhere and reach the web without
  asking, and its own permission logic decides what else runs (#115's real runs: a background
  `sleep` ran without asking, as Claude Code allows read-only commands). That is the user's
  choice for a brought harness; `tools: "none"` or a list narrows it. Notes (the first spoken
  playtest, 2026-12-10): that allowance is Claude Code's own list of read-only commands, decided
  inside its Bash tool before any permission request, so the adapter never forwards them and
  the hub's table never sees them (docs/agents/hub.md lists them). Among them are `gh`'s and
  `docker`'s read-only subcommands, which read through the user's accounts: denying those two in
  the session is open. Subagents (`Agent`) joined the default deny list.
- The adapter changes almost daily and bundles a fixed Claude Code: pin it exactly (like
  json-render) and bump it on purpose, with a smoke test.
- On a subscription the brain shares the plan's limits with the user's own sessions; the hub
  shows a calm "resting" bubble for a turn that hit a limit, caps the turns the brain starts by
  itself at 12 an hour and cancels any turn after 10 minutes (#117's review). A "resting until …"
  state that stops trying until then is still to come.
- A brain that reads untrusted content (an email through the proxy) must not hold an outbound
  tool that runs without approval: when the proxy brings such content, the policy table must
  tighten web fetching for that session (epic #104).
- A brain that wakes itself can loop: the cap above bounds it (past it, a turn it starts is
  cancelled and its `say` refused).
- **Who may answer the brain:** a Yes can run a command as the hub's user, so it comes only from
  the person: a device on the hub's machine or `openshrimp say` there (devices on the LAN, whose
  link is not encrypted yet, and behind `--allow-host` only with `--remote-talk`), never from a
  token (an agent's), and it names the question it answers (#117's review). Any process on the
  hub's machine can still connect as the unsigned simulator: the hub belongs on a machine only
  its user uses, until the simulator pairs.
- Open: which `claude` runs (the adapter's bundled one is recommended).
