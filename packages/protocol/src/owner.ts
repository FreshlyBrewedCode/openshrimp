import { z } from "zod";
import {
  PageSummary,
  type PagesState,
  type PageOpenResult,
  type PageUpdateResult,
} from "./pages.ts";
import { PageRow, PageUnwatch, type PageView, type PageViewPush } from "./live-page.ts";
import type { Parsed } from "./messages.ts";
import { OwnerNetworkAction, type OwnerNetworkState } from "./networks.ts";
import { RELEASE_CHANNELS, type ReleaseChannel } from "./release.ts";
import type { Scene } from "./scene.ts";
import { Base64url, fromBase64url, HUB_ID_BYTES, KEY_BYTES, SIGNATURE_BYTES } from "./sign-in.ts";

/**
 * The owner role (ADR 0014, section 4): what the phone app and the hub say to each other. It
 * travels inside the same encrypted link (protocol version 3, `/device?v=3`) a shrimp uses, one
 * JSON message per text frame, after the Noise handshake. The hub speaks it only to a key whose
 * entry in `devices.json` is of kind `phone` (the stored record decides, never a claim); a shrimp's
 * or a simulator's key is refused in this role, and a phone's key is refused in the device role.
 *
 *   phone → hub   owner-hello   {v, owner, app, key, sig}    the first message; `sig` over the
 *                                                            version 3 payload with this link's `h`
 *   hub → phone   owner-welcome {owner, hub, phone, now, ops} or owner-error (fatal, then closed)
 *   phone → hub   req           {id, op, …}                  one request; exactly one `res`
 *   hub → phone   res           {id, ok, result | error}
 *   hub → phone   snapshot      {topic, data}                after `subscribe`, and after a reconnect
 *   hub → phone   change        {topic, …}                   what changed since the last one
 *   hub → phone   event         {event}                      a sign-in or a pairing session moved on
 *
 * **State is pushed per topic, as a snapshot and then changes**, so a phone on a slow link gets
 * what changed and nothing else: list topics (`shrimps`, `apps`, `connections`, `asks`, `pages`) send the
 * items that changed (`set`), the ids that went (`del`) and the order when it moved (`order`);
 * object topics (`hub`, `settings`) and a shrimp's screen send their whole (small) value. A
 * shrimp's live screen (`screen:<shrimp>`) is sent only while the app subscribes to it. Nothing
 * secret is ever in this state: no token, no credential, no secret's value, no brain log; names
 * and states only.
 *
 * **Versioning:** `owner-hello` carries `owner: 1`; the hub answers with the version it speaks
 * and the requests it knows (`ops`). Additions (a new request, a new optional field, a new
 * topic) keep the number; a request the hub does not know gets the error `unknown`, and the app
 * hides that feature. The link's own version (3) is the device protocol's.
 */
export const OWNER_VERSION = 1;

/** The longest message the phone may send (a pasted address is at most 8 KB). */
export const MAX_OWNER_MESSAGE = 16 * 1024;

// ---------- enrolment: the one-time secret ----------

/** The enrolment secret's length: 128 bits the hub draws, one use, ten minutes (ADR 0014). */
export const JOIN_SECRET_BYTES = 16;

/** Crockford's base32: no I, L, O or U, so a typed code survives handwriting and fonts. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * The secret as a code a person can type: 26 characters of Crockford base32 in groups of four
 * (`7K2M-9QXD-…-4F`). The 130 bits carry the 128 and two zero bits.
 */
export function encodeJoinCode(secret: Uint8Array): string {
  if (secret.length !== JOIN_SECRET_BYTES) throw new Error("the secret is 16 bytes");
  let bits = 0;
  let acc = 0;
  let out = "";
  for (const b of secret) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(acc >> bits) & 31];
    }
  }
  out += CROCKFORD[(acc << (5 - bits)) & 31];
  return out.match(/.{1,4}/g)!.join("-");
}

/**
 * The secret of a typed code, or null. Forgiving the way Crockford's alphabet is meant to be:
 * case, dashes and spaces do not matter; I and L read as 1, O as 0.
 */
