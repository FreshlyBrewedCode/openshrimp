import type { Connections } from "../proxy.ts";
import { LoginError } from "./flow.ts";

/**
 * The hub's side of `openshrimp connection login | logout` (#137). The caller (server.ts) has
 * checked that the request came from this machine with the hub's local key, as for pairing.
 *
 *   POST   /api/connections/<name>/login        {scopes?}: start a sign-in → {id, authorizationUrl,
 *                                               redirect, scopes: [{scope, words}], client}
 *   GET    /api/connections/<name>/login/<id>   wait (up to 25 s) → {state: waiting|done|failed, text}
 *   POST   /api/connections/<name>/login/<id>   {address}: the address the browser ended on (pasted)
 *   DELETE /api/connections/<name>/login/<id>   give up
 *   POST   /api/connections/<name>/logout       → {removed, revoked, why?}
 *
 *   GET    /oauth/callback                      the browser's redirect, from this machine only,
 *                                               no key (a browser has none): the state binds it
 *                                               to one waiting sign-in, once
 *
 * A pasted address and the callback's query carry the code: they arrive in a body or a query
 * on loopback, are used once, and never reach a log.
 */
export const CONNECTIONS_API = "/api/connections";
export const WAIT_MS = 25_000;

export interface ApiContext {
  connections: Connections;
  /** `http://127.0.0.1:<port>`: where the browser comes back to. */
  redirectBase: () => string;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = (await req.json()) as unknown;
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function handleConnectionsApi(
  req: Request,
  path: string,
  ctx: ApiContext,
): Promise<Response> {
  const parts = path.slice(CONNECTIONS_API.length + 1).split("/");
  const [name, action, id] = parts;
  const signIns = ctx.connections.signIns;
  if (!name || parts.length > 3) return json({ error: "not found" }, 404);
  if (action === "login" && !id && req.method === "POST") {
    const b = await body(req);
    const scopes = Array.isArray(b.scopes)
      ? b.scopes.filter((s): s is string => typeof s === "string" && /^\S+$/.test(s))
      : undefined;
    try {
      const started = await signIns.start(
        name,
        ctx.connections.get(name),
        ctx.redirectBase(),
        scopes,
      );
      return json(started);
    } catch (e) {
      if (e instanceof LoginError) return json({ error: e.message }, 400);
      throw e;
    }
  }
  if (action === "login" && id) {
    if (req.method === "GET") {
      const p = signIns.logins.find(id);
      if (!p || p.name !== name) return json({ state: "failed", text: "no such sign-in" }, 404);
      const ended = await signIns.logins.wait(p, WAIT_MS);
      return json(
        ended.outcome
          ? { state: ended.outcome.ok ? "done" : "failed", text: ended.outcome.text }
          : { state: "waiting" },
      );
    }
    if (req.method === "POST") {
      const b = await body(req);
      if (typeof b.address !== "string" || b.address.length > 8192)
        return json({ error: "send {address}: the whole address the browser ended on" }, 400);
      const p = signIns.logins.get(id);
      if (!p || p.name !== name)
        return json({
          state: "failed",
          text: "this sign-in is not waiting any more: start it again",
        });
      const r = await signIns.finishPasted(id, b.address);
      return json({
        state: r.ok ? "done" : signIns.logins.get(id) ? "waiting" : "failed",
        text: r.text,
      });
    }
    if (req.method === "DELETE") {
      const p = signIns.logins.take(id);
      if (p) signIns.logins.end(p, false, "given up");
      return json({ ok: true });
    }
  }
  if (action === "logout" && !id && req.method === "POST") {
    try {
      const r = await signIns.logout(name);
      ctx.connections.dropUpstream(name);
      return json(r);
    } catch (e) {
      if (e instanceof LoginError) return json({ error: e.message }, 400);
      throw e;
    }
  }
  return json({ error: "not found" }, 404);
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, text: string, status: number): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px;color:#222;background:#fafafa}@media (prefers-color-scheme:dark){body{color:#eee;background:#161616}}h1{font-size:1.3rem}</style></head><body><h1>${escape(title)}</h1><p>${escape(text)}</p></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

/** The browser comes back here (the caller checked it came from this machine). */
export async function handleCallback(url: URL, ctx: ApiContext): Promise<Response> {
  const state = url.searchParams.get("state");
  const p = state ? ctx.connections.signIns.logins.takeByState(state) : null;
  if (!p)
    return page(
      "No sign-in is waiting for this",
      "This hub has no sign-in waiting for this address (it was used already, took longer than 10 minutes, or belongs to a hub on another machine). If you are signing in a hub on another machine: copy this page's whole address from the address bar into the prompt there.",
      400,
    );
  const r = await ctx.connections.signIns.finish(p, url.searchParams);
  return r.ok
    ? page(`Signed in to ${p.name}`, `${r.text} You can close this tab.`, 200)
    : page(
        `Signing in to ${p.name} failed`,
        `${r.text} Run openshrimp connection login ${p.name} to try again.`,
        400,
      );
}
