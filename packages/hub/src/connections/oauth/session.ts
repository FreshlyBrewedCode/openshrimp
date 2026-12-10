import { join } from "node:path";
import {
  checkResourceAllowed,
  discoverAuthorizationServerMetadata,
  OAuthError,
  refreshAuthorization,
  type AuthorizationServerMetadata,
  type AuthProvider,
  type FetchLike,
  type OAuthClientInformationMixed,
} from "@modelcontextprotocol/client";
import { rememberSecret, type SecretStore } from "../../secrets/index.ts";
import { withLock } from "../../secrets/document.ts";
import { ConnectionProblem } from "../client.ts";
import { clientSecrets, oauthSecret } from "../store.ts";
import {
  needsRenewal,
  readSignIn,
  stateOf,
  writeSignIn,
  type SignIn,
  type SignInClient,
  type SignInState,
} from "./signin.ts";

/**
 * One `oauth` connection's sign-in while the hub (or a CLI command) uses it (#137).
 *
 * - **The transport asks for the token before every request** (`authProvider().token()`); a
 *   token within a minute of its expiry is renewed first.
 * - **On a 401** the transport calls `onUnauthorized` once and retries once: the token it sent
 *   is renewed (unless someone renewed it meanwhile). A second 401 fails the call.
 * - **One renewal at a time per connection:** in this process a renewal in flight is shared;
 *   across processes (the hub and `openshrimp connection tools`) a lock file in the data dir
 *   (`connections/<name>.oauth.lock`). Under the lock the stored value is read again first: a
 *   newer set someone else stored is taken as it is (a server that rotates refresh tokens
 *   would refuse the old one).
 * - **A renewal the server refuses** (`invalid_grant` and the other OAuth errors: the refresh
 *   token expired or was revoked) removes the tokens and marks the connection "sign in again":
 *   a `ConnectionProblem` with the fix, never a retry loop. A server that cannot be reached is
 *   "try again later", and the sign-in stays.
 */
export const TOKEN_TIMEOUT_MS = 15_000;

export const notSignedIn = (name: string) =>
  new ConnectionProblem(`${name} is not signed in yet`, `openshrimp connection login ${name}`);

export const signInAgain = (name: string, why: string) =>
  new ConnectionProblem(
    `the sign-in to ${name} stopped working (${why}): it has to be done again`,
    `openshrimp connection login ${name}`,
  );

/** A fetch with a time-out, for the authorization server (a stuck one must not hold the lock). */
export const timedFetch: FetchLike = (url, init) =>
  fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(TOKEN_TIMEOUT_MS) });

/** The client as the token endpoint needs it (a pre-registered one's id and secret from the store). */
export async function clientInformation(
  store: SecretStore,
  c: SignInClient,
): Promise<OAuthClientInformationMixed> {
  if (c.how === "metadata-document") return { client_id: c.id };
  if (c.how === "dynamic")
    return {
      client_id: c.id,
      ...(c.secret ? { client_secret: c.secret } : {}),
      ...(c.authMethod ? { token_endpoint_auth_method: c.authMethod } : {}),
    };
  const names = clientSecrets(c.name);
  const id = await store.get(names.id);
  if (id === null)
    throw new ConnectionProblem(
      `the OAuth client "${c.name}" has no id in the secret store`,
      `openshrimp secret set ${names.id}`,
    );
  const secret = await store.get(names.secret);
  if (secret === null)
    throw new ConnectionProblem(
      `the OAuth client "${c.name}" has no secret in the secret store`,
      `openshrimp secret set ${names.secret}`,
    );
  return { client_id: id, client_secret: secret };
}

/** A token set from the token endpoint, as the stored sign-in (secrets remembered for redaction). */
export function fromTokens(
  t: {
    access_token: string;
    token_type?: string;
    expires_in?: number;
    refresh_token?: string;
    scope?: string;
  },
  base: Omit<
    SignIn,
    "access" | "tokenType" | "expiresAt" | "refresh" | "scope" | "obtainedAt" | "problem"
  >,
  now: number,
): SignIn {
  rememberSecret(t.access_token);
  if (t.refresh_token) rememberSecret(t.refresh_token);
  return {
    ...base,
    access: t.access_token,
    tokenType: t.token_type ?? "Bearer",
    expiresAt: typeof t.expires_in === "number" ? now + t.expires_in * 1000 : null,
    refresh: t.refresh_token ?? null,
    scope: t.scope ?? null,
    obtainedAt: now,
    problem: null,
  };
}

export interface SessionOptions {
  secrets: SecretStore | null;
  /** Where the cross-process lock file lives (`<data dir>/connections`); null: this process only. */
  lockDir: string | null;
  now?: () => number;
  log?: (line: string) => void;
  /** Told when the state changed (the hub's `/health`, the brain's tool list). */
  changed?: (name: string, state: SignInState) => void;
}

