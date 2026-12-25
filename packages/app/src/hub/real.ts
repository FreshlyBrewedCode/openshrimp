import type { WidgetSpec } from "@openshrimp/schema";
import {
  OwnerRequestError,
  type Live as OwnerLive,
  type OwnerLinkState,
} from "@openshrimp/owner-client";
import {
  OWNER_VERSION,
  type AppItem,
  type AskItem,
  type ConnectionItem,
  type HubState,
  type OwnerEvent,
  type OwnerOp,
  type OwnerRequest,
  type OwnerResults,
  type OwnerWelcome,
  type PagesState,
  type PageView,
  type ScreenState,
  type SettingsState,
  type ShrimpItem,
  type Topic,
  type UpdatesState,
} from "@openshrimp/protocol";
import { browserPush, PushRefused, withPushLock, type PushPort } from "../phone/push.ts";
import { NetworkBook, type NetworkAction, type Networks } from "./networks.ts";
import { matchesRedirect, SIGN_IN_CHANNEL } from "./sign-in.ts";
import {
  HubError,
  type AnswerOutcome,
  type App,
  type Ask,
  type Connection,
  type HeadlineSource,
  type PlaybackChoice,
  type HubClient,
  type HubErrorCode,
  type HubEvent,
  type HubInfo,
  type IconKind,
  type Inbox,
  type Live,
  type LinkState,
  type Notifications,
  type PageSession,
  type PairingSession,
  type PairOutcome,
  type PairProof,
  type Role,
  type RowEdit,
  type Settings,
  type Shrimp,
  type ShrimpScreen,
  type SignInStart,
  type ToolMode,
  type Updates,
  type UpdateSettingsPatch,
} from "./types.ts";

/**
 * The real `HubClient` (ADR 0014, section 4): the owner role over the encrypted link, through
 * `@openshrimp/owner-client`'s `OwnerLink`. Each `Live` is a topic the hub pushes, mapped to the
 * interface's shapes; each method is one request; the transient events are what changed between
 * two values of a topic (an ask came, one settled, a connection signed out) and the hub's own
 * events (a sign-in ended, a pairing window closed).
 *
 * - **List and settings topics** are held for as long as the client runs (they are small, and the events
 *   need asks and connections). **A shrimp's screen** (`screen:<shrimp>`) is asked for only while
 *   something shows it and the app is in front; it is let go when the page is hidden
 *   (`visibilitychange`). Today the hub has one scene for every shrimp (#161).
 * - **Nothing is queued while the link is down:** a request then fails here at once with
 *   `not-connected`, and the screens say so. The last values stay readable meanwhile.
 * - **Connected** means the hub welcomed the phone and the shrimps have arrived since, so the
 *   first run is never opened on a list that is not there yet.
 */

/** What the client needs of an `OwnerLink` (the tests give it the real one, over real sockets). */
export interface OwnerPort {
  readonly state: OwnerLive<OwnerLinkState>;
  readonly welcome: OwnerWelcome | null;
  readonly supportsPages: boolean;
  readonly supportsLivePages: boolean;
  readonly livePage: OwnerLive<PageView | null>;
  start(): void;
  stop(): void;
  topic<T>(name: Topic): OwnerLive<T | null>;
  on(fn: (e: OwnerEvent) => void): () => void;
  request<Op extends OwnerOp>(
    op: Op,
    args: Omit<Extract<OwnerRequest, { op: Op }>, "t" | "id" | "op">,
  ): Promise<OwnerResults[Op]>;
}

/** Whether the app is in front, and when that changes (the document's, or a test's). */
export interface Visibility {
  visible(): boolean;
  subscribe(fn: () => void): () => void;
}

export const documentVisibility = (): Visibility => ({
  visible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
  subscribe: (fn) => {
    if (typeof document === "undefined") return () => {};
    document.addEventListener("visibilitychange", fn);
    return () => document.removeEventListener("visibilitychange", fn);
  },
});

export interface RealOptions {
  link: OwnerPort;
  /** The hub's name as pinned at enrolment, until the hub says it. */
  hubName: string;
  visibility?: Visibility;
  /** Where a sign-in that lands on an address of the app's is handed over (default: a BroadcastChannel). */
  signInChannel?: { onmessage: ((e: { data: unknown }) => void) | null; close(): void } | null;
  /** The browser's Web Push (#292; default: this browser's). */
  push?: PushPort;
}

