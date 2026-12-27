import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { checkName } from "../secrets/store.ts";
import { withLock, writeAtomic } from "../secrets/document.ts";

/**
 * Connections (epic #104, #129): outside services the hub reaches as an MCP client. "Connection"
 * is the word people see; "MCP server" only where an expert pastes an address.
 *
 * The connections file, `connections.json` in the config dir, holds what the owner set up: how
 * to reach each one, which secrets it needs (by name: the values live in the secret store, ADR
 * 0013), and the approval setting of each tool it has seen (`runs` or `asks`). No secret value is
 * ever in it. The hub and the CLI both write it, read-change-replace under a lock file, so
 * neither loses the other's change.
 */
export const CONNECTIONS_FILE = "connections.json";
/**
 * The Home connections are kept apart (same lock, same shape): a hub from before them would call
 * a `connections.json` with one damaged, and lose the mail too when a release goes back.
 */
export const HOME_FILE = "home.json";

/** `mail`, `work-calendar`: lower case, digits and `-`, at most 32 characters. */
export const NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** Whether a tool runs without asking or asks the person first. */
export type ToolSetting = "runs" | "asks";

const Setting = z.enum(["runs", "asks"]);
const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const HeaderName = z.string().regex(/^[A-Za-z0-9-]+$/);
const SecretName = z.string().refine((s) => {
  try {
    checkName(s);
    return true;
  } catch {
    return false;
  }
}, "not a secret name");

/**
 * How a connection signs in. `none`; `secret` (a header or an environment variable taken from the
 * secret store by name); `oauth` (over HTTP only: `openshrimp connection login`, oauth/, #137).
 */
export const AUTH_KINDS = ["none", "secret", "oauth"] as const;
export type AuthKind = (typeof AUTH_KINDS)[number];

const Common = {
  auth: z.enum(AUTH_KINDS),
  /** Each tool the hub has seen, with its setting: frozen at first sight (see `settleTools`). */
  tools: z.record(z.string(), Setting).default({}),
  added: z.string(),
};

/** A pre-registered OAuth client's name: its id and secret are `mcp/<it>/client-id`, `…/client-secret`. */
export const CLIENT_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * How an `oauth` connection signs in (#137, oauth/). Which client: a **pre-registered** one
 * (`client`, its id and secret in the secret store by name), else a **client ID metadata
 * document** (`clientMetadataUrl`, where the server supports one), else **dynamic registration**
 * (where the server offers it). `scopes`: what it asks for (else the hub's defaults for a server
 * it knows, else what the server names).
 */
const OAuthSettings = z.strictObject({
  client: z.string().regex(CLIENT_NAME).optional(),
  clientMetadataUrl: z.url({ protocol: /^https$/ }).optional(),
  scopes: z.array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]+$/)).optional(),
});
export type OAuthSettings = z.infer<typeof OAuthSettings>;

const Http = z.strictObject({
  transport: z.literal("http"),
  url: z.url({ protocol: /^https?$/ }),
  /** Header name → the secret holding its value; `bearer`: sent as `Authorization: Bearer …`. */
  headers: z.record(HeaderName, SecretName).default({}),
  bearer: SecretName.optional(),
  oauth: OAuthSettings.optional(),
  ...Common,
});

const Stdio = z.strictObject({
  transport: z.literal("stdio"),
  /** The program (an absolute path, resolved when it was added) and its arguments: no shell. */
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  /**
   * The process's whole environment besides `PATH`: a fixed value, `null` for the hub's own
   * value of that name (passed through), or `{secret}` from the secret store.
   */
  env: z
    .record(EnvName, z.union([z.string(), z.null(), z.strictObject({ secret: SecretName })]))
    .default({}),
  ...Common,
});

/** One source of the Home plugin's entities (home/plugin.ts): in the hub, no MCP server. */
const Home = z.strictObject({
  transport: z.literal("home"),
  /** Which adapter reaches it. */
  provider: z.string().regex(NAME),
  /** New each time the source is added: no grant outlives it (`mintId`). */
  source: z.string().regex(/^[0-9a-f]{32}$/),
  /** The provider's own settings, never a secret; `secrets`: its key → the secret holding it. */
  settings: z.record(z.string(), z.json()).default({}),
  secrets: z.record(z.string(), SecretName).default({}),
  ...Common,
  auth: z.literal("none"),
});

export const ConnectionSchema = z.discriminatedUnion("transport", [Http, Stdio, Home]);
export type Connection = z.infer<typeof ConnectionSchema>;
export type HttpConnection = z.infer<typeof Http>;
export type StdioConnection = z.infer<typeof Stdio>;
export type HomeConnection = z.infer<typeof Home>;
/** The connections that are MCP servers. */
export type McpConnection = HttpConnection | StdioConnection;

