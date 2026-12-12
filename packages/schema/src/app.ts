import { z } from "zod";
import {
  ELEMENT_KEY,
  keyFix,
  validateWidget,
  WidgetSpecSchema,
  type Issue,
  type WidgetSpec,
} from "./widget.ts";

/**
 * The app manifest (ADR 0007): one JSON document an assistant writes once and the hub runs
 * without a model. Widget templates, one small store, functions in a sandbox that act only
 * through tools, actions agents call, triggers, loads and device events.
 *
 * This file holds the format and the checks that need no sandbox: shapes, the templates
 * (`validateWidget`), the wiring between functions, templates, events and state paths, action
 * params, and the grants derived from the code. Test runs of the functions happen on the hub.
 * Apache-2.0 like the rest of the package, so others can build tools that write or check apps.
 */

export const MANIFEST_VERSION = 1;

/** An app id: lower case, digits and dashes, starting with a letter (≤ 32). */
export const APP_ID = /^[a-z][a-z0-9-]{0,31}$/;
/** A function or action name: a JavaScript identifier (≤ 40). */
export const FUNCTION_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
/** A template name: like an element key. */
export const TEMPLATE_NAME = ELEMENT_KEY;
/** Device events on an app's widgets that can run a function. */
export const APP_EVENTS = ["choose", "toggle", "dismiss"] as const;
export type AppEvent = (typeof APP_EVENTS)[number];
/** The tool namespaces a function may use; each one it uses is a grant. */
export const APP_GRANTS = ["screen", "store", "schedule"] as const;
export type AppGrant = (typeof APP_GRANTS)[number];
/** Tools every function has without a grant: calling the app's own functions. */
export const FREE_TOOLS = ["call"] as const;
/**
 * `tools.mcp.call("<connection>", "<tool>", args)`: a tool of one of the hub's connections
 * (ADR 0008, #139). Each connection and tool the code names is a grant of its own,
 * `mcp:<connection>/<tool>`, never approved automatically. The names must be string literals so
 * the grant can be read from the code.
 */
export const MCP_TOOL = "mcp";
/** A connection's name (as the hub's connections file has it). */
export const MCP_CONNECTION = /^[a-z][a-z0-9-]{0,31}$/;
/** A tool's name on its server. */
export const MCP_TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
/** `mcp:mail/list_unread`. */
export const MCP_GRANT = /^mcp:([a-z][a-z0-9-]{0,31})\/([A-Za-z0-9_.-]{1,64})$/;
export type McpGrant = `mcp:${string}/${string}`;
/** Every grant: a tool namespace, or one tool of a connection. */
export type Grant = AppGrant | McpGrant;

/** `mcp:mail/list_unread` → `{ connection: "mail", tool: "list_unread" }`; null for any other grant. */
export function mcpGrant(g: string): { connection: string; tool: string } | null {
  const m = MCP_GRANT.exec(g);
  return m ? { connection: m[1]!, tool: m[2]! } : null;
}

export const MAX_CODE_CHARS = 16_000;
export const MAX_FUNCTIONS = 40;
export const MAX_TEMPLATES = 12;
export const MAX_TRIGGERS = 20;
export const MAX_LOADS = 10;

const Name = z.string().regex(FUNCTION_NAME);
const Text = (max: number) => z.string().min(1).max(max);
const Pointer = z.string().regex(/^(\/[^/]*)+$/);

const ParamLeaf = z.strictObject({
  type: z.enum(["string", "number", "integer", "boolean", "object"]),
  description: Text(200).optional(),
});

/** One action parameter: a small, model-friendly subset of JSON Schema. */
export const ParamSpec = z
  .strictObject({
    type: z.enum(["string", "number", "integer", "boolean", "array", "object"]),
    description: Text(200).optional(),
    /** Required unless this is true. */
    optional: z.boolean().optional(),
    /** The allowed values (strings or numbers). */
    enum: z
      .array(z.union([z.string(), z.number()]))
      .min(1)
      .max(32)
      .optional(),
    /** Strings: the most characters; arrays: the most items. */
    maxLength: z.number().int().min(1).optional(),
    /** Numbers: the range. */
    min: z.number().optional(),
    max: z.number().optional(),
    /** Arrays: what each item is. */
    items: ParamLeaf.optional(),
  })
  .describe("An action parameter: a subset of JSON Schema plus `optional`.");
