# Vision

> Draft from the kickoff brainstorm (2026-12-04). Edit freely; this is the "why" every other
> document answers to.

## What OpenShrimp is

A small square screen within arm's reach (on the desk, on a shelf, next to the bed, or in a
pocket) that shows what your AI is doing for you and asks you when it needs you. You talk to
it; it answers with **widgets**: small, glanceable cards that an LLM composes from one shared
design language. Anything that needs real input or a bigger UI moves to your phone, the way a
watch defers to the phone.

The first device is a Waveshare ESP32 2.16" AMOLED board (480×480, touch, mics, speaker, three
buttons, battery). It runs **ShrimpOS**, our own firmware, which anyone can build and flash.

## What it is not

- **Not another agent.** OpenShrimp is the face of an agent, not the brain. It connects to the
  agent or harness you already use (Claude Code, Codex, ChatGPT, … via MCP and ACP), and ships
  a simple built-in agent for people who have none.
- **Not a cloud service.** Your hub runs on your laptop, your home server or your phone. No
  managed backend is needed to use it.
- **Not a tiny phone.** One thing at a time, readable from across the desk. No apps, no
  scrolling, no keyboard.

## Who it is for

- **People who have never heard of MCP.** Setting it up, using it and growing it must never
  require editing config files or writing code. If OpenClaw-style setups intimidate you, this
  is meant for you.
- **People who know exactly what they are doing.** It is open, scriptable and extensible: bring
  your own harness, your own widgets, your own firmware.

The defaults serve the first group; the escape hatches serve the second.

## How it should feel

- **Glanceable.** You understand the screen from arm's length in a second.
- **Calm.** Black when nothing needs you. White when there is news. Orange when it needs you.
- **Playful.** A shrimp that works, sleeps, asks and celebrates. Useful first, but fun to have
  around.
- **Trustworthy.** It never surprises you with what it can do or what it shares.

## Where it is going

1. **A desk companion for your agents.** Agent status, approvals, timers and reminders, from
   the harness you already run. *(Starting here.)*
2. **Voice.** Push-to-talk to your agent, with answers as widgets.
3. **Widgets that grow with you.** Say "keep this" and a one-off answer becomes a reusable
   widget with live data, no code involved. Over time you build up your own collection.
4. **A companion app.** Setup over Bluetooth, handoff for anything fiddly, and a pocket mode in
   which the phone is the hub.
5. **The reef.** Give a shrimp to a friend or family member and let it join your reef, so they
   get the benefits without hosting anything.
6. **Sharing.** Widgets that people publish and others pick up, maybe a marketplace.
7. **More shrimps.** Other screens and shapes (a wide desk bar, a round watch face, e-ink)
   running the same widgets, because the OS, not the widget, owns the layout.

## Domains, in priority order

1. Personal assistant for daily life
2. Smart home
3. Software development and agentic engineering
