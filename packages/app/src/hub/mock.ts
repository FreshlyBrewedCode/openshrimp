import {
  APPS,
  ASKS,
  askSpec,
  connections,
  DESK,
  FIRST_CODE,
  HUB_NAME,
  NEXT_CODE,
  remindersSpec,
  screenOf,
  SETTINGS,
  SIMULATOR,
  timerSpec,
  TOOLS_OF,
  type Fixture,
} from "./fixtures.ts";
import {
  HubError,
  type AnswerOutcome,
  type App,
  type Ask,
  type Connection,
  type HeadlineSource,
  type HubClient,
  type HubEvent,
  type HubInfo,
  type Live,
  type Notifications,
  type PairingSession,
  type PairOutcome,
  type PairProof,
  type Role,
  type Settings,
  type Shrimp,
  type ShrimpScreen,
  type SignInStart,
  type ToolMode,
} from "./types.ts";

/** A value with subscribers. */
export class Value<T> implements Live<T> {
  private listeners = new Set<() => void>();
  constructor(private v: T) {}
  get = (): T => this.v;
  set(v: T): void {
    this.v = v;
    for (const l of [...this.listeners]) l();
  }
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
}

export interface MockOptions {
  fixture?: Fixture;
  /** Every request waits this long (ms); the link connects after it too. Default 350. */
  latencyMs?: number;
  /** The clock (ms since the epoch). */
  now?: () => number;
  /** An ask ("send") arrives this long after the start (the dev route's `?arrive=`). */
  askArrivesAfterMs?: number;
  /** The shrimp answers every open ask this long after it arrived (`?shrimp=`). */
  shrimpAnswersAfterMs?: number;
  /** Calendar's sign-in runs out this long after the start (`?expire=`). */
  signOutAfterMs?: number;
  /**
   * The sign-in finishes by itself this long after it started (as if finished at the hub's
   * computer). Unset: only the pasted address finishes it, as on the real hub.
   */
  signInMs?: number;
  /** Notifications on this phone (#292, `?notify=`): what the phone allows, and on or not. */
  notifications?: Partial<Notifications>;
}

/** How long an answered ask stays in `asks` (the device's "got it", `ANSWERED_MS`). */
export const SETTLE_MS = 1000;
const TRIES = 3;
/** The codes the mock's shrimp shows, one after another after each wrong code. */
const CODES = [FIRST_CODE, NEXT_CODE, "613058"];

/**
 * The hub, simulated: fixtures, latency, an arriving ask, a shrimp that answers first, a wrong
 * pairing code (then a new one), a sign-in that runs out. The dev route and the tests drive it
 * through the options and the methods under "Simulations".
 */
export class MockHubClient implements HubClient {
  readonly kind = "mock" as const;
  readonly hub: Value<HubInfo>;
  readonly shrimps: Value<Shrimp[]>;
  readonly apps: Value<App[]>;
  readonly connections: Value<Connection[]>;
  readonly asks: Value<Ask[]>;
  readonly settings: Value<Settings>;
  readonly notifications: Value<Notifications>;

  private readonly screens = new Map<string, Value<ShrimpScreen | null>>();
  private readonly base = new Map<
    string,
    { screen: ShrimpScreen; showing: string; brief: string }
  >();
  private readonly events = new Set<(e: HubEvent) => void>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly latency: number;
  private readonly now: () => number;
  private readonly o: MockOptions;
  private paired = 0;

