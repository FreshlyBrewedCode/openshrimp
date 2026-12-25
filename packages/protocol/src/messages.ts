import {
  Countdown,
  ELEMENT_KEY,
  ELEMENTS,
  ELEMENT_TYPES,
  ENTITIES_MAX,
  EntityItem,
  EntityCount,
  Elapsed,
  Kind,
  Mark,
  MAX_ELEMENTS,
  Since,
  Progress,
  Status,
  WidgetSurface,
  type ElementType,
} from "@openshrimp/schema";
import { z } from "zod";
import { AUDIO_FORMATS, AUDIO_RATE } from "./audio.ts";
import { Networks, NetworksResult } from "./networks.ts";
import { Scene, WidgetId } from "./scene.ts";
import {
  FirmwareKeyOffer,
  FirmwareTrust,
  ImageHash,
  Lifeline,
  UpdateCancel,
  UpdateOffer,
  UpdateRequest,
  UpdateState,
} from "./update.ts";
import { Base64url, HUB_ID_BYTES, KEY_BYTES, NONCE_BYTES, SIGNATURE_BYTES } from "./sign-in.ts";

/**
 * The device protocol: every message between a device (or the lab's simulator) and its one
 * controller, the hub. Transport-independent: one JSON object per WebSocket text frame now, one
 * per GATT write later.
 *
 * Rules that keep it cheap for a small device and a slow, lossy link:
 * - Every message is a flat JSON object with a `t` tag. Unions are tagged (`t`, `kind`, an
 *   element's `type`); nothing has to be guessed from its shape.
 * - Only plain JSON: strings, numbers, booleans, arrays, objects. Times are epoch ms (`now`) or
 *   ISO 8601 inside time bindings.
 * - `define` is idempotent: the same `id` + `rev` can arrive twice. `patch` replaces whole prop
 *   values, so a repeated patch is harmless too. `scene` is always the whole scene.
 * - Every connection starts with the hub's `challenge`; the device's first message is `hello`,
 *   signed with its key when it has one (the sign-in, `sign-in.ts`).
 * - After every `hello` the hub sends the full state (`welcome`, every `define`, the `scene`),
 *   so a reconnect needs no resume logic: the device drops what it held on `welcome`.
 * - Additions inside a version are new optional fields or new message types, which an older
 *   peer ignores. `PROTOCOL_VERSION` moves only when a field changes meaning or goes away.
 * - The hub serves `PROTOCOL_VERSION` and the one before fully, and keeps the encrypted link
 *   open for the lifeline (the update messages) for any other version (lifeline.ts).
 */

/**
 * Version 3: the encrypted link (ADR 0010; README, "Link"). The device opens `/device?v=3` and
 * speaks first with a Noise handshake (`@openshrimp/link`); every message below then travels
 * inside it, `hello` signs the handshake hash instead of a challenge's nonce, and `challenge` is
 * gone. The messages themselves are those of version 2.
 */
export const PROTOCOL_VERSION = 3;

/**
 * Version 2: the clear-text link with the sign-in (a `challenge` opens every connection, `hello`
 * carries `key` and `sig`). The hub still serves it, byte for byte, to firmware released before
 * version 3 (served as "not encrypted"), until the firmware speaks version 3 (epic #103).
 * Version 1 was wave 1 (hello, welcome, define, patch, scene, forget, event, ack, error).
 */
export const PLAIN_PROTOCOL_VERSION = 2;

/** A device's own id: stable across reboots, no secrets, no serial numbers. */
export const DeviceId = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,64}$/, "a device id is 1 to 64 letters, digits, dots, dashes or _");

const ElementKey = z.string().regex(ELEMENT_KEY);
const TimeText = z.union([Countdown, Elapsed]);

// ---------- device → hub ----------

/**
 * The first message on every connection. Says who the device is and what it can draw; the hub
 * compiles widgets for exactly that. A device with a key signs in here: `key` and `sig` over the
 * connection's `challenge` (both or neither; see `signInPayload`). Without them it is an
 * unsigned device, which the hub lets in on loopback only (the simulator, until it pairs).
 */
/**
 * Elements of catalog version 1 that version 2 removed. A device on catalog 1 (its firmware from
 * before the Headline epic) still announces them in `hello`; the hub serves it through a
 * compatibility path (packages/hub/src/catalog1.ts) until the firmware speaks version 2 (#68).
 */
export const CATALOG_1_ONLY = ["Shrimp", "Result"] as const;

