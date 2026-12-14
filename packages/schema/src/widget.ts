import { validateSpec, type Spec } from "@json-render/core";
import { z } from "zod";
import {
  ELEMENTS,
  ELEMENT_TYPES,
  MARK_STATUSES,
  MAX_ELEMENTS,
  SCHEMA_VERSION,
  WidgetProps,
  type ElementType,
  type Mark,
} from "./catalog.ts";
import type { Status } from "./tokens.ts";
import {
  Countdown,
  CountdownInput,
  Elapsed,
  ElapsedInput,
  Progress,
  ProgressInput,
  TIME_DIRECTIVE_KEYS,
  timeFields,
  Timestamp,
} from "./time.ts";

/**
 * Widget rules on top of json-render: one `Widget` root with a flat, ordered list of elements
 * from the device catalog. The order of the root's children is the keep-order: most important
 * first. Where things go is the OS's business (principle 2), so the order says nothing else.
 */

/** Elements the user can act on; a widget has at most one. */
export const INTERACTIVE: readonly ElementType[] = ["Choice", "PhoneOption", "Toggle"];
/** Element keys: short, lower case, readable in events and patches. */
export const ELEMENT_KEY = /^[a-z][a-z0-9-]{0,23}$/;

/** A key or name as `ELEMENT_KEY` allows it (`breakAsk` → `break-ask`), or null. */
export function keyFor(name: string): string | null {
  const k = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return ELEMENT_KEY.test(k) ? k : null;
}

/** What to write instead of a key `ELEMENT_KEY` refuses. */
export const keyFix = (name: string) => {
  const k = keyFor(name);
  return `${k ? `write "${k}": ` : ""}1 to 24 lower-case letters, digits or dashes, starting with a letter`;
};
/**
 * Words that only say a state. A widget never writes one as its hero: the surface and the badge
 * say it (round 5). Compared without case and trailing punctuation.
 */
export const STATE_WORDS = [
  "working",
  "done",
  "failed",
  "needs you",
  "asks",
  "waiting",
  "finished",
  "error",
  "idle",
];
const isStateWord = (text: string) =>
  STATE_WORDS.includes(
    text
      .trim()
      .toLowerCase()
      .replace(/[.!…]+$/, ""),
  );

/** What changed from version 1, said once where a version-1 widget is refused. */
const VERSION_1 = `Version ${SCHEMA_VERSION} changed: a Shrimp is now kind "agent" on the Widget, a Result is mark on the Widget, Label and Value lost "short", and a phrase or a question goes in a Headline instead of a Value.`;

/** Elements version 1 had, and what to write instead. */
const GONE: Record<string, string> = {
  Shrimp: `Shrimp is gone in version ${SCHEMA_VERSION}: set "kind": "agent" on the Widget root and the OS draws the shrimp as the widget's icon. Remove this element.`,
  Result: `Result is gone in version ${SCHEMA_VERSION}: set "mark" ("check", "cross", "warning" or "info") on the Widget root and the OS draws it as a badge on the icon. Remove this element.`,
};

export const StateRef = z.strictObject({ $state: z.string().startsWith("/") });
const TimeText = z.union([CountdownInput, ElapsedInput]);

// ---------- input schemas (with bindings), used for JSON Schema and MCP tool inputs ----------

function inputSchema(type: ElementType): z.ZodObject {
  const def = ELEMENTS[type];
  const shape: Record<string, z.ZodType> = {};
  for (const [key, schema] of Object.entries(def.props.shape) as [string, z.ZodType][]) {
    const optional = schema instanceof z.ZodOptional;
    const base = optional ? (schema as z.ZodOptional<z.ZodType>).unwrap() : schema;
    let wrapped: z.ZodType;
    const dyn = def.dynamic[key];
    if (type === "Detail" && key === "text") {
      const part = z.union([z.string().min(1).max(32), StateRef, TimeText]);
      wrapped = z.union([z.string().min(1).max(40), part, z.array(part).min(1).max(3)]);
    } else if (dyn === "text") wrapped = z.union([base, StateRef, TimeText]);
    else if (dyn === "fraction") wrapped = z.union([base, StateRef, ProgressInput]);
    else wrapped = z.union([base, StateRef]);
    shape[key] = optional ? wrapped.optional() : wrapped;
  }
  return z.strictObject(shape);
}

const elementSchema = (type: ElementType) =>
  z
    .strictObject({ type: z.literal(type), props: inputSchema(type) })
    .describe(ELEMENTS[type].description);