export function decodeJoinCode(text: string): Uint8Array | null {
  const s = text.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  if (s.length !== 26) return null;
  const out = new Uint8Array(JOIN_SECRET_BYTES);
  let acc = 0;
  let bits = 0;
  let i = 0;
  for (const c of s) {
    const v = CROCKFORD.indexOf(c);
    if (v < 0) return null;
    acc = ((acc << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      if (i < JOIN_SECRET_BYTES) out[i++] = (acc >> bits) & 0xff;
    }
  }
  // The two bits past the 128 are zero: one spelling per secret.
  return i === JOIN_SECRET_BYTES && (acc & ((1 << bits) - 1)) === 0 ? out : null;
}

/** Where the app lives on the hub (`static.ts`). */
export const APP_PATH = "/app/";

/**
 * The enrolment link `openshrimp device invite` prints and draws as a QR code:
 * `<origin>/app/#join=<secret, base64url>&hub=<hub id, base64url>`. `origin` is the address the
 * phone should use for the hub (the tailnet name over HTTPS, or loopback on the hub's own
 * computer). The secret is in the **fragment**: a browser never sends it in a request, so it is
 * in no proxy's log and no `Referer`; the app reads it and removes it from the address bar.
 * Nothing in it is secret but the one-time secret; the hub's key is never in it (the phone pins
 * the key from the pairing).
 */
export function joinLink(origin: string, secret: Uint8Array, hubId?: Uint8Array): string {
  const base = origin.replace(/\/+$/, "");
  const hub = hubId ? `&hub=${toB64(hubId)}` : "";
  return `${base}${APP_PATH}#join=${toB64(secret)}${hub}`;
}

const toB64 = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** What the app reads from a scanned, pasted or typed enrolment. */
export interface JoinInput {
  secret: Uint8Array;
  /** The origin of a whole link (absent for a typed code: the app uses its own). */
  origin?: string;
  /** The hub's id, when the link carried it: the app checks the hub it pairs with against it. */
  hubId?: Uint8Array;
}

/**
 * Read an enrolment: a whole link (`https://…/app/#join=…&hub=…`), its fragment alone
 * (`#join=…`), or the typed code (`7K2M-9QXD-…`). Null when it is none of them.
 */
export function parseJoin(text: string): JoinInput | null {
  const t = text.trim();
  const code = decodeJoinCode(t);
  if (code) return { secret: code };
  const hashAt = t.indexOf("#");
  if (hashAt < 0) return null;
  const params = new URLSearchParams(t.slice(hashAt + 1));
  const secret = fromBase64url(params.get("join") ?? "", JOIN_SECRET_BYTES);
  if (!secret) return null;
  const hubText = params.get("hub");
  const hubId = hubText === null ? null : fromBase64url(hubText, HUB_ID_BYTES);
  if (hubText !== null && !hubId) return null;
  let origin: string | undefined;
  if (hashAt > 0) {
    try {
      const u = new URL(t.slice(0, hashAt));
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      origin = u.origin;
    } catch {
      return null;
    }
  }
  return { secret, ...(origin ? { origin } : {}), ...(hubId ? { hubId } : {}) };
}

/** Where a phone connects for this origin: `wss://name/device?v=3` (`ws://` on loopback). */
export function linkUrl(origin: string): string {
  const u = new URL(origin);
  return `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}/device?v=3`;
}

/** The query that sends a pair-mode link to the phone's enrolment window, not a shrimp's. */
export const JOIN_QUERY = "join";

/** `wss://name/device?v=3&join`: where a phone enrols. */
export const enrolUrl = (origin: string) => `${linkUrl(origin)}&${JOIN_QUERY}`;

/** What a phone says about itself in `pair` (the window decides its kind, not this). */
export const PHONE_PAIR = { device: "phone", profile: "phone" } as const;

// ---------- the pairing address (a shrimp's QR code) ----------

/**
 * The pairing address a shrimp's QR code carries (#147, `shrimp_link::address`):
 * `openshrimp:pair?v=1&k=<the device's public key>&s=<the QR secret>`, exactly so (90
 * characters). Null when it is anything else.
 */
export function parsePairingAddress(a: string): { key: Uint8Array; secret: Uint8Array } | null {
  const m = /^openshrimp:pair\?v=1&k=([A-Za-z0-9_-]{43})&s=([A-Za-z0-9_-]{22})$/.exec(a);
  if (!m) return null;
  const key = fromBase64url(m[1]!, KEY_BYTES);
  const secret = fromBase64url(m[2]!, 16);
  return key && secret ? { key, secret } : null;
}

// ---------- phone → hub ----------

export const OwnerHello = z.strictObject({
  t: z.literal("owner-hello"),
  /** The link's protocol version (3). */
  v: z.number().int().positive(),
  /** The owner vocabulary's version the app speaks (`OWNER_VERSION`). */
  owner: z.number().int().positive(),
  /** The app and its version, for the log ("openshrimp-app/0.4.0"). */
  app: z.string().min(1).max(64),
  /** The phone's Ed25519 public key. */
  key: Base64url(KEY_BYTES),
  /** Its signature over the version 3 sign-in payload with this link's `h` (`signInPayload`). */
  sig: Base64url(SIGNATURE_BYTES),
});
export type OwnerHello = z.infer<typeof OwnerHello>;

/** The topics state is pushed in. `screen:<shrimp>`: that shrimp's live screen. */
export const OWNER_TOPICS = [
  "hub",
  "shrimps",
  "apps",
  "connections",
  "asks",
  "pages",
  "settings",
  "updates",
] as const;
export type ListTopic = "shrimps" | "apps" | "connections" | "asks" | "pages";
export type ObjectTopic = "hub" | "settings" | "updates";
export type Topic = (typeof OWNER_TOPICS)[number] | `screen:${string}`;
const TopicName = z.union([
  z.enum(OWNER_TOPICS),
  z.string().regex(/^screen:[A-Za-z0-9._-]{1,40}$/) as z.ZodType<`screen:${string}`>,
]);

const Name = z.string().min(1).max(64);
const ToolMode = z.enum(["runs", "asks"]);

/** What proves the shrimp in front of you: its scanned QR code, or the six digits it shows. */
export const PairProof = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("code"), code: z.string().regex(/^\d{6}$/) }),
  z.strictObject({ kind: z.literal("qr"), address: z.string().min(1).max(200) }),
]);
export type PairProof = z.infer<typeof PairProof>;