/** The kinds the app draws; anything else falls back. */
const KINDS = new Set<string>([
  "agent",
  "app",
  "calendar",
  "device",
  "files",
  "home",
  "list",
  "mail",
  "plug",
  "reminder",
  "settings",
  "timer",
]);
const kindOf = (k: string, fallback: IconKind): IconKind =>
  KINDS.has(k) ? (k as IconKind) : fallback;

/** A `Live` that maps a topic's value, the same object until the topic's value changes. */
function mapped<S, T>(source: OwnerLive<S | null>, map: (s: S) => T, empty: T): Live<T> {
  let raw: S | null = null;
  let out = empty;
  return {
    get: () => {
      const v = source.get();
      if (v !== raw) {
        raw = v;
        out = v === null ? empty : map(v);
      }
      return out;
    },
    subscribe: (fn) => source.subscribe(fn),
  };
}

const EMPTY_SETTINGS: Settings = {
  roles: [],
  secrets: { store: "…", bound: "", strongest: false, others: [] },
  leaves: "",
};

export const toShrimp = (s: ShrimpItem): Shrimp => ({
  id: s.id,
  name: s.name,
  where: s.where,
  ...(s.battery !== undefined ? { battery: s.battery } : {}),
  online: s.online,
  ...(s.updatesOnly ? { updatesOnly: true } : {}),
  showing: s.showing || "Nothing on its screen",
  brief: s.brief || "Nothing yet",
  asks: s.asks,
  ...(s.firmware ? { firmware: s.firmware } : {}),
  ...(s.networks ? { networks: true as const } : {}),
});

/** The `updates` topic as the screens take it; null for a hub that does not check at all. */
export function toUpdates(u: UpdatesState): Updates {
  const sys = u.system ?? null;
  return {
    version: u.current.version,
    can: sys?.can ?? { ok: false, text: u.summary },
    settings: u.settings,
    channels: u.channels,
    ...(u.zone ? { zone: u.zone } : {}),
    checking: u.checking,
    last: u.last,
    summary: u.summary,
    question: sys?.question
      ? {
          version: sys.question.version,
          scope: sys.question.scope,
          text: sys.question.text,
        }
      : null,
    later: sys?.later ?? null,
    run: sys?.run
      ? {
          id: sys.run.id,
          version: sys.run.version,
          from: sys.run.from,
          by: sys.run.by,
          started: sys.run.started,
          ended: sys.run.ended,
          phase: sys.run.phase,
          hub: sys.run.hub,
          shrimps: sys.run.shrimps,
          text: sys.run.text,
        }
      : null,
    held: sys?.held ?? null,
    rest: sys?.rest ?? null,
  };
}

export const toApp = (a: AppItem): App => ({
  id: a.id,
  name: a.name,
  kind: kindOf(a.kind, "app"),
  on: a.on,
  state: a.state,
  next: a.next,
  by: a.by,
});

export const toConnection = (c: ConnectionItem): Connection => ({
  id: c.id,
  name: c.name,
  kind: kindOf(c.kind, "plug"),
  what: c.what,
  state: c.state,
  tools: c.tools.map((t) => ({
    id: t.id,
    title: t.title,
    changes: t.changes,
    mode: t.mode,
    ...(t.request ? { request: t.request } : {}),
  })),
  signIn: c.signIn,
  auth: c.auth,
  ...(c.problem ? { problem: c.problem } : {}),
});

/** An ask as the screens take it: its two answers (no-side first, yes-side last). */
export function toAsk(a: AskItem): Ask {
  const first = a.options[0] ?? { label: "No", value: "no" };
  const last = a.options[a.options.length - 1] ?? first;
  return {
    id: a.id,
    from: a.from,
    kind: kindOf(a.kind, a.source === "app" ? "app" : "agent"),
    question: a.question,
    ...(a.headline ? { headline: a.headline } : {}),
    on: a.on,
    at: a.at,
    options: [first, last],
    ...(a.detail ? { detail: a.detail } : {}),
    ...(a.loosening ? { loosening: a.loosening } : {}),
    ...(a.rev !== undefined ? { rev: a.rev } : {}),
    ...(a.answered
      ? {
          answered: {
            value: a.answered.value,
            by: a.answered.by,
            ...(a.answered.name ? { shrimp: a.answered.name } : {}),
          },
        }
      : {}),
  };
}

