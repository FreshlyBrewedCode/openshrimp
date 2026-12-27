import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { Agents, AGENTS_OWNER, type AgentsView } from "./agents.ts";
import { Headlines, headlineSource, JOBS_FILE } from "./headlines.ts";
import { watchRequests } from "./apps/admin.ts";
import { BRAIN_OWNER, BrainLog, brainFolder, Brains, type BrainsOptions } from "./brain/index.ts";
import { BUILTIN_APPS, installBuiltins } from "./apps/builtins.ts";
import { AppRuntime } from "./apps/runtime.ts";
import { HOST, stateDir, type LanListen, type TailnetListen } from "./config.ts";
import { redactSecrets, type SecretStore } from "./secrets/index.ts";
import { openData, type Data } from "./data.ts";
import type { WidgetOrder } from "./order.ts";
import type { DeviceDirectory } from "./device-auth.ts";
import {
  Hub,
  OUTSIDE_YES_REFUSED,
  SHRIMP_YES_REFUSED,
  systemClock,
  tokenOwner,
  type Clock,
  type Log,
} from "./hub.ts";
import { ResourceDisplays } from "./resource-displays.ts";
import { livePage } from "./mcp-live-page.ts";
import { handleMcp } from "./mcp.ts";
import { AppTools } from "./mcp-apps.ts";
import { Connections } from "./connections/proxy.ts";
import { HA_PATH, HA_PROVIDER, HomeAssistantLinks } from "./home/home-assistant.ts";
import { HUE_PROVIDER, hueAdapter } from "./home/hue.ts";
import { connectionsForApps } from "./connections/for-apps.ts";
import type { AppConnections } from "./apps/mcp.ts";
import { OUTSIDE_YES_ONLY, SHRIMP_YES_ONLY, type AnswerSource } from "./connections/approver.ts";
import { CONNECTIONS_API, handleCallback, handleConnectionsApi } from "./connections/oauth/api.ts";
import { CALLBACK_PATH, STATE_WORDS } from "./connections/oauth/index.ts";
import { listenLan, wantsV3, type DeviceSocketData } from "./lan.ts";
import { checkTailnetLan, TailnetListener, type Tailscale } from "./tailnet.ts";
import { type LinkKey, memoryLinkKey } from "./link-key.ts";
import { HubLinkSession } from "./secure-link.ts";
import { memoryDirectory } from "./device-auth.ts";
import { handlePair, PAIR_PATH, type LoopbackFlow } from "./pair-api.ts";
import { handleUpdate, UPDATE_PATH } from "./update/update-api.ts";
import { ReleaseChecks, type ReleaseChecksOptions } from "./update/checks.ts";
import { handleUpdates, UPDATES_PATH } from "./update/updates-api.ts";
import type { HubVersion } from "./version.ts";
import { fileRecords, memoryRecords, Updates } from "./update/updates.ts";
import { HubFirmware } from "./update/hub-firmware.ts";
import { SystemUpdate, type SystemUpdateOptions } from "./update/system.ts";
import { keyIdOf, RELEASE_KEYS } from "./update/manifest.ts";
import { describeKey, FIRMWARE_KEY_LOCK, firmwareKey } from "./update/firmware-key.ts";
import { fileTrust, memoryTrust } from "./update/trust.ts";
import { Pairing } from "./pairing.ts";
import { RefusalLog } from "./refusal-log.ts";
import { hasApp, hasLab, LAB_HEADERS, overHttps, serveApp, serveStatic } from "./static.ts";
import { DeviceStore, isPhone, kindOf, type DeviceRecord } from "./devices.ts";
import { OwnerService } from "./owner/service.ts";
import { PUSH_FILE, PushService, VAPID_LOCK } from "./push/service.ts";
import { handlePhone, PHONE_PATH, type JoinFlow } from "./phone-api.ts";
import { TalkFlow, type TalkResult } from "./talk.ts";
import { bearerToken, type TokenStore } from "./tokens.ts";
import { collectHotwords, spokenContext } from "./voice/hotwords.ts";
import { formatLanguage, loadVoiceConfig, type VoiceLanguage } from "./voice/language.ts";
import { modelStatus, type ModelStatus } from "./voice/model.ts";
import { WorkerSpeech, type SpeechToText } from "./voice/speech.ts";
import { Voice } from "./voice/voice.ts";
import { JOIN_QUERY, MAX_AUDIO_FRAME, toBase64url } from "@openshrimp/protocol";

export const DEVICE_PATH = "/device";
export const MCP_PATH = "/mcp";
export const AGENTS_PATH = "/api/agents/";
export const SAY_PATH = "/api/say";
/**
 * The hub's link key for the simulator (development path, ADR 0010 task 2; **removed by the
 * pairing task**, which pins the key at pairing instead). Public information.
 */
export const LINK_KEY_PATH = "/link-key";
/**
 * The local key for `openshrimp say` (#108): `<data dir>/brain/say.key`, mode 0600, new at
 * every start and removed at stop. It is good for `/api/say*` only. Whoever can read the data
 * dir can already change what the apps may do, so it widens nothing; it spares the CLI a token.
 */
export const SAY_KEY_FILE = "say.key";

/**
 * `openshrimp serve`: one HTTP server on 127.0.0.1.
 *
 *   GET  /health            liveness and counts, no auth (nothing secret in it)
 *   GET  /, /assets/...     the built design lab (the simulator), when `labDir` holds a build
 *   GET  /app/...           the built phone app (`packages/app`), when `appDir` holds a build, under
 *                           a strict content security policy (static.ts `APP_CSP`); refused on
 *                           plain HTTP away from this machine (ADR 0014; `appPlainHttp` allows it)
 *   WS   /device?v=3        a phone in the owner role too (its first message is `owner-hello`,
 *                           owner/service.ts); `/device?v=3&join` enrols a phone (`openshrimp device invite`)
 *   POST /api/phone…        `openshrimp device invite`'s window (phone-api.ts): loopback, the local key
 *   WS   /device            the device protocol, version 2 (clear text: today's firmware, the
 *                           simulator's fallback); `/device?v=3`: version 3, encrypted (Noise)
 *   GET  /link-key          the hub's public link key, for the simulator's development path
 *                           (until pairing pins it; secure-link.ts)
 *   POST /mcp               MCP, streamable HTTP, stateless; bearer token (the compose tools
 *                           need the token's compose grant; a watched token sees none)
 *                           (the hub's own brain gets a token of its own, brain/index.ts)
 *   GET  /api/say           the talk state (talk.ts); POST {text}: a sentence for the brain;
 *   POST /api/say/answer    {yes, approval}: answer its approval; POST /api/say/dismiss. A token
 *                           with the compose grant, or the local key `openshrimp say` reads (a
 *                           yes: the local key only, a token belongs to an agent)
 *   GET  /api/agents        what of the prompt an integration sends for the headline (#209)
 *   PUT  /api/agents/:id    agent status from harness hooks; bearer token
 *   GET  /api/agents/:id    its state and an ask's answer
 *   DELETE /api/agents/:id
 *   GET, POST /api/home-assistant…  our component in Home Assistant, with its source's own code
 *                           (home/home-assistant.ts)
 *
 * Safe by default (principle 5): loopback only; every request must name a loopback host (no DNS
 * rebinding) and, if a browser sent it, come from a loopback origin (no drive-by pages). MCP and
 * the API need a token. A device that signs in is checked; an unsigned one (the simulator) gets in
 * on loopback only, until it pairs in step 2 (ADR 0009, docs/agents/hub.md).
 *
 * `lan` is the opt-in beyond loopback: a second listener with `/device` alone, for paired
 * devices with a valid signature only (`lan.ts`).
 *
 * `allowHosts` is the one opt-in: exact host names (no wildcards) that also pass the Host and
 * Origin checks, for a reverse proxy on this machine (`tailscale serve`) that forwards to
 * 127.0.0.1 with its public name in `Host`. The hub still binds loopback only.
 */

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `localhost:7970` → true; so is a name in `allowed` (exact, lower case). Any other: refused. */
export function isLoopbackHost(host: string | null, allowed: readonly string[] = []): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, "").toLowerCase();
  return LOOPBACK_NAMES.has(name) || allowed.includes(name);
}

