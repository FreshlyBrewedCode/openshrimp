#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { allowedHosts, configDir, DEFAULT_LAB_DIR, DEFAULT_PORT, resolvePort } from "./config.ts";
import { connect, disconnect, findClaude, MARKETPLACE_REMOTE, probeHub } from "./connect.ts";
import { serve } from "./server.ts";
import { TokenStore } from "./tokens.ts";
import pkg from "../package.json" with { type: "json" };

const HELP = `Usage: openshrimp <command> [options]

Commands:
  serve                          Run the hub on 127.0.0.1 (Ctrl+C to stop)
  token create [--name <name>]   Create a bearer token for an MCP client or integration (shown once)
  token list                     List tokens (never the secrets)
  token revoke <id|name>         Revoke a token
  connect claude-code            Set up Claude Code: token, client file, MCP server, plugin
  disconnect claude-code         Undo all of it

Options:
  --port <n>          Port on 127.0.0.1 (default ${DEFAULT_PORT}, env OPENSHRIMP_PORT; 0 = any free port)
  --allow-host <name> Also answer to this host name (repeatable, env OPENSHRIMP_ALLOW_HOSTS): for a
                      reverse proxy such as tailscale serve. Off by default; no auth on /device yet
  --config-dir <dir>  Where tokens live (default ~/.config/openshrimp, env OPENSHRIMP_CONFIG_DIR)
  --no-mcp            connect: skip the MCP server (status hooks only)
  --no-plugin         connect: skip the plugin (MCP server only)
  -h, --help          This help
`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      port: { type: "string" },
      "config-dir": { type: "string" },
      name: { type: "string" },
      "no-mcp": { type: "boolean", default: false },
      "no-plugin": { type: "boolean", default: false },
      "allow-host": { type: "string", multiple: true },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, action, arg] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return command || values.help ? 0 : 1;
  }
  const tokens = new TokenStore(configDir(values["config-dir"]));
  const port = resolvePort(values.port);

  if (command === "token") {
    if (action === "create" && !arg) {
      const { token, record } = tokens.create(values.name);
      console.log(
        `Created token "${record.name}" (id ${record.id}). It is shown once:\n\n  ${token}\n`,
      );
      console.log("Connect Claude Code (user scope):");
      console.log(
        `  claude mcp add --transport http --scope user openshrimp http://127.0.0.1:${port === 0 ? DEFAULT_PORT : port}/mcp --header "Authorization: Bearer ${token}"`,
      );
      return 0;
    }
    if (action === "list" && !arg) {
      const all = tokens.list();
      if (all.length === 0)
        console.log("No tokens. Create one with: openshrimp token create --name <name>");
      for (const t of all) console.log(`${t.id}  ${t.name}  created ${t.created}`);
      return 0;
    }
    if (action === "revoke" && arg) {
      if (!tokens.revoke(arg)) {
        console.error(`no token with id or name "${arg}"`);
        return 1;
      }
      console.log(`Revoked "${arg}".`);
      return 0;
    }
    console.error("usage: openshrimp token create [--name <name>] | list | revoke <id|name>");
    return 1;
  }

  if ((command === "connect" || command === "disconnect") && action === "claude-code" && !arg) {
    const dir = configDir(values["config-dir"]);
    const claude = findClaude();
    const say = (line: string) => console.log(line);
    if (command === "disconnect") return disconnect({ configDir: dir, tokens, claude, say });
    if (port === 0) throw new Error("connect needs the hub's real port (not 0)");
    // From a checkout the plugin comes straight from it; otherwise from the public repository.
    const root = join(import.meta.dir, "../../..");
    return connect({
      configDir: dir,
      customConfigDir: dir !== configDir(undefined, { ...process.env, OPENSHRIMP_CONFIG_DIR: "" }),
      port,
      tokens,
      claude,
      marketplaceSource: existsSync(join(root, ".claude-plugin/marketplace.json"))
        ? root
        : MARKETPLACE_REMOTE,
      mcp: !values["no-mcp"],
      plugin: !values["no-plugin"],
      running: await probeHub(port),
      say,
    });
  }

  if (command === "serve" && !action) {
    const labDir = process.env.OPENSHRIMP_LAB_DIR || DEFAULT_LAB_DIR;
    const allowHosts = allowedHosts(values["allow-host"]);
    const serving = serve({ port, tokens, version: pkg.version, allowHosts, labDir });
    console.log(`openshrimp hub ${pkg.version} on ${serving.url}`);
    console.log(
      serving.labServed
        ? `  lab     ${serving.url}/  (the simulator, in Hub mode)`
        : "  lab     not built: run `bun run lab:build` to serve the simulator here (or `bun run demo`)",
    );
    console.log(`  device  ws://127.0.0.1:${serving.port}/device`);
    console.log(`  MCP     ${serving.url}/mcp  (bearer token)`);
    console.log(`  agents  ${serving.url}/api/agents/<id>  (bearer token)`);
    console.log(
      `  tokens  ${tokens.file}${tokens.list().length ? "" : "  (none yet: openshrimp token create)"}`,
    );
    return new Promise<number>((resolve) => {
      const stop = () => void serving.stop().then(() => resolve(0));
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  }

  console.error(`unknown command: ${positionals.join(" ")}\n\n${HELP}`);
  return 1;
}

main(Bun.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`openshrimp: ${(e as Error).message}`);
    process.exit(1);
  },
);