export const toSettings = (s: SettingsState): Settings => ({
  roles: s.roles.map((r): Role => ({
    id: r.id,
    title: r.title,
    what: r.what,
    provider: r.provider === "none" ? "Off" : r.provider,
    via: r.via,
    model: r.model,
    ...(r.address ? { address: r.address } : {}),
    choices: r.choices,
  })),
  secrets: s.secrets,
  leaves: s.leaves,
  ...(s.headlines ? { headlines: s.headlines } : {}),
  ...(s.playback ? { playback: s.playback } : {}),
});

/** The sentence for a link the hub ended for good. */
export function refusal(code: string, hub: string): Extract<LinkState, { kind: "refused" }> {
  switch (code) {
    case "not-paired":
      return {
        kind: "refused",
        reason: "removed",
        fix: `${hub} doesn't know this phone any more. Add it again with openshrimp device invite on your hub's computer.`,
      };
    case "version":
      return {
        kind: "refused",
        reason: "version",
        fix: "The app and your hub don't match: one of them is too old. Update the hub, then reload the app.",
      };
    case "wrong-hub":
      return {
        kind: "refused",
        reason: "other",
        fix: "Another hub answers at this address than the one this phone was added to.",
      };
    default:
      return {
        kind: "refused",
        reason: "other",
        fix: "Your hub turned this phone away. Add it again with openshrimp device invite on your hub's computer.",
      };
  }
}

const CODES: Record<string, HubErrorCode> = {
  unknown: "unknown",
  invalid: "invalid",
  "not-found": "not-found",
  conflict: "conflict",
  refused: "refused",
  timeout: "timeout",
  unavailable: "unreachable",
};

export class RealHubClient implements HubClient {
  readonly kind = "hub" as const;
  readonly hub: Live<HubInfo>;
  readonly shrimps: Live<Shrimp[]>;
  readonly apps: Live<App[]>;
  readonly connections: Live<Connection[]>;
  readonly asks: Live<Ask[]>;
  readonly settings: Live<Settings>;
  readonly notifications: Live<Notifications>;
  readonly updates: Live<Updates | null>;
  readonly pages: Live<Inbox>;
  readonly livePage: Live<PageView | null>;
  pageSession: PageSession | null = null;

  private readonly link: OwnerPort;
  private readonly push: PushPort;
  private pushKey: Promise<string> | null = null;
  /** Bumped when the browser's side may have changed (a permission asked). */
  private pushLocal = 0;
  /** This run turned notifications off: the hub's push key changed and renewing needs a press. */
  private pushLapsed = false;
  /**
   * Raised by every press of the Notifications switch: a renewal at start that began before a
   * press stops at its next step, so it never undoes what the press set.
   */
  private pushPress = 0;
  private readonly pushListeners = new Set<() => void>();
  private readonly hubName: string;
  private readonly visibility: Visibility;
  private readonly screens = new Map<string, Live<ShrimpScreen | null>>();
  private readonly visibilityHooks = new Set<() => void>();
  private readonly events = new Set<(e: HubEvent) => void>();
  private readonly book = new NetworkBook((shrimp, action) =>
    this.req("networks", { shrimp, action }),
  );
  private readonly offs: (() => void)[] = [];
  private readonly signIns = new Map<string, { redirect: string; finish: (a: string) => void }>();
  private channel: RealOptions["signInChannel"];
  /** The shrimps arrived since the hub last welcomed the phone. */
  private synced = false;
  /** The link has been up (and synced) once: a later `connecting` is reconnecting. */
  private everConnected = false;
  /** When the link last went away after it was up (ms); null while it is up. */
  private droppedAt: number | null = null;
  private versionRefused: LinkState | null = null;
  private infoMemo: { key: unknown[]; value: HubInfo } | null = null;

