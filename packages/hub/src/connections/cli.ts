import { isAbsolute, resolve } from "node:path";
import {
  openSecretStore,
  SecretError,
  type OpenOptions,
  type SecretStore,
} from "../secrets/index.ts";
import { checkName } from "../secrets/store.ts";
import { ConnectionProblem } from "./client.ts";
import { Connections } from "./proxy.ts";
import {
  checkConnectionName,
  ConnectionSchema,
  ConnectionsError,
  describeTarget,
  readConnections,
  secretsOf,
  updateConnections,
  type Connection,
  type ToolSetting,
} from "./store.ts";
import { KIND_WORDS, kindOf, readTools, removeTools, settingOf, type ToolInfo } from "./tools.ts";

/**
 * `openshrimp connection …` (#129): set up the outside services the hub connects to. Run on the
 * hub's machine by its owner: a change here needs no second approval (the person at the hub's
 * shell is the owner). A running hub picks up the file before its next use.
 */
export const CONNECTION_HELP = `  connection add <name> --url <url> [--bearer <secret>] [--secret-header <Header>=<secret>]
  connection add <name> --command <program> [--env NAME[=value]] [--secret-env NAME=<secret>] [-- <args>]
                                 Connect an outside service (an MCP server): over HTTP, or a program
                                 the hub runs (no shell; its environment is PATH and what --env and
                                 --secret-env declare). Secrets by name from the secret store
  connection list                The connections, their secrets and tools
  connection tools <name>        Fetch a connection's tools: read or changes things, runs or asks
  connection allow <name> <tool> Let the brain use a tool without asking
  connection ask <name> <tool>   Make a tool ask on the shrimp first (the default for changes)
  connection remove <name>       Remove a connection (its secrets stay)
`;
export const CONNECTION_USAGE =
  "usage: openshrimp connection add <name> --url <url> | --command <program> … | list | tools <name> | allow|ask <name> <tool> | remove <name>";

export interface ConnectionCliOptions extends OpenOptions {
  dataDir: string;
  out(line: string): void;
  err(line: string): void;
  url?: string;
  command?: string;
  bearer?: string;
  secretHeader?: string[];
  envVars?: string[];
  secretEnv?: string[];
  /** The program's arguments (after `--`). */
  rest?: string[];
  /** Tests: the secret store instead of opening one. */
  secrets?: SecretStore | null;
  /** Tests: where a program name is looked up (default `Bun.which`). */
  which?: (cmd: string) => string | null;
  version?: string;
}

/** `openshrimp connection …`; null: not a connection command (the caller prints the usage). */
export async function connectionCommand(
  action: string | undefined,
  args: string[],
  o: ConnectionCliOptions,
): Promise<number | null> {
  try {
    return await run(action, args, o);
  } catch (e) {
    if (!(e instanceof ConnectionsError) && !(e instanceof SecretError)) throw e;
    o.err(`openshrimp: ${e.message}`);
    return 1;
  }
}

async function run(
  action: string | undefined,
  args: string[],
  o: ConnectionCliOptions,
): Promise<number | null> {
  if (action === "add" && args.length === 1) return add(checkConnectionName(args[0]!), o);
  if (action === "list" && args.length === 0) return list(o);
  if (action === "remove" && args.length === 1) {
    const name = args[0]!;
    const gone = await updateConnections(o.configDir, (f) => {
      const c = f.connections[name];
      delete f.connections[name];
      return c;
    });
    if (!gone) {
      o.err(`openshrimp: no connection "${name}"`);
      return 1;
    }
    removeTools(o.dataDir, name);
    o.out(`Removed "${name}".`);
    const secrets = secretsOf(gone);
    if (secrets.length)
      o.out(`Its secrets stay in the store: openshrimp secret remove ${secrets.join(" | ")}`);
    return 0;
  }
  if (action === "tools" && args.length === 1) return tools(args[0]!, o);
  if ((action === "allow" || action === "ask") && args.length === 2)
    return setTool(args[0]!, args[1]!, action === "allow" ? "runs" : "asks", o);
  return null;
}

