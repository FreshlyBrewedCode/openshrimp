import { createHash, randomBytes } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mcpGrant } from "@openshrimp/schema";
import { z } from "zod";
import type { Log } from "../hub.ts";
import { ConnectionProblem, readSecret } from "../connections/client.ts";
import type { HomeConnection } from "../connections/store.ts";
import type { ToolInfo } from "../connections/tools.ts";
import { flat } from "../question.ts";
import { redactSecrets, type SecretStore } from "../secrets/index.ts";

/**
 * The Home plugin (ADR 0008, 0020): devices and sensors the owner exported, as tools of a
 * connection. One source (a Hue bridge, a Home Assistant) is one connection of transport `home`,
 * so the assistant and saved apps reach an entity the way they reach any other connection: same
 * grants, approvals and audit. It has no automation rules.
 *
 * Each entity has a read tool. A light or a switch the owner exported for writing has a set tool
 * too, with absolute values for that one entity: no groups, no wildcards, no provider's own
 * commands. A sensor has no way to be written, in the types or in the tools.
 *
 * Authority is never kept: every call asks the adapter for the exported entities again.
 * Guide: docs/agents/home.md.
 */

export const HOME_ENTITIES_MAX = 64;

const Unit = z.string().min(1).max(32);
/** What a sensor measures, in Home Assistant's words (`temperature`, `door`). */
const DeviceClass = z.string().regex(/^[a-z0-9_]{1,40}$/);
const shared = {
  /**
   * The export's opaque id (`mintId`), made when the owner exports the entity. Never the
   * provider's id, and never used again: an entity exported again, or another one, gets a new
   * one. Grants are bound to it and to the kind.
   */
  export: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  /** The name people know it by (shown, never trusted). */
  name: z.string().max(400),
};
/** The owner lets the hub set it, not only read it. */
const writable = z.boolean();

/** One entity the owner exported: its kind, and what it can do. */
const Entity = z.discriminatedUnion("kind", [
  z.strictObject({ ...shared, kind: z.literal("light"), dimmable: z.boolean(), writable }),
  z.strictObject({ ...shared, kind: z.literal("switch"), writable }),
  // Sensors have no `writable`: an answer that says so is not taken.
  z.strictObject({
    ...shared,
    kind: z.literal("sensor"),
    unit: Unit.optional(),
    deviceClass: DeviceClass.optional(),
  }),
  z.strictObject({
    ...shared,
    kind: z.literal("binary_sensor"),
    deviceClass: DeviceClass.optional(),
  }),
]);
export type HomeEntity = z.infer<typeof Entity>;
export type HomeKind = HomeEntity["kind"];

export const Entities = z
  .array(Entity)
  .max(HOME_ENTITIES_MAX)
  .refine((l) => new Set(l.map((x) => x.export)).size === l.length, "an export id twice");

const on = z.boolean();
/** The state of each kind. A light's `brightness` is 1 to 100; off is never brightness 0. */
const STATES = {
  light: z.strictObject({ on, brightness: z.number().int().min(1).max(100).optional() }),
  switch: z.strictObject({ on }),
  // z.number() takes finite numbers only.
  sensor: z.strictObject({
    value: z.number(),
    unit: Unit.optional(),
    deviceClass: DeviceClass.optional(),
  }),
  binary_sensor: z.strictObject({ value: z.boolean(), deviceClass: DeviceClass.optional() }),
};
export const State = z.union([STATES.light, STATES.switch, STATES.sensor, STATES.binary_sensor]);
export type HomeState = z.infer<typeof State>;
/** What a set asks for: an absolute target. `brightness` for a dimmable light only. */
export type HomeTarget = z.infer<typeof STATES.light>;

/** One source of entities. Throw a `ConnectionProblem` for what the owner can fix. */
export interface HomeAdapter {
  /**
   * The entities exported now. Called before every read and set, so it must be cheap and current:
   * one no longer exported is not in it, and a source that can't be reached throws.
   */
  list(signal: AbortSignal): Promise<readonly HomeEntity[]>;
  /** An export's state from the source now, not a remembered one: the shape of its kind. */
  read(id: string, signal: AbortSignal): Promise<HomeState>;
  /**
   * Set exactly this, on a writable light or switch. Resolves once the source accepted it.
   * Without `brightness`, only the power changes. Never tries again by itself after `signal`
   * aborts.
   */
  set(id: string, to: HomeTarget, signal: AbortSignal): Promise<void>;
  /** The connection changed or went away, or the hub stops. */
  close?(): void | Promise<void>;
}

