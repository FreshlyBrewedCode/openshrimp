# Design language: Ember

> From four rounds of design exploration (2026-12-04). The rendered boards in
> [rounds/png/](rounds/png/) are the reference; where this text and a board disagree, the board
> wins unless it is listed under "Superseded". Sources are in [rounds/boards/](rounds/boards/)
> (`*.dc.html`: colours, sizes and SVGs, including the shrimp glyph, can be lifted from there)
> and [rounds/html/](rounds/html/) (standalone pages). `rounds/render.sh` re-renders the PNGs
> (needs node and nix chromium, see `LOCAL.md`).

## Constraint

The device sits on a desk, a shelf or a bedside table and is **not held**. Everything must be
readable at arm's length, which makes the 39 mm screen effectively even smaller. One hero
element per screen.

## Foundation

- True black background (AMOLED), warm white text, **one orange accent**. Clean, minimal, flat.
- Monochrome plus orange. No second bright colour (a bright blue next to the orange was
  rejected). No green or red, not even for success and error.
- UI font: **Space Grotesk**. Content padding ≈ 30 units, to clear the rounded corners.
- Canvas: a 240 × 240 design-unit square with a 46-unit corner radius (rendered at 2× on the
  480 × 480 panel).

### Tokens

| Token        | Value     | Use                                          |
| ------------ | --------- | -------------------------------------------- |
| black        | `#000000` | background, calm                             |
| warm white   | `#F4EFE8` | text; the "notice" surface                   |
| orange       | `#FF6A3D` | the accent; the "needs you" surface          |
| dim          | `#8A8580` | labels, detail text                          |
| track        | `#2A2826` | bar and gauge tracks; "working" surface      |
| calm 2       | `#1A1816` | second near-black for alternating calm panes |
| dim on white | `#5A5652` | detail text on a white surface               |

## Status and surfaces

| Status        | Surface   |
| ------------- | --------- |
| calm          | black     |
| working       | dark grey |
| notice (news) | white     |
| needs you     | orange    |

- **The surface travels with the widget:** a white or orange pane that grows becomes a white or
  orange full-screen widget, so you can tell what just grew. Black stays the default.
- **Success and error:** a check or cross mark says _what_ happened; the surface says _how
  urgent_ it is. See `R4Outcome.png`.

## Presentation modes (owned by the OS, never by a widget)

1. **Focus:** one widget full screen.
2. **Peek (notification-style):** another widget comes in over the focused one as a strip rising
   from an edge when it needs attention (`R2Motion-frame1..5.png`).
3. **Parallel:** several widgets stacked (`R3Stack.png`):
   - one direction at a time, horizontal or vertical; **no 2 × 2 grid**;
   - at most **four equal panes**;
   - beyond that an **accordion**: one open pane plus up to five folded strips, six in total
     (`R3Motion-frame1..5.png`);
   - calm panes alternate black and calm 2, so colours never run out; white and orange are
     reserved for status;
   - four columns only for short values.

## Collapse: one layout per widget

A widget is designed **once**. It declares which elements to keep, in order; the system shrinks
the value and drops the rest as the pane gets smaller (`R3Ladder.png`). Pane heights on the 240
square: **full 240, half 120, third 80, quarter 60, strip ≈ 34**.

- Label and value change position between sizes: label above value at full and half; label
  left, value right at a third and below. One small jump, not a continuous move.

## Element catalog

Eighteen parts, each with the size at which it drops out (`R3Elements.png`, `R4Elements.png`).

| Element      | Rule                                                                             |
| ------------ | -------------------------------------------------------------------------------- |
| label        | stays down to the strip                                                          |
| value        | number, time or one word; never drops, only scales                               |
| unit         | rides on the value; drops at the strip                                           |
| detail       | one dim line; full and half only                                                 |
| bar          | thins at a third; becomes the pane's bottom edge below that                      |
| edge gauge   | the screen border as a gauge; full screen only, an occasional touch, not a theme |
| steps        | up to seven segments; drops below a third                                        |
| list row     | four at full, two at half, the next one below that                               |
| toggle       | becomes the words on / off below a half                                          |
| choice       | two buttons; half or larger                                                      |
| shrimp       | four states: idle, working, asleep, asks; drops below a third                    |
| trend        | up to twelve bars; full and half only                                            |
| result       | check or cross in a disc; a bare mark below a half                               |
| celebrate    | happy shrimp and confetti; full screen only, ends a flow                         |
| code to scan | QR, always black on white; full screen only                                      |
| short code   | up to six characters to compare; full and half                                   |
| handoff      | device-to-phone glyph; a phone mark below a half                                 |
| phone option | either choice button can send the step to the phone                              |

## The shrimp

A component of the kit, not the theme (`R2Shrimp.png`). Liked: the thought bubble, sparkles,
shrimp segments as a progress indicator, the celebrating shrimp with confetti, the pale "oops"
shrimp. It stands in for the agent, fills empty states (`All clear`), counts steps, and shows
up at boot (`openshrimp` wordmark) and at night (dimmed).

## Pairing and handoff

QR code as the entry point for pairing, then a short code to compare, ending in the celebration
(`R4Handoff.png`). A step that moves to the phone shows the handoff glyph and stays calm while
you are away; the answer comes back as a result.

## Proposed, not yet confirmed by the user

- Confetti only ends a flow; a background task finishing gets a quiet white "Done".
- A handed-off step stays black, not orange.
- The shrimp mostly delivers good news; the "oops" shrimp is the optional exception (the user
  likes it).

## Known open points

- Whether strips of 27–34 units are readable at arm's length on the real device (test early).
- The checklist is the least smooth widget under the one-layout rule (list at full, "next item
  - count" at a third, "Packing 2/4" at strip).
- Choice buttons assume touch (the board has touch; confirm it feels right).
- The QR codes in the boards encode placeholders (`OPENSHRIMP://PAIR/7K2-94Q`, `OPENSHRIMP://PR/482`).
- Render flaw: in `R3Ladder.png` the timer's progress line at quarter and strip size is clipped
  by the rounded corner.

## Superseded (do not carry forward)

- The 2 × 2 "Quad" frame in `R2Split.png` and the 2 × 2 "four states" tile in `R2Shrimp.png`.
- The blue in `Signal.png`.
- Round-1 directions not picked up: `DotMatrix`, `Terminal`, `Instrument`, `Headline`. The
  favourites were Ember (`Main.png`), Signal and Shrimp (`Mascot.png`); `Perimeter` survives only
  as the edge gauge.

## Board index

Most relevant first: round 4 (`R4Outcome`, `R4Handoff`, `R4Elements`, `R4Motion-frame1..4`),
round 3 (`R3Stack`, `R3Ladder`, `R3Elements`, `R3Motion-frame1..5`), round 2 (`R2Split`,
`R2Motion-frame1..5`, `R2Status` (palette A chosen), `R2Shrimp`), round 1 (`Main`,
`Perimeter`, `Signal`, `Mascot`, `DotMatrix`, `Terminal`, `Instrument`, `Headline`).