const WidgetElementSchema = z.strictObject({
  type: z.literal("Widget"),
  props: WidgetProps,
  children: z.array(z.string().regex(ELEMENT_KEY)).min(1).max(MAX_ELEMENTS),
});

/**
 * The widget spec as a Zod schema: json-render's flat format (`root` + `elements` map + optional
 * `state`) plus `schemaVersion`. It checks shapes and per-prop limits; the graph rules (one root,
 * flat, no orphans, counts) live in `validateWidget()`, which is the check to use.
 */
export const WidgetSpecSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  root: z.string().regex(ELEMENT_KEY),
  elements: z.record(
    z.string().regex(ELEMENT_KEY),
    z.discriminatedUnion("type", [WidgetElementSchema, ...ELEMENT_TYPES.map(elementSchema)]),
  ),
  state: z.record(z.string(), z.unknown()).optional(),
});
export type WidgetSpec = z.infer<typeof WidgetSpecSchema>;
export type WidgetElement = WidgetSpec["elements"][string];

// ---------- validation ----------

export interface Issue {
  severity: "error" | "warning";
  /** JSON Pointer into the widget, e.g. `/elements/steps/props/count`. */
  path: string;
  message: string;
}

export interface ValidationResult {
  /** True when there are no errors (warnings are fine). */
  ok: boolean;
  issues: Issue[];
  /** The widget, typed, when `ok`. */
  widget?: WidgetSpec;
}

const FORBIDDEN_FIELDS: Record<string, string> = {
  visible: "the device has no conditional elements; the OS decides what shows",
  repeat: "the device has no repeated elements; use a List with rows",
  on: "the device reports its events itself; no action bindings",
  watch: "the device runs no watchers",
  slots: "widgets are flat; put every element in the root's children",
};

const EXPRESSION_KEYS = [
  "$cond",
  "$template",
  "$computed",
  "$bindState",
  "$bindItem",
  "$item",
  "$index",
];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const q = (key: string) => `"${key}"`;
const ptr = (...parts: (string | number)[]) =>
  "/" + parts.map((p) => String(p).replaceAll("~", "~0").replaceAll("/", "~1")).join("/");

function getPointer(root: unknown, pointer: string): { found: boolean; value?: unknown } {
  let cur: unknown = root;
  for (const raw of pointer.split("/").slice(1)) {
    const part = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(cur) && /^\d+$/.test(part) && Number(part) < cur.length)
      cur = cur[Number(part)];
    else if (isObject(cur) && Object.hasOwn(cur, part)) cur = cur[part];
    else return { found: false };
  }
  return { found: true, value: cur };
}

function propPath(path: PropertyKey[]): string {
  let out = "";
  for (const p of path) out += typeof p === "number" ? `[${p}]` : out ? `.${String(p)}` : String(p);
  return out;
}

function describeValue(v: unknown): string {
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : s.length > 40 ? `${s.slice(0, 37)}...` : s;
}

const items = (n: number) => `${n} item${n === 1 ? "" : "s"}`;

/** Props a model reaches for to style an element. None exist: the next one would fail too. */
const STYLING =
  /^(colou?rs?|.*colou?r|bg|background.*|fill|tint|accent|theme|variant|style|class(name)?|font.*|size|weight|bold|italic|align.*|opacity)$/i;
const isStyling = (key: string) => STYLING.test(key);
const STYLING_HINT =
  " There are no colours or styles to set: the widget's status (on the Widget) sets the surface and every colour, and the OS sizes and places the elements.";

/** Turn one Zod issue into a sentence an LLM can act on. */
function zodMessage(issue: z.core.$ZodIssue, data: unknown, allowed: string[]): string {
  const at = getPointer(data, ptr(...(issue.path as (string | number)[])));
  const name = issue.path.length ? propPath(issue.path) : "props";
  switch (issue.code) {
    case "too_big": {
      const max = Number(issue.maximum);
      if (issue.origin === "array")
        return `${name} has ${items((at.value as unknown[]).length)}; the limit is ${max}.`;
      if (issue.origin === "string")
        return `${name} is ${(at.value as string).length} characters; the limit is ${max}.`;
      return `${name} is ${describeValue(at.value)}; the limit is ${max}.`;
    }
    case "too_small": {
      const min = Number(issue.minimum);
      if (issue.origin === "array")
        return `${name} has ${items((at.value as unknown[]).length)}; it needs at least ${min}.`;
      if (issue.origin === "string") return `${name} is empty; write at least ${min} character.`;
      return `${name} is ${describeValue(at.value)}; the minimum is ${min}.`;
    }
    case "invalid_type":
      return at.found
        ? `${name} is ${describeValue(at.value)}; it must be a ${issue.expected}.`
        : `${name} is missing; it must be a ${issue.expected}.`;
    case "invalid_value":
      return `${name} is ${describeValue(at.value)}; use one of: ${issue.values.map((v) => describeValue(v)).join(", ")}.`;
    case "unrecognized_keys":
      return `unknown prop${issue.keys.length > 1 ? "s" : ""} ${issue.keys.map(q).join(", ")}; this element takes: ${allowed.map(q).join(", ") || "no props"}.${issue.keys.some(isStyling) ? STYLING_HINT : ""}`;
    case "invalid_union":
      return `${name} is ${describeValue(at.value)}, which is not a valid value here.`;
    default:
      return `${name}: ${issue.message}.`;
  }
}