export interface HomeAdapterContext {
  /** The connection's name, and its source id (new each time it is added). */
  connection: string;
  source: string;
  /** What the provider keeps in `home.json`: the adapter checks its shape. Never a secret. */
  settings: Readonly<Record<string, unknown>>;
  /** A secret by its key in the connection's `secrets`; a missing one is a `ConnectionProblem`. */
  secret(key: string): Promise<string>;
  log: Log;
}

/** Makes one connection's adapter, on its first use. */
export type HomeAdapterFactory = (ctx: HomeAdapterContext) => HomeAdapter;
/** The adapters the hub has, by the connection's `provider`. */
export type HomeProviders = Readonly<Record<string, HomeAdapterFactory>>;

/** Everything one call does with the source (the list included) ends after this long. */
export const HOME_TIMEOUT_MS = 10_000;
const NAME_MAX = 48;

/** A new opaque id, for a source or an export. */
export const mintId = () => randomBytes(16).toString("hex");

/** A new Home connection, to be written with `updateConnections`. */
export function homeConnection(
  provider: string,
  o: {
    settings?: HomeConnection["settings"];
    secrets?: HomeConnection["secrets"];
    now?: number;
  } = {},
): HomeConnection {
  return {
    transport: "home",
    provider,
    source: mintId(),
    settings: o.settings ?? {},
    secrets: o.secrets ?? {},
    auth: "none",
    tools: {},
    added: new Date(o.now ?? Date.now()).toISOString(),
  };
}

const HOME_TOOL = /^(light|switch|sensor|binary_sensor)_[0-9a-f]{20}_(read|set)$/;

/**
 * Whether an app's grant is for a Home entity. By the tool's name alone, so it holds when the
 * connection is gone or can't be reached.
 */
export function isHomeGrant(grant: string): boolean {
  const g = mcpGrant(grant);
  return g !== null && HOME_TOOL.test(g.tool);
}

/** What is wrong with a call's arguments, or null. Checked before anyone is asked, and again after. */
export function checkHomeArgs(tool: ToolInfo, args: Record<string, unknown>): string | null {
  if (tool.readOnly) return Object.keys(args).length ? "reading takes no arguments ({})" : null;
  const r = STATES.light.safeParse(args);
  if (!r.success)
    return 'this takes only {"on": true or false} and, for a light that can be dimmed, "brightness": a whole number from 1 to 100';
  if (r.data.brightness === undefined) return null;
  if (!r.data.on) return "brightness goes with on: true only";
  const props = tool.inputSchema.properties as Record<string, unknown>;
  return props.brightness ? null : "this can't be dimmed: leave brightness out";
}

/** What true and false mean for a binary sensor, by its device class. */
const MEANINGS: Readonly<Record<string, readonly [yes: string, no: string]>> = {
  battery: ["battery low", "battery normal"],
  battery_charging: ["charging", "not charging"],
  carbon_monoxide: ["carbon monoxide detected", "clear"],
  cold: ["cold", "normal"],
  connectivity: ["connected", "disconnected"],
  door: ["open", "closed"],
  garage_door: ["open", "closed"],
  gas: ["gas detected", "clear"],
  heat: ["hot", "normal"],
  light: ["light detected", "no light"],
  lock: ["unlocked", "locked"],
  moisture: ["wet", "dry"],
  motion: ["motion detected", "no motion"],
  moving: ["moving", "not moving"],
  occupancy: ["occupied", "not occupied"],
  opening: ["open", "closed"],
  plug: ["plugged in", "unplugged"],
  power: ["power detected", "no power"],
  presence: ["home", "away"],
  problem: ["problem detected", "no problem"],
  running: ["running", "not running"],
  safety: ["unsafe", "safe"],
  smoke: ["smoke detected", "clear"],
  sound: ["sound detected", "no sound"],
  tamper: ["tampering detected", "no tampering"],
  update: ["update available", "up to date"],
  vibration: ["vibration detected", "no vibration"],
  window: ["open", "closed"],
};
const meaningsOf = (deviceClass: string | undefined) =>
  deviceClass !== undefined && Object.hasOwn(MEANINGS, deviceClass)
    ? MEANINGS[deviceClass]
    : undefined;