/** `NAME=value` → [NAME, value]; `NAME` alone → [NAME, null]. */
function pair(raw: string, flag: string, needValue: boolean): [string, string | null] {
  const i = raw.indexOf("=");
  if (i < 0) {
    if (needValue) throw new ConnectionsError(`${flag} ${raw}: expected NAME=<secret name>`);
    return [raw, null];
  }
  return [raw.slice(0, i), raw.slice(i + 1)];
}

async function add(name: string, o: ConnectionCliOptions): Promise<number> {
  if (Boolean(o.url) === Boolean(o.command))
    throw new ConnectionsError(
      "connection add needs --url <url> or --command <program> (one of them)",
    );
  const added = new Date().toISOString();
  let conn: Connection;
  if (o.url) {
    if (o.envVars?.length || o.secretEnv?.length || o.rest?.length)
      throw new ConnectionsError("--env, --secret-env and program arguments are for --command");
    const headers: Record<string, string> = {};
    for (const h of o.secretHeader ?? []) {
      const [k, v] = pair(h, "--secret-header", true);
      headers[k] = checkName(v!);
    }
    const bearer = o.bearer ? checkName(o.bearer) : undefined;
    conn = {
      transport: "http",
      url: o.url,
      headers,
      ...(bearer ? { bearer } : {}),
      auth: bearer || Object.keys(headers).length ? "secret" : "none",
      tools: {},
      added,
    };
  } else {
    if (o.bearer || o.secretHeader?.length)
      throw new ConnectionsError("--bearer and --secret-header are for --url");
    const program = o.command!;
    const found = isAbsolute(program)
      ? program
      : program.includes("/")
        ? resolve(program)
        : (o.which ?? Bun.which)(program);
    if (!found)
      throw new ConnectionsError(`no program "${program}" on the PATH: give its full path`);
    const env: Record<string, string | null | { secret: string }> = {};
    for (const e of o.envVars ?? []) {
      const [k, v] = pair(e, "--env", false);
      env[k] = v;
    }
    for (const e of o.secretEnv ?? []) {
      const [k, v] = pair(e, "--secret-env", true);
      env[k] = { secret: checkName(v!) };
    }
    conn = {
      transport: "stdio",
      command: found,
      args: o.rest ?? [],
      env,
      auth: o.secretEnv?.length ? "secret" : "none",
      tools: {},
      added,
    };
  }
  await updateConnections(o.configDir, (f) => {
    if (f.connections[name])
      throw new ConnectionsError(
        `there is a connection "${name}" already (openshrimp connection remove ${name} first)`,
      );
    // Checked against the file's schema before it is written (a bad URL, a bad env name).
    const r = ConnectionSchema.safeParse(conn);
    if (!r.success)
      throw new ConnectionsError(
        r.error.issues.map((i) => `${i.path.join(".") || "connection"}: ${i.message}`).join("; "),
      );
    f.connections[name] = r.data;
  });
  o.out(`Added "${name}" (${conn.transport}: ${describeTarget(conn)}).`);
  return fetchAndPrint(name, o, true);
}

async function secretStore(o: ConnectionCliOptions): Promise<SecretStore | null> {
  if (o.secrets !== undefined) return o.secrets;
  try {
    return (await openSecretStore(o)).store;
  } catch {
    return null;
  }
}

async function fetchAndPrint(
  name: string,
  o: ConnectionCliOptions,
  adding: boolean,
): Promise<number> {
  const conns = new Connections({
    configDir: o.configDir,
    dataDir: o.dataDir,
    secrets: await secretStore(o),
    version: o.version,
  });
  let tools: ToolInfo[];
  try {
    tools = await conns.tools(name, true);
  } catch (e) {
    const why = e instanceof ConnectionProblem ? `${e.problem} (${e.fix})` : (e as Error).message;
    if (adding) {
      o.out(`Its tools could not be read yet: ${why}.`);
      o.out(`Fix that, then: openshrimp connection tools ${name}`);
      return 0;
    }
    o.err(`openshrimp: ${name}: ${why}`);
    const kept = readTools(o.dataDir, name);
    if (kept) {
      o.out(`The tools as last read (${new Date(kept.fetched).toISOString().slice(0, 16)}):`);
      printTools(name, kept.tools, o);
    }
    return 1;
  } finally {
    await conns.stop();
  }
  printTools(name, tools, o);
  o.out(
    `Reading runs; changing things asks on the shrimp first. Change one: openshrimp connection allow|ask ${name} <tool>`,
  );
  return 0;
}

