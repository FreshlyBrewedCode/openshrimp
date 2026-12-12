/**
 * What a sign-in asks for, in plain words (#137): `openshrimp connection login` shows the scopes
 * before the browser opens. A scope the hub does not know is shown as it is.
 *
 * **Defaults for servers the hub knows.** The MCP authorization spec's scope selection (the
 * challenge's `scope`, else the resource's whole `scopes_supported`) would ask Google's Gmail
 * server for `https://mail.google.com/` too (everything, deleting for good included), because
 * its metadata lists every Gmail scope. For Google's two servers the hub asks for the scopes
 * Google's own setup pages name instead (checked 2026-12-10); `--scope` overrides.
 */
const G = "https://www.googleapis.com/auth/";

export const SCOPE_WORDS: Record<string, string> = {
  "https://mail.google.com/": "everything in your mail, deleting it for good included",
  [`${G}gmail.readonly`]: "read your mail and mail settings",
  [`${G}gmail.compose`]: "write drafts and send mail",
  [`${G}gmail.send`]: "send mail as you",
  [`${G}gmail.modify`]:
    "read, write, send and sort your mail (labels, archive, trash), but not delete it for good",
  [`${G}gmail.labels`]: "see and change your mail's labels",
  [`${G}gmail.metadata`]: "see your mail's senders, subjects and labels, not its text",
  [`${G}gmail.settings.basic`]: "see and change your mail settings and filters",
  [`${G}calendar`]: "everything in your calendars, sharing included",
  [`${G}calendar.readonly`]: "read your calendars and events",
  [`${G}calendar.events`]: "read, create, change and delete your events",
  [`${G}calendar.events.readonly`]: "read your events",
  [`${G}calendar.events.freebusy`]: "see when you are free or busy",
  [`${G}calendar.calendarlist.readonly`]: "see which calendars you have",
  openid: "know who you are",
  email: "see your email address",
  profile: "see your name and picture",
  offline_access: "stay signed in (renew the sign-in without asking you)",
};

/** Scopes for servers the hub knows, by the server's address (Google's setup pages). */
export const KNOWN_SCOPES: Record<string, readonly string[]> = {
  "https://gmailmcp.googleapis.com/mcp/v1": [
    `${G}gmail.readonly`,
    `${G}gmail.compose`,
    `${G}gmail.modify`,
  ],
  "https://calendarmcp.googleapis.com/mcp/v1": [
    `${G}calendar.calendarlist.readonly`,
    `${G}calendar.events.freebusy`,
    `${G}calendar.events.readonly`,
    `${G}calendar.events`,
  ],
};

/**
 * Scopes the hub never takes from a server's own list (its challenge, its metadata's
 * `scopes_supported`): everything in a mailbox (deleting for good included), everything in the
 * calendars (sharing included). Only `--scope` asks for them.
 */
export const BROAD_SCOPES: ReadonlySet<string> = new Set([
  "https://mail.google.com/",
  `${G}calendar`,
]);

/** A server's address as `KNOWN_SCOPES` has it: no query, no trailing slash, the host in lower case. */
export function knownKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url.replace(/\/+$/, "");
  }
}

/** `https://www.googleapis.com/auth/gmail.readonly` → `gmail.readonly`, for a short line. */
export function shortScope(scope: string): string {
  return scope.startsWith(G) ? scope.slice(G.length) : scope;
}

export interface ScopeLine {
  scope: string;
  /** Plain words, or null when the hub does not know this scope. */
  words: string | null;
}

export const describeScopes = (scopes: readonly string[]): ScopeLine[] =>
  scopes.map((scope) => ({ scope, words: SCOPE_WORDS[scope] ?? null }));

/**
 * Which scopes to ask for: the connection's own (`--scope`), else the hub's defaults for a
 * server it knows, else the server's challenge, else everything its metadata names (the spec's
 * order) but `BROAD_SCOPES`, else none (the server decides).
 */
export function chooseScopes(o: {
  configured?: readonly string[];
  url: string;
  challenged?: string;
  supported?: readonly string[];
}): string[] {
  if (o.configured?.length) return [...o.configured];
  const known = KNOWN_SCOPES[knownKey(o.url)];
  if (known) return [...known];
  const named = o.challenged ? o.challenged.split(/\s+/).filter(Boolean) : [...(o.supported ?? [])];
  return named.filter((s) => !BROAD_SCOPES.has(s));
}
