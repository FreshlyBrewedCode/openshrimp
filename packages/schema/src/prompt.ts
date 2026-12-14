import type { PromptContext, PromptOptions } from "@json-render/core";
import { z } from "zod";
import {
  DROPS_BELOW,
  ELEMENTS,
  ELEMENT_TYPES,
  KINDS,
  MARK_STATUSES,
  MARKS,
  MAX_ELEMENTS,
  SCHEMA_VERSION,
  WidgetProps,
} from "./catalog.ts";

/**
 * The system prompt for writing device widgets, plugged into json-render as the schema's
 * `promptTemplate`, so `catalog.prompt()` returns it. json-render's default template describes
 * web UIs (JSONL patch streams, repeat, visibility, form actions), which a strict flat device
 * catalog must not suggest; this one describes only what the device accepts.
 */

const example = () => ({
  schemaVersion: SCHEMA_VERSION,
  root: "widget",
  elements: {
    widget: {
      type: "Widget",
      props: { status: "working", kind: "agent", since: { $elapsed: "2026-12-04T09:00:00Z" } },
      children: ["headline", "name", "detail"],
    },
    headline: { type: "Headline", props: { text: "Fixing the login redirect" } },
    name: { type: "Label", props: { text: "api" } },
    detail: { type: "Detail", props: { text: ["Edit", "auth/redirect.ts"] } },
  },
});

const PANE_WORDS: Record<string, string> = {
  full: "full screen only",
  half: "half-screen panes and up",
  third: "third-screen panes and up",
  quarter: "quarter-screen panes and up",
  strip: "every size, down to a strip",
};

type Json = Record<string, unknown>;

/**
 * Props as a compact type with their limits (`text: string(1-24)`). json-render's
 * `formatZodType` drops limits and prints tuples as `unknown`, and limits are most of what an
 * LLM gets wrong, so the prompt formats the props' JSON Schema instead.
 */
function formatSchema(s: Json): string {
  if (Array.isArray(s.anyOf)) return (s.anyOf as Json[]).map(formatSchema).join(" | ");
  if (Array.isArray(s.enum)) return (s.enum as unknown[]).map((v) => JSON.stringify(v)).join(" | ");
  if ("const" in s) return JSON.stringify(s.const);
  const range = (min: unknown, max: unknown) =>
    min !== undefined && max !== undefined
      ? `(${min}-${max})`
      : max !== undefined
        ? `(up to ${max})`
        : min !== undefined
          ? `(${min}+)`
          : "";
  switch (s.type) {
    case "string":
      if (s.format === "date-time") return "ISO 8601 time";
      return s.pattern
        ? `string matching ${s.pattern}`
        : `string${range(s.minLength, s.maxLength)}`;
    case "integer":
      return `integer${range(s.minimum, s.maximum)}`;
    case "number":
      return `number${range(s.minimum, s.maximum)}`;
    case "boolean":
      return "boolean";
    case "array":
      if (Array.isArray(s.prefixItems))
        return `[${(s.prefixItems as Json[]).map(formatSchema).join(", ")}]`;
      return `Array<${formatSchema(s.items as Json)}>${range(s.minItems, s.maxItems)}`;
    case "object": {
      const props = (s.properties ?? {}) as Record<string, Json>;
      const required = new Set((s.required ?? []) as string[]);
      const fields = Object.entries(props).map(
        ([k, v]) => `${k}${required.has(k) ? "" : "?"}: ${formatSchema(v)}`,
      );
      return fields.length ? `{ ${fields.join(", ")} }` : "{}";
    }
    default:
      return "unknown";
  }
}

const formatProps = (schema: z.ZodType) => formatSchema(z.toJSONSchema(schema) as Json);

export function devicePrompt(ctx: PromptContext): string {
  return deviceRules(ctx.options);
}