type PropCheck = { skip: Set<string>; issues: Issue[] };

/** A time value's moment is wrong: not ISO 8601, or not a string at all (seconds, say). */
const isTimestampIssue = (iss: z.core.$ZodIssue, field: string, timeKey: string) =>
  iss.code === "invalid_format" ||
  (iss.code === "invalid_type" && (field === timeKey || field === "to"));

/**
 * Replace bindings in one element's props with stand-in plain values, so the plain-value schema
 * can check limits. `$state` resolves against the widget's own `state` when it can.
 */
function substituteBindings(
  key: string,
  type: ElementType,
  props: Record<string, unknown>,
  state: unknown,
): { props: Record<string, unknown> } & PropCheck {
  const out: Record<string, unknown> = {};
  const skip = new Set<string>();
  const issues: Issue[] = [];
  const substitute = (prop: string, value: unknown, path: string): unknown => {
    if (!isObject(value)) return value;
    const where = `${q(key)} (${type}): ${prop}`;
    const exprKey = EXPRESSION_KEYS.find((k) => k in value);
    if (exprKey) {
      issues.push({
        severity: "error",
        path,
        message: `${where} uses ${exprKey}, which the device cannot evaluate. Use a plain value, a { "$state": "/path" } binding the hub resolves, or a time value ($countdown, $elapsed, $progress).`,
      });
      skip.add(prop);
      return value;
    }
    if ("$state" in value) {
      const parsed = StateRef.safeParse(value);
      if (!parsed.success) {
        issues.push({
          severity: "error",
          path,
          message: `${where} has a malformed binding; write { "$state": "/path" } with a JSON Pointer path.`,
        });
        skip.add(prop);
        return value;
      }
      const hit = getPointer(state, parsed.data.$state);
      const held = hit.found && isObject(hit.value) ? hit.value : undefined;
      const k = held && TIME_DIRECTIVE_KEYS.find((t) => t in held);
      if (k) {
        // A time value through state (the pomodoro's second try, #96): state holds plain values.
        issues.push({
          severity: "error",
          path,
          message: `${where} binds ${parsed.data.$state} to a time value (${k}); state holds plain values. Write the time value in the widget and bind its time instead: ${q(prop)}: ${k === "$progress" ? '{ "$progress": { "$state": "/start" }, "to": { "$state": "/end" } }' : `{ "${k}": { "$state": "/end" } }`}, with ISO 8601 times in state (e.g. new Date(ctx.now + 25 * 60000).toISOString()).`,
        });
        skip.add(prop);
        return value;
      }
      if (hit.found) return hit.value;
      issues.push({
        severity: "warning",
        path,
        message: `${where} binds ${parsed.data.$state}, which the widget's state does not hold; the hub must supply it.`,
      });
      skip.add(prop);
      return value;
    }
    const timeKey = TIME_DIRECTIVE_KEYS.find((k) => k in value);
    if (timeKey) {
      const takes = ELEMENTS[type].dynamic[prop];
      const fits =
        (takes === "text" && timeKey !== "$progress") ||
        (takes === "fraction" && timeKey === "$progress");
      if (!fits) {
        const textProps = Object.entries(ELEMENTS[type].dynamic).map(([p, d]) =>
          d === "text" ? `${p} ($countdown, $elapsed)` : `${p} ($progress)`,
        );
        issues.push({
          severity: "error",
          path,
          message: `${where} cannot take ${timeKey}. ${textProps.length ? `In a ${type}, time values go in ${textProps.join(", ")}.` : `A ${type} takes no time values; use a Value, Detail or Bar for them.`}`,
        });
        skip.add(prop);
        return value;
      }
      // Its times may be { "$state": "/path" } (#96): read them from the state the widget has
      // now (an app's template at define time: often none yet; each show: the state it passes).
      const bound: Record<string, unknown> = { ...value };
      let unbound = false;
      for (const f of timeFields(timeKey)) {
        const v = bound[f];
        if (!isObject(v) || !("$state" in v)) continue;
        const ref = StateRef.safeParse(v);
        if (!ref.success) {
          issues.push({
            severity: "error",
            path: `${path}/${f}`,
            message:
              `${where}: ${timeKey} ${f === timeKey ? "" : `${f} `}has a malformed binding; write { "$state": "/path" } with a JSON Pointer path.`.replace(
                "  ",
                " ",
              ),
          });
          skip.add(prop);
          return value;
        }
        const hit = getPointer(state, ref.data.$state);
        if (!hit.found) {
          issues.push({
            severity: "warning",
            path: `${path}/${f}`,
            message: `${where}: ${timeKey} binds ${ref.data.$state}, which the widget's state does not hold; the hub must supply it (an ISO 8601 time).`,
          });
          bound[f] = "2026-01-01T00:00:00Z";
          unbound = true;
          continue;
        }
        if (!Timestamp.safeParse(hit.value).success) {
          issues.push({
            severity: "error",
            path: `${path}/${f}`,
            message: `${where}: ${timeKey} binds ${ref.data.$state}, which is ${describeValue(hit.value)}; the state must hold an ISO 8601 time with a zone there, e.g. new Date(ctx.now + 25 * 60000).toISOString().`,
          });
          skip.add(prop);
          return value;
        }
        bound[f] = hit.value;
      }
      const schema =
        timeKey === "$countdown" ? Countdown : timeKey === "$elapsed" ? Elapsed : Progress;
      const parsed = schema.safeParse(bound);
      if (!parsed.success) {
        for (const iss of parsed.error.issues) {
          const field = iss.path.length ? propPath(iss.path) : timeKey;
          issues.push({
            severity: "error",
            path: `${path}${iss.path.length ? ptr(...(iss.path as (string | number)[])) : ""}`,
            message:
              `${where}: ${timeKey} ${field === timeKey ? "" : `${field} `}${isTimestampIssue(iss, field, timeKey) ? `is ${describeValue(getPointer(value, ptr(...(iss.path as (string | number)[]))).value)}; it must be an ISO 8601 time with a zone (a moment, not a duration), e.g. 2026-12-04T09:20:00Z, or { "$state": "/end" } where the state holds one` : iss.code === "unrecognized_keys" ? `has unknown keys ${iss.keys.map(q).join(", ")}` : iss.message}.`.replace(
                "  ",
                " ",
              ),
          });
        }
        skip.add(prop);
        return value;
      }
      if (timeKey === "$progress") {
        const p = parsed.data as Progress;
        if (!unbound && Date.parse(p.to) <= Date.parse(p.$progress))
          issues.push({
            severity: "error",
            path,
            message: `${where}: $progress ends (to) before or when it starts; "to" must be later than "$progress".`,
          });
        return 0.5;
      }
      // Stand-in as long as a typical rendering ("12:40", "3m 12s"), so length limits still bite.
      return "00:00";
    }
    return value;
  };

  for (const [prop, value] of Object.entries(props)) {
    const path = ptr("elements", key, "props", prop);
    if (Array.isArray(value) && ELEMENTS[type].dynamic[prop] === "text")
      out[prop] = value.map((part, i) => substitute(prop, part, `${path}/${i}`));
    else out[prop] = substitute(prop, value, path);
  }
  return { props: out, skip, issues };
}

