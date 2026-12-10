import { existsSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

/**
 * The built design lab as static files, so one command and one URL give the simulator
 * (`openshrimp serve`). Read-only, GET only, nothing outside the directory (no `..`, no
 * symlink tricks beyond what the build put there). Vite's hashed files under `/assets/` cache
 * forever; everything else (index.html) is always re-checked.
 */

/** A lab build is there when its `index.html` is. */
export const hasLab = (dir: string): boolean => existsSync(join(dir, "index.html"));
/** The phone app's build (`packages/app/dist`), the same way. */
export const hasApp = hasLab;

/** Where the phone app is served (the lab stays at `/`; ADR 0014 leaves where both end up open). */
export const APP_PATH = "/app/";

/**
 * The phone app's content security policy: everything from the hub's own origin and nothing
 * else, no inline script or style (the app sets its colours through the CSS object model), no
 * frames, no plug-ins, no `<base>`, no forms that post. What an ask's detail carries (a mail, from
 * outside) is drawn as text under this policy, so it cannot act (ADR 0014, section 5).
 */
export const APP_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join("; ");

/** The headers every file of the app carries. No `Service-Worker-Allowed`: its worker's scope stays `/app/`. */
export const APP_HEADERS: Record<string, string> = {
  "Content-Security-Policy": APP_CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
};

/** `/app` and `/app/…` belong to the app: `/app` is sent to `/app/`, the rest is a file or a 404. */
export function serveApp(dir: string | null, req: Request, pathname: string): Response | null {
  if (pathname !== "/app" && !pathname.startsWith(APP_PATH)) return null;
  if (pathname === "/app")
    return new Response(null, { status: 308, headers: { Location: APP_PATH } });
  const file = dir ? serveStatic(dir, req, pathname.slice(APP_PATH.length - 1), APP_HEADERS) : null;
  if (file) return file;
  return new Response(
    JSON.stringify({
      error: dir
        ? "not found"
        : "the phone app is not built: run `bun run app:build` (or `bun run demo`)",
    }),
    { status: 404, headers: { "Content-Type": "application/json", ...APP_HEADERS } },
  );
}

export function serveStatic(
  dir: string,
  req: Request,
  pathname: string,
  headers: Record<string, string> = {},
): Response | null {
  if (req.method !== "GET") return null;
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (rel.includes("\0")) return null;
  const root = resolve(dir);
  const file = resolve(root, "." + (rel.endsWith("/") ? rel + "index.html" : rel));
  if (file !== root && !file.startsWith(root + sep)) return null;
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const cache = rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
  return new Response(Bun.file(file), {
    headers: { "Cache-Control": cache, ...headers },
  });
}
