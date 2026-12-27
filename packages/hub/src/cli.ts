#!/usr/bin/env bun
import { fileRecords } from "./update/updates.ts";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  allowedHosts,
  configDir,
  dataDir,
  DEFAULT_APP_DIR,
  DEFAULT_LAB_DIR,
  DEFAULT_PORT,
  lanListen,
  tailnetListen,
  agentsDoneAfter,
  agentsOrder,
  agentsView,
  resolvePort,
  mcpFullSchema,
  stateDir,
  voiceIdle,
} from "./config.ts";
import {
  connect,
  disconnect,
  findClaude,
  MARKETPLACE_REMOTE,
  parseRole,
  probeHub,
  ROLE_QUESTION,
} from "./connect.ts";
import { appCommand } from "./cli-apps.ts";
import { brainCommand, cheapCommand, sayCommand, TALK_HELP } from "./cli-talk.ts";
import { VOICE_HELP, voiceCommand } from "./cli-voice.ts";
import { parseCli } from "./cli-options.ts";
import { FIRMWARE_HELP, FIRMWARE_USAGE, firmwareCommand } from "./update/cli-firmware.ts";
import { FIRMWARE_KEY_LOCK } from "./update/firmware-key.ts";
import { cancelCommand, loopbackCaller, updateCommand } from "./update/cli-update.ts";
import { trustFirmwareCommand } from "./update/cli-trust.ts";
import {
  runningHub,
  UPDATE_HELP,
  UPDATE_USAGE,
  updateCommand as releaseCommand,
} from "./update/cli-updates.ts";
import { HUB_HELP, HUB_USAGE, hubCommand, userUnitDir } from "./update/cli-hub.ts";
import { fromCaller } from "./update/caller.ts";
import { watchHealth } from "./update/health.ts";
import {
  CURRENT,
  EXIT_RESTART,
  installRoot,
  launchedFrom,
  readTrial,
} from "./update/install-root.ts";
import { deviceCommand, DEVICE_HELP, DEVICE_USAGE } from "./device-cli.ts";
import { pairCommand } from "./cli-pair.ts";
import { phoneCommand } from "./cli-phone.ts";
import { runningHubLan, setupCommand, wifiCommand } from "./device-setup.ts";
import { DeviceStore } from "./devices.ts";
import { loadLinkKey } from "./link-key.ts";
import { openSecretStore, redactSecrets, secretsLine, type SecretStore } from "./secrets/index.ts";
import { SECRET_HELP, SECRET_USAGE, secretCommand } from "./secrets/cli.ts";
import { CONNECTION_HELP, CONNECTION_USAGE, connectionCommand } from "./connections/cli.ts";
import { selfcheck } from "./selfcheck.ts";
import { serve } from "./server.ts";
import { ROLE_GRANTS, roleOf, TokenStore, type Role } from "./tokens.ts";
import { buildVersion, hubVersion, versionLine } from "./version.ts";