const req = <Op extends string, S extends z.ZodRawShape>(op: Op, shape: S) =>
  z.strictObject({
    t: z.literal("req"),
    id: z.number().int().min(0).max(0xffff_ffff),
    op: z.literal(op),
    ...shape,
  });

/**
 * The requests. **Not for the phone** (they stay at the hub's shell, ADR 0014 section 3): adding
 * a stdio connection (it runs a program on the hub), enrolling another phone, creating a token,
 * reading a secret. There is no request for them.
 */
/** What of the user's prompt an agent's headline is written from (`brain.json`, #209, #213). */
export const HEADLINE_SOURCES = ["off", "first-line", "prompt"] as const;
export type HeadlineSource = (typeof HEADLINE_SOURCES)[number];
/** The most characters of the owner's headline style (`agentHeadlineStyle`). */
export const HEADLINE_STYLE_MAX = 300;

/** The voices spoken replies have, per language; the first is that language's own default. */
export const PLAYBACK_VOICES = {
  de: ["thorsten", "kerstin"],
  en: ["ljspeech", "norman"],
} as const;
export type PlaybackLanguage = keyof typeof PLAYBACK_VOICES;
export type PlaybackVoice = (typeof PLAYBACK_VOICES)[PlaybackLanguage][number];

const PushChannels = z.enum(["questions", "pages", "both"]);
const PushRevision = z.uuid();

