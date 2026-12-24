import type {
  AppItem,
  ConnectionItem,
  HubState,
  RoleItem,
  ScreenState,
  SettingsState,
  ShrimpItem,
} from "@openshrimp/protocol";
import type { WidgetSpec } from "@openshrimp/schema";
import type { AppRuntime } from "../apps/runtime.ts";
import type { Brains } from "../brain/index.ts";
import { describeProvider, modelFor } from "../brain/roles.ts";
import { getPointer } from "../compile.ts";
import type { Connections } from "../connections/proxy.ts";
import { describeTarget } from "../connections/store.ts";
import type { DeviceIdentity } from "../device-auth.ts";
import { isPhone, isSimulator, type DeviceStore } from "../devices.ts";
import type { Hub } from "../hub.ts";
import type { SecretStore } from "../secrets/index.ts";
import type { BackendInfo } from "../secrets/store.ts";
import type { OwnerAsks } from "./asks.ts";
import { headlinesState } from "./headlines.ts";

/**
 * What the phone sees (ADR 0014, section 4): the state of each topic, built from the hub's parts
 * on demand. **Names and states only**: no token, no credential, no secret's value, no address
 * with a query, no brain log, no connection's command line or environment.
 */

/** The models the phone offers per ACP agent (the agent's own aliases); the configured one is added. */
export const ACP_MODELS: Record<string, readonly string[]> = {
  "claude-code": ["sonnet", "opus", "haiku"],
};

export interface StateSources {
  hub: Hub;
  hubId: string;
  hubName: string;
  devices: DeviceStore | null;
  apps: AppRuntime | null;
  connections: Connections;
  brains: Brains;
  secrets: SecretStore | null;
  asks: OwnerAsks;
}

type Connected = DeviceIdentity & {
  profile: string;
  firmware: string;
  lifeline: boolean;
  networks?: true;
};

/**
 * A shrimp's firmware in the phone's words (#270): its `hello`'s text (`0.4.0+5c25cc2`: the
 * version and the short git commit it was built from) split in two. `hash` is always that
 * commit, never the image's own SHA-256 (which a `hello` may also carry): one kind of hash, the
 * one a release's notes name.
 */
export function firmwareOf(text: string): { version: string; hash: string | null } {
  const plus = text.lastIndexOf("+");
  const version = plus > 0 ? text.slice(0, plus) : text;
  const tail = plus > 0 ? text.slice(plus + 1) : "";
  const hash = /^[0-9a-f]{7,40}$/.test(tail) ? tail.slice(0, 7) : null;
  return { version, hash };
}

export class OwnerState {
  /**
   * The firmware each shrimp said at its last sign-in while this hub ran (by name), heard at the
   * sign-in itself, whether a phone looks or not. Not the pairing's record: that one is never
   * updated, and an update changes what a shrimp runs.
   */
  private readonly firmware = new Map<string, { version: string; hash: string | null }>();
  private readonly unhear: () => void;

  constructor(private readonly s: StateSources) {
    this.unhear = s.hub.onSignedIn((d) => this.firmware.set(d.name, firmwareOf(d.firmware)));
  }

  close() {
    this.unhear();
  }

  hub(phone: string): HubState {
    return { id: this.s.hubId, name: this.s.hubName, version: this.s.hub.version, phone };
  }

  /**
   * The connected devices that are shrimps (not phones), by name. `online`: only those that
   * show the scene, its asks and a hand-over; a shrimp on the lifeline (another protocol
   * version, ADR 0015, section 5) is connected for updates only and shows none of them.
   */
  private connected(which: "online" | "all" = "online"): Map<string, Connected> {
    const m = new Map<string, Connected>();
    for (const d of this.s.hub.connectedDevices())
      if (d.name && (which === "all" || !d.lifeline)) m.set(d.name, d);
    return m;
  }

  /** The names of the shrimps online now (an ask shows on them too; a hand-over may go there). */
  onlineShrimps(): string[] {
    return [...this.connected().keys()].sort();
  }