const HELP = `Usage: openshrimp <command> [options]

Commands:
  serve                          Run the hub on 127.0.0.1 (Ctrl+C to stop)
  selfcheck                      Check that this install has every part it runs on (the link,
                                 the app sandbox, speech, the brain's adapter, the lab and app
                                 builds), starting none of them: exit 0, or one sentence per part
  token create [--name <name>] [--role assistant|watched]
                                 Create a bearer token (shown once). watched (the default): the
                                 agents API only. assistant: also composes the screen over MCP
  token list                     List tokens and their role (never the secrets)
  token revoke <id|name>         Revoke a token
${DEVICE_HELP}  connect claude-code [--role assistant|watched]
                                 Set up Claude Code: token, client file, plugin, and for the
                                 assistant the MCP server (asks for the role when not given)
  disconnect claude-code         Undo all of it
  app list                       The apps the hub keeps: state, what each may do, actions
  app show <id>                  One app: grants, actions, triggers, schedules, widgets, files
  app pause|resume <id>          Pause an app (widgets leave, schedules wait) or resume it
  app remove <id>                Remove an app and its data (built-in apps can only be paused)
  app approve <id>               Approve what an app may do (grants beyond screen, store, schedule)
  app revoke <id>                Take that back (its connections' tools): it waits, its widgets show it
  app answer <id> yes|no [connection/tool]
                                 Answer an app's open ask for a connection's tool that asks first
                                 Changes reach a running hub within a second; without one they
                                 are applied when it starts
${TALK_HELP}${VOICE_HELP}${SECRET_HELP}${FIRMWARE_HELP}${UPDATE_HELP}${HUB_HELP}${CONNECTION_HELP}
Options:
  --port <n>          Port on 127.0.0.1 (default ${DEFAULT_PORT}, env OPENSHRIMP_PORT; 0 = any free port)
  --allow-host <name> Also answer to this host name (repeatable, env OPENSHRIMP_ALLOW_HOSTS): for a
                      reverse proxy such as tailscale serve. Off by default; devices there pair too
  --lan <addr>[:port] serve: also listen on this address for devices (env OPENSHRIMP_LAN): /device
                      only, paired devices with a valid signature only. Off by default; the port
                      defaults to --port. Encrypted on protocol version 3; version 2 (released firmware) is not
  --tailnet <addr>[:port]
                      serve: also listen on this machine's own Tailscale IPv4 address for shrimps
                      away from home (env OPENSHRIMP_TAILNET): the encrypted /device only, paired
                      shrimps only, from tailnet nodes tagged tag:shrimp only. Off by default
  --remote-talk       serve: every device may talk to the brain, answer its approvals and send its
                      voice (default: devices on this machine, and paired devices on the
                      encrypted link, protocol version 3)
  --dev               serve: the development flag: the simulator (unsigned, or unpaired on
                      version 3) gets in on loopback without pairing. Never on a hub you use
  --public-url <url>  serve: the address phones use for this hub (https://<name>[:port]; env
                      OPENSHRIMP_PUBLIC_URL): what openshrimp device invite puts in its link. Default:
                      https://<the one --allow-host>, else this computer only
  --app-plain-http    serve: also serve the phone app on plain HTTP away from this computer (its
                      code then travels in clear). Off: HTTPS (a proxy's X-Forwarded-Proto) or loopback
  --url <address>     device invite: the address the phone should use (default: the hub's --public-url)
  --serial <port>     device setup, device wifi: the shrimp's serial port (else found on USB; --port <path> too)
  --wifi-ssid <name>  device setup: the Wi-Fi network (else asked, from the networks the shrimp sees)
  --wifi-password-file <file>
                      device setup: the Wi-Fi password from a file (else asked, not shown)
  --hub <addr:port>   device setup: the address the shrimp reaches the hub at (else the running
                      hub's --lan, shown and editable)
  --keep-wifi         device setup: change the hub's address only
  --no-pair           device setup: stop once the shrimp reached the hub (else device pair follows)
  --status            device setup: show what the shrimp has, change nothing
  --keep-open         device pair: keep the window open for the next shrimp
  --name <name>       device pair, device invite: the new device's name (else asked)
  --voice-idle <min>  serve: speech to text stops this many minutes after its last use (default
                      10, env OPENSHRIMP_VOICE_IDLE); it loads again when a device listens
  --format <f>        voice transcribe, voice say: pcm16 (default) or ima-adpcm
  --language <l>      voice transcribe: this language setting instead of voice.json's (auto, de,
                      en, de,en)
  --lan-allow-unsigned  serve: TEMPORARY development switch: unsigned devices get in on the LAN
                      listener too (the firmware's first link check). Goes away with the pairing task (D4, to be filed)
  --config-dir <dir>  Where tokens, paired devices and the hub id live (default ~/.config/openshrimp, env OPENSHRIMP_CONFIG_DIR)
  --data-dir <dir>    serve, app: where apps, their stores and schedules live
                      (default ~/.local/share/openshrimp, env OPENSHRIMP_DATA_DIR)
  --mcp-full-schema   serve: put the whole widget schema in the show tool (~7,400 tokens in every
                      assistant session; env OPENSHRIMP_MCP_FULL_SCHEMA=1). Off: a brief and guide
  --agents-done-after <min>  serve: a finished agent (done or failed) leaves the screen this many
                      minutes after it finished (default 10, env OPENSHRIMP_AGENTS_DONE_AFTER; 0 keeps it)
  --agents-order attention|fixed  serve: how the agents are ordered on the screen. attention
                      (the default): asks first (the oldest on top), then failed, done, working.
                      fixed: by arrival (env OPENSHRIMP_AGENTS_ORDER). Another value refuses to
                      start; in the env it falls back to attention with a warning
  --agents-view each|grid  serve: one widget per agent (each, the default) or one grid per project
                      of them (grid), with an ask widget beside it for each open question (env
                      OPENSHRIMP_AGENTS_VIEW). Another value refuses to start
  --secrets <backend> serve, secret: keep secrets in systemd-creds or file (the encrypted file),
                      env OPENSHRIMP_SECRETS. Default: the backend that holds them, else the
                      strongest here. The file's key: OPENSHRIMP_SECRETS_KEY(_FILE), else
                      ~/.local/state/openshrimp/secrets.key (OPENSHRIMP_STATE_DIR)
  --url, --command, --bearer, --secret-header, --env, --secret-env, --oauth, --oauth-client,
  --oauth-client-metadata <https url>, --scope, --home-assistant, --hue
                      connection add: see above (repeat --secret-header, --env, --secret-env,
                      --scope); --scope and --no-browser also for connection login
  --role <role>       assistant (composes the screen) or watched (reports status only)
  --no-wait           say: post the sentence and return (do not wait for the answer)
  -n, --lines <N>     brain log: how many entries (default 20)
  --limit <N>         brain cheap: shorten to at most N characters (default 60)
  --job "<text>"      brain cheap: what to do with the text instead of shortening it
  --headline on|off   connect: whether the hooks send a headline (the session's title or the
                      prompt's first line, 40 characters) and Claude's questions to the screen
                      (default on; running connect again keeps the choice)
  --no-mcp            connect: skip the MCP server (status hooks only)
  --no-plugin         connect: skip the plugin (MCP server only)
  --version           The hub's version and how it was installed (release, checkout, nix, unknown)
  -h, --help          This help
`;