export type ParamSpec = z.infer<typeof ParamSpec>;

const Code = z
  .string()
  .min(1)
  .max(MAX_CODE_CHARS)
  .describe(
    "The body of `async function (params, ctx, tools) { … }`: plain JavaScript, `await` the tools.",
  );
const Sample = z
  .record(z.string(), z.unknown())
  .describe("Params for the test run when the app is saved.");

/** What `tools.mcp.call` gives back in a test run when the tool is not called for real. */
export const McpSample = z
  .strictObject({
    data: z.unknown().optional().describe("The structured result (or the text as JSON)."),
    text: z.string().max(65_536).optional().describe("The result's text."),
  })
  .describe("A tool's result for test runs: { data?, text? }, as tools.mcp.call returns it.");

export const FunctionDef = z.strictObject({
  code: Code,
  description: Text(200).optional(),
  sample: Sample.optional(),
});
export type FunctionDef = z.infer<typeof FunctionDef>;

export const ActionDef = z.strictObject({
  description: Text(200).describe("What the action does; agents read it as a tool description."),
  params: z.record(Name, ParamSpec).optional(),
  code: Code,
  sample: Sample.optional(),
});
export type ActionDef = z.infer<typeof ActionDef>;

const When = z.union([z.number(), z.string().min(1).max(40)]);