const JSON_RENDER_CODES = new Set([
  "missing_root",
  "root_not_found",
  "empty_spec",
  "missing_child",
]);

/**
 * Validate a widget written by an LLM (or anyone). Returns every problem at once, each with a
 * JSON Pointer and a sentence that says what to change. Warnings don't fail validation.
 */
export function validateWidget(input: unknown): ValidationResult {
  const issues: Issue[] = [];
  const error = (path: string, message: string) =>
    issues.push({ severity: "error", path, message });
  const warn = (path: string, message: string) =>
    issues.push({ severity: "warning", path, message });
  const done = (): ValidationResult => {
    const ok = !issues.some((i) => i.severity === "error");
    if (!ok) return { ok, issues };
    const parsed = WidgetSpecSchema.safeParse(input);
    if (!parsed.success) {
      // validateWidget is stricter than the schema; reaching this is a bug in this package.
      for (const iss of parsed.error.issues)
        error(ptr(...(iss.path as (string | number)[])), `schema mismatch: ${iss.message}`);
      return { ok: false, issues };
    }
    return { ok, issues, widget: parsed.data };
  };

  if (!isObject(input)) {
    error(
      "",
      typeof input === "string"
        ? "The widget is a string; pass the JSON object itself (schemaVersion, root, elements), not text."
        : "A widget is a JSON object with schemaVersion, root and elements.",
    );
    return done();
  }
  const spec = input;

  if (!("schemaVersion" in spec))
    error("/schemaVersion", `schemaVersion is missing; add "schemaVersion": ${SCHEMA_VERSION}.`);
  else if (spec.schemaVersion !== SCHEMA_VERSION)
    error(
      "/schemaVersion",
      `schemaVersion is ${describeValue(spec.schemaVersion)}; this catalog reads schemaVersion ${SCHEMA_VERSION}.${spec.schemaVersion === 1 ? ` ${VERSION_1}` : ""}`,
    );
  for (const k of Object.keys(spec))
    if (!["schemaVersion", "root", "elements", "state"].includes(k))
      error(
        ptr(k),
        `Unknown top-level field ${q(k)}; a widget has only schemaVersion, root, elements and state.`,
      );
  if (spec.state !== undefined && !isObject(spec.state))
    error("/state", "state must be an object of values that $state bindings read.");
  if (typeof spec.root !== "string" || !isObject(spec.elements)) {
    if (typeof spec.root !== "string")
      error("/root", 'root is missing; set "root" to the key of the Widget element.');
    if (!isObject(spec.elements))
      error("/elements", "elements is missing; it maps element keys to { type, props }.");
    return done();
  }
  const elements = spec.elements;

  // Structural checks json-render already does (root, dangling children).
  for (const iss of validateSpec(spec as unknown as Spec).issues) {
    if (iss.severity !== "error" || !JSON_RENDER_CODES.has(iss.code)) continue;
    const path = iss.elementKey ? ptr("elements", iss.elementKey, "children") : "/root";
    const fix =
      iss.code === "missing_child"
        ? " Add that element or remove it from children."
        : iss.code === "root_not_found"
          ? " root must be the key of the Widget element."
          : "";
    error(path, iss.message + fix);
  }

  const rootKey = spec.root;
  const root = elements[rootKey];

  for (const [key, el] of Object.entries(elements)) {
    const base = ptr("elements", key);
    if (!ELEMENT_KEY.test(key))
      error(
        base,
        `Element key ${q(key)} is not allowed; ${keyFix(key)} (e.g. "value", "last-tool").`,
      );
    if (!isObject(el)) {
      error(base, `${q(key)} must be an object { type, props }.`);
      continue;
    }
    for (const field of Object.keys(el)) {
      if (field in FORBIDDEN_FIELDS)
        error(
          `${base}/${field}`,
          `${q(key)} has ${q(field)}: ${FORBIDDEN_FIELDS[field]}. Remove it.`,
        );
      else if (!["type", "props", "children"].includes(field))
        error(
          `${base}/${field}`,
          `${q(key)} has an unknown field ${q(field)}; elements have type, props and (only the root) children.`,
        );
    }
    const type = el.type;
    if (key === rootKey) {
      if (type !== "Widget")
        error(
          `${base}/type`,
          `The root ${q(key)} is a ${describeValue(type)}; the root must be a Widget.`,
        );
      continue;
    }
    if (type === "Widget") {
      error(
        `${base}/type`,
        `${q(key)} is a Widget, but only the root may be one: widgets don't nest. Make it a separate widget.`,
      );
      continue;
    }
    if (typeof type === "string" && type in GONE) {
      error(`${base}/type`, `${q(key)}: ${GONE[type]}`);
      continue;
    }
    if (typeof type !== "string" || !(ELEMENT_TYPES as readonly string[]).includes(type)) {
      error(
        `${base}/type`,
        `${q(key)} has type ${describeValue(type)}, which is not in the device catalog. Use one of: ${ELEMENT_TYPES.join(", ")}.`,
      );
      continue;
    }
    if (Array.isArray(el.children) && el.children.length > 0)
      error(
        `${base}/children`,
        `${q(key)} has children, but only the root Widget has children: widgets are flat. List ${el.children.map((c) => q(String(c))).join(", ")} in the root's children instead.`,
      );
    checkProps(key, type as ElementType, el.props, spec.state, error, warn, issues);
  }

  if (isObject(root) && root.type === "Widget") checkRoot(rootKey, root, elements, error, warn);
  return done();
}

