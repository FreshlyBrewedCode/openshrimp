import {
  CACHE_PREFIX,
  cacheKey,
  hashFor,
  keep,
  PRECACHE,
  showPush,
  shownFor,
} from "./sw-policy.ts";

/**
 * The app's service worker: installable, and the shell opens offline (it then says it cannot
 * reach the hub). It caches the shell only (`sw-policy.ts`). It is served from `/app/sw.js`, so
 * its scope is `/app/` at most: it can never take over the lab at `/` (the hub sends no
 * `Service-Worker-Allowed`).
 *
 * It also shows the notifications of Web Push (#292): one per push (iOS wants one for every
 * push), and a tap opens that question or page. It keeps nothing of them: no cache, no storage; what a
 * notification says lives in the phone's notification list only.
 */

// The few service worker types used, without the WebWorker lib (it clashes with DOM's).
interface ExtendableEvent extends Event {
  waitUntil(p: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  request: Request;
  respondWith(r: Promise<Response>): void;
}
interface PushEvent extends ExtendableEvent {
  data: { json(): unknown } | null;
}
interface NotificationEvent extends ExtendableEvent {
  notification: Notification;
}
interface WindowClient {
  url: string;
  focus(): Promise<WindowClient>;
  postMessage(m: unknown): void;
}
interface Worker {
  registration: {
    scope: string;
    showNotification(title: string, o: NotificationOptions): Promise<void>;
    getNotifications(o?: { tag?: string }): Promise<Notification[]>;
  };
  skipWaiting(): Promise<void>;
  clients: {
    claim(): Promise<void>;
    matchAll(o: { type: "window"; includeUncontrolled: boolean }): Promise<WindowClient[]>;
    openWindow(url: string): Promise<WindowClient | null>;
  };
  addEventListener(type: "install" | "activate", f: (e: ExtendableEvent) => void): void;
  addEventListener(type: "fetch", f: (e: FetchEvent) => void): void;
  addEventListener(type: "push", f: (e: PushEvent) => void): void;
  addEventListener(type: "notificationclick", f: (e: NotificationEvent) => void): void;
}
const sw = self as unknown as Worker;
declare const __BUILD__: string;
const CACHE = `${CACHE_PREFIX}${__BUILD__}`;
const scope = () => new URL(sw.registration.scope);

sw.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(PRECACHE.map((p) => new URL(p, scope()).href)))
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  const s = scope();
  const kind = keep(url, s, e.request.method);
  if (!kind) return; // the browser fetches it as if there were no worker
  const key = cacheKey(url, s);
  e.respondWith(kind === "asset" ? cacheFirst(e.request, key) : networkFirst(e.request, key));
});

async function cacheFirst(req: Request, key: string): Promise<Response> {
  const hit = await caches.match(key);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) void caches.open(CACHE).then((c) => c.put(key, res.clone()));
  return res;
}

async function networkFirst(req: Request, key: string): Promise<Response> {
  try {
    const res = await fetch(req);
    if (res.ok) void caches.open(CACHE).then((c) => c.put(key, res.clone()));
    return res;
  } catch (e) {
    const hit = await caches.match(key);
    if (hit) return hit;
    throw e;
  }
}

sw.addEventListener("push", (e) => {
  let data: unknown = null;
  try {
    data = e.data?.json() ?? null;
  } catch {
    /* not JSON: a plain notification still shows */
  }
  const shown = shownFor(data);
  e.waitUntil(showPush(sw.registration, shown, new URL("icons/icon-192.png", scope()).href));
});

sw.addEventListener("notificationclick", (e) => {
  const data = e.notification.data as { ask?: unknown; pageId?: unknown } | null;
  e.notification.close();
  const hash = hashFor(data?.ask, data?.pageId);
  e.waitUntil(
    (async () => {
      const s = scope();
      const open = (await sw.clients.matchAll({ type: "window", includeUncontrolled: true })).find(
        (c) => c.url.startsWith(s.href) && !new URL(c.url).searchParams.has("fixture"),
      );
      if (open) {
        // The app moves there itself (main.tsx): a page already open keeps its link.
        open.postMessage({ kind: "open", hash });
        await open.focus();
      } else await sw.clients.openWindow(new URL(hash, s).href);
    })(),
  );
});