export const OwnerRequest = z.discriminatedUnion("op", [
  /** Start (or keep) getting these topics: a `snapshot` each, then `change`s. */
  req("subscribe", { topics: z.array(TopicName).min(1).max(16) }),
  req("unsubscribe", { topics: z.array(TopicName).min(1).max(16) }),
  /**
   * Answer an ask by its id; the first answer counts, phone or shrimp. `rev`: the ask's `rev` as
   * the phone showed it (sent only when the ask carried one: an older hub's strict schema refuses
   * the field). A stale one is refused (`conflict`) and the ask stays open; a Yes without it never
   * approves an outside action (talk ownership, #100 × #156).
   */
  req("answer", {
    ask: z.string().min(1).max(128),
    value: z.string().min(1).max(32),
    rev: z.number().int().min(0).max(0xffff_ffff).optional(),
  }),
  /** Fetch a single body. Only an explicit acknowledgement starts the read clock. */
  req("page-open", { pageId: PageSummary.shape.id }),
  req("page-read", { pageId: PageSummary.shape.id }),
  req("page-keep", { pageId: PageSummary.shape.id, kept: z.boolean() }),
  req("page-watch", { pageId: PageSummary.shape.id }),
  req("page-unwatch", PageUnwatch.shape),
  req("page-set-row", PageRow.shape),
  /** A tool runs or asks; both apply at once (a paired phone is trusted, #104). */
  req("set-approval", { connection: Name, tool: z.string().min(1).max(128), mode: ToolMode }),
  /** An app on (resumed) or off (paused). */
  req("set-app", { app: Name, on: z.boolean() }),
  /** Unpair a shrimp: it is removed from `devices.json` and its link is closed. */
  req("forget-shrimp", { shrimp: Name }),
  /**
   * A shrimp's saved Wi-Fi networks and its tailnet route (networks.ts), only for a shrimp whose
   * item says `networks`. Handled now or refused: never kept for a shrimp that is away.
   */
  req("networks", { shrimp: Name, action: OwnerNetworkAction }),
  /** Open a pairing window for a shrimp (ADR 0010's PWA flow): `{session, until}`. */
  req("pair-open", {}),
  /** The proof for the shrimp asking now: the QR code's address, or the typed six digits. */
  req("pair-submit", { session: z.string().min(1).max(64), proof: PairProof }),
  req("pair-close", { session: z.string().min(1).max(64) }),
  /** After "Paired": the shrimp takes over on its own screen. */
  req("hand-over", { shrimp: Name }),
  /** Start signing in to a connection: the provider's address to open (`sign-in-start`). */
  req("sign-in-start", { connection: Name }),
  /** The address the browser ended on (pasted, or caught by the app). */
  req("sign-in-finish", {
    attempt: z.string().min(1).max(64),
    address: z.string().min(1).max(8192),
  }),
  req("sign-in-cancel", { attempt: z.string().min(1).max(64) }),
  /**
   * Look for a release now (the phone's "Check for updates now"): `{ok, text}`, and the
   * `updates` topic follows. At most one check a minute reaches GitHub; a second within the
   * minute gets the last one's result.
   */
  req("updates-check", {}),
  /**
   * Change the update settings; only the fields given change. `at`: the daily check's time
   * (`hh:mm`, the hub's local time), null for the hub's default. The pre-release channel runs
   * what the main branch ships: the phone shows `channels`' words for it before it sends this.
   */
  req("updates-settings", {
    check: z.boolean().optional(),
    at: z
      .string()
      .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "a time hh:mm")
      .nullable()
      .optional(),
    channel: z.enum(RELEASE_CHANNELS).optional(),
    automatic: z.boolean().optional(),
  }),
  /**
   * The system update's Yes (ADR 0015, section 6; #237): the hub first, then every shrimp, one
   * by one. `version`: the release the phone showed (`system.question.version`); another one is
   * refused (`conflict`), so a Yes never installs what the owner did not see. Refused while a run
   * is under way, and from a phone set to not trusted (installing is loosening, ADR 0014).
   */
  req("updates-start", { version: z.string().min(1).max(32) }),
  /** "Later": the question comes back the next day (local midnight); automatic runs wait too. */
  req("updates-later", { version: z.string().min(1).max(32) }),
  /** Stop a system update: the shrimps not started yet are not started (the hub's own step,
   * once begun, runs to its restart). */
  req("updates-cancel", {}),
  /**
   * Web Push (#292): the hub's VAPID public key (`applicationServerKey`), made the first time it
   * is asked for. Asking for it turns nothing on.
   */
  req("push-key", {}),
  /**
   * This phone's push subscription (`PushSubscription.toJSON()`). Replaces the previous one.
   * Send again to change channels or previews. The hub sends only to a known push service's
   * `https://` address (Apple's, Google's, Mozilla's, Microsoft's).
   */
  req("push-subscribe", {
    endpoint: z.string().min(1).max(1024),
    p256dh: Base64url(65),
    auth: Base64url(16),
    preview: z.boolean(),
    /** Only when hub.push.pages is present. Older phones subscribe to questions. */
    channels: PushChannels.optional(),
    /** Echo hub.push.rev when present, including on automatic renewal. */
    rev: PushRevision.optional(),
  }),
  /** Reduce an existing subscription without browser permission or new keys. */
  req("push-reduce", {
    channels: PushChannels,
    preview: z.boolean(),
    rev: PushRevision,
  }),
  /** Notifications off for this phone: the hub forgets its subscription. */
  req("push-unsubscribe", { rev: PushRevision.optional() }),
  /** One notification now, to this phone (at most one every 10 s). */
  req("push-test", {}),
  /**
   * Agent headlines (#213): where they come from and the owner's style words, as `brain.json`'s
   * `agentHeadlineSource` and `agentHeadlineStyle`. Only those given change; an empty style
   * removes it. The hub checks them as it does at start and keeps the file's other settings.
   */
  req("set-headlines", {
    source: z.enum(HEADLINE_SOURCES).optional(),
    style: z.string().max(HEADLINE_STYLE_MAX).optional(),
  }),
  /**
   * Spoken replies (an experiment): on or off, and the voice, which must speak the language.
   * Always the whole choice; it applies at once.
   */
  req("set-playback", {
    enabled: z.boolean(),
    language: z.enum(["de", "en"]),
    voice: z.enum([...PLAYBACK_VOICES.de, ...PLAYBACK_VOICES.en]),
  }).refine((m) => (PLAYBACK_VOICES[m.language] as readonly string[]).includes(m.voice), {
    path: ["voice"],
    message: "not a voice of this language",
  }),
  /** A role's provider and model, among those set up at the hub. */
  req("set-role", {
    role: z.enum(["assistant", "cheap"]),
    provider: z.string().min(1).max(64),
    model: z.string().min(1).max(100),
  }),
]);
export type OwnerRequest = z.infer<typeof OwnerRequest>;
export type OwnerOp = OwnerRequest["op"];
export const OWNER_OPS = OwnerRequest.options.map((o) => o.shape.op.value) as OwnerOp[];

export const OwnerPhoneMessage = z.union([OwnerHello, OwnerRequest]);
export type OwnerPhoneMessage = z.infer<typeof OwnerPhoneMessage>;

// ---------- hub → phone: the state ----------

/** The kind icons (the device's kinds and the phone's own). */
export type IconKind = string;

export interface HubState {
  id: string;
  name: string;
  version: string;
  /** This phone's name on the hub. */
  phone: string;
  /**
   * This phone's questions (`on`), sent pages (`pages`, absent on older hubs) and shared
   * preview preference. No push object when the hub can't send notifications.
   */
  push?: { on: boolean; preview: boolean; pages?: boolean; rev?: string };
}

