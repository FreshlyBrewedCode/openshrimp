import type {
  NetworkAction,
  NetworkErrorCode,
  NetworkState,
  OwnerErrorCode,
  OwnerNetworkAction,
} from "@openshrimp/protocol";
import type { Hub } from "../hub.ts";
import type { NetworksReply } from "../networks.ts";

/**
 * The phone's `networks` request (#383): who may ask what, the hub's own address for `enable`,
 * and a sentence for each way it can fail. Every message here is fixed text: it reaches the
 * log, and a name or a password never may.
 */

type Failure = { ok: false; code: OwnerErrorCode; message: string; fix: string };
const no = (code: OwnerErrorCode, message: string, fix: string): Failure => ({
  ok: false,
  code,
  message,
  fix,
});

/** The shrimp's own codes; the message is `networks: <code>`, for an app that tells them apart. */
const REFUSED: Record<NetworkErrorCode, [OwnerErrorCode, string]> = {
  busy: ["conflict", "The shrimp is busy with its networks. Try again in a moment."],
  full: ["conflict", "The shrimp remembers eight networks. Forget one first."],
  active: [
    "conflict",
    "The shrimp is using this network. Change it over USB, or once it is on another one.",
  ],
  invalid: ["invalid", "The shrimp can't use this name or password."],
  storage: ["unavailable", "The shrimp couldn't save the change. Try again."],
  unsupported: ["unavailable", "This shrimp can't do that."],
  missing: ["not-found", "The shrimp doesn't remember this network any more."],
};

const UNKNOWN = "Look at the list before you try again: the change may have been saved.";
const FAILED: Record<Exclude<Extract<NetworksReply, { ok: false }>["why"], "refused">, Failure> = {
  offline: no(
    "unavailable",
    "networks: offline",
    "The shrimp isn't connected, or its firmware can't manage networks from here.",
  ),
  "in-use": no("conflict", "networks: busy", REFUSED.busy[1]),
  rate: no(
    "unavailable",
    "networks: too many requests",
    "Too many changes at once. Try again in a moment.",
  ),
  dropped: no("unavailable", "networks: the link dropped", `The shrimp disconnected. ${UNKNOWN}`),
  timeout: no("timeout", "networks: no answer", `The shrimp did not answer. ${UNKNOWN}`),
  unreadable: no(
    "unavailable",
    "networks: unreadable answer",
    `The shrimp's answer made no sense. ${UNKNOWN}`,
  ),
};

export async function askNetworks(
  o: { hub: Pick<Hub, "networks">; endpoint: string | null },
  shrimp: string,
  action: OwnerNetworkAction,
  trusted: boolean,
): Promise<{ ok: true; state: NetworkState } | Failure> {
  // A phone set to not trusted may look and take away, not give the shrimp another way out.
  if (!trusted && (action.kind === "save" || action.kind === "enable"))
    return no(
      "refused",
      "networks: not trusted for loosening",
      "This phone is set to not trusted for loosening, so it cannot add a network or remote access (openshrimp device trust).",
    );
  let ask: NetworkAction;
  if (action.kind === "enable") {
    if (o.endpoint === null)
      return no(
        "unavailable",
        "networks: no tailnet listener",
        "Remote access isn't ready on the hub. Start the hub with --tailnet first.",
      );
    ask = { kind: "enable", endpoint: o.endpoint };
  } else ask = action;
  const r = await o.hub.networks(shrimp, ask);
  if (r.ok) return r;
  if (r.why !== "refused") return FAILED[r.why];
  if (r.error && Object.hasOwn(REFUSED, r.error)) {
    const [code, fix] = REFUSED[r.error as NetworkErrorCode];
    return no(code, `networks: ${r.error}`, fix);
  }
  return no("unavailable", "networks: refused", "The shrimp refused the change.");
}
