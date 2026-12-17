# 0018 · Pages and widgets over the same hub state

**Proposed on the #313 spike only.** [Round 11](../design/rounds/round-11-phone.md)
sets the interaction. [Running example, boards and limits](../design/live-pages/README.md).

## Context

A shopping list should still work when its widget is on the shelf. A report might be kept
long after its timer has gone. A phone has room for a recipe and a comparison, while half
a shrimp screen has room for one ingredient beside a count. The current device catalog
can draw the list, but `List` has no input event. A `Toggle` is a single switch, and a
`Choice` can answer a question. Neither describes a tick on one of several rows.

## Decision

### 1 · What is shared?

Share typed values, row identity, validation, time evaluation and a small set of commands.
Give each surface its own composition. One hub object can supply several views.

- A device gets an ordinary flat `Widget` from [ADR 0002](0002-widget-format.md).
  The OS keeps choosing the hero, visible rows, collapse and motion.
- A phone gets a versioned `Page` with ordered parts in reading order. Its header, provenance,
  back key and retention controls belong to the app. A page may contain several live parts.
  Start with a flat list of parts. This narrows the speculative nested phone catalog in
  the architecture sketch. The two roots can use the same schema conventions without
  making the phone implement device layout.
- One authoring reference such as a shopping list can yield both a `List` with a
  `Value` count and a phone checklist. A literal widget spec does not describe the recipe
  around it, or which device details to restore when space grows.

### 2 · Which parts come first?

| From the device                                          | On the phone                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Label, Headline, Detail                                  | Byline, title and prose. The app supplies trusted bylines.                             |
| Value and Unit                                           | Inline reading or countdown with its label. Reuse the schema's time bindings.          |
| List                                                     | Rows with stable IDs. The phone wraps every row, the device shows the next task first. |
| Trend                                                    | A short ordered series. Give each sample a label, value and unit.                      |
| Bar                                                      | Use its zero baseline for a new comparison of labelled bars.                           |
| Choice, PhoneOption, Toggle, Entities, motion and status | Keep out of authored pages. Questions use the existing protected ask flow.             |

Ship static reports first. Include Markdown headings, paragraphs, emphasis and bullet lists,
a separate destination-labelled HTTPS link, hub-held pictures with alt text, comparison bars
and a short trend. Add live Value and List as separately negotiated capabilities. Start
charts at zero with finite nonnegative samples, an explicit unit and a caption. Keep the
round 11 blue chart surface in both themes. When large text leaves little room, turn the bars
sideways and put the values on separate lines. The labels also make the data readable without
interpreting the shapes.

### 3 · How does it stay live?

The hub owns a resource with an owner, stable ID, generation, revision and type. Store a
validated reference per page part and widget. Resolve references on the hub and expose only
the projected fields. No raw store pointers cross the link. App state needs a declared,
granted export before it can become such a source.

Use the [owner link](0014-the-phone-app-and-the-hub.md) for a summary list, then a subscription
to the opened page. Send a snapshot, replace changed parts by key and revision, and resnapshot
on reconnect. Send normal defines or patches to devices. A timer sends the same absolute
deadline to both clocks. Each counts locally with its hub clock correction. The hub owns
completion, cancellation and reminders.

An open phone page retains its last view in memory while disconnected. Say which readings are
stale, let a known countdown run to zero and disable changes until the new snapshot arrives.
Never queue phone ticks. A cold offline open can show only that the hub is unavailable.
Discard private state on removal. Cache only the app shell.

### 4 · What can it change?

Allow one reversible local operation, setting a named item done or undone. The hub derives
the permitted source and operation from the authenticated peer and its current binding.
Check page ID, part, generation, revision, owner, grant and row membership on every command.
Apply a desired boolean atomically. Reject stale or repeated edits and return the current view.
A page cannot invoke an app function, approve an ask or grant itself access. Changes outside
this local list still follow the existing approval rules.

Give interactive device lists a negotiated capability and a distinct event. Require the exact
drawing revision and row identity. Test hit targets, fingers held over changes and replay on
both boards. Older devices can display the list read-only. Phone ticks can ship before device
input. No firmware work is required to show a countdown.

### 5 · What leaves?

Keep round 11's seven days after first read and explicit Keep. Offer Keep visibly beside the
expiry date, including on an active list. Do not silently extend the page on every tick.
Expiring or replacing the page releases its references. The shopping list and timer continue
under their own owner, independently of page expiry or the shelf. A later page may refer to a
still-existing list. A kept report retains its text and charts, and its live parts follow
their sources while authorised. A new series item replaces only the unkept predecessor.

If a source disappears or access ends, clear its values and actions, say so in place and keep
the rest readable. Never rebind a reused name. A completed timer can say that it ended while
its source still exists. An expired page opened from a notification gets the round 11
“This one is gone” explanation. These are separate events.

### 6 · How does it stay data?

Strict, bounded schemas at authoring and delivery. Reject unknown versions, parts, properties,
oversized payloads, duplicate identities and invalid values. The phone renders a fixed catalog
of native controls, text and charts. Parse the Markdown subset into text nodes and fixed
elements. No HTML injection, scripts, style input, expressions, embedded URLs or remote loads.
A link needs an explicit tap and its real destination shown by the app. Pictures need the
hub's own bounded fetch, address and redirect checks, content validation and re-encoding
before delivery. Keep these out until that path is reviewed.

## Consequences

The timer can use existing primitives immediately. The hard new device work is list input.
The hub needs durable resources, grants, revocation, conflict handling and lifecycle tests.
The phone gets its own reading layout and the hub must test both projections. This proposal
leaves room for later forms without embedding an execution environment in the reader.
