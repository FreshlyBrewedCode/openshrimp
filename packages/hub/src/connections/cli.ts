import { isAbsolute, resolve } from "node:path";
import {
  openSecretStore,
  SecretError,
  type OpenOptions,
  type SecretStore,
} from "../secrets/index.ts";
import { newHomeAssistant } from "../home/home-assistant.ts";
import { HUE_PROVIDER, hueAdapter } from "../home/hue.ts";
import { addHue, forgetHueKey, HUE_HELP, listHue, shareHue } from "../home/hue-cli.ts";
import { checkName } from "../secrets/store.ts";
import { ConnectionProblem } from "./client.ts";
import { oneLine } from "./elicit.ts";
import { LOGIN_HELP, loginCommand, logoutCommand } from "./oauth/cli.ts";
import { readSignIn, stateOf, type SignInState } from "./oauth/signin.ts";
import { Connections } from "./proxy.ts";
import {
  checkConnectionName,
  checkFree,
  CLIENT_NAME,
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
  connection add <name> --url <url> --oauth-client <client> | --oauth [--scope <s>]…
  connection add <name> --command <program> [--env NAME[=value]] [--secret-env NAME=<secret>] [-- <args>]
                                 Connect an outside service (an MCP server): over HTTP, or a program
                                 the hub runs (no shell; its environment is PATH and what --env and
                                 --secret-env declare). Secrets by name from the secret store.
                                 --oauth-client: sign in with your registered OAuth client (its id
                                 and secret in mcp/<client>/client-id and …/client-secret);
                                 --oauth: with the registration the server offers. Then: login
  connection add <name> --home-assistant
                                 Link a Home Assistant: prints the code for the OpenShrimp
                                 integration there, once. connection remove revokes it
${HUE_HELP}  connection list                The connections, their secrets and tools
  connection tools <name>        Fetch a connection's tools: read or changes things, runs or asks
  connection allow <name> <tool> Let the brain use a tool without asking
  connection ask <name> <tool>   Make a tool ask on the shrimp first (the default for changes)
${LOGIN_HELP}  connection remove <name>       Remove a connection (its sign-in goes; other secrets stay)
`;
export const CONNECTION_USAGE =
  "usage: openshrimp connection add <name> --url <url> | --command <program> … | --home-assistant | --hue <address> | list | entities <name> | share <name> <id> [--control] | unshare <name> <id> | tools <name> | login|logout <name> | allow|ask <name> <tool> | remove <name>";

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
  /** OAuth (#137): `--oauth`, `--oauth-client <client>`, `--oauth-client-metadata <url>`, `--scope`. */
  oauth?: boolean;
  oauthClient?: string;
  oauthClientMetadata?: string;
  scopes?: string[];
  /** Link a Home Assistant (home/home-assistant.ts). */
  homeAssistant?: boolean;
  /** Connect the Hue bridge at this address (home/hue-cli.ts). */
  hue?: string;
  /** `share`: the light or plug may also be set. */
  control?: boolean;
  /** One line from the person at the terminal; null at the end of the input. */
  ask?: (question: string) => Promise<string | null>;
  /** Tests: how long to wait for the bridge's button, and between two tries. */
  huePair?: { waitMs: number; pauseMs: number };
  /** `login`: open no browser (print the address, take the pasted one). */
  noBrowser?: boolean;
  /** The running hub's port (`login`, `logout`, `remove` of a signed-in one). */
  port?: number;
  /** Tests: the login's prompt and browser. */
  login?: Pick<import("./oauth/cli.ts").LoginCliOptions, "ask" | "openBrowser" | "pollPauseMs">;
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
  if ((action === "login" || action === "logout") && args.length === 1) {
    const lo = {
      port: o.port ?? 7970,
      dataDir: o.dataDir,
      out: o.out,
      err: o.err,
      ...(o.scopes?.length ? { scopes: splitScopes(o.scopes) } : {}),
      ...(o.noBrowser ? { noBrowser: true } : {}),
      ...o.login,
    };
    const conn = readConnections(o.configDir).connections[args[0]!];
    if (!conn) {
      o.err(`openshrimp: no connection "${args[0]}"`);
      return 1;
    }
    if (action === "login" && conn.auth !== "oauth") {
      o.err(
        `openshrimp: ${args[0]} does not sign in with OAuth (add it again with --url … --oauth-client <client> or --oauth)`,
      );
      return 1;
    }
    return action === "login" ? loginCommand(args[0]!, lo) : logoutCommand(args[0]!, lo);
  }
  if (action === "remove" && args.length === 1) {
    const name = args[0]!;
    const before = readConnections(o.configDir).connections[name];
    // A signed-in connection signs out first (revoked where the server allows; the hub's API
    // when a hub runs, else here).
    if (before?.auth === "oauth") await signOutForRemove(name, o);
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
    if (gone.transport === "home" && gone.provider === HUE_PROVIDER) return forgetHueKey(gone, o);
    const secrets = secretsOf(gone);
    if (secrets.length)
      o.out(`Its secrets stay in the store: openshrimp secret remove ${secrets.join(" | ")}`);
    return 0;
  }
  // `lights`: its name from before there were plugs and sensors.
  if ((action === "entities" || action === "lights") && args.length === 1)
    return listHue(args[0]!, o);
  if ((action === "share" || action === "unshare") && args.length === 2) {
    const access = action === "unshare" ? null : o.control ? "control" : "read";
    return shareHue(args[0]!, args[1]!, access, o);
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

/** `--scope a --scope "b c"` → [a, b, c]. */
const splitScopes = (raw: readonly string[]) => raw.flatMap((s) => s.split(/\s+/)).filter(Boolean);

async function add(name: string, o: ConnectionCliOptions): Promise<number> {
  if (o.homeAssistant || o.hue !== undefined) {
    const { oauth, oauthClient, oauthClientMetadata } = o;
    if (
      (o.homeAssistant && o.hue !== undefined) ||
      [o.url, o.command, o.bearer, oauth, oauthClient, oauthClientMetadata].some(Boolean) ||
      [o.secretHeader, o.envVars, o.secretEnv, o.rest, o.scopes].some((l) => l?.length)
    )
      throw new ConnectionsError("--home-assistant and --hue take no other option");
    return o.homeAssistant ? addHomeAssistant(name, o) : addHue(name, o);
  }
  if (Boolean(o.url) === Boolean(o.command))
    throw new ConnectionsError(
      "connection add needs --url <url>, --command <program>, --home-assistant or --hue <address> (one of them)",
    );
  const added = new Date().toISOString();
  const oauth = Boolean(o.oauth || o.oauthClient || o.oauthClientMetadata);
  if (!oauth && o.scopes?.length)
    throw new ConnectionsError(
      "--scope is for a connection that signs in (--oauth-client, --oauth)",
    );
  let conn: Connection;
  if (o.url) {
    if (o.envVars?.length || o.secretEnv?.length || o.rest?.length)
      throw new ConnectionsError("--env, --secret-env and program arguments are for --command");
    if (oauth && (o.bearer || o.secretHeader?.length))
      throw new ConnectionsError("--bearer and --secret-header don't go with signing in (OAuth)");
    if (o.oauthClient && !CLIENT_NAME.test(o.oauthClient))
      throw new ConnectionsError(
        `not a client name: "${o.oauthClient.slice(0, 40)}" (lower case letters, digits and "-", e.g. google)`,
      );
    const headers: Record<string, string> = {};
    for (const h of o.secretHeader ?? []) {
      const [k, v] = pair(h, "--secret-header", true);
      headers[k] = checkName(v!);
    }
    const bearer = o.bearer ? checkName(o.bearer) : undefined;
    const scopes = o.scopes?.length ? splitScopes(o.scopes) : undefined;
    conn = {
      transport: "http",
      url: o.url,
      headers,
      ...(bearer ? { bearer } : {}),
      ...(oauth
        ? {
            oauth: {
              ...(o.oauthClient ? { client: o.oauthClient } : {}),
              ...(o.oauthClientMetadata ? { clientMetadataUrl: o.oauthClientMetadata } : {}),
              ...(scopes ? { scopes } : {}),
            },
          }
        : {}),
      auth: oauth ? "oauth" : bearer || Object.keys(headers).length ? "secret" : "none",
      tools: {},
      added,
    };
  } else {
    if (o.bearer || o.secretHeader?.length)
      throw new ConnectionsError("--bearer and --secret-header are for --url");
    if (oauth)
      throw new ConnectionsError(
        "signing in (OAuth) is for --url; a program gets its secret with --secret-env",
      );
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
    checkFree(f, name);
    // Checked against the file's schema before it is written (a bad URL, a bad env name).
    const r = ConnectionSchema.safeParse(conn);
    if (!r.success)
      throw new ConnectionsError(
        r.error.issues.map((i) => `${i.path.join(".") || "connection"}: ${i.message}`).join("; "),
      );
    f.connections[name] = r.data;
  });
  o.out(`Added "${name}" (${conn.transport}: ${describeTarget(conn)}).`);
  if (conn.auth === "oauth") {
    const client = conn.transport === "http" ? conn.oauth?.client : undefined;
    if (client) {
      const store = await secretStore(o);
      const held = store ? new Set(await store.list()) : new Set<string>();
      const missing = secretsOf(conn).filter((s) => !held.has(s));
      if (missing.length)
        o.out(
          `Keep the client's id and secret first: ${missing.map((m) => `openshrimp secret set ${m}`).join("; ")}`,
        );
    }
    o.out(`Then sign in: openshrimp connection login ${name}`);
  }
  return fetchAndPrint(name, o, true);
}