/** What a read answers: the state in its kind's shape, a binary sensor's with its meaning. */
function answerOf(kind: HomeKind, raw: HomeState): Record<string, unknown> {
  if (kind !== "binary_sensor") return { ...STATES[kind].parse(raw) };
  const state = STATES.binary_sensor.parse(raw);
  const words = meaningsOf(state.deviceClass);
  return { ...state, ...(words ? { meaning: words[state.value ? 0 : 1] } : {}) };
}

/** What reading an entity tells, for the model that looks for it. */
function readWords(e: HomeEntity): string {
  if (e.kind === "light")
    return `read whether this light is on${e.dimmable ? " and its brightness" : ""}`;
  if (e.kind === "switch") return "read whether this switch is on";
  const what = e.deviceClass?.replaceAll("_", " ");
  if (e.kind === "sensor")
    return `read this sensor's ${what ?? "value"}${e.unit ? ` in ${flat(e.unit)}` : ""}`;
  const [yes, no] = meaningsOf(e.deviceClass) ?? ["on", "off"];
  return `read this binary sensor${what ? ` (${what})` : ""}: true means ${yes}, false means ${no}`;
}

interface EntityTool {
  entity: HomeEntity;
  tool: ToolInfo;
}

/** Public discovery data. The source's export id and raw device ids stay private. */
function capabilitiesOf(entity: HomeEntity) {
  if (entity.kind === "light" || entity.kind === "switch") {
    const power = { read: true, write: entity.writable };
    return entity.kind === "light" && entity.dimmable ? { power, brightness: power } : { power };
  }
  return {
    value: {
      read: true,
      write: false,
      ...(entity.deviceClass && { deviceClass: entity.deviceClass }),
      ...(entity.kind === "sensor" && entity.unit && { unit: flat(entity.unit) }),
    },
  };
}
export type HomeCapabilities = ReturnType<typeof capabilitiesOf>;

function toolsOf(source: string, entities: readonly HomeEntity[]): EntityTool[] {
  const named = entities.map((entity) => ({
    entity,
    // The kind is in the tool's name: an export that changes its kind keeps no grant.
    id: createHash("sha256").update(`${source}\0${entity.export}`).digest("hex").slice(0, 20),
    name: flat(entity.name).slice(0, NAME_MAX).trim() || "Unnamed",
  }));
  return named.flatMap(({ entity, id, name: plain }) => {
    // Two of one name: told apart, also in the question a person answers.
    const same = named.filter((x) => x.name.toLowerCase() === plain.toLowerCase()).length > 1;
    const name = same ? `${plain} #${id.slice(0, 4)}` : plain;
    const { kind } = entity;
    const descriptor = { id, kind, name, capabilities: capabilitiesOf(entity) };
    const read: ToolInfo = {
      name: `${kind}_${id}_read`,
      title: `Read ${name}`,
      description: `${name}: ${readWords(entity)}.`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      entity: descriptor,
    };
    if ((entity.kind !== "light" && entity.kind !== "switch") || !entity.writable)
      return [{ entity, tool: read }];
    const dims = entity.kind === "light" && entity.dimmable;
    const set: ToolInfo = {
      name: `${kind}_${id}_set`,
      title: `Set ${name}`,
      description: `${name}: turn this ${kind} on or off${dims ? ", or on at a brightness" : ""}.`,
      inputSchema: {
        type: "object",
        properties: {
          on: { type: "boolean" },
          ...(dims ? { brightness: { type: "integer", minimum: 1, maximum: 100 } } : {}),
        },
        required: ["on"],
        additionalProperties: false,
      },
      readOnly: false,
      entity: descriptor,
    };
    return [
      { entity, tool: read },
      { entity, tool: set },
    ];
  });
}

