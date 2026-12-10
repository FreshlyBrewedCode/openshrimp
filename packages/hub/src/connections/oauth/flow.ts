import { randomBytes } from "node:crypto";
import {
  checkResourceAllowed,
  discoverOAuthServerInfo,
  exchangeAuthorization,
  OAuthError,
  registerClient,
  resourceUrlFromServerUrl,
  startAuthorization,
  validateAuthorizationResponseIssuer,
  type AuthorizationServerMetadata,
  type OAuthClientInformationMixed,
} from "@modelcontextprotocol/client";
import type { SecretStore } from "../../secrets/index.ts";
import { ConnectionProblem } from "../client.ts";
import type { HttpConnection } from "../store.ts";
import { chooseScopes, describeScopes, type ScopeLine } from "./scopes.ts";
import { clientInformation, fromTokens, timedFetch } from "./session.ts";
import { readSignIn, writeSignIn, type SignIn, type SignInClient } from "./signin.ts";

/**
 * Signing in to a connection (#137), following the MCP authorization spec (2026-07-28):
 *
 * 1. **Discovery:** the resource's metadata (RFC 9728: the path-suffixed well-known address, then
 *    the root one) names its authorization server; that server's metadata (RFC 8414, then
 *    OpenID Connect discovery). The SDK's `discoverOAuthServerInfo` does both.
 * 2. **The resource indicator** (RFC 8707): the metadata's `resource` verbatim, after checking it
 *    belongs to the connection's address; sent with the authorization and the token request.
 * 3. **Which client**, behind one seam (`SignInClient`): a pre-registered one (the connection
 *    names it: its id and secret in the secret store), else a client ID metadata document (the
 *    connection gives its HTTPS address and the server says it supports them), else dynamic
 *    registration (the server has a registration endpoint; deprecated in 2026-07-28 but still
 *    there). Google's servers support only the first.
 * 4. **PKCE (S256)**, required: a server whose metadata does not list S256 is refused (the
 *    spec: a client must not proceed without it).
 * 5. **State:** 32 random bytes, one pending sign-in per state, **one use**, **10 minutes**.
 * 6. **The redirect** lands on the hub's own loopback listener (`/oauth/callback`, from this
 *    machine only), or its address is pasted into the CLI (a hub reached over SSH).
 * 7. **The response's `iss`** is checked against the recorded issuer (RFC 9207) before the code
 *    is used or an error is shown.
 * 8. **The token set** goes into the secret store as one value (signin.ts).
 *
 * Google: its authorization server needs `access_type=offline` for a refresh token from a web
 * client and gives a new refresh token only with `prompt=consent` on a second sign-in; the hub
 * sends both to `accounts.google.com` (a Desktop app client gets one either way).
 */
export const LOGIN_TTL_MS = 10 * 60_000;
/** At most this many sign-ins wait at once (each holds a PKCE verifier). */
export const MAX_PENDING = 8;
export const CALLBACK_PATH = "/oauth/callback";

const GOOGLE_ISSUER = "https://accounts.google.com";

export class LoginError extends Error {
  override name = "LoginError";
}

export interface PendingLogin {
  id: string;
  name: string;
  state: string;
  verifier: string;
  redirect: string;
  authorizationUrl: string;
  issuer: string;
  authorizationServer: string;
  metadata: AuthorizationServerMetadata;
  resource: string | null;
  client: SignInClient;
  clientInfo: OAuthClientInformationMixed;
  asked: string[];
  expiresAt: number;
  /** How it ended; null while it waits. */
  outcome: { ok: true; text: string } | { ok: false; text: string } | null;
  waiters: ((p: PendingLogin) => void)[];
}

export interface BeginOptions {
  name: string;
  conn: HttpConnection;
  secrets: SecretStore;
  redirect: string;
  now: number;
  /** Scopes for this sign-in instead of the connection's (`login --scope`). */
  scopes?: string[];
}

export interface Begun {
  pending: PendingLogin;
  scopes: ScopeLine[];
  /** How the client was chosen, for the CLI's line. */
  client: SignInClient["how"];
}