  constructor(o: MockOptions = {}) {
    this.o = o;
    const fixture = o.fixture ?? "one";
    this.latency = o.latencyMs ?? 350;
    this.now = o.now ?? Date.now;
    const t = this.now();
    this.hub = new Value<HubInfo>({
      name: HUB_NAME,
      version: "0.1.0",
      link: { kind: "connecting" },
    });
    const two = fixture === "two" || fixture === "two-ask" || fixture === "busy";
    const list = fixture === "first-run" ? [] : two ? [DESK, SIMULATOR] : [DESK];
    this.shrimps = new Value(list.map((s) => ({ ...s })));
    this.base.set("desk", {
      screen: screenOf(
        "pasta",
        timerSpec("Pasta", t + (12 * 60 + 40) * 1000 - 200, "Ends at 18:52"),
        false,
      ),
      showing: DESK.showing,
      brief: DESK.brief,
    });
    this.base.set("sim", {
      screen: screenOf("reminders", remindersSpec(), false),
      showing: SIMULATOR.showing,
      brief: SIMULATOR.brief,
    });
    this.apps = new Value(APPS.map((a) => ({ ...a })));
    const mail = fixture === "ask" || fixture === "busy";
    this.connections = new Value(connections(mail));
    this.settings = new Value(structuredClone(SETTINGS));
    this.notifications = new Value<Notifications>({
      can: "yes",
      on: false,
      preview: false,
      ...o.notifications,
    });
    const asks: Ask[] = [];
    if (fixture === "ask") asks.push(ASKS.send(t - 5_000));
    if (fixture === "two-ask") asks.push(ASKS.trash(t - 120_000));
    if (fixture === "busy") asks.push(ASKS.send(t - 5_000), ASKS.archive(t - 60_000));
    this.asks = new Value(asks);
    if (fixture === "busy") {
      this.patchTool("mail", "archive", { request: "ask-archive" });
      this.patchConnection("calendar", { state: "signed-out" });
    }
    this.refreshShrimps();

    this.later(this.latency, () => this.setLink({ kind: "connected" }));
    if (o.askArrivesAfterMs !== undefined)
      this.later(o.askArrivesAfterMs, () => this.arriveAsk("send"));
    if (o.signOutAfterMs !== undefined)
      this.later(o.signOutAfterMs, () => this.signOut("calendar"));
    if (o.shrimpAnswersAfterMs !== undefined)
      for (const a of asks) this.later(o.shrimpAnswersAfterMs, () => this.shrimpAnswers(a.id));
  }

  // ---- HubClient ------------------------------------------------------------------------------

  screen(shrimp: string): Live<ShrimpScreen | null> {
    let v = this.screens.get(shrimp);
    if (!v) {
      v = new Value<ShrimpScreen | null>(this.screenOf(shrimp));
      this.screens.set(shrimp, v);
    }
    return v;
  }

  async forgetShrimp(id: string): Promise<void> {
    await this.wait();
    if (!this.shrimps.get().some((s) => s.id === id))
      throw new HubError("not-found", "That shrimp is not paired any more.");
    this.shrimps.set(this.shrimps.get().filter((s) => s.id !== id));
  }

  async pair(): Promise<PairingSession> {
    await this.wait();
    let code = FIRST_CODE;
    let failures = 0;
    let open = true;
    return {
      submit: async (proof: PairProof): Promise<PairOutcome> => {
        // The PAKE takes a round trip to the shrimp and back.
        await this.wait(2);
        if (!open) return { ok: false, reason: "no-shrimp" };
        if (failures >= TRIES) return { ok: false, reason: "paused" };
        if (proof.kind === "code" && proof.code !== code) {
          failures += 1;
          if (failures >= TRIES) return { ok: false, reason: "paused" };
          code = CODES[failures % CODES.length]!;
          return { ok: false, reason: "wrong-code", triesLeft: TRIES - failures };
        }
        open = false;
        return { ok: true, shrimp: this.addShrimp() };
      },
      close: () => {
        open = false;
      },
    };
  }

  async handOver(shrimp: string): Promise<void> {
    await this.wait();
    if (!this.shrimps.get().some((s) => s.id === shrimp))
      throw new HubError("not-found", "That shrimp is not paired any more.");
  }

  async setAppOn(id: string, on: boolean): Promise<void> {
    await this.wait();
    this.apps.set(
      this.apps
        .get()
        .map((a) =>
          a.id === id
            ? { ...a, on, state: on ? (a.id === "pomodoro" ? "Ready" : a.state) : "Paused" }
            : a,
        ),
    );
  }

  async signIn(id: string): Promise<SignInStart> {
    await this.wait();
    const c = this.connections.get().find((x) => x.id === id);
    if (!c) throw new HubError("not-found", "That connection is not known to your hub.");
    let settle: (v: { ok: true }) => void = () => {};
    const finished = new Promise<{ ok: true }>((resolve) => (settle = resolve));
    let done = false;
    const signedIn = () => {
      if (done) return;
      done = true;
      const now = this.connections.get().find((x) => x.id === id)!;
      this.patchConnection(id, {
        state: "connected",
        // Signing in again keeps what you set; a new connection starts with the defaults.
        tools: now.tools.length ? now.tools : (TOOLS_OF[id] ?? []).map((t) => ({ ...t })),
      });
      settle({ ok: true });
    };
    if (this.o.signInMs !== undefined) this.later(this.o.signInMs, signedIn);
    const redirect = "http://127.0.0.1:7970/oauth/callback";
    return {
      url: `https://${c.signIn.site}/sign-in`,
      site: c.signIn.site,
      redirect,
      finished,
      finish: async (address) => {
        await this.wait();
        if (!address.startsWith(redirect) || !/[?&]code=/.test(address))
          return {
            ok: false,
            fix: "That isn't the address the sign-in ended on. Copy the whole address from the browser.",
          };
        signedIn();
        return { ok: true };
      },
      cancel: () => {
        done = true;
      },
    };
  }