export const Hello = z.strictObject({
  t: z.literal("hello"),
  /** The protocol version the device speaks (`PROTOCOL_VERSION`). */
  v: z.number().int().positive(),
  device: DeviceId,
  /** Form-factor profile, e.g. `square-240`. A string, so the hub can say "unknown profile". */
  profile: z.string().min(1).max(32),
  /** The widget catalog version the device implements (`SCHEMA_VERSION` in packages/schema). */
  catalog: z.number().int().positive(),
  /** Echo only if the encrypted hub intro advertised grid patches. Older hellos are strict. */
  gridPatches: z.literal(true).optional(),
  /** Echo only after the encrypted hub intro advertised checklist edits. */
  rowEdits: z.literal(true).optional(),
  /** Echo only after the pinned hub's encrypted intro offered `networks` (networks.ts). */
  networks: z.literal(true).optional(),
  /**
   * The elements the device draws, when it lacks some; omitted = the whole catalog. The hub
   * replaces the missing ones by their fallbacks (Steps → Bar, …) before sending.
   */
  elements: z
    .array(z.enum([...ELEMENT_TYPES, ...CATALOG_1_ONLY]))
    .max(ELEMENT_TYPES.length + CATALOG_1_ONLY.length)
    .optional(),
  touch: z.boolean(),
  audio: z.boolean(),
  /** Echo only after this encrypted hub offered speaker playback. */
  speaker: z.literal(true).optional(),
  /** Physical buttons (the first boards have three: top, middle, bottom). */
  buttons: z.number().int().min(0).max(8),
  firmware: z.string().min(1).max(32),
  /** The device's Ed25519 public key, 32 bytes as unpadded base64url: its identity. */
  key: Base64url(KEY_BYTES).optional(),
  /** Ed25519 signature (64 bytes, unpadded base64url) of the sign-in payload for this connection. */
  sig: Base64url(SIGNATURE_BYTES).optional(),
  /**
   * The running image's SHA-256 (lowercase hex) and its order (its kept manifest's; 0 for an
   * image flashed by cable). Sent only to a hub whose `hub` message carried `lifeline`: an
   * older hub's `hello` is strict and would refuse them (lifeline.ts).
   */
  image: ImageHash.optional(),
  order: z.number().int().min(0).max(0xffff_ffff).optional(),
});
export type Hello = z.infer<typeof Hello>;

/**
 * The frozen head of `hello`, read leniently (any other field is ignored), so that a hub can put
 * a device of any protocol version on the lifeline (lifeline.ts): `v`, who it is (`device`,
 * `key`, `sig`) and what it runs (`firmware` in words, `image` and `order`). The full `hello` of a
 * version the hub serves is then read strictly ({@link Hello}).
 */
export const HelloHead = z.looseObject({
  t: z.literal("hello"),
  v: z.number().int().positive(),
  device: DeviceId,
  firmware: z.string().min(1).max(32),
  key: Base64url(KEY_BYTES).optional(),
  sig: Base64url(SIGNATURE_BYTES).optional(),
  image: ImageHash.optional(),
  order: z.number().int().min(0).max(0xffff_ffff).optional(),
});
export type HelloHead = z.infer<typeof HelloHead>;

/**
 * Something the user did. `n` (optional) numbers events so a device can re-send the ones the hub
 * has not acknowledged (`ack`) after a reconnect; the hub ignores numbers it has already seen.
 */
const eventBase = {
  t: z.literal("event"),
  n: z.number().int().min(0).max(0xffff_ffff).optional(),
};

export const ButtonEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("button"),
  button: z.enum(["top", "middle", "bottom"]),
  press: z.enum(["short", "long"]),
});
/** A Choice or PhoneOption answered: `value` is the option's `value`. */
/**
 * The revision of what was on screen when the person answered (talk ownership, #100): on
 * `choose` the widget's `rev` (the ask's id is the widget's), on `talk` the talk state's `rev`.
 * Optional and additive: a device sends it only to a hub whose `welcome` carried `talk` (a hub
 * that reads it; an older hub's strict schema would refuse the event), and the hub refuses an
 * answer whose revision is stale. An answer without it keeps the old behaviour for the hub's own
 * asks, but never approves an outside action or an app's connection call.
 */