/** Discover, choose the client and the scopes, and build the authorization address. */
export async function beginLogin(o: BeginOptions): Promise<Begun> {
  const { conn, name } = o;
  let info;
  try {
    info = await discoverOAuthServerInfo(conn.url, { fetchFn: timedFetch });
  } catch (e) {
    throw new LoginError(`${name}: its sign-in could not be found (${short(e)})`);
  }
  const metadata = info.authorizationServerMetadata;
  if (!metadata)
    throw new LoginError(
      `${name}: its authorization server (${info.authorizationServerUrl}) publishes no metadata; the hub can't sign in there`,
    );
  if (!metadata.code_challenge_methods_supported?.includes("S256"))
    throw new LoginError(
      `${name}: its authorization server does not say it supports PKCE (S256); the hub does not sign in without it`,
    );
  // The resource indicator: the metadata's, if it belongs to this address; else the address.
  let resource: string | null = null;
  const prm = info.resourceMetadata;
  if (prm?.resource) {
    if (!checkResourceAllowed({ requestedResource: conn.url, configuredResource: prm.resource }))
      throw new LoginError(
        `${name}: its metadata names another resource (${prm.resource}) than its address; refused`,
      );
    resource = prm.resource;
  } else resource = resourceUrlFromServerUrl(conn.url).href;
  const asked = o.scopes?.length
    ? o.scopes
    : chooseScopes({
        configured: conn.oauth?.scopes,
        url: conn.url,
        supported: prm?.scopes_supported,
      });
  // A Google token works for every Google API the scopes allow: it goes to Google's own servers
  // only, never to a look-alike address that sends the person to Google's sign-in.
  if (sameIssuer(metadata.issuer, GOOGLE_ISSUER) && !isGoogleApi(conn.url))
    throw new LoginError(
      `${name}: its address (${hostOf(conn.url)}) is not one of Google's (https://….googleapis.com), but its sign-in is Google's; refused (a Google sign-in must only go to Google's servers)`,
    );
  const { client, clientInfo } = await chooseClient(o, metadata, info.authorizationServerUrl);
  if (client.how === "pre-registered")
    await checkClientIssuer(o, client.name, clientInfo.client_id, metadata.issuer);
  const state = randomBytes(32).toString("base64url");
  let started;
  try {
    started = await startAuthorization(info.authorizationServerUrl, {
      metadata,
      clientInformation: clientInfo,
      redirectUrl: o.redirect,
      ...(asked.length ? { scope: asked.join(" ") } : {}),
      state,
      ...(resource ? { resource } : {}),
    });
  } catch (e) {
    throw new LoginError(`${name}: ${short(e)}`);
  }
  const url = started.authorizationUrl;
  if (sameIssuer(metadata.issuer, GOOGLE_ISSUER)) {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
  }
  const pending: PendingLogin = {
    id: randomBytes(12).toString("base64url"),
    name,
    state,
    verifier: started.codeVerifier,
    redirect: o.redirect,
    authorizationUrl: url.href,
    issuer: metadata.issuer,
    authorizationServer: info.authorizationServerUrl,
    metadata,
    resource,
    client,
    clientInfo,
    asked,
    expiresAt: o.now + LOGIN_TTL_MS,
    outcome: null,
    waiters: [],
  };
  return { pending, scopes: describeScopes(asked), client: client.how };
}

async function chooseClient(
  o: BeginOptions,
  metadata: AuthorizationServerMetadata,
  asUrl: string,
): Promise<{ client: SignInClient; clientInfo: OAuthClientInformationMixed }> {
  const settings = o.conn.oauth ?? {};
  if (settings.client) {
    const client: SignInClient = { how: "pre-registered", name: settings.client };
    try {
      return { client, clientInfo: await clientInformation(o.secrets, client) };
    } catch (e) {
      if (e instanceof ConnectionProblem) throw new LoginError(`${e.problem}: ${e.fix}`);
      throw e;
    }
  }
  const cimd = (metadata as { client_id_metadata_document_supported?: boolean })
    .client_id_metadata_document_supported;
  if (settings.clientMetadataUrl && cimd) {
    const client: SignInClient = { how: "metadata-document", id: settings.clientMetadataUrl };
    return { client, clientInfo: { client_id: settings.clientMetadataUrl } };
  }
  if (metadata.registration_endpoint) {
    try {
      const reg = await registerClient(asUrl, {
        metadata,
        clientMetadata: {
          client_name: "OpenShrimp hub",
          redirect_uris: [o.redirect],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        },
        fetchFn: timedFetch,
      });
      const client: SignInClient = {
        how: "dynamic",
        id: reg.client_id,
        ...(reg.client_secret ? { secret: reg.client_secret } : {}),
        ...(reg.token_endpoint_auth_method ? { authMethod: reg.token_endpoint_auth_method } : {}),
      };
      return { client, clientInfo: reg };
    } catch (e) {
      throw new LoginError(`${o.name}: registering with its server failed (${short(e)})`);
    }
  }
  throw new LoginError(
    `${o.name}: its server needs a client registered with it beforehand (it offers neither registration nor client metadata documents). Create one there, keep its id and secret (openshrimp secret set mcp/<client>/client-id and …/client-secret), then add the connection again with --oauth-client <client>`,
  );
}

