import { isInstalled, isIos } from "./support.ts";

/**
 * The browser's side of Web Push (#292): the permission, the subscription and the notifications
 * the service worker shows. Behind one small interface (`PushPort`), so the client and the tests
 * don't need a browser. The subscription itself is the browser's; the app keeps nothing of it.
 *
 * - **iOS** gives notifications only to an app added to the Home Screen (16.4 and newer), and
 *   asks for the permission only inside a press: `subscribe` calls `requestPermission` before
 *   anything else that waits, so the press it was called from still counts.
 * - A subscription is made with the hub's VAPID key (`applicationServerKey`) and
 *   `userVisibleOnly` (every push shows a notification: Safari and Chrome require it).
 */

/** Whether this phone can have notifications now, and if not, why. */
export type PushSupport =
  /** It can (the permission may still be asked). */
  | "yes"
  /** An iPhone's or iPad's Safari tab: only the app on the Home Screen gets notifications. */
  | "install"
  /** This browser has no Web Push (or no service worker: not a secure context). */
  | "unsupported"
  /** The permission was refused: only the phone's settings give it back. */
  | "blocked";

export interface SubscriptionJson {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** The browser's subscription and the VAPID key it was made with (null: the browser won't say). */
export interface CurrentSubscription {
  sub: SubscriptionJson;
  key: string | null;
}

export interface PushPort {
  support(): PushSupport;
  /** Ask for the permission (first, inside the press), then subscribe with the hub's key. */
  subscribe(key: () => Promise<string>): Promise<SubscriptionJson>;
  /**
   * Subscribe again with this key, without a press: only when the permission is already given,
   * and only where the browser allows it outside one. Throws `PushRefused` when it can't.
   */
  renew(key: string): Promise<SubscriptionJson>;
  /** The subscription the browser holds now, if any. */
  current(): Promise<CurrentSubscription | null>;
  unsubscribe(): Promise<void>;
  /** Close the notifications of questions that are no longer open. */
  closeExcept(open: readonly string[]): Promise<void>;
}

/** Why turning notifications on did not work, in words for the person. */
export class PushRefused extends Error {
  constructor(
    readonly reason: "denied" | "unsupported" | "install" | "failed",
    message: string,
  ) {
    super(message);
  }
}

const b64url = (buf: ArrayBuffer | null): string => {
  if (!buf) return "";
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64url = (t: string): Uint8Array<ArrayBuffer> => {
  const s = atob(t.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

const toJson = (s: PushSubscription): SubscriptionJson => ({
  endpoint: s.endpoint,
  p256dh: b64url(s.getKey("p256dh")),
  auth: b64url(s.getKey("auth")),
});

/** The subscription for key `k`: one made with it is kept, one made with another is replaced. */
async function withKey(r: ServiceWorkerRegistration, k: string): Promise<SubscriptionJson> {
  const had = await r.pushManager.getSubscription();
  const hadKey = had?.options.applicationServerKey ?? null;
  if (had && hadKey && b64url(hadKey) === k) return toJson(had);
  if (had) await had.unsubscribe().catch(() => false);
  try {
    const sub = await r.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: fromB64url(k),
    });
    return toJson(sub);
  } catch (e) {
    throw new PushRefused("failed", (e as Error).message);
  }
}

// Off holds this lock from the hub edit through browser cleanup. A second tab that
// already sees Off must wait for cleanup before reusing or creating a subscription.
export function withPushLock<T>(run: () => Promise<T>): Promise<T> {
  return globalThis.navigator?.locks?.request("openshrimp-push", run) ?? run();
}

/** The real browser's. */
export function browserPush(): PushPort {
  const registration = async () => {
    const r = await navigator.serviceWorker?.getRegistration();
    if (!r) throw new PushRefused("unsupported", "No service worker here.");
    return r;
  };
  const support = (): PushSupport => {
    const hasApi =
      typeof window !== "undefined" &&
      window.isSecureContext &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      typeof Notification !== "undefined";
    if (!hasApi)
      return typeof navigator !== "undefined" && isIos() && !isInstalled()
        ? "install"
        : "unsupported";
    if (Notification.permission === "denied") return "blocked";
    return "yes";
  };
  return {
    support,
    async subscribe(key) {
      const s = support();
      if (s !== "yes")
        throw new PushRefused(
          s === "blocked" ? "denied" : s,
          "Notifications are not possible here.",
        );
      // First, before anything else waits: iOS counts the press only for this call.
      const permission = await Notification.requestPermission();
      if (permission !== "granted")
        throw new PushRefused("denied", "Notifications were not allowed.");
      const [r, k] = await Promise.all([registration(), key()]);
      return withPushLock(() => withKey(r, k));
    },
    async renew(key) {
      if (support() !== "yes" || Notification.permission !== "granted")
        throw new PushRefused("denied", "The permission is not given.");
      return withPushLock(async () => withKey(await registration(), key));
    },
    async current() {
      if (support() === "unsupported" || support() === "install") return null;
      const r = await navigator.serviceWorker.getRegistration();
      const s = await r?.pushManager.getSubscription();
      if (!s) return null;
      const k = s.options.applicationServerKey;
      return { sub: toJson(s), key: k ? b64url(k) : null };
    },
    async unsubscribe() {
      const r = await navigator.serviceWorker?.getRegistration();
      const s = await r?.pushManager.getSubscription();
      await s?.unsubscribe();
    },
    async closeExcept(open) {
      const r = await navigator.serviceWorker?.getRegistration();
      if (!r?.getNotifications) return;
      const keep = new Set(open);
      for (const n of await r.getNotifications()) {
        const ask = (n.data as { ask?: unknown } | null)?.ask;
        if (typeof ask === "string" && !keep.has(ask)) n.close();
      }
    },
  };
}

/** No Web Push at all (a page without a browser, the server's render). */
export const noPush: PushPort = {
  support: () => "unsupported",
  subscribe: () => Promise.reject(new PushRefused("unsupported", "No Web Push here.")),
  renew: () => Promise.reject(new PushRefused("unsupported", "No Web Push here.")),
  current: async () => null,
  unsubscribe: async () => {},
  closeExcept: async () => {},
};