export interface ShrimpItem {
  /** Its name on the hub (unique): the id requests use. */
  id: string;
  name: string;
  /** "A shrimp" or "A simulator in a browser", and where it connects from. */
  where: string;
  /** It shows the scene, its asks and a hand-over now. */
  online: boolean;
  /**
   * Connected, but for updates only: it speaks another protocol version than the hub (the
   * lifeline, ADR 0015, section 5) and shows none of the hub's screens; `online` is false.
   */
  updatesOnly?: boolean;
  /** One line for its screen ("Pasta timer, 12:40 left"); empty when nothing is on it. */
  showing: string;
  /** The same in a few words, for two side by side. */
  brief: string;
  /** Something on its screen waits for an answer. */
  asks: boolean;
  battery?: number;
  /** When it was last connected (ms), when it is not now. */
  lastSeen?: number;
  /**
   * The firmware it said it runs at its last sign-in (#270): the version, and the short hash of
   * its image (`5c25cc2`) when it said one. Absent: a hub before this field, or never said.
   */
  firmware?: { version: string; hash: string | null };
  /** Its networks can be managed now (`networks`): online, encrypted, and its firmware can. */
  networks?: true;
}

export interface AppItem {
  id: string;
  name: string;
  kind: IconKind;
  on: boolean;
  /** "Running", "Paused", "Waits for your yes", "Broken". */
  state: string;
  next: string;
  /** "Built in", "Made by your assistant". */
  by: string;
}

export interface ToolItem {
  id: string;
  title: string;
  changes: boolean;
  mode: "runs" | "asks";
  /** The agent asked to let it run without asking: that ask's id. */
  request?: string;
}

export interface ConnectionItem {
  id: string;
  name: string;
  kind: IconKind;
  /** What it is for, from the server or the hub ("Read, search and send"). */
  what: string;
  /** `available`: set up, not signed in yet; `signed-out`: needs signing in again. */
  state: "available" | "connected" | "signed-out";
  /** How it signs in: `oauth` (`sign-in-start`), `secret` or `none` (nothing to do here). */
  auth: "none" | "secret" | "oauth";
  /** In the server's own order; empty until the hub has listed them. */
  tools: ToolItem[];
  signIn: { site: string; defaults: string };
  /** Why it cannot be used now, for people ("the server did not answer"). */
  problem?: string;
}

export interface AskItem {
  id: string;
  /** Where it comes from: the talk flow (the brain, an outside action), an app, an agent. */
  source: "talk" | "app" | "agent";
  from: string;
  kind: IconKind;
  /** The question as the shrimp's bubble says it (the headline and what the Yes rests on). */
  question: string;
  /**
   * The question alone, in plain words (the hub's composed headline, #171; a widget ask's own
   * headline): the phone's title. Absent from an older hub: show `question`. The labelled lines
   * of a composed question are `detail.fields`. All of it is text, never markup.
   */
  headline?: string;
  /** The shrimps that show it too, by name. */
  on: string[];
  at: number;
  /** No-side first, yes-side last. */
  options: { label: string; value: string }[];
  /** Text only (ADR 0014: no markup, no links that act). */
  detail?: { fields?: { label: string; value: string }[]; body?: string; note?: string };
  /** The agent asked to loosen a tool: this ask is that request. */
  loosening?: { connection: string; tool: string };
  /**
   * The ask's revision as the shrimps show it (the talk state's `rev` for `talk:`, the widget's
   * `rev` for `widget:`): an answer names it, so a question replaced meanwhile is never answered
   * blind (#100). Absent from a hub before talk ownership; the app then sends none.
   */
  rev?: number;
  /** Settled: by whom and how. It stays a moment, then leaves. */
  answered?: { value: string; label: string; by: "phone" | "shrimp" | "hub"; name?: string };
}

export interface RoleItem {
  id: "assistant" | "cheap";
  title: string;
  what: string;
  /** `claude-code`, `api`, or `none` when the role is off. */
  provider: string;
  via: string;
  model: string;
  /** Where an API provider is (its host); never a key. */
  address?: string;
  /** What the hub is set up with: the phone picks among these, nothing new. */
  choices: { provider: string; via: string; models: string[] }[];
  /** `off`, `stopped`, `ready`, `busy`, `failed`. */
  state: string;
}

export interface SettingsState {
  roles: RoleItem[];
  secrets: { store: string; bound: string; strongest: boolean; others: string[] };
  leaves: string;
  /** Agent headlines (#213). Absent: a hub before them (the phone shows no Headlines). */
  headlines?: HeadlinesState;
  /** Spoken replies. Absent: a hub without them (the phone shows no Spoken replies). */
  playback?: PlaybackState;
}

/** Spoken replies: the hub speaks its replies to spoken requests on a compatible S3 shrimp. */
export interface PlaybackState {
  enabled: boolean;
  language: PlaybackLanguage;
  voice: PlaybackVoice;
  /** The selected voice is installed on the hub (`openshrimp voice playback-setup`). */
  ready: boolean;
}

/** Agent headlines as `brain.json` has them, with what each source sends, in words (#213). */
export interface HeadlinesState {
  /** The source in effect. */
  source: HeadlineSource;
  /** `brain.json` names none: `source` is the hub's default for its cheap model. */
  isDefault: boolean;
  /** The owner's style words ("" when none). */
  style: string;
  styleMax: number;
  /** Per source, off first: a short label and what it sends where, one or two sentences. */
  sources: { id: HeadlineSource; label: string; words: string }[];
  /** Said when no model writes headlines now (no cheap model, or `agentHeadlines: false`). */
  note?: string;
  /** The hub started with a broken brain.json: a change applies at its next start (said here). */
  problem?: string;
}