/** The secret store as `serve` and `secret` open it (ADR 0013). */
async function openStoreFor(values: { "config-dir"?: string; secrets?: string }) {
  const opened = await openSecretStore({
    configDir: configDir(values["config-dir"]),
    stateDir: stateDir(),
    ...(values.secrets !== undefined ? { force: values.secrets } : {}),
  });
  return opened.store;
}

const onOff = (flag: string, v: string | undefined): boolean | undefined => {
  if (v === undefined) return undefined;
  if (v === "on" || v === "off") return v === "on";
  throw new Error(`${flag}: "${v}" is not on or off`);
};

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseCli(argv);
  const [command, action, arg] = positionals;
  if (values.version && !command) {
    console.log(versionLine(hubVersion()));
    return 0;
  }
  if (values.help || !command) {
    console.log(HELP);
    return command || values.help ? 0 : 1;
  }
  if (command === "selfcheck" && !action) {
    // Before anything else: it reads neither the config nor the data dir.
    const { version, parts } = await selfcheck();
    const failed = parts.filter((p) => p.problem !== null);
    for (const p of failed) console.error(p.problem);
    if (failed.length === 0)
      console.log(`${versionLine(version)}: all ${parts.length} parts are in place.`);
    return failed.length === 0 ? 0 : 1;
  }
  // A release key never comes from the command line into anything but `update` (verify-dir and
  // the in-memory development check; update/release-keys.ts): serve and the rest refuse it.
  if (
    (values.from !== undefined || values.key !== undefined) &&
    command !== "update" &&
    !(command === "hub" && action === "install" && values.dev)
  ) {
    console.error(
      "--from and --key belong to openshrimp update (check --dev, verify-dir) and hub install --dev: a hub trusts only the release keys built into it",
    );
    return 2;
  }
  const tokens = new TokenStore(configDir(values["config-dir"]));
  // `device setup --port /dev/ttyACM0` (and `device wifi`): a path is the shrimp's serial port, not the hub's port.
  const serialPort =
    command === "device" &&
    (action === "setup" || action === "wifi") &&
    values.port &&
    !/^\d+$/.test(values.port)
      ? values.port
      : undefined;
  const port = resolvePort(serialPort ? undefined : values.port);
  const role = values.role === undefined ? undefined : parseRole(values.role);
  if (role === null) {
    console.error(`--role is assistant or watched, not "${values.role}"`);
    return 1;
  }

  if (command === "token") {
    if (action === "create" && !arg) {
      const r: Role = role ?? "watched";
      const { token, record } = tokens.create(values.name, { grants: ROLE_GRANTS[r] });
      const url = `http://127.0.0.1:${port === 0 ? DEFAULT_PORT : port}`;
      console.log(
        `Created token "${record.name}" (id ${record.id}), ${r === "assistant" ? "assistant: may compose the screen (grant: compose)" : "watched: reports status through the agents API, no MCP tools"}. It is shown once:\n\n  ${token}\n`,
      );
      if (r === "assistant") {
        console.log("Connect an MCP client, e.g. Claude Code (user scope):");
        console.log(
          `  claude mcp add --transport http --scope user openshrimp ${url}/mcp --header "Authorization: Bearer ${token}"`,
        );
      } else {
        console.log(
          `Report an agent: PUT ${url}/api/agents/<id> with "Authorization: Bearer <token>".`,
        );
        console.log(
          "For an assistant token (composes the screen over MCP): openshrimp token create --role assistant --name <name>",
        );
      }
      return 0;
    }
    if (action === "list" && !arg) {
      const all = tokens.list();
      if (all.length === 0)
        console.log(
          "No tokens. Create one with: openshrimp token create --name <name> [--role assistant]",
        );
      for (const t of all)
        console.log(
          `${t.id}  ${t.name}  ${roleOf(t.grants)} (grants: ${t.grants.join(", ") || "none"})  created ${t.created}`,
        );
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
    console.error(
      "usage: openshrimp token create [--name <name>] [--role assistant|watched] | list | revoke <id|name>",
    );
    return 1;
  }

  if (command === "device" && action === "setup" && !arg) {
    const store = new DeviceStore(configDir(values["config-dir"]));
    const data = dataDir(values["data-dir"]);
    const serial = values.serial ?? serialPort;
    return setupCommand({
      ...(serial ? { serial } : {}),
      ...(values["wifi-ssid"] !== undefined ? { ssid: values["wifi-ssid"] } : {}),
      ...(values["wifi-password-file"] ? { passwordFile: values["wifi-password-file"] } : {}),
      ...(values.hub !== undefined ? { hub: values.hub } : {}),
      keepWifi: values["keep-wifi"],
      noPair: values["no-pair"],
      statusOnly: values.status,
      hubLan: () => runningHubLan(port, data),
      ask: askLine,
      askSecret,
      pair: () => {
        if (port === 0) throw new Error("device pair needs the hub's real port (not 0)");
        return pairCommand({
          port,
          dataDir: data,
          store,
          keepOpen: false,
          ...(values.name !== undefined ? { name: values.name } : {}),
          ask: askLine,
        });
      },
    });
  }

  if (command === "device" && action === "wifi") {
    const rest = positionals.slice(3);
    const list = (arg === undefined || arg === "list") && rest.length === 0;
    if (list || (arg === "forget" && rest.length <= 1)) {
      const serial = values.serial ?? serialPort;
      return wifiCommand({
        ...(serial ? { serial } : {}),
        ...(list ? {} : { forget: rest[0] ?? null }),
        ask: askLine,
      });
    }
  }

  if (command === "device" && action === "pair" && !arg) {
    if (port === 0) throw new Error("device pair needs the hub's real port (not 0)");
    const store = new DeviceStore(configDir(values["config-dir"]));
    return pairCommand({
      port,
      dataDir: dataDir(values["data-dir"]),
      store,
      keepOpen: values["keep-open"],
      ...(values.name !== undefined ? { name: values.name } : {}),
      ask: askLine,
    });
  }

  // `openshrimp phone`, the old name (#212): it still works for now, with a hint.
  const oldPhone = command === "phone" && !action;
  if ((command === "device" && action === "invite" && !arg) || oldPhone) {
    if (oldPhone)
      console.error(
        "openshrimp phone is now openshrimp device invite (the old name goes away in a later release)",
      );
    if (port === 0) throw new Error("device invite needs the hub's real port (not 0)");
    return phoneCommand({
      port,
      dataDir: dataDir(values["data-dir"]),
      store: new DeviceStore(configDir(values["config-dir"])),
      ...(values.url !== undefined ? { url: values.url } : {}),
      ...(values.name !== undefined ? { name: values.name } : {}),
      ask: askLine,
    });
  }

  if (command === "device" && action === "trust-firmware" && arg && positionals.length === 3) {
    if (port === 0) throw new Error("device trust-firmware needs the hub's real port (not 0)");
    const call = loopbackCaller(port, dataDir(values["data-dir"]));
    if (typeof call === "string") {
      console.error(call);
      return 1;
    }
    return trustFirmwareCommand({
      name: arg,
      openStore: () => openStoreFor(values),
      keyLock: join(stateDir(), FIRMWARE_KEY_LOCK),
      call,
    });
  }

  if (command === "device" && action === "update" && values.cancel) {
    if (!arg || positionals.length !== 3) {
      console.error("usage: openshrimp device update --cancel <name>");
      return 1;
    }
    if (port === 0) throw new Error("device update needs the hub's real port (not 0)");
    const call = loopbackCaller(port, dataDir(values["data-dir"]));
    if (typeof call === "string") {
      console.error(call);
      return 1;
    }
    return cancelCommand({ name: arg, call });
  }

  if (command === "device" && action === "update" && arg && positionals.length === 4) {
    if (port === 0) throw new Error("device update needs the hub's real port (not 0)");
    const call = loopbackCaller(port, dataDir(values["data-dir"]));
    if (typeof call === "string") {
      console.error(call);
      return 1;
    }
    let cancel: (() => Promise<void>) | null = null;
    const onSigint = () => {
      if (!cancel) process.exit(130);
      void cancel().then(() => process.exit(130));
    };
    process.on("SIGINT", onSigint);
    try {
      return await updateCommand({
        name: arg,
        file: positionals[3]!,
        ...(values.manifest !== undefined ? { manifest: values.manifest } : {}),
        allowDowngrade: values["allow-downgrade"],
        ask: values.ask,
        noWait: values["no-wait"],
        version: values.release ?? buildVersion(hubVersion()),
        openStore: () => openStoreFor(values),
        keyLock: join(stateDir(), FIRMWARE_KEY_LOCK),
        call,
        onCancel: (fn) => (cancel = fn),
      });
    } finally {
      process.removeListener("SIGINT", onSigint);
    }
  }

  if (command === "device") {
    const store = new DeviceStore(configDir(values["config-dir"]));
    // What each shrimp runs, as the hub last heard it (read only: the hub writes the file).
    const firmware = fileRecords(join(dataDir(values["data-dir"]), "firmware.json"));
    const code = deviceCommand(
      store,
      action,
      arg,
      positionals.slice(3),
      (l) => console.log(l),
      (key) => firmware.get(key),
    );
    if (code === null) {
      console.error(DEVICE_USAGE);
      return 1;
    }
    return code;
  }

  if ((command === "connect" || command === "disconnect") && action === "claude-code" && !arg) {
    const dir = configDir(values["config-dir"]);
    const claude = findClaude();
    const say = (line: string) => console.log(line);
    if (command === "disconnect") return disconnect({ configDir: dir, tokens, claude, say });
    if (port === 0) throw new Error("connect needs the hub's real port (not 0)");
    const chosen = role ?? askRole();
    if (!chosen) {
      console.error(
        "connect claude-code needs a role: --role assistant (composes the screen) or --role watched (status only)",
      );
      return 1;
    }
    // From a checkout the plugin comes straight from it; otherwise from the public repository.
    // A release install under its launcher: from `<install root>/current`, the path as the
    // launcher gave it (Bun resolves the link for import.meta.dir, which would name the
    // versioned folder, and pruning that release later would leave the plugin pointing at
    // nothing).
    const launched = launchedFrom();
    const root =
      launched && hubVersion().kind === "release"
        ? join(launched, CURRENT)
        : join(import.meta.dir, "../../..");
    return connect({
      role: chosen,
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
      headline: onOff("--headline", values.headline),
      running: await probeHub(port),
      say,
    });
  }

  if (command === "app") {
    if (positionals.length > (action === "answer" ? 5 : 3)) {
      console.error(`unknown command: ${positionals.join(" ")}\n\n${HELP}`);
      return 1;
    }
    return appCommand(action, arg, dataDir(values["data-dir"]), undefined, positionals.slice(3));
  }

  if (command === "say") {
    const text = positionals.slice(1).join(" ").trim();
    const flags = [values.yes, values.no, values.dismiss, Boolean(text)].filter(Boolean).length;
    if (flags !== 1) {
      console.error('usage: openshrimp say "<sentence>" | --yes | --no | --dismiss');
      return 1;
    }
    if (port === 0) throw new Error("say needs the hub's real port (not 0)");
    return sayCommand({
      port,
      dataDir: dataDir(values["data-dir"]),
      ...(text ? { text } : {}),
      ...(values.yes ? { answer: "yes" as const } : values.no ? { answer: "no" as const } : {}),
      dismiss: values.dismiss,
      noWait: values["no-wait"],
    });
  }

  if (command === "voice") {
    if (positionals.length > 3) {
      console.error(`unknown command: ${positionals.join(" ")}\n\n${HELP}`);
      return 1;
    }
    const code = await voiceCommand(action, arg, {
      dataDir: dataDir(values["data-dir"]),
      configDir: configDir(values["config-dir"]),
      port: port === 0 ? DEFAULT_PORT : port,
      ...(values.format ? { format: values.format } : {}),
      ...(values.language ? { language: values.language } : {}),
    });
    if (code !== null) return code;
    console.error(
      "usage: openshrimp voice setup | status | language [auto|de|en|de,en] | transcribe <file.wav> | say <file.wav> [--format ima-adpcm]",
    );
    return 1;
  }

  if (command === "firmware") {
    const code = await firmwareCommand(action, positionals.slice(2), {
      openStore: () => openStoreFor(values),
      keyLock: join(stateDir(), FIRMWARE_KEY_LOCK),
      create: values.create,
      ...(values.out !== undefined ? { out: values.out } : {}),
      ...(values.release !== undefined ? { release: values.release } : {}),
      defaultVersion: buildVersion(hubVersion()),
      ...(values.order !== undefined ? { order: values.order } : {}),
      ...(values.floor !== undefined ? { floor: values.floor } : {}),
      ...(values["min-order"] !== undefined ? { minOrder: values["min-order"] } : {}),
      say: (l) => console.log(l),
      err: (l) => console.error(l),
    });
    if (code !== null) return code;
    console.error(FIRMWARE_USAGE);
    return 1;
  }

  if (command === "update") {
    const code = await releaseCommand(action, positionals.slice(2), {
      configDir: configDir(values["config-dir"]),
      stateDir: stateDir(),
      hubId: () => new DeviceStore(configDir(values["config-dir"])).hubId,
      version: hubVersion(),
      hub: port === 0 ? null : runningHub(port, dataDir(values["data-dir"])),
      flags: {
        dev: values.dev,
        ...(values.from !== undefined ? { from: values.from } : {}),
        ...(values.key !== undefined ? { key: values.key } : {}),
        ...(values.check !== undefined ? { check: values.check } : {}),
        ...(values.at !== undefined ? { at: values.at } : {}),
        ...(values.automatic !== undefined ? { automatic: values.automatic } : {}),
        ...(values.channel !== undefined ? { channel: values.channel } : {}),
        dirsGiven: values["config-dir"] !== undefined || values["data-dir"] !== undefined,
      },
    });
    if (code !== null) return code;
    console.error(UPDATE_USAGE);
    return 2;
  }

  if (command === "hub") {
    const dd = argv.indexOf("--");
    const serveFlags = dd >= 0 ? argv.slice(dd + 1) : null;
    const own = positionals.slice(2, positionals.length - (serveFlags?.length ?? 0));
    const home = { HOME: process.env.HOME };
    const dirs = [
      ["OPENSHRIMP_CONFIG_DIR", configDir(values["config-dir"]), configDir(undefined, home)],
      ["OPENSHRIMP_DATA_DIR", dataDir(values["data-dir"]), dataDir(undefined, home)],
      ["OPENSHRIMP_STATE_DIR", stateDir(), stateDir(home)],
    ] as const;
    const code = await hubCommand(action, own, {
      root: installRoot(),
      configDir: configDir(values["config-dir"]),
      // Full paths: the unit's hub starts in its release's folder, not here.
      dirs: dirs.map(([name, path, def]) => ({ name, path: resolve(path), custom: path !== def })),
      unitDir: userUnitDir(),
      version: hubVersion(),
      flags: {
        ...(values.channel !== undefined ? { channel: values.channel } : {}),
        service: values.service,
        dev: values.dev,
        ...(values.from !== undefined ? { from: values.from } : {}),
        ...(values.key !== undefined ? { key: values.key } : {}),
      },
      serveFlags,
      ...(process.env.OPENSHRIMP_BUN ? { bun: process.env.OPENSHRIMP_BUN } : {}),
    });
    if (code !== null) return code;
    console.error(HUB_USAGE);
    return 2;
  }

  if (command === "secret") {
    const code = await secretCommand(action, positionals.slice(2), {
      configDir: configDir(values["config-dir"]),
      stateDir: stateDir(),
      ...(values.secrets !== undefined ? { force: values.secrets } : {}),
      out: (l) => console.log(l),
      err: (l) => console.error(l),
    });
    if (code !== null) return code;
    console.error(SECRET_USAGE);
    return 1;
  }

  if (command === "connection") {
    // A program's own arguments come after `--` (no shell parses them).
    const dd = argv.indexOf("--");
    const rest = dd >= 0 ? argv.slice(dd + 1) : [];
    const own = positionals.slice(2, positionals.length - rest.length);
    const code = await connectionCommand(action, own, {
      configDir: configDir(values["config-dir"]),
      stateDir: stateDir(),
      dataDir: dataDir(values["data-dir"]),
      ...(values.secrets !== undefined ? { force: values.secrets } : {}),
      ...(values.url ? { url: values.url } : {}),
      ...(values.command ? { command: values.command } : {}),
      ...(values.bearer ? { bearer: values.bearer } : {}),
      secretHeader: values["secret-header"] ?? [],
      envVars: values.env ?? [],
      secretEnv: values["secret-env"] ?? [],
      oauth: values.oauth,
      homeAssistant: values["home-assistant"],
      ...(values.hue !== undefined ? { hue: values.hue } : {}),
      control: values.control,
      ask: askLine,
      ...(values["oauth-client"] ? { oauthClient: values["oauth-client"] } : {}),
      ...(values["oauth-client-metadata"]
        ? { oauthClientMetadata: values["oauth-client-metadata"] }
        : {}),
      scopes: values.scope ?? [],
      noBrowser: values["no-browser"],
      port: port === 0 ? DEFAULT_PORT : port,
      rest,
      version: hubVersion().version,
      out: (l) => console.log(l),
      err: (l) => console.error(l),
    });
    if (code !== null) return code;
    console.error(CONNECTION_USAGE);
    return 1;
  }

  if (command === "brain" && action === "cheap") {
    const text = positionals.slice(2).join(" ").trim();
    const limit = values.limit === undefined ? undefined : Number(values.limit);
    if (!text || (limit !== undefined && !(Number.isInteger(limit) && limit >= 10))) {
      console.error(
        'usage: openshrimp brain cheap "<text>" [--limit <N ≥ 10>] [--job "<instructions>"]',
      );
      return 1;
    }
    return cheapCommand({
      configDir: configDir(values["config-dir"]),
      dataDir: dataDir(values["data-dir"]),
      text,
      ...(limit !== undefined ? { limit } : {}),
      ...(values.job ? { job: values.job } : {}),
    });
  }

  if (command === "brain" && positionals.length === 2) {
    const lines = values.lines === undefined ? undefined : Number(values.lines);
    if (lines !== undefined && !(Number.isInteger(lines) && lines > 0)) {
      console.error(`--lines is a whole number above 0, not "${values.lines}"`);
      return 1;
    }
    const code = await brainCommand(action, {
      configDir: configDir(values["config-dir"]),
      dataDir: dataDir(values["data-dir"]),
      port: port === 0 ? DEFAULT_PORT : port,
      ...(lines ? { lines } : {}),
    });
    if (code !== null) return code;
    console.error("usage: openshrimp brain log [-n <N>] | status");
    return 1;
  }

  if (command === "serve" && !action) {
    const labDir = process.env.OPENSHRIMP_LAB_DIR || DEFAULT_LAB_DIR;
    const appDir = process.env.OPENSHRIMP_APP_DIR || DEFAULT_APP_DIR;
    const allowHosts = allowedHosts(values["allow-host"]);
    const data = dataDir(values["data-dir"]);
    const lan = lanListen(values.lan);
    if (values["lan-allow-unsigned"] && !lan) throw new Error("--lan-allow-unsigned needs --lan");
    const tailnet = tailnetListen(values.tailnet);
    const order = agentsOrder(values["agents-order"], process.env, (line) =>
      console.error(`openshrimp: ${line}`),
    );
    const view = agentsView(values["agents-view"]);
    const devices = new DeviceStore(configDir(values["config-dir"]));
    const publicUrl = publicUrlOf(values["public-url"] ?? process.env.OPENSHRIMP_PUBLIC_URL);
    if (publicUrl && !allowHosts.includes(new URL(publicUrl).hostname))
      allowHosts.push(new URL(publicUrl).hostname);
    const linkKey = loadLinkKey(configDir(values["config-dir"]));
    // The secret store: which backend, said at start. A hub without one still runs (nothing
    // uses it yet); the line says why.
    let secrets: SecretStore | null = null;
    let secretsSaid: string;
    try {
      const opened = await openSecretStore({
        configDir: configDir(values["config-dir"]),
        stateDir: stateDir(),
        ...(values.secrets !== undefined ? { force: values.secrets } : {}),
      });
      secrets = opened.store;
      secretsSaid = [secretsLine(secrets), ...opened.warnings.map((w) => `WARNING: ${w}`)].join(
        "\n          ",
      );
    } catch (e) {
      secretsSaid = `UNAVAILABLE: ${(e as Error).message}`;
    }
    // A release install under its launcher (#236): it writes its health mark once healthy.
    const launched = launchedFrom();
    const releaseRoot = launched && hubVersion().kind === "release" ? launched : null;
    /** The system update put a new release in place (#237): stop, and exit 75 for the launcher. */
    let restart: () => void = () => {};
    const serving = serve({
      port,
      tokens,
      version: hubVersion().version,
      allowHosts,
      labDir,
      appDir,
      dataDir: data,
      mcpFullSchema: mcpFullSchema(values["mcp-full-schema"]),
      devices,
      linkKey,
      lan,
      tailnet,
      lanAllowUnsigned: values["lan-allow-unsigned"],
      remoteTalk: values["remote-talk"],
      dev: values.dev,
      agentsDoneAfterMs: agentsDoneAfter(values["agents-done-after"]),
      agentsOrder: order,
      agentsView: view,
      voiceIdleMs: voiceIdle(values["voice-idle"]),
      secrets,
      ...(publicUrl ? { publicUrl } : {}),
      appPlainHttp: values["app-plain-http"],
      updates: {
        stateDir: stateDir(),
        version: hubVersion(),
        ...(releaseRoot ? { installRoot: releaseRoot, restart: () => restart() } : {}),
      },
    });
    let stopHealth = () => {};
    // Handlers first: a SIGTERM right after the banner (a test, a supervisor) stops it cleanly.
    const stopped = new Promise<number>((resolve) => {
      let stopping = false;
      const stop = (code: number) => {
        if (stopping) return;
        stopping = true;
        stopHealth();
        void serving.stop().then(() => resolve(code));
      };
      process.once("SIGINT", () => stop(0));
      process.once("SIGTERM", () => stop(0));
      // The launcher starts the new `current` on 75 (and only when it changed since this start).
      restart = () => {
        console.log(
          `${new Date().toISOString()} system update: the new release is in place; restarting into it (exit ${EXIT_RESTART})`,
        );
        stop(EXIT_RESTART);
      };
    });
    console.log(`openshrimp hub ${hubVersion().version} on ${serving.url}`);
    console.log(
      serving.labServed
        ? `  lab     ${serving.url}/  (the simulator, in Hub mode)`
        : "  lab     not built: run `bun run lab:build` to serve the simulator here (or `bun run demo`)",
    );
    console.log(
      serving.appServed
        ? `  app     ${serving.url}/app/  (the phone app, on its mock for now)`
        : "  app     not built: run `bun run app:build` to serve the phone app at /app/",
    );
    console.log(`  device  ws://127.0.0.1:${serving.port}/device`);
    console.log(
      `  phone   openshrimp device invite  (add the app on a phone or a browser; it uses ${publicUrl ?? (allowHosts.length === 1 ? `https://${allowHosts[0]}` : "this computer only: --public-url https://<name>")})`,
    );
    console.log(
      `  link    key ${linkKey.fingerprint}  (protocol version 3: /device?v=3, encrypted)`,
    );
    if (order === "fixed") console.log("  order   agents by arrival (--agents-order fixed)");
    if (view === "grid")
      console.log(
        "  view    agents in one grid per project, asks beside them (--agents-view grid)",
      );
    console.log(
      values.dev
        ? "  dev     --dev: the simulator gets in on loopback WITHOUT PAIRING (development only)"
        : "  pair    openshrimp device pair  (every device pairs, the simulator too)",
    );
    if (serving.lanUrl)
      console.log(
        `  LAN     ${serving.lanUrl}  (paired devices only; encrypted on protocol version 3, NOT ENCRYPTED on version 2${values["lan-allow-unsigned"] ? "; UNSIGNED version 2 devices allowed" : ""})`,
      );
    if (tailnet)
      console.log(
        `  tailnet ${tailnet.hostname}:${tailnet.port ?? serving.port}  (once Tailscale confirms the address; paired shrimps tagged tag:shrimp only, encrypted)`,
      );
    console.log(`  MCP     ${serving.url}/mcp  (bearer token)`);
    console.log(`  agents  ${serving.url}/api/agents/<id>  (bearer token)`);
    console.log(`  data    ${data}`);
    console.log(`  brain   ${serving.brains.summary()}`);
    console.log(`  secrets ${secretsSaid}`);
    console.log(`  connect ${serving.connections.summary()}`);
    if (serving.updates) console.log(`  updates ${serving.updates.startLine()}`);
    if (releaseRoot) {
      const trial = readTrial(releaseRoot);
      console.log(
        `  release ${join(releaseRoot, CURRENT)}${trial?.version === hubVersion().version ? `  (on trial: healthy within 5 minutes, or the launcher goes back${trial.from ? ` to ${trial.from}` : ""})` : ""}`,
      );
      const hu = serving.updates?.hubUpdate();
      if (hu && hu.outcome !== "on-trial") console.log(`  last    ${hu.text}`);
    }
    console.log(
      `  voice   ${serving.voice.state() === "not-set-up" ? "not set up (openshrimp voice setup)" : "set up: speech to text loads when a device listens"}`,
    );
    await serving.ready;
    if (releaseRoot)
      stopHealth = watchHealth({
        root: releaseRoot,
        version: hubVersion().version,
        url: serving.url,
        dataOpened: serving.data !== null,
        brainsMade: serving.brains !== undefined,
        log: (line) => console.log(`${new Date().toISOString()} ${line}`),
      });
    console.log(
      `  apps    ${
        serving.apps
          ?.list()
          .map((a) => a.id)
          .join(", ") || "none"
      }  (openshrimp app list)`,
    );
    console.log(
      `  tokens  ${tokens.file}${tokens.list().length ? "" : "  (none yet: openshrimp token create)"}`,
    );
    console.log(
      `  devices ${devices.file}${devices.list().length ? "" : "  (none paired: openshrimp device pair)"}`,
    );
    return stopped;
  }

  console.error(`unknown command: ${positionals.join(" ")}\n\n${HELP}`);
  return 1;
}