/** Two issuer identifiers name the same server (a trailing slash aside). */
export const sameIssuer = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/** An address on Google's APIs: HTTPS, `googleapis.com` or a name under it. */
export function isGoogleApi(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return (
      u.protocol === "https:" && (host === "googleapis.com" || host.endsWith(".googleapis.com"))
    );
  } catch {
    return false;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return clean(url, 60);
  }
}

/**
 * A pre-registered client belongs to one authorization server: its secret goes to that server's
 * token endpoint and nowhere else. A Google client (its id ends in `.apps.googleusercontent.com`)
 * only to Google's; any client only to the issuer its other connections signed in at. Otherwise a
 * look-alike connection added with the same `--oauth-client` would get the secret.
 */
async function checkClientIssuer(
  o: BeginOptions,
  client: string,
  clientId: string,
  issuer: string,
): Promise<void> {
  if (clientId.endsWith(".apps.googleusercontent.com") && !sameIssuer(issuer, GOOGLE_ISSUER))
    throw new LoginError(
      `${o.name}: the client "${client}" is registered with Google, but this server signs in at ${clean(issuer, 80)}; refused (its secret goes only to Google)`,
    );
  const others = new Set<string>();
  for (const secret of await o.secrets.list().catch(() => [] as string[])) {
    const m = /^mcp\/([^/]+)\/oauth$/.exec(secret);
    if (!m || m[1] === o.name) continue;
    const s = await readSignIn(o.secrets, m[1]!).catch(() => null);
    if (s?.client.how === "pre-registered" && s.client.name === client) others.add(s.issuer);
  }
  const wrong = [...others].find((i) => !sameIssuer(i, issuer));
  if (wrong)
    throw new LoginError(
      `${o.name}: the client "${client}" signs in at ${clean(wrong, 80)} for your other connections, but this server signs in at ${clean(issuer, 80)}; refused (a client's secret goes to one server). Register a client there and use its own name.`,
    );
}

/**
 * Finish a sign-in from the redirect's query (the callback's, or the pasted address's): check
 * `iss`, take the code, get the tokens, store them. The pending sign-in is used up either way.
 */
export async function completeLogin(
  p: PendingLogin,
  query: URLSearchParams,
  store: SecretStore,
  now: number,
): Promise<SignIn> {
  const iss = query.get("iss") ?? undefined;
  try {
    validateAuthorizationResponseIssuer({
      iss,
      expectedIssuer: p.issuer,
      issParameterSupported: p.metadata.authorization_response_iss_parameter_supported === true,
    });
  } catch {
    // RFC 9207: on a mismatch nothing of the response is acted on or shown.
    throw new LoginError(
      "the answer did not come from the authorization server the sign-in started at; nothing was stored",
    );
  }
  const error = query.get("error");
  if (error) {
    const desc = query.get("error_description");
    throw new LoginError(
      error === "access_denied"
        ? "the sign-in was refused (access_denied)"
        : `the authorization server answered ${clean(error)}${desc ? `: ${clean(desc)}` : ""}`,
    );
  }
  const code = query.get("code");
  if (!code) throw new LoginError("the address has no code: copy the whole address");
  let tokens;
  try {
    tokens = await exchangeAuthorization(p.authorizationServer, {
      metadata: p.metadata,
      clientInformation: p.clientInfo,
      authorizationCode: code,
      ...(iss ? { iss } : {}),
      codeVerifier: p.verifier,
      redirectUri: p.redirect,
      ...(p.resource ? { resource: p.resource } : {}),
      fetchFn: timedFetch,
    });
  } catch (e) {
    throw new LoginError(
      e instanceof OAuthError
        ? `the authorization server refused the code (${e.code})`
        : `the authorization server could not be reached (${short(e)})`,
    );
  }
  const s = fromTokens(
    tokens,
    {
      v: 1,
      issuer: p.issuer,
      authorizationServer: p.authorizationServer,
      resource: p.resource,
      client: p.client,
      asked: p.asked,
      signedInAt: now,
    },
    now,
  );
  await writeSignIn(store, p.name, s);
  return s;
}