/**
 * The hub's own updates (epic #227, ADR 0015 section 6): what it runs, the channel, the daily
 * check and what it found. State only: installing is not here yet.
 */
export interface UpdatesState {
  /** What this hub runs, and how it was installed. */
  current: { version: string; kind: "release" | "checkout" | "nix" | "unknown" };
  /** This hub installs an update itself (a release install, once that is built); else the owner does. */
  installs: boolean;
  settings: {
    /** The daily check is on. */
    check: boolean;
    /** Its time (`hh:mm`, the hub's local time), and whether that is the hub's default. */
    at: string;
    atDefault: boolean;
    channel: ReleaseChannel;
    /** Install without asking, at the check's time (stored; acting on it comes later). */
    automatic: boolean;
  };
  /** What each channel means, one sentence each, for the switch. */
  channels: { id: ReleaseChannel; words: string }[];
  /** When the daily check runs next (ms); null when it is off or cannot run. */
  next: number | null;
  /** A check is running now. */
  checking: boolean;
  /** The last check: when, whether it reached an answer, and that answer in one line. */
  last: { at: number; ok: boolean; text: string } | null;
  /** A newer release than this hub, verified (its order is above the hub's). */
  available: { version: string; channel: ReleaseChannel; text: string } | null;
  /** The whole in one sentence ("Up to date: 0.4.0-pre.3."). */
  summary: string;
  /**
   * The hub's time zone (IANA, "UTC", "America/New_York"): `settings.at` and the daily check are in it, so
   * whoever shows `next` or `last.at` shows them in this zone too. Absent: a hub before this field.
   */
  zone?: string;
  /**
   * A release install's last update of itself (the launcher's record): on trial now, updated,
   * went back (and why), in one sentence. Absent or null: none, or not a release install.
   */
  hubUpdate?: {
    outcome: "on-trial" | "updated" | "went-back" | "failed";
    version: string;
    from: string | null;
    /** When it ended (ms); null while on trial. */
    at: number | null;
    text: string;
  } | null;
  /** The system update (#237): its question, its Later, and the run. Absent: an older hub. */
  system?: SystemUpdateState | null;
}

/**
 * Where a system update is (ADR 0015, section 6; #237). One version, one Yes: the hub first,
 * then every shrimp, one after another.
 *
 * - `hub`: the hub's own step: the firmware is fetched and staged, the new hub installed beside
 *   this one; `restarting`: switched, the hub restarts into it (and must prove itself);
 * - `shrimps`: one shrimp at a time; `waiting`: every shrimp left waits (away, below the power
 *   rule, busy); the run goes on when one can;
 * - the ends: `done`; `stopped` (a shrimp went back: the rest were not started); `went-back`
 *   (the new hub was not healthy, the launcher went back: no shrimp was touched); `failed`
 *   (before the switch: nothing changed); `cancelled`; `replaced` (a newer release's run took
 *   over a run that only waited).
 */
export type SystemPhase =
  | "hub"
  | "restarting"
  | "shrimps"
  | "waiting"
  | "done"
  | "stopped"
  | "went-back"
  | "failed"
  | "cancelled"
  | "replaced";

/** A shrimp's place in a system update. `current`: it runs the release's firmware already. */
export type SystemShrimpStep =
  | "queued"
  | "updating"
  | "waiting"
  | "updated"
  | "current"
  | "failed"
  | "rolled-back"
  | "not-started"
  | "skipped";

/** The hub's own step in a system update. `skipped`: it runs the release already. */
export type SystemHubStep =
  | "staging"
  | "installing"
  | "restarting"
  | "on-trial"
  | "updated"
  | "went-back"
  | "failed"
  | "skipped";

export interface SystemUpdateState {
  /**
   * The question the moments ask ("Update to 0.4.0? · hub + 2 shrimps"): a newer release this
   * hub installs with one Yes. Null: none, Later holds, a run is under way, or this hub does not
   * install itself (`can`).
   */
  question: {
    version: string;
    channel: ReleaseChannel;
    /** What the Yes covers: the hub, and the shrimps (by name) that would be updated. */
    scope: { hub: boolean; shrimps: string[] };
    text: string;
  } | null;
  /** Later was said for `version`: the question comes back at `until` (ms). */
  later: { version: string; until: number } | null;
  /** The run under way, or the last one. */
  run: {
    id: string;
    version: string;
    /** The hub's version when it started. */
    from: string;
    /** The owner's Yes, or automatic updates at the daily check's time. */
    by: "owner" | "automatic";
    who: string;
    started: number;
    /** When it ended (ms); null while it runs. */
    ended: number | null;
    phase: SystemPhase;
    hub: SystemHubStep;
    /**
     * `percent`: how much of the image a shrimp being updated has (`updating` only; absent before
     * its first chunk, and from a hub before this field).
     */
    shrimps: {
      name: string;
      step: SystemShrimpStep;
      text: string;
      percent?: number;
    }[];
    /** Where it is, in one sentence. */
    text: string;
  } | null;
  /** This hub can run a system update (a release install under its launcher); else why not. */
  can: { ok: boolean; text: string };
  /**
   * The newest release is held back: it went back or failed here, so it is not asked about (nor
   * installed automatically) until a newer release appears. `openshrimp update install
   * <version>` may still try it. Absent from a hub before this field.
   */
  held?: { version: string; text: string } | null;
  /**
   * The last run stopped (a shrimp went back) or ended with shrimps not updated, and the hub runs
   * its version: a Yes for exactly `version` updates those shrimps (firmware only). Absent from
   * a hub before this field.
   */
  rest?: { version: string; shrimps: string[]; text: string } | null;
}

