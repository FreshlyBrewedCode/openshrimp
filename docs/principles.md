# Principles

> Draft from the kickoff brainstorm (2026-12-04). Every design, PR and review is checked
> against these. When two conflict, the earlier one wins. Changing one needs an ADR.

1. **Glanceable at arm's length.** One hero element per screen. If it can't be read from across
   the desk, it doesn't belong on the device. Detail moves to the phone.

2. **The OS owns layout and motion; widgets own content.** A widget says _what_ to show (typed
   elements, their keep-order, a status). ShrimpOS decides _where and how_: focus, peek, stack,
   collapse, transitions. That is what keeps every widget consistent, and what lets the same
   widget run on a different screen shape.

3. **The device draws data. It never runs generated code.** Widgets reach the device as
   validated data. The only logic on the device is a small fixed set of typed primitives (time
   bindings such as countdowns). Anything else is evaluated on the hub.

4. **The LLM writes widgets but doesn't run them.** A saved widget keeps working, with live
   data, without another model call. The model comes back only to change or repair it.

5. **Safe by default, open on purpose.** Every capability (an integration, a data source,
   anything that acts on your behalf) is an explicit grant you can see and revoke. Powerful
   things are possible, but never by accident and never silently.

6. **Bring your own brain.** The shrimp is an assistant; its brain is the agent you already use,
   driven by the hub over ACP, or any model you point it at (a local one included), and
   switching needs no setup again. Every brain gets the same tools and integrations, held by
   the hub. No brain is a dependency ([ADR 0006](adr/0006-assistant-and-agent-roles.md),
   [ADR 0012](adr/0012-the-brain-over-acp.md)).

7. **Any controller, one protocol.** The device talks to exactly one controller through one
   protocol that works over Wi-Fi and Bluetooth alike. That controller can be a process on your
   laptop, a home server or your phone. No cloud is required.

8. **Approachable before powerful.** Every setup step must work for someone who has never heard
   of MCP. Escape hatches for experts are welcome, as long as they stay out of everyone else's
   way.

9. **Playful, not noisy.** The shrimp celebrates endings and stays quiet otherwise. Black when
   calm, white for news, orange when it needs you. No green or red; a mark says what happened,
   and the surface says how urgent it is.