export const Trigger = z.strictObject({
  run: Name.describe("The function to run."),
  at: When.optional().describe('Epoch ms, ISO 8601, "+30m" or "19:00".'),
  repeat: z.enum(["daily", "weekdays"]).optional().describe('With at "hh:mm".'),
  every: When.optional().describe('Seconds, or "90s", "5m", "2h" (at least 10 s).'),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type Trigger = z.infer<typeof Trigger>;

export const Load = z.strictObject({
  run: Name.describe("The function whose result is stored."),
  every: When.describe('Seconds, or "90s", "5m", "2h"; it also runs when the app starts.'),
  into: Pointer.optional().describe("Where in the store the result goes (a JSON Pointer)."),
});
export type Load = z.infer<typeof Load>;

export const AppManifestSchema = z.strictObject({
  manifestVersion: z.literal(MANIFEST_VERSION),
  id: z.string().regex(APP_ID),
  title: Text(40),
  description: Text(200),
  state: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("The store's initial document (one JSON object)."),
  widgets: z
    .record(z.string().regex(TEMPLATE_NAME), WidgetSpecSchema)
    .optional()
    .describe("Widget templates; `$state` reads the state each show passes."),
  functions: z.record(Name, FunctionDef).optional(),
  actions: z.record(Name, ActionDef).optional(),
  triggers: z.array(Trigger).max(MAX_TRIGGERS).optional(),
  loads: z.array(Load).max(MAX_LOADS).optional(),
  on: z
    .record(z.string(), Name)
    .optional()
    .describe(
      'Device events on the app\'s widgets: "<template>.<choose|toggle|dismiss>" → function.',
    ),
  arrangement: z.string().min(1).max(32).optional().describe("Not applied yet."),
  mcpSamples: z
    .record(z.string(), McpSample)
    .optional()
    .describe(
      'Per "<connection>/<tool>": what tools.mcp.call returns in a test run when the tool is not called for real.',
    ),
  grants: z
    .array(z.union([z.enum(APP_GRANTS), z.string().regex(MCP_GRANT)]))
    .optional()
    .describe("Derived from the code when saved."),
});
export type AppManifest = z.infer<typeof AppManifestSchema>;

// ---------- checks ----------

export interface ManifestCheck {
  ok: boolean;
  issues: Issue[];
  /** The manifest, typed, with `grants` derived from the code, when `ok`. */
  manifest?: AppManifest;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const ptr = (...parts: (string | number)[]) =>
  "/" + parts.map((p) => String(p).replaceAll("~", "~0").replaceAll("/", "~1")).join("/");
const q = (s: string) => `"${s}"`;
const list = (names: string[]) => (names.length ? names.map(q).join(", ") : "none");

/** Every function an app can run by name: its functions and its actions. */
export function functionNames(m: Pick<AppManifest, "functions" | "actions">): string[] {
  return [...Object.keys(m.functions ?? {}), ...Object.keys(m.actions ?? {})];
}

/** The code of a function or action, by name. */
export function functionCode(m: AppManifest, name: string): string | undefined {
  return m.functions?.[name]?.code ?? m.actions?.[name]?.code;
}

/**
 * The tool namespaces some code uses (`tools.screen.show(…)` → `screen`), and the ways it uses
 * `tools` that cannot be read (`tools[name]`). Derived grants come from this; the runtime hands a
 * function only the namespaces the app was granted.
 */
export function usedTools(code: string): { names: string[]; dynamic: boolean } {
  const names = new Set<string>();
  for (const m of code.matchAll(/\btools\s*\??\.\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  const dynamic = /\btools\s*\??\.?\s*\[/.test(code);
  return { names: [...names].sort(), dynamic };
}

/**
 * The connections' tools some code calls (`tools.mcp.call("mail", "list_unread", …)` →
 * `mcp:mail/list_unread`), and every use of `tools.mcp` that does not name both as string
 * literals (`tools.mcp.call(name, …)`, `const m = tools.mcp`): the hub could not see what such
 * code reaches, so it is refused.
 */
export function usedMcp(code: string): { grants: McpGrant[]; unreadable: number } {
  const grants = new Set<McpGrant>();
  let readable = 0;
  const literal =
    /\btools\s*\??\.\s*mcp\s*\??\.\s*call\s*\(\s*(["'])([^"'\\\n]*)\1\s*,\s*(["'])([^"'\\\n]*)\3/g;
  for (const m of code.matchAll(literal))
    if (MCP_CONNECTION.test(m[2]!) && MCP_TOOL_NAME.test(m[4]!)) {
      readable++;
      grants.add(`mcp:${m[2]}/${m[4]}`);
    }
  const uses = [...code.matchAll(/\btools\s*\??\.\s*mcp\b/g)].length;
  return { grants: [...grants].sort(), unreadable: uses - readable };
}

/** The elements of a template that answer an event. */
function eventSource(spec: WidgetSpec, event: AppEvent): string | null {
  const root = spec.elements[spec.root];
  if (event === "dismiss")
    return root?.type === "Widget" && root.props.status === "notice" ? spec.root : null;
  const types = event === "choose" ? ["Choice", "PhoneOption"] : ["Toggle"];
  for (const [key, el] of Object.entries(spec.elements)) if (types.includes(el.type)) return key;
  return null;
}

/**
 * Check a manifest written by a model (or anyone) without running it: every problem at once,
 * each with a JSON Pointer and a sentence that says what to change. Test runs of the functions
 * are the hub's part (they need the sandbox).
 */
export function checkManifest(input: unknown): ManifestCheck {
  const issues: Issue[] = [];
  const error = (path: string, message: string) =>
    issues.push({ severity: "error", path, message });
  const warn = (path: string, message: string) =>
    issues.push({ severity: "warning", path, message });

  if (!isObject(input)) {
    error("", "An app manifest is a JSON object with manifestVersion, id, title, description, …");
    return { ok: false, issues };
  }

  // Templates first, with the widget rules' own messages; the shape check below skips them.
  const templates: Record<string, WidgetSpec> = {};
  if (input.widgets !== undefined && !isObject(input.widgets))
    error("/widgets", "widgets maps template names to widget specs.");
  else
    for (const [name, spec] of Object.entries(input.widgets ?? {})) {
      const base = ptr("widgets", name);
      if (!TEMPLATE_NAME.test(name))
        error(
          base,
          `Template name ${q(name)} is not allowed; ${keyFix(name)} (and use that name in on and in tools.screen.show).`,
        );
      if (Object.keys(templates).length >= MAX_TEMPLATES) {
        error(base, `An app has at most ${MAX_TEMPLATES} templates.`);
        continue;
      }
      const r = validateWidget(spec);
      for (const i of r.issues) {
        // A binding the template's own state lacks is supplied by each show; not worth a warning.
        if (i.severity === "warning" && /the hub must supply it/.test(i.message)) continue;
        issues.push({ ...i, path: base + i.path, message: `Template ${q(name)}: ${i.message}` });
      }
      if (r.ok && r.widget) templates[name] = r.widget;
    }

  const shape = AppManifestSchema.extend({
    widgets: z.record(z.string(), z.unknown()).optional(),
  }).safeParse(input);
  if (!shape.success) {
    for (const iss of shape.error.issues)
      error(ptr(...(iss.path as (string | number)[])), shapeMessage(iss));
    return { ok: false, issues };
  }
  const m = { ...shape.data, widgets: templates } as AppManifest;

  // Names.
  const fns = Object.keys(m.functions ?? {});
  const actions = Object.keys(m.actions ?? {});
  const all = functionNames(m);
  if (all.length > MAX_FUNCTIONS)
    error(
      "/functions",
      `The app has ${all.length} functions and actions; the limit is ${MAX_FUNCTIONS}.`,
    );
  for (const a of actions)
    if (fns.includes(a))
      error(
        ptr("actions", a),
        `${q(a)} is both a function and an action; functions and actions share one set of names.`,
      );
  const needFn = (path: string, name: string, what: string) => {
    if (!all.includes(name))
      error(
        path,
        `${what} runs ${q(name)}, which is not a function or action of this app (it has ${list(all)}).`,
      );
  };

  // Device events.
  for (const [key, fn] of Object.entries(m.on ?? {})) {
    const path = ptr("on", key);
    const [template, event, extra] = key.split(".");
    if (!template || !event || extra !== undefined) {
      error(path, `on keys are "<template>.<event>" (e.g. "due.choose"), not ${q(key)}.`);
      continue;
    }
    needFn(path, fn, `on ${q(key)}`);
    if (!(APP_EVENTS as readonly string[]).includes(event)) {
      error(path, `${q(event)} is not a device event; use ${APP_EVENTS.join(", ")}.`);
      continue;
    }
    // Own keys only: "constructor.choose" found Object's constructor here and threw.
    const spec = Object.hasOwn(templates, template) ? templates[template] : undefined;
    if (!spec) {
      if (!(isObject(input.widgets) && Object.hasOwn(input.widgets, template)))
        error(
          path,
          `on ${q(key)}: there is no template ${q(template)} (the app has ${list(Object.keys(templates))}).`,
        );
      continue;
    }
    if (!eventSource(spec, event as AppEvent))
      error(
        path,
        event === "dismiss"
          ? `on ${q(key)}: only a notice can be dismissed on the device; template ${q(template)} is not status "notice".`
          : `on ${q(key)}: template ${q(template)} has no ${event === "choose" ? "Choice or PhoneOption" : "Toggle"}.`,
      );
  }
  for (const [name, spec] of Object.entries(templates))
    if (eventSource(spec, "choose") && !m.on?.[`${name}.choose`])
      warn(
        ptr("widgets", name),
        `Template ${q(name)} has a Choice but no on ${q(`${name}.choose`)}: answers to it are ignored.`,
      );

  // Triggers and loads.
  for (const [i, t] of (m.triggers ?? []).entries()) {
    const path = ptr("triggers", i);
    needFn(path, t.run, `triggers[${i}]`);
    if ((t.at === undefined) === (t.every === undefined))
      error(path, `triggers[${i}] needs exactly one of at and every.`);
    if (t.repeat !== undefined && !(typeof t.at === "string" && /^\d{2}:\d{2}$/.test(t.at)))
      error(path, `triggers[${i}]: repeat goes with a wall-clock at like "19:00".`);
  }
  for (const [i, l] of (m.loads ?? []).entries()) {
    const path = ptr("loads", i);
    needFn(path, l.run, `loads[${i}]`);
    if (l.into !== undefined) {
      const parent = l.into.split("/").slice(0, -1).join("/");
      if (parent && !hasPointer(m.state ?? {}, parent))
        error(
          `${path}/into`,
          `loads[${i}].into is ${l.into}, but the store's initial state has no ${parent}; add it to state.`,
        );
    }
  }

  // Actions: params and samples.
  for (const [name, a] of Object.entries(m.actions ?? {})) {
    const path = ptr("actions", name);
    for (const [p, spec] of Object.entries(a.params ?? {})) {
      if (spec.items && spec.type !== "array")
        error(`${path}/params/${p}`, `${name}.${p}: items goes with type "array".`);
      if (
        spec.enum &&
        spec.enum.some((v) => typeof v !== (spec.type === "string" ? "string" : "number"))
      )
        error(`${path}/params/${p}`, `${name}.${p}: enum values must be ${spec.type}s.`);
    }
    const required = Object.entries(a.params ?? {}).filter(([, s]) => !s.optional);
    if (a.sample === undefined && required.length)
      error(
        path,
        `actions.${name} needs a "sample": params for its test run when the app is saved, e.g. { ${required.map(([p, s]) => `"${p}": ${exampleOf(s)}`).join(", ")} }.`,
      );
    if (a.sample !== undefined)
      for (const e of checkParams(a.params ?? {}, a.sample))
        error(`${path}/sample`, `actions.${name}.sample: ${e}`);
  }

  // Grants, from the code.
  const used = new Set<string>();
  const mcp = new Set<McpGrant>();
  for (const [kind, defs] of [
    ["functions", m.functions ?? {}],
    ["actions", m.actions ?? {}],
  ] as const)
    for (const [name, def] of Object.entries(defs)) {
      const u = usedTools(def.code);
      if (u.dynamic)
        error(
          ptr(kind, name, "code"),
          `${kind}.${name} uses tools[…]; call tools by name (tools.store.get(…)) so the hub can see which tools the app uses.`,
        );
      for (const n of u.names) {
        if ((APP_GRANTS as readonly string[]).includes(n)) used.add(n);
        else if (n === MCP_TOOL) {
          const c = usedMcp(def.code);
          for (const g of c.grants) mcp.add(g);
          if (c.unreadable > 0)
            error(
              ptr(kind, name, "code"),
              `${kind}.${name} uses tools.mcp without naming the connection and the tool as plain strings; write tools.mcp.call("mail", "list_unread", { … }) (lower-case connection name, the tool's own name) so the hub can see what the app reaches.`,
            );
        } else if (!(FREE_TOOLS as readonly string[]).includes(n))
          error(
            ptr(kind, name, "code"),
            `${kind}.${name} uses tools.${n}, which does not exist; a function has tools.${[...APP_GRANTS, MCP_TOOL, ...FREE_TOOLS].join(", tools.")}.`,
          );
      }
    }
  for (const key of Object.keys(m.mcpSamples ?? {}))
    if (!mcp.has(`mcp:${key}` as McpGrant))
      (MCP_GRANT.test(`mcp:${key}`) ? warn : error)(
        ptr("mcpSamples", key),
        MCP_GRANT.test(`mcp:${key}`)
          ? `mcpSamples has ${q(key)}, which no function calls (tools.mcp.call(${key
              .split("/")
              .map((x) => JSON.stringify(x))
              .join(", ")}, …)).`
          : `mcpSamples keys are "<connection>/<tool>", like "mail/list_unread", not ${q(key)}.`,
      );
  const grants: Grant[] = [...APP_GRANTS.filter((g) => used.has(g)), ...[...mcp].sort()];
  if (m.grants && [...m.grants].sort().join() !== [...grants].sort().join())
    warn(
      "/grants",
      `grants are derived from the code: ${grants.join(", ") || "none"} (the manifest said ${m.grants.join(", ") || "none"}).`,
    );
  if (m.arrangement !== undefined)
    warn(
      "/arrangement",
      "arrangement is kept but not applied yet: the app's widgets join the screen one by one.",
    );

  const ok = !issues.some((i) => i.severity === "error");
  return ok ? { ok, issues, manifest: { ...m, grants } } : { ok, issues };
}

function hasPointer(root: unknown, pointer: string): boolean {
  let cur: unknown = root;
  for (const raw of pointer.split("/").slice(1)) {
    const part = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(cur) && /^\d+$/.test(part) && Number(part) < cur.length)
      cur = cur[Number(part)];
    else if (isObject(cur) && Object.hasOwn(cur, part)) cur = cur[part];
    else return false;
  }
  return true;
}

function exampleOf(s: ParamSpec): string {
  if (s.enum) return JSON.stringify(s.enum[0]);
  return { string: '"…"', number: "1", integer: "1", boolean: "true", array: "[]", object: "{}" }[
    s.type
  ];
}

function shapeMessage(iss: z.core.$ZodIssue): string {
  const path = iss.path.map(String);
  const name = path.join(".") || "the manifest";
  switch (iss.code) {
    case "unrecognized_keys":
      return `${name} has unknown field${iss.keys.length > 1 ? "s" : ""} ${iss.keys.map(q).join(", ")}.`;
    case "invalid_type":
      return `${name} must be ${iss.expected === "object" || iss.expected === "array" ? "an" : "a"} ${iss.expected}${iss.input === undefined ? " (it is missing)" : ""}.`;
    case "invalid_value":
      return `${name} must be one of ${iss.values.map((v) => JSON.stringify(v)).join(", ")}.`;
    case "invalid_format":
      if (path[0] === "id")
        return `id is lower-case letters, digits and dashes, starting with a letter (≤ 32).`;
      if (path.at(-1) === "into") return `${name} is a JSON Pointer like "/count".`;
      return `${name} has the wrong format.`;
    case "invalid_key":
      return `${name}: ${q(String(iss.path.at(-1) ?? ""))} is not a valid name here (functions and actions are JavaScript identifiers).`;
    case "too_big":
      return `${name} is too long or has too many entries (the limit is ${iss.maximum}).`;
    case "too_small":
      return `${name} is empty.`;
    default:
      return `${name}: ${iss.message}.`;
  }
}

// ---------- action params ----------

/** Check params against an action's param specs; returns sentences, empty when they fit. */
export function checkParams(specs: Record<string, ParamSpec>, params: unknown): string[] {
  if (!isObject(params)) return ["params must be an object."];
  const out: string[] = [];
  for (const key of Object.keys(params))
    if (!Object.hasOwn(specs, key))
      out.push(`unknown param ${q(key)}; the params are ${list(Object.keys(specs))}.`);
  for (const [key, spec] of Object.entries(specs)) {
    const v = params[key];
    if (v === undefined || v === null) {
      if (!spec.optional) out.push(`${key} is missing (${spec.type}).`);
      continue;
    }
    const e = checkValue(spec, v);
    if (e) out.push(`${key} ${e}`);
  }
  return out;
}

function checkValue(spec: ParamSpec | z.infer<typeof ParamLeaf>, v: unknown): string | null {
  const t = spec.type;
  const fits =
    t === "string"
      ? typeof v === "string"
      : t === "number"
        ? typeof v === "number" && Number.isFinite(v)
        : t === "integer"
          ? Number.isInteger(v)
          : t === "boolean"
            ? typeof v === "boolean"
            : t === "array"
              ? Array.isArray(v)
              : isObject(v);
  if (!fits)
    return `is ${JSON.stringify(v)?.slice(0, 40)}; it must be ${t === "array" || t === "integer" || t === "object" ? "an" : "a"} ${t}.`;
  const s = spec as ParamSpec;
  if (s.enum && !s.enum.includes(v as string | number))
    return `is ${JSON.stringify(v)}; use one of ${s.enum.map((x) => JSON.stringify(x)).join(", ")}.`;
  if (
    s.maxLength !== undefined &&
    (typeof v === "string" || Array.isArray(v)) &&
    v.length > s.maxLength
  )
    return `is ${v.length} ${typeof v === "string" ? "characters" : "items"} long; the limit is ${s.maxLength}.`;
  if (typeof v === "number" && s.min !== undefined && v < s.min)
    return `is ${v}; the minimum is ${s.min}.`;
  if (typeof v === "number" && s.max !== undefined && v > s.max)
    return `is ${v}; the maximum is ${s.max}.`;
  if (s.items && Array.isArray(v))
    for (const [i, item] of v.entries()) {
      const e = checkValue(s.items, item);
      if (e) return `[${i}] ${e}`;
    }
  return null;
}

/** An action's params as a JSON Schema object (an MCP tool's `inputSchema`). */
export function paramsJsonSchema(specs: Record<string, ParamSpec>): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, s] of Object.entries(specs)) {
    const p: Record<string, unknown> = { type: s.type };
    if (s.description) p.description = s.description;
    if (s.enum) p.enum = s.enum;
    if (s.maxLength !== undefined) p[s.type === "array" ? "maxItems" : "maxLength"] = s.maxLength;
    if (s.min !== undefined) p.minimum = s.min;
    if (s.max !== undefined) p.maximum = s.max;
    if (s.items) p.items = { ...s.items };
    properties[key] = p;
    if (!s.optional) required.push(key);
  }
  return { type: "object", properties, required, additionalProperties: false };
}
