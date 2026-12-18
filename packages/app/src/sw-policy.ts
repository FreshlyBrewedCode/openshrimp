/**
 * What the service worker may keep: the app's shell, and nothing else. The shell is the page,
 * the hashed code and styles under `assets/`, the fonts, the manifest and the icons, all under
 * the app's own path (`/app/`). Everything else passes through untouched and is never stored:
 * the hub's API (`/api/…`), the device link (`/device`), MCP (`/mcp`), `/health`, the lab at
 * `/`, any other origin, anything but GET. Private data (screens, asks, mail) reaches the app
 * over the link, never through this cache.
 */
export type Keep =
  /** The page and the files that name the app: from the network first, the cache offline. */
  | "shell"
  /** Hashed files that never change: from the cache first. */
  | "asset"
  | null;

export const CACHE_PREFIX = "openshrimp-app-";

/** The files cached at install, relative to the scope. */
export const PRECACHE = [
  "./",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

export function keep(url: URL, scope: URL, method: string): Keep {
  if (method !== "GET" || url.origin !== scope.origin) return null;
  if (!url.pathname.startsWith(scope.pathname)) return null;
  const rel = url.pathname.slice(scope.pathname.length);
  if (rel.includes("..")) return null;
  if (rel === "" || rel === "index.html" || rel === "manifest.webmanifest") return "shell";
  if (/^icons\/[\w.-]+\.(png|svg)$/.test(rel)) return "shell";
  if (/^assets\/[\w.-]+\.(js|css|woff2)$/.test(rel)) return "asset";
  return null;
}

/** The cache key: the page without its query (the dev route's flags), else the URL. */
export function cacheKey(url: URL, scope: URL): string {
  const rel = url.pathname.slice(scope.pathname.length);
  return rel === "" || rel === "index.html" ? scope.href : url.origin + url.pathname;
}

// ---------- notifications (Web Push, #292) ----------

/** What the worker shows for one push: the notification, and which questions are still open. */
export interface Shown {
  title: string;
  body: string;
  /** One notification per question or page delivery. */
  tag: string;
  /** The question a tap opens. */
  ask?: string;
  pageId?: string;
  /** The questions still open when it was sent: the worker closes the others' notifications. */
  open?: string[];
}

const text = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : null;

/**
 * Reads a push's plaintext (`PushMessage`, from `@openshrimp/protocol`) into what is shown. Every
 * push shows a notification (iOS takes the permission away from a page that receives one and
 * shows nothing), so what can't be read still shows a plain one. Text only.
 */
export function shownFor(data: unknown): Shown {
  const m = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  if (m.kind === "page") {
    if (!isPageId(m.pageId)) return shownFor(null);
    return {
      title: text(m.title, 80) ?? "OpenShrimp",
      body: text(m.body, 200) ?? "A page was sent to you.",
      tag: `page:${m.pageId}`,
      pageId: m.pageId,
    };
  }
  const ask = typeof m.ask === "string" && m.ask.length <= 128 ? m.ask : undefined;
  const open = Array.isArray(m.open)
    ? m.open.filter((x): x is string => typeof x === "string").slice(0, 50)
    : undefined;
  return {
    title: text(m.title, 80) ?? "OpenShrimp",
    body: text(m.body, 200) ?? "Something is waiting for you.",
    tag: ask ? `ask:${ask}` : m.kind === "test" ? "test" : "openshrimp",
    ...(ask ? { ask } : {}),
    ...(open ? { open } : {}),
  };
}

/** The part of the worker's registration a push uses. */
export interface PushRegistration {
  showNotification(title: string, o: NotificationOptions): Promise<void>;
  getNotifications(o?: { tag?: string }): Promise<{ data: unknown; close(): void }[]>;
}

/**
 * Show one push: first close the notifications of questions answered or withdrawn since (best
 * effort: if the list can't be had, they stay), then show this one, always (iOS punishes a push
 * that shows nothing).
 */
export async function showPush(reg: PushRegistration, shown: Shown, icon: string): Promise<void> {
  if (shown.open) {
    const open = new Set(shown.open);
    try {
      for (const n of await reg.getNotifications()) {
        const ask = (n.data as { ask?: unknown } | null)?.ask;
        if (typeof ask === "string" && !open.has(ask) && ask !== shown.ask) n.close();
      }
    } catch {
      /* the old ones stay; this one still shows */
    }
  }
  await reg.showNotification(shown.title, {
    body: shown.body,
    tag: shown.tag,
    data: shown.pageId ? { pageId: shown.pageId } : shown.ask ? { ask: shown.ask } : {},
    icon,
  });
}

// Keep the worker small. The inbox uses UUIDv4 delivery IDs.
const isPageId = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id);

/** Where a tap goes: one delivery, one question or the app's home. */
export function hashFor(ask: unknown, pageId?: unknown): string {
  if (isPageId(pageId)) return `#/sent/${pageId}`;
  return typeof ask === "string" && ask ? `#/asks/${encodeURIComponent(ask)}` : "#/";
}