const Rev = z.number().int().min(0).max(0xffff_ffff);
export const ChooseEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("choose"),
  widget: WidgetId,
  element: ElementKey,
  value: z.string().min(1).max(32),
  /** The widget's `rev` the device showed when the finger landed or the button went down. */
  rev: Rev.optional(),
});
/** A Toggle flipped: `value` is the new state the device already shows. */
export const ToggleEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("toggle"),
  widget: WidgetId,
  element: ElementKey,
  value: z.boolean(),
});
const RowToken = z.string().regex(/^[0-9a-f]{32}$/);
/** One press on an offered drawing. Never queue for replay. */
export const SetRowEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("set-row"),
  n: eventBase.n.unwrap(),
  offer: RowToken,
  /** Zero-based index in this drawing's complete List, before layout or paging. */
  row: z.int().min(0).max(7),
  done: z.boolean(),
});
export type SetRowEvent = z.infer<typeof SetRowEvent>;
/**
 * The user put a widget away on the device (a flick to the side, or the hold of left let go after
 * 0.8 s; ADR 0017): the hub dismisses what is finished (the hold said "Dismiss") and hides what
 * is alive ("Hide"); a question is never put away. A device sends it for a living widget only to
 * a hub whose `welcome` carried `shelf` (before it, only for a notice).
 */
export const DismissEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("dismiss"),
  widget: WidgetId,
});
/**
 * The shelf (ADR 0017, #252), sent only to a hub whose `welcome` carried `shelf` 2 or more.
 * Without `open`: open it (the left button held 1.6 s, the ladder's second step, or held 0.8 s
 * where nothing is looked at, or a swipe rightwards from the left edge); the hub ignores it
 * while the shelf is empty. While it is open the same event says it is in use (its pointer
 * stepped on the device; at most every 10 s): its calm time starts again. `open: false`: the
 * device covered it (the control centre opened), the hub closes it. The shelf is the widget
 * `SHELF_WIDGET`; a widget is brought back by `choose` on its Entities element with the item's
 * id as the value.
 */
export const ShelfEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("shelf"),
  open: z.literal(false).optional(),
});
/**
 * The control centre's tile "Clear" (design round 9, point 3; #255): put everything away, as the
 * assistant's `put_away` with `all` does. What is finished is dismissed, what is alive is hidden
 * (it runs on), an open question is spared. A device sends it only while the hub's last scene
 * carried `clearable` (an older hub never sends it, and would refuse the event).
 */
export const ClearEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("clear"),
});
/**
 * A tap on a pane, a strip or a peek (touch, #145): the middle button on the thing touched. In a
 * stack it opens that pane, on the open pane it goes full screen, full screen it goes back to the
 * stack; on a rising peek it looks at it. Flicks up and down are `button` presses (bottom, top).
 */
export const TapEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("tap"),
  widget: WidgetId,
});
/**
 * The longest typed sentence a device (or the hub's API) may say. A spoken one never crosses the
 * link as text (the device streams audio); the hub gives it a longer bound of its own (#323).
 */
export const SAY_MAX = 500;
/**
 * The person said something to the shrimp (the talk flow, #108): the simulator's text field
 * now, a transcript from voice later. The hub hands it to its brain; the answer comes back as
 * `talk`. A sentence while one is still being answered is refused (the `talk` state says why).
 */
export const SayEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("say"),
  text: z.string().min(1).max(SAY_MAX),
});
/**
 * The person answered the talk overlay: `yes` / `no` an approval (`approval` names the one the
 * `talk` message showed, so a late press can't answer a newer one), `dismiss` closes the
 * overlay and cancels what the shrimp is working on. Only to a hub that sends `paced` replies
 * (design round 8): `shown`, the reply's bar ran out (each part shown once; the bubble closes,
 * or one that awaits listens next), and `hold`, the person holds the bubble (a finger on the
 * glass, the middle button): the hub waits longer. `unshown` (ADR 0015 with design round 8): the
 * approval `approval` came while a card above approvals shows (`why`: `safe` mode, an `update`
 * under way), so this device cannot show it until that goes; the hub lets the phone or the CLI
 * answer it. Once per approval; an older hub answers a non-fatal `invalid`.
 */
export const TalkEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("talk"),
  answer: z.enum(["yes", "no", "dismiss", "shown", "hold", "unshown"]),
  approval: z.string().min(1).max(32).optional(),
  /** With `unshown`: what stands above the approval on the device. */
  why: z.enum(["safe", "update"]).optional(),
  /** The `rev` of the hub's `talk` the device showed (see `Rev`). */
  rev: Rev.optional(),
});
// ---------- voice (epic #102) ----------
/**
 * The shrimp overlay opened, listening (#118: the double press of the middle button, or the
 * middle button on a reply that awaits): the hub shows `listening`. With `format` (and `rate`),
 * the device streams the user's voice as binary audio frames from now on (`audio.ts`) and the hub
 * warms speech to text; without, it has no microphone and the person types (the simulator's text
 * field, sent with `listen-end`). Only from devices that may talk (`--remote-talk` for the LAN):
 * audio crosses the link only once it is encrypted (epic #103), or on purpose.
 */
