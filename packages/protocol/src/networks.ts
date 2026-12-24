import { z } from "zod";

/**
 * A shrimp's saved Wi-Fi networks and its optional route over the owner's tailnet (#383).
 *
 *   hub → device   networks         {id, action}            one request
 *   device → hub   networks-result  {id, state | error}     exactly one answer
 *   phone → hub    req networks     {shrimp, action}        the same, over the owner role
 *
 * Only on protocol version 3, on a connect-mode link (the hub's key pinned), with a paired key,
 * and only when the hub's intro offered `networks` and the device's `hello` echoed it.
 *
 * A password travels one way, towards the shrimp. No answer, error or log ever carries one, and
 * nothing between the phone and the shrimp keeps or repeats a request.
 */

/** How many networks a shrimp remembers. A full list refuses another (`full`); none is evicted. */
export const NETWORKS_MAX = 8;
export const SSID_MAX_BYTES = 32;
export const WIFI_PASSWORD_MIN_BYTES = 8;
export const WIFI_PASSWORD_MAX_BYTES = 63;
/**
 * The longest `networks-result` (characters of JSON). Eight names of characters JSON has to
 * escape do not fit the `MAX_DEVICE_MESSAGE` every other message keeps to.
 */
export const MAX_NETWORKS_RESULT = 3072;

const bytes = (s: string) => new TextEncoder().encode(s).length;
/** Text that reaches the radio as typed: no NUL, no lone surrogate (UTF-8 would replace it). */
const plain = (s: string) => !s.includes("\0") && !/\p{Surrogate}/u.test(s);

/** A network's name: 1 to 32 bytes of UTF-8. */
export const Ssid = z
  .string()
  .min(1)
  .max(SSID_MAX_BYTES)
  .refine((s) => plain(s) && bytes(s) <= SSID_MAX_BYTES, "not a network name");

/**
 * Empty for a network the person said is open, else a WPA passphrase: 8 to 63 printable ASCII
 * characters (0x20 to 0x7e), as the shrimp checks it.
 */
export const WifiPassword = z
  .string()
  .max(WIFI_PASSWORD_MAX_BYTES)
  .refine(
    (s) => s === "" || (s.length >= WIFI_PASSWORD_MIN_BYTES && /^[\x20-\x7e]+$/.test(s)),
    "not a Wi-Fi password",
  );

/**
 * An IPv4 address Tailscale gives a node: 100.64.0.0/10 without the ranges it keeps for itself
 * (100.100.0.0/24, 100.100.100.0/24, 100.115.92.0/23). Carriers use the same block, so this
 * says "may be one", never "is one".
 */
export function isTailnetIPv4(address: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if (`${a}.${b}.${c}.${d}` !== address || b > 127 || c > 255 || d > 255) return false;
  if (a !== 100 || b < 64) return false;
  if (b === 100 && (c === 0 || c === 100)) return false;
  return !(b === 115 && (c === 92 || c === 93));
}

/** `<tailnet IPv4>:<port>`: where the shrimp finds its hub's device listener. The hub names it. */
export const TailnetEndpoint = z
  .string()
  .max(21)
  .refine((s) => {
    const m = /^([\d.]+):([1-9]\d{0,4})$/.exec(s);
    return m !== null && isTailnetIPv4(m[1]!) && Number(m[2]) <= 65535;
  }, "not a tailnet address and port");

const List = z.strictObject({ kind: z.literal("list") });
/**
 * Remember a network or change its password. It is only stored: the network may be out of range,
 * and the shrimp stays on the one it uses. The current network is refused (`active`).
 */
const Save = z.strictObject({ kind: z.literal("save"), ssid: Ssid, password: WifiPassword });
/** Forget a saved network; the current one is refused (`active`). */
const Forget = z.strictObject({ kind: z.literal("forget"), ssid: Ssid });
/** Use the tailnet when the LAN does not reach the hub. */
const Enable = z.strictObject({ kind: z.literal("enable"), endpoint: TailnetEndpoint });
/** Stop using it; the shrimp keeps its sign-in to the tailnet. */
const Disable = z.strictObject({ kind: z.literal("disable") });
/** Stop using it and drop the shrimp's sign-in to the tailnet. */
const Logout = z.strictObject({ kind: z.literal("logout") });

/** What the hub asks of a shrimp. */
export const NetworkAction = z.discriminatedUnion("kind", [
  List,
  Save,
  Forget,
  Enable,
  Disable,
  Logout,
]);
export type NetworkAction = z.infer<typeof NetworkAction>;

/** What the phone asks: the same, but `enable` names no address (the hub adds its own). */
export const OwnerNetworkAction = z.discriminatedUnion("kind", [
  List,
  Save,
  Forget,
  z.strictObject({ kind: z.literal("enable") }),
  Disable,
  Logout,
]);
export type OwnerNetworkAction = z.infer<typeof OwnerNetworkAction>;

export const TAILNET_STATES = [
  "off",
  "waiting",
  "login",
  "connecting",
  "connected",
  "error",
] as const;

/** The shrimp's networks as they are now. Names and states only. */
export const NetworkState = z.strictObject({
  wifi: z
    .array(
      z.strictObject({
        ssid: Ssid,
        /** The one it is connected to now; every other one is only saved. */
        current: z.boolean(),
        /** False: saved as an open network. */
        secured: z.boolean(),
      }),
    )
    .max(NETWORKS_MAX)
    .refine(
      (w) =>
        new Set(w.map((n) => n.ssid)).size === w.length && w.filter((n) => n.current).length <= 1,
      "a network twice",
    ),
  tailnet: z.strictObject({
    /** This board and firmware can join a tailnet (the S3). */
    supported: z.boolean(),
    enabled: z.boolean(),
    /** `login`: the shrimp shows a QR code to sign in with. */
    state: z.enum(TAILNET_STATES),
    /** How this link reaches the hub. */
    route: z.enum(["lan", "tailnet"]),
  }),
});
export type NetworkState = z.infer<typeof NetworkState>;

/** What the phone gets: the shrimp's state, and whether the hub's tailnet listener is ready. */
export const OwnerNetworkState = NetworkState.extend({ remoteAvailable: z.boolean() });
export type OwnerNetworkState = z.infer<typeof OwnerNetworkState>;

/** Why a shrimp refused. A code a reader does not know is an ordinary failure. */
export const NETWORK_ERRORS = [
  "busy",
  "full",
  "active",
  "invalid",
  "storage",
  "unsupported",
  "missing",
] as const;
export type NetworkErrorCode = (typeof NETWORK_ERRORS)[number];

/** One request's id: random, used once. */
export const NetworkRequestId = z.string().regex(/^[0-9a-f]{16}$/);

/** Hub → device. Handle it once; never keep it for a later link. */
export const Networks = z.strictObject({
  t: z.literal("networks"),
  id: NetworkRequestId,
  action: NetworkAction,
});
export type Networks = z.infer<typeof Networks>;

/** Device → hub, on the link the request came on: `state` or `error`, exactly one. */
export const NetworksResult = z
  .strictObject({
    t: z.literal("networks-result"),
    id: NetworkRequestId,
    state: NetworkState.optional(),
    error: z
      .string()
      .regex(/^[a-z][a-z-]{0,31}$/)
      .optional(),
  })
  .refine((r) => (r.state === undefined) !== (r.error === undefined), "state or error");
export type NetworksResult = z.infer<typeof NetworksResult>;