/** The design prompt itself: what `catalog.prompt(options)` returns. */
export function deviceRules(options: PromptOptions = {}): string {
  const lines: string[] = [];
  lines.push(
    options.system ??
      "You write widgets for OpenShrimp, a small square screen on a desk that shows what an agent is doing and asks when it needs the user. It is read from arm's length, so one hero element per widget and as few words as possible.",
  );
  lines.push("");
  lines.push("OUTPUT FORMAT");
  lines.push(
    `A widget is one JSON object: { "schemaVersion": ${SCHEMA_VERSION}, "root": "<key>", "elements": { "<key>": { "type", "props", "children"? } }, "state"?: { ... } }.`,
  );
  lines.push("Example (an agent at work):");
  lines.push(JSON.stringify(example()));
  lines.push("");
  lines.push("RULES");
  const rules = [
    'The root element is a "Widget". It alone has "children": the keys of all other elements, most important first.',
    "The order of children is the keep-order: as the widget's pane shrinks (full 240, half 120, third 80, quarter 60, strip 34 units tall), the screen keeps the first elements and drops the rest. Put the Headline or Value first, then the Label, then the rest.",
    "You say what to show, never where: there are no layout, position, size, colour or style props. The screen lays everything out.",
    `Flat only: no nesting, no element besides the root has children, at most ${MAX_ELEMENTS} elements, at most one of each type (two Details), at most one of Choice, PhoneOption and Toggle.`,
    "Every pane starts with a byline the screen draws: the kind icon with its state badge, the Label (one name, e.g. the project) and the Widget's `since` time. Below it is the hero: a Headline (a phrase in plain words, at most 40 characters) or a Value (a number or a time), never both.",
    'Never write a state word ("Working", "Done", "Failed", "Needs you"): the surface and the badge say it. Write what is happening ("Fixing the login redirect") or what came out ("Tests pass", "3 tests fail"). An ask\'s question is its Headline, ending in "?".',
    "Status sets the surface: calm (black, the default), working (dark grey), notice (white: news, e.g. a background task finished), needs-you (orange: it waits for the user). No green or red exists.",
    `Kind picks the icon: ${KINDS.join(", ")} (agent is the shrimp, for any coding agent; app is the fallback).`,
    `Mark is the state badge on the icon: ${MARKS.map((m) => `${m} (with status ${MARK_STATUSES[m].join(" or ")})`).join(", ")}. A working widget has no mark. A failure is usually a notice with surface black and the cross. The question badge is drawn by the screen on an ask; never set it.`,
    'Element keys are short lower-case words or dashes, e.g. "value", "last-tool" (not "lastTool").',
    'A prop may be { "$state": "/path" } to read a live value the hub keeps up to date (seed it in "state"). The root Widget\'s props (status, kind, mark, since) are never bound: one widget per status.',
    "No other expressions ($cond, $template, $computed, visible, repeat, on): the device evaluates nothing but the time values below.",
    ...(options.customRules ?? []),
  ];
  for (const r of rules) lines.push(`- ${r}`);
  lines.push("");
  lines.push("TIME VALUES (the device ticks them itself; timestamps are ISO 8601 with a zone)");
  lines.push(
    '- { "$countdown": "<time>", "format"?: "clock" | "short" }: time left, e.g. 12:40 (clock, default) or 3m 12s. In Value.text or a Detail part.',
  );
  lines.push(
    '- { "$elapsed": "<time>", "format"?: "clock" | "short" }: time since, e.g. 3m 12s (short, default). In Value.text or a Detail part.',
  );
  lines.push(
    '- { "$progress": "<start>", "to": "<end>", "remaining"?: true }: 0 to 1 between two times (1 to 0 with remaining). In Bar.value or EdgeGauge.value.',
  );
  lines.push(
    '- A time known only when the widget is shown (a timer started now): bind it, { "$countdown": { "$state": "/end" } } or { "$progress": { "$state": "/start" }, "to": { "$state": "/end" } }, and put ISO times in state. The device still ticks it; never re-show a widget every minute to count down.',
  );
  lines.push("");
  lines.push(`ELEMENTS (${ELEMENT_TYPES.length}, plus the Widget root)`);
  lines.push(`- Widget: ${formatProps(WidgetProps)}`);
  for (const t of ELEMENT_TYPES) {
    const def = ELEMENTS[t];
    const drop = DROPS_BELOW[t];
    const shows = drop ? PANE_WORDS[drop] : "nowhere";
    lines.push(`- ${t}: ${formatProps(def.props)} - ${def.description} Shows in ${shows}.`);
  }
  lines.push("");
  lines.push(
    "If the user needs to read or type more than this allows, say so and offer the phone instead of squeezing it onto the screen.",
  );
  return lines.join("\n");
}

