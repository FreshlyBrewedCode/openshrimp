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
For a list, allow setting a named row done or undone. The hub derives the operation and
source from the binding, checks the peer, owner, grant, part, generation, revision and row
membership, and rejects stale or replayed changes atomically. Device row input needs its
own negotiated event and drawing revision. Older devices can display the list read-only.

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
