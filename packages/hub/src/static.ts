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
 *
 * Widened only as far as the link needs (ADR 0014, #156): `'wasm-unsafe-eval'` so the link's
 * WebAssembly (`@openshrimp/link`) may be compiled (it allows WebAssembly only, never `eval`),
 * and `connect-src` names the WebSocket of the page's own origin (`wss://<host>`, `ws://` on
 * loopback), which older Safari does not count as `'self'`.
 */
export const APP_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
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

/**
 * The design lab's policy (ADR 0014, section 5: the lab shares the app's origin, so its scripts
 * could use the phone's key, never read it): scripts only from the hub's own files (and the
 * WebAssembly they compile), no plug-ins, no `<base>`. Nothing else is fenced, so the lab works as
 * before; what this rules out is a script that is not one of the lab's own files.
 */
export const LAB_CSP = "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'";
export const LAB_HEADERS: Record<string, string> = {
  "Content-Security-Policy": LAB_CSP,
  "X-Content-Type-Options": "nosniff",
};

/** The policy for a page served under this `Host` (already checked against the allowed names). */
export function appCsp(host: string | null, https: boolean): string {
  if (!host || !/^[A-Za-z0-9.:[\]-]+$/.test(host)) return APP_CSP;
  return APP_CSP.replace(
    "connect-src 'self'",
    `connect-src 'self' ${https ? "wss" : "ws"}://${host}`,
  );
}

/** The headers every file of the app carries. No `Service-Worker-Allowed`: its worker's scope stays `/app/`. */
export const APP_HEADERS: Record<string, string> = {
  "Content-Security-Policy": APP_CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
};

/**
 * Whether the app may be served on this request (ADR 0014, section 1; open question 2, refused
 * by default): from this machine (loopback is a secure context), or through a proxy that says
 * the phone reached it over HTTPS (`X-Forwarded-Proto: https`, or `proto=https` in `Forwarded`;
 * `tailscale serve` sets them). Anything else is plain HTTP away from this machine: the app's own
 * code would travel in clear, and the camera, the service worker and a key no script can read
 * are missing there anyway.
 */
export function overHttps(headers: Headers): boolean {
  const xfp = headers.get("x-forwarded-proto");
  if (xfp) return xfp.split(",")[0]!.trim().toLowerCase() === "https";
  const fwd = headers.get("forwarded");
  if (fwd) return /(^|;)\s*proto="?https"?\s*(;|$)/i.test(fwd.split(",")[0]!);
  return false;
}

/** The page the app is refused with on plain HTTP: why, and what to open instead. */
function insecurePage(): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not a secure address</title></head><body style="font:17px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px"><h1 style="font-size:1.4rem">This address isn't secure</h1><p>OpenShrimp opens only over HTTPS, or on the hub's own computer. Open it through the address <code>openshrimp device invite</code> gives you on the hub's computer.</p></body></html>`;
  return new Response(html, {
    status: 403,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

/**
 * `/app` and `/app/…` belong to the app: `/app` is sent to `/app/`, the rest is a file or a 404.
 * `secure`: the request may have the app (`overHttps` or from this machine); otherwise every
 * path under `/app` gets the page that says why. `https`: the page's origin is HTTPS (for the
 * policy's `wss:`).
 */
export function serveApp(
  dir: string | null,
  req: Request,
  pathname: string,
  o: { secure?: boolean; https?: boolean } = {},
): Response | null {
  if (pathname !== "/app" && !pathname.startsWith(APP_PATH)) return null;
  if (o.secure === false) return insecurePage();
  if (pathname === "/app")
    return new Response(null, { status: 308, headers: { Location: APP_PATH } });
  const headers = {
    ...APP_HEADERS,
    "Content-Security-Policy": appCsp(req.headers.get("host"), o.https === true),
  };
  const file = dir ? serveStatic(dir, req, pathname.slice(APP_PATH.length - 1), headers) : null;
  if (file) return file;
  return new Response(
    JSON.stringify({
      error: dir
        ? "not found"
        : "the phone app is not built: run `bun run app:build` (or `bun run demo`)",
    }),
    { status: 404, headers: { "Content-Type": "application/json", ...headers } },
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
