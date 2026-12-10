# Vision

> Draft from the kickoff brainstorm (2026-12-04), reframed after the first playtest (2026-12-07,
> [ADR 0006](adr/0006-assistant-and-agent-roles.md)). Edit freely; this is the "why" every other
> document answers to.

## What OpenShrimp is

**An AI assistant on your desk.** A small square screen within arm's reach (on the desk, on a
shelf, next to the bed, or in a pocket) with a shrimp that shows what your assistant is doing
for you and asks you when it needs you. You talk to it; it answers with **widgets**: small,
glanceable cards that it composes from one shared design language. Anything that needs real
input or a bigger UI moves to your phone, the way a watch defers to the phone.

You choose the brain: the agent you already use (your Claude Code, Codex, …), or a model you
point it at, a local one included. Any of them gets the same tools and the same integrations,
so switching needs no setup again. What the shrimp can do grows through **apps** (things it
keeps doing for you, written by the assistant once and run without it) and, where that is not
enough, **plugins**.

The first device is a Waveshare ESP32 2.16" AMOLED board (480×480, touch, mics, speaker, three
buttons, battery). It runs **ShrimpOS**, our own firmware, which anyone can build and flash.

## What it is not

- **Not another harness.** The shrimp is an assistant, but you bring its brain: the agent you
  already use (Claude Code, Codex, Gemini, … over ACP), or a model you point it at
  ([ADR 0012](adr/0012-the-brain-over-acp.md)). Your other agents are one thing it watches for
  you, not the only thing.
- **Not a cloud service.** Your hub runs on your laptop, your home server or your phone. No
  managed backend is needed to use it.
- **Not a tiny phone.** One thing at a time, readable from across the desk. No home screen to
  dig through, no scrolling, no keyboard.

## Who it is for

- **People who have never heard of MCP.** Setting it up, using it and growing it must never
  require editing config files or writing code. If OpenClaw-style setups intimidate you, this
  is meant for you. Built-in and official plugins are a tap away; nothing else is needed.
- **People who know exactly what they are doing.** It is open, scriptable and extensible: bring
  your own agent, your own apps and plugins, your own firmware.

The defaults serve the first group; the escape hatches serve the second.

## How it should feel

- **Glanceable.** You understand the screen from arm's length in a second.
- **Calm.** Black when nothing needs you. White when there is news. Orange when it needs you.
- **Playful.** A shrimp that works, sleeps, asks and celebrates. Useful first, but fun to have
  around.
- **Trustworthy.** It never surprises you with what it can do or what it shares.

## Where it is going

1. **An assistant on your desk.** Reminders and timers, and the status of the agents you run,
   with the brain you choose. _(Real: Iterations 1 and 2.)_
2. **Voice.** Double-press and talk to your shrimp; it answers in a speech bubble, and with
   widgets where an answer stays. _(Iteration 3, built and in its first playtests: your own brain
   over ACP, the overlay and the microphone on the board, speech to text on the hub, an
   encrypted link and pairing by a code, connections to outside services such as mail and a
   calendar, touch and the splash. Still to come: the real link of the phone app, and apps by
   talking.)_
3. **Apps that grow with you.** Say "keep this" and a one-off answer becomes an app your shrimp
   keeps running, with live data from the services you connected, no code from you. Over time
   you build up your own collection.
4. **A companion app.** Setup over Bluetooth, handoff for anything fiddly, and a pocket mode in
   which the phone is the hub. _(The phone app exists: it is enrolled at the hub and answers,
   pairs and sets up over the owner role on the encrypted link;
   [ADR 0014](adr/0014-the-phone-app-and-the-hub.md), proposed, partly decided.)_
5. **The reef.** Give a shrimp to a friend or family member and let it join your reef, so they
   get the benefits without hosting anything.
6. **Sharing.** Apps and plugins that people publish and others pick up, maybe a marketplace.
7. **More shrimps.** Other screens and shapes (a wide desk bar, a round watch face, e-ink)
   running the same widgets, because the OS, not the widget, owns the layout.

## Domains, in priority order

1. Personal assistant for daily life
2. Smart home
3. Software development and agentic engineering
