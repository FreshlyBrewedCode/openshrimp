import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { loadRoles } from "./brain/roles.ts";
import { headlineSource } from "./headlines.ts";
import { ROLE_GRANTS, ROLES, type Role, type TokenStore } from "./tokens.ts";

/**
 * `openshrimp connect claude-code` / `disconnect claude-code`: the zero-editing setup for the
 * Claude Code integration (principle 8), every step an explicit, visible grant (principle 5).
 *
 * First the role (ADR 0006), asked or given with `--role`: the **shrimp assistant** (the token
 * gets the compose grant and Claude Code gets the MCP server) or **watched** (no grant, no MCP
 * server: the hooks report status, nothing more).
 *
 *   1. a token named `claude-code` with the role's grants (a new one each time; the old one is
 *      revoked)
 *   2. a client file `<config dir>/claude-code.env` (mode 0600) with the hub's URL and that
 *      token: what the plugin's hooks read, and what the MCP server's headers helper reads
 *   3. assistant: the hub's MCP server added to Claude Code at user scope, as `openshrimp`
 *      (watched: an entry from an earlier assistant setup is removed). The entry holds
 *      no secret: a one-line `headersHelper` reads the token from the client file whenever
 *      Claude Code connects, so revoking the token (or `disconnect`) cuts it off at once and the
 *      token is in exactly one file
 *   4. the plugin (hooks) installed from this repository's marketplace, user scope
 *
 * Claude Code is driven through its own CLI (`claude mcp …`, `claude plugin …`), never by
 * editing its files. `disconnect` undoes all four.
 */

export const INTEGRATION = "claude-code";
export const CLIENT_FILE = "claude-code.env";
export const MCP_NAME = "openshrimp";
export const PLUGIN_ID = "openshrimp@openshrimp";
export const MARKETPLACE = "openshrimp";
/** Where the marketplace comes from when this isn't running from a checkout of the repository. */
export const MARKETPLACE_REMOTE = "FreshlyBrewedCode/openshrimp";

export interface ClaudeCli {
  /** Run `claude <args>`; never throws. */
  run(args: string[]): { code: number; out: string };
}

/** The `claude` found on PATH, or null. */
export function findClaude(bin: string | null = Bun.which("claude")): ClaudeCli | null {
  if (!bin) return null;
  return {
    run(args) {
      try {
        const p = Bun.spawnSync([bin, ...args], { stdin: "ignore", timeout: 120_000 });
        return { code: p.exitCode ?? 1, out: `${p.stdout}${p.stderr}`.trim() };
      } catch (e) {
        return { code: 1, out: (e as Error).message };
      }
    },
  };
}

export const clientFilePath = (configDir: string) => join(configDir, CLIENT_FILE);

/** The client file: plain `key=value` lines, which the hook script reads without any parser. */
export function writeClientFile(
  configDir: string,
  url: string,
  token: string,
  opts: { headline?: boolean } = {},
): string {
  const file = clientFilePath(configDir);
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(
    tmp,
    `# Written by \`openshrimp connect claude-code\`; \`openshrimp disconnect claude-code\` removes it.\n` +
      `# The Claude Code hooks and the MCP entry read the hub's URL and token from here.\n` +
      `url=${url}\ntoken=${token}\n` +
      (opts.headline === false
        ? "# No headline: the session's title or prompt never leaves the session.\nheadline=off\n"
        : ""),
    { mode: 0o600 },
  );
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  return file;
}

/** Does the existing client file turn the headline off? */
export function headlineOff(configDir: string): boolean {
  try {
    return /^headline=off$/m.test(readFileSync(clientFilePath(configDir), "utf8"));
  } catch {
    return false;
  }
}

/**
 * The MCP entry for Claude Code: the hub's URL and a helper command that prints the
 * `Authorization` header from the client file (one `sed`, no secret in Claude Code's config).
 */