export interface HomeUpstreamOptions {
  providers: HomeProviders;
  secrets: SecretStore | null;
  log: Log;
  timeoutMs?: number;
}

/** One Home connection, in the place of an MCP client (connections/client.ts `Upstream`). */
export class HomeUpstream {
  private adapter: HomeAdapter | null = null;
  private readonly closed = new AbortController();

  constructor(
    readonly name: string,
    readonly conn: HomeConnection,
    private readonly o: HomeUpstreamOptions,
  ) {}

  listTools(): Promise<ToolInfo[]> {
    return this.run(undefined, async (a, s) => (await this.tools(a, s)).map((t) => t.tool));
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    return this.run(
      signal,
      async (a, s) => {
        const found = (await this.tools(a, s)).find((t) => t.tool.name === name);
        if (!found)
          throw new ConnectionProblem(
            "this is not shared with the hub any more (or only for reading)",
            `share it again where ${this.name} is set up`,
          );
        const bad = checkHomeArgs(found.tool, args);
        if (bad) return { content: [{ type: "text", text: bad }], isError: true };
        s.throwIfAborted();
        let out: Record<string, unknown>;
        if (found.tool.readOnly)
          out = answerOf(found.entity.kind, await a.read(found.entity.export, s));
        else {
          await a.set(found.entity.export, STATES.light.parse(args), s);
          out = { accepted: true };
        }
        return { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out };
      },
      name.endsWith("_set"),
    );
  }

  async close(): Promise<void> {
    this.closed.abort();
    const a = this.adapter;
    this.adapter = null;
    try {
      await a?.close?.();
    } catch (e) {
      this.log(e);
    }
  }

  private async tools(a: HomeAdapter, signal: AbortSignal): Promise<EntityTool[]> {
    return toolsOf(this.conn.source, Entities.parse(await a.list(signal)));
  }

  private open(): HomeAdapter {
    if (this.adapter) return this.adapter;
    const { provider, source, settings, secrets } = this.conn;
    const make = Object.hasOwn(this.o.providers, provider) ? this.o.providers[provider] : undefined;
    if (!make)
      throw new ConnectionProblem(
        `this hub has no Home provider "${provider}"`,
        "update the hub, or remove the connection",
      );
    return (this.adapter = make({
      connection: this.name,
      source,
      settings,
      secret: async (key) => {
        if (!Object.hasOwn(secrets, key))
          throw new ConnectionProblem(
            `its secret "${key}" is not set up`,
            `set ${this.name} up again`,
          );
        return readSecret(this.o.secrets, secrets[key]!);
      },
      log: this.o.log,
    }));
  }

  /**
   * Use the adapter, within the time-out. Every failure becomes a `ConnectionProblem`, which is
   * never tried again: a late "on" is worse than none. The adapter's own words go to the log only.
   */
  private async run<T>(
    signal: AbortSignal | undefined,
    fn: (a: HomeAdapter, signal: AbortSignal) => Promise<T>,
    changes = false,
  ): Promise<T> {
    const s = AbortSignal.any([
      ...(signal ? [signal] : []),
      this.closed.signal,
      AbortSignal.timeout(this.o.timeoutMs ?? HOME_TIMEOUT_MS),
    ]);
    try {
      s.throwIfAborted();
      return await Promise.race([
        fn(this.open(), s),
        new Promise<never>((_, reject) =>
          s.addEventListener("abort", () => reject(s.reason), { once: true }),
        ),
      ]);
    } catch (e) {
      if (e instanceof ConnectionProblem) throw e;
      if (s.aborted)
        throw new ConnectionProblem(
          this.closed.signal.aborted
            ? "the connection was changed or removed meanwhile"
            : `it did not answer in time${changes ? " (it may still have changed)" : ""}`,
          "try again later",
        );
      this.log(e);
      throw new ConnectionProblem("its source failed", "the hub's log says why; try again later");
    }
  }

  private log(e: unknown) {
    const why = redactSecrets(String((e as Error)?.message ?? e));
    this.o.log(`home: ${this.name}: ${flat(why).slice(0, 300)}`);
  }
}