export const ListenStartEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("listen-start"),
  /** The audio format of the frames that follow (`pcm16` or `ima-adpcm`). */
  format: z.enum(AUDIO_FORMATS).optional(),
  /** Samples per second: 16000 (the only rate so far; the default with a `format`). */
  rate: z.literal(AUDIO_RATE).optional(),
});
/**
 * The person sent what they said (the middle press while listening). `text`: the typed stand-in
 * for speech (the simulator's text field); after audio the hub turns the audio since
 * `listen-start` into a sentence for the brain; with neither nothing was said and the overlay
 * closes. Throwing it away is `talk` `dismiss`.
 */
export const ListenEndEvent = z.strictObject({
  ...eventBase,
  kind: z.literal("listen-end"),
  text: z.string().min(1).max(SAY_MAX).optional(),
});
export const Event = z.discriminatedUnion("kind", [
  ButtonEvent,
  ChooseEvent,
  ToggleEvent,
  SetRowEvent,
  DismissEvent,
  ShelfEvent,
  ClearEvent,
  TapEvent,
  SayEvent,
  TalkEvent,
  ListenStartEvent,
  ListenEndEvent,
]);
export type Event = z.infer<typeof Event>;

export const DeviceMessage = z.discriminatedUnion("t", [
  Hello,
  Event,
  UpdateState,
  FirmwareTrust,
  UpdateRequest,
  NetworksResult,
]);
export type DeviceMessage = z.infer<typeof DeviceMessage>;

// ---------- hub → device ----------

/**
 * The hub's first message on every connection, sent as soon as the link is open. A device that
 * signs in waits for it, then answers with a signed `hello`. The nonce is fresh per connection
 * and good for this connection only.
 */
export const Challenge = z.strictObject({
  t: z.literal("challenge"),
  /** The protocol version the hub speaks. */
  v: z.number().int().positive(),
  /** This hub's id (16 bytes, unpadded base64url), fixed for the hub's config dir. */
  hubId: Base64url(HUB_ID_BYTES),
  /** 32 random bytes, unpadded base64url. */
  nonce: Base64url(NONCE_BYTES),
});
export type Challenge = z.infer<typeof Challenge>;

/**
 * What the shrimp overlay shows (the talk flow, #108; drawn by the overlay, epic #101). Not a
 * widget: the overlay always ranks above the widget UI. One per hub; the hub sends it on every
 * change and after `welcome` when it is not `idle` (and inside `welcome`, always: `talk`). A
 * device that does not know it ignores it.
 *
 * - `idle`: no overlay. `listening`: the shrimp waits for the person's next sentence (after a
 *   reply that awaits, once its message has been on screen; voice listens then).
 * - `thinking`: the sentence is with the brain (the dots).
 * - `reply`: the shrimp answers, `text`; `awaits` true: it waits for the person's next sentence
 *   (listening again), else the overlay closes by itself a moment later (the hub sends `idle`).
 *   With `paced` the device keeps the time: its bar runs, a hold stops it, and it says `shown`
 *   when the reply has been read (the hub's own timer stays as a backstop).
 * - `approval`: the shrimp asks before it acts: `text` is the question, `no` / `yes` the two
 *   labels, `approval` the id a `talk` event's answer names. The hub writes every question
 *   itself (never the model): `text` is the bubble's (a short headline, then what the Yes rests
 *   on, labelled and quoted); `headline` and `detail` (additive) are the same question for a
 *   screen with room for more (the phone's ask, the CLI): the headline alone, and the arguments
 *   as labelled lines. Both are data written into the hub's frame; a device that does not know
 *   them shows `text`.
 * - `error`: a short bubble (no brain set up, the brain is resting, the turn failed); it closes
 *   by itself.
 */
