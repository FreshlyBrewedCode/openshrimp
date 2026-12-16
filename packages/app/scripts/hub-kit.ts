// A real hub for trying the phone app (try-hub.ts), its screenshots (real-shots.ts) and the real
// client's tests (src/hub/real.test.ts): `serve` in this process on 127.0.0.1, its dirs in temp
// folders, a scripted brain (FakeBrain: no model, no Claude Code turn), a simulator paired as the
// shrimp (the lab's own client, over the encrypted link), a connection that signs in at a fake
// OAuth provider and one with tools, and `openshrimp device invite`'s own code for the enrolment window.
// Nothing here touches the real config, data or state dirs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DeviceStore,
  FakeBrain,
  loadLinkKey,
  pairCommand,
  phoneCommand,
  serve,
  TokenStore,
  type FakeTurn,
  type Serving,
} from "@openshrimp/hub";
import { DeviceClient } from "@openshrimp/lab/src/device/client.ts";
import { pinStore, simulatorSeed, type SeedStorage } from "@openshrimp/lab/src/device/secure.ts";
import { linkSync } from "@openshrimp/link/bun";
import { serveFakeOAuth } from "../../hub/src/connections/oauth/fake-oauth.ts";
import { writeTools } from "../../hub/src/connections/tools.ts";
import { openSecretStore } from "../../hub/src/secrets/index.ts";

export interface KitOptions {
  /** 0 for any free port (tests); 7976 for trying it by hand. */
  port?: number;
  /** The three dirs; temp folders (removed at stop) when not given. */
  dirs?: { config: string; data: string; state: string };
  /** `paired`: a simulator paired as "desk" (default); `waiting`: one that asks to pair; `none`. */
  shrimp?: "paired" | "waiting" | "none";
  /** Serve this build under /app/ (default: packages/app/dist). */
  appDir?: string;
  allowHosts?: string[];
  publicUrl?: string;
  log?: (line: string) => void;
  /** The brain's turns (each `ask()` plays the next); default: approvals that ask. */
  brain?: FakeTurn[];
  /**
   * The simulators' own pauses, short (tests): asking again for a pairing window (2 s), "Wrong
   * code" (2 s) and "Paired" (1.5 s) take tens of milliseconds. A test's 5 s cannot hold the
   * device's real ones: a simulator that asked before the window opened waits 2 s, "Paired" 1.5 s
   * more, and a question then takes `QUESTION_TAKES_MS` before its answer counts (#220).
   */
  quick?: boolean;
  /** Web Push (#292): the fake push service's `fetch` (tests, screenshots), a shorter delay. */
  push?: { fetch?: typeof fetch; delayMs?: number };
  /**
   * The hub's updates (#270): its version, the release keys, a fake GitHub's `fetch`, a fake
   * install and restart (`serve`'s `updates`). Absent: a hub that does not check.
   */
  updates?: Parameters<typeof serve>[0]["updates"];
}

/** The simulators' pauses with `quick` (as the lab's own pairing tests use). */
const QUICK = { lookingMs: 30, failurePauseMs: 60, pairedMs: 20 };

export interface Kit {
  serving: Serving;
  origin: string;
  store: DeviceStore;
  dirs: { config: string; data: string; state: string };
  /** The simulator (the shrimp), when there is one. */
  sim: DeviceClient | null;
  /** The fake provider of the "mail" connection: `authorize(url)` plays the browser. */
  oauth: ReturnType<typeof serveFakeOAuth>;
  brain: FakeBrain;
  /** Open the enrolment window (`openshrimp device invite`'s code): the link, the code, its end. */
  phone(o?: { name?: string; qr?: boolean; out?: (l: string) => void }): Promise<{
    link: string;
    code: string;
    done: Promise<number>;
  }>;
  /** A simulator that asks to pair (for pairing from the phone). */
  waitingShrimp(): DeviceClient;
  /** The brain asks to run a tool: the talk flow's approval, an ask on the phone and the shrimp. */
  ask(sentence?: string): void;
  stop(): Promise<void>;
}

const memoryStorage = (): SeedStorage => {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
};

const APPROVAL = (text: string): FakeTurn => [
  { approval: "calendar_create_event", input: { title: text } },
  { tool: "reply", input: { text: "Done." } },
];

