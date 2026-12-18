# 0018 · Reading pages and glanceable widgets

- Accepted 2026-12-18 for [#312](https://github.com/FreshlyBrewedCode/openshrimp/issues/312).
  [Round 11](../design/rounds/round-11-phone.md#3--a-thing-it-sent) sets delivery and retention.
  [Round 13](https://github.com/FreshlyBrewedCode/openshrimp/pull/338) and the
  [catalog decision](https://github.com/FreshlyBrewedCode/openshrimp/issues/332) set the first kit.

## Context

A report needs a reading order. A widget needs a priority order so ShrimpOS can drop detail
when it has little room. A shopping list in a plan may also appear on the shrimp, and ticking
an item should work even if one view has gone away. The
[experiment](https://github.com/FreshlyBrewedCode/openshrimp/issues/313) demonstrated two
views of a hub list and a countdown. Which parts should the views share?

## Decision

### Each surface owns its composition

Keep the flat json-render widget and its keep-order from [ADR 0002](0002-widget-format.md).
For sent pages this supersedes that ADR's expectation of a richer phone catalog in the same
envelope. A page has its own schema version, one title and an array of parts in reading order.
Part IDs are unique within the page. A single paragraph can be the whole body. The author can
mix and repeat any of the four parts, with no template, required introduction or layout props.

- Text uses a small Markdown grammar for paragraphs, one level of section headings, bold
  spans and flat bullets. Parse to typed text nodes and draw them with fixed components.
- A link is a separate, labelled HTTPS destination. Show the real host including any port,
  derived from the same parsed URL that opens in the browser on a tap. Never fetch previews,
  icons or other content on open or scroll.
- A comparison names alternatives. A short trend names samples in time order. Both use
  labelled bars from zero, a single unit per figure, finite nonnegative numbers and a caption.
  Keep a missing reading (`null`) in place, distinct from zero. When all are missing, explain
  the gap without drawing bars.

The phone lays out a continuous letter. It chooses section breaks, spacing and colours.
Show the numbers in reading order alongside the inset columns, switching the whole figure
to rows when labels or values need room. The page must remain readable without colour.

### Keep the author inside the catalog

Validate at authoring and delivery. Reject unknown versions, parts and fields. Bound text,
arrays and the whole compact JSON body in UTF-8 so one opened page fits comfortably inside
an encrypted message with room for metadata. No HTML, code, styles, expressions, bindings,
actions or remote embeds. Pictures wait for a reviewed path through the hub.

The hub authenticates the sender and supplies attribution, delivery ID, series membership
and times separately. The app supplies navigation and retention controls. Use the paired
[owner link](0014-the-phone-app-and-the-hub.md) for summaries and fetch a body on open.
A page grants no access and cannot answer a question.

### Later live parts share hub state

Share typed readings, row identity, validation and time evaluation. The hub owns each
resource independently and resolves authorised references into the fields each view needs.
An app must explicitly export a source and have a grant. Never send a pointer into private
app state. A timer gives both views the same deadline to count down locally. The hub owns
completion and cancellation.

Negotiate live parts separately. On disconnect an open page can mark its in-memory readings
stale and count down to zero. Disable edits until a fresh snapshot arrives. Queue nothing.
Device row input needs its own negotiated event and drawing revision. Older devices can
display the list read-only.

### Shared resources and stale edits

The [data](../../packages/schema/src/resource.ts) and [pure transitions](../../packages/hub/src/resources.ts)
for [#345](https://github.com/FreshlyBrewedCode/openshrimp/issues/345) stand alone. They add
no live parts or commands to either link.

- The hub issues independent opaque UUIDs for a resource, its generation and each row.
  Never derive them from a sender, delivery, part, widget, label or position. Bind to the
  resource ID and generation. A replacement gets a fresh identity even under the same name.
  Never reuse a generation after recreating a source or a row ID for a different item.
- Start at revision 1. Every operation must match the exact ID, generation and revision.
  Each accepted change advances the revision once. Refuse changes at the largest safe
  integer. Retirement discards the contents and leaves a terminal version marker.
- A list holds 1–8 rows of up to 20 characters each, the device List limits. Row membership
  is fixed in this generation. Set a member's done flag explicitly. Refuse unknown rows,
  toggles and redundant sets. The view decides which unfinished row to highlight.
- A countdown has an absolute ISO deadline with a zone, seconds and at most millisecond
  precision. Both views can use `$countdown`. Only the hub scheduler can complete a running
  timer, at or after the deadline by the hub clock. Cancellation and completion compete for
  the same revision. Whichever commits first ends the timer, even across a clock change.

### Before connecting a view

The trusted hub must authenticate the peer, check the owner and current export and grants,
and resolve the exact live delivery and part or widget and drawing revision. Derive the
source and allowed operation from that binding. Check the row is offered for editing.
An ID alone grants nothing. Keep the revision the peer saw. A stale tap cannot be retried
against a newer snapshot. Retirement and scheduling remain internal to the hub.

Serialize those checks with the transition against the latest durable state. Fail closed
if the store is unavailable. Commit the new revision atomically before answering, updating
views or signalling completion. A deadline callback must reload and compare its captured
version, including on restart. Only the successful commit from running to completed can
signal completion. Replaying a callback or loading an ended timer emits nothing.

### A page has its own lifetime

Expire seven days after first read unless kept. A new edition replaces the unkept predecessor
in the same sender's series. Expiry or replacement releases that page's references. **The
list and timer survive**, just as putting a widget on the [shelf](0017-the-shelf-put-away-and-bring-back.md)
leaves its job running. Conversely, if a source goes away or its grant ends, clear the affected
values and controls in place, explain why and leave the report readable. Never rebind by name.

## Consequences

The first catalog is static. It needs no device changes and can be validated independently
of inbox storage, transport and rendering. We maintain two projections and will need tests
for both when adding durable shared resources, revocation and conflict handling. A new kind
of content needs an explicit schema and reader change.

Stored list rows may contain text from earlier connection results. Reading them through the assistant tool makes web fetching ask for approval in the current session, even after rotation without a handover. Creating a new list only echoes the supplied rows.