export class OAuthSession {
  private signIn: SignIn | null = null;
  private loaded = false;
  private renewing: Promise<SignIn> | null = null;
  private metadata: AuthorizationServerMetadata | undefined;

  constructor(
    readonly name: string,
    private readonly o: SessionOptions,
  ) {}

  private now() {
    return (this.o.now ?? Date.now)();
  }

  private store(): SecretStore {
    if (!this.o.secrets)
      throw new ConnectionProblem(
        `the secret store is not available, so ${this.name}'s sign-in can't be read`,
        "openshrimp secret status",
      );
    return this.o.secrets;
  }

  /** The state as last known (after `load`, a use, a sign-in or a logout). */
  state(): SignInState {
    return stateOf(this.signIn);
  }

  /** Read the stored sign-in (again). */
  async load(): Promise<SignIn | null> {
    const s = await readSignIn(this.store(), this.name);
    if (s?.access) rememberSecret(s.access);
    if (s?.refresh) rememberSecret(s.refresh);
    this.set(s);
    this.loaded = true;
    return s;
  }

  /** A sign-in just completed (the login flow stored it). */
  adopt(s: SignIn) {
    this.metadata = undefined;
    this.set(s);
    this.loaded = true;
  }

  /** Signed out: the stored value is gone. */
  forget() {
    this.set(null);
    this.metadata = undefined;
  }

  private set(s: SignIn | null) {
    const before = JSON.stringify(this.state());
    this.signIn = s;
    if (JSON.stringify(this.state()) !== before) this.o.changed?.(this.name, this.state());
  }

  /**
   * What the MCP transport uses: the token before every request, one renewal on a 401. `url`:
   * the connection's address now; a token is sent only there if it was issued for it (its
   * resource), never to another server (a connection changed by hand, a sign-in left behind).
   */
  authProvider(url?: string): AuthProvider {
    let sent: string | null = null;
    return {
      token: async () => {
        const s = await this.current();
        if (s && url && !forThisAddress(s, url))
          throw signInAgain(this.name, "it was signed in for another address");
        sent = s?.access ?? null;
        return sent ?? undefined;
      },
      onUnauthorized: async () => {
        // Not signed in: nothing to renew (a server whose tool list needs no sign-in says so on
        // the first call).
        if (!sent) {
          const s = this.loaded ? this.signIn : await this.load();
          if (!s) throw notSignedIn(this.name);
          if (!s.access) throw signInAgain(this.name, s.problem?.text ?? "signed out");
        }
        await this.renew(sent);
      },
    };
  }

  /** The sign-in to use now, renewed first when it is about to expire; null: not signed in. */
  async current(): Promise<SignIn | null> {
    const s = this.loaded ? this.signIn : await this.load();
    if (!s) return null;
    if (!s.access) throw signInAgain(this.name, s.problem?.text ?? "signed out");
    if (needsRenewal(s, this.now()) && s.refresh) return this.renew(s.access);
    return s;
  }

  /**
   * Renew the sign-in whose access token `stale` was (null: whatever is stored). One at a time:
   * a renewal in flight is shared; another process's is waited for (the lock) and then taken.
   */
  renew(stale: string | null): Promise<SignIn> {
    this.renewing ??= this.renewLocked(stale).finally(() => {
      this.renewing = null;
    });
    return this.renewing;
  }

  private async renewLocked(stale: string | null): Promise<SignIn> {
    const run = () => this.renewNow(stale);
    if (!this.o.lockDir) return run();
    return withLock(join(this.o.lockDir, `${this.name}.oauth`), run);
  }

  private async renewNow(stale: string | null): Promise<SignIn> {
    const store = this.store();
    const s = await this.load();
    if (!s) throw notSignedIn(this.name);
    if (!s.access) throw signInAgain(this.name, s.problem?.text ?? "signed out");
    // Someone renewed it meanwhile (another call, the CLI): take theirs.
    if (s.access !== stale && !needsRenewal(s, this.now())) return s;
    if (!s.refresh)
      return this.fail(
        s,
        s.expiresAt !== null && s.expiresAt <= this.now()
          ? "it expired, and the server gave no way to renew it"
          : "the server refused it, and it can't be renewed",
      );
    let metadata = this.metadata;
    try {
      metadata ??= await discoverAuthorizationServerMetadata(s.authorizationServer, {
        fetchFn: timedFetch,
      });
    } catch (e) {
      throw unreachable(this.name, e);
    }
    // The server the refresh token goes to must still be the one that issued it.
    if (!sameIssuerAs(metadata, s)) throw issuerChanged(this.name);
    this.metadata = metadata;
    let tokens;
    try {
      tokens = await refreshAuthorization(s.authorizationServer, {
        metadata,
        clientInformation: await clientInformation(store, s.client),
        refreshToken: s.refresh,
        ...(s.resource ? { resource: s.resource } : {}),
        fetchFn: timedFetch,
      });
    } catch (e) {
      if (e instanceof ConnectionProblem) throw e;
      if (e instanceof OAuthError) return this.fail(s, `the server refused to renew it: ${e.code}`);
      throw unreachable(this.name, e);
    }
    const next = fromTokens(tokens, s, this.now());
    // The server may not send the refresh token again (Google does not): keep the one we have.
    if (!next.refresh) next.refresh = s.refresh;
    await writeSignIn(store, this.name, next);
    this.set(next);
    this.o.log?.(`connections: ${this.name}: sign-in renewed`);
    return next;
  }