export const TALK_STATES = ["idle", "listening", "thinking", "reply", "approval", "error"] as const;
/** The longest text a `talk` message carries (the `reply` tool's limit on the hub). */
export const TALK_TEXT_MAX = 140;
/** An approval's headline (`talk.headline`): about one bubble at full size, with room. */
export const TALK_HEADLINE_MAX = 80;
/** An approval's detail: at most this many lines, each a label and a value. */
export const TALK_DETAIL_LINES = 8;
export const TALK_DETAIL_VALUE_MAX = 600;
/** An approval's server and tool (`talk.server`, `talk.tool`): the device cuts each to fit. */
export const TALK_SERVER_MAX = 32;
export const TALK_TOOL_MAX = 40;
/** An error's dim line (`talk.note`). */
export const TALK_NOTE_MAX = 60;
export const TalkDetailLine = z.strictObject({
  label: z.string().min(1).max(24),
  value: z.string().min(1).max(TALK_DETAIL_VALUE_MAX),
});
export type TalkDetailLine = z.infer<typeof TalkDetailLine>;
export const Talk = z.strictObject({
  t: z.literal("talk"),
  state: z.enum(TALK_STATES),
  text: z.string().min(1).max(TALK_TEXT_MAX).optional(),
  awaits: z.boolean().optional(),
  approval: z.string().min(1).max(32).optional(),
  /** An approval's question as a headline alone (see above). Absent from an older hub. */
  headline: z.string().min(1).max(TALK_HEADLINE_MAX).optional(),
  /** An approval's arguments as labelled lines (untrusted data, one line each). */
  detail: z.array(TalkDetailLine).max(TALK_DETAIL_LINES).optional(),
  /**
   * Who asks for an approval (design round 8, S2), the device's header "Gmail · send mail": the
   * server or connection and its tool in plain words. Absent from an older hub; an older device
   * ignores them.
   */
  server: z.string().min(1).max(TALK_SERVER_MAX).optional(),
  tool: z.string().min(1).max(TALK_TOOL_MAX).optional(),
  /**
   * An error's dim line under its words (design round 8): where to fix it ("openshrimp voice
   * setup"). Absent from an older hub; an older device ignores it.
   */
  note: z.string().min(1).max(TALK_NOTE_MAX).optional(),
  no: z.string().min(1).max(10).optional(),
  yes: z.string().min(1).max(10).optional(),
  /**
   * A `reply` on the device's clock (design round 8): the device shows it for its time (1 s and
   * 70 ms a character, at least 2 s, each part its own), with a bar, and says `shown` and `hold`
   * (`talk` events). Absent from an older hub: the device keeps its bar but says neither.
   */
  paced: z.boolean().optional(),
  /**
   * Whether this device owns the exchange (talk ownership, #100): only the owner's listen,
   * audio and answers count, and only the owner's microphone opens by itself (a reply that
   * awaits turning to `listening`). Per recipient; absent from an older hub (the device then
   * guesses from what it sent last).
   */
  mine: z.boolean().optional(),
  /**
   * The talk state's revision: it changes whenever the hub changes the state or its audience. A
   * device names it in its answers (`talk` events), so the hub can tell a late answer, or a
   * dismiss of something that is gone, from one to what shows now. Absent from an older hub.
   */
  rev: z.number().int().min(0).max(0xffff_ffff).optional(),
});
export type Talk = z.infer<typeof Talk>;
export type TalkState = (typeof TALK_STATES)[number];

/** The answer to a good `hello`. The device drops every define it holds; the full state follows. */
export const Welcome = z.strictObject({
  t: z.literal("welcome"),
  v: z.number().int().positive(),
  /** The hub's version, for logs. */
  hub: z.string().min(1).max(32),
  /** The hub's clock (epoch ms): a device without a real-time clock sets its own from it. */
  now: z.number().int().nonnegative(),
  /**
   * The hub's local time zone at `now`: minutes east of UTC (60 in Berlin in winter, −300 in
   * New York), so a device can show the local time (#94: the control centre's clock). Sent again
   * on every connection; a device counts on from its own clock. Optional: an older hub sends
   * none (the device then shows no time), an older device ignores it.
   */
  utcOffset: z.number().int().min(-720).max(840).optional(),
  /**
   * The name the hub knows this device by (its record in `devices.json`), for the device's own
   * screens (#147: the control centre's corner and "This shrimp"). Optional: an unpaired
   * development device has none, an older hub sends none, an older device ignores it.
   */
  name: z.string().min(1).max(64).optional(),
  /**
   * The talk state as it is now, for this device (`mine`, `rev`), also when it is `idle`: a
   * device that reconnects (the link dropped, the hub restarted mid-exchange) shows the truth
   * at once instead of a stale bubble. Its presence also says that the hub reads `rev` on
   * answers. Optional: an older hub sends none, an older device ignores it.
   */
  talk: Talk.optional(),
  /**
   * What the hub's shelf takes from a device (ADR 0017, epic #249): `1`, a `dismiss` on a living
   * widget hides it (#251), so a device offers "Hide" by the hold of left and the flick to the
   * side; `2`, the `shelf` event opens the shelf (#252: the ladder's second step, the edge
   * swipe). Optional: an older hub sends none, and a device then sends `dismiss` only for a
   * notice (as before the shelf); an older device ignores it.
   */
  shelf: z.number().int().min(1).max(255).optional(),
});
export type Welcome = z.infer<typeof Welcome>;
/**
 * The shelf level this hub speaks (`welcome`'s `shelf`): 1, the device's `dismiss` hides; 2, the
 * device's `shelf` opens the shelf.
 */
