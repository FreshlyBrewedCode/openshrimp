# Round 13 · Reading a page on the phone

**A · The letter, chosen** · [#331](https://github.com/FreshlyBrewedCode/openshrimp/issues/331)
in [#312](https://github.com/FreshlyBrewedCode/openshrimp/issues/312). Design only. All places,
times, counts and destinations are invented.

[Open the proposed refinement at phone size](png/R13TrueLetter.png) ·
[Scroll the letter](html/R13TrueLetter.html) ·
[Compare A1 and A2 in light and dark](png/R13Letter.png)

## What the owner chose

- **One continuous letter.** Keep A’s spacing and single column. Make changes of subject
  easy to find, borrowing a little of B’s separation. Keep orange for attention.
- **Compose freely within the kit.** Follow the reader’s request, including any format
  or level of detail they ask for. Often the answer fits naturally in the first sentence,
  as in “Go at 8:00.” The opening and the order of the parts are up to the assistant.
- **Give the reader room.** Favour short passages and use a figure where it saves work.
  Here the hours help pick a time and the days show how much it varies. If the reader
  only wants to know what to pack, a few bullets may be the whole page. Edit a long
  chat reply down to what helps with the task. The kit imposes no template.
- **A’s inset columns** for comparisons and short trends. Keep the numbers with their
  labels. The app owns the layout, type and colour.

## Layout decision for the first kit

The app automatically switches the whole figure to rows when
the labels or values would crowd each other, including at larger text sizes. Keep the
inset and reading order. This gives B’s extra room without adding a separate horizontal
chart to the kit. See [the narrow example, A](png/R13Edge.png) for the layout.

## Still open · section breaks and colour

[The comparison](png/R13Letter.png) keeps both plots at the same scale. In both versions
a heading marks the change of subject. The line above it is decorative.

- **A1 · Warm grey.** A thin rule runs the width of the text. The inset uses the phone’s
  second calm surface in each theme. This stays entirely within the existing palette.
- **A2 · Pale yellow (recommended).** A short, quiet line at the left edge gives the eye
  a place to pick up the next heading while keeping the letter continuous. Pale yellow
  helps the figures stand apart from the app’s controls. In dark mode only the bars pick
  up the yellow, keeping the large surfaces dark.

Both keep the phone’s black or warm white ink for labels and counts. Contrast ratios
below compare each bar and its text separately against the inset, rounded to one decimal.
These are board colours for review. The original blue is superseded.

| Study | Inset | Bars | Bar contrast | Text contrast |
| --- | --- | --- | --- | --- |
| A1 light | `#E9E3DA` | `#5A5652` | 5.7:1 | 16.5:1 |
| A1 dark | `#1A1816` | `#B4AEA6` | 8.0:1 | 15.5:1 |
| A2 light | `#F8EAB9` | `#6B5425` | 6.0:1 | 17.5:1 |
| A2 dark | `#292419` | `#E5CC83` | 9.8:1 | 13.5:1 |

## The original three directions

**[A · The letter](png/R13TrueA.png)** · **[B · The panes](png/R13TrueB.png)** ·
**[C · The notebook](png/R13TrueC.png)**. Each opens on the same question.
When is the pool quiet enough for a swim before work?

The four boards below unroll the scroll to show where each page ends. The three compact images above
are the first 390 × 844 CSS pixels. Their HTML versions scroll
([A](html/R13TrueA.html), [B](html/R13TrueB.html), [C](html/R13TrueC.html)).

| Board | What to look for |
| --- | --- |
| [A quieter swim](png/R13Report.png) | Check the recommendation. Five counts at 8:00 add up to 60, an average of 12 against 24 at 7:00. |
| [Friday’s swim](png/R13Plan.png) | Find the entrance in the dark, then pick up the plan again at 8:05. The directions also work without the sketch. |
| [An evening swim](png/R13Edge.png) | At 320 px with a 22 px base, find the empty pool and the one with no count. Read the full destination. C is in greyscale. |
| [Packing the bag](png/R13Later.png) | Later, a separate Friday page with a live list and clock. See what stays when the hub is away or the sources disappear. |

**A · The letter.** Space separates thoughts. A heading sits close to its paragraph or
figure. The link has the outline and globe from [round 11](png/R11Sent.png). It takes
a little longer to find a particular time in a list of sentences.

**B · The panes.** Give the answer a line of its own. Each heading starts a full-width
section, like the app’s stack. The broad comparison gives the values the strongest voice.
It also makes a small finding take up a lot of the screen.

**C · The notebook.** Set the counts flush right and the times in a narrow left margin.
The trend stays in ink. More of the page fits, and a time is easy to find again. The
rules give even a short aside the weight of a section. If the bold starts of list items
get too long for the margin, let the list read straight down as in A.

## The first kit

Four parts cover both examples. A page may be just a paragraph. A report needs no special
template, and the swim plan needs no timetable element.

- **Text.** Bounded Markdown for one level of section headings, paragraphs, bold emphasis
  and flat bullets. One page title above them. In A, Space Grotesk at 44/46 for the title,
  22/26 for headings, 17/25 for prose and 15/20 for captions. Leave 28 px on either side
  at phone size. Let the type grow and the lines wrap.
- **Link.** A separate row names what opens. The app adds the actual HTTPS destination
  and says it opens the browser. Wrap even a long host. Fetch nothing as the reader
  scrolls. A tap on the row is the way out.
- **Comparison.** Labelled bars for a few alternatives, using the widget bar’s zero
  baseline. Give one figure one unit, named in the heading or beside the values.
- **Short trend.** The same marks in time order, each with a reading and a time label.
  Keep the days in order even when one has no reading. No smoothing or invented points.

**Reading the numbers.** Use finite nonnegative values. Within a figure the same length
always means the same amount. A’s two plots use the same scale here too. Each value is
text beside its label, available in reading order without colour, a legend or a tap.
A caption gives the period or explains what stands out. If labels or values crowd each
other, switch the whole figure to rows with the bar below the text. Leave a real zero
labelled **0** with no length. Keep a missing sample in place as **No count**. If every
sample is missing, give the explanation alone. The examples illustrate the treatment,
leaving the representation of gaps to the format work.

**Pictures after review.** The plan shows the intended place for a hub-held picture
with alt text. Until the hub can check and re-encode pictures, send the directions as
prose. The map is artwork for the board. Pages cannot supply SVG, HTML, scripts,
styling, forms or arbitrary actions.

## Where the app takes over

[Round 11](round-11-phone.md#3--a-thing-it-sent) stands. The app supplies the sender,
time, Back and the seven-day control beside the expiry date. The inbox, arrival, series
and Keep work as drawn there. “Ask about it” comes with talking. Orange stays with asks.

[The spike](https://github.com/FreshlyBrewedCode/openshrimp/issues/313) demonstrated
shared state. [Its proposed ADR](https://github.com/FreshlyBrewedCode/openshrimp/blob/3a6c9e519c1add0ca4b09d8944674af2a4164b6d/docs/adr/0018-pages-and-widgets.md)
describes the boundary. Later, the phone can give a live **Value** and **List** room
between paragraphs. A timer counts down locally to the same deadline as the shrimp.
Ticking or unticking a specific authorised row is the only edit in this example.

An open page that loses contact marks the last list as stale, disables edits until a
fresh copy arrives and runs the known clock down to zero. No edits queue. Removing a
source clears its controls and values in place. The plan stays readable. Expiring the
page releases its references. The list and clock have their own lifetimes.

## Reproduce

From this directory, [render.sh](render.sh) includes [r13-boards.cjs](r13-boards.cjs).
For this round alone, run the following in Bash with Node and Nix. The generator reuses
the round 6 and 11 phone pieces and the repository’s Space Grotesk files.

```sh
node r13-boards.cjs
node flatten.cjs boards html
env -u LD_LIBRARY_PATH nix shell nixpkgs#chromium -c bash -ec '
  while read -r n w h; do
    [[ "$n" = R13* ]] || continue
    chromium --headless --no-sandbox --disable-background-networking --hide-scrollbars \
      --force-device-scale-factor=2 --virtual-time-budget=3000 --window-size="$w,$h" \
      --screenshot="$PWD/png/$n.png" "file://$PWD/html/$n.html"
  done < html/shots.txt'
```

These are Chromium renders of design examples. The narrow layout is drawn explicitly.
The app still needs tests for automatic reflow, touch, assistive technology and actual
phone text settings. The examples send nothing and the controls are illustrations.