  constructor(o: RealOptions) {
    this.link = o.link;
    this.livePage = o.link.livePage;
    this.hubName = o.hubName;
    this.visibility = o.visibility ?? documentVisibility();
    const hubTopic = this.link.topic<HubState>("hub");
    const shrimps = this.link.topic<ShrimpItem[]>("shrimps");
    this.shrimps = mapped(shrimps, (l) => l.map(toShrimp), []);
    this.apps = mapped(this.link.topic<AppItem[]>("apps"), (l) => l.map(toApp), []);
    this.connections = mapped(
      this.link.topic<ConnectionItem[]>("connections"),
      (l) => l.map(toConnection),
      [],
    );
    this.asks = mapped(this.link.topic<AskItem[]>("asks"), (l) => l.map(toAsk), []);
    this.settings = mapped(this.link.topic<SettingsState>("settings"), toSettings, EMPTY_SETTINGS);
    this.updates = mapped(this.link.topic<UpdatesState>("updates"), toUpdates, null);
    const pages = this.link.topic<PagesState>("pages");
    this.pages = {
      get: () => (this.link.welcome && !this.link.supportsPages ? "unsupported" : pages.get()),
      subscribe: (fn) => {
        const topic = pages.subscribe(fn);
        const state = this.link.state.subscribe(fn);
        return () => {
          topic();
          state();
        };
      },
    };
    this.push = o.push ?? browserPush();
    let pushMemo: { key: unknown[]; value: Notifications } | null = null;
    this.notifications = {
      get: () => {
        const h = hubTopic.get();
        const support = this.push.support();
        const offered = h?.push !== undefined && this.can("push-subscribe");
        const key = [h?.push, support, offered, this.pushLocal];
        if (pushMemo && key.every((k, i) => k === pushMemo!.key[i])) return pushMemo.value;
        const value: Notifications = !offered
          ? { can: "hub", on: false, preview: false }
          : {
              can: support,
              ...h!.push!,
              ...(this.pushLapsed && !h!.push!.on && !h!.push!.pages ? { lapsed: true } : {}),
            };
        pushMemo = { key, value };
        return value;
      },
      subscribe: (fn) => {
        this.pushListeners.add(fn);
        const off = hubTopic.subscribe(fn);
        return () => {
          this.pushListeners.delete(fn);
          off();
        };
      },
    };
    this.hub = {
      get: () => {
        const st = this.link.state.get();
        const h = hubTopic.get();
        const key = [st, h, this.synced, this.versionRefused, this.droppedAt];
        if (this.infoMemo && key.every((k, i) => k === this.infoMemo!.key[i]))
          return this.infoMemo.value;
        const name = h?.name ?? this.link.welcome?.hub.name ?? this.hubName;
        const value: HubInfo = {
          name,
          version: h?.version ?? this.link.welcome?.hub.version ?? "",
          link: this.linkState(st, name),
          ...(h?.phone ? { phone: h.phone } : {}),
        };
        this.infoMemo = { key, value };
        return value;
      },
      subscribe: (fn) => {
        const a = this.link.state.subscribe(fn);
        const b = hubTopic.subscribe(fn);
        const c = shrimps.subscribe(fn);
        return () => {
          a();
          b();
          c();
        };
      },
    };

    // The link's state: a welcome starts a new sync; a hub of another vocabulary is refused.
    this.offs.push(
      this.link.state.subscribe(() => {
        const st = this.link.state.get();
        this.pageSession =
          st.kind === "connected" &&
          this.link.supportsLivePages &&
          Number.isSafeInteger(st.welcome.now)
            ? { offsetMs: st.welcome.now - Date.now() }
            : null;
        if (st.kind !== "connected") this.synced = false;
        if (st.kind !== "connected" && this.everConnected) this.droppedAt ??= Date.now();
        if (st.kind === "connected") {
          if (st.welcome.owner !== OWNER_VERSION) {
            this.versionRefused = refusal("version", st.welcome.hub.name);
            this.link.stop();
          }
        }
      }),
    );
    this.offs.push(
      shrimps.subscribe(() => {
        if (this.link.state.get().kind === "connected") {
          this.synced = this.everConnected = true;
          this.droppedAt = null;
        }
      }),
    );
    // Held for as long as the client runs: the home stack and the events need them.
    for (const live of [this.hub, this.apps, this.settings, this.updates, this.pages])
      this.offs.push(live.subscribe(noop));
    this.watchAsks();
    this.watchConnections();
    this.watchPush(hubTopic);
    this.offs.push(
      this.link.on((e) => {
        if (e.kind === "pairing" && e.step === "closed")
          this.emit({ kind: "pairing-closed", session: e.session });
      }),
    );
    this.offs.push(this.visibility.subscribe(() => this.visibilityHooks.forEach((f) => f())));

    // A sign-in whose redirect is an address of the app's: the tab it landed in hands it here.
    this.channel =
      o.signInChannel !== undefined
        ? o.signInChannel
        : typeof BroadcastChannel === "function"
          ? (new BroadcastChannel(SIGN_IN_CHANNEL) as unknown as RealOptions["signInChannel"])
          : null;
    if (this.channel)
      this.channel.onmessage = (e) => {
        const address = (e.data as { address?: unknown } | null)?.address;
        if (typeof address !== "string") return;
        for (const s of this.signIns.values())
          if (matchesRedirect(address, s.redirect)) return s.finish(address);
      };
  }