export const SHELF_LEVEL = 2;

/**
 * The shelf's widget id (ADR 0017, #252): the hub composes it (an Entities element whose items
 * are the hidden widgets) and the scene shows it full screen while the shelf is open. The `os:`
 * prefix is the hub's own: no app or assistant may name a widget so.
 */
export const SHELF_WIDGET = "os:shelf";

/**
 * Version 3: the payload of the hub's handshake message (frame 2), never a transport message.
 * The device signs `hello` with this `hubId` (in connect mode it must be the id it pinned).
 * Frozen (the lifeline, lifeline.ts) and read leniently: a field a device does not know is
 * ignored.
 */
export const HubIntro = z.looseObject({
  t: z.literal("hub"),
  /** The newest protocol version the hub speaks (`PROTOCOL_VERSION`); it serves the one before too. */
  v: z.number().int().positive(),
  /** This hub's id (16 bytes, unpadded base64url), fixed for the hub's config dir. */
  hubId: Base64url(HUB_ID_BYTES),
  /** The hub's name, for the pairing screen and the control centre. */
  name: z.string().min(1).max(64),
  /**
   * The lifeline's revision (`LIFELINE_VERSION`): this hub serves N and N−1 fully, keeps the link
   * open for the lifeline for any other version, and reads `hello`'s `image` and `order`.
   * Absent from an older hub (a device then sends neither).
   */
  lifeline: z.number().int().positive().optional(),
  /** This hub reads hello.speaker and can send PCM playback frames. */
  speaker: z.literal(true).optional(),
  /** This hub reads hello.gridPatches and can send changes by item id. */
  gridPatches: z.literal(true).optional(),
  /** This hub reads hello.rowEdits and can offer a focused checklist. */
  rowEdits: z.literal(true).optional(),
  /** This hub reads hello.networks and can manage the device's networks (networks.ts). */
  networks: z.literal(true).optional(),
});
export type HubIntro = z.infer<typeof HubIntro>;

/** Parse the payload of frame 2. */
export const parseHubIntro = (text: string): Parsed<HubIntro> => parse(HubIntro, text);

/**
 * Props of a compiled element: the catalog's plain values, plus the typed time bindings where
 * the element takes them. No `$state` and no other expression: the hub has resolved them.
 */
function compiledProps(type: ElementType): z.ZodObject {
  const def = ELEMENTS[type];
  const shape: Record<string, z.ZodType> = {};
  for (const [key, schema] of Object.entries(def.props.shape) as [string, z.ZodType][]) {
    const optional = schema instanceof z.ZodOptional;
    const base = optional ? (schema as z.ZodOptional<z.ZodType>).unwrap() : schema;
    const dyn = def.dynamic[key];
    let out: z.ZodType = base;
    if (type === "Detail" && key === "text") {
      const part = z.union([z.string().min(1).max(32), TimeText]);
      out = z.union([z.string().min(1).max(40), z.array(part).min(1).max(3)]);
    } else if (dyn === "text") out = z.union([base, TimeText]);
    else if (dyn === "fraction") out = z.union([base, Progress]);
    shape[key] = optional ? out.optional() : out;
  }
  return z.strictObject(shape);
}

/** One element of a defined widget. Detail parts in a list are drawn joined with " · ". */
export const DefinedElement = z.discriminatedUnion(
  "type",
  ELEMENT_TYPES.map((type) =>
    z.strictObject({ key: ElementKey, type: z.literal(type), props: compiledProps(type) }),
  ) as unknown as [z.ZodObject, ...z.ZodObject[]],
);
export type DefinedElement = {
  key: string;
  type: ElementType;
  props: Record<string, unknown>;
};

/**
 * A compiled widget: validated, static values resolved, fallbacks applied for this device, only
 * time bindings left. `elements` is the keep-order (most important first), flat. A new `rev`
 * replaces the widget; the same `id` + `rev` again is a no-op.
 */
