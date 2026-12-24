import { SecureLink } from "@openshrimp/link";
import {
  HUB_ID_BYTES,
  fromBase64url,
  OWNER_VERSION,
  PAGE_OPS,
  LIVE_PAGE_OPS,
  LivePageResponse,
  PageViewPush,
  isLivePageOp,
  offersPageRow,
  parseLivePageResult,
  type PageView,
  OwnerNetworkState,
  OwnerRequest,
  MAX_INBOX_PAGES,
  PagesState,
  PagesChange,
  isPageOp,
  parsePageResult,
  parseHubIntro,
  parseOwnerHubMessage,
  PROTOCOL_VERSION,
  signInPayload,
  toBase64url,
  type OwnerErrorCode,
  type OwnerEvent,
  type OwnerHubMessage,
  type OwnerOp,
  type OwnerResults,
  type OwnerWelcome,
  type Topic,
} from "@openshrimp/protocol";
import type { OwnerIdentity } from "./identity.ts";
import { frameOf, platformSocket, type HubPin, type LinkSource, type Socket } from "./socket.ts";

/** A value that changes, with subscribers: what React's `useSyncExternalStore` takes. */
export interface Live<T> {
  get(): T;
  /** Calls `listener` after every change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/** How the owner link stands. */
export type OwnerLinkState =
  | { kind: "connecting" }
  | { kind: "connected"; welcome: OwnerWelcome }
  /** The link dropped; it tries again by itself in `retryInMs`. */
  | { kind: "lost"; retryInMs: number }
  /** The hub said no for good (this phone was removed, is not a phone, too old): `fix` says what helps. */
  | { kind: "refused"; code: string; fix: string };

/** A request the hub answered with an error; `fix` is the sentence for the person. */
export class OwnerRequestError extends Error {
  constructor(
    readonly code: OwnerErrorCode,
    message: string,
    readonly fix: string,
  ) {
    super(message);
    this.name = "OwnerRequestError";
  }
}

export interface OwnerLinkOptions {
  /** `linkUrl(origin)`: `wss://<name>/device?v=3`. */
  url: string;
  link: LinkSource;
  identity: OwnerIdentity;
  /** The hub pinned at enrolment: `NK` to its key, its id in the signature. */
  pin: HubPin;
  /** The app and its version, for the hub's log. */
  app: string;
  open?: (url: string) => Socket;
  /** Waits before each reconnect, in order; the last repeats (default 0.5, 1, 2, 4, 8 s). */
  backoff?: readonly number[];
  /** A request waits this long for its answer, also while the link reconnects (default 20 s). */
  requestTimeoutMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

const BACKOFF_MS = [500, 1000, 2000, 4000, 8000] as const;

/** What the person reads when the hub ended the role for good. */
const REFUSAL_FIX: Record<string, string> = {
  "not-paired":
    "This phone isn't paired with the hub any more. Run openshrimp device invite on your hub's computer.",
  "not-a-phone":
    "This key is paired as a shrimp, not as a phone. Run openshrimp device invite again.",
  version: "The app and the hub don't match. Reload the app.",
  "sign-in": "The hub did not accept this phone's signature. Run openshrimp device invite again.",
  "wrong-hub":
    "Another hub answers at this address. Run openshrimp device invite on the right one.",
};

interface Pending {
  op: OwnerOp;
  message: OwnerRequest;
  resolve: (r: unknown) => void;
  reject: (e: Error) => void;
  cancel: () => void;
  sent: boolean;
}

interface TopicStore {
  /** Listeners of the Live values for this topic. */
  listeners: Set<() => void>;
  value: unknown;
  /** List topics: the items by id and their order. */
  items: Map<string, { id: string }> | null;
  order: string[];
  /** Subscribed on the hub (or asked to be). */
  wanted: boolean;
}

/**
 * The phone's side of the owner role (ADR 0014, section 4), without a page: connect with the
 * pinned hub and the phone's key, subscribe to the state, send requests, reconnect by itself.
 * The phone app's real `HubClient` is built on this class; the hub's tests drive it over real
 * sockets. Browser-safe: no Node API, the WebSocket and the link module are passed in.
 *
 * - **State:** `topic(name)` is a `Live` value. The first listener subscribes the topic on the
 *   hub, the last one leaving unsubscribes it; after a reconnect every topic still listened to
 *   is subscribed again and arrives as a fresh snapshot.
 * - **Requests:** `request(op, args)` resolves with the hub's result or rejects with an
 *   `OwnerRequestError`. Most wait for a connection up to the timeout. Page requests and
 *   `networks` (it can carry a password) never wait for a later connection or run against a hub
 *   that did not offer them.
 * - **Events:** `on(listener)` hears sign-ins and pairing sessions moving on.
 */
export class OwnerLink {
  private socket: Socket | null = null;
  private sealed: SecureLink | null = null;
  private timer: unknown = null;
  private running = false;
  private failures = 0;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly topics = new Map<string, TopicStore>();
  private readonly events = new Set<(e: OwnerEvent) => void>();
  private readonly stateListeners = new Set<() => void>();
  private current: OwnerLinkState = { kind: "connecting" };
  private readonly o: Required<Omit<OwnerLinkOptions, "open">> & Pick<OwnerLinkOptions, "open">;

