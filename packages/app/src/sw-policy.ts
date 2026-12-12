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