/**
 * Headers a reverse proxy adds (`tailscale serve` sets `X-Forwarded-For` and the
 * `Tailscale-User-*` ones). A request carrying one came through a proxy, whatever its `Host`
 * says: a proxy may pass on a `Host` its client chose, so `Host: 127.0.0.1` alone does not make a
 * request one from this machine.
 */
const PROXY_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-real-ip",
  "tailscale-user-login",
] as const;

/**
 * The request came from this machine: a loopback `Host` (not an `--allow-host` name) and no
 * proxy's headers. What only this machine may do (open pairing, the local key's unsigned device,
 * the full `/health`) checks this.
 */
export function fromThisMachine(headers: Headers): boolean {
  return isLoopbackHost(headers.get("host")) && !PROXY_HEADERS.some((h) => headers.has(h));
}

/** No Origin (not a browser) or a page on a loopback (or allowed) host, e.g. the design lab's. */
export function isLoopbackOrigin(origin: string | null, allowed: readonly string[] = []): boolean {
  if (origin === null) return true;
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && isLoopbackHost(u.host, allowed);
  } catch {
    return false;
  }
}

export interface ServeOptions {
  port: number;
  tokens: TokenStore;
  log?: Log;
  clock?: Clock;
  version?: string;
  /** Extra host names to answer to (a reverse proxy); see `allowedHosts` in config.ts. */
  allowHosts?: string[];
  /** The built design lab to serve at `/`; nothing is served when it has no `index.html`. */
  labDir?: string;
  /** The built phone app to serve at `/app/`; a 404 that says how to build it otherwise. */
  appDir?: string;
  /** The data dir (data.ts): apps, stores, schedules. Without one nothing is kept. */
  dataDir?: string;
  /** The zone for wall-clock schedules; the hub's local zone by default. */
  timeZone?: string;
  /** A done or failed agent leaves this long after it finished (default ten minutes; 0 keeps it). */
  agentsDoneAfterMs?: number;
  /** How the agents are ordered (order.ts; default `attention`, ADR 0011). */
  agentsOrder?: WidgetOrder;
  /** One widget per agent (`each`, the default) or one grid per project (`grid`; agents.ts, #215, #307). */
  agentsView?: AgentsView;
  /** Install the built-in apps (Reminders); true by default. */
  builtins?: boolean;
  /** `show` with the whole widget schema in the tool list (config.ts `mcpFullSchema`). */
  mcpFullSchema?: boolean;
  /** Paired devices and the hub id (a `DeviceStore`; default: nobody paired). */
  devices?: DeviceDirectory & { watch?(onChange: () => void): () => void };
  /** Also listen here for devices (`--lan`): `/device` only, paired devices only. */
  lan?: LanListen | null;
  /** Also listen here for shrimps away from home (`--tailnet`, tailnet.ts). */
  tailnet?: TailnetListen | null;
  /** Tests: a stand-in for Tailscale, and where to really bind. */
  tailnetTest?: { tailscale: Tailscale; hostname: string; source: () => string };
  /** The hub's link key (`hub-link.key`, link-key.ts); default: a new one in memory. */
  linkKey?: LinkKey;
  /** The hub's name in the handshake's `hub` message (default "OpenShrimp hub"). */
  name?: string;
  /** Temporary (#34, until the pairing task (D4, to be filed)): unsigned devices get in on the LAN listener too. */
  lanAllowUnsigned?: boolean;
  /** How long a failed sign-in waits before its answer (default 1 s; tests shorten it). */
  signInFailDelayMs?: number;
  /**
   * `serve --dev`, the development flag (ADR 0010): an unsigned simulator (version 2) or an
   * unpaired key (version 3) gets in on loopback, and `GET /link-key` gives the hub's key to the
   * simulator so it connects without pairing. Default false: every device pairs.
   */
  dev?: boolean;
  /**
   * Devices on the LAN listener and behind an `--allow-host` proxy may talk to the brain and
   * answer its approvals too (`--remote-talk`; default: only devices on this machine, `mayTalk`).
   */
  remoteTalk?: boolean;
  /** Tests: the brain for a role (`brain.json` in the config dir still decides which roles). */
  makeBrain?: BrainsOptions["make"];
  /**
   * Speech to text (epic #102). Default: the speech worker for the language setting
   * (`voice.json` in the config dir) when `openshrimp voice setup` has fetched its models into
   * the data dir, else none ("voice is not set up"). Tests: a FakeSpeech.
   */
  speech?: SpeechToText | null;
  /** The speech worker stops after this long unused (default 10 minutes, `--voice-idle`). */
  voiceIdleMs?: number;
  /** The secret store (secrets/; ADR 0013): which backend shows in `/health`; the connections' credentials. */
  secrets?: SecretStore | null;
  /** Tests: who may approve an outside action (a stub for the encrypted, paired link). */
  approveOutside?: (source: AnswerSource | undefined) => boolean;
  /** Tests: options for the connections' MCP clients (time-outs), and Home adapters. */
  connections?: Pick<ConstructorParameters<typeof Connections>[0], "upstream" | "home">;
  /**
   * The address phones use for this hub (`serve --public-url`, env `OPENSHRIMP_PUBLIC_URL`):
   * what `openshrimp device invite` puts in its link. Default: `https://<the one --allow-host>`, else
   * loopback (this computer only).
   */
  publicUrl?: string;
  /**
   * Serve the phone app on plain HTTP away from this machine too (`serve --app-plain-http`; ADR
   * 0014 open question 2, refused by default). The app's code then travels in clear.
   */
  appPlainHttp?: boolean;
  /** Tests: Web Push's fake push service and a shorter delay (#292). Default: the real `fetch`. */
  push?: { fetch?: typeof fetch; delayMs?: number };
  /**
   * The release check (update/checks.ts): the daily check in the data dir's scheduler, the update
   * state in `stateDir`, the settings in the config dir. Off when not given (tests): a hub that
   * is not asked never calls out. `openshrimp serve` gives it.
   */
  updates?: {
    stateDir: string;
    version: HubVersion;
    /**
     * The system update's way to start the new release (#237): the hub stops and exits 75, its
     * launcher starts `current`. Without it the system update cannot finish its hub step.
     */
    restart?: () => void;
    /** Tests: the install step of the system update (default: `installRelease`). */
    install?: SystemUpdateOptions["install"];
  } & Partial<Pick<ReleaseChecksOptions, "keys" | "testKeys" | "source" | "fetch" | "installRoot">>;
}