  start(): void {
    this.link.start();
  }

  stop(): void {
    this.offs.splice(0).forEach((f) => f());
    this.channel?.close();
    this.link.stop();
  }

  can(op: string): boolean {
    const w = this.link.welcome;
    return w ? w.ops.includes(op) : true;
  }

  // ---- state --------------------------------------------------------------------------------

  private linkState(st: OwnerLinkState, name: string): LinkState {
    if (this.versionRefused) return this.versionRefused;
    const since = this.droppedAt !== null ? { since: this.droppedAt } : {};
    switch (st.kind) {
      case "connected":
        return this.synced
          ? { kind: "connected" }
          : this.everConnected
            ? { kind: "lost", retryInMs: 0, ...since }
            : { kind: "connecting" };
      case "connecting":
        return this.everConnected
          ? { kind: "lost", retryInMs: 0, ...since }
          : { kind: "connecting" };
      case "lost":
        return { kind: "lost", retryInMs: st.retryInMs, ...since };
      case "refused":
        return refusal(st.code, name);
    }
  }

  screen(shrimp: string): Live<ShrimpScreen | null> {
    const cached = this.screens.get(shrimp);
    if (cached) return cached;
    const topic = this.link.topic<ScreenState>(`screen:${shrimp}`);
    const listeners = new Set<() => void>();
    let inner: (() => void) | null = null;
    const sync = () => {
      const want = listeners.size > 0 && this.visibility.visible();
      if (want && !inner) inner = topic.subscribe(() => listeners.forEach((f) => f()));
      if (!want && inner) {
        inner();
        inner = null;
      }
    };
    this.visibilityHooks.add(sync);
    let raw: ScreenState | null = null;
    let out: ShrimpScreen | null = null;
    const live: Live<ShrimpScreen | null> = {
      get: () => {
        const v = topic.get();
        if (v !== raw) {
          raw = v;
          out = v ? { scene: v.scene, widgets: v.widgets as Record<string, WidgetSpec> } : null;
        }
        return out;
      },
      subscribe: (fn) => {
        listeners.add(fn);
        sync();
        return () => {
          listeners.delete(fn);
          sync();
        };
      },
    };
    this.screens.set(shrimp, live);
    return live;
  }

  // ---- requests -----------------------------------------------------------------------------

  /** One request, refused here when the link is not up (never queued). */
  private async req<Op extends OwnerOp>(
    op: Op,
    args: Omit<Extract<OwnerRequest, { op: Op }>, "t" | "id" | "op">,
  ): Promise<OwnerResults[Op]> {
    const info = this.hub.get();
    if (info.link.kind !== "connected")
      throw new HubError(
        "not-connected",
        info.link.kind === "refused"
          ? info.link.fix
          : `Not connected to ${info.name}. This works again once the link is back.`,
      );
    if (!this.can(op))
      throw new HubError("unknown", `${info.name} can't do this yet: update the hub.`);
    try {
      return await this.link.request(op, args);
    } catch (e) {
      if (e instanceof OwnerRequestError)
        throw new HubError(CODES[e.code] ?? "refused", e.fix || "That did not work. Try again.");
      throw new HubError("unreachable", "That did not reach your hub. Try again.");
    }
  }

  openPage(pageId: string) {
    return this.req("page-open", { pageId });
  }

  watchPage(pageId: string) {
    return this.req("page-watch", { pageId });
  }

  unwatchPage(pageId: string, watchId: string) {
    // Cleanup can outlive the route, even across a second opening of the same letter.
    if (this.livePage.get()?.watchId === watchId)
      void this.req("page-unwatch", { pageId, watchId }).catch(noop);
  }

  async setPageRow(edit: RowEdit) {
    await this.req("page-set-row", edit);
  }