  readonly state: Live<OwnerLinkState> = {
    get: () => this.current,
    subscribe: (fn) => {
      this.stateListeners.add(fn);
      return () => this.stateListeners.delete(fn);
    },
  };

  constructor(opts: OwnerLinkOptions) {
    this.o = {
      backoff: BACKOFF_MS,
      requestTimeoutMs: 20_000,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      ...opts,
    };
  }

  /** The welcome of the current link, when connected. */
  get welcome(): OwnerWelcome | null {
    return this.current.kind === "connected" ? this.current.welcome : null;
  }

  /** Check each welcome, including on reconnect to an older hub. */
  get supportsPages(): boolean {
    const w = this.welcome;
    return (
      this.running &&
      this.socket !== null &&
      this.sealed !== null &&
      w?.owner === OWNER_VERSION &&
      Array.isArray(w.ops) &&
      PAGE_OPS.every((op) => w.ops.includes(op))
    );
  }

  get supportsLivePages(): boolean {
    return this.supportsPages && LIVE_PAGE_OPS.every((op) => this.welcome!.ops.includes(op));
  }

  /** This hub can manage networks now (which shrimps: their items' `networks`). */
  get supportsNetworks(): boolean {
    const w = this.welcome;
    return (
      this.running &&
      this.socket !== null &&
      this.sealed !== null &&
      w?.owner === OWNER_VERSION &&
      Array.isArray(w.ops) &&
      w.ops.includes("networks")
    );
  }

  private view: PageView | null = null;
  private readonly viewListeners = new Set<() => void>();
  /** A watch is explicit. Listeners alone never open a page or resume a disconnected watch. */
  readonly livePage: Live<PageView | null> = {
    get: () => this.view,
    subscribe: (fn) => {
      this.viewListeners.add(fn);
      return () => this.viewListeners.delete(fn);
    },
  };

  private showView(view: PageView | null) {
    if (this.view === view) return;
    this.view = view;
    for (const fn of [...this.viewListeners]) fn();
  }

  /** Invalidate pending answers too, including a return to the same delivery. */
  private endWatch(except?: number) {
    for (const [id, p] of this.pending) {
      if (id === except || !isLivePageOp(p.op)) continue;
      this.pending.delete(id);
      p.cancel();
      p.reject(new OwnerRequestError("conflict", "watch ended", "Reopen this page."));
    }
    this.showView(null);
  }

  /** A failed opener has no verified UUID. Cancel it only on this socket, before
   * notifying callers, and never enqueue a cleanup for the next connection. */
  private abandon(pageId: string, watchId: string | { requestId: number }) {
    if (!this.supportsLivePages || !this.socket || !this.sealed) return;
    const message: OwnerRequest = {
      t: "req",
      id: this.nextId++,
      op: "page-unwatch",
      pageId,
      watchId,
    };
    try {
      this.socket.send(this.sealed.sealText(JSON.stringify(message)));
    } catch {
      this.socket.close();
    }
  }

  /** Newest first. Null until a fresh snapshot, or when the hub lacks pages. */
  readonly pages = this.topic<PagesState>("pages");