/** Text from outside (an error code, a description) for one line: no control characters, short. */
export function clean(s: string, max = 160): string {
  // oxlint-disable-next-line no-control-regex -- taking them out is the point
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const short = (e: unknown) => clean((e as Error).message ?? String(e), 200);

/**
 * The sign-ins that wait for their redirect, by state and by id. One use: taking one removes it.
 * Expired ones are dropped as they are found.
 */
export class Logins {
  private readonly byState = new Map<string, PendingLogin>();
  private readonly byId = new Map<string, PendingLogin>();
  /** Ended ones, by id, kept a little for the CLI's wait to read. */
  private readonly ended = new Map<string, PendingLogin>();

  constructor(private readonly now: () => number) {}

  add(p: PendingLogin) {
    this.sweep();
    // One sign-in per connection at a time: a new one replaces the old.
    for (const old of this.byId.values())
      if (old.name === p.name) this.end(old, false, "replaced by a newer sign-in");
    if (this.byId.size >= MAX_PENDING)
      throw new LoginError("too many sign-ins are waiting; finish or cancel one first");
    this.byState.set(p.state, p);
    this.byId.set(p.id, p);
  }

  /** Take the sign-in waiting for this state (one use); null when there is none (or it expired). */
  takeByState(state: string): PendingLogin | null {
    this.sweep();
    const p = this.byState.get(state);
    if (!p) return null;
    this.byState.delete(state);
    this.byId.delete(p.id);
    return p;
  }

  /** The sign-in with this id, still waiting; null when none. */
  get(id: string): PendingLogin | null {
    this.sweep();
    return this.byId.get(id) ?? null;
  }

  /** A waiting or ended one, for the CLI's wait. */
  find(id: string): PendingLogin | null {
    this.sweep();
    return this.byId.get(id) ?? this.ended.get(id) ?? null;
  }

  /** Take the sign-in with this id (one use). */
  take(id: string): PendingLogin | null {
    const p = this.get(id);
    if (!p) return null;
    this.byState.delete(p.state);
    this.byId.delete(p.id);
    return p;
  }

  /** It ended: tell whoever waits, keep it a minute for a late reader. */
  end(p: PendingLogin, ok: boolean, text: string) {
    this.byState.delete(p.state);
    this.byId.delete(p.id);
    p.outcome = ok ? { ok: true, text } : { ok: false, text };
    // Nothing secret stays: the verifier and the client's secret go.
    p.verifier = "";
    p.clientInfo = { client_id: p.clientInfo.client_id };
    p.expiresAt = this.now() + 60_000;
    this.ended.set(p.id, p);
    for (const w of p.waiters.splice(0)) w(p);
  }

  /** Wait until it ends, at most `ms`. */
  wait(p: PendingLogin, ms: number): Promise<PendingLogin> {
    if (p.outcome) return Promise.resolve(p);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        p.waiters = p.waiters.filter((w) => w !== done);
        resolve(p);
      }, ms);
      const done = (x: PendingLogin) => {
        clearTimeout(timer);
        resolve(x);
      };
      p.waiters.push(done);
    });
  }

  private sweep() {
    const now = this.now();
    for (const p of this.byId.values())
      if (p.expiresAt <= now)
        this.end(p, false, "the sign-in took too long (10 minutes): start it again");
    for (const [id, p] of this.ended) if (p.expiresAt <= now) this.ended.delete(id);
  }
}