  readPage(pageId: string) {
    return this.req("page-read", { pageId });
  }

  keepPage(pageId: string, kept: boolean) {
    return this.req("page-keep", { pageId, kept });
  }

  async forgetShrimp(shrimp: string): Promise<void> {
    await this.req("forget-shrimp", { shrimp });
  }

  networks(shrimp: string): Live<Networks | null> {
    return this.book.live(shrimp);
  }

  changeNetworks(shrimp: string, action: NetworkAction): Promise<void> {
    return this.book.run(shrimp, action);
  }

  async pair(): Promise<PairingSession> {
    const { session } = await this.req("pair-open", {});
    let closed = false;
    const off = this.link.on((e) => {
      if (e.kind === "pairing" && e.session === session && e.step === "closed") closed = true;
    });
    return {
      isClosed: () => closed,
      submit: async (proof: PairProof): Promise<PairOutcome> => {
        if (closed) return { ok: false, reason: "closed" };
        const r = await this.req("pair-submit", {
          session,
          proof: proof.kind === "qr" ? { kind: "qr", address: proof.address.address } : proof,
        });
        if (r.ok) return { ok: true, shrimp: this.shrimpNamed(r.shrimp) };
        if (r.reason === "closed") closed = true;
        return r;
      },
      close: () => {
        off();
        if (!closed && this.link.state.get().kind === "connected")
          void this.link.request("pair-close", { session }).catch(() => {});
        closed = true;
      },
    };
  }

  private shrimpNamed(name: string): Shrimp {
    return (
      this.shrimps.get().find((s) => s.id === name) ?? {
        id: name,
        name,
        where: "Paired just now",
        online: true,
        showing: "Nothing on its screen yet",
        brief: "Nothing yet",
        asks: false,
      }
    );
  }

  async handOver(shrimp: string): Promise<void> {
    await this.req("hand-over", { shrimp });
  }

  async setAppOn(app: string, on: boolean): Promise<void> {
    await this.req("set-app", { app, on });
  }

  async signIn(connection: string): Promise<SignInStart> {
    const r = await this.req("sign-in-start", { connection });
    let settle: (v: { ok: true } | { ok: false; fix: string }) => void = () => {};
    const finished = new Promise<{ ok: true } | { ok: false; fix: string }>((res) => {
      settle = res;
    });
    const end = (v: { ok: true } | { ok: false; fix: string }) => {
      off();
      this.signIns.delete(r.attempt);
      settle(v);
    };
    const off = this.link.on((e) => {
      if (e.kind === "sign-in" && e.attempt === r.attempt)
        end(e.ok ? { ok: true } : { ok: false, fix: e.text });
    });
    const finish = async (address: string) => {
      const f = await this.req("sign-in-finish", { attempt: r.attempt, address });
      const v = f.ok ? ({ ok: true } as const) : ({ ok: false, fix: f.text } as const);
      if (f.ok) end(v);
      return v;
    };
    this.signIns.set(r.attempt, {
      redirect: r.redirect,
      finish: (a) => void finish(a).catch(() => {}),
    });
    return {
      url: r.url,
      site: r.site,
      redirect: r.redirect,
      finished,
      finish,
      cancel: () => {
        off();
        this.signIns.delete(r.attempt);
        if (this.link.state.get().kind === "connected")
          void this.link.request("sign-in-cancel", { attempt: r.attempt }).catch(() => {});
      },
    };
  }

  async setHeadlines(patch: { source?: HeadlineSource; style?: string }) {
    return (await this.req("set-headlines", patch)).applies;
  }

  async setPlayback(choice: PlaybackChoice): Promise<void> {
    await this.req("set-playback", choice);
  }

  async setApproval(connection: string, tool: string, mode: ToolMode): Promise<void> {
    await this.req("set-approval", { connection, tool, mode });
  }

  async answer(ask: string, value: string, rev?: number): Promise<AnswerOutcome> {
    // The revision only when the ask carried one: an older hub's strict schema refuses the field.
    return this.req("answer", { ask, value, ...(rev !== undefined ? { rev } : {}) });
  }

  async setRole(role: Role["id"], provider: string, model: string): Promise<void> {
    await this.req("set-role", { role, provider, model });
  }

  // ---- updates (round 10, moment 8; #270) -----------------------------------------------------

