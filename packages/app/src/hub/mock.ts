import {
  offersPageRow,
  type PageOpenResult,
  type PageReading,
  type PageUpdateResult,
  type PageView,
} from "@openshrimp/protocol";
import {
  NetworkBook,
  passwordProblem,
  ssidProblem,
  WIFI_MAX,
  type NetworkAction,
  type Networks,
} from "./networks.ts";
import { liveFixture, sentFixture } from "./sent-fixture.ts";
import {
  APPS,
  ASKS,
  askSpec,
  BEDSIDE,
  updatesFixture,
  updateVersions,
  type UpdateFixture,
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
  updateLink,
  networksFixture,
  wifiOnly,
  type NetworkFlag,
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
  type Inbox,
  type Notifications,
  type PageSession,
  type PairingSession,
  type PairOutcome,
  type PairProof,
  type PlaybackChoice,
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
  /**
   * The update moment it starts in (`?updates=`, round 10's board): adds Bedside, and the
   * versions of that moment. Unset: up to date, the fixture's shrimps.
   */
  updates?: UpdateFixture;
  /**
   * Spoken replies (`?playback=`): `on`, `missing` (no voice is installed: turning them on is
   * refused), `none` (a hub without them). Unset: off, every voice installed.
   */
  playback?: PlaybackFlag[];
  /** The `networks` fixture's Desk (#383, `?networks=`): what it has saved, how remote access is. */
  networks?: NetworkFlag[];
  /** Each step of signing in to Tailscale takes this long (ms). Default 2500. */
  enrolStepMs?: number;
  /** A simulated update's steps take this long each (ms). Default 1500. */
  updateStepMs?: number;
}

