import type { PromptContext, PromptOptions } from "@json-render/core";
import { z } from "zod";
import {
  DROPS_BELOW,
  ELEMENTS,
  ELEMENT_TYPES,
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
      props: { status: "working" },
      children: ["state", "name", "shrimp", "detail"],
    },
    state: { type: "Value", props: { text: "Working" } },
    name: { type: "Label", props: { text: "fix-auth" } },
    shrimp: { type: "Shrimp", props: { state: "working" } },
    detail: {
      type: "Detail",
      props: { text: ["npm test", { $elapsed: "2026-12-04T09:00:00Z" }] },
    },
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
    "The order of children is the keep-order: as the widget's pane shrinks (full 240, half 120, third 80, quarter 60, strip 34 units tall), the screen keeps the first elements and drops the rest. Put the Value or the thing to act on first, then the Label, then the rest.",
    "You say what to show, never where: there are no layout, position, size, colour or style props. The screen lays everything out.",
    `Flat only: no nesting, no element besides the root has children, at most ${MAX_ELEMENTS} elements, at most one of each type (two Details), at most one of Choice, PhoneOption and Toggle.`,
    "Every widget has a Label or a Value, so it still says something as a strip.",
    "Status sets the surface: calm (black, the default), working (dark grey), notice (white: news, e.g. a background task finished), needs-you (orange: it waits for the user). Success and failure are a Result mark; the status says how urgent it is. No green or red exists.",
    'Element keys are short lower-case words or dashes, e.g. "value", "last-tool".',
    'A prop may be { "$state": "/path" } to read a live value the hub keeps up to date (seed it in "state").',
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

/** `Label{text≤24, short?≤12}`, `Bar{value: 0-1}`, `List{rows: [{text, state}]}`: names and shapes. */
function briefElement(name: string, schema: z.ZodType): string {
  const s = z.toJSONSchema(schema) as Json;
  const props = (s.properties ?? {}) as Record<string, Json>;
  const required = new Set((s.required ?? []) as string[]);
  const fields = Object.entries(props).map(([k, v]) => field(k, required.has(k), shapeOf(v)));
  return `${name}{${fields.join(", ")}}`;
}

/** The smallest useful widget, for the brief. */
const briefExample = () => ({
  schemaVersion: SCHEMA_VERSION,
  root: "w",
  elements: {
    w: { type: "Widget", props: { status: "calm" }, children: ["v", "l"] },
    v: { type: "Value", props: { text: "21" } },
    l: { type: "Label", props: { text: "Office" } },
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
    "- Every widget has a Label or a Value; few words. No colour, size or layout props: status (calm, working, notice, needs-you: orange, waits for the user) sets the surface.",
    '- Time values the device ticks: {"$countdown": "<ISO time>"} or {"$elapsed": …} in Value.text or Detail.text; {"$progress": "<start>", "to": "<end>"} in Bar.value.',
    `Elements: ${ELEMENT_TYPES.map((t) => briefElement(t, ELEMENTS[t].props)).join(", ")}.`,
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
        widget: { type: "Widget", props: { status: "calm" }, children: ["left", "name", "bar"] },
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
    title: "news: a background task finished",
    widget: {
      schemaVersion: SCHEMA_VERSION,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status: "notice" },
          children: ["mark", "name", "detail"],
        },
        mark: { type: "Result", props: { mark: "check" } },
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
