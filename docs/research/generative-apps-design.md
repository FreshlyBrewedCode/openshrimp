> Prior exploration (2026-12-03), kept for reference. Not a decision record: where it conflicts with docs/architecture.md or docs/adr/, those win. In OpenShrimp the "UI spec" is our device catalog (ADR 0002) and functions run on the hub.
>
> Adopted in part by [ADR 0007](../adr/0007-apps-on-the-hub.md) (2026-12-07): the manifest idea, queries and loads, a small per-app store, triggers, validation at save and repair through the model. Not adopted: AI SDK code mode (a small JS sandbox on the hub instead), reactive parameters, client scripts, shared collections.

# Generated Apps: persistent generative UI + generated backends

> **Handoff document.** This captures a design exploration: the concept, the decisions made so far, and a concrete architecture built on **json-render** (UI) and **AI SDK code mode** (backend logic). Nothing has been built yet. Part 1 is technology-agnostic. Part 2 maps it onto the specific libraries. Part 3 lists the source-code facts the design depends on. Part 4 covers open questions and a suggested build order.
>
> Status: design / pre-prototype. Last updated 2026-12-04.

---

## 0. TL;DR

- A user asks an LLM for a dashboard or a small app. The LLM **authors** an _app manifest_: a json-render UI spec plus a set of small sandboxed JavaScript functions that call MCP tools (GitHub, Grafana, …) and, optionally, a per-app JSON document store.
- The manifest is **stored**. Opening it later **needs no LLM calls**: the host runs the stored functions directly (`experimental_runCodeMode`) and renders the stored spec with live data.
- **The LLM is the author, not the runtime.** It is called again only to edit the app or repair it when an upstream tool changes.
- The design is layered. The **core** (live data + UI, which covers dashboards) is small. Storage/CRUD, scheduled triggers and sandboxed client-side logic are **optional layers** that fit the same model without changing it.
- Guardrails: the UI can only use a fixed component catalog (one design system, no generated HTML). Backend code runs in a sandbox and can only use tools it declared. Everything is validated when the app is saved. The server never trusts the client.

---

# Part 1: Concept (technology-agnostic)

## 1.1 The idea

Today, generative UI is mostly ephemeral: the model produces an interface for one chat turn, and it's gone. Separately, "agents with MCP tools" can fetch live data but only _during_ a conversation.

Combine them so the output of a generation is a **durable, runnable artifact**:

1. The model explores the connected integrations (MCP servers) during a build session.
2. It writes small **programs** that fetch and transform data (e.g. "closed PRs in the last 7 days, grouped by author").
3. It writes a **declarative UI** that binds to those programs' outputs.
4. Both are saved together. The saved artifact keeps working, with fresh data on every view, without the model.

Examples:

- _Dashboard:_ "Show me recent PRs in repo X, with how many closed this week and median time-to-merge." → GitHub MCP query function + metrics/table/chart UI.
- _Ops view:_ Grafana MCP queries + charts, mixed with GitHub deploy PRs on the same page.
- _CRUD app:_ "A small tracker for customer feedback items with status and owner." → collections + generated CRUD + forms/tables.
- _Integration app:_ "Triage view: open issues without labels; button to label them." → GitHub read query + an external write mutation.

## 1.2 Core principles

1. **Generate once, run forever.** All model output is data (a JSON spec, source strings, JSON Schemas) that can be stored, diffed, validated and replayed deterministically.
2. **Split by responsibility:**
   - _Functions_ own data, integrations and secrets (server side).
   - _Components_ own rendering and interactivity (fixed catalog, one design system).
   - _The spec_ only does layout and wiring (binding data to components, actions to events).
3. **Give the model freedom where it can be checked, and constrain it where mistakes are costly.** Free: arbitrary composition, arbitrary transformation code. Constrained: what can render (catalog), what code can touch (declared capabilities), what can be written (schema-validated collections).
4. **Validate when saving, not when viewing.** Saving runs every function, checks its output against a recorded schema, and statically checks the spec's wiring. A broken app should be caught before the user sees it.
5. **The server never trusts the client.** All authorization lives in server functions and capability checks.
6. **The LLM is only called again for edits and repair.** At runtime, a mismatch (e.g. an MCP tool changed its output shape) surfaces as an error with a "repair" option. That is the only automatic path back to the model.

## 1.3 Layers (introduced one at a time)

Each layer is optional except the core. Every layer uses the same building blocks: **functions** (sandboxed code with declared capabilities) and **a spec** (catalog-constrained UI bound to state).

### Layer 1: CORE. Live data + UI (= dashboards)

- **Queries:** named, read-only functions. Each has `code`, a parameter schema, a recorded result schema, and a capability allowlist (which MCP tools it may call).
- **UI spec:** declarative, catalog-constrained, reads data from state paths.
- **Loads:** a list "run query Q, put the result at state path P, refresh every N seconds".
- At view time the host runs the loads and renders the spec. No LLM.

This layer alone satisfies the original goal: saved dashboards over any MCP server.

### Layer 2: Parameters & reactive interactivity

