# Writing a page

A page is a title and a sequence of parts. Follow the request. When a short answer is enough,
it can be the entire page.

```json
{
  "schemaVersion": 1,
  "title": "Friday’s swim",
  "parts": [{ "id": "time", "type": "Text", "markdown": "Go at **8:00** for the quietest lane." }]
}
```

Choose the order that makes the question easiest to answer. An answer in the first sentence
often works. You can also start with a figure or a link. Write short passages, leave room
between thoughts and use a visual when it helps someone see a difference. Leave out the
chat that led to the answer.

```json
{
  "schemaVersion": 1,
  "title": "When is the pool quiet?",
  "parts": [
    {
      "id": "hours",
      "type": "Comparison",
      "title": "Average attendance",
      "unit": "swimmers",
      "samples": [
        { "label": "7:00", "value": 24 },
        { "label": "8:00", "value": 12 }
      ],
      "caption": "Last week, on weekdays with a count at both times."
    },
    {
      "id": "week",
      "type": "Trend",
      "title": "At 8:00 last week",
      "unit": "swimmers",
      "samples": [
        { "label": "Mon", "value": 16 },
        { "label": "Tue", "value": 20 },
        { "label": "Wed", "value": null },
        { "label": "Thu", "value": 0 },
        { "label": "Fri", "value": 12 }
      ],
      "caption": "Wednesday’s count is missing. On Thursday the pool was empty."
    },
    {
      "id": "plan",
      "type": "Text",
      "markdown": "## Before work\nTry the **later** swim.\n\n- Arrive at 7:50.\n- Leave the water by 8:25."
    },
    {
      "id": "schedule",
      "type": "Link",
      "label": "Check lane availability",
      "url": "https://pool.example/lanes"
    }
  ]
}
```

## Format and limits

Use `schemaVersion: 1`, a plain `title` (up to 96 characters) and 1–24 `parts`. Give each
part a unique `id` of 1–24 lowercase ASCII letters, digits or dashes, starting with a letter.
IDs are local to the page. A part can repeat with a different ID. All fields shown for each
type are required. The hub adds trusted sender information, series and dates separately.
The phone chooses layout, section breaks and colours.

- **Text** takes `markdown` (up to 2,048 characters and 32 lines, including blank lines).
  Use one line per paragraph, `## ` for a section heading and `- ` for a bullet.
  Adjacent bullets form a list. A blank line separates lists. Start at the left margin.
  Use `**bold**` within a line. Reserve asterisks for bold and omit square brackets
  and backticks. No nesting, HTML, inline links, images or code.
- **Link** takes a plain `label` (up to 96) and an absolute HTTPS `url` (up to 2,048,
  including after URL normalisation). Omit credentials. Describe what opens. The reader
  shows the actual destination alongside it and only opens it on a tap.
- **Comparison** takes 2–8 labelled `samples` in the desired order. **Trend** takes 2–12
  in time order, oldest first. Give the figure a `title` (up to 96), one `unit` (24) shared
  by every sample and a `caption` (240) for the period, a finding or an explanation of gaps.
  Each sample has a `label` (64) and a finite nonnegative numeric `value`, or `null` for a
  missing reading. Preserve real zeroes. If all readings are missing, the caption should
  explain why. The reader can show that explanation alone.

The entire page fits in 24 KiB of compact UTF-8 JSON, including keys and escapes. This
leaves room for delivery metadata in one encrypted message. Character limits count Unicode
code points. Plain fields are single lines of visible text. Everything is data. No actions,
expressions, state references, styles or additional fields are accepted.

## Checking a page

Use `PageSchema.safeParse(input)` from `@openshrimp/schema` at each boundary. Use the
returned `data` on success. On failure, `error.issues` gives paths and messages.
The [generated JSON Schema](generated/page.schema.json) describes the shape. Use the
TypeScript validator for the grammar, links, duplicate IDs and total byte limit.

For a reader, `parsePageMarkdown(markdown)` returns paragraphs, headings and bullet lists
of plain and bold spans. Render each span as text. Never interpret HTML, entities or
further Markdown, evaluate templates or turn text into links. `pageDestination(url)`
returns the browser’s `href` and the `host` to show in full, including a non-default port.
Both helpers return `null` for invalid input. Never preload a destination.