export const Define = z.strictObject({
  t: z.literal("define"),
  /** Identifies these exact rows, including changes under the same rev. */
  rowDrawing: RowToken.optional(),
  id: WidgetId,
  rev: z.number().int().nonnegative(),
  status: Status,
  surface: WidgetSurface.optional(),
  /** The kind icon (catalog version 2); absent: `app`. */
  kind: Kind.optional(),
  /** The state badge the widget set; the device adds `question` itself. */
  mark: Mark.optional(),
  /** The byline's time: a short text or an `$elapsed` the device ticks. */
  since: Since.optional(),
  elements: z.array(DefinedElement).max(MAX_ELEMENTS),
});
export type Define = Omit<z.infer<typeof Define>, "elements"> & { elements: DefinedElement[] };

/**
 * New values for a defined widget: `set[elementKey][prop]` replaces that prop's whole value
 * (same forms as in `define`). Applies only to the widget's `rev`; the device ignores a patch
 * for another rev (a full define follows anyway). The hub sends at most two per second per
 * widget, the last value wins.
 */
export const Patch = z.strictObject({
  t: z.literal("patch"),
  rowDrawing: RowToken.optional(),
  id: WidgetId,
  rev: z.number().int().nonnegative(),
  set: z.record(ElementKey, z.record(z.string().min(1).max(32), z.json())),
});
export type Patch = z.infer<typeof Patch>;

/**
 * One Entities element at the given define revision. Upsert replaces whole items by id.
 * When membership or order changes, order lists every surviving id in display order,
 * including additions. Otherwise all ids must already exist and keep their positions.
 */
export const GridChange = z.strictObject({
  id: WidgetId,
  rev: z.number().int().nonnegative(),
  key: ElementKey,
  /** A change of optional prop presence advances the definition revision. */
  nextRev: z.number().int().nonnegative().optional(),
  /** Omit to keep the value, null to clear it. Counts replace all previous badges. */
  name: EntityItem.shape.name.nullable().optional(),
  count: EntityCount.nullable().optional(),
  upsert: z.array(EntityItem).max(ENTITIES_MAX),
  order: z.array(EntityItem.shape.id).min(1).max(ENTITIES_MAX).optional(),
});
export type GridChange = z.infer<typeof GridChange>;

/** Independently revisioned changes, in send order, only after hello.gridPatches. */
export const Grids = z.strictObject({
  t: z.literal("grids"),
  changes: z.array(GridChange).min(1).max(ENTITIES_MAX),
});
export type Grids = z.infer<typeof Grids>;

/** A single-use offer for the sole focused List, bound to its exact rowDrawing. */
export const RowOffer = z.strictObject({ drawing: RowToken, offer: RowToken });
export type RowOffer = z.infer<typeof RowOffer>;

/** What is on screen (`Scene`, decided by the hub's scene policy). Every pane's widget is defined. */
export const SceneMessage = z.strictObject({
  t: z.literal("scene"),
  scene: Scene,
  /** This connection only. Absent clears any earlier offer. */
  rowOffer: RowOffer.optional(),
});
export type SceneMessage = z.infer<typeof SceneMessage>;

/** The widget is gone for good: the device may free it (it is already off the scene). */
export const Forget = z.strictObject({
  t: z.literal("forget"),
  id: WidgetId,
});
export type Forget = z.infer<typeof Forget>;

/** The hub has handled the event numbered `n`. */
export const Ack = z.strictObject({
  t: z.literal("ack"),
  n: z.number().int().min(0).max(0xffff_ffff),
  /** Only a set-row with an explicit saved result confirms a commit. */
  rowResult: z.enum(["saved", "stale", "unavailable"]).optional(),
});
export type Ack = z.infer<typeof Ack>;

/**
 * Stop streaming audio (voice, epic #102): `cap` the utterance reached the longest the hub keeps
 * (the audio so far is kept; `listen-end` still sends it), `refused` this device may not send
 * audio (a device on the LAN listener without `--remote-talk`: the link is not encrypted yet),
 * `unavailable` voice is not set up on the hub (`openshrimp voice setup`) or failed, `busy` the
 * shrimp is still on the last sentence or waits for an approval's answer. The device
 * stops capturing; the `talk` state says what the person sees.
 */
export const STOP_REASONS = ["cap", "refused", "unavailable", "busy"] as const;
export const StopMessage = z.strictObject({
  t: z.literal("stop"),
  reason: z.enum(STOP_REASONS),
});
export type StopMessage = z.infer<typeof StopMessage>;