// ---------- the brief and the guide (the hub's `show` tool and `guide` answer) ----------

/**
 * A prop's shape without limits, for the brief: `rows: [{ text, state }]`, enums spelled out
 * when short. Limits are left to the guide and to `validateWidget`'s errors.
 */
function shapeOf(s: Json): string {
  if (Array.isArray(s.anyOf)) return [...new Set((s.anyOf as Json[]).map(shapeOf))].join("|");
  if (Array.isArray(s.enum)) return (s.enum as unknown[]).join("|");
  if ("const" in s) return String(s.const);
  switch (s.type) {
    case "string":
      // Text limits are what a model most often gets wrong: `≤24`.
      return s.maxLength !== undefined && !s.pattern ? `≤${s.maxLength}` : "string";
    case "number":
    case "integer":
      return s.minimum !== undefined && s.maximum !== undefined
        ? `${s.minimum}-${s.maximum}`
        : "number";
    case "array": {
      const item = Array.isArray(s.prefixItems) ? (s.prefixItems as Json[])[0] : (s.items as Json);
      return `[${shapeOf(item ?? {})}${Array.isArray(s.prefixItems) ? ", 2 of them" : ""}]`;
    }
    case "object": {
      const props = (s.properties ?? {}) as Record<string, Json>;
      const required = new Set((s.required ?? []) as string[]);
      return `{${Object.entries(props)
        .map(([k, v]) => field(k, required.has(k), shapeOf(v)))
        .join(", ")}}`;
    }
    default:
      return String(s.type ?? "?");
  }
}

/** One prop: `text≤24`, `value: 0-1`; plain strings and booleans need no shape. */
const field = (name: string, required: boolean, shape: string) =>
  `${name}${required ? "" : "?"}${["string", "boolean"].includes(shape) ? "" : shape.startsWith("≤") ? shape : `: ${shape}`}`;

/** `Label{text≤24}`, `Bar{value: 0-1}`, `List{rows: [{text, state}]}`: names and shapes. */
function briefElement(name: string, schema: z.ZodType): string {
  const s = z.toJSONSchema(schema) as Json;
  const props = (s.properties ?? {}) as Record<string, Json>;
  const required = new Set((s.required ?? []) as string[]);
  const fields = Object.entries(props).map(([k, v]) => field(k, required.has(k), shapeOf(v)));
  return `${name}{${fields.join(", ")}}`;
}

/**
 * Elements the brief leaves out: Entities is the agents integration's widget (the hub builds the
 * grid from its sessions, #215), not one an assistant writes, and its items would cost every
 * session about 230 characters. The guide (`catalog.prompt()`) still describes it.
 */
export const BRIEF_SKIPS: readonly string[] = ["Entities"];

/** The smallest useful widget, for the brief. */
const briefExample = () => ({
  schemaVersion: SCHEMA_VERSION,
  root: "w",
  elements: {
    w: { type: "Widget", props: { status: "notice", mark: "check" }, children: ["h", "l"] },
    h: { type: "Headline", props: { text: "Tests pass" } },
    l: { type: "Label", props: { text: "api" } },
  },
});

/**
 * What the `show` tool's description says about widgets: the format by example, the rules that
 * matter most, and every element with its props (no limits). Generated from the catalog, so it
 * follows the catalog; the rest is `widgetGuide()`, which a model reads when it needs it.
 */