function checkProps(
  key: string,
  type: ElementType,
  props: unknown,
  state: unknown,
  error: (p: string, m: string) => void,
  warn: (p: string, m: string) => void,
  issues: Issue[],
) {
  const def = ELEMENTS[type];
  const base = ptr("elements", key, "props");
  const label = `${q(key)} (${type})`;
  const hint = def.hint ? ` ${def.hint}` : "";
  if (props === undefined) props = {};
  if (!isObject(props)) {
    error(base, `${label}: props must be an object.`);
    return;
  }
  if ((type === "Label" || type === "Value") && "short" in props) {
    error(
      `${base}/short`,
      `${label}: "short" is gone in version ${SCHEMA_VERSION}; remove it. ${type === "Label" ? "The OS cuts a long name with an ellipsis instead of swapping it." : "A Value is short already: a number, a time or one word."}`,
    );
    const { short: _, ...rest } = props;
    props = rest;
  }
  const sub = substituteBindings(key, type, props as Record<string, unknown>, state);
  issues.push(...sub.issues);
  const parsed = def.props.safeParse(sub.props);
  if (!parsed.success) {
    const allowed = Object.keys(def.props.shape);
    for (const iss of parsed.error.issues) {
      const first = iss.path[0];
      if (typeof first === "string" && sub.skip.has(first)) continue;
      error(
        base + (iss.path.length ? ptr(...(iss.path as (string | number)[])) : ""),
        `${label}: ${zodMessage(iss, sub.props, allowed)}${hint}`,
      );
    }
    return;
  }
  const p = parsed.data as Record<string, unknown>;
  const skipped = (prop: string) => sub.skip.has(prop);

  switch (type) {
    case "Steps": {
      const { count, done } = p as { count: number; done: number };
      if (!skipped("count") && !skipped("done") && done > count)
        error(
          `${base}/done`,
          `${label}: done is ${done} but count is ${count}; done can be at most count.`,
        );
      break;
    }
    case "List": {
      const rows = p.rows as { state: string }[];
      const current = rows.filter((r) => r.state === "current").length;
      if (current > 1)
        error(
          `${base}/rows`,
          `${label}: ${current} rows are current; at most one row is current (the next thing to do).`,
        );
      break;
    }
    case "Trend": {
      const { values, highlight } = p as { values: number[]; highlight?: number };
      if (highlight !== undefined && !skipped("values") && highlight >= values.length)
        error(
          `${base}/highlight`,
          `${label}: highlight is ${highlight} but there are only ${values.length} values; use an index from 0 to ${values.length - 1}.`,
        );
      break;
    }
    case "PhoneOption": {
      const options = p.options as { phone?: boolean }[];
      const phones = options.filter((o) => o.phone).length;
      if (phones !== 1)
        error(
          `${base}/options`,
          `${label}: ${phones} options have phone: true; exactly one must (the button that sends the step to the phone).${hint}`,
        );
      break;
    }
    case "Entities": {
      const list = p.items as { id: string; headline: string; status: Status; mark?: Mark }[];
      const seen = new Map<string, number>();
      for (const [i, item] of list.entries()) {
        const at = `${base}/items/${i}`;
        const first = seen.get(item.id);
        if (first !== undefined)
          error(
            `${at}/id`,
            `${label}: items[${i}].id "${item.id}" is also the id of items[${first}]; each item needs its own id, stable for the life of the entity (an agent's session id, a device's id).`,
          );
        else seen.set(item.id, i);
        if (isStateWord(item.headline))
          error(
            `${at}/headline`,
            `${label}: items[${i}].headline "${item.headline}" only says a state; the item's status and mark say it. Write what is happening in plain words (e.g. "Fixing the login redirect").`,
          );
        if (item.mark && !MARK_STATUSES[item.mark].includes(item.status))
          error(`${at}/mark`, `${label}: items[${i}]: ${markRule(item.mark, item.status)}`);
      }
      break;
    }
    case "Value":
    case "Headline": {
      const text = p.text;
      if (!skipped("text") && typeof text === "string" && isStateWord(text))
        error(
          `${base}/text`,
          `${label}: "${text}" only says a state; the surface and the badge already say it. Write what is happening as a Headline in plain words (e.g. "Fixing the login redirect", "Tests pass").`,
        );
      break;
    }
  }
}