export async function startKit(o: KitOptions = {}): Promise<Kit> {
  const cleanups: (() => unknown)[] = [];
  const dirs = o.dirs ?? {
    config: mkdtempSync(join(tmpdir(), "osh-app-config-")),
    data: mkdtempSync(join(tmpdir(), "osh-app-data-")),
    state: mkdtempSync(join(tmpdir(), "osh-app-state-")),
  };
  if (!o.dirs)
    cleanups.push(() =>
      Object.values(dirs).forEach((d) => rmSync(d, { recursive: true, force: true })),
    );
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  const log = o.log ?? (() => {});

  // A connection that signs in at a fake provider (the hub's own test double), and one with tools.
  const oauth = serveFakeOAuth({ clients: { "fake-client": "fake-secret-123456" } });
  cleanups.push(() => oauth.stop());
  // The encrypted file store in the temp dirs (its key in the state dir), as a hub without
  // systemd-creds keeps secrets.
  const secrets = (
    await openSecretStore({ configDir: dirs.config, stateDir: dirs.state, force: "file", env: {} })
  ).store;
  await secrets.set("mcp/fake/client-id", "fake-client");
  await secrets.set("mcp/fake/client-secret", "fake-secret-123456");
  writeFileSync(
    join(dirs.config, "connections.json"),
    JSON.stringify({
      version: 1,
      connections: {
        mail: {
          transport: "http",
          url: oauth.mcpUrl,
          headers: {},
          auth: "oauth",
          oauth: { client: "fake" },
          tools: {},
          added: "2026-12-10T00:00:00Z",
        },
        calendar: {
          transport: "http",
          url: "http://127.0.0.1:9/mcp",
          headers: {},
          auth: "none",
          tools: { list_events: "runs", create_event: "asks", delete_event: "asks" },
          added: "2026-12-10T00:00:00Z",
        },
      },
    }),
  );
  writeTools(dirs.data, "calendar", {
    fetched: Date.now(),
    tools: [
      { name: "list_events", title: "List events", readOnly: true, inputSchema: {} },
      { name: "find_free_time", title: "Find free time", readOnly: true, inputSchema: {} },
      { name: "create_event", title: "Create an event", readOnly: false, inputSchema: {} },
      { name: "delete_event", title: "Delete an event", readOnly: false, inputSchema: {} },
    ],
  });
  // The roles the hub knows; the brain itself is the scripted one (no process, no model).
  writeFileSync(
    join(dirs.config, "brain.json"),
    JSON.stringify({ assistant: { acp: { agent: "claude-code", model: "sonnet" } } }),
  );
  const brain = new FakeBrain(
    o.brain ?? [
      APPROVAL("Dentist on Friday at 9"),
      APPROVAL("Call the plumber"),
      APPROVAL("Water the plants"),
      APPROVAL("Buy coffee"),
    ],
  );

  const store = new DeviceStore(dirs.config);
  const serving = serve({
    port: o.port ?? 0,
    tokens: new TokenStore(dirs.config),
    devices: store,
    linkKey: loadLinkKey(dirs.config),
    dataDir: dirs.data,
    appDir: o.appDir ?? join(import.meta.dir, "..", "dist"),
    log,
    version: "try",
    name: "Home hub",
    signInFailDelayMs: 10,
    secrets,
    makeBrain: () => brain,
    ...(o.allowHosts ? { allowHosts: o.allowHosts } : {}),
    ...(o.publicUrl ? { publicUrl: o.publicUrl } : {}),
    ...(o.push ? { push: o.push } : {}),
    ...(o.updates ? { updates: o.updates } : {}),
  });
  cleanups.push(() => serving.stop());
  await serving.ready;
  const origin = `http://127.0.0.1:${serving.port}`;
  const deviceUrl = `ws://127.0.0.1:${serving.port}/device`;

  const simulator = () => {
    const storage = memoryStorage();
    const c = new DeviceClient({
      url: deviceUrl,
      backoff: [200],
      secure: {
        link: linkSync,
        seed: simulatorSeed(storage),
        pins: pinStore(storage),
        ...(o.quick ? QUICK : {}),
      },
    });
    c.start();
    cleanups.push(() => c.stop());
    return c;
  };

  let sim: DeviceClient | null = null;
  if ((o.shrimp ?? "paired") === "paired") {
    // `openshrimp device pair`'s own code, typing the six digits the simulator shows.
    sim = simulator();
    const code = async () => {
      for (let i = 0; i < 400; i++) {
        const p = sim!.getState().pairing;
        if (p?.step === "code") return p.code;
        await Bun.sleep(25);
      }
      return null;
    };
    const r = await pairCommand({
      port: serving.port,
      dataDir: dirs.data,
      store,
      name: "desk",
      pollMs: 200,
      ask: async (q) => (/digits/.test(q) ? code() : "desk"),
      out: log,
      err: log,
    });
    if (r !== 0) throw new Error("pairing the simulator failed");
    for (let i = 0; i < 400 && sim.getState().link !== "connected"; i++) await Bun.sleep(25);
  } else if (o.shrimp === "waiting") sim = simulator();

  let said = 0;
  return {
    serving,
    origin,
    store,
    dirs,
    sim,
    oauth,
    brain,
    phone: async (p = {}) => {
      const out: string[] = [];
      const done = phoneCommand({
        port: serving.port,
        dataDir: dirs.data,
        store,
        name: p.name ?? "pixel",
        qr: p.qr ?? false,
        pollMs: 200,
        ask: async () => p.name ?? "pixel",
        out: (l) => {
          out.push(l);
          p.out?.(l);
        },
        err: (l) => {
          out.push(l);
          p.out?.(l);
        },
      });
      for (let i = 0; i < 400 && !out.some((l) => l.includes("#join=")); i++) await Bun.sleep(10);
      const link = out.find((l) => l.includes("#join="))?.trim();
      const code = /type this code in the app: (\S+)/.exec(out.join("\n"))?.[1];
      if (!link || !code)
        throw new Error(`openshrimp device invite did not open: ${out.join(" | ")}`);
      return { link, code, done };
    },
    waitingShrimp: simulator,
    ask: (sentence) => void serving.talk.say(sentence ?? `remind me ${++said}`, "try"),
    stop: async () => {
      for (const fn of cleanups.splice(0).reverse()) await fn();
    },
  };
}

/** Wait until `ok` holds (polls). */
export async function until(ok: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}