  async checkUpdates(): Promise<{ ok: boolean; text: string }> {
    return this.req("updates-check", {});
  }

  async setUpdateSettings(patch: UpdateSettingsPatch): Promise<string> {
    return (await this.req("updates-settings", patch)).said;
  }

  async startUpdate(version: string): Promise<string> {
    return (await this.req("updates-start", { version })).text;
  }

  async laterUpdate(version: string): Promise<string> {
    return (await this.req("updates-later", { version })).text;
  }

  async cancelUpdate(): Promise<string> {
    return (await this.req("updates-cancel", {})).text;
  }

  // ---- notifications (Web Push, #292) ----------------------------------------------------------

  /** The hub's VAPID key, asked once (asking turns nothing on). */
  private vapidKey(onLink = false): Promise<string> {
    this.pushKey ??= (onLink ? this.link.request("push-key", {}) : this.req("push-key", {})).then(
      (r) => r.key,
      (e: unknown) => {
        this.pushKey = null;
        throw e;
      },
    );
    return this.pushKey;
  }

  /** The Notifications screen is open: fetch the key now, so a press waits for less. */
  prepareNotifications(): void {
    if (this.hub.get().link.kind === "connected" && this.can("push-key"))
      void this.vapidKey().catch(() => {});
  }

  private pushChanged() {
    this.pushLocal++;
    for (const f of [...this.pushListeners]) f();
  }

  async setNotifications(
    on: boolean,
    preview: boolean,
    pages = this.notifications.get().pages,
  ): Promise<void> {
    this.pushPress++;
    const info = this.hub.get();
    // Checked before the permission is asked: never a prompt for a request that can't go out.
    if (info.link.kind !== "connected")
      throw new HubError(
        "not-connected",
        `Not connected to ${info.name}. This works again once the link is back.`,
      );
    const current = this.notifications.get();
    const guard = current.rev ? { rev: current.rev } : {};
    if (pages && current.pages === undefined)
      throw new HubError("unknown", "Update the hub to turn on page notifications.");
    if (!on && !pages) {
      await withPushLock(async () => {
        await this.req("push-unsubscribe", guard);
        await this.push.unsubscribe().catch(() => {});
      });
      this.pushChanged();
      return;
    }
    const prefs = pushPreferences(on, preview, pages);
    if (
      current.rev &&
      this.can("push-reduce") &&
      prefs.channels &&
      (!on || current.on) &&
      (!pages || current.pages) &&
      (!preview || current.preview)
    ) {
      const { rev } = await this.req("push-reduce", {
        rev: current.rev,
        channels: prefs.channels,
        preview,
      });
      // This press superseded any startup renewal. Refresh a rotated endpoint without
      // prompting or making the reduction depend on browser permission.
      if (rev && this.push.support() === "yes")
        void this.refreshReduced(rev, prefs).catch(() => {});
      return;
    }
    this.pushLapsed = false;
    let sub;
    try {
      sub = await this.push.subscribe(() => this.vapidKey());
    } catch (e) {
      this.pushChanged();
      if (e instanceof HubError) throw e;
      throw new HubError("refused", pushWords(e));
    }
    this.pushChanged();
    await this.req("push-subscribe", { ...sub, ...prefs, ...guard });
  }

  private async refreshReduced(rev: string, prefs: ReturnType<typeof pushPreferences>) {
    const cur = await this.push.current();
    if (!cur || (cur.key !== null && cur.key !== (await this.vapidKey()))) return;
    await this.req("push-subscribe", { ...cur.sub, ...prefs, rev });
  }

  async testNotification(): Promise<{ ok: boolean; text: string }> {
    return this.req("push-test", {});
  }

