# 0012: The brain you bring, over ACP; a provider abstraction with two roles

- Status: accepted (2026-12-09), the user's decision when planning Iteration 3. One part is
  **proposed** and marked so: the login default. Amends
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
cost nearly nothing. It ran on the machine's existing Claude Code login. Whether Anthropic's
terms allow a third-party hub to drive Claude Code on a subscription is unclear: they allow a
user to sign in to the unmodified Claude Code with their own subscription, and they ask
products built on the Agent SDK (which the adapter is) to use API keys.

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
  OpenAI-compatible address, local ones such as a model server on the same machine included).
  Tools and approvals always belong to the hub: an ACP agent gets them as our MCP server; a
  direct model gets them in the hub's own tool loop. Until the phone app has a settings page,
  the roles are configured in a file on the hub; API keys never go in it (they live in the
  secret store, [ADR 0013](0013-the-secret-store.md)).

- **The brain's session is lean and fenced** (each default was found wrong in #93): the hub
  turns off the account's connectors, the user's settings, plugins and hooks, and the
  automatic approval mode, and gives the session **no built-in tools** (no shell, no files).
  It asserts this after every new and resumed session. The brain runs in its own working
  directory under the hub's data, so its transcripts stay out of the user's projects.
- **The hub talks to you through tools, not through the brain's text.** A dedicated **`reply`**
  tool shows a bubble with a character limit (in its description and enforced by the tool) and
  says whether the exchange **ends** (the overlay closes after a moment) or **waits for your
  answer** (listening again). Plain text the model writes besides is a fallback only. An
  approval the brain needs arrives at the hub and is shown as Yes / No on the device.
- **What leaves the machine:** the text of what you say, and the tool results the brain needs,
  go to the brain you chose. The hub says so once at setup and keeps it visible in a log.
  Audio never leaves the hub (speech to text runs there).
- **Proposed, not yet confirmed: the login.** A Claude Code brain that the hub starts runs on an
  **API key by default**; "use the Claude Code login already on this computer" is an
  **explicit, documented opt-in**. The hub never offers, stores, copies or touches a login,
  and the product does not claim "works with your subscription" until Anthropic confirms it.

## Consequences

- **Amends ADR 0006:** "bring your own brain" now means a harness reached over ACP, not only
  one that connects to our MCP server; the built-in agent is no longer "the default for people
  without one". [Principle 6](../principles.md) and the [vision](../vision.md) are reworded to
  match. The roles of ADR 0006 stand: the brain holds the compose grant; watched agents report.
- The hub gains a long-lived child process per ACP role (~390 MB for Claude Code). Fine on a
  laptop or home server; on a small machine the direct provider fits better.
- The adapter changes almost daily and bundles a fixed Claude Code: pin it exactly (like
  json-render) and bump it on purpose, with a smoke test.
- On a subscription the brain shares the plan's limits with the user's own sessions; the hub
  needs a calm "resting until …" state and a cap on wake-ups per hour.
- A brain that reads untrusted content (an email through the proxy) must not hold an outbound
  tool that runs without approval.
- Open: which `claude` runs (the adapter's bundled one is recommended); how long a session
  lives (rotated, or one forever with compaction); how a "report back" reaches you after the
  overlay closed (recommended: a turn the hub schedules, shown as a widget); a `say` tool for
  the assistant to open the overlay by itself.