  start() {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  /** Close for good: pending requests fail, nothing reconnects. */
  stop() {
    this.running = false;
    this.showView(null);
    this.clearPages();
    if (this.timer !== null) this.o.clearTimer(this.timer);
    this.timer = null;
    const s = this.socket;
    this.socket = null;
    this.sealed = null;
    s?.close();
    for (const [id, p] of this.pending) {
      this.pending.delete(id);
      p.cancel();
      p.reject(new OwnerRequestError("unavailable", "stopped", "The app closed the link."));
    }
  }

  /** A topic's value, live (null until its first snapshot). */
  topic<T>(name: Topic): Live<T | null> {
    const store = this.store(name);
    return {
      get: () => store.value as T | null,
      subscribe: (fn) => {
        store.listeners.add(fn);
        if (!store.wanted) {
          store.wanted = true;
          if (this.current.kind === "connected") this.subscribeOnHub([name]);
        }
        return () => {
          store.listeners.delete(fn);
          if (store.listeners.size === 0 && store.wanted) {
            store.wanted = false;
            if (name === "pages") this.clearPages();
            if (this.current.kind === "connected" && (name !== "pages" || this.supportsPages))
              void this.request("unsubscribe", { topics: [name] }).catch(() => {});
          }
        };
      },
    };
  }

  /** Hear sign-ins and pairing sessions. Returns the unsubscribe. */
  on(fn: (e: OwnerEvent) => void): () => void {
    this.events.add(fn);
    return () => this.events.delete(fn);
  }

  /** One request; its result, or an `OwnerRequestError`. */
  request<Op extends OwnerOp>(
    op: Op,
    args: Omit<Extract<OwnerRequest, { op: Op }>, "t" | "id" | "op">,
  ): Promise<OwnerResults[Op]> {
    const id = this.nextId++;
    const message = { ...args, t: "req", id, op } as unknown as OwnerRequest;
    if (op === "networks") {
      if (!this.supportsNetworks)
        return Promise.reject(
          this.running && this.welcome
            ? new OwnerRequestError("unknown", "no networks", "Update the hub to manage networks.")
            : new OwnerRequestError(
                "unavailable",
                "not connected",
                "Reconnect to the hub and try again.",
              ),
        );
      // Refused here, so that no diagnostic about a password has to come back.
      if (!OwnerRequest.safeParse(message).success)
        return Promise.reject(
          new OwnerRequestError(
            "invalid",
            "invalid networks request",
            "This name or password can't be used.",
          ),
        );
    }
    if (
      (isLivePageOp(op) && !this.supportsLivePages) ||
      (!this.supportsPages &&
        (isPageOp(op) ||
          ((message.op === "subscribe" || message.op === "unsubscribe") &&
            message.topics.includes("pages"))))
    ) {
      return Promise.reject(
        this.running && this.welcome
          ? new OwnerRequestError("unknown", "no page inbox", "Pages aren't available on this hub.")
          : new OwnerRequestError(
              "unavailable",
              "not connected",
              "Reconnect to the hub and try again.",
            ),
      );
    }
    if (message.op === "page-unwatch" || message.op === "page-set-row") {
      if (
        !this.view ||
        this.view.watchId !== message.watchId ||
        this.view.pageId !== message.pageId ||
        this.view.state.kind === "gone" ||
        (message.op === "page-set-row" && !offersPageRow(this.view, message))
      )
        return Promise.reject(
          new OwnerRequestError("conflict", "stale view", "Check the latest page."),
        );
    }
    return new Promise((resolve, reject) => {
      const t = this.o.setTimer(() => {
        if (!this.pending.delete(id)) return;
        if (message.op === "page-watch") this.abandon(message.pageId, { requestId: id });
        reject(
          new OwnerRequestError(
            "timeout",
            `${op}: no answer`,
            "The hub did not answer in time. Try again.",
          ),
        );
      }, this.o.requestTimeoutMs);
      const p: Pending = {
        op,
        message,
        resolve: resolve as (r: unknown) => void,
        reject,
        cancel: () => this.o.clearTimer(t),
        sent: false,
      };
      this.pending.set(id, p);
      if (this.current.kind === "connected") this.transmit(p);
      // Notify only after sending. A listener can close the link or open another page.
      if (op === "page-watch" || op === "page-open" || op === "page-unwatch") this.endWatch(id);
    });
  }

  // ---------- the link ----------

  private setState(s: OwnerLinkState) {
    this.current = s;
    for (const fn of [...this.stateListeners]) fn();
  }

  private store(name: string): TopicStore {
    let s = this.topics.get(name);
    if (!s) {
      s = { listeners: new Set(), value: null, items: null, order: [], wanted: false };
      this.topics.set(name, s);
    }
    return s;
  }

  private transmit(p: Pending) {
    if (!this.sealed || !this.socket) return;
    p.sent = true;
    this.socket.send(this.sealed.sealText(JSON.stringify(p.message)));
  }

  private subscribeOnHub(names: string[]) {
    // Older hubs reject the entire subscribe request on a single unknown topic.
    const topics = names.filter((name) => name !== "pages") as Topic[];
    if (topics.length) void this.request("subscribe", { topics }).catch(() => {});
    if (!names.includes("pages") || !this.supportsPages) return;
    const socket = this.socket;
    void this.request("subscribe", { topics: ["pages"] }).catch(() => {
      const s = this.store("pages");
      if (socket === this.socket && this.supportsPages && s.wanted && s.value === null)
        this.clearPages({ unavailable: true });
    });
  }

  private clearPages(value: PagesState | null = null) {
    const s = this.store("pages");
    s.items = null;
    s.order = [];
    if (s.value === value) return;
    s.value = value;
    this.notify(s);
  }

  private connect() {
    if (!this.running) return;
    if (this.current.kind !== "connecting") this.setState({ kind: "connecting" });
    void (async () => {
      const mod = await this.o.link();
      if (!this.running) return;
      const hs = mod.DeviceHandshake.connect(this.o.pin.key);
      let socket: Socket;
      try {
        socket = (this.o.open ?? platformSocket)(this.o.url);
      } catch {
        return this.lost();
      }
      this.socket = socket;
      socket.binaryType = "arraybuffer";
      let link: SecureLink | null = null;
      let chain: Promise<unknown> = Promise.resolve();
      let refused = false;
      socket.onopen = () => socket.send(hs.frame1);
      socket.onerror = () => {};
      socket.onclose = () => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.sealed = null;
        if (!refused) this.lost();
      };
      const refuse = (code: string) => {
        refused = true;
        this.running = false;
        this.showView(null);
        this.clearPages();
        this.setState({ kind: "refused", code, fix: REFUSAL_FIX[code] ?? REFUSAL_FIX["sign-in"]! });
        for (const [id, p] of this.pending) {
          this.pending.delete(id);
          p.cancel();
          p.reject(new OwnerRequestError("refused", code, REFUSAL_FIX[code] ?? ""));
        }
        socket.close();
      };
      socket.onmessage = (e) => {
        const frame = frameOf(e.data);
        if (!frame) return socket.close();
        chain = chain.then(async () => {
          if (this.socket !== socket) return;
          try {
            if (!link) {
              const est = hs.finish(frame);
              const intro = parseHubIntro(new TextDecoder().decode(est.payload));
              const hubId = intro.ok ? fromBase64url(intro.message.hubId, HUB_ID_BYTES) : null;
              const hash = est.hash;
              link = new SecureLink(est.takeLink());
              est.free();
              if (!hubId || toBase64url(hubId) !== toBase64url(this.o.pin.hubId))
                return refuse("wrong-hub");
              this.sealed = link;
              const payload = signInPayload({
                v: PROTOCOL_VERSION,
                hubId,
                nonce: hash,
                key: this.o.identity.key,
              });
              const sig = await this.o.identity.sign(payload);
              if (this.socket !== socket) return;
              socket.send(
                link.sealText(
                  JSON.stringify({
                    t: "owner-hello",
                    v: PROTOCOL_VERSION,
                    owner: OWNER_VERSION,
                    app: this.o.app.slice(0, 64),
                    key: toBase64url(this.o.identity.key),
                    sig: toBase64url(sig),
                  }),
                ),
              );
              return;
            }
            const plain = link.open(frame);
            if (plain.kind !== "text") return;
            const r = parseOwnerHubMessage(plain.text);
            if (r.ok) this.handle(r.message, refuse);
          } catch {
            socket.close();
          }
        });
      };
    })().catch(() => this.lost());
  }