  /**
   * Keeps the browser and the hub telling the same story: once per run, when the hub says this
   * phone is on, the browser's subscription is sent again (a browser may have replaced it; the
   * hub says nothing when it is the same), or the hub is told it is off (the permission was taken
   * back). A subscription made with a key the hub no longer has (its push key was lost or
   * replaced: every push would fail) is made again with the present one; where the browser wants
   * a press for that, the hub is told it is off and the screen says why (`lapsed`), rather than
   * showing On while nothing arrives. And notifications of questions no longer open are closed
   * whenever the asks change.
   */
  private async resyncPush({
    on,
    preview,
    pages,
    rev,
  }: NonNullable<HubState["push"]>): Promise<void> {
    // Echo the original revision even on a failed renewal. A change in another tab can race
    // both browser work and the hub's asynchronous key checks. Older hubs have no such guard.
    const guard = rev ? { rev } : {};
    const press = this.pushPress;
    const superseded = () => {
      const now = this.notifications.get();
      return (
        this.pushPress !== press ||
        now.rev !== rev ||
        now.on !== on ||
        now.pages !== pages ||
        now.preview !== preview
      );
    };
    const cur = await this.push.current();
    if (superseded()) return;
    if (!cur) {
      await this.link.request("push-unsubscribe", guard);
      return;
    }
    let sub = cur.sub;
    // A browser that doesn't tell the key: sent as it is (the hub keeps it as before).
    if (cur.key !== null && this.can("push-key")) {
      // Straight on the link, like the requests around it: this runs as the link comes up.
      const key = await this.vapidKey(true);
      if (superseded()) return;
      if (cur.key !== key) {
        try {
          sub = await this.push.renew(key);
        } catch {
          if (superseded()) return;
          await this.link.request("push-unsubscribe", guard);
          this.pushLapsed = true;
          this.pushChanged();
          return;
        }
        if (superseded()) return;
      }
    }
    await this.link.request("push-subscribe", {
      ...sub,
      ...pushPreferences(on, preview, pages),
      ...guard,
    });
  }

  private watchPush(hubTopic: OwnerLive<HubState | null>) {
    let synced = false;
    this.offs.push(
      hubTopic.subscribe(() => {
        const h = hubTopic.get();
        if (
          synced ||
          !h?.push ||
          (!h.push.on && !h.push.pages) ||
          this.link.state.get().kind !== "connected"
        )
          return;
        synced = true;
        void this.resyncPush(h.push).catch(() => {});
      }),
    );
    let last = "";
    this.offs.push(
      this.asks.subscribe(() => {
        if (this.link.state.get().kind !== "connected") return;
        const open = this.asks
          .get()
          .filter((a) => !a.answered)
          .map((a) => a.id);
        const now = open.join("\0");
        if (now === last) return;
        last = now;
        void this.push.closeExcept(open).catch(() => {});
      }),
    );
  }

  on(listener: (e: HubEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }

  // ---- events from what changed --------------------------------------------------------------

  private emit(e: HubEvent) {
    for (const l of [...this.events]) l(e);
  }

  /** An ask that is new, or newly answered, between two values of `asks`. */
  private watchAsks() {
    let before: Map<string, Ask> | null = null;
    this.offs.push(
      this.asks.subscribe(() => {
        const now = this.asks.get();
        const prev = before;
        before = new Map(now.map((a) => [a.id, a]));
        if (!prev) return;
        for (const a of now) {
          const was = prev.get(a.id);
          if (!was && !a.answered) this.emit({ kind: "ask-arrived", ask: a });
          else if (a.answered && !was?.answered) this.emit({ kind: "ask-settled", ask: a });
        }
      }),
    );
  }

  private watchConnections() {
    let before: Map<string, Connection> | null = null;
    this.offs.push(
      this.connections.subscribe(() => {
        const now = this.connections.get();
        const prev = before;
        before = new Map(now.map((c) => [c.id, c]));
        if (!prev) return;
        for (const c of now)
          if (c.state === "signed-out" && prev.get(c.id)?.state === "connected")
            this.emit({ kind: "signed-out", connection: c });
      }),
    );
  }
}

const noop = () => {};

/** Older hubs accept only the original, strict question subscription. */
function pushPreferences(on: boolean, preview: boolean, pages?: boolean) {
  if (pages === undefined) return { preview };
  const channels = pages ? (on ? "both" : "pages") : "questions";
  return { preview, channels } as const;
}

/** Why notifications could not be turned on, in words. */
function pushWords(e: unknown): string {
  const reason = e instanceof PushRefused ? e.reason : "failed";
  switch (reason) {
    case "denied":
      return "Notifications are blocked for OpenShrimp. Allow them in your phone's settings, then try again.";
    case "install":
      return "On an iPhone, only the app on your Home Screen gets notifications: in Safari, Share › Add to Home Screen, then turn them on there.";
    case "unsupported":
      return "This browser can't show notifications from a web app.";
    default:
      return `This browser couldn't subscribe to notifications (${(e as Error).message}). Try again.`;
  }
}