const fileOf = <T extends z.ZodType>(connection: T) =>
  z.strictObject({
    version: z.literal(1),
    connections: z.record(z.string().regex(NAME), connection),
  });
const McpFile = fileOf(z.discriminatedUnion("transport", [Http, Stdio]));
const HomeFile = fileOf(Home);
/** Every connection, of both files. */
export interface ConnectionsFile {
  version: 1;
  connections: Record<string, Connection>;
}

export class ConnectionsError extends Error {
  override name = "ConnectionsError";
}

export const connectionsFile = (configDir: string) => join(configDir, CONNECTIONS_FILE);
const homeFile = (configDir: string) => join(configDir, HOME_FILE);

/** Read both files; an empty set when there are none. A damaged one throws. */
export function readConnections(configDir: string): ConnectionsFile {
  const home = readOne(homeFile(configDir), HomeFile).connections;
  const mcp = readOne(connectionsFile(configDir), McpFile).connections;
  // One name in both: an older hub, which sees no Home connection, added the other since.
  return { version: 1, connections: { ...home, ...mcp } };
}

function readOne<T extends typeof McpFile | typeof HomeFile>(file: string, schema: T): z.infer<T> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return { version: 1, connections: {} } as z.infer<T>;
    throw new ConnectionsError(`can't read ${file}: ${(e as NodeJS.ErrnoException).code}`);
  }
  try {
    return schema.parse(JSON.parse(text)) as z.infer<T>;
  } catch (e) {
    const why = e instanceof z.ZodError ? z.prettifyError(e).split("\n")[0] : "not JSON";
    throw new ConnectionsError(`${file} is damaged (${why}); fix or remove it`);
  }
}

/**
 * Which version of the file is there ("none": no file), for a hub that picks up the CLI's
 * changes. Not the modification time alone: it moves in the kernel's coarse ticks (1 to 10 ms),
 * so two writes within one tick share it; the size and the inode (the CLI replaces the file)
 * tell those apart too (as the device file's watch does).
 */
export function connectionsStamp(configDir: string): string {
  return [connectionsFile(configDir), homeFile(configDir)].map(stampOf).join(" ");
}

function stampOf(file: string): string {
  if (!existsSync(file)) return "none";
  const s = statSync(file);
  return `${s.mtimeMs}:${s.size}:${s.ino}`;
}

/** Read, change and replace the file under its lock (mode 0600). `fn` may throw to change nothing. */
export async function updateConnections<T>(
  configDir: string,
  fn: (file: ConnectionsFile) => T,
): Promise<T> {
  const file = connectionsFile(configDir);
  return withLock(file, async () => {
    const doc = readConnections(configDir);
    const out = fn(doc);
    const of = (home: boolean) => ({
      version: 1,
      connections: Object.fromEntries(
        Object.entries(doc.connections).filter(([, c]) => (c.transport === "home") === home),
      ),
    });
    writeAtomic(file, `${JSON.stringify(of(false), null, 2)}\n`);
    const home = homeFile(configDir);
    if (existsSync(home) || Object.keys(of(true).connections).length)
      writeAtomic(home, `${JSON.stringify(of(true), null, 2)}\n`);
    return out;
  });
}

export function checkFree(f: ConnectionsFile, name: string) {
  if (f.connections[name])
    throw new ConnectionsError(
      `there is a connection "${name}" already (openshrimp connection remove ${name} first)`,
    );
}

export function checkConnectionName(name: string): string {
  if (!NAME.test(name))
    throw new ConnectionsError(
      `not a connection name: "${name.slice(0, 40)}" (lower case letters, digits and "-", starting with a letter, at most 32)`,
    );
  return name;
}

/** Where an `oauth` connection's sign-in (its tokens) is kept: one value per connection. */
export const oauthSecret = (name: string) => `mcp/${name}/oauth`;
/** A pre-registered client's id and secret, by the client's name. */
export const clientSecrets = (client: string) => ({
  id: `mcp/${client}/client-id`,
  secret: `mcp/${client}/client-secret`,
});

/** The secret names a connection needs (for `connection list` and the missing-secret error). */
export function secretsOf(c: Connection): string[] {
  if (c.transport === "http") {
    const client = c.auth === "oauth" && c.oauth?.client ? clientSecrets(c.oauth.client) : null;
    return [
      ...(c.bearer ? [c.bearer] : []),
      ...Object.values(c.headers),
      ...(client ? [client.id, client.secret] : []),
    ];
  }
  if (c.transport === "home") return Object.values(c.secrets);
  return Object.values(c.env).flatMap((v) => (v && typeof v === "object" ? [v.secret] : []));
}

/** Where it is, for people: the address, the program and its arguments, or the Home provider. */
export function describeTarget(c: Connection): string {
  if (c.transport === "home") return c.provider;
  return c.transport === "http" ? c.url : [c.command, ...c.args].join(" ");
}
