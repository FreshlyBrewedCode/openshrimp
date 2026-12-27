import { parseArgs } from "node:util";

/**
 * The CLI's options, in one table: `parseArgs` reads it, and so does the guard for the device
 * commands' dash positionals. (Spike #155 kept a second list of option names for the guard, and
 * an option added to one but not the other, `--key`, was read as a positional.)
 */
export const CLI_OPTIONS = {
  port: { type: "string" },
  "config-dir": { type: "string" },
  "data-dir": { type: "string" },
  name: { type: "string" },
  role: { type: "string" },
  "no-mcp": { type: "boolean", default: false },
  "no-plugin": { type: "boolean", default: false },
  "allow-host": { type: "string", multiple: true },
  "mcp-full-schema": { type: "boolean", default: false },
  lan: { type: "string" },
  tailnet: { type: "string" },
  "agents-done-after": { type: "string" },
  "agents-order": { type: "string" },
  "agents-view": { type: "string" },
  headline: { type: "string" },
  "lan-allow-unsigned": { type: "boolean", default: false },
  "remote-talk": { type: "boolean", default: false },
  yes: { type: "boolean", default: false },
  no: { type: "boolean", default: false },
  dismiss: { type: "boolean", default: false },
  "no-wait": { type: "boolean", default: false },
  "keep-open": { type: "boolean", default: false },
  dev: { type: "boolean", default: false },
  lines: { type: "string", short: "n" },
  limit: { type: "string" },
  job: { type: "string" },
  "voice-idle": { type: "string" },
  format: { type: "string" },
  language: { type: "string" },
  secrets: { type: "string" },
  url: { type: "string" },
  command: { type: "string" },
  bearer: { type: "string" },
  "secret-header": { type: "string", multiple: true },
  env: { type: "string", multiple: true },
  "secret-env": { type: "string", multiple: true },
  oauth: { type: "boolean", default: false },
  "oauth-client": { type: "string" },
  "oauth-client-metadata": { type: "string" },
  scope: { type: "string", multiple: true },
  "home-assistant": { type: "boolean", default: false },
  hue: { type: "string" },
  control: { type: "boolean", default: false },
  "no-browser": { type: "boolean", default: false },
  "public-url": { type: "string" },
  "app-plain-http": { type: "boolean", default: false },
  serial: { type: "string" },
  "wifi-ssid": { type: "string" },
  "wifi-password-file": { type: "string" },
  hub: { type: "string" },
  "no-pair": { type: "boolean", default: false },
  "keep-wifi": { type: "boolean", default: false },
  status: { type: "boolean", default: false },
  // Firmware updates (ADR 0015): device update, firmware key / sign / verify.
  "allow-downgrade": { type: "boolean", default: false },
  ask: { type: "boolean", default: false },
  cancel: { type: "boolean", default: false },
  manifest: { type: "string" },
  create: { type: "boolean", default: false },
  out: { type: "string" },
  release: { type: "string" },
  order: { type: "string" },
  floor: { type: "string" },
  "min-order": { type: "string" },
  // The release check (epic #227): update check / settings / verify-dir.
  from: { type: "string" },
  key: { type: "string", multiple: true },
  check: { type: "string" },
  at: { type: "string" },
  automatic: { type: "string" },
  channel: { type: "string" },
  // hub install (#236): write the systemd user unit (never enabled or started).
  service: { type: "boolean", default: false },
  version: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

type OptionName = keyof typeof CLI_OPTIONS;
const isOption = (name: string): name is OptionName => Object.hasOwn(CLI_OPTIONS, name);
const takesValue = (name: string) => isOption(name) && CLI_OPTIONS[name].type === "string";

const LITERAL = "\u0000literal:";

/**
 * `device add <name> <key>`: a base64url key can start with `-`, which parseArgs reads as an
 * option. In the device commands, a dash argument that is not one of our options is a positional.
 */
function protectDashPositionals(argv: string[]): {
  args: string[];
  restore: (s: string) => string;
} {
  const literals: string[] = [];
  if (argv[0] !== "device") return { args: argv, restore: (s) => s };
  const args: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      args.push(...argv.slice(i));
      break;
    }
    const m = /^--([^=]+)(=.*)?$/.exec(a);
    const known = m ? isOption(m[1]!) : a === "-h" || !a.startsWith("-") || a === "-";
    if (!known) {
      args.push(LITERAL + literals.length);
      literals.push(a);
      continue;
    }
    args.push(a);
    if (m && !m[2] && takesValue(m[1]!) && i + 1 < argv.length) args.push(argv[++i]!);
  }
  return {
    args,
    restore: (s) => (s.startsWith(LITERAL) ? literals[Number(s.slice(LITERAL.length))]! : s),
  };
}

/** The command line, parsed: the options' values and the positionals (dash ones restored). */
export function parseCli(argv: string[]) {
  const guarded = protectDashPositionals(argv);
  const { values, positionals } = parseArgs({
    args: guarded.args,
    allowPositionals: true,
    options: CLI_OPTIONS,
  });
  return { values, positionals: positionals.map(guarded.restore) };
}