/**
 * A pairing window opened (`open: true`) or closed on the hub (#132, ADR 0010). Sent on the
 * clear-text version 2 link only, to signed devices: a board paired the old way (its key in
 * `devices.json`, no pinned hub key) leaves version 2 when a window opens and asks to pair, so
 * it is migrated to the encrypted link by the six digits without a cable. Additive: a device
 * that does not know it ignores it (the Rust core reads it as an unknown message). Nothing
 * secret: whether a window is open is no more than a pair-mode connection would learn.
 */
export const PairingNotice = z.strictObject({
  t: z.literal("pairing"),
  open: z.boolean(),
});
export type PairingNotice = z.infer<typeof PairingNotice>;

export const ERROR_CODES = [
  /**
   * The device speaks a protocol version this hub does not serve fully. On the encrypted link
   * not fatal: the link stays open for the lifeline (lifeline.ts), and every other message is
   * answered with it. Fatal on the clear-text version 2 link.
   */
  "version",
  /** Unknown form-factor profile. Fatal. */
  "profile",
  /** The device's catalog is newer than the hub's. Fatal. */
  "catalog",
  /** The first message was not a `hello`. Fatal. */
  "hello-first",
  /** A message the hub could not parse or use. */
  "invalid",
  /** An event for a widget or element the hub doesn't know (any more). */
  "unknown-widget",
  /**
   * The sign-in failed: a bad signature, `key` without `sig` (or the other way round), or no
   * signature where the hub requires one (its LAN listener). Fatal.
   */
  "sign-in",
  /**
   * The signature is good but the hub doesn't know the key (or it was removed). The message names
   * the key's fingerprint and nothing secret; a device shows "not paired". Fatal.
   */
  "not-paired",
  /**
   * The hub will not offer the firmware a device asked for (`update-request`, the owner's Yes to
   * "Downgrade to <version>?"). Not fatal; the message says why in a few words, for the
   * device's screen. Added with the lifeline: a reader shows a code it does not know as words.
   */
  "update",
] as const;

/**
 * Something went wrong. With `fatal`, the hub closes the connection after sending it. Read
 * leniently (a lifeline message, lifeline.ts): a field a device does not know is ignored.
 */
export const ErrorMessage = z.looseObject({
  t: z.literal("error"),
  code: z.enum(ERROR_CODES),
  message: z.string().max(200),
  fatal: z.literal(true).optional(),
});
export type ErrorMessage = z.infer<typeof ErrorMessage>;

export const HubMessage = z.discriminatedUnion("t", [
  Challenge,
  Welcome,
  Define,
  Patch,
  Grids,
  SceneMessage,
  Forget,
  Ack,
  ErrorMessage,
  Talk,
  StopMessage,
  PairingNotice,
  UpdateOffer,
  UpdateCancel,
  FirmwareKeyOffer,
  Lifeline,
  Networks,
]);
export type HubMessage =
  | Networks
  | Lifeline
  | UpdateOffer
  | UpdateCancel
  | FirmwareKeyOffer
  | Talk
  | StopMessage
  | PairingNotice
  | Challenge
  | Welcome
  | Define
  | Patch
  | Grids
  | SceneMessage
  | Forget
  | Ack
  | ErrorMessage;

/** Largest message a device sends (bytes of JSON); the hub drops bigger ones. */
export const MAX_DEVICE_MESSAGE = 1024;

export type Parsed<T> = { ok: true; message: T } | { ok: false; error: string };

function parse<T>(schema: z.ZodType<T>, text: string): Parsed<T> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, message: r.data };
  // Strict-object diagnostics can quote arbitrary extra keys from a malformed press.
  if (typeof json === "object" && json && "kind" in json && json.kind === "set-row")
    return { ok: false, error: "invalid checklist edit" };
  // Neither may a password or a network's name.
  if (typeof json === "object" && json && "t" in json && /^networks/.test(String(json.t)))
    return { ok: false, error: "invalid networks message" };
  const first = r.error.issues[0]!;
  const at = first.path.length ? first.path.join(".") : "message";
  return { ok: false, error: `${at}: ${first.message}`.slice(0, 200) };
}

/** Parse one frame from a device. */
export const parseDeviceMessage = (text: string): Parsed<DeviceMessage> =>
  parse(DeviceMessage, text);

/** Parse one frame from the hub (the simulator and test clients use it). */
export const parseHubMessage = (text: string): Parsed<HubMessage> =>
  parse(HubMessage as unknown as z.ZodType<HubMessage>, text);

/** One message as it goes on the wire. */
export const encode = (message: DeviceMessage | HubMessage): string => JSON.stringify(message);
