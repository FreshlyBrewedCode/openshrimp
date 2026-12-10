import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SAY_KEY_FILE } from "../../server.ts";
import { shortScope, type ScopeLine } from "./scopes.ts";

/**
 * `openshrimp connection login <name>` and `logout <name>` (#137). Both talk to the running hub
 * over loopback with its local key (`<data dir>/brain/say.key`), like `device pair`: the
 * sign-in's redirect lands on the hub's own listener, and the hub keeps the PKCE verifier and
 * stores the tokens. So they need the same `--port` and `--data-dir` as `serve`.
 *
 * **Two ways back from the browser, at once:**
 * - **The browser on this machine** (a desktop session): the CLI opens it (`xdg-open`, `open`),
 *   the provider redirects to `http://127.0.0.1:<port>/oauth/callback`, the hub finishes, the
 *   CLI sees it.
 * - **A hub reached over SSH** (no browser here): open the printed address on any machine;
 *   the browser ends on a `127.0.0.1` address that does not load there; copy that whole address
 *   from the address bar into the prompt. It is read without echo, sent in a request body:
 *   never in a command line, the shell's history or a log.
 *
 * The scopes are shown, in plain words where the hub knows them, before the browser opens.
 */
export const LOGIN_HELP = `  connection login <name> [--scope <s>]… [--no-browser]
                                 Sign in to an OAuth connection: shows what it asks for, opens the
                                 browser (or prints the address: paste back the address the browser
                                 ends on). Talks to the running hub (same --port, --data-dir)
  connection logout <name>       Sign out: revoke the sign-in where the server allows, remove it
`;

export interface LoginCliOptions {
  port: number;
  dataDir: string;
  out(line: string): void;
  err(line: string): void;
  scopes?: string[];
  noBrowser?: boolean;
  /**
   * Read the pasted address (no echo on a terminal). `GIVE_UP` for Ctrl-C / Ctrl-D; null when
   * the input ended or `signal` aborted (then only the browser's way is waited for).
   */
  ask?: (question: string, signal: AbortSignal) => Promise<string | null>;
  /** Open the browser; false when there is none. Tests replace it. */
  openBrowser?: (url: string) => boolean;
  /** How long one wait poll lasts on the hub's side is its own; tests shorten the CLI's pause. */
  pollPauseMs?: number;
}

type Call = (
  path: string,
  method: string,
  body?: unknown,
  signal?: AbortSignal,
) => Promise<{ status: number; body: Record<string, unknown> }>;

/** What `ask` returns for Ctrl-C or Ctrl-D: give up the sign-in. */
export const GIVE_UP = "\u0003";

