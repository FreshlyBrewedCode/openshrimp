import { z } from "zod";
import type { SecretStore } from "../../secrets/index.ts";
import { oauthSecret } from "../store.ts";

/**
 * A connection's sign-in (#137): **one value in the secret store** per connection,
 * `mcp/<name>/oauth`, JSON. It holds the tokens and what is needed to renew them (the
 * authorization server, the resource they are for, which client), so a renewal needs no new
 * discovery. Every change replaces the whole value in one `set` (the store writes it atomically,
 * under its lock): a reader sees the old set or the new one, never half.
 *
 * `problem`: the sign-in stopped working in a way only signing in again fixes (the server
 * refused the renewal: the refresh token expired or was revoked). The tokens are gone then; the
 * connection shows "sign in again" (`connection list`, `/health` on this machine, the brain).
 */
const Client = z.discriminatedUnion("how", [
  /** Its id and secret stay in the store under the client's name: a changed secret is used at once. */
  z.strictObject({ how: z.literal("pre-registered"), name: z.string() }),
  /** The client id is the address of its metadata document. */
  z.strictObject({ how: z.literal("metadata-document"), id: z.string() }),
  /** Registered with the server at sign-in (RFC 7591): its id (and secret) live here. */
  z.strictObject({
    how: z.literal("dynamic"),
    id: z.string(),
    secret: z.string().optional(),
    authMethod: z.string().optional(),
  }),
]);
export type SignInClient = z.infer<typeof Client>;

export const SignInSchema = z.strictObject({
  v: z.literal(1),
  /** The authorization server's `issuer` (validated metadata) and the address it was found at. */
  issuer: z.string(),
  authorizationServer: z.string(),
  /** The resource indicator sent (RFC 8707), verbatim; null: none (a server without metadata). */
  resource: z.string().nullable(),
  client: Client,
  /** The scopes asked for (what was granted is `scope`, when the server says). */
  asked: z.array(z.string()),
  access: z.string().nullable(),
  tokenType: z.string().default("Bearer"),
  /** When the access token expires (ms since the epoch); null: the server did not say. */
  expiresAt: z.number().nullable(),
  refresh: z.string().nullable(),
  scope: z.string().nullable(),
  /** When this set was obtained (sign-in or renewal): the newer set wins. */
  obtainedAt: z.number(),
  /** When the person signed in. */
  signedInAt: z.number(),
  problem: z.strictObject({ at: z.number(), text: z.string() }).nullable().default(null),
});
export type SignIn = z.infer<typeof SignInSchema>;

/** A connection's sign-in as people see it. */
export type SignInState =
  | { state: "signed-in"; expiresAt: number | null; renews: boolean }
  | { state: "not-signed-in" }
  | { state: "sign-in-again"; why: string; at: number };

export const STATE_WORDS = {
  "signed-in": "signed in",
  "not-signed-in": "not signed in",
  "sign-in-again": "sign in again",
} as const;

export function stateOf(s: SignIn | null): SignInState {
  if (!s) return { state: "not-signed-in" };
  if (s.problem || !s.access)
    return {
      state: "sign-in-again",
      why: s.problem?.text ?? "signed out",
      at: s.problem?.at ?? s.obtainedAt,
    };
  return { state: "signed-in", expiresAt: s.expiresAt, renews: s.refresh !== null };
}

/** Read a connection's sign-in; null when there is none. A damaged value counts as none. */
export async function readSignIn(store: SecretStore, name: string): Promise<SignIn | null> {
  const raw = await store.get(oauthSecret(name));
  if (raw === null) return null;
  try {
    return SignInSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Replace a connection's sign-in (one atomic `set`). */
export async function writeSignIn(store: SecretStore, name: string, s: SignIn): Promise<void> {
  await store.set(oauthSecret(name), JSON.stringify(SignInSchema.parse(s)));
}

/**
 * Within this long of its expiry an access token is renewed before it is used (or within half
 * its lifetime, for a token that lives less than twice this: else every use would renew it).
 */
export const RENEW_BEFORE_MS = 60_000;

export const needsRenewal = (s: SignIn, now: number) =>
  s.expiresAt !== null &&
  s.expiresAt - Math.min(RENEW_BEFORE_MS, (s.expiresAt - s.obtainedAt) / 2) <= now;