export const PLAYBACK_FLAGS = ["on", "missing", "none"] as const;
export type PlaybackFlag = (typeof PLAYBACK_FLAGS)[number];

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
  readonly pages: Value<Inbox>;
  pageSession: PageSession | null = null;
  readonly livePage = new Value<PageView | null>(null);
  private parts: PageReading[] = [];
  private opening = 0;
  private readonly deliveries: ReturnType<typeof sentFixture>;
  readonly apps: Value<App[]>;
  readonly connections: Value<Connection[]>;
  readonly asks: Value<Ask[]>;
  readonly settings: Value<Settings>;
  readonly notifications: Value<Notifications>;
  readonly updates: Value<Updates | null>;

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
  private readonly boards = new Map<string, Networks>();
  /** Raised by every change to remote access: a sign-in under way then stops. */
  private enrolment = 0;
  private readonly book = new NetworkBook((shrimp, action) => this.askBoard(shrimp, action));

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
    if ((o.updates && list.length) || fixture === "networks") list.push(BEDSIDE);
    if (fixture === "networks") {
      const flags = o.networks ?? [];
      list.splice(
        0,
        2,
        flags.includes("offline") ? { ...DESK, online: false } : { ...DESK, networks: true },
        { ...BEDSIDE, networks: true },
      );
      this.boards.set("desk", networksFixture(flags));
      this.boards.set("bedside", wifiOnly());
    }
    const moment = o.updates ?? "current";
    const versions = updateVersions(moment);
    this.shrimps = new Value(
      list.map((s) => {
        const fw = versions.firmware[s.id];
        return fw ? { ...s, firmware: fw } : { ...s };
      }),
    );
    this.updates = new Value<Updates | null>(updatesFixture(moment, t));
    this.hub.set({ ...this.hub.get(), version: versions.hub });
    this.base.set("desk", {
      screen: screenOf(
        "pasta",
        timerSpec("Pasta", t + (12 * 60 + 40) * 1000 - 200, "Ends at 18:52"),
        false,
      ),
      showing: DESK.showing,
      brief: DESK.brief,
    });
    this.base.set("bedside", {
      screen: screenOf("reminders", remindersSpec(), false),
      showing: BEDSIDE.showing,
      brief: BEDSIDE.brief,
    });
    this.base.set("sim", {
      screen: screenOf("reminders", remindersSpec(), false),
      showing: SIMULATOR.showing,
      brief: SIMULATOR.brief,
    });
    if (fixture === "live") {
      const delivery = liveFixture(t);
      this.deliveries = [delivery];
      this.parts = delivery.parts;
      this.later(12 * 60_000, () => {
        this.setReadings(
          this.parts.map((p) =>
            p.kind === "countdown" && p.status === "running"
              ? { ...p, status: "completed", revision: p.revision + 1 }
              : p,
          ),
        );
      });
    } else this.deliveries = fixture === "sent" ? sentFixture(t) : [];
    this.pages = new Value<Inbox>(this.deliveries.map((d) => d.summary));
    this.apps = new Value(APPS.map((a) => ({ ...a })));
    const mail = fixture === "ask" || fixture === "busy";
    this.connections = new Value(connections(mail));
    const { playback, ...settings } = structuredClone(SETTINGS);
    this.settings = new Value<Settings>(
      playback && !o.playback?.includes("none")
        ? {
            ...settings,
            playback: {
              ...playback,
              enabled: o.playback?.includes("on") ?? false,
              ready: !o.playback?.includes("missing"),
            },
          }
        : settings,
    );
    this.notifications = new Value<Notifications>({
      can: "yes",
      on: false,
      preview: false,
      pages: false,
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

    // The hub restarting into the new release: the link is away for a moment (`?updates=restarting`).
    this.later(this.latency, () => this.setLink(updateLink(moment, this.now())));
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

  private async delivery(id: string) {
    const link = this.hub.get().link;
    if (link.kind !== "connected")
      throw new HubError("not-connected", "Wait for the hub to reconnect.");
    await this.wait();
    if (this.hub.get().link !== link) throw new HubError("unreachable", "The link dropped.");
    const inbox = this.pages.get();
    if (!Array.isArray(inbox)) throw new HubError("unreachable", "The inbox is unavailable.");
    return { inbox, summary: inbox.find((s) => s.id === id) };
  }

  async openPage(id: string): Promise<PageOpenResult> {
    this.opening++;
    this.livePage.set(null);
    const { summary } = await this.delivery(id);
    const page = this.deliveries.find((d) => d.summary.id === id)?.page;
    return summary && page ? { gone: false, summary, page } : { gone: true };
  }

  async watchPage(pageId: string): Promise<PageView> {
    const opening = ++this.opening;
    this.livePage.set(null);
    const { summary } = await this.delivery(pageId);
    if (opening !== this.opening) throw new HubError("conflict", "Reopen this page.");
    const view: PageView = {
      pageId,
      watchId: crypto.randomUUID(),
      state: !summary
        ? { kind: "gone" }
        : this.parts.length
          ? { kind: "live", parts: this.parts }
          : { kind: "static" },
    };
    this.livePage.set(view);
    return view;
  }

  unwatchPage(pageId: string, watchId: string) {
    const view = this.livePage.get();
    if (view?.pageId === pageId && view.watchId === watchId) this.livePage.set(null);
  }

  async setPageRow(edit: RowEdit) {
    const { summary } = await this.delivery(edit.pageId);
    if (!summary || !offersPageRow(this.livePage.get(), edit))
      throw new HubError("conflict", "Check the latest list and try again.");
    this.setReadings(
      this.parts.map((p) =>
        p.kind === "list" && p.partId === edit.partId
          ? {
              ...p,
              revision: p.revision + 1,
              rows: p.rows.map((r) => (r.rowId === edit.rowId ? { ...r, done: edit.done } : r)),
            }
          : p,
      ),
    );
  }

  /** Simulate a change at the hub, even while the phone is away. */
  setReadings(parts: PageReading[]) {
    this.parts = parts;
    const view = this.livePage.get();
    if (view?.state.kind === "live") this.livePage.set({ ...view, state: { kind: "live", parts } });
  }

  readPage(id: string) {
    return this.updatePage(id);
  }

  keepPage(id: string, kept: boolean) {
    return this.updatePage(id, kept);
  }

  private async updatePage(id: string, keep?: boolean): Promise<PageUpdateResult> {
    const { inbox, summary } = await this.delivery(id);
    if (!summary) return { gone: true };
    const readAt = keep === undefined ? (summary.readAt ?? this.now()) : summary.readAt;
    const kept = keep ?? summary.kept;
    const expiresAt = !kept && readAt !== null ? readAt + 7 * 86_400_000 : null;
    if (expiresAt !== null && expiresAt <= this.now()) {
      this.pages.set(inbox.filter((s) => s !== summary));
      return { gone: true };
    }
    const updated = { ...summary, readAt, kept, expiresAt };
    this.pages.set(inbox.map((s) => (s === summary ? updated : s)));
    return { gone: false, summary: updated };
  }

  async forgetShrimp(id: string): Promise<void> {
    await this.wait();
    if (!this.shrimps.get().some((s) => s.id === id))
      throw new HubError("not-found", "That shrimp is not paired any more.");
    this.shrimps.set(this.shrimps.get().filter((s) => s.id !== id));
  }

  networks(shrimp: string): Live<Networks | null> {
    return this.book.live(shrimp);
  }

  changeNetworks(shrimp: string, action: NetworkAction): Promise<void> {
    return this.book.run(shrimp, action);
  }

  /** What the hub and the board check, in the same order. */
  private async askBoard(id: string, action: NetworkAction): Promise<Networks> {
    const { name, link } = this.hub.get();
    if (link.kind !== "connected")
      throw new HubError(
        "not-connected",
        `Not connected to ${name}. This works again once the link is back.`,
      );
    await this.wait();
    const s = this.shrimps.get().find((x) => x.id === id);
    const b = this.boards.get(id);
    if (!s || !b) throw new HubError("not-found", "That shrimp is not paired any more.");
    if (!s.networks || this.o.networks?.includes("fail"))
      throw new HubError("unreachable", `${s.name} did not answer. Try again.`);
    const refuse = (fix: string) => {
      throw new HubError("refused", fix);
    };
    switch (action.kind) {
      case "list":
        break;
      case "save": {
        const { ssid, password } = action;
        const bad = ssidProblem(ssid) ?? (password ? passwordProblem(password) : null);
        if (bad) throw new HubError("invalid", bad);
        const was = b.wifi.find((w) => w.ssid === ssid);
        if (was?.current) refuse(`${s.name} is on ${ssid} now.`);
        if (!was && b.wifi.length >= WIFI_MAX) refuse("All 8 places are taken.");
        const saved = { ssid, current: false, secured: password !== "" };
        this.setBoard(id, {
          wifi: was ? b.wifi.map((w) => (w === was ? saved : w)) : [...b.wifi, saved],
        });
        break;
      }
      case "forget": {
        const was = b.wifi.find((w) => w.ssid === action.ssid);
        if (!was) throw new HubError("not-found", `${s.name} doesn't have this network any more.`);
        if (was.current) refuse(`${s.name} is on ${was.ssid} now.`);
        this.setBoard(id, { wifi: b.wifi.filter((w) => w !== was) });
        break;
      }
      case "enable": {
        if (!b.tailnet.supported) refuse(`${s.name} has Wi-Fi only.`);
        if (!b.remoteAvailable) refuse(`${name} isn't set up for remote access.`);
        const run = ++this.enrolment;
        this.setRemote(id, { enabled: true, state: "waiting" });
        const step = this.o.enrolStepMs ?? 2500;
        (["login", "connecting", "connected"] as const).forEach((state, i) =>
          this.later(step * (i + 1), () => {
            if (run === this.enrolment) this.setRemote(id, { state });
          }),
        );
        break;
      }
      case "disable":
      case "logout":
        this.enrolment++;
        this.setRemote(id, { enabled: false, state: "off", route: "lan" });
    }
    return structuredClone(this.boards.get(id)!);
  }

  private setBoard(id: string, patch: Partial<Networks>): void {
    this.boards.set(id, { ...this.boards.get(id)!, ...patch });
  }

  private setRemote(id: string, patch: Partial<Networks["tailnet"]>): void {
    this.setBoard(id, { tailnet: { ...this.boards.get(id)!.tailnet, ...patch } });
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

  async setNotifications(
    on: boolean,
    preview: boolean,
    pages = this.notifications.get().pages,
  ): Promise<void> {
    const n = this.notifications.get();
    if (
      (on || pages) &&
      ((!n.on && on) || (!n.pages && pages) || (!n.preview && preview)) &&
      n.can !== "yes"
    )
      throw new HubError(
        "refused",
        n.can === "blocked"
          ? "Notifications are blocked for OpenShrimp. Allow them in your phone's settings, then try again."
          : "This browser can't show notifications from a web app.",
      );
    await this.wait();
    const { lapsed: _lapsed, ...rest } = n;
    this.notifications.set({
      ...rest,
      on,
      preview: (on || !!pages) && preview,
      ...(pages !== undefined ? { pages } : {}),
    });
  }

  async testNotification(): Promise<{ ok: boolean; text: string }> {
    await this.wait();
    const { on, pages } = this.notifications.get();
    return on || pages
      ? { ok: true, text: "Sent. It should show in a moment." }
      : { ok: false, text: "Notifications are off for this phone." };
  }

  // ---- updates ---------------------------------------------------------------------------------

  async checkUpdates(): Promise<{ ok: boolean; text: string }> {
    const u = this.mustUpdates();
    this.updates.set({ ...u, checking: true });
    await this.wait(2);
    const text = u.question
      ? u.summary
      : `Up to date: ${u.version} is the newest on the ${u.settings.channel === "stable" ? "stable" : "pre-release"} channel.`;
    this.updates.set({
      ...this.mustUpdates(),
      checking: false,
      last: { at: this.now(), ok: true, text },
    });
    return { ok: true, text };
  }

  async setUpdateSettings(patch: UpdateSettingsPatch): Promise<string> {
    await this.wait();
    const u = this.mustUpdates();
    const settings = {
      ...u.settings,
      ...(patch.check !== undefined ? { check: patch.check } : {}),
      ...(patch.at !== undefined ? { at: patch.at ?? "04:07", atDefault: patch.at === null } : {}),
      ...(patch.channel ? { channel: patch.channel } : {}),
      ...(patch.automatic !== undefined ? { automatic: patch.automatic } : {}),
    };
    this.updates.set({ ...u, settings });
    if (patch.automatic === true)
      return "Automatic updates are on: a new release is installed at the daily check's time, the hub first, then the shrimps.";
    if (patch.automatic === false) return "Automatic updates are off: each update asks you first.";
    if (patch.check === false)
      return "The daily check is off: this hub calls GitHub only when you ask it to check.";
    if (patch.channel)
      return patch.channel === "stable"
        ? "This hub follows the stable channel."
        : "This hub follows the pre-release channel.";
    return `The daily check runs at ${settings.at} (this hub's local time).`;
  }

  async startUpdate(version: string): Promise<string> {
    await this.wait();
    const u = this.mustUpdates();
    const offered = u.question?.version ?? u.later?.version ?? u.rest?.version;
    if (u.run && u.run.ended === null)
      throw new HubError("conflict", "An update is under way already.");
    if (offered !== version) throw new HubError("conflict", "No update is on offer now.");
    this.simulateRun(version, u.rest && !u.question ? u.rest.shrimps : null);
    return `Updating to ${version}: the hub first, then every shrimp.`;
  }

  async laterUpdate(version: string): Promise<string> {
    await this.wait();
    const u = this.mustUpdates();
    const until = this.now() + 12 * 3600_000;
    this.updates.set({ ...u, question: null, later: { version, until } });
    return `Later: ${version} is asked about again tomorrow.`;
  }

  async cancelUpdate(): Promise<string> {
    await this.wait();
    const u = this.mustUpdates();
    if (!u.run || u.run.ended !== null) throw new HubError("conflict", "No update is under way.");
    this.updates.set({
      ...u,
      run: {
        ...u.run,
        phase: "cancelled",
        ended: this.now(),
        shrimps: u.run.shrimps.map((x) =>
          x.step === "updated" || x.step === "current"
            ? x
            : {
                name: x.name,
                step: "not-started",
                text: "not started: cancelled",
              },
        ),
        text: "Cancelled: the shrimps not started stay as they are.",
      },
    });
    return "Cancelled.";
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

  async setHeadlines(patch: {
    source?: HeadlineSource;
    style?: string;
  }): Promise<"now" | "restart"> {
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
    // A hub that started with a broken brain.json takes it at its next start.
    return h.problem ? "restart" : "now";
  }

  async setPlayback(choice: PlaybackChoice): Promise<void> {
    await this.wait();
    const s = this.settings.get();
    if (!s.playback) throw new HubError("unknown", "Your hub can't speak replies.");
    if (choice.enabled && !s.playback.ready)
      throw new HubError(
        "refused",
        "That voice is not installed. Run openshrimp voice playback-setup on your hub's computer.",
      );
    this.settings.set({ ...s, playback: { ...choice, ready: s.playback.ready } });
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

  /**
   * A system update, simulated: the hub's step, its restart (the link drops for a moment and the
   * hub comes back on the new version), then the shrimps one by one, counting; one on a battery
   * waits for power. `only`: the shrimps left behind (a Yes for the hub's own version).
   */
  simulateRun(version: string, only: string[] | null = null): void {
    const step = this.o.updateStepMs ?? 1500;
    const names = this.shrimps
      .get()
      .filter((s) => s.firmware?.hash && (!only || only.includes(s.name)))
      .map((s) => s.name);
    const from = this.hub.get().version;
    const u0 = this.mustUpdates();
    const set = (run: Partial<NonNullable<Updates["run"]>>) => {
      const u = this.mustUpdates();
      this.updates.set({
        ...u,
        question: null,
        later: null,
        rest: null,
        run: { ...u.run!, ...run },
      });
    };
    this.updates.set({
      ...u0,
      question: null,
      later: null,
      rest: null,
      run: {
        id: `run-${this.now()}`,
        version,
        from,
        by: "owner",
        started: this.now(),
        ended: null,
        phase: only ? "shrimps" : "hub",
        hub: only ? "skipped" : "staging",
        shrimps: names.map((name) => ({
          name,
          step: "queued",
          text: "waits its turn",
        })),
        text: `Installing ${version}.`,
      },
    });
    let at = 0;
    const next = (ms: number, f: () => void) => {
      at += ms;
      this.later(at, f);
    };
    if (!only) {
      next(step, () =>
        set({
          hub: "installing",
          text: `Installing ${version} beside ${from}.`,
        }),
      );
      next(step, () => {
        set({
          phase: "restarting",
          hub: "restarting",
          text: `The hub restarts into ${version}.`,
        });
        this.setLink({ kind: "lost", retryInMs: step * 2 });
      });
      next(step * 2, () => {
        this.hub.set({ ...this.hub.get(), version });
        this.updates.set({ ...this.mustUpdates(), version });
        set({ phase: "shrimps", hub: "updated", text: `${version} runs.` });
        this.setLink({ kind: "connected" });
      });
    }
    const shrimps = () => this.mustUpdates().run!.shrimps;
    const patch = (name: string, x: Partial<NonNullable<Updates["run"]>["shrimps"][number]>) =>
      set({
        shrimps: shrimps().map((s) => (s.name === name ? { ...s, ...x } : s)),
      });
    for (const name of names) {
      const s = this.shrimps.get().find((x) => x.name === name)!;
      if (s.battery !== undefined && s.battery <= 50) {
        next(step / 2, () =>
          patch(name, {
            step: "waiting",
            text: `on a battery at ${s.battery} %: it updates once it is on the cable`,
          }),
        );
        continue;
      }
      next(step / 2, () => set({ text: `Updating ${name} to ${version}.` }));
      for (const p of [8, 21, 42, 63, 84, 100])
        next(step / 2, () => patch(name, { step: "updating", text: "counts", percent: p }));
      next(step, () => {
        const { percent: _p, ...rest } = shrimps().find((x) => x.name === name)!;
        set({
          shrimps: shrimps().map((x) =>
            x.name === name ? { ...rest, step: "updated", text: `now on ${version}` } : x,
          ),
        });
        this.shrimps.set(
          this.shrimps
            .get()
            .map((x) => (x.name === name ? { ...x, firmware: { version, hash: "5c25cc2" } } : x)),
        );
      });
    }
    next(step / 2, () => {
      const waits = shrimps().filter((x) => x.step === "waiting");
      set(
        waits.length
          ? {
              phase: "waiting",
              text: `Updated to ${version}; ${waits.map((w) => w.name).join(" and ")} ${waits.length > 1 ? "wait" : "waits"} for power.`,
            }
          : {
              phase: "done",
              ended: this.now(),
              text: `Updated to ${version}: the hub and ${names.length} ${names.length === 1 ? "shrimp" : "shrimps"}.`,
            },
      );
    });
  }

  /**
   * Starts over in an update moment (`?updates=` without a reload; the screenshots and the
   * console): Bedside joins, every shrimp gets that moment's firmware, the hub its version, and
   * the link drops while the hub restarts.
   */
  moment(f: UpdateFixture): void {
    const v = updateVersions(f);
    const list = this.shrimps.get();
    const all =
      list.length && !list.some((s) => s.id === "bedside") ? [...list, { ...BEDSIDE }] : list;
    this.shrimps.set(
      all.map((s) => {
        const fw = v.firmware[s.id];
        return fw ? { ...s, firmware: fw } : s;
      }),
    );
    this.updates.set(updatesFixture(f, this.now()));
    this.hub.set({
      ...this.hub.get(),
      version: v.hub,
      link: updateLink(f, this.now()),
    });
    this.refreshShrimps();
  }

  /** A shrimp went back mid-run (the round's board 5). */
  shrimpWentBack(name = "Desk"): void {
    const u = this.mustUpdates();
    if (!u.run) return;
    const from = u.run.from;
    this.updates.set({
      ...u,
      run: {
        ...u.run,
        phase: "stopped",
        ended: this.now(),
        shrimps: u.run.shrimps.map((x) =>
          x.name === name
            ? {
                name,
                step: "rolled-back",
                text: `${u.run!.version} lost the hub after its restart, so ${name} went back to ${from}`,
              }
            : x.step === "updated"
              ? x
              : {
                  name: x.name,
                  step: "not-started",
                  text: `not started: ${name} went back`,
                },
        ),
        text: `Stopped: ${name} went back to ${from}.`,
      },
    });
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

  private mustUpdates(): Updates {
    const u = this.updates.get();
    if (!u) throw new HubError("unknown", "Your hub can't do this yet: update the hub.");
    return u;
  }

  private setLink(link: HubInfo["link"]): void {
    // A link that drops says since when (the hub restarting gives up after a while).
    const was = this.hub.get().link;
    const l =
      link.kind === "lost" && link.since === undefined
        ? {
            ...link,
            since: was.kind === "lost" && was.since !== undefined ? was.since : this.now(),
          }
        : link;
    this.pageSession = l.kind === "connected" ? { offsetMs: this.now() - Date.now() } : null;
    this.hub.set({ ...this.hub.get(), link: l });
    if (!this.pageSession) this.livePage.set(null);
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