  async setApproval(connection: string, tool: string, mode: ToolMode): Promise<void> {
    await this.wait(0.5);
    const c = this.connections.get().find((x) => x.id === connection);
    const t = c?.tools.find((x) => x.id === tool);
    if (!c || !t) throw new HubError("not-found", "That tool is not there any more.");
    // Letting it run answers the agent's request for the same: the ask has nothing left to ask.
    if (mode === "runs" && t.request) this.settle(t.request, { value: "yes", by: "phone" });
    this.patchTool(connection, tool, { mode, request: mode === "runs" ? undefined : t.request });
  }

  async answer(id: string, value: string): Promise<AnswerOutcome> {
    await this.wait();
    const a = this.asks.get().find((x) => x.id === id);
    if (!a) throw new HubError("not-found", "This ask is gone: it was answered or taken back.");
    if (a.answered) {
      const label = a.options.find((o) => o.value === a.answered!.value)?.label ?? a.answered.value;
      return {
        counted: false,
        by: a.answered.by === "shrimp" ? (a.answered.shrimp ?? "Your shrimp") : "This phone",
        value: a.answered.value,
        label,
      };
    }
    this.settle(id, { value, by: "phone" });
    return { counted: true };
  }

  async setNotifications(on: boolean, preview: boolean): Promise<void> {
    const n = this.notifications.get();
    if (on && n.can !== "yes")
      throw new HubError(
        "refused",
        n.can === "blocked"
          ? "Notifications are blocked for OpenShrimp. Allow them in your phone's settings, then try again."
          : "This browser can't show notifications from a web app.",
      );
    await this.wait();
    const { lapsed: _lapsed, ...rest } = n;
    this.notifications.set({ ...rest, on, preview });
  }

  async testNotification(): Promise<{ ok: boolean; text: string }> {
    await this.wait();
    return this.notifications.get().on
      ? { ok: true, text: "Sent. It should show in a moment." }
      : { ok: false, text: "Notifications are off for this phone." };
  }

  async setRole(role: Role["id"], provider: string, model: string): Promise<void> {
    await this.wait();
    const s = this.settings.get();
    const r = s.roles.find((x) => x.id === role);
    const choice = r?.choices.find((c) => c.provider === provider);
    if (!r || !choice || !choice.models.includes(model))
      throw new HubError("conflict", "That model is not set up on your hub.");
    this.settings.set({
      ...s,
      roles: s.roles.map((x) =>
        x.id === role
          ? {
              ...x,
              provider,
              via: choice.via,
              model,
              address: provider === "Local model" ? "localhost:11434" : undefined,
            }
          : x,
      ),
    });
  }

  async setHeadlines(patch: { source?: HeadlineSource; style?: string }): Promise<"now"> {
    await this.wait();
    const s = this.settings.get();
    const h = s.headlines;
    if (!h) throw new HubError("refused", "Your hub can't change headlines from here.");
    const style = patch.style?.trim();
    if (style !== undefined && style.length > h.styleMax)
      throw new HubError("invalid", `Keep the style to ${h.styleMax} characters.`);
    this.settings.set({
      ...s,
      headlines: {
        ...h,
        ...(patch.source ? { source: patch.source, isDefault: false } : {}),
        ...(style !== undefined ? { style } : {}),
      },
    });
    return "now";
  }