  shrimps(): ShrimpItem[] {
    const online = this.connected();
    const all = this.connected("all");
    const { line, brief, asks } = this.screenLine();
    const records = this.s.devices
      ? this.s.devices.list().filter((d) => !isPhone(d))
      : [...all.values()].map((d) => ({
          name: d.name!,
          firmware: d.firmware,
          lastSeen: null as string | null,
        }));
    return records
      .map((d): ShrimpItem => {
        const on = online.get(d.name);
        const sim = isSimulator(d);
        const now = all.get(d.name);
        if (now && !this.firmware.has(d.name)) this.firmware.set(d.name, firmwareOf(now.firmware));
        const fw = this.firmware.get(d.name);
        const seen = d.lastSeen ? Date.parse(d.lastSeen) : NaN;
        return {
          id: d.name,
          name: d.name,
          where: sim ? "A simulator in a browser" : "A shrimp",
          online: on !== undefined,
          ...(!on && all.get(d.name)?.lifeline ? { updatesOnly: true } : {}),
          showing: on ? line : "",
          brief: on ? brief : "",
          asks: on !== undefined && asks,
          ...(!on && Number.isFinite(seen) ? { lastSeen: seen } : {}),
          ...(fw ? { firmware: fw } : {}),
          ...(on?.networks ? { networks: true as const } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** One line for what the screen shows (one scene for every shrimp, wave 1). */
  private screenLine(): { line: string; brief: string; asks: boolean } {
    const snap = this.s.hub.snapshot();
    const first = snap.scene.panes[0]?.widget;
    const w = snap.widgets.find((x) => x.id === first) ?? snap.widgets[0];
    const asks = snap.widgets.some((x) => {
      const root = x.spec.elements[x.spec.root];
      return root?.type === "Widget" && root.props.status === "needs-you";
    });
    if (!w) return { line: "", brief: "", asks };
    const text = (type: string) => {
      for (const el of Object.values(w.spec.elements))
        if (el.type === type) {
          const t = resolve((el.props as { text?: unknown; value?: unknown }).text, w.state);
          if (typeof t === "string" && t) return t;
        }
      return "";
    };
    const grid = entitiesLine(w.spec);
    const head = grid?.head ?? (text("Headline") || text("Label") || "Something");
    const label = text("Label");
    const line = grid?.line ?? (label && label !== head ? `${label}: ${head}` : head);
    const brief = asks ? "Asks you" : head.split(/\s+/).slice(0, 3).join(" ");
    return { line: cut(line, 60), brief: cut(brief, 24), asks };
  }

  screen(shrimp: string): ScreenState | null {
    if (!this.connected().has(shrimp)) return null;
    const snap = this.s.hub.snapshot();
    const named = new Set([
      ...snap.scene.panes.map((p) => p.widget),
      ...(snap.scene.peek ? [snap.scene.peek.widget] : []),
    ]);
    const widgets: Record<string, unknown> = {};
    for (const w of snap.widgets)
      if (named.has(w.id)) widgets[w.id] = { ...w.spec, state: w.state };
    return { scene: snap.scene, widgets };
  }

  apps(): AppItem[] {
    const apps = this.s.apps;
    if (!apps) return [];
    return apps.list().map((a) => {
      const manifest = apps.get(a.id)?.manifest;
      return {
        id: a.id,
        name: a.title,
        kind: manifest ? appKind(manifest.widgets) : "app",
        on: !a.paused,
        state: {
          running: "Running",
          paused: "Paused",
          waiting: "Waits for your yes at the hub",
          broken: "Broken",
        }[a.state],
        next: a.schedules ? `${a.schedules} scheduled` : "",
        by: a.builtIn ? "Built in" : "Made by your assistant",
      };
    });
  }

  connections(): ConnectionItem[] {
    const c = this.s.connections;
    const signIns = c.signInStates();
    return c.names().map((name): ConnectionItem => {
      const conn = c.get(name)!;
      const tools = c.knownTools(name);
      const signIn = signIns[name];
      const state: ConnectionItem["state"] =
        conn.auth !== "oauth" || signIn?.state === "signed-in"
          ? "connected"
          : signIn?.state === "sign-in-again"
            ? "signed-out"
            : "available";
      return {
        id: name,
        name: title(name),
        kind: guessKind(name),
        what: tools?.length
          ? `${tools.length} tool${tools.length === 1 ? "" : "s"}`
          : conn.transport === "stdio"
            ? "A program on the hub"
            : "A service",
        state,
        auth: conn.auth,
        tools: (tools ?? []).map((t) => ({
          id: t.name,
          title: t.title ?? t.name,
          changes: !t.readOnly,
          mode: conn.tools[t.name] ?? (t.readOnly ? "runs" : "asks"),
        })),
        signIn: {
          site: conn.transport === "http" ? siteOf(describeTarget(conn)) : "this computer",
          defaults: "Reading runs by itself. Changing things asks you first.",
        },
        ...(signIn?.state === "sign-in-again" ? { problem: signIn.why } : {}),
      };
    });
  }

  settings(): SettingsState {
    const b = this.s.brains;
    const roles = b.roles.ok ? b.roles.roles : {};
    const status = b.status();
    const choices = roleChoices(roles);
    const items: RoleItem[] = (["assistant", "cheap"] as const).map((id) => {
      const p = roles[id];
      const base = {
        id,
        title: id === "assistant" ? "The assistant" : "The cheap model",
        what:
          id === "assistant"
            ? "Talks with you and uses the tools."
            : "Small jobs: summaries, names, short texts.",
        choices,
        state: status[id].state,
      };
      if (!p) return { ...base, provider: "none", via: "", model: "" };
      if ("acp" in p)
        return {
          ...base,
          provider: p.acp.agent,
          via: "ACP",
          model: modelFor(id, p.acp) ?? "the agent's default",
        };
      return {
        ...base,
        provider: "api",
        via: "OpenAI-compatible API",
        model: p.api.model,
        address: siteOf(p.api.baseUrl),
      };
    });
    const info = this.s.secrets?.info;
    const assistant = roles.assistant;
    return {
      roles: items,
      secrets: {
        store: info ? storeWords(info) : "none (the hub has no secret store)",
        bound: info?.key ?? "",
        strongest: info?.id === "systemd-creds",
        others: (["systemd-creds", "file"] as const).filter((x) => x !== info?.id),
      },
      leaves: assistant
        ? `What you say goes to ${describeProvider(assistant, "assistant")}; connections reach only the services you added.`
        : "Nothing leaves the hub: no brain is set up.",
      headlines: headlinesState(b.roles),
    };
  }
}

/** What the phone may pick for a role: the providers set up at the hub, with their models. */
export function roleChoices(
  roles: Partial<Record<"assistant" | "cheap", import("../brain/roles.ts").ProviderConfig>>,
): RoleItem["choices"] {
  const out = new Map<string, { provider: string; via: string; models: Set<string> }>();
  for (const p of Object.values(roles)) {
    if (!p) continue;
    if ("acp" in p) {
      const c = out.get(p.acp.agent) ?? {
        provider: p.acp.agent,
        via: "ACP",
        models: new Set(ACP_MODELS[p.acp.agent] ?? []),
      };
      if (p.acp.model) c.models.add(p.acp.model);
      out.set(p.acp.agent, c);
    } else {
      const c = out.get("api") ?? {
        provider: "api",
        via: "OpenAI-compatible API",
        models: new Set(),
      };
      c.models.add(p.api.model);
      out.set("api", c);
    }
  }
  return [...out.values()].map((c) => ({ ...c, models: [...c.models] }));
}

/**
 * The secret store in words for the phone, without where its key is: the file backend's summary
 * names the key file's path (`encrypted file, key in ~/…`), which stays at the hub.
 */
export function storeWords(info: BackendInfo): string {
  return info.id === "file" ? `encrypted file, key: ${info.key}` : info.summary;
}

function appKind(widgets: Record<string, WidgetSpec> | undefined): string {
  for (const t of Object.values(widgets ?? {})) {
    const kind = (t.elements[t.root]?.props as { kind?: unknown } | undefined)?.kind;
    if (typeof kind === "string") return kind;
  }
  return "app";
}

/** The host of an address, never its path or query (where a key could hide). */
export function siteOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1).replace(/-/g, " ");

function guessKind(name: string): string {
  if (/mail/.test(name)) return "mail";
  if (/calendar|cal\b/.test(name)) return "calendar";
  if (/file|drive/.test(name)) return "files";
  return "plug";
}

/**
 * The line for a widget of entities (the agents' grid, #215), or null for any other widget. One
 * item: its name and headline, as its own widget would read. More: how many, and how many need
 * the user, failed or are done ("5 agents: 1 needs you, 2 done").
 */
type GridItem = { name: string; headline: string; status: string; mark?: string };

export function entitiesLine(spec: WidgetSpec): { head: string; line: string } | null {
  const el = Object.values(spec.elements).find((e) => e.type === "Entities");
  if (!el) return null;
  const items = (el.props as { items?: GridItem[] }).items ?? [];
  const [one] = items;
  if (!one) return null;
  if (items.length === 1) return { head: one.headline, line: `${one.name}: ${one.headline}` };
  const root = spec.elements[spec.root];
  const noun = root?.type === "Widget" && root.props.kind === "agent" ? "agents" : "items";
  const count = (f: (i: GridItem) => boolean) => items.filter(f).length;
  const asks = count((i) => i.status === "needs-you");
  const failed = count((i) => i.status === "notice" && i.mark === "cross");
  const done = count((i) => i.status === "notice" && i.mark !== "cross");
  const parts = [
    ...(asks ? [`${asks} need${asks === 1 ? "s" : ""} you`] : []),
    ...(failed ? [`${failed} failed`] : []),
    ...(done ? [`${done} done`] : []),
  ];
  const head = `${items.length} ${noun}`;
  return { head, line: parts.length ? `${head}: ${parts.join(", ")}` : head };
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function resolve(value: unknown, state: unknown): unknown {
  if (typeof value === "object" && value !== null && "$state" in value)
    return getPointer(state, (value as { $state: string }).$state).value;
  return value;
}