export function mcpEntry(url: string, clientFile: string): string {
  if (/['\n\r\\]/.test(clientFile))
    throw new Error(`the config dir path may not contain quotes or backslashes: ${clientFile}`);
  const helper = `sed -n 's/^token=\\(.*\\)$/{"Authorization":"Bearer \\1"}/p' '${clientFile}'`;
  return JSON.stringify({ type: "http", url: `${url}/mcp`, headersHelper: helper });
}

/** What `connect` says when it asks for the role, one line per choice. */
export const ROLE_QUESTION = `Which role does Claude Code get?
  assistant  the shrimp assistant: composes the screen (show, update, ask, dismiss, list); adds the MCP server
  watched    reports its status only (the hooks); no tools, nothing added to Claude's context`;

/** An answer to the role question (or `--role`): a role, its first letter, or null. */
export function parseRole(answer: string | null | undefined): Role | null {
  const a = answer?.trim().toLowerCase();
  if (!a) return null;
  return ROLES.find((r) => r === a || r[0] === a) ?? null;
}

export interface ConnectOptions {
  role: Role;
  configDir: string;
  /** True when the config dir is not the default one (the hooks then need OPENSHRIMP_CONFIG_DIR). */
  customConfigDir: boolean;
  port: number;
  tokens: TokenStore;
  claude: ClaudeCli | null;
  /** The marketplace to add: this checkout's root, or the GitHub repository. */
  marketplaceSource: string;
  mcp: boolean;
  plugin: boolean;
  /**
   * Whether the hooks send a headline (the session's title or the prompt's first line) and
   * Claude's questions. Undefined: as the existing client file says (default on).
   */
  headline?: boolean;
  /** What `probeHub` found on that port: a running hub, or null (start it). */
  running?: RunningHub | null;
  say: (line: string) => void;
}

export interface RunningHub {
  port: number;
  version: string;
}

/**
 * Is a hub already listening on 127.0.0.1:<port>? Asks `/health` (no token needed) and believes
 * only an answer that says it is the OpenShrimp hub. Anything else (refused, a timeout, another
 * server on the port) is null.
 */
export async function probeHub(port: number, timeoutMs = 1000): Promise<RunningHub | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { service?: unknown; version?: unknown };
    if (body.service !== "openshrimp-hub") return null;
    return { port, version: typeof body.version === "string" ? body.version : "?" };
  } catch {
    return null;
  }
}

const ok = "  ✔ ";
const bad = "  ✘ ";
const first = (out: string) =>
  out
    .split("\n")
    .find((l) => l.trim())
    ?.trim() ?? "no output";

/**
 * What of the prompt goes on to the hub's cheap model for the headline (#209), as `brain.json`
 * in this config dir says now: the hooks ask the hub at each prompt, so this follows the file.
 */
export function promptLine(configDir: string): string {
  const roles = loadRoles(configDir);
  const how = 'set "agentHeadlineSource" in brain.json: "prompt", "first-line" or "off"';
  if (!roles.ok)
    return `the prompt: brain.json is not readable, so only the headline goes (${how})`;
  const source = headlineSource(roles);
  const cheap = roles.roles.cheap;
  if (source === "off")
    return `the prompt: "off" in brain.json: not even its first line goes; a session's title still does (${how})`;
  if (!cheap || roles.agentHeadlines === false)
    return `the prompt: no cheap model writes headlines on this hub, so only the headline goes; with one, the whole prompt would (up to 8,000 characters, used for the headline and kept nowhere; ${how})`;
  // Where the text goes, by the cheap role's provider (#210's review).
  const where =
    "acp" in cheap
      ? "to Claude Code on this machine, over its own login (so to that login's provider)"
      : `to the cheap role's API at ${cheap.api.baseUrl}`;
  if (source === "first-line")
    return `the prompt: only the headline goes on, ${where}${"api" in cheap && !roles.agentHeadlineSource ? '; the whole prompt goes to an API only when brain.json says "agentHeadlineSource": "prompt"' : ""} (${how})`;
  return `the prompt: the hub's cheap model writes the headline from your whole prompt (up to 8,000 characters, sent ${where}; used for the headline and kept nowhere: not in the hub's logs, its data or the phone; ${how})`;
}