/** `--public-url`: an https (or loopback http) origin, or nothing. */
function publicUrlOf(raw: string | undefined): string | undefined {
  const t = raw?.trim();
  if (!t) return undefined;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    throw new Error(`--public-url: "${t}" is not an address (https://<name>[:port])`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback))
    throw new Error(
      `--public-url: "${t}" is not https:// (the phone app needs HTTPS away from this computer)`,
    );
  return u.origin;
}

/** One line from the terminal (null at the end of input). Not echoed anywhere else. */
async function askLine(question: string): Promise<string | null> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const closed = new Promise<null>((r) => rl.once("close", () => r(null)));
    return await Promise.race([rl.question(question), closed]);
  } finally {
    rl.close();
  }
}

/**
 * One line from the terminal without showing it (the Wi-Fi password): the terminal in raw mode,
 * nothing echoed, Backspace works, Ctrl-C ends the command. Without a terminal (a pipe), one line
 * from stdin. Null at the end of input. The answer goes nowhere but the caller.
 */
async function askSecret(question: string): Promise<string | null> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return askLine(question);
  process.stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  try {
    return await new Promise<string | null>((resolve) => {
      let typed = "";
      const onData = (chunk: Buffer) => {
        for (const ch of chunk.toString("utf8")) {
          if (ch === "\r" || ch === "\n") {
            stdin.off("data", onData);
            resolve(typed);
            return;
          }
          if (ch === "\u0003") {
            process.stdout.write("\n");
            stdin.setRawMode(false);
            process.exit(130);
          }
          if (ch === "\u0004" && !typed) {
            stdin.off("data", onData);
            resolve(null);
            return;
          }
          if (ch === "\u007f" || ch === "\b") typed = [...typed].slice(0, -1).join("");
          else if (ch >= " ") typed += ch;
        }
      };
      stdin.on("data", onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    process.stdout.write("\n");
  }
}

/** Ask for the role on a terminal; null when there is none (scripts pass `--role`) or no answer. */
function askRole(): Role | null {
  if (!process.stdin.isTTY) return null;
  console.log(ROLE_QUESTION);
  for (let i = 0; i < 3; i++) {
    const answer = prompt("Role [assistant/watched]:");
    if (answer === null) return null;
    const r = parseRole(answer);
    if (r) return r;
  }
  return null;
}

main(fromCaller(Bun.argv.slice(2))).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`openshrimp: ${redactSecrets((e as Error).message)}`);
    process.exit(1);
  },
);