export function widgetBrief(): string {
  return [
    `A widget: ${JSON.stringify(briefExample())}`,
    "- Flat: only the root Widget has children (every other key, most important first; small panes keep the first). At most 8 elements, one of each type.",
    "- The device draws a byline (kind icon, mark badge, Label, since) over a hero: a Headline (phrase) or a Value (number). No colour, size or layout props: status (calm, working, notice, needs-you: orange, waits for the user) sets the surface.",
    '- Ticking times: {"$countdown": "<ISO time>"} or {"$elapsed": …} in Value.text or Detail.text (since: $elapsed); {"$progress": "<start>", "to": "<end>"} in Bar.value.',
    // The root's shape by hand (its status values are in the rule above), so the brief stays short.
    `Root: Widget{status, kind?: ${KINDS.join("|")}, mark?: ${MARKS.join("|")}, since?, surface?}. Elements: ${ELEMENT_TYPES.filter(
      (t) => !BRIEF_SKIPS.includes(t),
    )
      .map((t) => briefElement(t, ELEMENTS[t].props))
      .join(", ")}.`,
  ].join("\n");
}

/**
 * More examples for the guide, each a valid widget (a test checks them). A function: this module
 * loads before the catalog's constants exist.
 */
export const guideExamples = (): { title: string; widget: Json }[] => [
  {
    title: "a tea timer (the device counts down itself)",
    widget: {
      schemaVersion: SCHEMA_VERSION,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status: "calm", kind: "timer" },
          children: ["left", "name", "bar"],
        },
        left: { type: "Value", props: { text: { $countdown: "2026-12-04T09:05:00Z" } } },
        name: { type: "Label", props: { text: "Tea" } },
        bar: {
          type: "Bar",
          props: {
            value: { $progress: "2026-12-04T09:00:00Z", to: "2026-12-04T09:05:00Z" },
          },
        },
      },
    },
  },
  {
    title: "a countdown whose end is known only when it is shown (state holds ISO times)",
    widget: {
      schemaVersion: SCHEMA_VERSION,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status: "working", kind: "timer" },
          children: ["left", "name", "bar"],
        },
        left: { type: "Value", props: { text: { $countdown: { $state: "/end" } } } },
        name: { type: "Label", props: { text: "Focus" } },
        bar: {
          type: "Bar",
          props: {
            value: { $progress: { $state: "/start" }, to: { $state: "/end" }, remaining: true },
          },
        },
      },
      state: { start: "2026-12-04T09:00:00Z", end: "2026-12-04T09:25:00Z" },
    },
  },
  {
    title: "news: a background task finished",
    widget: {
      schemaVersion: SCHEMA_VERSION,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status: "notice", kind: "app", mark: "check", since: "now" },
          children: ["headline", "name", "detail"],
        },
        headline: { type: "Headline", props: { text: "Backup complete" } },
        name: { type: "Label", props: { text: "Backup" } },
        detail: { type: "Detail", props: { text: ["412 files", "2.1 GB"] } },
      },
    },
  },
  {
    title: "a live number with a unit and its history (update state to change it)",
    widget: {
      schemaVersion: SCHEMA_VERSION,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status: "calm" },
          children: ["cpu", "unit", "name", "trend"],
        },
        cpu: { type: "Value", props: { text: { $state: "/cpu" } } },
        unit: { type: "Unit", props: { text: "%" } },
        name: { type: "Label", props: { text: "CPU" } },
        trend: { type: "Trend", props: { values: [12, 30, 22, 41, 38] } },
      },
      state: { cpu: 38 },
    },
  },
];

/**
 * The widget manual the hub's `guide` tool returns: the design prompt (format, rules, time
 * values, every element with its limits) and more examples. Costs nothing until a model asks.
 */
export function widgetGuide(): string {
  const lines = [deviceRules(), "", "MORE EXAMPLES"];
  for (const e of guideExamples()) lines.push(`${e.title}:`, JSON.stringify(e.widget));
  return lines.join("\n");
}