/** A Home Assistant links itself with this code; the hub keeps its hash only. */
async function addHomeAssistant(name: string, o: ConnectionCliOptions): Promise<number> {
  const { conn, code } = newHomeAssistant();
  await updateConnections(o.configDir, (f) => {
    checkFree(f, name);
    f.connections[name] = conn;
  });
  o.out(`Added "${name}" (Home Assistant). Its code, shown only now:`);
  o.out("");
  o.out(`  ${code}`);
  o.out("");
  o.out("In Home Assistant: Settings, Devices & services, Add integration, OpenShrimp.");
  o.out("Give it this code and the hub's address: https://… of your reverse proxy, or");
  o.out(
    `http://127.0.0.1:${o.port ?? 7970} when both run on this machine. Then choose what to share.`,
  );
  return 0;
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
    home: { [HUE_PROVIDER]: hueAdapter },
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
      `  ${oneLine(t.name).padEnd(w)}  ${KIND_WORDS[kindOf(t)].padEnd(14)}  ${conn ? settingOf(conn, t) : "?"}${t.description ? `  ${short(oneLine(t.description), 70)}` : ""}`,
    );
}

/** A server's text for one row of the table: at most `n` characters. */
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function tools(name: string, o: ConnectionCliOptions): Promise<number> {
  const conn = readConnections(o.configDir).connections[name];
  if (!conn) {
    o.err(`openshrimp: no connection "${name}"`);
    return 1;
  }
  if (conn.transport === "home" && conn.provider !== HUE_PROVIDER) return printHome(name, o);
  return fetchAndPrint(name, o, false);
}