- Load arguments can reference UI state (e.g. a time-range select, a selected repo). When those state values change, the host re-runs the affected loads automatically.
- Gives interactive dashboards (filters, drill-downs, master/detail) without the model wiring up event plumbing.

### Layer 3: Storage & mutations (= CRUD apps) _(optional)_

- **Collections:** per-app JSON document collections, each with a JSON Schema. Scoped to the app or per user.
- **The database is just another tool.** To function code, `db_insert(...)` looks the same as `github_list_pull_requests(...)`. One function can read an integration, compute something and write to a collection.
- **Auto-generated CRUD:** each collection automatically gets `list/get/create/update/delete` functions, validated against its schema. The model writes code only for real logic (aggregations, cross-source joins, workflows).
- **Mutations:** functions that write. Triggered by user actions (button press, form submit).
- **Automatic invalidation:** the host records which collections each function read and wrote at runtime. After a mutation, every loaded query that read a touched collection re-runs. The model never has to reason about cache invalidation.

### Layer 4: Triggers _(optional)_

- Functions run on a schedule (cron) or a webhook.
- Key benefit for dashboards: **history.** MCP sources usually only expose the current state. A daily cron that snapshots metrics into a collection gives the app time series it otherwise couldn't have.

### Layer 5: Client-side logic _(optional)_

- Sandboxed client scripts that **compute but never render**: they read/write UI state and may call server functions, and can never touch the DOM. The catalog remains the only way anything appears on screen.
- Fills the gap between the spec's small expression language and a server round trip: search-as-you-type over loaded data, dependent form fields, totals, wizards and state machines, optimistic updates.

### How use cases map to layers

| Use case                      | Queries (L1)  | Reactive params (L2) | Collections + mutations (L3) | Triggers (L4)    | Client logic (L5) |
| ----------------------------- | ------------- | -------------------- | ---------------------------- | ---------------- | ----------------- |
| Live dashboard                | ✓             | optional             | –                            | –                | optional          |
| Dashboard with history        | ✓             | optional             | ✓ (snapshots)                | ✓ cron           | optional          |
| CRUD app                      | ✓ (auto CRUD) | ✓                    | ✓                            | –                | optional          |
| Integration app (e.g. triage) | ✓             | ✓                    | ✓ incl. external writes      | optional webhook | optional          |

## 1.4 Lifecycle

1. **Build (LLM).** The model works in a _draft_ namespace: explores integrations, defines collections and functions (each one is test-run when defined), writes the UI, seeds data.
2. **Validate (host).** Static and dynamic checks (see §2.8). Errors go back to the model as a list.
3. **Publish (user).** The user sees and approves the app's **capability list** (like app permissions: "reads PRs from GitHub; writes its own `feedback` collection; can create GitHub issues").
4. **Run (host, no LLM).** Loads, actions, mutations, triggers.
5. **Edit / repair (LLM).** The manifest is diffable. Edits are patches plus re-validation. Repair is offered when a run-time output fails its recorded schema or a tool definition changed. Versions are kept so you can roll back.

## 1.5 Trust and security model (concept level)

| Actor                            | Can do                                                                          | Cannot do                                                |
| -------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Server function (sandboxed code) | Call only its declared tools (MCP tools, db operations on declared collections) | Network, filesystem, env, other tools, other apps' data  |
| Client script (Layer 5)          | Read/write declared state paths; `call` server functions                        | Touch the DOM, network, cookies/storage, render anything |
| UI spec                          | Use catalog components; bind state; dispatch declared actions                   | Arbitrary HTML/JS                                        |
| Viewer                           | Whatever their own credentials allow                                            | Use the author's credentials                             |

- Saved functions run with the **viewer's** MCP credentials, so a shared app never leaks the author's private data.
- Reads (queries, triggers that snapshot) should be restricted to **read-only tools**. External **write** tools are explicit capabilities granted at publish time. The user's click is the intent for a mutation, so no per-call approval prompt is needed inside a saved app.

## 1.6 Non-goals / boundaries

- No generated HTML/CSS/JS rendering. If richer visuals are needed, add **declarative components** (e.g. a Vega-Lite chart component themed with design tokens) rather than a render escape hatch.
- Not for large data processing in the sandbox (push filtering into the source query or the db query language).
- Out of scope for now: file uploads, real-time collaboration (polling only), long-running jobs past the sandbox's time limit, rich client behaviour (drag and drop, rich text editors) beyond what catalog components provide.

---

# Part 2: Concrete architecture (json-render + AI SDK code mode + MCP)

## 2.1 Technology roles

| Concern                    | Technology                                                                                    | Role                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| UI spec, catalog, renderer | **json-render** (`@json-render/core`, `@json-render/react`, optionally `@json-render/shadcn`) | Catalog-constrained JSON specs, rendered natively by registered components                         |
| Server functions           | **AI SDK code mode** (`@ai-sdk/code-mode`)                                                    | `experimental_codeModeTool` at build time; `experimental_runCodeMode` at run time. QuickJS sandbox |
| Integrations               | **AI SDK MCP client** (`@ai-sdk/mcp`)                                                         | Turns MCP server tools into AI SDK tools that code mode can call                                   |
| Build-time agent           | **AI SDK** (`generateText`/`streamText` or an agent loop)                                     | Runs the builder tools (§2.7)                                                                      |
| Storage                    | Postgres (JSONB) or SQLite                                                                    | Manifests, versions, collections, result cache                                                     |
| Client sandbox (L5)        | Sandboxed iframe + Worker, or QuickJS-WASM (`quickjs-emscripten`)                             | Client scripts                                                                                     |