  private lost() {
    if (!this.running) return;
    const b = this.o.backoff;
    const wait = b[Math.min(this.failures, b.length - 1)]!;
    this.failures++;
    this.showView(null);
    this.setState({ kind: "lost", retryInMs: wait });
    // Requests that went out on the dead socket may never be answered: send them again later
    // only if the hub never saw them is unknowable, so they fail; those not sent yet wait.
    for (const [id, p] of this.pending)
      if (p.sent) {
        this.pending.delete(id);
        p.cancel();
        p.reject(
          new OwnerRequestError(
            "unavailable",
            `${p.op}: the link dropped`,
            "The link dropped. Try again.",
          ),
        );
      }
    this.timer = this.o.setTimer(() => {
      this.timer = null;
      this.connect();
    }, wait);
  }

  private handle(m: OwnerHubMessage, refuse: (code: string) => void) {
    switch (m.t) {
      case "owner-welcome": {
        this.endWatch();
        this.failures = 0;
        this.clearPages();
        this.setState({ kind: "connected", welcome: m });
        const wanted = [...this.topics].filter(([, s]) => s.wanted).map(([n]) => n);
        if (wanted.length) this.subscribeOnHub(wanted);
        for (const p of this.pending.values()) if (!p.sent) this.transmit(p);
        return;
      }
      case "owner-error":
        return refuse(m.code);
      case "res": {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        p.cancel();
        const req = p.message;
        if (req.op === "page-watch" || req.op === "page-unwatch" || req.op === "page-set-row") {
          const invalid = new OwnerRequestError(
            "invalid",
            "invalid live response",
            "This page couldn't be verified.",
          );
          const response = LivePageResponse.safeParse(m);
          const discard = () => {
            if (req.op === "page-watch") this.abandon(req.pageId, { requestId: req.id });
            p.reject(invalid);
          };
          if (!response.success) return discard();
          if (!response.data.ok) {
            const { code, message, fix } = response.data.error;
            return p.reject(new OwnerRequestError(code, message, fix));
          }
          const result = parseLivePageResult(req, response.data.result);
          if (!result) return discard();
          if ("state" in result) this.showView(result);
          return p.resolve(result);
        }
        if (req.op === "networks") {
          // Only what the schema knows reaches the app: a field too many could be a password.
          const response = LivePageResponse.safeParse(m);
          const result =
            response.success && response.data.ok
              ? OwnerNetworkState.safeParse(response.data.result)
              : null;
          if (result?.success) return p.resolve(result.data);
          if (response.success && !response.data.ok) {
            const { code, message, fix } = response.data.error;
            return p.reject(new OwnerRequestError(code, message, fix));
          }
          return p.reject(
            new OwnerRequestError(
              "invalid",
              "invalid networks response",
              "The answer couldn't be read. Look at the list before you try again.",
            ),
          );
        }
        if (m.ok && (req.op === "page-open" || req.op === "page-read" || req.op === "page-keep")) {
          const result = parsePageResult(req, m.result);
          if (!result)
            return p.reject(
              new OwnerRequestError(
                "invalid",
                "invalid page response",
                "This page couldn't be verified.",
              ),
            );
          return p.resolve(result);
        }
        if (m.ok) p.resolve(m.result);
        else p.reject(new OwnerRequestError(m.error.code, m.error.message, m.error.fix));
        return;
      }
      case "page-view": {
        const current = this.view;
        if (!current || current.state.kind === "gone" || m.view?.watchId !== current.watchId)
          return;
        const parsed = PageViewPush.safeParse(m);
        if (!parsed.success || parsed.data.view.pageId !== current.pageId) {
          this.abandon(current.pageId, current.watchId);
          return this.endWatch();
        }
        this.showView(parsed.data.view);
        return;
      }
      case "snapshot": {
        const s = this.store(m.topic);
        if (m.topic === "pages") {
          if (!s.wanted || !this.supportsPages) return;
          const state = PagesState.safeParse(m.data);
          if (!state.success || !Array.isArray(state.data))
            return this.clearPages({ unavailable: true });
          m.data = state.data;
        }
        if (Array.isArray(m.data)) {
          s.items = new Map((m.data as { id: string }[]).map((i) => [i.id, i]));
          s.order = (m.data as { id: string }[]).map((i) => i.id);
          s.value = [...m.data];
        } else s.value = m.data;
        return this.notify(s);
      }
      case "change": {
        const s = this.store(m.topic);
        if (m.topic === "pages") {
          if (!s.wanted || !this.supportsPages) return;
          const change = PagesChange.safeParse(m);
          if (!change.success) return this.clearPages({ unavailable: true });
          if (!s.items) {
            // A bad frame discarded our baseline. Only a new valid change prompts a
            // resubscription, so a malformed snapshot cannot cause a request loop.
            this.subscribeOnHub(["pages"]);
            return;
          }
          m = change.data;
        }
        if (m.data !== undefined) s.value = m.data;
        else {
          const items = (s.items ??= new Map());
          for (const id of m.del ?? []) items.delete(id);
          for (const item of m.set ?? []) {
            if (!items.has(item.id) && !m.order) s.order.push(item.id);
            items.set(item.id, item);
          }
          if (m.order) s.order = [...m.order];
          s.order = s.order.filter((id) => items.has(id));
          if (
            m.topic === "pages" &&
            (items.size > MAX_INBOX_PAGES || items.size !== s.order.length)
          )
            return this.clearPages({ unavailable: true });
          s.value = s.order.map((id) => items.get(id)!);
        }
        return this.notify(s);
      }
      case "event":
        for (const fn of [...this.events]) fn(m.event);
        return;
    }
  }

  private notify(s: TopicStore) {
    for (const fn of [...s.listeners]) fn();
  }
}