function checkRoot(
  rootKey: string,
  root: Record<string, unknown>,
  elements: Record<string, unknown>,
  error: (p: string, m: string) => void,
  warn: (p: string, m: string) => void,
) {
  const base = ptr("elements", rootKey);
  let props = isObject(root.props) ? root.props : {};
  if (props.mark === "question") {
    error(
      `${base}/props/mark`,
      `The root Widget: mark "question" is not yours to set; the OS draws it while a Choice waits for an answer. Remove the mark.`,
    );
    const { mark: _, ...rest } = props;
    props = rest;
  }
  // The root reads no state: the hub places a widget by its root before it reads the state.
  const ROOT_EXAMPLE: Record<string, string> = {
    status: '"focus" with status "working" and "ask" with status "needs-you"',
    mark: '"passed" with mark "check" and "failed" with mark "cross"',
    surface: '"day" with surface "white" and "night" with surface "black"',
  };
  for (const [k, v] of Object.entries(props))
    if (isObject(v) && "$state" in v) {
      error(
        `${base}/props/${k}`,
        k === "status" || k === "surface" || k === "mark"
          ? `The root Widget: ${k} cannot be bound to $state; the hub reads the root's ${k} to place and wake the screen before it reads the state. Write one template (or widget) per ${k}, e.g. ${ROOT_EXAMPLE[k]}, and show the one that fits.`
          : k === "since"
            ? `The root Widget: since cannot be bound to $state; write a short text ("now") or { "$elapsed": "<ISO time>" }, or put the run-time time in a Value or Detail: { "$elapsed": { "$state": "/start" } }.`
            : `The root Widget: ${k} cannot be bound to $state; write it as a plain value.`,
      );
      // Checked on as if it were plain, so this is its only error.
      const { [k]: _, ...rest } = props;
      props = k === "status" ? { ...rest, status: "calm" } : rest;
    }
  const parsed = WidgetProps.safeParse(props);
  if (!parsed.success) {
    for (const iss of parsed.error.issues)
      error(
        `${base}/props${iss.path.length ? ptr(...(iss.path as (string | number)[])) : ""}`,
        `The root Widget: ${zodMessage(iss, props, Object.keys(WidgetProps.shape))}`,
      );
  } else {
    const { status, surface } = parsed.data;
    if (surface === "orange" && status !== "needs-you")
      error(
        `${base}/props/surface`,
        `The orange surface is reserved for status "needs-you" (this widget is "${status}"). Set status to "needs-you" or drop the surface.`,
      );
    if (surface === "grey" && status !== "working")
      error(
        `${base}/props/surface`,
        `The grey surface means status "working" (this widget is "${status}"). Drop the surface; status picks it.`,
      );
    const mark = parsed.data.mark;
    if (mark && !MARK_STATUSES[mark].includes(status))
      error(`${base}/props/mark`, `The root Widget: ${markRule(mark, status)}`);
  }

  const children = root.children;
  if (!Array.isArray(children) || children.length === 0) {
    error(
      `${base}/children`,
      `The root Widget has no children; list its elements there, most important first.`,
    );
    return;
  }
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const [i, child] of children.entries()) {
    if (typeof child !== "string") {
      error(
        `${base}/children/${i}`,
        `children holds element keys (strings); found ${describeValue(child)}.`,
      );
      continue;
    }
    if (child === rootKey) error(`${base}/children/${i}`, `The root lists itself as a child.`);
    if (seen.has(child))
      error(
        `${base}/children/${i}`,
        `${q(child)} is listed twice in the root's children; list it once.`,
      );
    seen.add(child);
    const el = elements[child];
    if (isObject(el) && typeof el.type === "string")
      counts.set(el.type, (counts.get(el.type) ?? 0) + 1);
  }
  if (children.length > MAX_ELEMENTS)
    error(
      `${base}/children`,
      `The widget has ${children.length} elements; the limit is ${MAX_ELEMENTS}. Drop the least important ones (the last in children) or move them to the phone.`,
    );
  for (const key of Object.keys(elements))
    if (key !== rootKey && !seen.has(key))
      error(
        ptr("elements", key),
        `${q(key)} is defined but not in the root's children; add it there (most important first) or remove it.`,
      );
  for (const [type, n] of counts) {
    const def = ELEMENTS[type as ElementType];
    if (def && n > def.max)
      error(
        `${base}/children`,
        `The widget has ${n} ${type} elements; the limit is ${def.max}.${def.hint ? ` ${def.hint}` : ""}`,
      );
  }
  const interactive = [...counts.keys()].filter((t) => (INTERACTIVE as string[]).includes(t));
  if (interactive.length > 1)
    error(
      `${base}/children`,
      `The widget has ${interactive.join(" and ")}; a widget asks one thing at a time, so keep one of them.`,
    );
  if (counts.has("Unit") && !counts.has("Value"))
    error(
      `${base}/children`,
      `The Unit rides on a Value, but the widget has no Value; add one or drop the Unit.`,
    );
  if (counts.has("Headline") && counts.has("Value"))
    error(
      `${base}/children`,
      `The widget has a Headline and a Value; it has one hero. Keep the Headline for a phrase, the Value for a number or a time, and move the other into a Detail.`,
    );
  if (counts.has("Entities"))
    checkEntitiesRoot(base, parsed.success ? parsed.data : undefined, counts, error);
  else if (!counts.has("Label") && !counts.has("Headline") && !counts.has("Value"))
    error(
      `${base}/children`,
      `The widget has no Label, Headline or Value, so nothing would remain when it shrinks to a strip. Add a Label (its name) and a Headline or a Value.`,
    );
  if (
    parsed.success &&
    parsed.data.surface === "white" &&
    parsed.data.status !== "notice" &&
    !counts.has("ScanCode")
  )
    warn(
      `${base}/props/surface`,
      `White means news (status "notice"); this widget is "${parsed.data.status}". Use white only for news or behind a ScanCode.`,
    );
}