/** What a system update says as it goes (the moments hang on these; #269, #270). */
export type SystemUpdateEvent =
  | { step: "question"; version: string; scope: { hub: boolean; shrimps: string[] } }
  | { step: "later"; version: string; until: number }
  | { step: "started"; version: string; by: "owner" | "automatic" }
  /** Hub first: the firmware is staged and the hub installed. */
  | { step: "hub"; version: string }
  /** The hub restarts into the new release (the shrimps' "<hub> is updating"). */
  | { step: "hub-restarting"; version: string }
  | { step: "hub-updated"; version: string }
  | { step: "hub-went-back"; version: string; text: string }
  /** A shrimp's turn: it counts now, without a question. */
  | { step: "shrimp"; name: string; version: string }
  | { step: "shrimp-waiting"; name: string; text: string }
  | { step: "shrimp-done"; name: string; result: SystemShrimpStep; text: string }
  | { step: "ended"; phase: SystemPhase; text: string };

/** A shrimp's screen: the scene and the widgets it names (each its spec with its state). */
export interface ScreenState {
  scene: Scene;
  widgets: Record<string, unknown>;
}

export interface TopicData {
  hub: HubState;
  shrimps: ShrimpItem[];
  apps: AppItem[];
  connections: ConnectionItem[];
  asks: AskItem[];
  pages: PagesState;
  settings: SettingsState;
  updates: UpdatesState;
}

// ---------- hub → phone: the messages ----------

export interface OwnerWelcome {
  t: "owner-welcome";
  owner: number;
  hub: { id: string; name: string; version: string };
  phone: { name: string; fingerprint: string };
  now: number;
  /** The requests this hub knows. */
  ops: string[];
}

/** Why the hub ends the owner role: the phone is not (or no longer) paired, or not a phone. */
export const OWNER_REFUSALS = [
  "not-paired",
  "not-a-phone",
  "sign-in",
  "version",
  "invalid",
] as const;
export interface OwnerError {
  t: "owner-error";
  code: (typeof OWNER_REFUSALS)[number];
  message: string;
}

/** A request's failure: `fix` is a sentence for the person. */
export const OWNER_ERROR_CODES = [
  "unknown",
  "invalid",
  "not-found",
  "conflict",
  "refused",
  "timeout",
  "unavailable",
] as const;
export type OwnerErrorCode = (typeof OWNER_ERROR_CODES)[number];

export type OwnerResponse =
  | { t: "res"; id: number; ok: true; result: Record<string, unknown> }
  | {
      t: "res";
      id: number;
      ok: false;
      error: { code: OwnerErrorCode; message: string; fix: string };
    };

/** Validate the envelope before matching a live reading or edit to its pending request. */
const responseId = z.int().min(0).max(0xffff_ffff);
export const LivePageResponse = z.discriminatedUnion("ok", [
  z.strictObject({ t: z.literal("res"), id: responseId, ok: z.literal(true), result: z.unknown() }),
  z.strictObject({
    t: z.literal("res"),
    id: responseId,
    ok: z.literal(false),
    error: z.strictObject({
      code: z.enum(OWNER_ERROR_CODES),
      message: z.string().max(200),
      fix: z.string().max(200),
    }),
  }),
]);

export interface OwnerSnapshot {
  t: "snapshot";
  topic: Topic;
  data: unknown;
}

export interface OwnerChange {
  t: "change";
  topic: Topic;
  /** List topics: the items that are new or changed. */
  set?: { id: string }[];
  /** List topics: the ids that went. */
  del?: string[];
  /** List topics: every id in order, when the order or the membership moved. */
  order?: string[];
  /** Object topics and screens: the whole new value. */
  data?: unknown;
}