  /** The sign-in can't be renewed: remove its tokens, mark "sign in again", say so. */
  private async fail(s: SignIn, why: string): Promise<never> {
    const next: SignIn = {
      ...s,
      access: null,
      refresh: null,
      expiresAt: null,
      problem: { at: this.now(), text: why },
    };
    await writeSignIn(this.store(), this.name, next);
    this.set(next);
    this.o.log?.(`connections: ${this.name}: sign in again (${why})`);
    throw signInAgain(this.name, why);
  }
}

/** The token was issued for this address (its resource indicator), or names none. */
function forThisAddress(s: SignIn, url: string): boolean {
  if (!s.resource) return true;
  try {
    return checkResourceAllowed({ requestedResource: url, configuredResource: s.resource });
  } catch {
    return false;
  }
}

const sameIssuerAs = (m: AuthorizationServerMetadata | undefined, s: SignIn) =>
  !m?.issuer || m.issuer.replace(/\/+$/, "") === s.issuer.replace(/\/+$/, "");

const issuerChanged = (name: string) =>
  new ConnectionProblem(
    `${name}'s sign-in server now names another issuer than the one it signed in at; nothing was sent`,
    `openshrimp connection login ${name}`,
  );

function unreachable(name: string, e: unknown): ConnectionProblem {
  const why = (e as Error).name === "TimeoutError" ? "no answer in time" : "it can't be reached";
  return new ConnectionProblem(
    `${name}'s sign-in could not be renewed: the sign-in server ${why}`,
    "try again later",
  );
}

/**
 * Sign out: revoke the tokens where the server offers revocation (RFC 7009; the refresh token,
 * which ends the grant, else the access token), then remove the stored value. A failed
 * revocation still removes it here and says so.
 */
export async function revoke(
  store: SecretStore,
  s: SignIn,
): Promise<{ revoked: boolean; why?: string }> {
  const token = s.refresh ?? s.access;
  if (!token) return { revoked: false, why: "nothing to revoke (it had stopped working)" };
  let metadata: AuthorizationServerMetadata | undefined;
  try {
    metadata = await discoverAuthorizationServerMetadata(s.authorizationServer, {
      fetchFn: timedFetch,
    });
  } catch {
    return { revoked: false, why: "the sign-in server can't be reached" };
  }
  // The refresh token goes only to the server that issued it.
  if (!sameIssuerAs(metadata, s))
    return { revoked: false, why: "the sign-in server now names another issuer" };
  // RFC 8414 names it; the OpenID metadata type does not, though Google's lists it there too.
  const m = (metadata ?? {}) as {
    revocation_endpoint?: string;
    revocation_endpoint_auth_methods_supported?: string[];
    token_endpoint_auth_methods_supported?: string[];
  };
  const endpoint = m.revocation_endpoint;
  if (!endpoint) return { revoked: false, why: "the server offers no revocation" };
  let client: OAuthClientInformationMixed;
  try {
    client = await clientInformation(store, s.client);
  } catch (e) {
    return { revoked: false, why: (e as ConnectionProblem).problem ?? "no client" };
  }
  const body = new URLSearchParams({
    token,
    token_type_hint: s.refresh ? "refresh_token" : "access_token",
  });
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  const methods = m.revocation_endpoint_auth_methods_supported ??
    m.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
  if (
    client.client_secret &&
    methods.includes("client_secret_basic") &&
    !methods.includes("client_secret_post")
  )
    headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`).toString("base64")}`;
  else {
    body.set("client_id", client.client_id);
    if (client.client_secret) body.set("client_secret", client.client_secret);
  }
  try {
    const res = await timedFetch(endpoint, { method: "POST", headers, body });
    // RFC 7009: 200 also for a token that was invalid already.
    if (res.ok) return { revoked: true };
    return { revoked: false, why: `the server answered ${res.status}` };
  } catch {
    return { revoked: false, why: "the revocation address can't be reached" };
  }
}

export { oauthSecret };
