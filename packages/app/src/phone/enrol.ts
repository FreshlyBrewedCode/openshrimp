import {
  enrol,
  EnrolError,
  identityOf,
  newPhoneKey,
  OwnerLink,
  type LinkSource,
  type Socket,
} from "@openshrimp/owner-client";
import { enrolUrl, linkUrl, type JoinInput } from "@openshrimp/protocol";
import pkg from "../../package.json" with { type: "json" };
import { RealHubClient, type Visibility } from "../hub/real.ts";
import type { PushPort } from "./push.ts";
import { thisDevice } from "./support.ts";
import type { PhoneStore, StoredPhone } from "./store.ts";

/** How the app names itself to the hub (its log, `devices.json`'s firmware field). */
export const APP_ID = `openshrimp-app/${pkg.version}`;

export interface PhoneDeps {
  store: PhoneStore;
  /** The app's own origin: where the hub is (a typed code carries none). */
  origin: string;
  link: LinkSource;
  newKey?: () => Promise<CryptoKeyPair>;
  open?: (url: string) => Socket;
  timeoutMs?: number;
  backoff?: readonly number[];
  visibility?: Visibility;
  /** The browser's Web Push (#292; default: this browser's). */
  push?: PushPort;
}

/**
 * Add this phone to the hub with the one-time secret of `openshrimp device invite` (a scanned or pasted
 * link, or the typed code): make the key (WebCrypto Ed25519, not extractable), run the
 * enrolment against this origin (`wss://<origin>/device?v=3&join`, the hub named in the link
 * must be the one that answers), keep the key and the pinned hub. The link's own origin is
 * not used: the app talks to the hub that serves it.
 */
export async function enrolPhone(join: JoinInput, d: PhoneDeps): Promise<StoredPhone> {
  const pair = await (d.newKey ?? newPhoneKey)();
  const identity = await identityOf(pair);
  const { pin, name } = await enrol({
    url: enrolUrl(d.origin),
    link: d.link,
    identity,
    secret: join.secret,
    ...(join.hubId ? { hubId: join.hubId } : {}),
    app: APP_ID,
    ...(d.open ? { open: d.open } : {}),
    ...(d.timeoutMs ? { timeoutMs: d.timeoutMs } : {}),
  });
  const stored: StoredPhone = { pair, pin, name, at: Date.now() };
  await d.store.save(stored);
  return stored;
}

/** The client for a phone that was added: the owner link to its pinned hub, not started yet. */
export async function clientFor(p: StoredPhone, d: PhoneDeps): Promise<RealHubClient> {
  const link = new OwnerLink({
    url: linkUrl(d.origin),
    link: d.link,
    identity: await identityOf(p.pair),
    pin: p.pin,
    app: APP_ID,
    ...(d.open ? { open: d.open } : {}),
    ...(d.backoff ? { backoff: d.backoff } : {}),
  });
  return new RealHubClient({
    link,
    hubName: p.pin.name,
    ...(d.visibility ? { visibility: d.visibility } : {}),
    ...(d.push ? { push: d.push } : {}),
  });
}

/** What the enrolment screen says when adding the phone failed. */
export function enrolWords(e: unknown): string {
  if (!(e instanceof EnrolError))
    return `Adding this ${thisDevice()} did not work. Run openshrimp device invite again and use its new code.`;
  switch (e.reason) {
    case "closed":
      return "This code has run out or was used already. Run openshrimp device invite again for a new one.";
    case "wrong-secret":
      return "Your hub did not take this code. Check it, or run openshrimp device invite again.";
    case "wrong-hub":
      return "Another hub answered here than the one this code is for. Open the app at the address openshrimp device invite gave you.";
    case "unreachable":
      return "Can't reach your hub at this address. Is it running?";
    case "timeout":
      return "Your hub did not answer in time. Try again.";
  }
}