/**
 * The root of a widget with Entities (round 5, G2): the grid is the widget's content, its hero
 * and byline are the pointed item's, and its pane is always black. So it holds nothing else, the
 * root carries no mark, time or surface of its own, and it never asks: an item that asks has its
 * own ask widget beside the grid (the item only turns orange in the roster).
 */
function checkEntitiesRoot(
  base: string,
  root: z.infer<typeof WidgetProps> | undefined,
  counts: Map<string, number>,
  error: (p: string, m: string) => void,
) {
  const others = [...counts.keys()].filter((t) => t !== "Entities");
  if (others.length)
    error(
      `${base}/children`,
      `The widget has Entities and ${others.join(", ")}; Entities is the widget's only element (the hero, the byline and the roster all come from its items). Put what ${others.length > 1 ? "they say" : "it says"} into the items, or make ${others.length > 1 ? "them" : "it"} a widget of ${others.length > 1 ? "their" : "its"} own.`,
    );
  if (!root) return;
  if (root.status === "needs-you")
    error(
      `${base}/props/status`,
      `The root Widget of Entities is "needs-you"; a grid never asks. Give the asking item status "needs-you" (it turns orange in the roster) and send its question as a widget of its own (a Headline and a Choice); set the grid's status to "notice" while it has news, else "working" or "calm".`,
    );
  for (const k of ["mark", "since", "surface"] as const)
    if (root[k] !== undefined)
      error(
        `${base}/props/${k}`,
        k === "surface"
          ? `The root Widget of Entities sets surface; a grid's pane is always black (each item's ink says its state). Remove it.`
          : `The root Widget of Entities sets ${k}; the byline shows the pointed item's ${k === "mark" ? "mark" : "time"}. Set ${k} on the items instead.`,
      );
}

/** Why a mark does not go with a status, and what to do instead. */
function markRule(mark: Mark, status: string): string {
  const allowed = MARK_STATUSES[mark].map((s) => `"${s}"`).join(" or ");
  const why: Record<Mark, string> = {
    check: "a check is news: done, it worked",
    cross: "a cross is news or needs the user: it failed",
    warning: "a warning is news or needs the user: it goes on, but look",
    info: "an info is calm or news: something to know",
  };
  const working =
    status === "working"
      ? " A working widget wears no mark: grey already says it is not finished."
      : "";
  const calm =
    status === "calm"
      ? " A notice goes quiet (calm) by itself after a while and keeps its mark; a widget cannot ask for that."
      : "";
  return `mark "${mark}" does not go with status "${status}"; ${why[mark]}, so use status ${allowed}.${working}${calm}`;
}

/** Issues as plain lines, the form the hub hands back to a model. */
export function formatIssues(issues: Issue[]): string {
  return issues
    .map((i) => `${i.severity === "error" ? "Error" : "Warning"} at ${i.path || "/"}: ${i.message}`)
    .join("\n");
}