/** Results of requests, by op (what `res.result` holds). */
export interface OwnerResults {
  subscribe: Record<string, never>;
  unsubscribe: Record<string, never>;
  answer: { counted: true } | { counted: false; by: string; value: string; label: string };
  "page-open": PageOpenResult;
  "page-read": PageUpdateResult;
  "page-keep": PageUpdateResult;
  "page-watch": PageView;
  "page-unwatch": z.infer<typeof PageUnwatch>;
  "page-set-row": z.infer<typeof PageRow>;
  "set-approval": { before: "runs" | "asks"; after: "runs" | "asks" };
  "set-app": { on: boolean };
  "forget-shrimp": Record<string, never>;
  networks: OwnerNetworkState;
  "pair-open": { session: string; until: number };
  "pair-submit":
    | { ok: true; shrimp: string }
    | { ok: false; reason: "wrong-code"; triesLeft: number }
    | { ok: false; reason: "paused" | "no-shrimp" | "closed" };
  "pair-close": Record<string, never>;
  "hand-over": Record<string, never>;
  "sign-in-start": {
    attempt: string;
    url: string;
    site: string;
    scopes: { scope: string; words: string }[];
    expiresAt: number;
    /** Where the provider sends the browser back (the hub's; the app catches or the user pastes). */
    redirect: string;
  };
  "sign-in-finish": { ok: boolean; text: string };
  "sign-in-cancel": Record<string, never>;
  "set-role": { provider: string; model: string };
  /** The choice as the hub keeps it now. */
  "set-playback": PlaybackState;
  /**
   * What `brain.json` says now, and when the hub takes it: `now`, or `restart` (it started with a
   * broken brain.json, fixed since by hand).
   */
  "set-headlines": { source: HeadlineSource; style: string; applies: "now" | "restart" };
  /** The VAPID public key: an uncompressed P-256 point, base64url. */
  "push-key": { key: string };
  "push-subscribe": { on: true; preview: boolean };
  "push-reduce": { preview: boolean; rev: string };
  "push-unsubscribe": { on: false };
  "push-test": { ok: boolean; text: string };
  "updates-check": { ok: boolean; text: string };
  /** The settings as they are now, and one sentence on what the change means. */
  "updates-settings": { settings: UpdatesState["settings"]; said: string };
  /** The run started (it goes on in the `updates` topic and `update` events). */
  "updates-start": { run: string; text: string };
  "updates-later": { until: number; text: string };
  "updates-cancel": { text: string };
}

export type OwnerEvent =
  /** A sign-in ended (here, by a paste, on the hub's machine, or ran out). */
  | { kind: "sign-in"; attempt: string; connection: string; ok: boolean; text: string }
  /** A pairing session moved on: a shrimp asks, checking, a wrong code, paired, closed. */
  | {
      kind: "pairing";
      session: string;
      step: "asking" | "checking" | "wrong-code" | "dropped" | "paired" | "closed";
      shrimp?: string;
      triesLeft?: number;
      reason?: string;
    }
  /** The system update moved on (#237): the moments hang on it. */
  | { kind: "update"; event: SystemUpdateEvent };

export type OwnerHubMessage =
  | OwnerWelcome
  | OwnerError
  | OwnerResponse
  | OwnerSnapshot
  | OwnerChange
  | z.infer<typeof PageViewPush>
  | { t: "event"; event: OwnerEvent };

// ---------- Web Push: what a notification carries (#292) ----------

/**
 * The plaintext of a push (encrypted for the phone, RFC 8291): what the service worker shows.
 * Text only. `ask`: the question's id (a tap opens `#/asks/<id>`); `open`: the ids still open
 * when it was sent (absent when there are many), so the worker closes notifications of questions
 * answered meanwhile. A worker that doesn't know `kind` shows `title` and `body`.
 */
export type PushMessage =
  | {
      v: 1;
      kind: "ask";
      ask: string;
      title: string;
      body: string;
      open?: string[];
    }
  | { v: 1; kind: "page"; pageId: string; title: string; body: string }
  | { v: 1; kind: "test"; title: string; body: string };

// ---------- parsing ----------

function parse<T>(schema: z.ZodType<T>, text: string): Parsed<T> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, message: r.data };
  // A diagnostic can quote what was sent: never a password or a network's name.
  if ((json as { op?: unknown } | null)?.op === "networks")
    return { ok: false, error: "invalid networks request" };
  const first = r.error.issues[0]!;
  const at = first.path.length ? first.path.join(".") : "message";
  return { ok: false, error: `${at}: ${first.message}`.slice(0, 200) };
}

/** What the hub reads from a phone. */
export const parseOwnerMessage = (text: string): Parsed<OwnerPhoneMessage> =>
  text.length > MAX_OWNER_MESSAGE
    ? { ok: false, error: "message too large" }
    : parse(OwnerPhoneMessage, text);

/** What the phone reads from the hub: JSON with a known `t` (the hub is trusted for shapes). */
export function parseOwnerHubMessage(text: string): Parsed<OwnerHubMessage> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  const t = (json as { t?: unknown } | null)?.t;
  if (
    typeof t === "string" &&
    ["owner-welcome", "owner-error", "res", "snapshot", "change", "page-view", "event"].includes(t)
  )
    return { ok: true, message: json as OwnerHubMessage };
  return { ok: false, error: `not an owner message (t: ${String(t)})` };
}