function hubCall(o: LoginCliOptions): Call | null {
  const keyFile = join(o.dataDir, "brain", SAY_KEY_FILE);
  if (!existsSync(keyFile)) {
    o.err(
      `openshrimp: no running hub with this data dir (${keyFile} is missing): start it with openshrimp serve (the same --data-dir); signing in needs it`,
    );
    return null;
  }
  const key = readFileSync(keyFile, "utf8").trim();
  return async (path, method, body, signal) => {
    const res = await fetch(`http://127.0.0.1:${o.port}/api/connections/${path}`, {
      method,
      ...(signal ? { signal } : {}),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let b: Record<string, unknown> = {};
    try {
      b = (await res.json()) as Record<string, unknown>;
    } catch {
      // Not JSON: an empty body.
    }
    return { status: res.status, body: b };
  };
}

/** A desktop session here: a browser can be opened. */
export function hasBrowser(env: Record<string, string | undefined> = process.env): boolean {
  if (process.platform === "darwin") return !env.SSH_CONNECTION;
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/** Open the address in the person's browser (no shell); false when that is not possible here. */
export function openBrowser(url: string): boolean {
  if (!hasBrowser()) return false;
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  const found = Bun.which(cmd);
  if (!found) return false;
  try {
    const child = spawn(found, [url], { stdio: "ignore", detached: true, shell: false });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function printScopes(scopes: ScopeLine[], out: (l: string) => void) {
  if (!scopes.length) {
    out("It asks for what the server decides (it names no scopes).");
    return;
  }
  out("It asks for:");
  const w = Math.max(...scopes.map((s) => shortScope(s.scope).length));
  for (const s of scopes)
    out(`  ${shortScope(s.scope).padEnd(w)}  ${s.words ?? "(the hub has no words for this one)"}`);
}

export async function loginCommand(name: string, o: LoginCliOptions): Promise<number> {
  const call = hubCall(o);
  if (!call) return 1;
  let started;
  try {
    started = await call(`${encodeURIComponent(name)}/login`, "POST", { scopes: o.scopes ?? [] });
  } catch {
    o.err(
      `openshrimp: no hub answers on 127.0.0.1:${o.port} (start it with openshrimp serve, or pass its --port)`,
    );
    return 1;
  }
  if (started.status !== 200) {
    o.err(`openshrimp: ${String(started.body.error ?? `the hub answered ${started.status}`)}`);
    return 1;
  }
  const s = started.body as unknown as {
    id: string;
    authorizationUrl: string;
    redirect: string;
    scopes: ScopeLine[];
    client: string;
  };
  const how =
    {
      "pre-registered": "your registered client",
      "metadata-document": "a client metadata document",
      dynamic: "a client registered just now",
    }[s.client] ?? s.client;
  o.out(`Signing in to ${name} (with ${how}).`);
  printScopes(s.scopes, o.out);
  const opened = !o.noBrowser && (o.openBrowser ?? openBrowser)(s.authorizationUrl);
  o.out("");
  o.out(
    opened
      ? "Your browser opens this address (if it did not, open it yourself):"
      : "Open this address in a browser (on any machine):",
  );
  o.out(s.authorizationUrl);
  o.out("");
  o.out(
    opened
      ? `Sign in and allow. It comes back to the hub at ${s.redirect}.`
      : `Sign in and allow. The browser then ends on ${s.redirect}?… which may not load there: copy that whole address from the address bar.`,
  );
  const stop = new AbortController();
  const id = encodeURIComponent(s.id);
  const base = `${encodeURIComponent(name)}/login/${id}`;
  // Whichever comes first: the hub saw the callback, or the person pastes the address.
  const viaHub = (async (): Promise<{ ok: boolean; text: string } | null> => {
    while (!stop.signal.aborted) {
      let r;
      try {
        r = await call(base, "GET", undefined, stop.signal);
      } catch {
        if (stop.signal.aborted) return null;
        return { ok: false, text: "the hub stopped answering" };
      }
      const st = r.body.state;
      if (st === "done" || st === "failed")
        return { ok: st === "done", text: String(r.body.text ?? "") };
      if (r.status !== 200)
        return { ok: false, text: String(r.body.text ?? r.body.error ?? r.status) };
      if (o.pollPauseMs) await Bun.sleep(o.pollPauseMs);
    }
    return null;
  })();
  const ask = o.ask ?? askHidden;
  const viaPaste = (async (): Promise<{ ok: boolean; text: string } | null | "give-up"> => {
    for (;;) {
      const address = await ask(
        "Paste the address the browser ended on (it is not shown), or wait: ",
        stop.signal,
      );
      if (address === GIVE_UP) return "give-up";
      if (address === null) return null;
      if (!address.trim()) continue;
      o.out(`(received ${address.trim().length} characters)`);
      const r = await call(base, "POST", { address: address.trim() });
      if (r.body.state === "done") return { ok: true, text: String(r.body.text ?? "") };
      if (r.body.state === "failed") return { ok: false, text: String(r.body.text ?? "") };
      o.err(`openshrimp: ${String(r.body.text ?? r.body.error ?? "not taken")}`);
    }
  })();
  const first = await Promise.race([
    viaHub,
    // The input ended: wait for the browser's way alone.
    viaPaste.then((r) => (r === "give-up" ? null : (r ?? viaHub))),
  ]);
  stop.abort();
  if (!first) {
    await call(base, "DELETE").catch(() => {});
    o.err("openshrimp: given up; nothing was stored");
    return 1;
  }
  if (!first.ok) {
    o.err(`openshrimp: ${first.text}`);
    return 1;
  }
  o.out(first.text);
  o.out(`Try it: openshrimp connection tools ${name}`);
  return 0;
}

export async function logoutCommand(name: string, o: LoginCliOptions): Promise<number> {
  const call = hubCall(o);
  if (!call) return 1;
  let r;
  try {
    r = await call(`${encodeURIComponent(name)}/logout`, "POST", {});
  } catch {
    o.err(`openshrimp: no hub answers on 127.0.0.1:${o.port}`);
    return 1;
  }
  if (r.status !== 200) {
    o.err(`openshrimp: ${String(r.body.error ?? r.status)}`);
    return 1;
  }
  const b = r.body as { removed?: boolean; revoked?: boolean; why?: string };
  if (!b.removed && !b.revoked) {
    o.out(`${name} was not signed in.`);
    return 0;
  }
  o.out(
    b.revoked
      ? `Signed out of ${name}: the sign-in was revoked at the server and removed here.`
      : `Signed out of ${name} here. It was not revoked at the server (${b.why ?? "unknown"}): remove the hub's access in your account's settings there too.`,
  );
  return 0;
}

/**
 * Read a line without echo on a terminal (the address carries a one-use code); a plain line
 * from a pipe. Gives up when `signal` aborts (the browser finished first).
 */
export function askHidden(question: string, signal: AbortSignal): Promise<string | null> {
  const input = process.stdin;
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null);
    let value = "";
    let escape = false;
    const tty = Boolean(input.isTTY);
    const done = (v: string | null) => {
      input.off("data", onData);
      input.off("end", onEnd);
      signal.removeEventListener("abort", onAbort);
      if (tty) input.setRawMode(false);
      input.pause();
      if (tty) process.stderr.write("\n");
      resolve(v);
    };
    const onAbort = () => done(null);
    const onEnd = () => done(value || null);
    const onData = (chunk: Buffer | string) => {
      for (const ch of typeof chunk === "string" ? chunk : chunk.toString("utf8")) {
        if (escape) {
          if (/[A-Za-z~]/.test(ch)) escape = false;
          continue;
        }
        if (ch === "\r" || ch === "\n") return done(value);
        if (ch === "\u0003" || ch === "\u0004") return done(GIVE_UP);
        if (ch === "\u007f" || ch === "\b") value = [...value].slice(0, -1).join("");
        else if (ch === "\u001b") escape = true;
        else if (ch >= " ") value += ch;
      }
    };
    process.stderr.write(question);
    if (tty) input.setRawMode(true);
    signal.addEventListener("abort", onAbort);
    input.on("data", onData);
    input.on("end", onEnd);
    input.resume();
  });
}