/** What a Home Assistant shares: only the running hub reaches it, so as it last saw it. */
function printHome(name: string, o: ConnectionCliOptions): number {
  const kept = readTools(o.dataDir, name);
  if (!kept) {
    o.out(`${name}: nothing read yet. The running hub reads its tools when the assistant uses it.`);
    return 0;
  }
  o.out(
    `As the hub last saw them (${new Date(kept.fetched).toISOString().slice(0, 16).replace("T", " ")} UTC):`,
  );
  printTools(name, kept.tools, o);
  return 0;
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
  const needs = names.some((n) => secretsOf(all[n]!).length || all[n]!.auth === "oauth");
  const store = needs ? await secretStore(o) : null;
  const held = store ? new Set(await store.list()) : null;
  for (const n of names) {
    const c = all[n]!;
    o.out(`${n}  ${c.transport}  ${describeTarget(c)}`);
    if (c.auth === "oauth" && c.transport === "http") {
      const st = store ? stateOf(await readSignIn(store, n).catch(() => null)) : null;
      o.out(`  sign-in  ${signInLine(n, st, c.oauth?.client)}`);
    }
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

/** One line about a connection's sign-in, for `connection list`. */
export function signInLine(name: string, st: SignInState | null, client?: string): string {
  const via = client ? ` (client ${client})` : "";
  if (!st) return "unknown (the secret store is not available)";
  if (st.state === "not-signed-in")
    return `not signed in${via}: openshrimp connection login ${name}`;
  if (st.state === "sign-in-again")
    return `SIGN IN AGAIN: ${st.why} (${new Date(st.at).toISOString().slice(0, 16).replace("T", " ")} UTC): openshrimp connection login ${name}`;
  const until = st.expiresAt
    ? `, this token until ${new Date(st.expiresAt).toISOString().slice(11, 16)} UTC`
    : "";
  return `signed in${via}${until}${st.renews ? ", renews by itself" : ", can't renew: sign in again when it ends"}`;
}

async function signOutForRemove(name: string, o: ConnectionCliOptions) {
  const store = await secretStore(o);
  if (!store || !(await readSignIn(store, name).catch(() => null))) return;
  const lo = { port: o.port ?? 7970, dataDir: o.dataDir, out: o.out, err: o.err };
  // Through the running hub (it drops its copy too); without one, here.
  if ((await logoutCommand(name, { ...lo, err: () => {} })) === 0) return;
  const { SignIns } = await import("./oauth/index.ts");
  const r = await new SignIns({ secrets: store, dataDir: o.dataDir }).logout(name);
  o.out(
    r.revoked
      ? `Signed out of ${name} (revoked at the server).`
      : `Signed out of ${name} here; not revoked at the server (${r.why ?? "unknown"}).`,
  );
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