  on(listener: (e: HubEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }

  // ---- Simulations ----------------------------------------------------------------------------

  /** An ask arrives (as an agent or an app would send it). */
  arriveAsk(which: keyof typeof ASKS): Ask {
    const a = ASKS[which](this.now());
    if (this.asks.get().some((x) => x.id === a.id)) return a;
    this.asks.set([a, ...this.asks.get()]);
    if (a.loosening) this.patchTool(a.loosening.connection, a.loosening.tool, { request: a.id });
    this.refreshShrimps();
    this.emit({ kind: "ask-arrived", ask: a });
    if (this.o.shrimpAnswersAfterMs !== undefined)
      this.later(this.o.shrimpAnswersAfterMs, () => this.shrimpAnswers(a.id));
    return a;
  }

  /** A shrimp that shows the ask answers it (by default with the yes-side). */
  shrimpAnswers(id: string, value?: string): void {
    const a = this.asks.get().find((x) => x.id === id);
    if (!a || a.answered) return;
    this.settle(id, { value: value ?? a.options[1].value, by: "shrimp", shrimp: a.on[0] });
  }

  /** A connection's sign-in runs out: it needs signing in again. */
  signOut(id: string): void {
    this.patchConnection(id, { state: "signed-out" });
    const c = this.connections.get().find((x) => x.id === id);
    if (c) this.emit({ kind: "signed-out", connection: c });
  }

  /** The link drops and comes back after `ms`. */
  dropLink(ms = 2000): void {
    this.setLink({ kind: "lost", retryInMs: ms });
    this.later(ms, () => this.setLink({ kind: "connected" }));
  }

  /** Stops every timer (tests). */
  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  // ---- inside ---------------------------------------------------------------------------------

  private settle(id: string, answered: NonNullable<Ask["answered"]>): void {
    const a = this.asks.get().find((x) => x.id === id);
    if (!a || a.answered) return;
    const done = { ...a, answered };
    this.asks.set(this.asks.get().map((x) => (x.id === id ? done : x)));
    if (a.loosening) {
      const yes = answered.value === a.options[1].value;
      this.patchTool(a.loosening.connection, a.loosening.tool, {
        request: undefined,
        ...(yes ? { mode: "runs" as const } : {}),
      });
    }
    this.emit({ kind: "ask-settled", ask: done });
    this.later(SETTLE_MS, () => {
      this.asks.set(this.asks.get().filter((x) => x.id !== id));
      this.refreshShrimps();
    });
  }

  private addShrimp(): Shrimp {
    this.paired += 1;
    const n = this.shrimps.get().length;
    const s: Shrimp = {
      id: `new-${this.paired}`,
      name: n === 0 ? "Shrimp" : `Shrimp ${n + 1}`,
      where: "Paired just now",
      online: true,
      showing: "Nothing on its screen yet",
      brief: "Nothing yet",
      asks: false,
    };
    this.base.set(s.id, {
      screen: { scene: { profile: "square-240", layout: "focus", panes: [] }, widgets: {} },
      showing: s.showing,
      brief: s.brief,
    });
    this.shrimps.set([...this.shrimps.get(), s]);
    this.refreshShrimps();
    return s;
  }

  /** Each shrimp shows the newest open ask on it, or its own widget. */
  private screenOf(id: string): ShrimpScreen | null {
    const s = this.shrimps.get().find((x) => x.id === id);
    const b = this.base.get(id);
    if (!s || !b) return null;
    const a = this.asks.get().find((x) => x.on.includes(s.name) && !x.answered);
    return a ? screenOf(a.id, askSpec(a), true) : b.screen;
  }

  private refreshShrimps(): void {
    const asks = this.asks.get().filter((a) => !a.answered);
    this.shrimps.set(
      this.shrimps.get().map((s) => {
        const b = this.base.get(s.id);
        const a = asks.find((x) => x.on.includes(s.name));
        return a
          ? { ...s, asks: true, showing: `Asks: ${a.question}`, brief: "Asks you" }
          : { ...s, asks: false, showing: b?.showing ?? s.showing, brief: b?.brief ?? s.brief };
      }),
    );
    for (const [id, v] of this.screens) v.set(this.screenOf(id));
  }

  private patchConnection(id: string, patch: Partial<Connection>): void {
    this.connections.set(this.connections.get().map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }

  private patchTool(
    connection: string,
    tool: string,
    patch: Partial<Connection["tools"][number]>,
  ): void {
    this.connections.set(
      this.connections
        .get()
        .map((c) =>
          c.id === connection
            ? { ...c, tools: c.tools.map((t) => (t.id === tool ? { ...t, ...patch } : t)) }
            : c,
        ),
    );
  }

  private setLink(link: HubInfo["link"]): void {
    this.hub.set({ ...this.hub.get(), link });
  }

  private emit(e: HubEvent): void {
    for (const l of [...this.events]) l(e);
  }

  private later(ms: number, f: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      f();
    }, ms);
    this.timers.add(t);
  }

  private wait(times = 1): Promise<void> {
    const ms = this.latency * times;
    return ms > 0 ? new Promise((r) => this.later(ms, r)) : Promise.resolve();
  }
}