export interface Serving {
  hub: Hub;
  port: number;
  url: string;
  /** The design lab is served at `/`. */
  labServed: boolean;
  /** The phone app is served at `/app/`. */
  appServed: boolean;
  /** What survives a restart; null without a data dir. */
  data: Data | null;
  /** The apps runtime; null without a data dir (apps need somewhere to live). */
  apps: AppRuntime | null;
  /** Resolves once the built-in apps are installed or upgraded. */
  ready: Promise<void>;
  /** The LAN listener's device URL, when `lan` was given. */
  lanUrl: string | null;
  /** The tailnet listener, when `tailnet` was given. */
  tailnet: TailnetListener | null;
  /** The hub's link key (its public half and fingerprint are public). */
  linkKey: LinkKey;
  /** The pairing core (its window, for tests and the CLI flow). */
  pairing: Pairing;
  /** The phones' enrolment core (`openshrimp device invite`, ADR 0014): `join` secrets only. */
  phonePairing: Pairing;
  /** The owner role (the phone app's link, ADR 0014). */
  owner: OwnerService;
  /** Web Push for questions and pages. */
  push: PushService;
  /** The brains (`brain.json`): each role's brain, its status, the brain's MCP token. */
  brains: Brains;
  /** The talk flow: `POST /api/say`, the talk state, the `reply` tool. */
  talk: TalkFlow;
  /** Voice: devices' audio to sentences (voice/voice.ts). */
  voice: Voice;
  /** The connections (connections/): the hub as an MCP client, the brain's proxy to them. */
  connections: Connections;
  /** The release check; null when `updates` was not given. */
  updates: ReleaseChecks | null;
  /** The system update (#237); null when `updates` was not given. */
  system: SystemUpdate | null;
  stop(): Promise<void>;
}

type SocketData = DeviceSocketData;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });

export function serve(opts: ServeOptions): Serving {
  if (opts.tailnet) checkTailnetLan(opts.tailnet, opts.lan ?? null);
  const baseLog =
    opts.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  const log: Log = (line) => baseLog(redactSecrets(line)); // never a secret's value

  const clock = opts.clock ?? systemClock;
  const directory = opts.devices ?? memoryDirectory();
  const hub = new Hub({
    clock,
    log,
    version: opts.version,
    devices: directory,
    dev: opts.dev,
    lanAllowUnsigned: opts.lanAllowUnsigned,
    signInFailDelayMs: opts.signInFailDelayMs,
    remoteTalk: opts.remoteTalk,
    order: opts.agentsOrder ? { [AGENTS_OWNER]: opts.agentsOrder } : {},
  });
  const data = opts.dataDir
    ? openData(opts.dataDir, { clock, log, timeZone: opts.timeZone })
    : null;
  const live = data && {
    resources: data.resources,
    pages: data.pages,
    displays: new ResourceDisplays(data.dir, data.resources, hub, log),
  };
  // What was sent to the brain (both roles) and what came back (brain/log.ts).
  const brainLog = opts.dataDir ? new BrainLog(join(opts.dataDir, "brain"), clock.now, log) : null;
  // The brains start on first use; they reach the hub's MCP server on the port we listen on
  // (`mcpUrl`, set once listening). Made before anything that asks them: the headlines read
  // brain.json's settings as soon as the agents come back (a short headline's job key needs the
  // style), and a closure over a `const` made later throws while it is not made yet (#210 did:
  // "Cannot access 'brains' before initialization" at start).
  let mcpUrl = "";
  const brains = new Brains({
    configDir: opts.tokens.dir,
    dataDir: opts.dataDir ?? null,
    mcpUrl: () => mcpUrl,
    log,
    make: opts.makeBrain,
  });
  // The agents' short headlines from the cheap role (#185).
  const headlines = new Headlines({
    brain: () => brains.get("cheap"),
    enabled: () => !brains.roles.ok || brains.roles.agentHeadlines !== false,
    source: () => (brains.roles.ok ? headlineSource(brains.roles) : "prompt"),
    style: () => (brains.roles.ok ? brains.roles.agentHeadlineStyle : undefined),
    devices: () => hub.connectedDevices().length,
    clock,
    log,
    brainLog,
    jobsFile: opts.dataDir ? join(opts.dataDir, "brain", JOBS_FILE) : null,
  });
  // Reported agents come back first (with a data dir), as they were before the restart.
  const agents = new Agents(hub, clock, {
    doneAfterMs: opts.agentsDoneAfterMs,
    log,
    store: data?.agents,
    headlines,
    view: opts.agentsView,
    order: opts.agentsOrder,
  });
  // Apps come back first (their schedule handlers too), then the scheduler fires what is due,
  // including what came due while the hub was down (once, late).
  // Built-in ids are reserved from the start: no app can take "reminders" before it installs.
  const builtins = opts.builtins !== false ? BUILTIN_APPS.map((b) => b.id) : [];
  // Apps reach the connections (#139) once they exist (made below, after the talk flow).
  let appConnections: AppConnections | null = null;
  const apps = data
    ? new AppRuntime({ hub, data, clock, log, builtins, connections: () => appConnections })
    : null;
  apps?.start();
  data?.schedules.start();
  const appTools = apps ? new AppTools(apps, hub, clock) : null;
  // Built-in apps are kept (validated and test-run) in the background; then requests the CLI
  // queued while no hub ran are applied, and new ones are looked for every second.
  let stopRequests = () => {};
  let stopping = false;
  const ready = (async () => {
    if (!apps || !opts.dataDir) return;
    if (opts.builtins !== false) await installBuiltins(apps, log);
    if (!stopping) stopRequests = watchRequests(opts.dataDir, apps, log);
  })();
  const allowed = (opts.allowHosts ?? []).map((h) => h.toLowerCase());
  if (opts.dev)
    log(
      "WARNING: --dev: unsigned and unpaired devices (the simulator) get in on loopback without pairing; any process on this machine can be one",
    );
  for (const h of allowed)
    log(
      opts.dev
        ? `WARNING: --allow-host ${h} with --dev: anyone who can reach ${h} gets in as an unpaired simulator: they can see the screen and answer asks${opts.remoteTalk ? ", and (--remote-talk) talk to the brain and answer its approvals" : ""}`
        : `WARNING: --allow-host ${h}: anyone who can reach ${h} can open the simulator and ask to pair while a pairing window is open (it still needs the six digits typed here)`,
    );
  if (opts.remoteTalk)
    log(
      "WARNING: --remote-talk: every device may talk to the brain and answer its approvals, also on the clear-text LAN link (protocol version 2) and unpaired behind --allow-host; a Yes can run a command as this user",
    );
  const linkKey = opts.linkKey ?? memoryLinkKey();
  // This hub's firmware key (ADR 0015, section 2), its public half: read at the start, made on
  // first use (a pairing window, `device update`, `firmware sign`) under the CLI's lock file.
  let hubFirmwareKey: Uint8Array | null = null;
  const loadFirmwareKey = async (create: boolean) => {
    if (!opts.secrets) return;
    try {
      const got = await firmwareKey(opts.secrets, {
        create,
        lock: join(stateDir(), FIRMWARE_KEY_LOCK),
      });
      hubFirmwareKey = got?.key.public ?? null;
      if (got?.created) log(`firmware key: made this hub's firmware key (${describeKey(got.key)})`);
    } catch (e) {
      log(`firmware key: not available (${(e as Error).message})`);
    }
  };
  // The system update offers no shrimp firmware before this read ended (a hub-signed image
  // cannot be checked without the key).
  const firmwareKeyRead = loadFirmwareKey(false);
  // The pairing core (#125): the window, the session, the limits; the CLI's flow reaches it
  // over loopback (pair-api.ts), a shrimp over the version 3 link (secure-link.ts).
  const pairing = new Pairing({
    hubId: hub.hubId,
    lookup: (key) => directory.lookup(key),
    clock,
    log,
    // A board paired the old way (version 2) learns that a window is open and asks to pair.
    // A window is a first use of the firmware key: it is made now if there is none yet (long
    // before anyone has typed the six digits).
    onWindow: (open) => {
      hub.pairingWindow(open);
      if (open) void loadFirmwareKey(true);
    },
    // The hub's firmware key goes to the shrimp in `paired` (ADR 0015): the shrimp asks "Trust
    // firmware from <hub>?".
    firmwareKey: () => hubFirmwareKey,
    onFirmwareKey: (deviceKey, name, key) => updates.trust.offeredAtPairing(deviceKey, name, key),
  });
  const pairFlow: { current: LoopbackFlow | null } = { current: null };
  // The phones' core (ADR 0014): a window of its own, `join` secrets only, so a shrimp that asks
  // to pair never takes a phone's slot (or costs it an attempt), and the reverse.
  const phonePairing = new Pairing({
    hubId: hub.hubId,
    lookup: (key) => directory.lookup(key),
    clock,
    log,
    accepts: ["join"],
    label: "phone",
  });
  const phoneFlow: { current: JoinFlow | null } = { current: null };
  const store = directory instanceof DeviceStore ? directory : null;
  // The LAN listener's device URL once it listens (`device setup` proposes it to the shrimp).
  let lanDeviceUrl: string | null = null;
  // An unpaired simulator or board asks every few seconds: one line, then a summary a minute.
  const pairRefusals = new RefusalLog((line) => log(`pairing: ${line}`), clock, 1);
  const hubName = opts.name ?? "OpenShrimp hub";
  const labDir = opts.labDir && hasLab(opts.labDir) ? opts.labDir : null;
  const appDir = opts.appDir && hasApp(opts.appDir) ? opts.appDir : null;
  if (brains.get("cheap"))
    log(
      brains.roles.ok && brains.roles.agentHeadlines === false
        ? 'brain: agent headlines off ("agentHeadlines": false in brain.json)'
        : `brain: the cheap role shortens long agent headlines, ${
            {
              prompt: "from the whole prompt (used, never kept)",
              "first-line": "from the prompt's first line",
              off: "never from the prompt",
            }[headlines.source()]
          }${brains.roles.ok && brains.roles.agentHeadlineStyle ? ", in the style brain.json gives" : ""} ("agentHeadlines": false in brain.json turns that off, "agentHeadlineSource" says from what)`,
    );

  // The talk flow: sentences in (the API, the CLI, devices), the bubble out (Hub.setTalk).
  const talk = new TalkFlow({
    hub,
    brain: () => brains.get("assistant"),
    offReason: () => brains.status().assistant.detail,
    clock,
    log,
    brainLog,
    isAppAction: (tool) => appTools?.isActionTool(tool) ?? false,
    // An approved app that calls a connection's tool can bring its content to the brain.
    connectionContent: () => apps?.readsConnections() ?? false,
    ...(opts.dataDir ? { brainFolder: brainFolder(opts.dataDir, "assistant") } : {}),
    hubDirs: [...(opts.dataDir ? [opts.dataDir] : []), opts.tokens.dir, stateDir()],
    ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
    ...(opts.approveOutside ? { mayApproveOutside: opts.approveOutside } : {}),
  });
  // Home Assistant's own link to the hub (#396): the Home plugin's adapter for it.
  const homeAssistant = new HomeAssistantLinks({
    log,
    logRefusal: (line) => hub.logRefusal(line),
  });
  // The connections (#129): the hub as an MCP client; the brain reaches them through its MCP
  // server, and the hub asks the person on the overlay before a tool set to ask.
  const connections = new Connections({
    configDir: opts.tokens.dir,
    dataDir: opts.dataDir ?? null,
    secrets: opts.secrets ?? null,
    log,
    version: hub.version,
    asker: talk,
    ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
    upstream: opts.connections?.upstream,
    home: {
      [HA_PROVIDER]: homeAssistant.adapter,
      [HUE_PROVIDER]: hueAdapter,
      ...opts.connections?.home,
    },
  });
  // The connections' sign-ins (#137), read once so /health and the brain know them.
  void connections
    .loadSignIns()
    .catch((e) => log(`connections: sign-ins: ${(e as Error).message}`));
  appConnections = connectionsForApps(connections);
  // The release check (epic #227): the daily check and "Check now"; it installs nothing.
  // The release check (#235): nothing in it may stop or delay the hub's start; what fails is
  // one line in the log, and the hub runs without it.
  let releaseChecks: ReleaseChecks | null = null;
  if (opts.updates)
    try {
      releaseChecks = new ReleaseChecks({
        configDir: opts.tokens.dir,
        stateDir: opts.updates.stateDir,
        hubId: hub.hubId,
        version: opts.updates.version,
        clock,
        log,
        scheduler: data?.schedules ?? null,
        ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
        serving: true,
        ...(opts.updates.keys ? { keys: opts.updates.keys } : {}),
        ...(opts.updates.testKeys ? { testKeys: true } : {}),
        ...(opts.updates.source ? { source: opts.updates.source } : {}),
        ...(opts.updates.fetch ? { fetch: opts.updates.fetch } : {}),
        ...(opts.updates.installRoot ? { installRoot: opts.updates.installRoot } : {}),
      });
      releaseChecks.start();
    } catch (e) {
      log(`updates: the update check is off for this run (${(e as Error).message})`);
      releaseChecks = null;
    }
  // The system update (#237), made below once the device updates exist; the owner role asks for
  // it per request.
  let system: SystemUpdate | null = null;
  // Web Push for questions and pages: off until a phone turns it on; with none subscribed it never
  // calls out (and runs no timer).
  const push = new PushService({
    file: opts.dataDir ? join(opts.dataDir, PUSH_FILE) : null,
    secrets: opts.secrets ?? null,
    lock: join(stateDir(), VAPID_LOCK),
    phones: {
      lookup: (key) => directory.lookup(key),
      // `lookup` fails closed; a `devices.json` that can't be read must not drop every phone.
      readable: () => {
        try {
          directory.names?.();
          return true;
        } catch {
          return false;
        }
      },
      // One read for `prune` (#270's follow-up of #292); without a store, `lookup` per key.
      ...(store
        ? {
            phoneKeys: () => {
              try {
                return new Set(
                  store
                    .list()
                    .filter((d) => isPhone(d))
                    .map((d) => d.key),
                );
              } catch {
                return null;
              }
            },
          }
        : {}),
    },
    clock,
    log,
    ...(opts.push?.fetch ? { fetch: opts.push.fetch } : {}),
    ...(opts.push?.delayMs !== undefined ? { delayMs: opts.push.delayMs } : {}),
  });
  let tailnet: TailnetListener | null = null;
  // The owner role (ADR 0014): the phone's link, its state and its requests.
  const owner = new OwnerService({
    hub,
    hubName,
    directory,
    devices: store,
    apps,
    connections,
    brains,
    secrets: opts.secrets ?? null,
    talk,
    pairing,
    configDir: opts.tokens.dir,
    redirectBase: () => `http://${HOST}:${port}`,
    updates: releaseChecks,
    system: () => system,
    push: () => push,
    pages: data?.pages ?? null,
    progress: (shrimp) => updates.progress(shrimp),
    tailnetEndpoint: () => tailnet?.endpoint ?? null,
    clock,
    log,
    ...(opts.signInFailDelayMs !== undefined ? { failDelayMs: opts.signInFailDelayMs } : {}),
  });
  // The questions it looks at are the phone's (the owner role's asks).
  push.start(() => owner.asks.list());
  if (data) data.pages.onDelivery = (page) => push.page(page);
  hub.onTalkInput((input) => {
    const by = `device ${input.device}`;
    const party = { device: input.device, who: input.who, connection: input.connection };
    if (input.kind === "say")
      void talk.say(input.text, by, { party }).then((r) => {
        if (!r.ok) log(`talk: a sentence from ${by} was refused: ${r.error}`);
        talk.tellRefused(party, r, "say");
      });
    else if (input.kind === "listen-start") {
      const r = talk.listenStart(by, party);
      if (!r.ok) log(`talk: listening on ${by} was refused: ${r.error}`);
      talk.tellRefused(party, r, "listen");
    } else if (input.kind === "listen-end")
      void talk.listenEnd(input.text, by, party).then((r) => {
        if (!r.ok) log(`talk: what ${by} said was refused: ${r.error}`);
        talk.tellRefused(party, r, "say");
      });
    else if (input.answer === "shown" && input.approval !== undefined)
      talk.shownAgain(by, input.approval, input.name ?? null);
    else if (input.answer === "shown") talk.shown(by, party, input.rev);
    else if (input.answer === "hold") talk.hold(by, party, input.rev);
    else if (input.answer === "unshown")
      talk.unshown(by, input.approval, input.why ?? null, input.name ?? null);
    else if (input.answer === "dismiss") {
      talk.dismiss(by, party);
      // The exchange is closed: a listen still open on its owner ends with it (#100).
      voice.dropAll(`the exchange was closed by ${by}`);
    } else {
      const r = talk.answer(
        input.answer === "yes",
        by,
        input.approval,
        {
          kind: "device",
          device: input.device,
          lan: input.link.lan,
          proxied: input.link.proxied,
          encryptedAndPaired: input.link.encryptedAndPaired,
          shrimp: input.link.shrimp,
        },
        { party, ...(input.rev !== undefined ? { rev: input.rev } : {}) },
      );
      if (!r.ok) {
        log(`talk: an answer from ${by} was refused: ${r.error}`);
        // A Yes to an outside action from a link that may not give it: tell that device, calmly;
        // the question stays open on the hub (and on the other devices) for one that may.
        if (r.error === OUTSIDE_YES_ONLY) hub.talkNoteTo(input.connection, OUTSIDE_YES_REFUSED);
        // A Yes to loosening a setting from a paired device that is not a shrimp (a simulator).
        else if (r.error === SHRIMP_YES_ONLY) hub.talkNoteTo(input.connection, SHRIMP_YES_REFUSED);
        else talk.tellRefused(party, r, "answer");
      }
    }
  });
  // Voice: a device's audio becomes a sentence for the talk flow. The models are the data
  // dir's; which ones, the language setting's (the config dir's voice.json, read at start).
  const voiceConfig = loadVoiceConfig(opts.tokens.dir);
  if (!voiceConfig.ok) log(`voice: ${voiceConfig.error}; using the language "auto"`);
  const model = opts.dataDir ? voiceModelFor(opts.dataDir, voiceConfig.language, log) : null;
  const speech: SpeechToText | null =
    opts.speech !== undefined
      ? opts.speech
      : model?.ready
        ? new WorkerSpeech({ model: model.model, clock, log, idleMs: opts.voiceIdleMs })
        : null;
  // The names the hub knows, taken at each sentence: the recognizer is biased to them, and the
  // brain hears which apps there are next to a spoken sentence (hotwords.ts, #102).
  const appNames = () =>
    (apps?.list() ?? []).map((a) => ({
      id: a.id,
      title: a.title,
      actions: a.actions.map((x) => x.name),
    }));
  const voice = new Voice({
    talk,
    speech,
    notSetUp: model && !model.ready ? model.why : "voice is not set up (openshrimp voice setup)",
    stopAudio: (connection, reason) => hub.stopAudio(connection, reason),
    hotwords: () =>
      collectHotwords({
        user: voiceConfig.hotwords,
        apps: appNames(),
        connections: connections.names(),
        devices: directory.names?.() ?? [],
      }),
    context: () => spokenContext(appNames().map((a) => a.title)),
    clock,
    log,
  });
  hub.onVoiceInput((input) => voice.input(input));
  // Firmware updates over the air (ADR 0015): offered by `openshrimp device update`.
  // The hub's own firmware (`<data dir>/firmware/`): what a shrimp newer than the hub may go back
  // to on the lifeline (ADR 0015, section 5; update/hub-firmware.ts).
  const hubFirmware = new HubFirmware(
    opts.dataDir ? join(opts.dataDir, "firmware") : null,
    () => ({ release: RELEASE_KEYS, hub: hubFirmwareKey }),
    log,
  );
  const updates = new Updates(
    clock,
    log,
    opts.dataDir ? fileRecords(join(opts.dataDir, "firmware.json")) : memoryRecords(),
    undefined,
    opts.dataDir ? fileTrust(join(opts.dataDir, "firmware-trust.json")) : memoryTrust(),
    hubFirmware,
    () => (hubFirmwareKey ? Buffer.from(keyIdOf(hubFirmwareKey)).toString("hex") : null),
  );
  hub.onUpdates(updates);
  // The system update (#237): one Yes, the hub first, then every shrimp; resumed after the
  // hub's own restart into a new release. Nothing in it may stop the hub's start.
  if (releaseChecks && opts.updates)
    try {
      const u = opts.updates;
      const listed = opts.devices as { list?: () => DeviceRecord[] } | undefined;
      system = new SystemUpdate({
        checks: releaseChecks,
        version: u.version,
        installRoot: u.installRoot ?? null,
        dataDir: opts.dataDir ?? null,
        updates,
        hubFirmware,
        shrimps: () =>
          (listed?.list?.() ?? [])
            .filter((d) => kindOf(d) === "shrimp")
            .map((d) => ({ name: d.name, key: d.key })),
        hubKey: async () => {
          if (!opts.secrets) throw new Error("this hub has no secret store for its firmware key");
          const got = await firmwareKey(opts.secrets, {
            create: true,
            lock: join(stateDir(), FIRMWARE_KEY_LOCK),
          });
          if (!got) throw new Error("this hub's firmware key could not be made");
          if (got.created)
            log(`firmware key: made this hub's firmware key (${describeKey(got.key)})`);
          hubFirmwareKey = got.key.public;
          return got.key;
        },
        hubKeyId: () =>
          hubFirmwareKey ? Buffer.from(keyIdOf(hubFirmwareKey)).toString("hex") : null,
        ready: firmwareKeyRead,
        clock,
        log,
        restart:
          u.restart ??
          (() =>
            log(
              "system update: the new release is in place, but this hub cannot restart itself: restart it",
            )),
        ...(u.install ? { install: u.install } : {}),
        ...(u.fetch ? { policy: { fetch: u.fetch } } : {}),
        onEvent: (e) => owner.broadcast({ kind: "update", event: e }),
      });
      system.start();
    } catch (e) {
      log(`system update: off for this run (${(e as Error).message})`);
      system = null;
    }
  // What a removed device said about the firmware key goes with it (`device remove` edits the
  // device store, maybe while the hub was stopped): pruned now and whenever the store changes.
  const pruneTrust = () =>
    opts.devices && updates.trust.prune((k) => opts.devices!.lookup(k) !== null);
  pruneTrust();
  const talkMcp = {
    reply: talk.reply.bind(talk),
    say: talk.speakUp.bind(talk),
    observe: talk.observe.bind(talk),
  };
  // Turns the assistant starts by itself (the harness's own scheduling) join the talk flow.
  brains.get("assistant")?.onUnprompted((turn) => talk.unprompted(turn));
  // The local key for `openshrimp say` (with a data dir: without one there is no brain).
  const sayKey = `osh_say_${randomBytes(32).toString("base64url")}`;
  const sayKeyHash = createHash("sha256").update(sayKey).digest();
  const sayKeyFile = opts.dataDir ? join(opts.dataDir, "brain", SAY_KEY_FILE) : null;
  const sayKeyDir = opts.dataDir ? join(opts.dataDir, "brain") : null;
  /** The brain folder did not exist before this hub: it goes again at the stop when empty. */
  const sayKeyDirMade = sayKeyDir !== null && !existsSync(sayKeyDir);
  if (sayKeyFile)
    try {
      mkdirSync(sayKeyDir!, { recursive: true, mode: 0o700 });
      writeFileSync(sayKeyFile, `${sayKey}\n`, { mode: 0o600 });
    } catch (e) {
      log(`talk: the local key for openshrimp say was not written (${(e as Error).message})`);
    }
  /**
   * At the stop: remove the local key, only if it is still ours (another hub started on the
   * same data dir since owns it now), and the brain folder if this hub made it and left it empty.
   */
  const removeSayKey = () => {
    if (!sayKeyFile) return;
    try {
      if (readFileSync(sayKeyFile, "utf8").trim() === sayKey) rmSync(sayKeyFile, { force: true });
    } catch {
      // Gone already.
    }
    if (sayKeyDirMade)
      try {
        rmdirSync(sayKeyDir!);
      } catch {
        // Not empty (the brain's log, its session): it stays.
      }
  };
  const isSayKey = (t: string) =>
    timingSafeEqual(createHash("sha256").update(t).digest(), sayKeyHash);

  const authenticate = (req: Request, what: string) => {
    const token = bearerToken(req.headers);
    const record = token ? opts.tokens.verify(token) : null;
    if (!record) log(`refused ${what}: ${token ? "unknown token" : "no token"}`);
    return record;
  };
  /** MCP callers: a user's token, or the hub's own brain (its token lives in memory only). */
  const mcpCaller = (req: Request) => {
    const token = bearerToken(req.headers);
    if (token && brains.isBrainToken(token))
      return { owner: BRAIN_OWNER, compose: true, sender: BRAIN_OWNER } as const;
    const record = authenticate(req, "mcp");
    return record
      ? {
          owner: tokenOwner(record.name),
          compose: record.grants.includes("compose"),
          sender: record,
        }
      : null;
  };
  const unauthorized = () =>
    json({ error: "missing or invalid bearer token" }, 401, {
      "WWW-Authenticate": 'Bearer realm="openshrimp"',
    });

  const websocket: WebSocketHandler<SocketData> = {
    // The largest frame a device sends: an audio frame (`MAX_AUDIO_FRAME`), on version 3 inside
    // a transport message (its kind byte and the 16-byte tag). JSON stays at `MAX_DEVICE_MESSAGE`
    // (hub.ts checks it); a larger frame closes the socket (Bun, code 1009).
    maxPayloadLength: MAX_AUDIO_FRAME + 1 + 16,
    open(ws: ServerWebSocket<SocketData>) {
      // Version 3: the handshake first (secure-link.ts), which then connects to the hub.
      if (ws.data.v3) {
        ws.data.secure = new HubLinkSession({
          hub,
          key: linkKey,
          hubId: hub.hubId,
          name: hubName,
          clock,
          refusal: (line) => hub.logRefusal(line),
          // On the tailnet: a paired shrimp's link and nothing else.
          ...(ws.data.tailnet ? {} : { pairing, phonePairing, owner }),
          pairRefusal: (line) => pairRefusals.line(line),
          socket: {
            sendBinary: (bytes) => void ws.sendBinary(bytes),
            close: (code, reason) => ws.close(code, reason),
            remote: ws.data.remote,
            lan: ws.data.lan,
            ...(ws.data.tailnet ? { tailnet: true } : {}),
            ...(ws.data.proxied ? { proxied: true } : {}),
            ...(ws.data.join ? { join: true } : {}),
          },
        });
        return;
      }
      // Version 2, byte for byte as before: the clear-text link of today's firmware.
      ws.data.handle = hub.connect({
        send: (text) => void ws.send(text),
        close: (code, reason) => ws.close(code, reason),
        remote: ws.data.remote,
        lan: ws.data.lan,
        ...(ws.data.proxied ? { proxied: true } : {}),
        ...(ws.data.localTool ? { localTool: true } : {}),
      });
    },
    message(ws, message) {
      // Text frames are JSON; binary frames are audio (packages/protocol, audio.ts). On version 3
      // every frame is a Noise transport message, opened by the link session (kind 0x01 JSON,
      // 0x02 binary: the same two kinds).
      const bytes =
        typeof message === "string"
          ? message
          : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
      if (ws.data.secure) return ws.data.secure.receive(bytes);
      ws.data.handle?.receive(bytes);
    },
    close(ws, code, reason) {
      // The code says who ended it: 1000/1001 a close frame (the device said goodbye), 1006
      // none (the TCP connection ended: a device that dropped its socket, or a network gone).
      const how = `close code ${code}${reason ? ` "${reason.slice(0, 60)}"` : ""}`;
      ws.data.secure?.closed(how);
      ws.data.handle?.closed(how);
    },
  };

  const server: Server<SocketData> = Bun.serve<SocketData>({
    hostname: HOST,
    port: opts.port,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (!isLoopbackHost(req.headers.get("host"), allowed))
        return json({ error: "this hub only answers to localhost" }, 403);
      const origin = req.headers.get("origin");
      if (!isLoopbackOrigin(origin, allowed)) {
        log(`refused ${url.pathname} from origin ${origin}`);
        return json({ error: "only pages on this machine may talk to the hub" }, 403);
      }
      const path = url.pathname;

      if (path === "/health" && req.method === "GET") {
        // Behind an --allow-host name anyone on that network asks: only that this is a hub (the
        // simulator's page checks it). The counts, the states, the secret store and the names
        // of the connections are for this machine.
        if (!fromThisMachine(req.headers))
          return json({ ok: true, service: "openshrimp-hub", version: hub.version });
        const connected = hub.connectedDevices();
        const encrypted = connected.filter((d) => d.encrypted).length;
        return json({
          ok: true,
          service: "openshrimp-hub",
          version: hub.version,
          devices: connected.length,
          link: { encrypted, plain: connected.length - encrypted },
          widgets: hub.ids().length,
          brain: Object.fromEntries(
            Object.entries(brains.status()).map(([role, st]) => [role, st.state]),
          ),
          talk: hub.talkState().state,
          selfStarted: talk.selfStarted,
          voice: voice.state(),
          // The language it hears with (the default when the setting is not set up yet).
          voiceLanguage: formatLanguage(model?.ready ? model.model.language : voiceConfig.language),
          secrets: opts.secrets
            ? { backend: opts.secrets.info.id, key: opts.secrets.info.key }
            : null,
          connections: connections.names(),
          signIns: Object.fromEntries(
            Object.entries(connections.signInStates()).map(([n, st]) => [n, STATE_WORDS[st.state]]),
          ),
        });
      }

      // Development path, under --dev only: the simulator learns the hub's link key from the
      // hub that served it, over the same loopback (or --allow-host) origin as the page itself,
      // and connects without pairing. A public key: nothing secret. A page from another loopback
      // port (the lab's dev server) reads it across origins, so the answer names that origin
      // (already checked above). Without --dev the simulator pairs and pins the key (#125).
      // Without --dev the answer says so and carries no key (the simulator then pairs; a 200,
      // so the page's console stays quiet while it asks).
      if (path === LINK_KEY_PATH && req.method === "GET")
        return json(
          opts.dev
            ? {
                v: 3,
                dev: true,
                key: toBase64url(linkKey.public),
                fingerprint: linkKey.fingerprint,
                hubId: toBase64url(hub.hubId),
              }
            : { v: 3, dev: false },
          200,
          origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {},
        );

      if (path === DEVICE_PATH) {
        const remote = srv.requestIP(req)?.address ?? "?";
        // Under an --allow-host name (or with a proxy's headers) it came through a proxy:
        // someone on that network.
        const proxied = !fromThisMachine(req.headers);
        const v3 = wantsV3(url)
          ? { v3: true, ...(url.searchParams.has(JOIN_QUERY) ? { join: true } : {}) }
          : {};
        // A tool on this machine that shows the local key (voice say) gets in unsigned.
        const token = bearerToken(req.headers);
        const localTool = !proxied && token !== null && isSayKey(token) ? { localTool: true } : {};
        if (srv.upgrade(req, { data: { remote, lan: false, proxied, ...v3, ...localTool } }))
          return undefined;
        return json({ error: "a WebSocket upgrade is expected here" }, 426);
      }

      if (path === MCP_PATH) {
        const caller = mcpCaller(req);
        if (!caller) return unauthorized();
        srv.timeout(req, 0); // an `ask` waits for the user
        const pages = data?.pages;
        // Only the in-memory token resolves to this sender. A token name grants nothing.
        const assistant = caller.sender === BRAIN_OWNER;
        return handleMcp(hub, req, {
          owner: caller.owner,
          compose: caller.compose,
          sendPage:
            caller.compose && pages ? (args) => pages.deliver(caller.sender, args) : undefined,
          log,
          apps: appTools,
          fullSchema: opts.mcpFullSchema,
          livePage:
            assistant && live
              ? (args) => livePage(live, args, () => talk.markUntrusted("a saved list"))
              : undefined,
          talk: assistant ? talkMcp : null,
          connections: assistant ? connections : null,
          agents,
        });
      }

      // Signing in to a connection (#137): the browser's redirect, from this machine only (the
      // state binds it to one waiting sign-in); the CLI's flow with the local key, like pairing.
      if (path === CALLBACK_PATH && req.method === "GET") {
        if (!fromThisMachine(req.headers)) {
          log("refused the sign-in callback: not from this machine");
          return json({ error: "a sign-in comes back on the hub's own machine only" }, 403);
        }
        return handleCallback(url, { connections, redirectBase: () => `http://${HOST}:${port}` });
      }
      if (path.startsWith(`${CONNECTIONS_API}/`)) {
        const token = bearerToken(req.headers);
        if (!fromThisMachine(req.headers) || token === null || !isSayKey(token)) {
          log(`refused api connections: ${token ? "not the local key" : "no key"}`);
          return json(
            { error: "signing in is done on the hub's machine: openshrimp connection login" },
            403,
          );
        }
        srv.timeout(req, 0); // the wait polls
        return handleConnectionsApi(req, path, {
          connections,
          redirectBase: () => `http://${HOST}:${port}`,
        });
      }

      // Home Assistant (#396), with its source's code: from this machine, or over HTTPS.
      if (path === HA_PATH || path.startsWith(`${HA_PATH}/`)) {
        if (!fromThisMachine(req.headers) && !overHttps(req.headers))
          return json({ error: "Home Assistant reaches the hub over HTTPS" }, 403);
        return homeAssistant.handle(req, path, connections, () => srv.timeout(req, 0));
      }

      // Firmware updates (ADR 0015): the CLI's, on a loopback name with the local key only.
      if (path === UPDATE_PATH || path.startsWith(`${UPDATE_PATH}/`)) {
        const token = bearerToken(req.headers);
        if (!fromThisMachine(req.headers) || token === null || !isSayKey(token)) {
          log(`refused api device-update: ${token ? "not the local key" : "no key"}`);
          return json(
            { error: "an update is started on the hub's machine: openshrimp device update" },
            403,
          );
        }
        srv.timeout(req, 0); // the events poll waits
        return handleUpdate(req, path, updates, opts.secrets ?? null);
      }

      // The release check (epic #227): the CLI's, on a loopback name with the local key only.
      if (path === UPDATES_PATH || path.startsWith(`${UPDATES_PATH}/`)) {
        const token = bearerToken(req.headers);
        if (!fromThisMachine(req.headers) || token === null || !isSayKey(token)) {
          log(`refused api updates: ${token ? "not the local key" : "no key"}`);
          return json(
            { error: "updates are checked on the hub's machine: openshrimp update check" },
            403,
          );
        }
        srv.timeout(req, 0); // a check waits for GitHub
        return handleUpdates(req, path, releaseChecks, system);
      }

      // Pairing (#125): the CLI's flow, on a loopback name with the local key only.
      if (path === PAIR_PATH || path.startsWith(`${PAIR_PATH}/`)) {
        const token = bearerToken(req.headers);
        if (!fromThisMachine(req.headers) || token === null || !isSayKey(token)) {
          log(`refused api pair: ${token ? "not the local key" : "no key"}`);
          return json(
            { error: "pairing is opened on the hub's machine: openshrimp device pair" },
            403,
          );
        }
        srv.timeout(req, 0); // the events poll waits
        return handlePair(req, path, {
          pairing,
          clock,
          hubId: toBase64url(hub.hubId),
          lanUrl: lanDeviceUrl,
          flow: pairFlow,
        });
      }

      // Enrolling a phone (ADR 0014): `openshrimp device invite`, on a loopback name with the local key
      // only (only the hub's shell enrols a phone).
      if (path === PHONE_PATH || path.startsWith(`${PHONE_PATH}/`)) {
        const token = bearerToken(req.headers);
        if (!fromThisMachine(req.headers) || token === null || !isSayKey(token)) {
          log(`refused api phone: ${token ? "not the local key" : "no key"}`);
          return json(
            { error: "a phone is enrolled on the hub's machine: openshrimp device invite" },
            403,
          );
        }
        srv.timeout(req, 0); // the events poll waits
        return handlePhone(req, path, {
          pairing: phonePairing,
          clock,
          hubId: hub.hubId,
          origin: () =>
            opts.publicUrl ??
            (allowed.length === 1 ? `https://${allowed[0]}` : `http://${HOST}:${port}`),
          flow: phoneFlow,
        });
      }

      if (path === SAY_PATH || path.startsWith(`${SAY_PATH}/`)) {
        const token = bearerToken(req.headers);
        const local = token !== null && isSayKey(token);
        const record = local || !token ? null : opts.tokens.verify(token);
        if (!local && !record) {
          log(`refused api say: ${token ? "unknown token" : "no token"}`);
          return unauthorized();
        }
        if (record && !record.grants.includes("compose"))
          return json(
            {
              error:
                "talking to the shrimp needs the compose grant (openshrimp token create --role assistant), or openshrimp say on this machine",
            },
            403,
          );
        const by = local ? "the CLI" : `token ${record!.name}`;
        const answer = (r: TalkResult) =>
          r.ok ? json({ talk: r.talk, busy: talk.busy }) : json({ error: r.error }, r.status);
        const body = async (): Promise<Record<string, unknown> | null> => {
          try {
            const b = (await req.json()) as unknown;
            return b && typeof b === "object" && !Array.isArray(b)
              ? (b as Record<string, unknown>)
              : null;
          } catch {
            return null;
          }
        };
        const action = path.slice(SAY_PATH.length);
        if (action === "" && req.method === "GET")
          return json({
            talk: hub.talkState(),
            busy: talk.busy,
            brain: brains.status().assistant.state,
            selfStarted: talk.selfStarted,
          });
        if (req.method !== "POST")
          return json({ error: "use POST (GET /api/say reads the state)" }, 405, {
            Allow: "GET, POST",
          });
        if (action === "") {
          const b = await body();
          if (!b || typeof b.text !== "string")
            return json({ error: 'the body is {"text": "…"}' }, 400);
          return answer(await talk.say(b.text, by));
        }
        if (action === "/answer") {
          const b = await body();
          if (!b || typeof b.yes !== "boolean")
            return json({ error: 'the body is {"yes": true} or {"yes": false}' }, 400);
          // A Yes is the person's: from a device, or `openshrimp say --yes` on this machine. A
          // token belongs to an agent (an MCP client), which must not approve for the person.
          if (b.yes && !local)
            return json(
              {
                error:
                  "a yes comes from the person: on the device, or openshrimp say --yes on this machine (a token may say no)",
              },
              403,
            );
          return answer(
            talk.answer(
              b.yes,
              by,
              typeof b.approval === "string" ? b.approval : undefined,
              local ? { kind: "cli" } : { kind: "token", name: record!.name },
            ),
          );
        }
        if (action === "/dismiss") {
          const r = talk.dismiss(by);
          // As a device's dismiss: a voice still being turned into text counts for nothing, so
          // neither its error nor its turn comes after the overlay was closed.
          voice.dropAll(`the exchange was closed by ${by}`);
          return answer(r);
        }
        return json({ error: "not found" }, 404);
      }

      // What the integrations send for the headline (#209): asked once per turn by the plugin,
      // so a prompt leaves the session only when the hub will use it.
      if (path === AGENTS_PATH.slice(0, -1)) {
        if (!authenticate(req, "api")) return unauthorized();
        if (req.method !== "GET") return json({ error: "use GET" }, 405, { Allow: "GET" });
        return json({ headline: headlines.wanted() });
      }

      if (path.startsWith(AGENTS_PATH)) {
        const id = decodeURIComponent(path.slice(AGENTS_PATH.length));
        const record = authenticate(req, "api");
        if (!record) return unauthorized();
        if (req.method === "PUT" || req.method === "POST") {
          let body: unknown;
          try {
            body = await req.json();
          } catch {
            return json({ error: "the body is not JSON" }, 400);
          }
          const r = agents.report(id, body);
          return r.ok ? json({ widget: r.widget }) : json({ error: r.error }, 400);
        }
        if (req.method === "GET") {
          const status = agents.status(id);
          return status ? json(status) : json({ error: `no agent "${id}"` }, 404);
        }
        if (req.method === "DELETE") {
          agents.remove(id);
          return new Response(null, { status: 204 });
        }
        return json({ error: "use PUT, GET or DELETE" }, 405, { Allow: "PUT, POST, GET, DELETE" });
      }

      // The phone app owns /app and everything under it, built or not.
      // The app over plain HTTP away from this machine is refused (ADR 0014, open question 2).
      const local = fromThisMachine(req.headers);
      const https = overHttps(req.headers);
      const app = serveApp(appDir, req, path, {
        secure: local || https || opts.appPlainHttp === true,
        https,
      });
      if (app) return app;
      if (labDir) {
        const file = serveStatic(labDir, req, path, LAB_HEADERS);
        if (file) return file;
      }
      return json({ error: "not found" }, 404);
    },
    websocket,
  });

  const port = server.port!;
  mcpUrl = `http://${HOST}:${port}${MCP_PATH}`;
  let lan: Server<SocketData> | null = null;
  if (opts.lan) {
    try {
      lan = listenLan({
        listen: opts.lan,
        loopbackPort: port,
        path: DEVICE_PATH,
        websocket,
        log,
        logRefusal: (l) => hub.logRefusal(l),
      });
    } catch (e) {
      stopping = true;
      stopRequests();
      talk.close();
      void voice.close();
      removeSayKey();
      void brains.stop();
      homeAssistant.close();
      void connections.stop();
      system?.stop();
      void releaseChecks?.stop();
      data?.pages.close();
      void data?.schedules.stop();
      void apps?.stop();
      agents.close();
      headlines.close();
      hub.close();
      void server.stop(true);
      throw e;
    }
    log(
      `LAN listener on ${opts.lan.hostname}:${lan.port}: ${DEVICE_PATH} only, paired devices only. Protocol version 3 is encrypted; version 2 (today's firmware) is NOT encrypted: use it on a network you trust`,
    );
    if (opts.lanAllowUnsigned)
      log(
        "WARNING: --lan-allow-unsigned: ANY device on the network can connect unsigned, see the screen and answer asks. A development switch for the firmware's first link check; it goes away with the pairing task (D4, to be filed)",
      );
  }
  if (opts.tailnet) {
    tailnet = new TailnetListener({
      listen: opts.tailnet,
      port,
      path: DEVICE_PATH,
      websocket,
      clock,
      log,
      logRefusal: (l) => hub.logRefusal(l),
      ...(opts.tailnetTest
        ? { tailscale: opts.tailnetTest.tailscale, test: opts.tailnetTest }
        : {}),
    });
    void tailnet.start();
  }
  // Bound (the loopback port and, with --lan, the LAN one): only now does this hub say that it
  // keeps the update state (a hub whose port was taken never claims it).
  releaseChecks?.claimPid();
  live?.displays.start();
  log(`link key ${linkKey.fingerprint} (protocol version 3, encrypted; version 2 still served)`);
  const stopWatching =
    opts.devices?.watch?.(() => {
      hub.recheckDevices();
      owner.recheck();
      push.prune();
      pruneTrust();
    }) ?? (() => {});
  const lanHost = opts.lan?.hostname.includes(":") ? `[${opts.lan.hostname}]` : opts.lan?.hostname;
  lanDeviceUrl = lan ? `ws://${lanHost}:${lan.port}${DEVICE_PATH}` : null;
  return {
    hub,
    port,
    url: `http://${HOST}:${port}`,
    labServed: labDir !== null,
    appServed: appDir !== null,
    data,
    apps,
    ready,
    lanUrl: lanDeviceUrl,
    tailnet,
    linkKey,
    pairing,
    phonePairing,
    owner,
    push,
    brains,
    talk,
    voice,
    connections,
    updates: releaseChecks,
    system,
    async stop() {
      stopping = true;
      data?.resources.close();
      pairing.close("ended");
      phonePairing.close("ended");
      owner.close();
      push.close();
      pairRefusals.close();
      stopWatching();
      talk.close();
      await voice.close();
      removeSayKey();
      await brains.stop();
      homeAssistant.close();
      await connections.stop();
      system?.stop();
      await releaseChecks?.stop();
      await ready.catch(() => {});
      stopRequests();
      // A run waiting for a person's answer (#139) would keep the scheduler waiting: a No.
      apps?.mcp.closeAsks();
      data?.pages.close();
      await data?.schedules.stop();
      await apps?.stop();
      agents.close();
      headlines.close();
      hub.close();
      await Promise.all([server.stop(true), lan?.stop(true), tailnet?.stop()]);
    },
  };
}

/**
 * The speech models for the language setting; when that setting's parts are not set up (a
 * `voice language de` without `voice setup` yet) but the default's are, voice keeps working on
 * the default (`auto`, Parakeet) and the hub says so, rather than go quiet.
 */
export function voiceModelFor(dataDir: string, language: VoiceLanguage, log: Log): ModelStatus {
  const wanted = modelStatus(dataDir, language);
  if (wanted.ready || language === "auto") return wanted;
  const fallback = modelStatus(dataDir, "auto");
  if (!fallback.ready) return wanted;
  log(`voice: ${wanted.why}; until then it hears with the default (auto, Parakeet)`);
  return fallback;
}
