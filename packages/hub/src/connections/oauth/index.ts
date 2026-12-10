import { rmSync } from "node:fs";
import type { SecretStore } from "../../secrets/index.ts";
import { oauthSecret, type Connection, type HttpConnection } from "../store.ts";
import { toolsDir } from "../tools.ts";
import {
  beginLogin,
  CALLBACK_PATH,
  completeLogin,
  LoginError,
  Logins,
  type PendingLogin,
} from "./flow.ts";
import type { ScopeLine } from "./scopes.ts";
import { OAuthSession, revoke } from "./session.ts";
import { readSignIn, stateOf, type SignInState } from "./signin.ts";

export { CALLBACK_PATH, LoginError } from "./flow.ts";
export { STATE_WORDS, readSignIn, stateOf, type SignIn, type SignInState } from "./signin.ts";

/**
 * The sign-ins of one process's connections (#137): a session per `oauth` connection (the
 * token, its renewal), and the sign-ins that wait for their redirect. The hub has one (its
 * login API and callback use it); a CLI command that reads tools has its own (the lock file
 * keeps their renewals apart).
 */
export interface SignInsOptions {
  secrets: SecretStore | null;
  dataDir: string | null;
  now?: () => number;
  log?: (line: string) => void;
}

export interface LoginStarted {
  id: string;
  authorizationUrl: string;
  redirect: string;
  scopes: ScopeLine[];
  client: string;
  expiresAt: number;
}

export class SignIns {
  private readonly sessions = new Map<string, OAuthSession>();
  readonly logins: Logins;

  constructor(private readonly o: SignInsOptions) {
    this.logins = new Logins(() => this.now());
  }

  private now() {
    return (this.o.now ?? Date.now)();
  }

  session(name: string): OAuthSession {
    let s = this.sessions.get(name);
    if (!s) {
      s = new OAuthSession(name, {
        secrets: this.o.secrets,
        lockDir: this.o.dataDir ? toolsDir(this.o.dataDir) : null,
        now: () => this.now(),
        log: this.o.log,
      });
      this.sessions.set(name, s);
    }
    return s;
  }

  /** Read the stored sign-ins of these connections (the hub's start, `/health`). */
  async load(names: readonly string[]): Promise<void> {
    if (!this.o.secrets) return;
    await Promise.all(
      names.map((n) =>
        this.session(n)
          .load()
          .catch(() => null),
      ),
    );
  }

  /** Each `oauth` connection's state as last known. */
  states(names: readonly string[]): Record<string, SignInState> {
    return Object.fromEntries(names.map((n) => [n, this.session(n).state()]));
  }

  /** Start a sign-in: the authorization address, the scopes in plain words. */
  async start(
    name: string,
    conn: Connection | undefined,
    redirectBase: string,
    scopes?: string[],
  ): Promise<LoginStarted> {
    if (!conn) throw new LoginError(`no connection "${name}"`);
    if (conn.transport !== "http" || conn.auth !== "oauth")
      throw new LoginError(
        `${name} does not sign in with OAuth (add it again with --url … --oauth or --oauth-client <client>)`,
      );
    if (!this.o.secrets)
      throw new LoginError("the secret store is not available (openshrimp secret status)");
    const begun = await beginLogin({
      name,
      conn: conn as HttpConnection,
      secrets: this.o.secrets,
      redirect: `${redirectBase}${CALLBACK_PATH}`,
      now: this.now(),
      ...(scopes?.length ? { scopes } : {}),
    });
    this.logins.add(begun.pending);
    this.o.log?.(
      `connections: ${name}: sign-in started (${begun.client} client, ${begun.scopes.length} scopes)`,
    );
    return {
      id: begun.pending.id,
      authorizationUrl: begun.pending.authorizationUrl,
      redirect: begun.pending.redirect,
      scopes: begun.scopes,
      client: begun.client,
      expiresAt: begun.pending.expiresAt,
    };
  }

  /**
   * The redirect came back (the callback, or a pasted address): finish the sign-in it belongs
   * to. `p` was taken already (one use).
   */
  async finish(p: PendingLogin, query: URLSearchParams): Promise<{ ok: boolean; text: string }> {
    try {
      const s = await completeLogin(p, query, this.o.secrets!, this.now());
      this.session(p.name).adopt(s);
      const text = `Signed in to ${p.name}.${s.refresh ? "" : " The server gave no way to renew it: sign in again when it ends."}`;
      this.logins.end(p, true, text);
      this.o.log?.(`connections: ${p.name}: signed in${s.refresh ? "" : " (no refresh token)"}`);
      return { ok: true, text };
    } catch (e) {
      const text = e instanceof LoginError ? e.message : "the sign-in failed";
      this.logins.end(p, false, text);
      this.o.log?.(`connections: ${p.name}: sign-in failed: ${text}`);
      return { ok: false, text };
    }
  }

  /** A pasted address: its state must be this sign-in's. */
  async finishPasted(id: string, address: string): Promise<{ ok: boolean; text: string }> {
    const query = queryOf(address);
    const p = this.logins.get(id);
    if (!p) return { ok: false, text: "this sign-in is not waiting any more: start it again" };
    if (!query || query.get("state") !== p.state)
      return {
        ok: false,
        text: "that is not the address this sign-in ended on (copy the whole address from the browser's address bar)",
      };
    this.logins.take(id);
    return this.finish(p, query);
  }

  /** Sign out: revoke where the server offers it, remove the stored sign-in. */
  async logout(name: string): Promise<{ removed: boolean; revoked: boolean; why?: string }> {
    if (!this.o.secrets)
      throw new LoginError("the secret store is not available (openshrimp secret status)");
    const s = await readSignIn(this.o.secrets, name);
    const r = s ? await revoke(this.o.secrets, s) : { revoked: false, why: "it was not signed in" };
    const removed = await this.o.secrets.remove(oauthSecret(name));
    this.session(name).forget();
    if (this.o.dataDir) rmSync(`${toolsDir(this.o.dataDir)}/${name}.oauth.lock`, { force: true });
    this.o.log?.(`connections: ${name}: signed out${r.revoked ? " (revoked)" : ""}`);
    return { removed, ...r };
  }

  /** Read a sign-in's state straight from the store (the CLI). */
  async stateFromStore(name: string): Promise<SignInState | null> {
    if (!this.o.secrets) return null;
    return stateOf(await readSignIn(this.o.secrets, name));
  }
}

/** The query of a pasted address (a whole URL, or just its `?…` part). */
export function queryOf(address: string): URLSearchParams | null {
  const t = address.trim();
  if (!t) return null;
  try {
    return new URL(t).searchParams;
  } catch {
    const q = t.includes("?") ? t.slice(t.indexOf("?") + 1) : t;
    const p = new URLSearchParams(q);
    return p.has("state") ? p : null;
  }
}