## 2.2 The app manifest

One stored JSON object per app version. Layers 3–5 are optional fields.

```ts
type JSONSchema = Record<string, unknown>;
type DynamicValue = unknown; // json-render prop expression: literal | {$state} | {$cond...} | ...

interface AppManifest {
  id: string;
  version: number;
  schemaVersion: 1; // manifest format version (libraries are pre-1.0)
  title: string;

  // ── Layer 1/2 ────────────────────────────────────────────
  functions: Record<string, AppFunction>;
  ui: {
    spec: Spec; // json-render spec { root, elements, state? }
    load: LoadBinding[];
  };
  toolSnapshot: Record<string, string>; // "<server>.<tool>" -> hash of the tool definition when saved

  // ── Layer 3 (optional) ──────────────────────────────────
  collections?: Record<
    string,
    {
      schema: JSONSchema;
      scope: "app" | "user"; // "user" = rows filtered by ctx.userId automatically
      indexes?: string[]; // JSON paths, e.g. "status", "owner"
      autoCrud?: boolean; // default true
    }
  >;

  // ── Layer 4 (optional) ──────────────────────────────────
  triggers?: Array<{ fn: string; cron?: string; webhook?: boolean }>;

  // ── Layer 5 (optional) ──────────────────────────────────
  clientScripts?: Record<string, ClientScript>;
}

interface AppFunction {
  kind: "query" | "mutation";
  code: string; // code mode program body; `params` and `ctx` are prepended
  params: JSONSchema;
  returns: JSONSchema; // recorded from a test run when saved; checked on every run
  capabilities: string[]; // "mcp:github:list_pull_requests", "db:todos:read", "db:todos:write"
  cacheTtlSec?: number; // queries only
  description?: string; // shown to the model when it edits the app later
}

interface LoadBinding {
  fn: string; // must be a query
  args?: Record<string, DynamicValue>; // may use {$state: "/..."} → reactive re-run (Layer 2)
  into: string; // JSON Pointer in UI state, e.g. "/data/prs"
  refreshSec?: number;
}

interface ClientScript {
  code: string;
  watches: string[]; // state paths that trigger a re-run
  reads: string[]; // state paths it may read
  writes: string[]; // state paths it may write (no two scripts may share one)
  calls?: string[]; // server functions it may `call`
}
```

Conventions:

- UI state namespaces: `/data/*` (load results), `/ui/*` (local UI state such as filters and forms), `/derived/*` (client script outputs), `/error/*`.
- Auto-CRUD functions are named `<collection>.list|get|create|update|delete`. They are generated by the host, not stored as code.

## 2.3 Server: function runner

One code path runs every server function, whether from a load, an action or a trigger:

```ts
import { experimental_runCodeMode as runCodeMode } from "@ai-sdk/code-mode";

async function runFunction(
  app: AppManifest,
  name: string,
  params: unknown,
  ctx: { userId: string },
) {
  const fn = app.functions[name];
  validate(fn.params, params); // reject bad input before anything runs

  const tracker = new AccessTracker(); // records collections read/written
  const tools = {
    ...(await mcpToolsFor(ctx.userId, fn.capabilities)), // viewer's credentials; allowlist filtered
    ...dbToolsFor(app.id, ctx, fn.capabilities, tracker), // db_* tools scoped to app + declared collections
  };

  // code mode has no input parameter: inject params/ctx as a prelude.
  const js = `const params = ${JSON.stringify(params)};\nconst ctx = ${JSON.stringify(ctx)};\n${fn.code}`;

  const result = await runCodeMode({
    js,
    tools,
    options: { executionPolicy: { timeoutMs: 30_000, maxBridgeRequests: 100 } },
  });

  const check = validateAgainst(fn.returns, result);
  if (!check.ok) throw new ShapeDriftError(name, check.errors); // UI shows "repair" option
  return { result, touched: tracker.summary() }; // touched → invalidation (Layer 3)
}
```

Endpoints (sketch):

- `POST /api/apps/:id/fn/:name` with `{ params }` → `{ result, invalidate: string[] }`. The server computes `invalidate` from `touched.writes`.
- Queries are cached server-side keyed on `(appId, fn, params, userId if any user-scoped tool or collection)`, with `cacheTtlSec`. This matters for rate limits (GitHub).

Concurrency: code mode picks a process-wide worker cap from available memory (max 32). Set it explicitly with `experimental_setMaxWorkers`.

## 2.4 MCP adapter (required, not optional)

`@ai-sdk/mcp`'s `client.tools()` with the default `schemas: 'automatic'` wraps tools with **no output schema** and returns the **raw MCP `CallToolResult`** (`{ content: [{ type: 'text', text }] , isError? }`). Any `outputSchema` the server declares is not carried over (see §3.2). Consequences:

- Code mode's generated TypeScript signatures show `unknown` as the return type.
- Generated code has to do `JSON.parse(res.content[0].text)`.

Write a thin adapter that wraps each MCP tool before handing it to code mode:

1. Unwrap: return `structuredContent` if present; else try `JSON.parse` on the first text part; else return the text.
2. Turn `isError` results into thrown errors (so `try/catch` works in generated code).
3. Attach `outputSchema` when the MCP server declares one, so code mode shows typed signatures.
4. Use namespaced, identifier-safe names (`github_list_pull_requests`). Code mode supports bracket notation for other names, but identifiers are easier for the model.
5. Expose `readOnlyHint` (the AI SDK keeps MCP annotations in the tool's `metadata.annotations`) so the capability system can enforce "queries and triggers use read-only tools only".
6. Compute a stable hash of each tool definition for `toolSnapshot`.

## 2.5 Storage (Layer 3)

Single table (Postgres example):

```sql
create table app_docs (
  app_id     text not null,
  collection text not null,
  id         text not null,
  owner      text,                    -- set when scope = 'user'
  doc        jsonb not null,
  version    int  not null default 1, -- optimistic concurrency
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (app_id, collection, id)
);
create index on app_docs using gin (doc jsonb_path_ops);
```

DB tools exposed to code mode (scoped by the host to the app and to declared collections and permissions):

```ts
db_get({ collection, id })
db_query({ collection, where?, sort?, limit?, cursor? })   // small Mongo-style filter subset → JSONB SQL
db_insert({ collection, doc })                             // validated against collection schema
db_update({ collection, id, patch, expectedVersion? })     // merge patch, schema re-validated
db_delete({ collection, id })
```

- Filtering belongs in `db_query`, not in QuickJS (default limits: 64 MB memory, 10 s CPU, 4 MB per tool output).
- Schema changes on edit: the model supplies a one-off migration function (a code mode program over the collection) and the host runs it in a transaction before publishing the new version.
- Auto-CRUD functions are thin host implementations over these same operations (no generated code).

## 2.6 Client host (json-render runtime)

```tsx
<StateProvider store={appStore}>
  {" "}
  {/* external store so the host can write load results */}
  <VisibilityProvider>
    <ActionProvider handlers={{ call: callHandler, runScript: scriptHandler }}>
      <Renderer spec={manifest.ui.spec} registry={registry} />
    </ActionProvider>
  </VisibilityProvider>
</StateProvider>
```

(Exact provider composition per `@json-render/react` docs. `JSONUIProvider` / `createRenderer` are alternatives.)

Responsibilities of the host (json-render does **not** provide these; see §3.3):

1. **Initial load.** On mount, run every `load` entry and write results to `into`. json-render has no "on load" concept.
2. **Reactive loads (L2).** Collect `$state` paths referenced in each load's `args`. Subscribe to the store and re-run when they change (debounced).
3. **Refresh timers.** `refreshSec` per load.
4. **`call` action.** One generic action for all server functions:
   ```json
   {
     "action": "call",
     "params": {
       "fn": "createTodo",
       "args": { "title": { "$state": "/ui/form/title" } },
       "into": "/ui/lastCreated"
     },
     "onSuccess": { "set": { "/ui/form/title": "" } },
     "onError": { "set": { "/error/form": "$error.message" } }
   }
   ```
   The handler must write results itself (json-render discards handler return values). After success, it re-runs every load whose function read a collection named in the response's `invalidate`.
5. **Errors/drift.** On `ShapeDriftError`, write to `/error/*` and offer "repair".

Useful json-render built-ins for apps: `setState`, `pushState`, `removeState`; screen navigation with `push`/`pop` (`/currentScreen`, `/navStack`) combined with `visible` conditions; `validateForm`; `confirm` dialogs on any action; `onSuccess`/`onError` chaining; `repeat` over arrays; `$bindState`/`$bindItem` two-way binding; `$cond`, `$template`, `$computed`; directives (`@json-render/directives`: `$format`, `$math`, `$count`, `$join`, …); `watch` for state-change triggers.

**Catalog guidance.** The catalog is the ceiling of what the UI can express, so make components rich and generic, with interactivity built in:

- Layout: `Stack`, `Grid`, `Card`, `Tabs`, `Modal`/`Drawer`, `Screen`
- Data: `DataTable` (built-in sort/search/paging), `Metric`/`StatTile`, `List`, `Kanban`, `Badge`
- Input: `Form`, `Input`, `Select`, `DatePicker`, `Switch`, `Checkbox`
- Charts: a few fixed charts plus optionally a `VegaChart` (Vega-Lite spec, theme from design tokens) for arbitrary charts as data

Generate the model's UI prompt with `catalog.prompt({ customRules, directives })`.

## 2.7 Build-time agent ("app builder")

Tools available to the model during a build session:

| Tool                                                                   | Purpose                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code_mode` (`experimental_codeModeTool`)                              | Exploratory programs over adapted MCP tools + db tools in the **draft namespace**. Use `console.log` to learn output shapes. Use `toolDiscovery: 'conversation'` and tool search with `deferLoading` when many MCP tools are connected |
| `defineCollection(name, schema, scope, indexes)`                       | L3                                                                                                                                                                                                                                     |
| `defineFunction(name, kind, code, params, capabilities, sampleParams)` | Test-runs with `sampleParams`; records `returns` (inferred from the output, then confirmed by the model)                                                                                                                               |
| `defineLoads(loads)`                                                   | L1/L2                                                                                                                                                                                                                                  |
| `setUI(patches)`                                                       | json-render JSONL patches (RFC 6902) against the spec                                                                                                                                                                                  |
| `defineClientScript(...)`                                              | L5                                                                                                                                                                                                                                     |
| `seed(collection, docs)`                                               | L3                                                                                                                                                                                                                                     |
| `validateApp()`                                                        | Returns a list of errors (§2.8)                                                                                                                                                                                                        |
| `publish()`                                                            | Shows capability list to the user for approval                                                                                                                                                                                         |

System prompt composition: `catalog.prompt()` + generated TypeScript signatures of the app's functions (from `params`/`returns`) + manifest conventions (§2.2) + rules ("filter in source queries / `db_query`, not in JS"; "queries must use read-only tools").

Use json-render's **inline mode** (`catalog.prompt({ mode: "inline" })` + `pipeJsonRender`) if the builder runs in a chat UI that previews the app while it's being built. Use standalone mode for a dedicated builder.

## 2.8 Validation (`validateApp`)

Static:

- Spec passes `validateSpec` (`@json-render/core`) and catalog prop validation.
- Every `call` names an existing function, and its `args` match that function's `params` schema (literal args checked; `$state` args checked against known state shapes where possible).
- Every `$state` path the spec reads is produced by a `load.into`, a client script's `writes`, user input (`$bindState`), or the initial `spec.state`. Use `collectStatePaths` from `@json-render/codegen`.
- Every capability used is declared. Query/trigger functions only use read-only tools. Mutations declare writes.
- L5: script `writes` are disjoint; no watch cycles (script writes → watched by itself, directly or indirectly).

Dynamic:

- Run each load with its default args. Check results against `returns`. Check that bound paths resolve to the right type (e.g. `DataTable.data` is an array).
- For mutations, run against the draft namespace with sample params, where safe (never external write tools).

## 2.9 Client scripts (Layer 5) in detail

**Rule: compute, never render.** Scripts get a narrow bridge; every operation is checked against the script's declared `reads`/`writes`/`calls`:

```js
// inside the sandbox
const todos = state.get("/data/todos");
const q = (state.get("/ui/filter/query") ?? "").toLowerCase();
state.set(
  "/derived/visibleTodos",
  todos.filter((t) => t.title.toLowerCase().includes(q)),
);
// optional: await call("todos.update", { id, patch: { done: true } });  // same server path, same checks
```

**Hook-in constraint.** json-render resolves `$computed` functions and directives **synchronously during render** (`ComputedFunction = (args) => unknown`). An iframe/Worker only talks through async `postMessage`, so it cannot back `$computed`. Two options:

1. **Derived-state pattern (recommended default).** The host re-runs a script when any `watches` path changes, and the script writes to `/derived/*`. The spec binds `{ "$state": "/derived/..." }`. Async-safe, simple, easy for the model to understand. Costs a frame or two of latency. Explicit triggers can use a `runScript` action (action handlers are async).
2. **QuickJS-WASM in the main thread** (`quickjs-emscripten`). Synchronous, with hard memory/time limits, so it can back `$computed` directly. Same engine as server code mode → same semantics on both sides. Add later if synchronous computed values are needed.

**Sandbox (option 1):**

- `<iframe sandbox="allow-scripts">` **without** `allow-same-origin` → opaque origin, no access to app cookies/storage.
- Serve with CSP `default-src 'none'; script-src 'self'` (or a nonce); `connect-src 'none'` → no exfiltration.
- Run the script in a Worker inside the iframe so the host can `terminate()` runaway code.
- A plain same-origin Worker is **not** sufficient (it can still fetch with the app's cookies).

**Limits:** state crosses the boundary by structured clone/JSON. Fine for hundreds or a few thousand rows, not for 50k. QuickJS is much slower than V8. Big data belongs in server queries.

---

# Part 3: Library facts this design depends on

Verified from docs and source on 2026-12-03/04.

- json-render: `github.com/vercel-labs/json-render` @ `877b09d`, `@json-render/core` 0.23.2
- AI SDK: `github.com/vercel/ai` @ `67f696f`, `@ai-sdk/code-mode` 2.0.0, `@ai-sdk/mcp` 2.0.110

Re-check these when upgrading. Both projects move fast, and code mode is experimental.

## 3.1 AI SDK code mode (`@ai-sdk/code-mode`)

Docs: https://ai-sdk.dev/docs/ai-sdk-core/code-mode (`.md` variant available). Source: `packages/code-mode/src/`.

- `experimental_codeModeTool({ executionPolicy, toolDiscovery })`: an AI SDK tool. Route tools through it with `experimental_toolCallers: { toolName: ['code_mode'] }` (add `DIRECT_TOOL_CALL` to also expose a tool directly).
- **`experimental_runCodeMode({ js, tools, options, toolExecutionOptions })`** runs a program directly with no model involved, with the same sandbox and limits. **This is what makes "no LLM at runtime" possible.** `RunCodeModeInput` has no parameter field → inject params as a source prelude (`types.ts:243`).
- Sandbox: fresh QuickJS context per invocation, via the `run` package. No `process`/`require`/fs/`fetch`/WebCrypto/`eval`. Tools are exposed as the global `tools` object. Top-level `await`/`return`. TypeScript is type-stripped only (no type checking). Every tool call must be awaited. Inputs and outputs cross the boundary as JSON.
- Tool inputs are validated against `inputSchema` before `execute`. TypeScript signatures shown to the model come from input/output schemas (`tool-prompt.ts`); a missing output schema shows as `unknown`.
- Default limits (`run-code-mode.ts`): timeout 30 s, CPU 10 s, memory 64 MB, stack 2 MB, source 256 KB, result 1 MB, console output 64 KB, tool input 1 MB, tool output 4 MB, 256 tool calls total, 32 tool calls in flight. All configurable via `executionPolicy`. The docs example uses `maxBridgeRequests: 100`. `experimental_setMaxWorkers(n)` caps workers process-wide (default chosen from available memory, max 32).
- Requires **Node.js ≥ 22**. Not available in browser/edge runtimes.
- Approvals: the docs say nested tool calls can't trigger AI SDK tool approval (they are rejected). Source on `main` already contains an approval system (`approval.ts`, `approval.mode === 'interrupt'` or `onApprovalRequired` in `tool-invocation.ts`) with signed continuations. Undocumented, so treat it as unstable. Not needed for this design.

## 3.2 AI SDK MCP client (`@ai-sdk/mcp`)

Source: `packages/mcp/src/tool/`.

- `client.tools()` defaults to `schemas: 'automatic'`, which wraps each tool as a `dynamicTool` **without `outputSchema`**, and `execute` returns the **raw `CallToolResult`** (`mcp-client.ts:1384-1471`). Errors come back as results with `isError`, not thrown.
- Only with explicit `schemas: { name: { inputSchema, outputSchema } }` does it extract and validate `structuredContent` or JSON text (`extractStructuredContent`, `mcp-client.ts:1476-1525`).
- `createMCPToolDefinition` (`create-mcp-tools.ts:56`) copies MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) into the tool's `metadata`. It does **not** copy a server-declared `outputSchema`.
- → The adapter in §2.4 is required.

## 3.3 json-render

Docs index: https://json-render.dev/llms.txt (every page has a `.md` variant). Key pages: `/docs.md`, `/docs/specs.md`, `/docs/catalog.md`, `/docs/data-binding.md`, `/docs/computed-values.md`, `/docs/watchers.md`, `/docs/directives.md`, `/docs/ai-sdk.md`, `/docs/generation-modes.md`, `/docs/code-export.md`, `/docs/api/mcp.md`, `/docs/jev.md`.

- **Spec format** (React schema): flat `{ root, elements: { id: { type, props, children, slots?, visible?, on?, watch?, repeat? } }, state? }`. Streamed as JSONL RFC 6902 patches. Specs are explicitly meant to be storable ("Database" is a listed spec source).
- **Catalog:** `defineCatalog(schema, { components, actions, functions })` with Zod props; `catalog.prompt({ mode, customRules, directives })` generates the system prompt.
- **Expressions:** `$state`, `$item`, `$index`, `$bindState`, `$bindItem`, `$cond/$then/$else`, `$template`, `$computed` (registered functions). Custom `$`-directives via `defineDirective`; `@json-render/directives` ships `$format`, `$math`, `$concat`, `$count`, `$truncate`, `$pluralize`, `$join`.
- **`$computed` and directives are synchronous** (`core/src/props.ts:53`, `ComputedFunction = (args) => unknown`; called at `:265`; directive `resolve` returns `unknown`). → Constraint for Layer 5.
- **Actions** (`core/src/actions.ts`): `ActionBinding = { action, params, confirm?, onSuccess?, onError?, preventDefault? }`. `onSuccess`: `{navigate} | {set} | {action, params}`. `onError`: `{set} (with "$error.message") | {action}`. **Handler return values are discarded** (`executeAction`, `actions.ts:205-244`) → handlers write to state themselves.
- **Built-in actions** (`react/src/contexts/actions.tsx:161-280`): `setState`, `pushState` (with `clearStatePath`), `removeState`, `push`/`pop` (screen stack in `/currentScreen`, `/navStack`), `validateForm` (writes `{valid, errors}` to `/formValidation` by default). Custom handlers can require confirmation.
- **Watchers:** `watch: { "/path": ActionBinding | ActionBinding[] }`. Fire on value change (reference `===`), not on initial render; run in sequence.
- **No built-in "on load"/data-source/polling concept.** The official `examples/dashboard` stores generated specs in a `widgets` table (`lib/db/schema.ts`) and replays them without an LLM (closest prior art for the UI half). Its data comes from hand-written action handlers calling `/api/v1/*`. On mount it runs an ad-hoc `initialActions` field from the spec, or guesses data-loading actions from button names (`components/widget.tsx:225-281`). Our `load` bindings replace that.
- **Validation/tooling:** `validateSpec` (core). `@json-render/codegen` has `traverseSpec`, `collectUsedComponents`, `collectStatePaths`, `collectActions`.
- **External store:** `StateProvider store={createStateStore(...)}` lets the host write state from outside React (load results, client-script outputs). Adapters exist for Redux/Zustand/Jotai/XState.
- **AI SDK integration:** `useUIStream` (standalone), `pipeJsonRender` + `useJsonRenderMessage` (inline/chat).
- **Related prior art in the repo:** `examples/harness-chat` (AI SDK `HarnessAgent` emitting json-render reports), `@json-render/mcp` (json-render specs as MCP Apps in sandboxed iframes inside Claude/ChatGPT/etc.), Jev (`experimental_composeSpec`: a decision model choosing among prepared candidate elements instead of free generation).
- Pre-1.0 and fast-moving: pin exact versions and store `schemaVersion` in manifests.

---

# Part 4: Risks, open questions, next steps

## 4.1 Known risks (and planned mitigations)

| Risk                                                                                   | Mitigation                                                                                              |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| MCP results untyped (`unknown`) → model guesses shapes                                 | Explore-then-commit build loop; adapter (§2.4); recorded `returns`                                      |
| Upstream drift: MCP tool renamed or output shape changed → stored code breaks silently | `toolSnapshot` hashes; check every result against `returns`; surface "repair" (LLM edit)                |
| Spec/function wiring mismatch                                                          | `validateApp` static + dynamic checks before publish                                                    |
| Credential misuse in shared apps                                                       | Run with the viewer's credentials; capability approval at publish; read-only tools for queries/triggers |
| Rate limits / cost per view (N functions × M MCP calls)                                | Server cache with TTL; sensible `refreshSec`; aggregate in source queries                               |
| Sandbox compute limits                                                                 | `db_query` filter language; push aggregation to PromQL/GitHub search etc.                               |
| Catalog too limited → model fights the UI                                              | Rich generic components with built-in interactivity; `VegaChart` for arbitrary charts                   |
| Logic split across client/server confuses the model (L5)                               | Strict capabilities per runtime; validation fails loudly                                                |
| Watch/script cycles (L5)                                                               | Static cycle check + runtime depth limit                                                                |
| Library churn (experimental APIs, pre-1.0)                                             | Pin exact versions; `schemaVersion`; re-check Part 3 facts on upgrade                                   |

## 4.2 Open questions

- Should catalog actions be a **single generic `call`** (current proposal; own validation in `validateApp`) or a **per-app generated catalog** with one json-render action per function (reuses json-render's param validation and prompt generation, but the catalog must be rebuilt per app)?
- How are `returns` schemas produced: inferred from the test output, model-authored, or both (inferred, then edited by the model)? Strictness: exact vs. "required fields only".
- Multi-user and sharing semantics: per-user collections vs. shared collections with row-level rules. Who may edit or publish.
- Where the builder runs: a dedicated builder UI (standalone mode) vs. inside a chat (inline mode + live preview).
- How does repair work in practice: automatic background attempt vs. user-initiated? Show a diff of the manifest?
- Do triggers need their own budget/quotas per app?
- Is QuickJS-WASM (sync `$computed`) worth adding, or is the derived-state pattern enough?

## 4.3 Suggested build order

1. **Spike A: core (L1).** GitHub PR dashboard: MCP adapter, `defineFunction` with test run, `load` bindings, `runCodeMode` endpoint with cache, json-render host with initial load and refresh. Measure: how often the model gets `returns` + bindings right first time; how good `validateApp` is at catching wiring errors.
2. **Spike B: reactive params (L2).** Time-range select driving the load args.
3. **Spike C: storage (L3).** Todo/feedback tracker using only auto-CRUD, then one custom function mixing GitHub data with a collection. Validates automatic invalidation.
4. **Spike D: triggers (L4).** Daily snapshot → history chart.
5. **Spike E: client scripts (L5).** Search-as-you-type over loaded rows via the derived-state pattern in a sandboxed iframe.

---

# Appendix A: Worked examples

## A.1 Query function: closed PRs this week (GitHub MCP)

Tool names are illustrative; use the real names from the connected server.

```js
// prelude injected by host: const params = {...}; const ctx = {...};
const prs = await tools.github_list_pull_requests({
  owner: params.owner,
  repo: params.repo,
  state: "closed",
  per_page: 100,
}); // adapter has already unwrapped JSON
const since = Date.now() - 7 * 864e5;
const closed = prs.filter((p) => Date.parse(p.closed_at) > since);
const merged = closed.filter((p) => p.merged_at);
const hours = merged
  .map((p) => (Date.parse(p.merged_at) - Date.parse(p.created_at)) / 36e5)
  .sort((a, b) => a - b);
return {
  closedThisWeek: closed.length,
  mergedThisWeek: merged.length,
  medianHoursToMerge: hours.length ? hours[Math.floor(hours.length / 2)] : null,
  recent: closed.slice(0, 10).map((p) => ({
    title: p.title,
    author: p.user.login,
    url: p.html_url,
    merged: !!p.merged_at,
  })),
};
```

Manifest fragment:

```json
{
  "functions": {
    "prStats": {
      "kind": "query",
      "code": "…as above…",
      "params": {
        "type": "object",
        "properties": { "owner": { "type": "string" }, "repo": { "type": "string" } },
        "required": ["owner", "repo"]
      },
      "returns": {
        "type": "object",
        "required": ["closedThisWeek", "mergedThisWeek", "recent"],
        "properties": { "...": {} }
      },
      "capabilities": ["mcp:github:list_pull_requests"],
      "cacheTtlSec": 300
    }
  },
  "ui": {
    "load": [
      {
        "fn": "prStats",
        "args": { "owner": "acme", "repo": { "$state": "/ui/repo" } },
        "into": "/data/prStats",
        "refreshSec": 300
      }
    ],
    "spec": {
      "root": "page",
      "state": { "ui": { "repo": "web" } },
      "elements": {
        "page": {
          "type": "Stack",
          "props": { "direction": "vertical", "gap": "md" },
          "children": ["repo", "tiles", "table"]
        },
        "repo": {
          "type": "Select",
          "props": {
            "label": "Repo",
            "value": { "$bindState": "/ui/repo" },
            "options": ["web", "api"]
          }
        },
        "tiles": {
          "type": "Grid",
          "props": { "columns": 3 },
          "children": ["closed", "merged", "median"]
        },
        "closed": {
          "type": "Metric",
          "props": { "label": "Closed (7d)", "value": { "$state": "/data/prStats/closedThisWeek" } }
        },
        "merged": {
          "type": "Metric",
          "props": { "label": "Merged (7d)", "value": { "$state": "/data/prStats/mergedThisWeek" } }
        },
        "median": {
          "type": "Metric",
          "props": {
            "label": "Median h to merge",
            "value": {
              "$format": "number",
              "value": { "$state": "/data/prStats/medianHoursToMerge" }
            }
          }
        },
        "table": {
          "type": "DataTable",
          "props": {
            "data": { "$state": "/data/prStats/recent" },
            "columns": [
              { "key": "title", "label": "Title" },
              { "key": "author", "label": "Author" }
            ]
          }
        }
      }
    }
  }
}
```

Changing the Select writes `/ui/repo`. The host sees that `prStats`'s args reference it and re-runs the load (Layer 2).

## A.2 CRUD fragment: feedback tracker

```json
{
  "collections": {
    "feedback": {
      "scope": "app",
      "schema": {
        "type": "object",
        "required": ["title", "status"],
        "properties": {
          "title": { "type": "string" },
          "status": { "enum": ["new", "triaged", "done"] },
          "owner": { "type": "string" }
        }
      },
      "indexes": ["status"]
    }
  },
  "ui": {
    "load": [
      {
        "fn": "feedback.list",
        "args": { "where": { "status": { "$state": "/ui/statusFilter" } } },
        "into": "/data/feedback"
      }
    ]
  }
}
```

Add button:

```json
{
  "type": "Button",
  "props": { "label": "Add" },
  "on": {
    "press": {
      "action": "call",
      "params": {
        "fn": "feedback.create",
        "args": { "doc": { "title": { "$state": "/ui/form/title" }, "status": "new" } }
      },
      "onSuccess": { "set": { "/ui/form/title": "" } },
      "onError": { "set": { "/error/form": "$error.message" } }
    }
  }
}
```

`feedback.create` writes `feedback` → the host re-runs `feedback.list` automatically.

## A.3 Cross-source function: link issues to feedback

```js
const items = await tools.db_query({ collection: "feedback", where: { status: "triaged" } });
const issues = await Promise.all(
  items.map((i) => tools.github_search_issues({ q: `repo:${params.repo} "${i.title}" in:title` })),
);
return items.map((i, k) => ({ ...i, linkedIssue: issues[k].items?.[0]?.html_url ?? null }));
```

Capabilities: `["db:feedback:read", "mcp:github:search_issues"]`.

---

# Appendix B: Decision log (from the design conversation)

1. **json-render for UI, code mode for backend logic.** Both produce storable data; both can be replayed without an LLM (`runCodeMode`, stored specs).
2. **The saved-dashboard layer is ours to build.** Neither library has persistent "queries + bindings". json-render has no on-load/data-source concept.
3. **Explore-then-commit** build loop because MCP outputs are untyped via `@ai-sdk/mcp`.
4. **Viewer's credentials, read-only tools for queries, capability approval at publish.**
5. **Generalize from dashboards to apps** with one manifest built from a few primitives: collections, functions (query/mutation), UI + loads, triggers. The DB is "just another tool" next to MCP tools.
6. **Auto-CRUD per collection**, so model-written code is only for real logic.
7. **One generic `call` action** + **automatic invalidation** from runtime read/write tracking.
8. **Triggers** give dashboards history that MCP sources lack.
9. **Client scripts compute but never render.** Catalog stays the only renderer. Derived-state pattern by default because `$computed` is synchronous; sandboxed iframe (opaque origin + CSP) or QuickJS-WASM.
10. **Richer visuals through declarative components** (e.g. Vega-Lite), never a render escape hatch.