function printTools(name: string, tools: readonly ToolInfo[], o: ConnectionCliOptions) {
  const conn = readConnections(o.configDir).connections[name];
  const w = Math.max(4, ...tools.map((t) => t.name.length));
  o.out(`${tools.length} tool${tools.length === 1 ? "" : "s"}:`);
  for (const t of tools)
    o.out(
      `  ${t.name.padEnd(w)}  ${KIND_WORDS[kindOf(t)].padEnd(14)}  ${conn ? settingOf(conn, t) : "?"}${t.description ? `  ${t.description.slice(0, 70)}` : ""}`,
    );
}

async function tools(name: string, o: ConnectionCliOptions): Promise<number> {
  if (!readConnections(o.configDir).connections[name]) {
    o.err(`openshrimp: no connection "${name}"`);
    return 1;
  }
  return fetchAndPrint(name, o, false);
}

async function list(o: ConnectionCliOptions): Promise<number> {
  const all = readConnections(o.configDir).connections;
  const names = Object.keys(all).sort();
  if (!names.length) {
    o.out(
      "No connections. Add one: openshrimp connection add <name> --url <url> | --command <program>",
    );
    return 0;
  }
  const needs = names.some((n) => secretsOf(all[n]!).length);
  const store = needs ? await secretStore(o) : null;
  const held = store ? new Set(await store.list()) : null;
  for (const n of names) {
    const c = all[n]!;
    o.out(
      `${n}  ${c.transport}  ${describeTarget(c)}${c.auth === "oauth" ? "  (OAuth: not built yet)" : ""}`,
    );
    const secrets = secretsOf(c);
    if (secrets.length)
      o.out(
        `  secrets  ${secrets.map((s) => `${s} (${held ? (held.has(s) ? "set" : "MISSING") : "store unavailable"})`).join(", ")}`,
      );
    const kept = readTools(o.dataDir, n);
    const settings = Object.values(c.tools);
    const runs = settings.filter((s) => s === "runs").length;
    o.out(
      kept
        ? `  tools    ${kept.tools.length} (${runs} run, ${settings.length - runs} ask), read ${new Date(kept.fetched).toISOString().slice(0, 16).replace("T", " ")} UTC`
        : `  tools    not read yet (openshrimp connection tools ${n})`,
    );
    if (kept?.problem && kept.problem.at > kept.fetched)
      o.out(
        `  problem  ${kept.problem.text} (${new Date(kept.problem.at).toISOString().slice(0, 16).replace("T", " ")} UTC)`,
      );
  }
  return 0;
}

async function setTool(
  name: string,
  tool: string,
  to: ToolSetting,
  o: ConnectionCliOptions,
): Promise<number> {
  const kept = readTools(o.dataDir, name)?.tools ?? [];
  const info = kept.find((t) => t.name === tool);
  const was = await updateConnections(o.configDir, (f) => {
    const c = f.connections[name];
    if (!c) throw new ConnectionsError(`no connection "${name}"`);
    if (!(tool in c.tools) && !info)
      throw new ConnectionsError(
        `${name} has no tool "${tool}" (known: ${Object.keys(c.tools).join(", ") || "none: openshrimp connection tools " + name})`,
      );
    const before = c.tools[tool] ?? (info ? settingOf(c, info) : "asks");
    c.tools[tool] = to;
    return before;
  });
  const label = `${name}/${tool}`;
  if (was === to) {
    o.out(`${label} ${to === "runs" ? "runs without asking" : "asks first"} already.`);
    return 0;
  }
  o.out(
    to === "runs"
      ? `Done: ${label} runs without asking from now on.${info && kindOf(info) === "changes" ? " It changes things: the brain may now do that without asking you." : ""}`
      : `Done: ${label} asks on the shrimp first from now on.`,
  );
  return 0;
}