/** Returns the exit code. */
export function connect(o: ConnectOptions): number {
  const url = `http://127.0.0.1:${o.port}`;
  const assistant = o.role === "assistant";
  let failed = false;
  o.tokens.revoke(INTEGRATION);
  const { token } = o.tokens.create(INTEGRATION, { grants: ROLE_GRANTS[o.role] });
  const headline = o.headline ?? !headlineOff(o.configDir);
  const file = writeClientFile(o.configDir, url, token, { headline });
  o.say(
    `Connecting Claude Code to the hub at ${url} as ${assistant ? "the shrimp assistant" : "a watched agent"}`,
  );
  o.say(
    `${ok}token "${INTEGRATION}" created, ${assistant ? "with the compose grant" : "watched (no grants)"} (stored hashed in ${o.tokens.file})`,
  );
  o.say(`${ok}client file ${file} (mode 600): the URL and the token, for the hooks`);
  o.say(
    headline
      ? `${ok}headline on: each prompt sends the session's title or the prompt's first line (40 characters) to the hub's screen (--headline off keeps them in the session)`
      : `${ok}headline off: no title, prompt or question leaves the session; the screen shows plain stand-ins`,
  );
  if (headline) o.say(`${ok}${promptLine(o.configDir)}`);

  const step = (what: string, args: string[], tolerate?: RegExp) => {
    const r = o.claude!.run(args);
    if (r.code === 0) return o.say(`${ok}${what}`);
    if (tolerate?.test(r.out)) return;
    failed = true;
    o.say(`${bad}${what}: ${first(r.out)}`);
  };

  const mcp = o.mcp && assistant;
  if (!o.claude) {
    o.say(`${bad}Claude Code (\`claude\`) is not on PATH, so nothing was added to it.`);
    o.say("    Install it, then run this command again; or by hand:");
    if (!assistant && o.mcp)
      o.say(`      claude mcp remove ${MCP_NAME} --scope user   # if an earlier setup added it`);
    if (mcp) o.say(`      claude mcp add-json --scope user ${MCP_NAME} '${mcpEntry(url, file)}'`);
    if (o.plugin) {
      o.say(`      claude plugin marketplace add ${o.marketplaceSource}`);
      o.say(`      claude plugin install ${PLUGIN_ID} --scope user`);
    }
    failed = true;
  } else {
    if (!assistant && o.mcp) {
      // Watched: no MCP server. One left from an earlier assistant setup goes.
      const r = o.claude.run(["mcp", "remove", MCP_NAME, "--scope", "user"]);
      if (r.code === 0)
        o.say(`${ok}MCP server "${MCP_NAME}" removed from Claude Code (watched: no tools)`);
    }
    if (mcp) {
      o.claude.run(["mcp", "remove", MCP_NAME, "--scope", "user"]); // replace an earlier entry
      step(`MCP server "${MCP_NAME}" added to Claude Code (user scope; no secret in its entry)`, [
        "mcp",
        "add-json",
        "--scope",
        "user",
        MCP_NAME,
        mcpEntry(url, file),
      ]);
    }
    if (o.plugin) {
      step(`marketplace "${MARKETPLACE}" added (${o.marketplaceSource})`, [
        "plugin",
        "marketplace",
        "add",
        o.marketplaceSource,
      ]);
      step(`plugin ${PLUGIN_ID} installed (user scope): reports sessions to the hub`, [
        "plugin",
        "install",
        PLUGIN_ID,
        "--scope",
        "user",
      ]);
    }
  }
  if (o.customConfigDir)
    o.say(
      `\nNote: the hooks look in the default config dir unless OPENSHRIMP_CONFIG_DIR=${o.configDir} is set where Claude Code starts.`,
    );
  const hub = o.running
    ? `the hub is already running on port ${o.running.port} (${o.running.version}): open ${url}/ for the simulator`
    : `start the hub (openshrimp serve${o.port === 7970 ? "" : ` --port ${o.port}`}), open the simulator`;
  o.say(
    `\n${failed ? "Not everything worked (see above). " : ""}Next: ${hub}, and start Claude Code (new sessions only; running ones keep their old setup).`,
  );
  o.say("Undo everything: openshrimp disconnect claude-code");
  return failed ? 1 : 0;
}

export interface DisconnectOptions {
  configDir: string;
  tokens: TokenStore;
  claude: ClaudeCli | null;
  say: (line: string) => void;
}

export function disconnect(o: DisconnectOptions): number {
  let failed = false;
  o.say("Disconnecting Claude Code from OpenShrimp");
  o.say(
    o.tokens.revoke(INTEGRATION)
      ? `${ok}token "${INTEGRATION}" revoked`
      : `  · no token "${INTEGRATION}" (already revoked)`,
  );
  const file = clientFilePath(o.configDir);
  if (existsSync(file)) {
    rmSync(file);
    o.say(`${ok}client file ${file} removed`);
  } else o.say("  · no client file (already removed)");

  if (!o.claude) {
    o.say(`${bad}Claude Code (\`claude\`) is not on PATH: remove what was added to it by hand:`);
    o.say(`      claude mcp remove ${MCP_NAME} --scope user`);
    o.say(`      claude plugin uninstall ${PLUGIN_ID} --scope user`);
    o.say(`      claude plugin marketplace remove ${MARKETPLACE}`);
    return 1;
  }
  const step = (what: string, args: string[]) => {
    const r = o.claude!.run(args);
    if (r.code === 0) return o.say(`${ok}${what}`);
    if (/not found|no mcp server|not installed|no such/i.test(r.out))
      return o.say(`  · ${what}: nothing to remove`);
    failed = true;
    o.say(`${bad}${what}: ${first(r.out)}`);
  };
  step(`MCP server "${MCP_NAME}" removed`, ["mcp", "remove", MCP_NAME, "--scope", "user"]);
  step(`plugin ${PLUGIN_ID} uninstalled`, ["plugin", "uninstall", PLUGIN_ID, "--scope", "user"]);
  step(`marketplace "${MARKETPLACE}" removed`, ["plugin", "marketplace", "remove", MARKETPLACE]);
  o.say("\nDone. Claude Code sessions that are already running keep their hooks until they end.");
  return failed ? 1 : 0;
}
